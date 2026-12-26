import { verifyJwt } from './crypto-jwt.js';

/**
 * 从请求里取会话令牌（Bearer 或 aibar_token cookie 均可），并校验。
 * 返回 payload { uid, tid, role } 或 null。配合 requireAuth 在路由里用。
 */

export function getToken(request) {
  const auth = request.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookie = request.headers.cookie || '';
  const m = /aibar_token=([^;]+)/.exec(cookie);
  return m ? m[1] : null;
}

export function authenticate(request) {
  const token = getToken(request);
  if (!token) return null;
  try {
    return verifyJwt(token);
  } catch {
    return null;
  }
}

/** Fastify preHandler：未登录直接 401 */
export function requireAuth(request, reply, done) {
  const payload = authenticate(request);
  if (!payload) {
    reply.code(401).send({ error: 'unauthenticated' });
    return;
  }
  request.auth = payload; // { uid, tid, role }
  done();
}
