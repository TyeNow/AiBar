/**
 * community.js —— 社区样本 / 匿名信息的 HTTP 接口（fix23 / fix25）。
 *
 * 端点，全部走 requireAuth（社区不是公开匿名写入口，防刷）：
 *   POST /api/community/lookup    题目指纹 → 命中的场景（**精确等值**，命中就不调模型）
 *   POST /api/community/samples   上报一份结构合格的样本
 *   DELETE /api/community/samples 按匿名 ID 撤回（不需要账号身份）
 *   POST /api/community/events    匿名结构化事件（白名单，不收自由文本）
 *   GET  /api/community/stats     总量与复用次数（给网页看板看效果）
 *
 * 【fix25 老师定下的硬规则】按题自动引用只能是「同一道题 100% 精确命中」。
 * 曾经存在的 /featured（列内置实验）与 /fallback（按学科抓一份相近实验顶替）
 * 已彻底删除：题目信息可以完全不一样，绝不能 50% 匹配就替换。
 * 官方预设的高中实验发布在「共享库」(scene_library, visibility=shared)，
 * 由老师主动浏览 / 手动载入，永不参与自动按题替换。
 *
 * 隐私边界：请求体里即使有人塞了题目原文 / 截图 base64 / 账号信息，
 * 这里也只取白名单字段，其余一律丢弃、不落日志、不入库。
 */
import {
  lookupCommunitySample, publishCommunitySample, withdrawCommunitySamples,
  communityStats, recordAnonymousEvent,
} from '../services/community.js';
import { requireAuth } from '../services/session.js';

const str = (v, max = 2000) => String(v ?? '').slice(0, max);

export async function communityRoutes(fastify) {
  /** 查询优先：题目指纹**精确等值**命中才回场景，调用方（桌面端）就不再调模型 */
  fastify.post('/api/community/lookup', { preHandler: requireAuth }, async (request, reply) => {
    const body = request.body || {};
    const questionKey = str(body.questionKey, 2000);
    if (!questionKey) {
      reply.code(400);
      return { ok: false, error: 'missing_question_key', message: '缺少题目指纹' };
    }
    try {
      const hit = await lookupCommunitySample(questionKey, str(body.subject, 32));
      if (!hit) return { ok: true, hit: false };
      return {
        ok: true,
        hit: true,
        scene: hit.scene,
        title: hit.title,
        hitCount: hit.hitCount,
        /** 明确告诉调用方：这次不用调模型 */
        savedModelCall: true,
        /** fix25：这是指纹精确等值命中，不是相似度 / 同学科匹配；桌面端只认这个标记 */
        exactMatch: true,
      };
    } catch (err) {
      // 查社区失败**绝不能阻断正常生成**，降级为「未命中」
      request.log.warn({ err }, 'community lookup failed, falling through to generation');
      return { ok: true, hit: false, degraded: true };
    }
  });

  fastify.post('/api/community/samples', { preHandler: requireAuth }, async (request, reply) => {
    const body = request.body || {};
    const r = await publishCommunitySample({
      questionKey: str(body.questionKey, 2000),
      subject: str(body.subject, 32),
      excerpt: str(body.excerpt, 300),
      anonymousId: str(body.anonymousId, 64),
      scene: body.scene,
    }).catch((err) => ({ ok: false, reason: err.message }));
    if (!r.ok) {
      reply.code(422);
      return { ok: false, error: 'scene_not_usable', message: r.reason };
    }
    return { ok: true, fingerprint: r.fingerprint };
  });

  fastify.delete('/api/community/samples', { preHandler: requireAuth }, async (request) => {
    const removed = await withdrawCommunitySamples(str(request.body?.anonymousId, 64)).catch(() => 0);
    return { ok: true, removed };
  });

  fastify.post('/api/community/events', { preHandler: requireAuth }, async (request, reply) => {
    const body = request.body || {};
    const ok = await recordAnonymousEvent({
      kind: str(body.kind, 40),
      appVersion: str(body.appVersion, 40),
      platform: str(body.platform, 20),
      subject: str(body.subject, 32),
    }).catch(() => false);
    if (!ok) {
      reply.code(400);
      return { ok: false, error: 'bad_event', message: '事件类型不在白名单内' };
    }
    return { ok: true };
  });

  fastify.get('/api/community/stats', { preHandler: requireAuth }, async () => {
    const stats = await communityStats().catch(() => ({ total: 0, hits: 0 }));
    return { ok: true, ...stats };
  });

  /*
   * fix25：这里**故意不再有** /featured 和 /fallback。
   * 老师明确要求：桌面端按题引用共享库内容，只能是同一道题 100% 精确命中，
   * 不要「看起来像 / 同学科 / 50% 匹配就替换」——题目的信息可以完全不一样。
   * 官方预设实验在共享库 (scene_library) 里以 visibility=shared 发布，
   * 供老师在网页 / 桌面端场景库主动浏览、手动载入。
   */
}
