import { pool } from '../db.js';
import { requireAuth } from '../services/session.js';
import {
  listAccounts,
  createAccount,
  setAccountStatus,
  updateAccountPassword,
  deleteAccount,
} from '../services/accounts.js';
import { listModelRoutes, listProviderKeys } from '../services/providers.js';
import {
  listEffectivePolicies,
  upsertSubjectPolicy,
  deleteSubjectPolicy,
  getTenantSettings,
  upsertTenantSettings,
  knownSubjects,
} from '../services/subject-policies.js';
import { config } from '../config.js';

/**
 * 网页版管理后台的 JSON 接口（仅 owner / admin）。
 * 密钥类操作仍在 admin-gateway.js；这里管账号、学科策略、租户策略与概览。
 */

function assertManager(request, reply) {
  if (!['owner', 'admin'].includes(request.auth?.role)) {
    reply.code(403);
    return false;
  }
  return true;
}

function tenantScope(request, bodyTenantId) {
  // owner 可跨租户管理；admin 永远只能动自己租户
  return request.auth.role === 'owner' && bodyTenantId ? Number(bodyTenantId) : request.auth.tid;
}

export async function adminConsoleRoutes(fastify) {
  fastify.get('/api/admin/overview', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    const [routes] = await Promise.all([listModelRoutes()]);
    const [[accRow]] = await pool.query('SELECT COUNT(*) AS n FROM accounts');
    const [[keyRow]] = await pool.query('SELECT COUNT(DISTINCT account_id) AS n FROM user_keys WHERE is_active = 1');
    const [[modelRow]] = await pool.query('SELECT COUNT(*) AS n FROM user_models WHERE is_enabled = 1');
    const activeScene = routes.filter((r) => r.is_active && r.modality === 'scene').length;
    // fix20：统计卡不再展示「平台额度 / 托管密钥数」，改展示场景资产与缓存条目
    const countSafe = async (sql) => {
      try {
        const [[r]] = await pool.query(sql);
        return Number(r?.n ?? 0);
      } catch {
        return 0; // 迁移尚未跑过时也不该让总览页 500
      }
    };
    const [scenes, cacheEntries] = await Promise.all([
      countSafe("SELECT COUNT(*) AS n FROM scene_library WHERE review_status != 'removed'"),
      countSafe('SELECT COUNT(*) AS n FROM scene_cache'),
    ]);
    return {
      ok: true,
      stats: {
        accounts: Number(accRow?.n ?? 0),
        usersWithKey: Number(keyRow?.n ?? 0),
        userModels: Number(modelRow?.n ?? 0),
        platformRoutes: routes.length,
        activeSceneRoutes: activeScene,
        scenes,
        cacheEntries,
      },
    };
  });

  // ---- 账号 ----
  fastify.get('/api/admin/accounts', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    return { ok: true, accounts: await listAccounts(request.auth.tid, request.auth.role) };
  });

  fastify.post('/api/admin/accounts', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    const { loginName, displayName, password, role, tenantId } = request.body || {};
    try {
      const created = await createAccount({
        tenantId: tenantScope(request, tenantId),
        loginName,
        displayName,
        password: String(password ?? ''),
        role: request.auth.role === 'admin' ? 'teacher' : (role === 'admin' ? 'admin' : 'teacher'),
        authSource: config.halo.mode === 'local' ? 'local' : 'hybrid',
      });
      return { ok: true, account: created };
    } catch (err) {
      reply.code(400);
      return { error: 'create_failed', message: err.message };
    }
  });

  fastify.patch('/api/admin/accounts/:id/status', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    try {
      const ok = await setAccountStatus(Number(request.params.id), request.body?.status);
      if (!ok) {
        reply.code(404);
        return { error: 'not_found' };
      }
      return { ok: true };
    } catch (err) {
      reply.code(400);
      return { error: 'bad_request', message: err.message };
    }
  });

  fastify.post('/api/admin/accounts/:id/password', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    try {
      const ok = await updateAccountPassword(Number(request.params.id), String(request.body?.password ?? ''));
      if (!ok) {
        reply.code(404);
        return { error: 'not_found' };
      }
      return { ok: true };
    } catch (err) {
      reply.code(400);
      return { error: 'bad_request', message: err.message };
    }
  });

  fastify.delete('/api/admin/accounts/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    if (Number(request.params.id) === request.auth.uid) {
      reply.code(400);
      return { error: 'cannot_delete_self', message: '不能删除当前登录的账号' };
    }
    const ok = await deleteAccount(Number(request.params.id));
    if (!ok) {
      reply.code(404);
      return { error: 'not_found' };
    }
    return { ok: true };
  });

  // ---- 学科策略 ----
  fastify.get('/api/admin/subject-policies', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    const tid = tenantScope(request, request.query?.tenantId);
    const settings = await getTenantSettings(tid);
    const routes = await listModelRoutes();
    const defaultRoute = settings.defaultSceneRoute || routes.find((r) => r.is_active && r.modality === 'scene')?.name || '';
    return {
      ok: true,
      subjects: knownSubjects(),
      policies: await listEffectivePolicies(tid, routes.filter((r) => r.is_active).map((r) => r.name), defaultRoute),
      availableRoutes: routes.filter((r) => r.is_active).map((r) => ({ name: r.name, modality: r.modality, model: r.model, hosted: !!r.hosted })),
      settings,
    };
  });

  fastify.put('/api/admin/subject-policies/:subject', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    const tid = tenantScope(request, request.body?.tenantId);
    try {
      await upsertSubjectPolicy(tid, { subject: request.params.subject, ...request.body });
      return { ok: true };
    } catch (err) {
      reply.code(400);
      return { error: 'bad_request', message: err.message };
    }
  });

  fastify.delete('/api/admin/subject-policies/:subject', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    const ok = await deleteSubjectPolicy(tenantScope(request, request.query?.tenantId), request.params.subject);
    return { ok, deleted: ok };
  });

  // ---- 租户策略 ----
  fastify.get('/api/admin/settings', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    return { ok: true, settings: await getTenantSettings(tenantScope(request, request.query?.tenantId)) };
  });

  fastify.put('/api/admin/settings', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertManager(request, reply)) return;
    const tid = tenantScope(request, request.body?.tenantId);
    if (request.body?.tenantId && request.auth.role !== 'owner') {
      reply.code(403);
      return { error: 'forbidden' };
    }
    await upsertTenantSettings(tid, request.body || {});
    return { ok: true };
  });
}
