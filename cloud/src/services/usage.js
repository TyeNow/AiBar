import { pool } from '../db.js';
import { config } from '../config.js';

/**
 * 用量记账 + 限流 + 「用户自设」的额度提醒。
 *
 * 产品原则（用户明确要求）：
 *   「别给别人限制额度（或者加一个设置让用户自己限制额度），
 *     只给看板告诉用户消耗多少额度、多少钱、多少 token」
 *
 * 所以平台侧**不做**任何硬性额度拦截：
 *   - 新用户注册后额度为 0 = 不限量，随便用。
 *   - 想控制，由用户自己在网页上设一个每日上限，自己选「只提醒」还是「到顶暂停」。
 *   - 默认是「只提醒」：设了上限也照常放行，只在看板上飘一条提示。
 *
 * 仍然保留的两条硬约束（与额度无关，属于工程保护）：
 *   - 每分钟请求数限流（防脚本刷，默认 120 次/分）。
 *   - usage_logs 记账属于主流程，但失败不阻塞出结果。
 */

const rateBuckets = new Map(); // tenantId -> number[]（最近请求时间戳）

export class UsageError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** 提醒策略 */
export const LIMIT_ACTION = { WARN: 'warn', BLOCK: 'block' };

/** 滑动窗口限流：每分钟请求数上限（这是防刷保护，不是额度） */
export function checkRateLimit(tenantId) {
  const now = Date.now();
  const limit = config.gateway.rateLimitPerMinute;
  const arr = (rateBuckets.get(tenantId) || []).filter((t) => now - t < 60_000);
  arr.push(now);
  rateBuckets.set(tenantId, arr);
  if (arr.length > limit) {
    throw new UsageError('rate_limited', `请求过于频繁，每分钟上限 ${limit} 次，请稍后再试`);
  }
}

/** 确保今日计数行存在并完成跨日重置（幂等，不加锁） */
async function ensureToday(tenantId) {
  await pool.query(
    `INSERT INTO tenant_quotas (tenant_id, daily_token_quota, daily_tokens_used, quota_date)
       VALUES (?, 0, 0, CURDATE())
     ON DUPLICATE KEY UPDATE tenant_id = tenant_id`,
    [tenantId],
  );
  await pool.query(
    `UPDATE tenant_quotas
        SET daily_tokens_used = 0, quota_date = CURDATE()
      WHERE tenant_id = ? AND (quota_date IS NULL OR quota_date <> CURDATE())`,
    [tenantId],
  );
}

/** 读该账号自设的上限（没设 = 0 = 不限） */
async function readSelfLimit(accountId) {
  if (!accountId) return { limit: 0, action: LIMIT_ACTION.WARN };
  const [rows] = await pool.query(
    'SELECT daily_token_limit, limit_action FROM user_prefs WHERE account_id = ?',
    [accountId],
  );
  if (rows.length === 0) return { limit: 0, action: LIMIT_ACTION.WARN };
  return {
    limit: Number(rows[0].daily_token_limit || 0),
    action: rows[0].limit_action || LIMIT_ACTION.WARN,
  };
}

/**
 * 调用前的额度检查。
 *
 * 返回：
 *   { limited:false }                              没有设上限 → 放行
 *   { limited:true, over:false }                   设了但没到
 *   { limited:true, over:true, action:'warn' }     超了但只提醒 → 放行
 *   （over 且 action==='block' 时抛错）
 *
 * 只有 action === 'block'——也就是用户自己勾了「到顶暂停」——才会拒绝。
 */
export async function checkQuota({ tenantId, accountId }, estimatedTokens = 0) {
  await ensureToday(tenantId);
  const { limit, action } = await readSelfLimit(accountId);
  if (!limit || limit <= 0) return { limited: false, used: 0, limit: 0, action };

  const [q] = await pool.query(
    `SELECT CASE WHEN quota_date = CURDATE() THEN daily_tokens_used ELSE 0 END AS used
       FROM tenant_quotas WHERE tenant_id = ?`,
    [tenantId],
  );
  const used = Number(q[0]?.used ?? 0);
  const over = used + estimatedTokens > limit;

  if (over && action === LIMIT_ACTION.BLOCK) {
    throw new UsageError(
      'self_limit_reached',
      `你自己设的每日上限（${limit.toLocaleString('zh-CN')} tokens）到了。`
      + '可以在网页「使用情况 → 额度提醒」里调高上限，或改成「只提醒」。',
    );
  }
  return { limited: true, over, used, limit, action };
}

/** 调用成功后累加用量（永远累加；跨日重置已由 ensureToday 完成） */
export async function addUsage(tenantId, tokens) {
  await pool.query(
    `INSERT INTO tenant_quotas (tenant_id, daily_token_quota, daily_tokens_used, quota_date)
       VALUES (?, 0, ?, CURDATE())
     ON DUPLICATE KEY UPDATE
       daily_tokens_used = daily_tokens_used + VALUES(daily_tokens_used),
       quota_date = CURDATE()`,
    [tenantId, tokens],
  );
}

/**
 * 记账一条用量（供看板 / 计费）。
 * 列名沿用 cost_usd，但语义已是「人民币元」——避免动老表结构导致迁移风险，
 * 数值单位在 catalog.price 里就是元/百万 token。看板里统一按元展示。
 */
export async function recordUsage({
  tenantId, userId, task, model, provider,
  promptTokens, completionTokens, totalTokens, costCny,
  cacheHit = false, savedTokens = 0,
}) {
  await pool.query(
    `INSERT INTO usage_logs
       (tenant_id, user_id, task, model, provider, prompt_tokens, completion_tokens,
        total_tokens, cost_usd, cache_hit, saved_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [tenantId, userId ?? null, task, model, provider ?? null,
      promptTokens, completionTokens, totalTokens, costCny,
      cacheHit ? 1 : 0, savedTokens],
  );
}

/**
 * 今日快照。
 * `quota` 字段保留但语义已变：0 表示不限量（兼容旧调用方）。
 */
export async function getQuota(tenantId, accountId) {
  await ensureToday(tenantId);
  const [rows] = await pool.query(
    `SELECT CASE WHEN quota_date = CURDATE() THEN daily_tokens_used ELSE 0 END AS used
       FROM tenant_quotas WHERE tenant_id = ?`,
    [tenantId],
  );
  const used = Number(rows[0]?.used ?? 0);
  const { limit, action } = await readSelfLimit(accountId);

  return {
    date: new Date().toISOString().slice(0, 10),
    used,
    /** 0 = 不限量。字段名保留，兼容桌面端旧版本。 */
    quota: limit,
    limit,
    unlimited: !limit,
    action,
    remaining: limit > 0 ? Math.max(0, limit - used) : null,
    percent: limit > 0 ? Math.min(999, Math.round((used / limit) * 100)) : null,
  };
}

/* ============================================================
   看板聚合
   ============================================================ */

const DAY = 86400000;
const pad = (n) => String(n).padStart(2, '0');
const toDateStr = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
};

/**
 * 某个账号的用量看板（只读 usage_logs）。
 *
 * - today / month / total：token、金额、调用次数
 * - days：最近 N 天（含今天，缺失补 0），画柱状图
 * - models：按模型聚合，「钱花在哪儿」
 * - tasks：按用途聚合（scene / chat）
 */
export async function usageDashboard({ tenantId, accountId, days = 14 }) {
  const span = Math.max(1, Math.min(90, Number(days) || 14));
  const uid = accountId ?? null;

  const [todayRows] = await pool.query(
    `SELECT COALESCE(SUM(total_tokens),0) AS tokens,
            COALESCE(SUM(cost_usd),0)    AS cost,
            COUNT(*)                     AS calls
       FROM usage_logs
      WHERE tenant_id = ? AND user_id <=> ? AND DATE(created_at) = CURDATE()`,
    [tenantId, uid],
  );

  const [monthRows] = await pool.query(
    `SELECT COALESCE(SUM(total_tokens),0) AS tokens,
            COALESCE(SUM(cost_usd),0)    AS cost,
            COUNT(*)                     AS calls
       FROM usage_logs
      WHERE tenant_id = ? AND user_id <=> ?
        AND created_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')`,
    [tenantId, uid],
  );

  const [totalRows] = await pool.query(
    `SELECT COALESCE(SUM(total_tokens),0) AS tokens,
            COALESCE(SUM(cost_usd),0)    AS cost,
            COUNT(*)                     AS calls,
            MIN(created_at)              AS firstAt
       FROM usage_logs WHERE tenant_id = ? AND user_id <=> ?`,
    [tenantId, uid],
  );

  const [dayRows] = await pool.query(
    `SELECT DATE(created_at) AS d,
            COALESCE(SUM(total_tokens),0) AS tokens,
            COALESCE(SUM(cost_usd),0)    AS cost,
            COUNT(*)                     AS calls
       FROM usage_logs
      WHERE tenant_id = ? AND user_id <=> ?
        AND created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
      GROUP BY DATE(created_at) ORDER BY d`,
    [tenantId, uid, span - 1],
  );

  const [modelRows] = await pool.query(
    `SELECT model, provider,
            COALESCE(SUM(total_tokens),0) AS tokens,
            COALESCE(SUM(cost_usd),0)    AS cost,
            COUNT(*)                     AS calls
       FROM usage_logs
      WHERE tenant_id = ? AND user_id <=> ?
        AND created_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
      GROUP BY model, provider ORDER BY tokens DESC LIMIT 12`,
    [tenantId, uid],
  );

  const [taskRows] = await pool.query(
    `SELECT task, COALESCE(SUM(total_tokens),0) AS tokens, COUNT(*) AS calls
       FROM usage_logs
      WHERE tenant_id = ? AND user_id <=> ?
        AND created_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
      GROUP BY task ORDER BY tokens DESC`,
    [tenantId, uid],
  );

  // fix20 / C：同题缓存命中统计 —— 「省了多少次调用、少烧多少 token」要看得见
  const [cacheRows] = await pool.query(
    `SELECT COALESCE(SUM(cache_hit),0) AS hits,
            COALESCE(SUM(saved_tokens),0) AS saved_tokens
       FROM usage_logs
      WHERE tenant_id = ? AND user_id <=> ?`,
    [tenantId, uid],
  );

  // 补齐缺失日期，让柱状图有连续横轴
  const map = new Map(dayRows.map((r) => [toDateStr(r.d), r]));
  const series = [];
  for (let i = span - 1; i >= 0; i -= 1) {
    const key = toDateStr(Date.now() - i * DAY);
    const r = map.get(key);
    series.push({
      date: key,
      tokens: Number(r?.tokens ?? 0),
      cost: Number(Number(r?.cost ?? 0).toFixed(6)),
      calls: Number(r?.calls ?? 0),
    });
  }

  const num = (r) => ({
    tokens: Number(r?.tokens ?? 0),
    cost: Number(Number(r?.cost ?? 0).toFixed(6)),
    calls: Number(r?.calls ?? 0),
  });

  return {
    today: num(todayRows[0]),
    month: num(monthRows[0]),
    total: { ...num(totalRows[0]), since: totalRows[0]?.firstAt ?? null },
    days: series,
    models: modelRows.map((r) => ({ model: r.model, provider: r.provider, ...num(r) })),
    tasks: taskRows.map((r) => ({ task: r.task, tokens: Number(r.tokens), calls: Number(r.calls) })),
    /** 同题缓存：命中次数与省下的 token（命中那次不调上游、不花钱） */
    cache: {
      hits: Number(cacheRows[0]?.hits || 0),
      savedTokens: Number(cacheRows[0]?.saved_tokens || 0),
    },
  };
}
