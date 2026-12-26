import { pool, tx } from '../db.js';
import { hashPassword, validatePasswordStrength } from './password.js';
import { config } from '../config.js';

/**
 * 统一账号服务（accounts 表是唯一身份根）。
 *
 * 旧 users 表（Phase 0 的「一个 Gitee 账号 = 一个个人租户」）完整保留但不再被引用：
 * 全国推广需要的是「平台 / 学校 / 老师」三级结构，而不是把每个老师变成一个孤立租户。
 */

export function normalizeLogin(v) {
  return String(v ?? '').trim().toLowerCase();
}

const PUBLIC_FIELDS =
  'id, tenant_id AS tenantId, login_name AS loginName, display_name AS displayName, ' +
  'auth_source AS authSource, role, status, last_login AS lastLogin, created_at AS createdAt';

export async function findByLoginName(loginName) {
  const [rows] = await pool.query(
    `SELECT ${PUBLIC_FIELDS}, password_hash AS passwordHash FROM accounts WHERE login_name = ? LIMIT 1`,
    [normalizeLogin(loginName)],
  );
  return rows[0] || null;
}

export async function getAccountById(id) {
  const [rows] = await pool.query(`SELECT ${PUBLIC_FIELDS} FROM accounts WHERE id = ? LIMIT 1`, [id]);
  return rows[0] || null;
}

export async function countAccounts() {
  const [rows] = await pool.query('SELECT COUNT(*) AS n FROM accounts');
  return Number(rows[0]?.n ?? 0);
}

export async function touchLastLogin(id) {
  await pool.query('UPDATE accounts SET last_login = NOW() WHERE id = ?', [id]);
}

async function uniqueSlug(conn, seed) {
  let slug = String(seed || 'tenant').toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 60) || 'tenant';
  for (let i = 0; ; i += 1) {
    const candidate = i === 0 ? slug : `${slug}-${i}`;
    const [rows] = await conn.query('SELECT id FROM tenants WHERE slug = ?', [candidate]);
    if (rows.length === 0) return candidate;
  }
}

/**
 * 建账号。tenantId 省略时自动建一个租户（用于首个平台 owner / 新机构）。
 * 返回公开字段（不含 passwordHash）。
 */
export async function createAccount({ tenantId, tenantName, loginName, displayName, password, role = 'teacher', authSource = 'local' }) {
  const login = normalizeLogin(loginName);
  if (!login) throw new Error('登录名不能为空');
  if (login.length > 64) throw new Error('登录名不能超过 64 字符');
  if (password != null) {
    const weak = validatePasswordStrength(password);
    if (weak) throw new Error(weak);
  }
  const hash = password != null ? hashPassword(password) : null;

  return tx(async (conn) => {
    const [dup] = await conn.query('SELECT id FROM accounts WHERE login_name = ?', [login]);
    if (dup.length > 0) throw new Error(`登录名 "${login}" 已存在`);

    let tid = tenantId;
    if (!tid) {
      const slug = await uniqueSlug(conn, tenantName || login);
      const [t] = await conn.query('INSERT INTO tenants (slug, name, plan) VALUES (?, ?, ?)', [
        slug,
        tenantName || displayName || login,
        'school',
      ]);
      tid = t.insertId;
    }
    const [r] = await conn.query(
      `INSERT INTO accounts (tenant_id, login_name, display_name, password_hash, auth_source, role, status)
       VALUES (?, ?, ?, ?, ?, ?, 'active')`,
      [tid, login, displayName || login, hash, authSource, role],
    );
    return {
      id: r.insertId,
      tenantId: tid,
      loginName: login,
      displayName: displayName || login,
      authSource,
      role,
      status: 'active',
    };
  });
}

/**
 * Halo 校验成功后的 shadow 账号：不保存 Halo 密码，只记身份来源。
 * 首次登录自动建「个人租户 + teacher」，管理员之后可在网页后台把他并入学校租户。
 */
export async function findOrCreateFromHalo(loginName, displayName) {
  const login = normalizeLogin(loginName);
  const existing = await findByLoginName(login);
  if (existing) {
    await pool.query('UPDATE accounts SET last_login = NOW() WHERE id = ?', [existing.id]);
    return { ...existing, displayName: existing.display_name ?? existing.displayName };
  }
  return createAccount({
    tenantName: displayName || login,
    loginName: login,
    displayName: displayName || login,
    password: null,
    role: 'teacher',
    authSource: 'halo',
  });
}

/** 迁移后第一次启动的引导账号：只在 accounts 为空且 .env 配了引导账密时创建。 */
export async function ensureBootstrapOwner() {
  const { username, password, tenantName } = config.bootstrap;
  if (!username || !password) return null;
  if ((await countAccounts()) > 0) return null;
  const owner = await createAccount({
    tenantName: tenantName || 'AiBAR 平台',
    loginName: username,
    displayName: '平台管理员',
    password,
    role: 'owner',
    authSource: 'local',
  });
  await pool.query(
    `INSERT INTO tenant_settings (tenant_id, allow_teacher_model_pick) VALUES (?, 0)
     ON DUPLICATE KEY UPDATE tenant_id = tenant_id`,
    [owner.tenantId],
  );
  return owner;
}

export async function listAccounts(tenantId, viewerRole) {
  // owner 可看全平台；admin/teacher 只看本租户
  const [rows] = viewerRole === 'owner'
    ? await pool.query(`SELECT ${PUBLIC_FIELDS} FROM accounts ORDER BY id DESC LIMIT 500`)
    : await pool.query(`SELECT ${PUBLIC_FIELDS} FROM accounts WHERE tenant_id = ? ORDER BY id DESC LIMIT 500`, [tenantId]);
  return rows;
}

export async function setAccountStatus(id, status) {
  if (!['active', 'disabled'].includes(status)) throw new Error('status 只能是 active / disabled');
  const [r] = await pool.query('UPDATE accounts SET status = ? WHERE id = ?', [status, id]);
  return r.affectedRows > 0;
}

export async function updateAccountPassword(id, password) {
  const weak = validatePasswordStrength(password);
  if (weak) throw new Error(weak);
  const [r] = await pool.query('UPDATE accounts SET password_hash = ?, auth_source = ? WHERE id = ?', [
    hashPassword(password),
    config.halo.mode === 'local' ? 'local' : 'hybrid',
    id,
  ]);
  return r.affectedRows > 0;
}

export async function deleteAccount(id) {
  const [r] = await pool.query('DELETE FROM accounts WHERE id = ?', [id]);
  return r.affectedRows > 0;
}
