import crypto from 'node:crypto';
import { pool } from '../db.js';

/**
 * 场景云库（★★★★★ B）：把「一次性生成」变成可检索、可复用、可共建的学科资产。
 *
 * 与同题缓存的关系：缓存是「同一账号同一题」的省钱层，云库是它的沉淀层。
 * 每次成功生成（或缓存命中后用户收藏）都会自动入库为 private，绝不默认公开；
 * 用户显式点「共享」才进入公共检索。这样既不违背「不上传别人信息」的边界，
 * 又能让老师把自己的好场景攒成一份可复用的资产。
 */

const SUBJECT_LABELS = {
  physics: '物理', math: '数学', chemistry: '化学',
  biology: '生物', geography: '地理', chinese: '语文',
  english: '英语', general: '通用',
};

/** 从场景 JSON 里挑出可展示的元数据，绝不把整份 spec 塞进列表 */
function metaOf(scene) {
  return {
    title: String(scene?.title || '').slice(0, 160),
    brief: String(scene?.brief || scene?.principle || '').slice(0, 600),
    subject: scene?.subject ? String(scene.subject).slice(0, 32) : null,
    tags: Array.isArray(scene?.tags) ? scene.tags.slice(0, 8).map((t) => String(t).slice(0, 24)).join(',') : '',
  };
}

/**
 * 自动入库（幂等）。同一账号同一指纹只留一条，重复生成只更新标题/简介。
 * 只在指纹已存在时不动 visibility，避免把用户已共享的场景悄悄改回私有。
 */
export async function ingestScene({ ownerId, fingerprint, scene, subject = null, source = 'generated' }) {
  if (!ownerId || !fingerprint || !scene || typeof scene !== 'object') return null;
  const m = metaOf(scene);
  const json = JSON.stringify(scene);
  if (json.length > 2_000_000) return null;
  const [res] = await pool.query(
    `INSERT INTO scene_library
       (owner_id, fingerprint, title, subject, brief, tags, scene_json, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       title = IF(VALUES(title) <> '', VALUES(title), title),
       brief = IF(VALUES(brief) <> '', VALUES(brief), brief),
       scene_json = VALUES(scene_json)`,
    [ownerId, fingerprint, m.title, subject || m.subject, m.brief, m.tags, json, source],
  );
  return res.insertId || null;
}

function rowToItem(r, own) {
  return {
    id: Number(r.id),
    title: r.title || '（未命名场景）',
    subject: r.subject || 'general',
    subjectLabel: SUBJECT_LABELS[r.subject] || r.subject || '通用',
    brief: r.brief || '',
    tags: r.tags ? String(r.tags).split(',').filter(Boolean) : [],
    visibility: r.visibility,
    reviewStatus: r.review_status,
    source: r.source,
    useCount: Number(r.use_count || 0),
    mine: own,
    createdAt: r.created_at,
  };
}

/** 列表：scope = mine（默认）| shared | all；q 只匹配标题/简介/标签，不搜原文 */
export async function listScenes({ accountId, scope = 'mine', q = '', subject = '', limit = 60 }) {
  const n = Math.max(1, Math.min(200, Number(limit) || 60));
  const like = `%${String(q).trim().slice(0, 80)}%`;
  const sub = String(subject || '').trim().slice(0, 32);
  let where = '';
  const args = [];
  if (scope === 'mine') {
    where = 'WHERE owner_id = ?';
    args.push(accountId);
  } else if (scope === 'shared') {
    where = "WHERE visibility = 'shared' AND review_status != 'removed'";
  } else {
    where = "WHERE (owner_id = ? OR (visibility = 'shared' AND review_status != 'removed'))";
    args.push(accountId);
  }
  where += " AND review_status != 'removed'";
  if (sub) {
    where += ' AND subject = ?';
    args.push(sub);
  }
  if (String(q).trim()) {
    where += ' AND (title LIKE ? OR brief LIKE ? OR tags LIKE ?)';
    args.push(like, like, like);
  }
  args.push(n);
  const [rows] = await pool.query(
    `SELECT id, owner_id, title, subject, brief, tags, visibility, review_status,
            source, use_count, created_at
       FROM scene_library ${where}
      ORDER BY created_at DESC LIMIT ?`,
    args,
  );
  return rows.map((r) => rowToItem(r, Number(r.owner_id) === Number(accountId)));
}

/** 详情（含 scene JSON）。私有只能本人读；共享的所有登录用户可读 */
export async function getScene(accountId, id) {
  const [rows] = await pool.query(
    'SELECT * FROM scene_library WHERE id = ? LIMIT 1',
    [Number(id)],
  );
  const r = rows[0];
  if (!r || r.review_status === 'removed') return null;
  if (Number(r.owner_id) !== Number(accountId) && r.visibility !== 'shared') return null;
  let scene = null;
  try { scene = JSON.parse(r.scene_json); } catch { return null; }
  return { ...rowToItem(r, Number(r.owner_id) === Number(accountId)), scene };
}

/** 手动保存一条场景（用户从别处粘来的 JSON 也能入库） */
export async function saveScene({ ownerId, scene, visibility = 'private' }) {
  if (!scene || typeof scene !== 'object') throw new Error('场景内容不是合法的 JSON 对象');
  const m = metaOf(scene);
  if (!m.title) throw new Error('场景需要一个标题');
  const fingerprint = cryptoFingerprint(ownerId, scene);
  const vis = visibility === 'shared' ? 'shared' : 'private';
  const [res] = await pool.query(
    `INSERT INTO scene_library
       (owner_id, fingerprint, title, subject, brief, tags, scene_json, source, visibility)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?)
     ON DUPLICATE KEY UPDATE
       title = VALUES(title), brief = VALUES(brief), tags = VALUES(tags),
       scene_json = VALUES(scene_json), source = 'manual', visibility = VALUES(visibility)`,
    [ownerId, fingerprint, m.title, m.subject, m.brief, m.tags, JSON.stringify(scene), vis],
  );
  return { id: res.insertId || null, fingerprint };
}

/** 改可见性 / 编辑文字信息（只能本人） */
export async function updateScene(accountId, id, patch) {
  const [rows] = await pool.query('SELECT owner_id, title, brief FROM scene_library WHERE id = ?', [Number(id)]);
  const r = rows[0];
  if (!r || Number(r.owner_id) !== Number(accountId)) throw new Error('场景不存在或不是你的');
  const title = patch.title != null ? String(patch.title).trim().slice(0, 160) : r.title;
  const brief = patch.brief != null ? String(patch.brief).trim().slice(0, 600) : r.brief;
  const tags = patch.tags != null
    ? (Array.isArray(patch.tags) ? patch.tags : String(patch.tags).split(/[,，]/))
        .map((t) => String(t).trim().slice(0, 24)).filter(Boolean).slice(0, 8).join(',')
    : null;
  const visibility = patch.visibility === 'shared' ? 'shared'
    : patch.visibility === 'private' ? 'private' : null;
  if (!title) throw new Error('标题不能为空');
  if (visibility === 'shared' && !brief) throw new Error('共享前请先写一句简介，方便别人判断能不能用');
  await pool.query(
    `UPDATE scene_library SET title = ?, brief = ?,
       tags = COALESCE(?, tags), visibility = COALESCE(?, visibility)
     WHERE id = ?`,
    [title, brief, tags, visibility, Number(id)],
  );
  return { id: Number(id), title, brief, visibility };
}

/** 引用一次（打开 / 复制到实验台） */
export async function useScene(accountId, id) {
  const item = await getScene(accountId, Number(id));
  if (!item) throw new Error('场景不存在或不可见');
  await pool.query('UPDATE scene_library SET use_count = use_count + 1 WHERE id = ?', [Number(id)]);
  return item;
}

export async function deleteScene(accountId, id) {
  const [res] = await pool.query('DELETE FROM scene_library WHERE id = ? AND owner_id = ?', [Number(id), accountId]);
  if (!res.affectedRows) throw new Error('场景不存在或不是你的');
  return true;
}

/** 管理员下架（不改内容，只打标记） */
export async function removeScene(id) {
  const [res] = await pool.query("UPDATE scene_library SET review_status = 'removed' WHERE id = ?", [Number(id)]);
  return res.affectedRows > 0;
}

export async function libraryStats(accountId) {
  const [rows] = await pool.query(
    `SELECT
       SUM(owner_id = ?) AS mine,
       SUM(visibility = 'shared' AND review_status != 'removed') AS shared_mine,
       SUM(visibility = 'shared' AND review_status != 'removed' AND owner_id <> ?) AS shared_others,
       COALESCE(SUM(use_count),0) AS uses
     FROM scene_library WHERE review_status != 'removed'`,
    [accountId, accountId],
  );
  const r = rows[0] || {};
  return {
    mine: Number(r.mine || 0),
    sharedMine: Number(r.shared_mine || 0),
    sharedOthers: Number(r.shared_others || 0),
    uses: Number(r.uses || 0),
  };
}

/** 手动保存时用内容哈希当指纹，避免同一份 JSON 反复插入 */
function cryptoFingerprint(ownerId, scene) {
  return crypto.createHash('sha256')
    .update(String(ownerId) + '\u0001' + JSON.stringify(scene))
    .digest('hex');
}
