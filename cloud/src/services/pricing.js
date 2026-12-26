import { pool } from '../db.js';
import { PROVIDERS, MODELS, priceOf } from './catalog.js';

/**
 * 对账式看板（★★★★ A）的服务层。
 *
 * 平台单价只是「估算」——厂商真实账单可能有折扣、有免费额度、有阶梯价。
 * 所以让用户能按厂商或模型自填单价，看板与 CSV 同时给出两列：
 * 「平台估算」与「按你的单价」。覆盖只影响展示与导出，不影响任何调用与计费。
 */

const VALID_KEYS = new Set([
  ...PROVIDERS.map((p) => p.id),
  ...PROVIDERS.map((p) => p.name),
  ...MODELS.map((m) => m.key),
  ...MODELS.map((m) => m.name),
]);

function safeNumber(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100000) return null;
  return Number(n.toFixed(4));
}

/** 读取用户自填单价（JSON 落 user_prefs.price_overrides） */
export async function getUserPrices(accountId) {
  const [rows] = await pool.query(
    'SELECT price_overrides FROM user_prefs WHERE account_id = ?',
    [accountId],
  );
  const raw = rows[0]?.price_overrides;
  if (!raw) return {};
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 保存（严格校验 key 必须在预设目录里，数值必须合理） */
export async function saveUserPrices(accountId, prices) {
  if (!prices || typeof prices !== 'object' || Array.isArray(prices)) {
    throw new Error('单价格式不对');
  }
  const clean = {};
  for (const [key, val] of Object.entries(prices)) {
    if (!VALID_KEYS.has(key)) continue; // 不认识的键直接丢，别让库里长杂草
    const vin = safeNumber(val?.in);
    const vout = safeNumber(val?.out);
    if (vin === null || vout === null) throw new Error(`「${key}」的单价必须是 0–100000 之间的数字`);
    clean[key] = { in: vin, out: vout };
  }
  // user_prefs 一定存在（注册时建），用 UPDATE；兼容万一缺行
  await pool.query(
    `INSERT INTO user_prefs (account_id, price_overrides) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE price_overrides = VALUES(price_overrides)`,
    [accountId, JSON.stringify(clean)],
  );
  return clean;
}

/** 解析某条用量该用哪套单价：模型名覆盖 > 厂商覆盖 > 平台预设 */
export function resolvePrice(model, provider, overrides) {
  const o = overrides || {};
  const hit = o[model] || o[provider];
  if (hit) {
    return {
      in: Number(hit.in ?? 0),
      out: Number(hit.out ?? 0),
      custom: true,
    };
  }
  return { ...priceOf(model), custom: false };
}

/** 拉明细（供 CSV 与自定义单价汇总共用） */
export async function usageRows(tenantId, accountId, days = 90) {
  const span = Math.max(1, Math.min(365, Number(days) || 90));
  const [rows] = await pool.query(
    `SELECT created_at, task, model, provider,
            prompt_tokens, completion_tokens, total_tokens, cost_usd,
            cache_hit, saved_tokens
       FROM usage_logs
      WHERE tenant_id = ? AND user_id <=> ?
        AND created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
      ORDER BY id DESC LIMIT 20000`,
    [tenantId, accountId, span],
  );
  return rows;
}

/** 逐行按覆盖单价重算，给出「按你的单价」汇总 */
export function costWithPrice(row, overrides) {
  const price = resolvePrice(row.model, row.provider, overrides);
  const cny = (Number(row.prompt_tokens || 0) / 1_000_000) * price.in
    + (Number(row.completion_tokens || 0) / 1_000_000) * price.out;
  return { cny: Number(cny.toFixed(6)), price };
}

export function customSummary(rows, overrides) {
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const acc = { today: 0, month: 0, total: 0, customApplied: false };
  for (const row of rows) {
    const { cny, price } = costWithPrice(row, overrides);
    if (price.custom) acc.customApplied = true;
    const d = row.created_at instanceof Date
      ? row.created_at.toISOString().slice(0, 10)
      : String(row.created_at).slice(0, 10);
    acc.total += cny;
    if (d === today) acc.today += cny;
    if (d.slice(0, 7) === month) acc.month += cny;
  }
  return {
    today: Number(acc.today.toFixed(6)),
    month: Number(acc.month.toFixed(6)),
    total: Number(acc.total.toFixed(6)),
    customApplied: acc.customApplied,
    rows: rows.length,
  };
}

/** CSV 转义（防公式注入：以 = + - @ 开头的单元格前置单引号） */
export function csvCell(value) {
  let s = String(value ?? '');
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
