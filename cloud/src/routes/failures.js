/**
 * failures.js —— 匿名失败报告的 HTTP 接口（fix24）。
 *
 * POST /api/failures        桌面端上报（选通、只收枚举与数字）
 * GET  /api/admin/failures  管理员看失败分布（只有 owner）
 *
 * 这里刻意**不读 request.auth.uid**：报告表没有账号字段，匿名就是匿名，
 * 连「谁报的」都不记，避免以后被拿去做用户画像。
 */
import { recordFailureReport, failureReportStats } from '../services/failure-reports.js';
import { requireAuth } from '../services/session.js';

export async function failureRoutes(fastify) {
  fastify.post('/api/failures', { preHandler: requireAuth }, async (request) => {
    const b = request.body || {};
    // 只把白名单字段交给服务层；请求体里其它内容（题目原文、堆栈、截图…）一律不读
    await recordFailureReport({
      kind: b.kind,
      stage: b.stage,
      errorCode: b.errorCode,
      gapCodes: b.gapCodes,
      appVersion: b.appVersion,
      platform: b.platform,
      subject: b.subject,
      elapsedMs: b.elapsedMs,
      attempt: b.attempt,
    }).catch((err) => {
      request.log.warn({ err }, 'failure report write failed');
    });
    return { ok: true };
  });

  fastify.get('/api/admin/failures', { preHandler: requireAuth }, async (request, reply) => {
    if (request.auth.role !== 'owner') {
      reply.code(403);
      return { ok: false, error: 'forbidden', message: '只有管理员可看' };
    }
    return failureReportStats(request.query?.days ?? 30).catch(() => ({
      ok: false, total: 0, byCode: [], byStage: [], bySubject: [], recent: [],
    }));
  });
}
