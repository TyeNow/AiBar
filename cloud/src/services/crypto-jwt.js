import crypto from 'node:crypto';
import { config } from '../config.js';

/**
 * 零依赖的 HS256 JWT 实现（用 node:crypto，避免多引一个库）。
 * 仅用于会话令牌，足够 Phase 0 使用；后续如需密钥轮换再升级。
 */
function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

export function signJwt(payload, expiresInSec = config.jwt.expiresInSec) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now, exp: now + expiresInSec };
  const data = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(body))}`;
  const sig = crypto.createHmac('sha256', config.jwt.secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyJwt(token) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const [h, p, s] = parts;
  const expected = crypto.createHmac('sha256', config.jwt.secret).update(`${h}.${p}`).digest('base64url');
  // 定长比较，防时序攻击
  const a = Buffer.from(s);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('invalid signature');
  }
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
    throw new Error('token expired');
  }
  return payload;
}
