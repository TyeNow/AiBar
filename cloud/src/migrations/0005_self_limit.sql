-- 0005：额度改为「用户自设提醒」，平台不再限额。
--
-- 背景（用户明确要求）：
--   「别给别人限制额度（或者你加一个设置让用户自己限制额度），
--     只给看板告诉用户消耗多少额度（或者钱，token）」
--
-- 所以：
--   * tenant_quotas.daily_token_quota 不再作为强制上限，统一置 0（0 = 不限量）。
--   * 用户想控制，自己往 user_prefs 里写一个 daily_token_limit，
--     并用 limit_action 选「只提醒(warn)」还是「到顶暂停(block)」。

-- 1) 用户自设额度：NULL / 0 = 不限
SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'user_prefs'
     AND COLUMN_NAME  = 'daily_token_limit'
);
SET @ddl := IF(@has_col = 0,
  'ALTER TABLE user_prefs ADD COLUMN daily_token_limit INT UNSIGNED NULL DEFAULT NULL COMMENT ''用户自设的每日 token 上限，NULL/0 = 不限''',
  'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2) 超限后的行为：warn = 只提醒（默认），block = 到顶暂停
SET @has_col2 := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'user_prefs'
     AND COLUMN_NAME  = 'limit_action'
);
SET @ddl2 := IF(@has_col2 = 0,
  'ALTER TABLE user_prefs ADD COLUMN limit_action VARCHAR(8) NOT NULL DEFAULT ''warn'' COMMENT ''warn|block''',
  'SELECT 1');
PREPARE stmt2 FROM @ddl2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;

-- 3) 把历史遗留的硬额度清零 = 全部放开
UPDATE tenant_quotas SET daily_token_quota = 0 WHERE daily_token_quota > 0;

-- 4) 看板查询加速
SET @has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'usage_logs'
     AND INDEX_NAME   = 'idx_user_time'
);
SET @ddl3 := IF(@has_idx = 0,
  'ALTER TABLE usage_logs ADD KEY idx_user_time (user_id, created_at)',
  'SELECT 1');
PREPARE stmt3 FROM @ddl3;
EXECUTE stmt3;
DEALLOCATE PREPARE stmt3;
