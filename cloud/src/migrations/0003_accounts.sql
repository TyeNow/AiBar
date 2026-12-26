-- ============================================================
-- AiBAR Cloud · 0003 账号密码体系 + 租户学科策略（全国推广）
--
-- 设计：只新增表，不 ALTER 任何旧表。
--   · 旧 users / sessions（Phase 0 Gitee 体系）完整保留，数据不丢，但新代码不再引用。
--   · accounts 是唯一身份根：本地密码或 Halo 映射都落在这里。
--   · subject_policies / tenant_settings 带 tenant_id，实现按学校/机构隔离。
--   · provider_keys / model_routes 仍是平台级共享：Key 由平台集中托管，
--     学校通过学科策略「选」路由，而不是各自保管一把 Key。
-- 所有语句幂等，可重复跑（migrate.js 按 ';' 切分逐条执行）。
-- ============================================================

-- 统一账号（登录名全局唯一；password_hash 为 NULL 表示只走外部身份源，不接受本地密码）
CREATE TABLE IF NOT EXISTS accounts (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     BIGINT UNSIGNED NOT NULL,
  login_name    VARCHAR(64)  NOT NULL,
  display_name  VARCHAR(120) DEFAULT NULL,
  password_hash VARCHAR(255) DEFAULT NULL,
  auth_source   VARCHAR(20)  NOT NULL DEFAULT 'local',
  role          VARCHAR(20)  NOT NULL DEFAULT 'teacher',
  status        VARCHAR(20)  NOT NULL DEFAULT 'active',
  last_login    DATETIME     DEFAULT NULL,
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_login_name (login_name),
  KEY idx_account_tenant (tenant_id),
  CONSTRAINT fk_account_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 学科策略：按租户 × 学科决定用哪条模型路由、哪套提示词档位、是否严格校验。
-- 这是「多学科」的系统性落点，不再靠逐词补 arccos/true 这类补丁。
CREATE TABLE IF NOT EXISTS subject_policies (
  id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id         BIGINT UNSIGNED NOT NULL,
  subject           VARCHAR(32)  NOT NULL,
  scene_route       VARCHAR(64)  NOT NULL,
  chat_route        VARCHAR(64)  DEFAULT NULL,
  prompt_profile    VARCHAR(64)  NOT NULL DEFAULT 'general',
  strict_validation TINYINT(1)   NOT NULL DEFAULT 1,
  is_active         TINYINT(1)   NOT NULL DEFAULT 1,
  updated_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_tenant_subject (tenant_id, subject),
  KEY idx_policy_tenant (tenant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 租户级策略：是否允许老师在桌面端自行选模型、默认场景路由。
CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id                BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  allow_teacher_model_pick  TINYINT(1)   NOT NULL DEFAULT 0,
  default_scene_route       VARCHAR(64)  DEFAULT NULL,
  updated_at                DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
