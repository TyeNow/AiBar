import crypto from 'node:crypto';
import { config } from '../config.js';
import { verifyPassword } from './password.js';

/**
 * Halo 身份源适配器。
 *
 * 边界（全国推广的关键取舍）：Halo 是 CMS，只用来「验证这个人是谁」；
 * 网关的会话、租户、配额、模型配置一律留在本系统。这样：
 *   · Halo 短暂不可用时，已签发的 JWT 仍可用，课堂不会被卡住；
 *   · 学校/机构/班级这类租户结构不用硬塞进 Halo 的用户模型；
 *   · API Key 不进 Halo 内容表。
 *
 * 线上 Halo 版本 / 反代路径 / Basic Auth 开关各不相同，所以做成三种可切换模式，
 * 部署时设一个 HALO_AUTH_MODE 即可，不需要改代码：
 *   local        本地 scrypt 密码（默认，开箱可用，不依赖 Halo）
 *   halo-basic   Basic Auth 打到 Halo 的当前用户接口（需 Halo 开启 Basic Auth）
 *   halo-console Console 登录：/login/public-key → RSA 加密密码 → POST /login 拿 SESSION
 *
 * 三种模式校验成功后，路由层都会在 accounts 建/更新 shadow 账号并签本地 JWT。
 */

export const HALO_MODES = ['local', 'halo-basic', 'halo-console'];

function basicHeader(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

/**
 * 从 Halo「当前用户」响应里抽出真实用户名。
 * 兼容 Halo 2.x 常见形状：
 *   { metadata: { name }, spec: { displayName } }
 *   { user: { metadata: { name } } } / { data: { ... } } / { result: { ... } }
 *   { username } / { loginName } / { name }
 * 注意：spec.displayName 是显示名（可重复、可改），不能当身份；优先 metadata.name。
 */
/**
 * 识别 Halo 的内置匿名用户。
 *
 * 实测（2026-11-08，线上 Halo）：`/apis/api.console.halo.run/v1alpha1/users/-`
 * 在「无认证 / 错误密码 / 真实账号 Basic」三种情况下**都回 200**，且响应体完全相同：
 *   {"user":{"metadata":{"name":"anonymousUser","labels":{"halo.run/hidden-user":"true"}},
 *            "spec":{"disabled":true,"displayName":"Anonymous User"}},
 *    "roles":[],"passwordSet":false}
 * 即 Basic Auth 未开启时，这个端点只是把匿名当前用户吐出来，完全没有验身份。
 * 这是硬底线：哪怕 HALO_VERIFY_STRICT=false、哪怕登录名恰好叫 anonymousUser，
 * 也绝不能放行——否则等于任意密码可登录 AiBAR。
 */
export function isHaloAnonymousUser(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const candidates = [
    payload.user, payload.data?.user, payload.result?.user,
    payload.data, payload.result, payload,
  ];
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    const u = c.user && typeof c.user === 'object' ? c.user : c;
    const meta = u.metadata;
    const spec = u.spec;
    // 任一强信号即判定为匿名
    if (meta?.name === 'anonymousUser') return true;
    if (String(meta?.labels?.['halo.run/hidden-user']).toLowerCase() === 'true') return true;
    if (String(spec?.displayName).toLowerCase() === 'anonymous user') return true;
    if (spec?.disabled === true && u.kind === 'User' && !meta?.name) return true;
  }
  // 弱信号需成对出现：真用户至少会有一个角色，且 passwordSet 通常为 true
  if (payload.passwordSet === false && Array.isArray(payload.roles) && payload.roles.length === 0) return true;
  return false;
}

export function extractHaloUsername(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const pick = (obj, keys) => {
    if (!obj || typeof obj !== 'object') return null;
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'string' && v.trim() && v.trim() !== '-') return v.trim();
    }
    return null;
  };
  const roots = [payload, payload.user, payload.data, payload.data?.user, payload.result];
  for (const r of roots) {
    if (!r || typeof r !== 'object') continue;
    const found =
      pick(r.metadata, ['name']) ||
      pick(r, ['username', 'loginName', 'login_name']) ||
      pick(r.spec, ['loginName', 'username']) ||
      pick(r, ['name']);
    if (found) return found;
  }
  return null;
}

/**
 * 严格判定「这次 2xx 到底是不是真的验过了身份」。
 *
 * 为什么不能只看状态码：反代回退页、SSO 跳转页、Spring 的 whitelabel 错误页，
 * 甚至某些网关对任意 Basic 凭据都会回 200 —— 只看 2xx 就是任意密码可登录 AiBAR。
 * 因此必须：① 不是 HTML ② 能解析成对象 ③ 不是错误体 ④ 能读出用户名
 * ⑤ 严格模式下该用户名与登录名一致。
 */
export function assertHaloIdentity(raw, contentType, expectedUsername, strict = true) {
  const text = String(raw ?? '');
  if (/^\s*<(?:!doctype|html|body)/i.test(text) || /text\/html/i.test(String(contentType || ''))) {
    return {
      ok: false,
      reason: 'Halo 返回的是 HTML 页面（登录页或反代回退），不是当前用户 JSON。请检查 HALO_BASE_URL / HALO_VERIFY_PATH 是否指到了正确的后端，而不是网站首页',
    };
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'Halo 返回体不是 JSON，无法确认身份。请把 /users/- 的响应体贴给管理员核对接口路径' };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'Halo 返回体不是用户对象' };
  }
  // 典型错误体：{"status":401,"error":"Unauthorized"} / {"success":false,"message":"..."}
  if (payload.error || payload.status >= 400 || payload.success === false || payload.code >= 400) {
    return {
      ok: false,
      reason: `Halo 返回的是错误响应而非用户对象（${payload.error || payload.message || payload.status || payload.code || '未知'}）。这类响应即便 HTTP 200 也不能当作登录成功`,
    };
  }
  // 硬底线：anonymousUser 说明这次请求根本没被认证。与 HALO_VERIFY_STRICT 无关，一律拒绝。
  if (isHaloAnonymousUser(payload)) {
    return {
      ok: false,
      reason: 'Halo 返回的是内置匿名用户 anonymousUser —— 说明本次请求没有通过任何身份认证（Basic Auth 未开启，或该端点对匿名访问也放行）。请改用 HALO_AUTH_MODE=halo-console，或在 Halo 里开启 Basic Auth（halo.security.basic-auth.disabled=false）后重启 Halo',
    };
  }
  const actual = extractHaloUsername(payload);
  if (!actual) {
    if (strict) {
      return { ok: false, reason: 'Halo 响应里读不到用户名（缺 metadata.name / username），严格校验拒绝放行。请把响应体贴给管理员，或换 HALO_VERIFY_PATH 为确实返回当前用户的接口' };
    }
    return { ok: true, source: 'halo-basic', warning: 'HALO_VERIFY_STRICT=false：仅凭 2xx + JSON 放行，未校验用户名，请确认已用错误密码实测过' };
  }
  if (strict && actual !== String(expectedUsername).trim()) {
    return {
      ok: false,
      reason: `Halo 返回的用户是「${actual}」，与登录名「${String(expectedUsername).trim()}」不一致，拒绝放行（防止端点对任意凭据都回同一个用户）`,
    };
  }
  return { ok: true, source: 'halo-basic', haloUsername: actual };
}

/** Halo 2.x Basic Auth：拿账密去问「我是谁」，并严格校验返回的就是这个人。 */
async function verifyHaloBasic(username, password) {
  const base = config.halo.baseUrl.replace(/\/+$/, '');
  const path = config.halo.verifyPath;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.halo.timeoutMs);
  try {
    const res = await fetch(`${base}${path}`, {
      headers: { Authorization: basicHeader(username, password), Accept: 'application/json' },
      signal: controller.signal,
      redirect: 'manual',
    });
    // 3xx 一律不算通过：重定向到登录页说明根本没认证
    if (res.status >= 300 && res.status < 400) {
      return { ok: false, reason: `Halo 把校验请求重定向到了 ${res.headers.get('location') || '其他地址'}，说明未通过认证。请检查 HALO_VERIFY_PATH 与 Basic Auth 开关` };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: 'Halo 账号或密码错误' };
    }
    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        reason: `Halo 身份校验失败（HTTP ${res.status}）。请确认 HALO_BASE_URL、HALO_VERIFY_PATH 与 Basic Auth 开关（Halo 2.20+ 默认关闭，需 halo.security.basic-auth.disabled=false）`,
      };
    }
    const raw = await res.text().catch(() => '');
    return assertHaloIdentity(raw, res.headers.get('content-type'), username, config.halo.verifyStrict);
  } catch (err) {
    return { ok: false, reason: `无法连接 Halo（${err.message}）。已签发的会话不受影响，新登录需 Halo 可达` };
  } finally {
    clearTimeout(timer);
  }
}

function normalizePem(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s.includes('BEGIN PUBLIC KEY') || s.includes('BEGIN RSA PUBLIC KEY')) return s;
  // Halo 有些版本回的是裸 base64（DER 或 PEM body），两种都试
  try {
    const buf = Buffer.from(s, 'base64');
    const asDer = crypto.createPublicKey({ key: buf, format: 'der', type: 'spki' });
    return asDer.export({ type: 'spki', format: 'pem' });
  } catch {
    try {
      return `-----BEGIN PUBLIC KEY-----\n${s.replace(/\s/g, '').replace(/(.{64})/g, '$1\n')}\n-----END PUBLIC KEY-----`;
    } catch {
      return null;
    }
  }
}

function pickCookie(setCookie, jar) {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const line of list) {
    const pair = String(line).split(';')[0];
    const idx = pair.indexOf('=');
    if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
  }
}

/** Halo Console 表单登录：拿公钥加密密码，再走 CSRF + SESSION。 */
async function verifyHaloConsole(username, password) {
  const base = config.halo.baseUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.halo.timeoutMs);
  const jar = {};
  const cookieHeader = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  try {
    // 1) 公钥
    const pkRes = await fetch(`${base}${config.halo.publicKeyPath}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!pkRes.ok) return { ok: false, reason: `Halo 公钥接口返回 ${pkRes.status}，请检查 HALO_PUBLIC_KEY_PATH` };
    let publicKey = null;
    try {
      const j = await pkRes.json();
      publicKey = normalizePem(j.publicKey ?? j.data?.publicKey ?? j.public_key ?? j);
    } catch {
      publicKey = normalizePem(await pkRes.text().catch(() => ''));
    }
    if (!publicKey) return { ok: false, reason: 'Halo 返回的公钥无法解析，请确认 HALO_AUTH_MODE 与线上版本' };
    pickCookie(pkRes.headers.getSetCookie?.() ?? pkRes.headers.get('set-cookie'), jar);

    // 2) 登录页：拿 CSRF + 会话 cookie
    const loginPage = await fetch(`${base}${config.halo.loginPath}`, {
      headers: { Cookie: cookieHeader(), Accept: 'text/html' },
      signal: controller.signal,
      redirect: 'manual',
    });
    pickCookie(loginPage.headers.getSetCookie?.() ?? loginPage.headers.get('set-cookie'), jar);
    const html = await loginPage.text().catch(() => '');
    const csrfMatch = /name=["']_csrf["'][^>]*value=["']([^"']+)["']/.exec(html)
      || /value=["']([^"']+)["'][^>]*name=["']_csrf["']/.exec(html)
      || /"csrf"\s*:\s*"([^"]+)"/.exec(html);
    const csrf = csrfMatch?.[1] || jar['XSRF-TOKEN'] || '';

    // 3) RSA(PKCS#1 v1.5) 加密密码并 base64 —— Halo Console 的口径
    let encrypted;
    try {
      encrypted = crypto
        .publicEncrypt(
          { key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING },
          Buffer.from(String(password), 'utf8'),
        )
        .toString('base64');
    } catch (err) {
      return { ok: false, reason: `Halo 密码加密失败：${err.message}` };
    }

    const form = new URLSearchParams();
    form.set(config.halo.usernameField, username);
    form.set(config.halo.passwordField, encrypted);
    if (csrf) form.set('_csrf', csrf);

    const res = await fetch(`${base}${config.halo.loginPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: cookieHeader(),
        Accept: 'text/html,application/json',
      },
      body: form.toString(),
      signal: controller.signal,
      redirect: 'manual',
    });
    pickCookie(res.headers.getSetCookie?.() ?? res.headers.get('set-cookie'), jar);
    const location = res.headers.get('location') || '';
    const rejected = /login/i.test(location) && /error/i.test(location);
    if ((res.status === 200 || res.status === 302 || res.status === 303) && !rejected) {
      // 200 也可能是把登录页原样吐回来（校验失败）；Spring Security 甚至会给匿名请求发 SESSION。
      if (Object.keys(jar).length === 0) {
        return { ok: false, reason: 'Halo 未下发任何会话 cookie，账号或密码可能错误' };
      }
      if (!config.halo.verifyStrict) {
        return { ok: true, source: 'halo-console', warning: 'HALO_VERIFY_STRICT=false：跳过了登录后二次核验' };
      }
      // 二次核验：拿着会话再问一次「我是谁」，确认确实是这个人登录成功了。
      const who = await fetch(`${base}${config.halo.verifyPath}`, {
        headers: { Cookie: cookieHeader(), Accept: 'application/json' },
        signal: controller.signal,
        redirect: 'manual',
      });
      if (who.status < 200 || who.status >= 300) {
        return { ok: false, reason: `Halo 登录后二次核验失败（HTTP ${who.status}）。若该接口在 Console 会话下不可用，请把 HALO_VERIFY_PATH 换成能返回当前用户的接口` };
      }
      const verdict = assertHaloIdentity(
        await who.text().catch(() => ''),
        who.headers.get('content-type'),
        username,
        true,
      );
      if (verdict.ok) return { ok: true, source: 'halo-console', haloUsername: verdict.haloUsername };
      // 已经是 console 模式了，不能再让用户「改用 halo-console」——换一条准确的诊断提示
      return {
        ok: false,
        reason: /anonymousUser/.test(verdict.reason)
          ? 'Console 登录后的会话仍是 anonymousUser：表单登录没有真正建立认证会话（新版 Halo 可能改用 Bearer Token 而非 SESSION cookie，或 CSRF / 公钥路径与本版本不匹配）。请把 /login、/login/public-key 的实际响应贴给管理员核对'
          : verdict.reason,
      };
    }
    return { ok: false, reason: `Halo Console 登录失败（HTTP ${res.status}${location ? ` → ${location}` : ''}）` };
  } catch (err) {
    return { ok: false, reason: `无法连接 Halo（${err.message}）` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 统一入口。localAccount 由路由层预查出来（本地模式要用它的密码哈希；
 * accounts.findByLoginName 返回驼峰 passwordHash，这里两种写法都兼容）。
 * 返回 { ok, source } 或 { ok:false, reason }。
 */
export async function verifyCredentials(username, password, localAccount) {
  const mode = config.halo.mode;
  if (!HALO_MODES.includes(mode)) {
    return { ok: false, reason: `HALO_AUTH_MODE 配置无效（${mode}），可选：${HALO_MODES.join(' / ')}` };
  }
  // 引导管理员（bootstrap owner）永远走本地密码，不受 Halo 模式影响。
  // 原因：Halo 校验通过时自动建的 shadow 账号角色是 teacher，若所有人都走 Halo，
  // 平台后台就没有 owner 能进；Halo 宕机时也需要一条能管理租户/密钥的应急通道。
  // 前提：引导管理员的登录名不要与任何 Halo 账号重名。
  const bootstrapName = String(config.bootstrap.username || '').trim().toLowerCase();
  if (bootstrapName && String(username).trim().toLowerCase() === bootstrapName) {
    const hash = localAccount?.passwordHash ?? localAccount?.password_hash;
    if (!hash) {
      return { ok: false, reason: '引导管理员未设置本地密码，请联系平台运维' };
    }
    return verifyPassword(password, hash)
      ? { ok: true, source: 'local-bootstrap' }
      : { ok: false, reason: '账号或密码错误' };
  }

  /**
   * 本地密码优先（任何模式）。
   *
   * 为什么：加入自助注册后，用户在 AiBAR 网页上注册的账号在 Halo 里根本不存在。
   * 如果 halo 模式一律只问 Halo，这批人永远登不进来。反过来「本地密码优先」
   * 还顺带解决两件事：Halo 临时挂掉时老师仍能登录；Halo 账号与本地账号同名时
   * 以用户自己在本系统设的密码为准（更符合直觉，也更安全）。
   */
  const hash = localAccount?.passwordHash ?? localAccount?.password_hash;
  if (hash && verifyPassword(password, hash)) {
    return { ok: true, source: 'local' };
  }

  if (mode === 'halo-basic') return verifyHaloBasic(username, password);
  if (mode === 'halo-console') return verifyHaloConsole(username, password);
  if (!hash) {
    return { ok: false, reason: '该账号未设置本地密码，请联系管理员' };
  }
  return { ok: false, reason: '账号或密码错误' };
}
