-- AiBAR Cloud Phase 0 初始化 schema
-- 复用服务器现有 MySQL 8.4，本文件只创建 aibar_cloud 独有对象，不动任何其它库。

CREATE DATABASE IF NOT EXISTS aibar_cloud
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE aibar_cloud;

-- 租户（全国推广：从第一天就按 tenant_id 隔离）
CREATE TABLE IF NOT EXISTS tenants (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  slug        VARCHAR(64)  NOT NULL,
  name        VARCHAR(120) NOT NULL,
  plan        VARCHAR(20)  NOT NULL DEFAULT 'free',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 用户（身份根为 Gitee 账号，gitee_id 唯一）
CREATE TABLE IF NOT EXISTS users (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     BIGINT UNSIGNED NOT NULL,
  gitee_id      BIGINT UNSIGNED NOT NULL,
  username      VARCHAR(64)             DEFAULT NULL,
  email         VARCHAR(191)            DEFAULT NULL,
  display_name  VARCHAR(120)            DEFAULT NULL,
  avatar_url    VARCHAR(512)            DEFAULT NULL,
  role          VARCHAR(20)  NOT NULL DEFAULT 'owner',
  last_login    DATETIME                 DEFAULT NULL,
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_gitee_id (gitee_id),
  KEY idx_tenant (tenant_id),
  CONSTRAINT fk_user_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 会话（JWT 的挂失/审计底座，Phase 0 先建表，后续可接主动注销）
CREATE TABLE IF NOT EXISTS sessions (
  id          VARCHAR(64) NOT NULL,
  user_id     BIGINT UNSIGNED NOT NULL,
  tenant_id   BIGINT UNSIGNED NOT NULL,
  expires_at  DATETIME NOT NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_user (user_id),
  CONSTRAINT fk_session_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
