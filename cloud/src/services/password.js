import crypto from 'node:crypto';

/**
 * 账号密码哈希：node:crypto scrypt，零第三方依赖。
 *
 * 落库格式 scrypt$N$r$p$saltBase64$hashBase64（自描述参数，日后调强度不影响旧账）。
 * 明文密码永不入库、永不写日志；校验用 timingSafeEqual 防时序侧信道。
 */

const N = 16384;
const R = 8;
const P = 1;
const KEY_LEN = 32;

export function hashPassword(plain) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(plain), salt, KEY_LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(plain, stored) {
  if (typeof stored !== 'string' || !stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (![n, r, p].every((v) => Number.isFinite(v) && v > 0)) return false;
  let expected;
  let salt;
  try {
    salt = Buffer.from(parts[4], 'base64');
    expected = Buffer.from(parts[5], 'base64');
  } catch {
    return false;
  }
  if (!expected.length || !salt.length) return false;
  const actual = crypto.scryptSync(String(plain), salt, expected.length, { N: n, r, p });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/** 密码强度基线：全国推广不允许 123456 这种。返回 null 表示通过，否则返回人话提示。 */
export function validatePasswordStrength(plain) {
  const v = String(plain ?? '');
  if (v.length < 8) return '密码至少 8 位';
  if (v.length > 128) return '密码不能超过 128 位';
  if (!/[a-zA-Z]/.test(v) || !/[0-9]/.test(v)) return '密码需同时包含字母和数字';
  return null;
}
