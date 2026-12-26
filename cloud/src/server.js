import Fastify from 'fastify';
import cors from '@fastify/cors';
import { config } from './config.js';
import { authRoutes } from './routes/auth.js';
import { gatewayRoutes } from './routes/gateway.js';
import { adminGatewayRoutes } from './routes/admin-gateway.js';
import { adminConsoleRoutes } from './routes/admin-console.js';
import { runtimeRoutes } from './routes/runtime.js';
import { meRoutes } from './routes/me.js';
import { fix20Routes } from './routes/fix20.js';
import { communityRoutes } from './routes/community.js';
import { failureRoutes } from './routes/failures.js';
import { webRoutes } from './routes/web.js';
import { ensureBootstrapOwner } from './services/accounts.js';

const fastify = Fastify({ logger: true });

await fastify.register(cors, {
  origin: true, // 由前置 openresty / WAF 控制真实来源；服务本身只认 JWT
  credentials: true,
});

// 所有响应禁止缓存：带鉴权的 API 绝不能被前置 CDN/WAF 缓存
fastify.addHook('onSend', async (_request, reply, payload) => {
  reply.header('Cache-Control', 'no-store, private, no-transform');
  // 按凭据区分缓存：即使前置 CDN 忽略了 no-store，也不会把 A 的看板给 B
  reply.header('Vary', 'Authorization');
  reply.header('Pragma', 'no-cache');
  return payload;
});

// 健康检查：只回最小可用信息。
// 刻意不回 authMode / bootstrapConfigured / consoleUrl——这些是运维内部状态，
// 对外暴露等于把「认证方式」挂在公网上，与「界面不出现内部信息」的规则冲突。
fastify.get('/health', async () => ({
  ok: true,
  service: 'aibar-cloud',
  version: '0.3.0',
  time: new Date().toISOString(),
}));

// 首次部署：accounts 表为空且 .env 配了引导账密时，自动建平台 owner。
// 只在表空时生效，重启不会重复建号，也不会覆盖已在网页后台改过的密码。
try {
  const owner = await ensureBootstrapOwner();
  if (owner) fastify.log.info(`[bootstrap] 已创建引导管理员 ${owner.loginName}（租户 #${owner.tenantId}）`);
} catch (err) {
  fastify.log.error(`[bootstrap] 引导账号创建失败：${err.message}`);
}

await fastify.register(webRoutes);
await fastify.register(authRoutes);
await fastify.register(meRoutes);
await fastify.register(gatewayRoutes);
await fastify.register(adminGatewayRoutes);
await fastify.register(adminConsoleRoutes);
await fastify.register(runtimeRoutes);
await fastify.register(fix20Routes);
await fastify.register(communityRoutes);
await fastify.register(failureRoutes);

try {
  await fastify.listen({ host: config.host, port: config.port });
  fastify.log.info(`AiBAR Cloud listening on ${config.host}:${config.port}`);
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}
