-- ============================================================
-- AiBAR Cloud · 0004「账号即空间」：每个用户自己的 Key 与模型
--
-- 用户原话：
--   「每一个用户注册都是独立的API，选独立的模型」
--   「用户唯一需要用到模型厂商的地方在 API KEY，剩下的模型内容回调地址、
--     模型列表必须预设好」
--
-- 设计：
--   · 不再要求用户理解「租户」。注册时后台仍然建一个隔离空间（tenants 一行），
--     但这是实现细节，界面上一律不出现「租户」字样。
--   · user_keys：每个账号自己的上游 Key（AES-256-GCM 密文），互不可见。
--   · user_models：每个账号从预设目录里勾选的模型。base_url / 上游 model 由
--     catalog.js 预置，注册时一次性写入，用户永远不用填。
--   · user_prefs：默认场景模型、是否允许桌面端自选。
-- 全部 CREATE TABLE IF NOT EXISTS，不 ALTER 旧表，可重复执行。
-- ============================================================

CREATE TABLE IF NOT EXISTS user_keys (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id  BIGINT UNSIGNED NOT NULL,
  provider    VARCHAR(40)  NOT NULL,
  label       VARCHAR(80)  NOT NULL DEFAULT '默认',
  enc_api_key TEXT         NOT NULL,
  is_active   TINYINT(1)   NOT NULL DEFAULT 1,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_account_provider (account_id, provider),
  KEY idx_userkey_account (account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS user_models (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id     BIGINT UNSIGNED NOT NULL,
  model_key      VARCHAR(80)  NOT NULL,
  route_name     VARCHAR(120) NOT NULL,
  provider       VARCHAR(40)  NOT NULL,
  base_url       VARCHAR(255) NOT NULL,
  upstream_model VARCHAR(120) NOT NULL,
  display_name   VARCHAR(80)  NOT NULL,
  modality       VARCHAR(20)  NOT NULL DEFAULT 'chat',
  is_enabled     TINYINT(1)   NOT NULL DEFAULT 1,
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_account_model (account_id, model_key),
  UNIQUE KEY uk_account_route (account_id, route_name),
  KEY idx_usermodel_account (account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS user_prefs (
  account_id         BIGINT UNSIGNED NOT NULL,
  default_model_key  VARCHAR(80)  DEFAULT NULL,
  allow_client_pick  TINYINT(1)   NOT NULL DEFAULT 0,
  updated_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
