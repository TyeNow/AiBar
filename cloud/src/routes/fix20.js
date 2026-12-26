import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireAuth } from '../services/session.js';
import { pool } from '../db.js';
import { listKeyHealth } from '../services/key-health.js';
import {
  getUserPrices, saveUserPrices, usageRows, costWithPrice, customSummary, csvCell,
} from '../services/pricing.js';
import { cacheStats, clearSceneCache } from '../services/scene-cache.js';
import {
  listScenes, getScene, saveScene, updateScene, useScene, deleteScene, removeScene, libraryStats,
} from '../services/scene-library.js';
import {
  listDocs, getDoc, saveDoc, updateDoc, deleteDoc, knowledgeStats, recallKnowledge,
} from '../services/knowledge.js';

/**
 * fix20 新增接口集中注册：
 *   H 密钥健康度 / A 对账看板与 CSV / C 同题缓存统计 / B 场景云库
 *   E 轻量遥测 / G 跨设备同步 / D 版本检查
 *
 * 所有接口都在 requireAuth 之后，个人数据接口沿用 server.js 的统一防缓存头。
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, '..', '..', 'public');

function fail(reply, code, message) {
  reply.code(code);
  return { error: 'bad_request', message };
}

/** 遥测白名单：只留结构化指标，任何 Key / 题目原文 / 自由文本都进不来 */
const METRIC_KEYS = new Set([
  'sceneGenerateMs', 'generateCount', 'sceneCacheHit', 'labOpenCount', 'ballTapCount',
  'liveOpenCount', 'upstreamErrors', 'networkErrors', 'crashCount', 'startupMs',
  'slideshowDetected', 'inClassDetected', 'probeOk', 'pptRewriteCount', 'diagExportCount',
]);

function cleanMetrics(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [k, v] of Object.entries(input).slice(0, 40)) {
    if (!METRIC_KEYS.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.max(-1e9, Math.min(1e9, v));
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/** 同步：递归剥掉任何疑似密钥的字段，本地直连的 Key 绝不上云 */
function stripSecrets(value, depth = 0) {
  if (depth > 8 || value == null) return null;
  if (Array.isArray(value)) return value.slice(0, 2000).map((v) => stripSecrets(v, depth + 1));
  if (typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value).slice(0, 400)) {
    if (/apiKey|api_key|token|password|secret|passwd|credential/i.test(k)) continue;
    out[k] = stripSecrets(v, depth + 1);
  }
  return out;
}

export async function fix20Routes(fastify) {
  // ---------------------------------------------------------------- H 密钥健康度
  fastify.get('/api/me/key-health', { preHandler: requireAuth }, async (request) => {
    return { ok: true, items: await listKeyHealth(request.auth.uid) };
  });

  // ---------------------------------------------------------------- A 自定义单价
  fastify.get('/api/me/prices', { preHandler: requireAuth }, async (request) => {
    return { ok: true, prices: await getUserPrices(request.auth.uid) };
  });

  fastify.put('/api/me/prices', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const prices = await saveUserPrices(request.auth.uid, request.body?.prices);
      return { ok: true, prices };
    } catch (err) {
      return fail(reply, 400, err.message);
    }
  });

  /** 对账汇总：按你的单价重算今日 / 本月 / 累计 */
  fastify.get('/api/me/usage/custom', { preHandler: requireAuth }, async (request) => {
    const prices = await getUserPrices(request.auth.uid);
    const rows = await usageRows(request.auth.tid, request.auth.uid, 90);
    return { ok: true, prices, custom: customSummary(rows, prices) };
  });

  /** CSV 导出：带 BOM，Excel 直接打开不乱码；公式注入已转义 */
  fastify.get('/api/me/usage/export', { preHandler: requireAuth }, async (request, reply) => {
    const prices = await getUserPrices(request.auth.uid);
    const rows = await usageRows(
      request.auth.tid,
      request.auth.uid,
      Number(request.query?.days || 90),
    );
    const header = ['时间', '用途', '模型', '服务商', '输入 tokens', '输出 tokens',
      '合计 tokens', '平台估算(元)', '按你的单价(元)', '同题缓存命中', '省下 tokens'];
    const lines = [header.map(csvCell).join(',')];
    for (const r of rows) {
      const { cny } = costWithPrice(r, prices);
      lines.push([
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        r.task, r.model, r.provider || '',
        r.prompt_tokens, r.completion_tokens, r.total_tokens,
        Number(r.cost_usd ?? 0).toFixed(6), cny.toFixed(6),
        Number(r.cache_hit) ? '是' : '否', r.saved_tokens || 0,
      ].map(csvCell).join(','));
    }
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="aibar-usage-${stamp}.csv"`);
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  });

  // ---------------------------------------------------------------- C 同题缓存
  fastify.get('/api/me/cache', { preHandler: requireAuth }, async (request) => {
    return { ok: true, cache: await cacheStats(request.auth.uid) };
  });

  fastify.post('/api/me/cache/clear', { preHandler: requireAuth }, async (request) => {
    return { ok: true, cleared: await clearSceneCache(request.auth.uid) };
  });

  // ---------------------------------------------------------------- B 场景云库
  // 注意：静态段 /stats 必须注册在 /:id 之前
  fastify.get('/api/scenes/stats', { preHandler: requireAuth }, async (request) => {
    return { ok: true, stats: await libraryStats(request.auth.uid) };
  });

  fastify.get('/api/scenes', { preHandler: requireAuth }, async (request) => {
    const q = request.query || {};
    const items = await listScenes({
      accountId: request.auth.uid,
      scope: ['mine', 'shared', 'all'].includes(q.scope) ? q.scope : 'mine',
      q: q.q || '',
      subject: q.subject || '',
      limit: Number(q.limit || 60),
    });
    return { ok: true, items };
  });

  fastify.post('/api/scenes', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const r = await saveScene({
        ownerId: request.auth.uid,
        scene: request.body?.scene,
        visibility: request.body?.visibility,
      });
      return { ok: true, ...r };
    } catch (err) {
      return fail(reply, 400, err.message);
    }
  });

  fastify.get('/api/scenes/:id', { preHandler: requireAuth }, async (request, reply) => {
    const item = await getScene(request.auth.uid, request.params.id);
    if (!item) return fail(reply, 404, '场景不存在或不可见');
    return { ok: true, item };
  });

  fastify.put('/api/scenes/:id', { preHandler: requireAuth }, async (request, reply) => {
    try {
      return { ok: true, item: await updateScene(request.auth.uid, request.params.id, request.body || {}) };
    } catch (err) {
      return fail(reply, 400, err.message);
    }
  });

  fastify.post('/api/scenes/:id/use', { preHandler: requireAuth }, async (request, reply) => {
    try {
      return { ok: true, item: await useScene(request.auth.uid, request.params.id) };
    } catch (err) {
      return fail(reply, 404, err.message);
    }
  });

  fastify.delete('/api/scenes/:id', { preHandler: requireAuth }, async (request, reply) => {
    try {
      await deleteScene(request.auth.uid, request.params.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, 404, err.message);
    }
  });

  /** 管理员下架共享场景（不改内容，只打标记） */
  fastify.post('/api/scenes/:id/remove', { preHandler: requireAuth }, async (request, reply) => {
    if (request.auth.role !== 'owner') return fail(reply, 403, '只有管理员可以下架');
    return { ok: true, removed: await removeScene(request.params.id) };
  });

  // ---------------------------------------------------------------- 校本知识库
  /**
   * fix21 / 校本知识库（★★★）：老师上传校本资料，生成场景时按学科 + 关键词召回。
   * 资料默认私有；共享要显式（visibility=shared）。
   */
  fastify.get('/api/knowledge', { preHandler: requireAuth }, async (request) => {
    const scope = request.query?.scope === 'shared' ? 'shared' : 'mine';
    const subject = request.query?.subject ? String(request.query.subject).slice(0, 32) : null;
    const items = await listDocs({ ownerId: request.auth.uid, scope, subject });
    return { ok: true, items };
  });

  fastify.post('/api/knowledge', { preHandler: requireAuth }, async (request, reply) => {
    const b = request.body || {};
    try {
      const item = await saveDoc({
        ownerId: request.auth.uid,
        title: b.title,
        subject: b.subject ?? null,
        content: b.content,
        tags: b.tags ?? '',
        visibility: b.visibility === 'shared' ? 'shared' : 'private',
      });
      return { ok: true, item };
    } catch (err) {
      return fail(reply, 400, err.message);
    }
  });

  fastify.get('/api/knowledge/:id', { preHandler: requireAuth }, async (request, reply) => {
    const item = await getDoc(request.auth.uid, Number(request.params.id));
    if (!item) return fail(reply, 404, '资料不存在');
    return { ok: true, item };
  });

  fastify.put('/api/knowledge/:id', { preHandler: requireAuth }, async (request, reply) => {
    const item = await updateDoc(request.auth.uid, Number(request.params.id), request.body || {});
    if (!item) return fail(reply, 404, '资料不存在或无权修改');
    return { ok: true, item };
  });

  fastify.delete('/api/knowledge/:id', { preHandler: requireAuth }, async (request, reply) => {
    const ok = await deleteDoc(request.auth.uid, Number(request.params.id));
    if (!ok) return fail(reply, 404, '资料不存在或无权删除');
    return { ok: true };
  });

  fastify.get('/api/knowledge/stats', { preHandler: requireAuth }, async (request) => ({
    ok: true,
    stats: await knowledgeStats(request.auth.uid),
  }));

  /** 预览召回效果：老师在网页上能直接看到「这道题会召回哪几段」 */
  fastify.post('/api/knowledge/recall', { preHandler: requireAuth }, async (request) => {
    const b = request.body || {};
    const items = await recallKnowledge({
      ownerId: request.auth.uid,
      subject: b.subject ?? null,
      queryText: String(b.text || '').slice(0, 2000),
      limit: Math.min(Number(b.limit) || 4, 8),
    });
    return { ok: true, items };
  });

  // ---------------------------------------------------------------- E 轻量遥测
  fastify.post('/api/telemetry', { preHandler: requireAuth }, async (request) => {
    const b = request.body || {};
    const kind = String(b.kind || 'diagnostics').slice(0, 32);
    const metrics = cleanMetrics(b.metrics);
    await pool.query(
      `INSERT INTO telemetry_events (account_id, kind, app_version, platform, metrics)
       VALUES (?, ?, ?, ?, ?)`,
      [
        request.auth.uid,
        kind,
        String(b.appVersion || '').slice(0, 32) || null,
        String(b.platform || '').slice(0, 16) || null,
        JSON.stringify(metrics),
      ],
    );
    return { ok: true };
  });

  fastify.get('/api/admin/telemetry', { preHandler: requireAuth }, async (request, reply) => {
    if (request.auth.role !== 'owner') return fail(reply, 403, '只有管理员可看');
    const [rows] = await pool.query(
      `SELECT kind, COUNT(*) AS events,
              COUNT(DISTINCT account_id) AS accounts,
              MAX(created_at) AS last_at
         FROM telemetry_events
        WHERE created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)
        GROUP BY kind ORDER BY events DESC`,
    );
    const [recent] = await pool.query(
      `SELECT id, account_id, kind, app_version, platform, metrics, created_at
         FROM telemetry_events ORDER BY id DESC LIMIT 30`,
    );
    return {
      ok: true,
      kinds: rows.map((r) => ({ kind: r.kind, events: Number(r.events), accounts: Number(r.accounts), lastAt: r.last_at })),
      recent: recent.map((r) => ({
        id: Number(r.id), kind: r.kind, appVersion: r.app_version,
        platform: r.platform, createdAt: r.created_at,
        metrics: (() => { try { return JSON.parse(r.metrics || '{}'); } catch { return {}; } })(),
      })),
    };
  });

  // ---------------------------------------------------------------- G 跨设备同步
  fastify.get('/api/me/sync', { preHandler: requireAuth }, async (request) => {
    const [rows] = await pool.query(
      'SELECT payload, revision, updated_at FROM user_sync WHERE account_id = ?',
      [request.auth.uid],
    );
    const r = rows[0];
    let payload = null;
    if (r?.payload) {
      try { payload = JSON.parse(r.payload); } catch { payload = null; }
    }
    return { ok: true, payload, revision: Number(r?.revision ?? 0), updatedAt: r?.updated_at ?? null };
  });

  fastify.put('/api/me/sync', { preHandler: requireAuth }, async (request, reply) => {
    const cleaned = stripSecrets(request.body?.payload);
    if (!cleaned || typeof cleaned !== 'object') return fail(reply, 400, '同步内容不是合法对象');
    const json = JSON.stringify(cleaned);
    if (json.length > 512_000) return fail(reply, 413, '同步内容过大（上限 500 KB）');
    await pool.query(
      `INSERT INTO user_sync (account_id, payload, revision) VALUES (?, ?, 1)
       ON DUPLICATE KEY UPDATE payload = VALUES(payload), revision = revision + 1`,
      [request.auth.uid, json],
    );
    const [rows] = await pool.query('SELECT revision, updated_at FROM user_sync WHERE account_id = ?', [request.auth.uid]);
    return { ok: true, revision: Number(rows[0]?.revision ?? 1), updatedAt: rows[0]?.updated_at ?? null };
  });

  // ---------------------------------------------------------------- D 版本检查
  fastify.get('/api/update/check', { preHandler: requireAuth }, async () => {
    let latest = null;
    try {
      latest = JSON.parse(fs.readFileSync(path.join(publicDir, 'update', 'latest.json'), 'utf8'));
    } catch {
      latest = null;
    }
    return {
      ok: true,
      latest: latest || {
        version: 'Valpha-fix20',
        url: '/console/',
        notes: '当前为最新版本',
      },
    };
  });
}
