/**
 * failure-reports.js —— 匿名结构化失败报告（fix24）。
 *
 * 设计要点：**这里不是日志收集器**。客户端只能提交枚举化的错误码与结构缺口，
 * 服务端再用白名单逐字段过一遍。任何自由文本（错误消息、堆栈、题目、路径、
 * 截图、Key）都没有合法字段可落，即使请求体里塞了也会被整个丢弃。
 *
 * 之所以这么严：失败信息最容易夹带内容——「模型返回了 XXX」「打回原因：YYY」
 * 一旦原样入库，题目原文就可能跟着进来。K12 项目宁可少收信息，也不冒这个险。
 */
import { pool } from '../db.js';

const KINDS = new Set(['scene_generation_failed', 'app_crash']);
const STAGES = new Set([
  'screenshot', 'community_lookup', 'cloud_generate', 'parse_scene',
  'open_lab', 'main_process', 'renderer', 'unknown',
]);
const ERROR_CODES = new Set([
  'no_model_response', 'upstream_timeout', 'upstream_error', 'upstream_auth',
  /** Vbeta / #69：上游输出被 max_tokens 截断，半截 JSON；单独统计以便调输出上限 */
  'upstream_truncated',
  'parse_rejected', 'parse_crashed', 'no_api_key', 'screenshot_failed',
  'cancelled', 'uncaught_exception', 'unhandled_rejection',
  'renderer_crashed', 'renderer_gone', 'unknown',
]);
const GAP_CODES = new Set([
  'empty_scene', 'few_solids', 'few_kinds', 'few_readouts', 'no_param_ref',
  'no_volume', 'too_many_labels', 'bad_expr', 'unknown',
]);
const PLATFORMS = new Set(['win32', 'darwin', 'linux']);

const pick = (set, v, fallback) => (set.has(String(v ?? '')) ? String(v) : fallback);
const clampInt = (v, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : 0;
};

/**
 * 把任意请求体收敛成一条**只含枚举与数字**的记录。
 * 导出给测试直接调用，保证「塞什么都进不来」这点是可验证的。
 */
export function normalizeFailureReport(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const version = String(b.appVersion ?? '');
  const subject = String(b.subject ?? '');
  const gaps = Array.isArray(b.gapCodes) ? b.gapCodes : [];
  return {
    kind: pick(KINDS, b.kind, 'unknown'),
    stage: pick(STAGES, b.stage, 'unknown'),
    errorCode: pick(ERROR_CODES, b.errorCode, 'unknown'),
    gapCodes: [...new Set(gaps.map((g) => pick(GAP_CODES, g, 'unknown')))].slice(0, 6),
    appVersion: /^[A-Za-z0-9._-]{1,40}$/.test(version) ? version : '',
    platform: pick(PLATFORMS, b.platform, ''),
    // 学科只放行中文/字母/数字，长度 32；任何 URL、路径、句子都过不了
    subject: /^[\u4e00-\u9fffA-Za-z0-9_-]{0,32}$/.test(subject) ? subject : '',
    elapsedMs: clampInt(b.elapsedMs, 0, 600_000),
    attempt: clampInt(b.attempt, 0, 10),
  };
}

export async function recordFailureReport(body) {
  const r = normalizeFailureReport(body);
  await pool.query(
    `INSERT INTO failure_reports
       (kind, stage, error_code, gap_codes, app_version, platform, subject, elapsed_ms, attempt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      r.kind, r.stage, r.errorCode, r.gapCodes.join(','), r.appVersion,
      r.platform, r.subject, r.elapsedMs, r.attempt,
    ],
  );
  return r;
}

/** 管理员看板：按错误码/阶段/学科聚合 + 最近若干条（全部是枚举与数字） */
export async function failureReportStats(days = 30) {
  const d = clampInt(days, 1, 365);
  const [byCode] = await pool.query(
    `SELECT error_code AS code, COUNT(*) AS n, ROUND(AVG(elapsed_ms)) AS avgMs
       FROM failure_reports WHERE created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
      GROUP BY error_code ORDER BY n DESC LIMIT 20`,
    [d],
  );
  const [byStage] = await pool.query(
    `SELECT stage, COUNT(*) AS n FROM failure_reports
      WHERE created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
      GROUP BY stage ORDER BY n DESC LIMIT 20`,
    [d],
  );
  const [bySubject] = await pool.query(
    `SELECT subject, COUNT(*) AS n FROM failure_reports
      WHERE created_at >= DATE_SUB(NOW(), INTERVAL ? DAY) AND subject <> ''
      GROUP BY subject ORDER BY n DESC LIMIT 20`,
    [d],
  );
  const [recent] = await pool.query(
    `SELECT kind, stage, error_code, gap_codes, app_version, platform, subject,
            elapsed_ms, attempt, created_at
       FROM failure_reports ORDER BY id DESC LIMIT 30`,
  );
  const [totals] = await pool.query(
    `SELECT COUNT(*) AS total,
            SUM(kind = 'scene_generation_failed') AS generationFailures,
            SUM(kind = 'app_crash') AS crashes
       FROM failure_reports WHERE created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)`,
    [d],
  );
  const t = Array.isArray(totals) ? totals[0] : {};
  return {
    ok: true,
    days: d,
    total: Number(t.total || 0),
    generationFailures: Number(t.generationFailures || 0),
    crashes: Number(t.crashes || 0),
    byCode: (byCode || []).map((r) => ({ code: r.code, n: Number(r.n), avgMs: Number(r.avgMs || 0) })),
    byStage: (byStage || []).map((r) => ({ stage: r.stage, n: Number(r.n) })),
    bySubject: (bySubject || []).map((r) => ({ subject: r.subject, n: Number(r.n) })),
    recent: (recent || []).map((r) => ({
      kind: r.kind, stage: r.stage, errorCode: r.error_code,
      gapCodes: String(r.gap_codes || '').split(',').filter(Boolean),
      appVersion: r.app_version, platform: r.platform, subject: r.subject,
      elapsedMs: Number(r.elapsed_ms), attempt: Number(r.attempt), createdAt: r.created_at,
    })),
  };
}

export const FAILURE_ENUMS = { KINDS, STAGES, ERROR_CODES, GAP_CODES };
