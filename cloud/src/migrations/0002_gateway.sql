-- ============================================================
-- AiBAR Cloud · 0002 模型网关
-- 密钥托管（加密落库）、模型路由、用量计费、租户配额
-- 所有语句幂等（IF NOT EXISTS / INSERT IGNORE），可重复跑。
-- 注意：不 ALTER 现有 tenants 表，配额独立存 tenant_quotas，规避部分
--       MySQL/MariaDB 版本不支持 ADD COLUMN IF NOT EXISTS 的问题。
-- ============================================================

-- 上游 provider 的 API Key：明文绝不留库，仅存 AES-256-GCM 密文
CREATE TABLE IF NOT EXISTS provider_keys (
  id          BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  provider    VARCHAR(64)  NOT NULL,
  label       VARCHAR(128) NOT NULL,
  enc_api_key TEXT         NOT NULL,
  is_active   TINYINT(1)   NOT NULL DEFAULT 1,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_provider_label (provider, label)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 逻辑模型名 → 上游真实 endpoint / model。is_mock=1 时由网关回吐罐装结果，无需 Key
CREATE TABLE IF NOT EXISTS model_routes (
  id        BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name      VARCHAR(64)  NOT NULL,
  modality  VARCHAR(24)  NOT NULL DEFAULT 'chat',
  provider  VARCHAR(64)  NOT NULL,
  base_url  VARCHAR(256) NOT NULL,
  model     VARCHAR(128) NOT NULL,
  is_mock   TINYINT(1)   NOT NULL DEFAULT 0,
  is_active TINYINT(1)   NOT NULL DEFAULT 1,
  created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 每次调用的用量与成本（按租户 + 时间索引，供配额与看板）
CREATE TABLE IF NOT EXISTS usage_logs (
  id               BIGINT      NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tenant_id        BIGINT      NOT NULL,
  user_id          BIGINT      NULL,
  task             VARCHAR(32) NOT NULL,
  model            VARCHAR(128) NOT NULL,
  provider         VARCHAR(64) NULL,
  prompt_tokens    INT         NOT NULL DEFAULT 0,
  completion_tokens INT        NOT NULL DEFAULT 0,
  total_tokens     INT         NOT NULL DEFAULT 0,
  cost_usd         DECIMAL(10,6) NOT NULL DEFAULT 0,
  created_at       DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_tenant_time (tenant_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 租户级每日 token 配额（独立表，不在 tenants 上 ALTER）
CREATE TABLE IF NOT EXISTS tenant_quotas (
  tenant_id          BIGINT      NOT NULL PRIMARY KEY,
  daily_token_quota  BIGINT      NOT NULL DEFAULT 200000,
  daily_tokens_used  BIGINT      NOT NULL DEFAULT 0,
  quota_date         DATE        NULL,
  UNIQUE KEY uk_tenant (tenant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 种子：一个 mock 场景路由，无 Key 也能端到端联调「按题生成」
INSERT IGNORE INTO model_routes (name, modality, provider, base_url, model, is_mock, is_active)
VALUES ('mock-scene', 'scene', 'mock', 'http://mock.local/v1', 'mock-scene', 1, 1);
