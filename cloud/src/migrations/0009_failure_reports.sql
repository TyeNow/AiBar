-- 0009：崩溃 / 实验生成失败报告 + 社区精选内置实验（fix24）
--
-- 【fix25 更正】本文件下半部分给 community_samples 加的 is_featured / topic / keywords
-- 三列，以及 idx_cs_featured 索引，属于 fix24「精选内置实验兜底」方案，现已**完全停用**：
-- 老师要求按题引用只能 100% 精确命中，不能「像就引用 / 同学科兜底 / 50% 匹配替换」，
-- /api/community/featured 与 /api/community/fallback 均已删除，builtin 伪样本也已清空。
-- 这里保留 DDL 只为兼容已经跑过 0009 的线上库（幂等迁移不该反过来 DROP 列），
-- **不要**基于这三列再开发任何「按相似度找实验」的功能。
-- 官方预设高中实验现在发布在 scene_library(visibility='shared')，见
-- scripts/seed-shared-experiments.mjs。
--
-- 为什么要单独一张表：fix20 的 telemetry_events 只收「计数指标」，
-- 装不下「这一轮为什么失败」的结构化结论；而诊断包至今只在本地导出，
-- 真机失败分布一直看不到。这里补的是**结构化报告**，不是日志收集器。
--
-- 四条隐私硬边界（比 telemetry 更严，因为失败信息最容易夹带内容）：
--   ① 不存账号 id / 租户 id / 任何身份字段——报告完全匿名；
--   ② 不存堆栈、错误消息原文、文件路径、URL、题目原文、截图；
--      客户端只发**枚举化**的 error_code / gap_codes，服务端白名单二次过滤；
--   ③ 不上报 Key、令牌、密码；请求体里即使塞了也只读白名单字段，其余丢弃；
--   ④ 默认关闭：桌面端 telemetryOptIn 关着时一个字节都不发。
--
-- 另外给 community_samples 加三个字段（fix24 遗留，fix25 起不再使用，详见文件头说明）。

CREATE TABLE IF NOT EXISTS failure_reports (
  id          BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind        VARCHAR(32)  NOT NULL COMMENT 'scene_generation_failed / app_crash',
  stage       VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '失败的阶段（白名单）',
  error_code  VARCHAR(48)  NOT NULL DEFAULT 'unknown' COMMENT '枚举化错误码，绝不含原文',
  gap_codes   VARCHAR(200) NOT NULL DEFAULT '' COMMENT '结构缺口枚举，逗号分隔',
  app_version VARCHAR(40)  NOT NULL DEFAULT '',
  platform    VARCHAR(20)  NOT NULL DEFAULT '',
  subject     VARCHAR(32)  NOT NULL DEFAULT '',
  elapsed_ms  INT UNSIGNED NOT NULL DEFAULT 0,
  attempt     TINYINT UNSIGNED NOT NULL DEFAULT 0,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_fr_kind_time (kind, created_at),
  KEY idx_fr_code_time (error_code, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='匿名结构化失败报告（无身份、无原文、无堆栈）';

-- community_samples 加列（幂等，可重复跑；fix25 起为历史遗留列，无代码读取）
SET @has_featured := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'community_samples' AND COLUMN_NAME = 'is_featured'
);
SET @ddl_featured := IF(@has_featured = 0,
  'ALTER TABLE community_samples ADD COLUMN is_featured TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT ''内置精选实验（运营注入，非用户贡献）''',
  'SELECT 1');
PREPARE stmt_featured FROM @ddl_featured;
EXECUTE stmt_featured;
DEALLOCATE PREPARE stmt_featured;

SET @has_topic := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'community_samples' AND COLUMN_NAME = 'topic'
);
SET @ddl_topic := IF(@has_topic = 0,
  'ALTER TABLE community_samples ADD COLUMN topic VARCHAR(40) NOT NULL DEFAULT '''' COMMENT ''内置实验主题键''',
  'SELECT 1');
PREPARE stmt_topic FROM @ddl_topic;
EXECUTE stmt_topic;
DEALLOCATE PREPARE stmt_topic;

SET @has_keywords := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'community_samples' AND COLUMN_NAME = 'keywords'
);
SET @ddl_keywords := IF(@has_keywords = 0,
  'ALTER TABLE community_samples ADD COLUMN keywords VARCHAR(200) NOT NULL DEFAULT '''' COMMENT ''主题关键词（仅内置实验用）''',
  'SELECT 1');
PREPARE stmt_keywords FROM @ddl_keywords;
EXECUTE stmt_keywords;
DEALLOCATE PREPARE stmt_keywords;

-- 原「按主题找精选实验」索引（fix25 起无代码使用，保留兼容）
SET @has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'community_samples' AND INDEX_NAME = 'idx_cs_featured'
);
SET @ddl_idx := IF(@has_idx = 0,
  'CREATE INDEX idx_cs_featured ON community_samples (is_featured, subject)',
  'SELECT 1');
PREPARE stmt_idx FROM @ddl_idx;
EXECUTE stmt_idx;
DEALLOCATE PREPARE stmt_idx;
