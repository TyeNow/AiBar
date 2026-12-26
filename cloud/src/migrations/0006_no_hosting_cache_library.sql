-- 0006：取消平台托管密钥 + 同题缓存 + 场景云库 + 密钥健康度 + 对账/遥测/同步
--
-- 背景（用户实机发现）：
--   「硅基流动这边我的网站里面没有填写 API KEY 的话上面写的服务器资源，
--     是不是用的我的资源？给我取消。」
--   查证属实：provider_keys 里存的是平台自己的 SiliconFlow Key，
--   activeKeyForProvider 会在用户没填 Key 时兜底取它，等于替所有人垫付。
--
-- 本迁移做两件事：
--   ① 平台托管密钥彻底清库，并在代码里删掉所有兜底分支（见 providers/user-space/gateway）；
--   ② 建立「省调用」相关的新表：同题缓存、场景云库、密钥健康度、遥测、单价覆盖、云同步。
-- 全部语句幂等，可重复跑。

-- ---------------------------------------------------------------------------
-- 0) 取消平台托管：表里那把 Key 不再存在，任何代码分支都取不到它
-- ---------------------------------------------------------------------------
DELETE FROM provider_keys;

-- ---------------------------------------------------------------------------
-- 1) 同题缓存：只存题目指纹（SHA-256）与生成结果，不存题目原文、不存密钥
--    按账号隔离，避免任何跨账号的题目泄露。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scene_cache (
  id                BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  fingerprint       CHAR(64)     NOT NULL COMMENT '归一化题目指纹',
  account_id        BIGINT       NOT NULL,
  task              VARCHAR(16)  NOT NULL DEFAULT 'scene',
  subject           VARCHAR(32)  NULL,
  model_key         VARCHAR(128) NULL,
  scene_json        MEDIUMTEXT   NOT NULL,
  prompt_tokens     INT UNSIGNED NOT NULL DEFAULT 0,
  completion_tokens INT UNSIGNED NOT NULL DEFAULT 0,
  hit_count         INT UNSIGNED NOT NULL DEFAULT 0,
  created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_hit_at       DATETIME     NULL,
  expires_at        DATETIME     NULL,
  UNIQUE KEY uk_fp_account (fingerprint, account_id),
  KEY idx_cache_exp (expires_at),
  KEY idx_cache_account (account_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='同题缓存：命中直接回结果，不再调上游';

-- ---------------------------------------------------------------------------
-- 2) 场景云库：把一次性题解沉淀成可检索、可复用、可共建的学科资产
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scene_library (
  id            BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_id      BIGINT       NOT NULL,
  fingerprint   CHAR(64)     NOT NULL,
  title         VARCHAR(160) NOT NULL DEFAULT '',
  subject       VARCHAR(32)  NULL,
  brief         VARCHAR(600) NOT NULL DEFAULT '',
  tags          VARCHAR(200) NOT NULL DEFAULT '',
  scene_json    MEDIUMTEXT   NOT NULL,
  source        VARCHAR(16)  NOT NULL DEFAULT 'generated',
  visibility    VARCHAR(12)  NOT NULL DEFAULT 'private',
  review_status VARCHAR(12)  NOT NULL DEFAULT 'auto',
  use_count     INT UNSIGNED NOT NULL DEFAULT 0,
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_owner_fp (owner_id, fingerprint),
  KEY idx_lib_vis (visibility, review_status, created_at),
  KEY idx_lib_subject (subject)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='场景云库：私有沉淀 + 可选共享';

-- ---------------------------------------------------------------------------
-- 3) 密钥健康度：填错 / 余额不足 / 模型下架，给老师一个状态灯
--    只存脱敏后的分类与提示，绝不存 Key 明文或完整上游响应。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS key_health (
  account_id  BIGINT       NOT NULL,
  provider    VARCHAR(64)  NOT NULL,
  status      VARCHAR(16)  NOT NULL DEFAULT 'unknown',
  message     VARCHAR(300) NOT NULL DEFAULT '',
  fail_count  INT UNSIGNED NOT NULL DEFAULT 0,
  checked_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (account_id, provider)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='自有密钥健康度（脱敏）';

-- ---------------------------------------------------------------------------
-- 4) 遥测：诊断包选通上云，只带结构化指标，绝不带 Key / 题目原文
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS telemetry_events (
  id          BIGINT      NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account_id  BIGINT      NULL,
  kind        VARCHAR(32) NOT NULL,
  app_version VARCHAR(32) NULL,
  platform    VARCHAR(16) NULL,
  metrics     TEXT        NULL,
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_tel_kind_time (kind, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='轻量遥测（选通、脱敏）';

-- ---------------------------------------------------------------------------
-- 5) 云同步：设置 / 课表 / 收藏场景，跨设备用（只存结构化 JSON）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_sync (
  account_id  BIGINT     NOT NULL PRIMARY KEY,
  payload     MEDIUMTEXT NULL,
  revision    INT UNSIGNED NOT NULL DEFAULT 1,
  updated_at  DATETIME   NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='跨设备同步（用户选通）';

-- ---------------------------------------------------------------------------
-- 6) usage_logs：记录缓存命中与省下的 token，看板才能显示「少花了多少」
-- ---------------------------------------------------------------------------
SET @has_cache := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usage_logs' AND COLUMN_NAME = 'cache_hit'
);
SET @ddl_cache := IF(@has_cache = 0,
  'ALTER TABLE usage_logs ADD COLUMN cache_hit TINYINT(1) NOT NULL DEFAULT 0',
  'SELECT 1');
PREPARE stmt_cache FROM @ddl_cache;
EXECUTE stmt_cache;
DEALLOCATE PREPARE stmt_cache;

SET @has_saved := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usage_logs' AND COLUMN_NAME = 'saved_tokens'
);
SET @ddl_saved := IF(@has_saved = 0,
  'ALTER TABLE usage_logs ADD COLUMN saved_tokens INT UNSIGNED NOT NULL DEFAULT 0',
  'SELECT 1');
PREPARE stmt_saved FROM @ddl_saved;
EXECUTE stmt_saved;
DEALLOCATE PREPARE stmt_saved;

-- ---------------------------------------------------------------------------
-- 7) user_prefs：用户自填的折扣单价（JSON，按模型名或厂商覆盖平台展示单价）
-- ---------------------------------------------------------------------------
SET @has_prices := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_prefs' AND COLUMN_NAME = 'price_overrides'
);
SET @ddl_prices := IF(@has_prices = 0,
  'ALTER TABLE user_prefs ADD COLUMN price_overrides TEXT NULL COMMENT ''用户自填单价覆盖，JSON''',
  'SELECT 1');
PREPARE stmt_prices FROM @ddl_prices;
EXECUTE stmt_prices;
DEALLOCATE PREPARE stmt_prices;
