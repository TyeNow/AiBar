import { requireAuth } from '../services/session.js';
import { config } from '../config.js';
import { pool } from '../db.js';
import { getAccountById } from '../services/accounts.js';
import { getQuota, usageDashboard } from '../services/usage.js';
import {
  listUserKeys,
  saveUserKey,
  deleteUserKey,
  listUserModels,
  setUserModel,
  getPrefs,
  savePrefs,
  publicCatalog,
} from '../services/user-space.js';

/**
 * 「我的空间」接口：每个登录用户只管自己的 Key、自己的模型、自己的偏好。
 *
 * 这里刻意不出现 tenant / 租户 / 认证方式这些内部概念 ——
 * 用户看到的就是「我填了几家厂商的 Key、我勾了哪几个模型」。
 */

function fail(reply, code, message) {
  reply.code(code);
  return { error: 'bad_request', message };
}

export async function meRoutes(fastify) {
  /** 预设目录（厂商 + 模型）。不含任何密钥，登录即可看。 */
  fastify.get('/api/catalog', { preHandler: requireAuth }, async () => ({ ok: true, ...publicCatalog() }));

  /** 我的空间总览：一次拿全，网页首屏只发一个请求。 */
  fastify.get('/api/me/space', { preHandler: requireAuth }, async (request) => {
    const auth = request.auth;
    const [account, keys, models, prefs, quota] = await Promise.all([
      getAccountById(auth.uid),
      listUserKeys(auth.uid),
      listUserModels(auth.uid),
      getPrefs(auth.uid),
      getQuota(auth.tid, auth.uid),
    ]);
    const enabled = models.models.filter((m) => m.enabled);
    const bootstrapName = String(config.bootstrap.username || '').trim().toLowerCase();
    const isPlatformAdmin =
      !!bootstrapName && String(account?.loginName || '').toLowerCase() === bootstrapName;
    return {
      ok: true,
      account: {
        id: account?.id,
        loginName: account?.loginName,
        displayName: account?.displayName,
        role: account?.role,
      },
      keys,
      models: models.models,
      enabledCount: enabled.length,
      sceneReady: enabled.some((m) => m.modality === 'scene'),
      prefs,
      quota,
      isPlatformAdmin,
      catalog: publicCatalog(),
    };
  });

  fastify.get('/api/me/keys', { preHandler: requireAuth }, async (request) => ({
    ok: true,
    keys: await listUserKeys(request.auth.uid),
  }));

  fastify.post('/api/me/keys', { preHandler: requireAuth }, async (request, reply) => {
    const { provider, apiKey, label } = request.body || {};
    try {
      const saved = await saveUserKey(request.auth.uid, provider, apiKey, label);
      return { ok: true, key: saved };
    } catch (err) {
      return fail(reply, 400, err.message);
    }
  });

  fastify.delete('/api/me/keys/:provider', { preHandler: requireAuth }, async (request, reply) => {
    const ok = await deleteUserKey(request.auth.uid, request.params.provider);
    if (!ok) return fail(reply, 404, '没有这家厂商的密钥');
    return { ok: true };
  });

  fastify.get('/api/me/models', { preHandler: requireAuth }, async (request) => {
    const r = await listUserModels(request.auth.uid);
    return { ok: true, ...r };
  });

  fastify.post('/api/me/models/:key', { preHandler: requireAuth }, async (request, reply) => {
    const enabled = request.body?.enabled !== false;
    try {
      const r = await setUserModel(request.auth.uid, request.params.key, enabled);
      return { ok: true, ...r };
    } catch (err) {
      return fail(reply, 400, err.message);
    }
  });

  /** 改姓名（只影响展示，不影响登录名） */
  fastify.put('/api/me/profile', { preHandler: requireAuth }, async (request, reply) => {
    const name = String(request.body?.displayName ?? '').trim().slice(0, 60);
    if (!name) return fail(reply, 400, '姓名不能为空');
    await pool.query('UPDATE accounts SET display_name = ? WHERE id = ?', [name, request.auth.uid]);
    return { ok: true, displayName: name };
  });

  fastify.put('/api/me/prefs', { preHandler: requireAuth }, async (request, reply) => {
    try {
      const prefs = await savePrefs(request.auth.uid, request.body || {});
      return { ok: true, prefs };
    } catch (err) {
      return fail(reply, 400, err.message);
    }
  });

  /**
   * 用量看板。
   *
   * 产品口径：平台不给用户设额度，只把「用了多少 token、折多少钱」摊开给你看。
   * 用户想给自己设一个阈值，走下面的 /api/me/limit。
   */
  fastify.get('/api/me/usage', { preHandler: requireAuth }, async (request) => {
    const days = Number(request.query?.days ?? 14);
    const auth = request.auth;
    const [dashboard, quota, prefs] = await Promise.all([
      usageDashboard({ tenantId: auth.tid, accountId: auth.uid, days }),
      getQuota(auth.tid, auth.uid),
      getPrefs(auth.uid),
    ]);
    return {
      ok: true,
      ...dashboard,
      today: { ...dashboard.today, ...quota },
      limit: {
        // 0 / null 一律回 null，前端据此显示「不限量」
        tokens: prefs.dailyTokenLimit || null,
        action: prefs.limitAction || 'warn',
      },
      currency: 'CNY',
    };
  });

  /** 读自设额度 */
  fastify.get('/api/me/limit', { preHandler: requireAuth }, async (request) => {
    const [prefs, quota] = await Promise.all([
      getPrefs(request.auth.uid),
      getQuota(request.auth.tid, request.auth.uid),
    ]);
    return {
      ok: true,
      limit: { tokens: prefs.dailyTokenLimit || null, action: prefs.limitAction || 'warn' },
      today: { used: quota.used, date: quota.date },
    };
  });

  /**
   * 写自设额度。
   * body: { tokens: number|null, action: 'warn'|'block' }
   * tokens 传 null / 0 表示取消上限。
   */
  fastify.put('/api/me/limit', { preHandler: requireAuth }, async (request, reply) => {
    const body = request.body || {};
    try {
      const prefs = await savePrefs(request.auth.uid, {
        dailyTokenLimit: body.tokens === undefined ? undefined : body.tokens,
        limitAction: body.action === undefined ? undefined : body.action,
      });
      return {
        ok: true,
        limit: { tokens: prefs.dailyTokenLimit || null, action: prefs.limitAction || 'warn' },
      };
    } catch (err) {
      return fail(reply, 400, err.message);
    }
  });
}
