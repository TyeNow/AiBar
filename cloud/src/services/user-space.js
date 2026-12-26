import { pool, tx } from '../db.js';
import { encryptSecret, decryptSecret } from './crypto-aes.js';
import { hashPassword, validatePasswordStrength } from './password.js';
import { normalizeLogin } from './accounts.js';
import { PROVIDERS, MODELS, providerById, modelByKey, modelsOf } from './catalog.js';

/**
 * 「账号即空间」——每个注册用户拥有自己的一把上游 Key、自己的一组模型。
 *
 * 关键边界：
 *  1. 用户的 Key 只有自己能改，永远不回显明文（只回 `sk-****abcd`）。
 *  2. 用户只能从 catalog.js 的预设模型里勾，不能自填 base_url / model id。
 *  3. 网关调用时 Key **只有用户自己那一把**（fix20 / P0）。平台托管 Key 已整体停用，
 *     没填 Key 的人看到的就只有「去配置」，不会有任何静默兜底、不会花平台的钱。
 *  4. 数据层仍然按 tenant 隔离（注册即建独立空间），但这是实现细节，接口层不出现 tenant。
 */

/** 脱敏：sk-abcd...wxyz → sk-a****wxyz（长度不足则全遮） */
function maskKey(plain) {
  const s = String(plain ?? '');
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

/* ============================================================ */
/* 注册                                                          */
/* ============================================================ */

async function uniqueSlug(conn, seed) {
  let base = String(seed || 'user').toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 50) || 'user';
  for (let i = 0; ; i += 1) {
    const candidate = i === 0 ? base : `${base}-${i}`;
    const [rows] = await conn.query('SELECT id FROM tenants WHERE slug = ?', [candidate]);
    if (rows.length === 0) return candidate;
  }
}

/**
 * 自助注册：一个账号 = 一个独立空间 + 自己的 Key + 自己的模型。
 * 角色固定 owner（自己空间的管理员），不是平台管理员。
 */
export async function registerAccount({ loginName, password, displayName }) {
  const login = normalizeLogin(loginName);
  if (!login) throw new Error('请输入账号');
  if (!/^[a-z0-9._-]{3,32}$/.test(login)) {
    throw new Error('账号只能用小写字母、数字、点、下划线或短横线，3–32 位');
  }
  const weak = validatePasswordStrength(password);
  if (weak) throw new Error(weak);
  const name = String(displayName ?? '').trim().slice(0, 60) || login;

  const hash = hashPassword(password);
  return tx(async (conn) => {
    const [dup] = await conn.query('SELECT id FROM accounts WHERE login_name = ?', [login]);
    if (dup.length > 0) throw new Error(`账号「${login}」已被注册`);

    const slug = await uniqueSlug(conn, `space-${login}`);
    const [t] = await conn.query('INSERT INTO tenants (slug, name, plan) VALUES (?, ?, ?)', [slug, name, 'personal']);
    const tid = t.insertId;

    const [a] = await conn.query(
      `INSERT INTO accounts (tenant_id, login_name, display_name, password_hash, auth_source, role, status)
       VALUES (?, ?, ?, ?, 'local', 'owner', 'active')`,
      [tid, login, name, hash],
    );
    const accountId = a.insertId;

    await conn.query('INSERT INTO user_prefs (account_id, allow_client_pick) VALUES (?, 0)', [accountId]);
    // 额度：0 = 不限量。平台不预设上限，想控就由用户自己去网页设。
    await conn.query(
      `INSERT INTO tenant_quotas (tenant_id, daily_token_quota) VALUES (?, 0)
       ON DUPLICATE KEY UPDATE daily_token_quota = 0`,
      [tid],
    );
    return { id: accountId, tenantId: tid, loginName: login, displayName: name, role: 'owner' };
  });
}

/* ============================================================ */
/* Key                                                          */
/* ============================================================ */

export async function listUserKeys(accountId) {
  const [rows] = await pool.query(
    'SELECT id, provider, label, enc_api_key, is_active, created_at FROM user_keys WHERE account_id = ? ORDER BY id',
    [accountId],
  );
  return rows.map((r) => {
    let masked = '****';
    try {
      masked = maskKey(decryptSecret(r.enc_api_key));
    } catch {
      masked = '（无法解密，请重新填写）';
    }
    return {
      provider: r.provider,
      providerName: providerById(r.provider)?.name ?? r.provider,
      label: r.label,
      masked,
      isActive: !!r.is_active,
      createdAt: r.created_at,
    };
  });
}

/** 新增或覆盖某厂商的 Key（一人一厂商一把，覆盖即轮换） */
export async function saveUserKey(accountId, provider, apiKey, label = '默认') {
  const p = providerById(provider);
  if (!p) throw new Error('请选择厂商');
  const key = String(apiKey ?? '').trim();
  if (key.length < 8) throw new Error('API Key 看起来不完整（至少 8 位）');
  if (/\s/.test(key)) throw new Error('API Key 不能包含空格或换行');
  const enc = encryptSecret(key);
  await pool.query(
    `INSERT INTO user_keys (account_id, provider, label, enc_api_key, is_active)
     VALUES (?, ?, ?, ?, 1)
     ON DUPLICATE KEY UPDATE enc_api_key = VALUES(enc_api_key), label = VALUES(label), is_active = 1`,
    [accountId, p.id, String(label || '默认').slice(0, 60), enc],
  );
  return { provider: p.id, providerName: p.name, masked: maskKey(key) };
}

/** 删 Key 时连带停用该厂商下的模型，避免「选了模型但调不通」 */
export async function deleteUserKey(accountId, provider) {
  const [r] = await pool.query('DELETE FROM user_keys WHERE account_id = ? AND provider = ?', [accountId, provider]);
  if (r.affectedRows > 0) {
    await pool.query('UPDATE user_models SET is_enabled = 0 WHERE account_id = ? AND provider = ?', [accountId, provider]);
  }
  return r.affectedRows > 0;
}

/** 网关用：取该用户在某厂商下的明文 Key（没有则 null，交给平台兜底） */
export async function userKeyForProvider(accountId, provider) {
  if (!accountId) return null;
  const [rows] = await pool.query(
    'SELECT enc_api_key FROM user_keys WHERE account_id = ? AND provider = ? AND is_active = 1 LIMIT 1',
    [accountId, provider],
  );
  if (rows.length === 0) return null;
  try {
    return decryptSecret(rows[0].enc_api_key);
  } catch {
    return null;
  }
}

export async function keyProvidersOf(accountId) {
  const [rows] = await pool.query('SELECT provider FROM user_keys WHERE account_id = ? AND is_active = 1', [accountId]);
  return rows.map((r) => r.provider);
}

/**
 * fix20 / P0：平台托管已停用。
 *
 * 保留这个空函数只是为了让老调用方的形状不变（返回空数组），
 * 真正的语义是「平台不提供任何额度」。provider_keys 表在 0006 迁移里已清空，
 * 任何「没填 Key 也能用」的分支都不允许再回来。
 */
export async function platformProviders() {
  return [];
}

/* ============================================================ */
/* 模型选择                                                      */
/* ============================================================ */

/** 用户视角的模型列表：目录 + 是否启用 + 该厂商是否已配自己的 Key */
export async function listUserModels(accountId) {
  const [enabledRows, keyed] = await Promise.all([
    pool.query('SELECT model_key, is_enabled FROM user_models WHERE account_id = ?', [accountId]).then((r) => r[0]),
    keyProvidersOf(accountId),
  ]);
  const enabled = new Map(enabledRows.map((r) => [r.model_key, !!r.is_enabled]));
  const hasKey = new Set(keyed);
  return {
    keyedProviders: keyed,
    /** 兼容字段：平台不再提供任何托管额度，恒为空 */
    sharedProviders: [],
    models: MODELS.map((m) => ({
      key: m.key,
      name: m.name,
      provider: m.provider,
      providerName: providerById(m.provider)?.name ?? m.provider,
      modality: m.modality,
      note: m.note,
      price: m.price,
      enabled: enabled.get(m.key) === true,
      /** 自己的 Key 已配好 = 可以启用 */
      ready: hasKey.has(m.provider),
      /** 兼容字段：恒 false，前端不再展示任何「平台额度」标记 */
      shared: false,
    })),
  };
}

/**
 * 勾选 / 取消勾选模型。
 * 勾选时把 catalog 里预置的 base_url 与上游 model 一并写进 user_models ——
 * 用户不用、也不能自己填这些。
 */
export async function setUserModel(accountId, modelKey, enabled) {
  const m = modelByKey(modelKey);
  if (!m) throw new Error('模型不在预设目录里');
  const p = providerById(m.provider);
  if (!p) throw new Error('模型对应的厂商不存在');
  if (enabled) {
    const keys = await keyProvidersOf(accountId);
    if (!keys.includes(m.provider)) {
      throw new Error(`请先填写「${p.name}」的 API Key，再启用该厂商的模型`);
    }
    const routeName = `u${accountId}.${m.key}`;
    await pool.query(
      `INSERT INTO user_models (account_id, model_key, route_name, provider, base_url, upstream_model, display_name, modality, is_enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE is_enabled = 1, base_url = VALUES(base_url), upstream_model = VALUES(upstream_model)`,
      [accountId, m.key, routeName, m.provider, p.baseUrl, m.model, m.name, m.modality],
    );
  } else {
    await pool.query('UPDATE user_models SET is_enabled = 0 WHERE account_id = ? AND model_key = ?', [accountId, m.key]);
  }
  return { key: m.key, enabled: !!enabled };
}

/** 该用户已启用、且所在厂商有**自己的** Key 的模型（网关可用集合） */
export async function usableModelsOf(accountId) {
  /**
   * fix20 / P0：可调用的模型 = 已启用 且 该厂商有用户自己的 Key。
   * 之前那条 `OR EXISTS(provider_keys …)` 让没填 Key 的人照样勾模型、照样调上游，
   * 钱全从平台账号出。现在只认 user_keys，没有第二条路。
   */
  const [rows] = await pool.query(
    `SELECT m.* FROM user_models m
      WHERE m.account_id = ? AND m.is_enabled = 1
        AND EXISTS(SELECT 1 FROM user_keys k
                   WHERE k.account_id = m.account_id AND k.provider = m.provider AND k.is_active = 1)
      ORDER BY m.id`,
    [accountId],
  );
  return rows;
}

/* ============================================================ */
/* 路由解析（网关用）                                            */
/* ============================================================ */

/**
 * 决定这次生成用哪条路由。
 *
 * 顺序：用户指定的 modelKey（若启用且有 Key）→ 用户默认模型 → 第一个可用 scene 模型
 *       → null（调用方回退平台公共路由）。
 * 返回的对象形状与 providers.js 的 `resolveRoute()` 一致，可直接喂给 callModel。
 */
export async function resolveUserSceneRoute(accountId, { subject, requestedKey } = {}) {
  const usable = await usableModelsOf(accountId);
  if (usable.length === 0) return null;
  const names = new Set(usable.map((m) => m.model_key));

  if (requestedKey && names.has(String(requestedKey))) {
    const hit = usable.find((m) => m.model_key === String(requestedKey));
    return { route: toRoute(hit), source: 'user-pick', promptProfile: null };
  }

  const [prefRows] = await pool.query('SELECT default_model_key FROM user_prefs WHERE account_id = ?', [accountId]);
  const pref = prefRows[0]?.default_model_key;
  if (pref && names.has(pref)) {
    return { route: toRoute(usable.find((m) => m.model_key === pref)), source: 'user-default', promptProfile: null };
  }

  const scene = usable.find((m) => m.modality === 'scene') || usable[0];
  return { route: toRoute(scene), source: 'user-first', promptProfile: null };
}

function toRoute(row) {
  return {
    id: row.id,
    name: row.route_name,
    modality: row.modality,
    provider: row.provider,
    base_url: row.base_url,
    model: row.upstream_model,
    is_mock: 0,
    displayName: row.display_name,
    modelKey: row.model_key,
    is_user_route: true,
  };
}

/** 用户已启用的模型里，scene 模态的第一个 —— 给桌面端做「当前默认模型」展示 */
export async function userDefaultSceneKey(accountId) {
  const usable = await usableModelsOf(accountId);
  const scene = usable.find((m) => m.modality === 'scene');
  if (!scene) return null;
  const [prefRows] = await pool.query('SELECT default_model_key FROM user_prefs WHERE account_id = ?', [accountId]);
  const pref = prefRows[0]?.default_model_key;
  if (pref && usable.some((m) => m.model_key === pref && m.modality === 'scene')) return pref;
  return scene.model_key;
}

export async function getPrefs(accountId) {
  const [rows] = await pool.query(
    'SELECT default_model_key, allow_client_pick, daily_token_limit, limit_action FROM user_prefs WHERE account_id = ?',
    [accountId],
  );
  if (rows.length === 0) {
    await pool.query('INSERT IGNORE INTO user_prefs (account_id) VALUES (?)', [accountId]);
    return {
      defaultModelKey: null, allowClientPick: false,
      dailyTokenLimit: null, limitAction: 'warn',
    };
  }
  return {
    defaultModelKey: rows[0].default_model_key,
    allowClientPick: !!rows[0].allow_client_pick,
    // null / 0 都表示「不限量」，统一归一化成 null
    dailyTokenLimit: Number(rows[0].daily_token_limit || 0) || null,
    limitAction: rows[0].limit_action || 'warn',
  };
}

export async function savePrefs(accountId, { defaultModelKey, allowClientPick, dailyTokenLimit, limitAction }) {
  await pool.query('INSERT IGNORE INTO user_prefs (account_id) VALUES (?)', [accountId]);
  if (defaultModelKey !== undefined) {
    const key = defaultModelKey == null || defaultModelKey === '' ? null : String(defaultModelKey);
    if (key && !modelByKey(key)) throw new Error('默认模型不在预设目录里');
    await pool.query('UPDATE user_prefs SET default_model_key = ? WHERE account_id = ?', [key, accountId]);
  }
  if (allowClientPick !== undefined) {
    await pool.query('UPDATE user_prefs SET allow_client_pick = ? WHERE account_id = ?', [allowClientPick ? 1 : 0, accountId]);
  }
  if (dailyTokenLimit !== undefined) {
    const raw = dailyTokenLimit === null || dailyTokenLimit === '' ? 0 : Number(dailyTokenLimit);
    if (!Number.isFinite(raw) || raw < 0) throw new Error('每日上限要填一个不小于 0 的整数');
    // 上限设得比 0 大但极小没有意义，给一个下限保护（10k）
    if (raw > 0 && raw < 10000) throw new Error('每日上限至少 10,000 tokens；想完全不限就留空');
    if (raw > 50000000) throw new Error('每日上限太大，最多 50,000,000 tokens');
    await pool.query(
      'UPDATE user_prefs SET daily_token_limit = ? WHERE account_id = ?',
      [raw > 0 ? Math.round(raw) : null, accountId],
    );
  }
  if (limitAction !== undefined) {
    const act = String(limitAction);
    if (!['warn', 'block'].includes(act)) throw new Error('提醒方式只能是「只提醒」或「到顶暂停」');
    await pool.query('UPDATE user_prefs SET limit_action = ? WHERE account_id = ?', [act, accountId]);
  }
  return getPrefs(accountId);
}

/** 给注册页/网页用的厂商目录（不含 Key） */
export function publicCatalog() {
  return {
    providers: PROVIDERS.map((p) => ({
      id: p.id,
      name: p.name,
      keyHint: p.keyHint,
      consoleUrl: p.consoleUrl,
      models: modelsOf(p.id).map((m) => ({
        key: m.key, name: m.name, modality: m.modality, note: m.note, price: m.price,
      })),
    })),
  };
}
