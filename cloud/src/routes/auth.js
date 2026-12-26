import { config, authMode, bootstrapConfigured, gatewayConfigured } from '../config.js';
import {
  findByLoginName,
  getAccountById,
  touchLastLogin,
  findOrCreateFromHalo,
  createAccount,
} from '../services/accounts.js';
import { verifyCredentials, HALO_MODES } from '../services/halo-auth.js';
import { registerAccount } from '../services/user-space.js';
import { validatePasswordStrength, verifyPassword as checkHash } from '../services/password.js';
import { signJwt, verifyJwt } from '../services/crypto-jwt.js';
import { requireAuth, getToken } from '../services/session.js';

/**
 * 账号密码认证（Vbeta · 全国推广）。
 *
 * 旧 Gitee OAuth 设备流已全部移除。登录流程：
 *   网页后台 / 桌面端 POST 账号密码 → HALO_AUTH_MODE 决定去哪验（本地 / Halo）
 *   → 校验通过则在本系统建/更新 shadow 账号 → 签本地 JWT。
 * Halo 只作身份源，网关会话不依赖 Halo 在线。
 */

function setAuthCookie(reply, token) {
  reply.header(
    'Set-Cookie',
    `aibar_token=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${config.jwt.expiresInSec}`,
  );
}

function clearAuthCookie(reply) {
  reply.header('Set-Cookie', 'aibar_token=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
}

function publicUser(u) {
  return {
    id: u.id,
    tenantId: u.tenantId ?? u.tenant_id,
    loginName: u.loginName ?? u.login_name,
    displayName: u.displayName ?? u.display_name,
    role: u.role,
    authSource: u.authSource ?? u.auth_source ?? null,
  };
}

// ---- 登录失败限流（按 IP + 登录名，进程内；多实例部署时换 Redis 即可） ----
const failures = new Map();

function guardKey(request, loginName) {
  const ip = request.ip || 'unknown';
  return `${ip}:${loginName}`;
}

function isLocked(request, loginName) {
  const k = guardKey(request, loginName);
  const rec = failures.get(k);
  if (!rec) return false;
  if (Date.now() - rec.firstAt > config.loginGuard.windowMs) {
    failures.delete(k);
    return false;
  }
  return rec.count >= config.loginGuard.maxFailures;
}

function noteFailure(request, loginName) {
  const k = guardKey(request, loginName);
  const rec = failures.get(k);
  if (!rec || Date.now() - rec.firstAt > config.loginGuard.windowMs) {
    failures.set(k, { count: 1, firstAt: Date.now() });
  } else {
    rec.count += 1;
  }
}

function clearFailures(request, loginName) {
  failures.delete(guardKey(request, loginName));
}

/** 防时序枚举：无论账号是否存在，都跑一次等价成本的哈希运算。 */
const DUMMY_HASH = 'scrypt$16384$8$1$YQAAAAAAAAAAAAAAAAAAAAAA$YQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
function burnDummyCycle(password) {
  try {
    checkHash(password, DUMMY_HASH);
  } catch {
    /* 仅用于均衡耗时 */
  }
}

export async function authRoutes(fastify) {
  /** 登录页/桌面端用它决定提示文案；不泄露任何密钥。 */
  fastify.get('/api/auth/mode', async () => ({
    ok: true,
    mode: authMode(),
    haloLogin: authMode() !== 'local',
    label: authMode() === 'local' ? '账号密码登录' : 'Halo 账号登录',
    bootstrapConfigured: bootstrapConfigured(),
    gatewayConfigured: gatewayConfigured(),
    supportedModes: HALO_MODES,
  }));

  fastify.post('/api/auth/login', async (request, reply) => {
    const { username, password } = request.body || {};
    const loginName = String(username ?? '').trim().toLowerCase();
    if (!loginName || typeof password !== 'string' || !password) {
      reply.code(400);
      return { error: 'missing_fields', message: '请输入账号和密码' };
    }
    if (isLocked(request, loginName)) {
      reply.code(429);
      return {
        error: 'too_many_attempts',
        message: `连续输错 ${config.loginGuard.maxFailures} 次，请 ${Math.round(config.loginGuard.windowMs / 60000)} 分钟后再试`,
      };
    }

    const local = await findByLoginName(loginName);
    if (!local) burnDummyCycle(password);
    if (local && local.status !== 'active') {
      reply.code(403);
      return { error: 'account_disabled', message: '该账号已停用，请联系管理员' };
    }

    const verdict = await verifyCredentials(loginName, password, local);
    if (!verdict.ok) {
      noteFailure(request, loginName);
      reply.code(401);
      return { error: 'invalid_credentials', message: verdict.reason || '账号或密码错误' };
    }

    let account = local;
    if (!account) {
      // Halo 校验通过、本地还没建过账号 → 自动建 shadow 账号（不保存 Halo 密码）
      try {
        account = await findOrCreateFromHalo(loginName, loginName);
      } catch (err) {
        reply.code(500);
        return { error: 'account_provision_failed', message: err.message };
      }
    }
    await touchLastLogin(account.id);
    clearFailures(request, loginName);

    const token = signJwt({
      uid: account.id,
      tid: account.tenantId ?? account.tenant_id,
      role: account.role,
    });
    setAuthCookie(reply, token);
    return { ok: true, token, user: publicUser(account), mode: authMode() };
  });

  /** 当前登录态（Bearer 或 cookie 均可）。 */
  fastify.get('/api/me', async (request, reply) => {
    const token = getToken(request);
    if (!token) {
      reply.code(401);
      return { error: 'unauthenticated' };
    }
    try {
      const payload = verifyJwt(token);
      const user = await getAccountById(payload.uid);
      if (!user) {
        reply.code(401);
        return { error: 'user_not_found' };
      }
      if (user.status !== 'active') {
        reply.code(403);
        return { error: 'account_disabled' };
      }
      return { ok: true, user: publicUser(user), mode: authMode() };
    } catch (err) {
      reply.code(401);
      return { error: 'invalid_token', message: err.message };
    }
  });

  /** 改自己的密码（登录后可用；Halо 模式下会额外落一个本地密码作为备份身份）。 */
  fastify.post('/api/auth/password', { preHandler: requireAuth }, async (request, reply) => {
    const { oldPassword, newPassword } = request.body || {};
    const weak = validatePasswordStrength(newPassword);
    if (weak) {
      reply.code(400);
      return { error: 'weak_password', message: weak };
    }
    const account = await findByLoginName((await getAccountById(request.auth.uid))?.loginName || '');
    if (!account) {
      reply.code(404);
      return { error: 'user_not_found' };
    }
    if (account.password_hash || account.passwordHash) {
      const ok = checkHash(String(oldPassword ?? ''), account.password_hash || account.passwordHash);
      if (!ok) {
        reply.code(401);
        return { error: 'invalid_credentials', message: '原密码不正确' };
      }
    }
    // 复用 accounts 服务的写入口径
    const { updateAccountPassword } = await import('../services/accounts.js');
    await updateAccountPassword(account.id, String(newPassword));
    return { ok: true };
  });

  /**
   * 自助注册（开放，无需登录）。
   *
   * 一个账号 = 一个独立空间：注册完立刻能登录，然后自己在网页上填 API Key、
   * 勾选要用的模型。平台不预先分配任何东西，也不要求用户理解「租户」。
   */
  fastify.post('/api/auth/register', async (request, reply) => {
    const { username, password, displayName } = request.body || {};
    const loginName = String(username ?? '').trim().toLowerCase();
    if (!loginName || typeof password !== 'string' || !password) {
      reply.code(400);
      return { error: 'missing_fields', message: '请填写账号和密码' };
    }
    try {
      const created = await registerAccount({ loginName, password, displayName });
      await touchLastLogin(created.id);
      const token = signJwt({ uid: created.id, tid: created.tenantId, role: created.role });
      setAuthCookie(reply, token);
      return { ok: true, token, user: publicUser(created) };
    } catch (err) {
      reply.code(400);
      return { error: 'register_failed', message: err.message };
    }
  });

  /** 管理员建号（保留：学校可以替老师批量开号，不用老师自己注册）。 */
  fastify.post('/api/auth/admin-create', { preHandler: requireAuth }, async (request, reply) => {
    const auth = request.auth;
    if (!['owner', 'admin'].includes(auth.role)) {
      reply.code(403);
      return { error: 'forbidden', message: '只有管理员可以创建账号' };
    }
    const { loginName, displayName, password, role, tenantId } = request.body || {};
    const weak = validatePasswordStrength(password);
    if (weak) {
      reply.code(400);
      return { error: 'weak_password', message: weak };
    }
    const targetRole = auth.role === 'admin' ? 'teacher' : (role === 'admin' ? 'admin' : 'teacher');
    const targetTenant = auth.role === 'admin' ? auth.tid : (tenantId || auth.tid);
    try {
      const created = await createAccount({
        tenantId: targetTenant,
        loginName,
        displayName,
        password: String(password),
        role: targetRole,
        authSource: authMode() === 'local' ? 'local' : 'hybrid',
      });
      return { ok: true, user: publicUser(created) };
    } catch (err) {
      reply.code(400);
      return { error: 'create_failed', message: err.message };
    }
  });

  fastify.post('/api/auth/logout', async (_request, reply) => {
    clearAuthCookie(reply);
    return { ok: true };
  });
}
