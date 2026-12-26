import { requireAuth } from '../services/session.js';
import { listModelRoutes } from '../services/providers.js';
import { getAccountById } from '../services/accounts.js';
import { knownSubjects } from '../services/subject-policies.js';
import { getQuota } from '../services/usage.js';
import {
  listUserModels,
  userDefaultSceneKey,
  getPrefs,
  usableModelsOf,
} from '../services/user-space.js';
import { config } from '../config.js';

/**
 * 桌面端运行时配置下发（只读）。
 *
 * 三条硬边界（全国推广）：
 *  1. **不含任何密钥**——连 base_url、上游 model id 都不下发；
 *  2. **不含内部概念**——不下发 tenant / 租户 / 认证模式，用户在桌面端看不到这些词；
 *  3. 模型清单来自该用户自己在网页上勾选的那几个，不是平台全量目录。
 */
export async function runtimeRoutes(fastify) {
  fastify.get('/api/v1/config', { preHandler: requireAuth }, async (request) => {
    const auth = request.auth;
    const [account, models, prefs, quota, defaultKey, usable, platformRoutes] = await Promise.all([
      getAccountById(auth.uid),
      listUserModels(auth.uid),
      getPrefs(auth.uid),
      getQuota(auth.tid, auth.uid),
      userDefaultSceneKey(auth.uid),
      usableModelsOf(auth.uid),
      listModelRoutes(),
    ]);

    // 用户自己启用的模型
    const ownModels = usable.map((m) => ({
      key: m.model_key,
      name: m.display_name,
      modality: m.modality,
      ready: true,
    }));

    // 平台公共模型（管理员配的，用户没自己配 Key 时兜底）
    const platform = platformRoutes
      .filter((r) => r.is_active && !r.is_mock)
      .map((r) => ({ key: r.name, name: r.name, modality: r.modality, ready: true }));
    const fallback = platform.filter((p) => !ownModels.some((o) => o.key === p.key));

    const merged = ownModels.length > 0 ? ownModels : fallback;

    return {
      ok: true,
      version: Date.now(),
      user: {
        id: account?.id,
        loginName: account?.loginName ?? null,
        displayName: account?.displayName ?? null,
      },
      models: merged,
      defaultSceneModel: defaultKey || merged.find((m) => m.modality === 'scene')?.key || merged[0]?.key || '',
      subjects: knownSubjects(),
      // 桌面端只用来决定「设置页要不要显示模型下拉」
      features: {
        allowTeacherModelPick: prefs.allowClientPick,
        consoleUrl: config.publicBaseUrl ? `${config.publicBaseUrl}/console/` : '/console/',
      },
      quota,
      // 给桌面端一个可读的提示：还有哪些模型没配 Key
      pendingProviders: models.models
        .filter((m) => !m.ready && !m.shared)
        .map((m) => m.providerName)
        .filter((v, i, a) => a.indexOf(v) === i),
    };
  });
}
