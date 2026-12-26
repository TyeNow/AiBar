import { requireAuth } from '../services/session.js';
import {
  listProviderKeys,
  addProviderKey,
  deleteProviderKey,
  listModelRoutes,
  addModelRoute,
  deleteModelRoute,
} from '../services/providers.js';

/**
 * 模型网关管理接口（仅 owner 租户主可用）。
 * 密钥仅回显脱敏信息（provider / label），enc_api_key 绝不外泄。
 */

function assertOwner(request, reply) {
  if (request.auth?.role !== 'owner') {
    reply.code(403);
    return false;
  }
  return true;
}

export async function adminGatewayRoutes(fastify) {
  /**
   * fix20 / P0：平台托管密钥入口整体停用。
   * 以前这里能往 provider_keys 塞一把平台自己的 Key，让所有没填 Key 的用户静默兜底，
   * 钱从平台账号出。用户明确要求「给我取消」，所以读接口返回空、写接口直接拒绝，
   * 删除接口保留仅用于清理历史数据（表里已被 0006 迁移清空）。
   */
  fastify.get('/api/admin/provider-keys', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertOwner(request, reply)) return;
    const rows = await listProviderKeys();
    return {
      ok: true,
      disabled: true,
      notice: '平台托管密钥已停用：每位用户请填写自己的 API Key',
      keys: rows.map((r) => ({ id: r.id, provider: r.provider, label: r.label, is_active: !!r.is_active, created_at: r.created_at })),
    };
  });

  fastify.post('/api/admin/provider-keys', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertOwner(request, reply)) return;
    reply.code(403);
    return {
      error: 'hosting_disabled',
      message: '平台托管密钥已停用：每位用户请在网页「API 密钥」里填写自己的 Key',
    };
  });

  fastify.delete('/api/admin/provider-keys/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertOwner(request, reply)) return;
    const ok = await deleteProviderKey(Number(request.params.id));
    if (!ok) {
      reply.code(404);
      return { error: 'not_found' };
    }
    return { ok: true };
  });

  // ---- model routes ----
  fastify.get('/api/admin/model-routes', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertOwner(request, reply)) return;
    const rows = await listModelRoutes();
    return {
      ok: true,
      routes: rows.map((r) => ({
        id: r.id,
        name: r.name,
        modality: r.modality,
        provider: r.provider,
        base_url: r.base_url,
        model: r.model,
        mock: !!r.is_mock,
        is_active: !!r.is_active,
      })),
    };
  });

  fastify.post('/api/admin/model-routes', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertOwner(request, reply)) return;
    const { name, modality, provider, baseUrl, model, isMock } = request.body || {};
    if (!name || !provider || !baseUrl || !model) {
      reply.code(400);
      return { error: 'missing_fields', message: 'name / provider / baseUrl / model 均必填' };
    }
    try {
      const r = await addModelRoute({ name, modality, provider, baseUrl, model, isMock });
      return { ok: true, ...r };
    } catch (err) {
      reply.code(400);
      return { error: 'add_failed', message: err.message };
    }
  });

  fastify.delete('/api/admin/model-routes/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!assertOwner(request, reply)) return;
    const ok = await deleteModelRoute(Number(request.params.id));
    if (!ok) {
      reply.code(404);
      return { error: 'not_found' };
    }
    return { ok: true };
  });
}
