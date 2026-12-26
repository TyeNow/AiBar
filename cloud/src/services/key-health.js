import { pool } from '../db.js';

/**
 * 密钥健康度（★★★★ H）：人人自带 Key 之后，「填错 / 余额不足 / 模型下架」
 * 会变成高频问题。这里把上游错误归成几类人看得懂的状态灯。
 *
 * 隐私红线：**绝不回显 Key、不回显完整上游响应**。
 * 所有 message 都过 sanitize()：抹掉 sk- 开头的串、URL、超长文本。
 */

export const KEY_STATUS = {
  OK: 'ok',
  INVALID_KEY: 'invalid_key',
  NO_BALANCE: 'no_balance',
  MODEL_GONE: 'model_gone',
  RATE_LIMITED: 'rate_limited',
  NETWORK: 'network',
  UNKNOWN: 'unknown',
};

const STATUS_TEXT = {
  ok: '正常',
  invalid_key: '密钥无效',
  no_balance: '余额不足',
  model_gone: '模型不可用',
  rate_limited: '调用太频繁',
  network: '网络不通',
  unknown: '状态未知',
};

/** 抹掉任何可能泄密的内容 */
export function sanitize(message) {
  let s = String(message ?? '');
  s = s.replace(/sk-[A-Za-z0-9_\-]{6,}/gi, 'sk-***');
  s = s.replace(/Bearer\s+\S+/gi, 'Bearer ***');
  s = s.replace(/https?:\/\/[^\s"']+/gi, '[接口地址]');
  s = s.replace(/[\u0000-\u001f]/g, ' ');
  return s.replace(/\s+/g, ' ').trim().slice(0, 220);
}

/** 把上游错误归类 + 给出能直接照做的提示 */
export function classifyUpstreamError(err) {
  const raw = sanitize(err instanceof Error ? err.message : String(err ?? ''));
  const low = raw.toLowerCase();
  if (/401|unauthor|invalid.*(api.?key|token)|authentication|认证|密钥无效|api key is invalid/.test(low)) {
    return { status: KEY_STATUS.INVALID_KEY, message: '这把 API Key 没被厂商接受，请到厂商控制台核对后重新粘贴。' };
  }
  if (/402|insufficient|balance|quota|欠费|余额|付费|arrears/.test(low)) {
    return { status: KEY_STATUS.NO_BALANCE, message: '厂商侧余额或额度不足，充值后即可恢复（平台不代扣）。' };
  }
  if (/404|model.*(not|doesn|unavailable|不存在|下架)|unknown model|does not exist/.test(low)) {
    return { status: KEY_STATUS.MODEL_GONE, message: '这个模型在厂商那边不可用或已下架，请在「我的模型」里换一个模型。' };
  }
  if (/429|rate.?limit|too many requests|限流|频繁/.test(low)) {
    return { status: KEY_STATUS.RATE_LIMITED, message: '厂商限流了，稍等几十秒再试；平台不替你排队。' };
  }
  if (/timeout|network|econn|fetch failed|上游调用失败|网络|超时/.test(low)) {
    return { status: KEY_STATUS.NETWORK, message: '连不上厂商接口，检查网络后点「重试」即可。' };
  }
  return { status: KEY_STATUS.UNKNOWN, message: raw ? `上次调用未成功：${raw}` : '上次调用未成功，点「重试」再看一次。' };
}

/** 记一次失败（累加 fail_count） */
export async function markKeyFailure(accountId, provider, err) {
  if (!accountId || !provider) return null;
  const { status, message } = classifyUpstreamError(err);
  await pool.query(
    `INSERT INTO key_health (account_id, provider, status, message, fail_count)
     VALUES (?, ?, ?, ?, 1)
     ON DUPLICATE KEY UPDATE
       status = VALUES(status), message = VALUES(message), fail_count = fail_count + 1`,
    [accountId, provider, status, message],
  );
  return { status, message };
}

/** 记一次成功（清掉失败状态，但不抹掉历史计数） */
export async function markKeySuccess(accountId, provider) {
  if (!accountId || !provider) return;
  await pool.query(
    `INSERT INTO key_health (account_id, provider, status, message, fail_count)
     VALUES (?, ?, ?, '', 0)
     ON DUPLICATE KEY UPDATE status = VALUES(status), message = ''`,
    [accountId, provider, KEY_STATUS.OK],
  );
}

export async function listKeyHealth(accountId) {
  const [rows] = await pool.query(
    'SELECT provider, status, message, fail_count, checked_at FROM key_health WHERE account_id = ? ORDER BY provider',
    [accountId],
  );
  return rows.map((r) => ({
    provider: r.provider,
    status: r.status,
    statusText: STATUS_TEXT[r.status] || STATUS_TEXT.unknown,
    message: r.message || '',
    failCount: Number(r.fail_count || 0),
    checkedAt: r.checked_at,
  }));
}

export { STATUS_TEXT };
