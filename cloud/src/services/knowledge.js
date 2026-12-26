import { pool } from '../db.js';

/**
 * 校本知识库（★★★）：老师自备资料，生成场景时按学科 + 题目关键词召回，拼进提示词。
 *
 * ## 为什么不用向量库
 * K12 场景里，「装一套 Chroma + 拉一个 embedding 模型」是不可接受的运维负担：
 * 学校机房往往没有外网、也不允许额外起服务。经典检索（关键词打分 + 中文 bigram）
 * 纯 MySQL 就能跑，能备份、能迁移、老师看得懂为什么这条被召回。
 *
 * ## 隐私边界
 * ① **按账号隔离**：召回只在「自己的资料 + 显式共享的资料」范围内，
 *    A 老师的资料绝不会出现在 B 老师的生成请求里；
 * ② 资料正文**只在召回那一刻**进提示词，不写进同题缓存指纹、不进遥测、不进用量记录；
 * ③ 默认 private，共享要显式。
 */

/** 中文按 bigram 切，英文/数字按词切 —— 中英混排的公式与题干都能切出可匹配的单位 */
export function tokenize(text) {
  const s = String(text ?? '').toLowerCase();
  const out = [];
  // 英文与数字串
  for (const m of s.matchAll(/[a-z][a-z0-9_]{1,}|\d+(?:\.\d+)?/g)) out.push(m[0]);
  // CJK 连续段切 bigram（单字也保留一份，便于「力」「能」这种单字命中）
  for (const m of s.matchAll(/[\u4e00-\u9fff]+/g)) {
    const seg = m[0];
    if (seg.length === 1) { out.push(seg); continue; }
    for (let i = 0; i < seg.length - 1; i += 1) out.push(seg.slice(i, i + 2));
  }
  return out;
}

/** 停用词：极高频且无区分度的中文词，参与打分只会稀释权重 */
const STOP = new Set([
  '的', '了', '和', '与', '在', '是', '有', '为', '对', '中', '一个', '我们', '可以',
  '这个', '那个', '如果', '那么', '什么', '怎么', '请问', '如图', '所示', '已知',
  'the', 'and', 'for', 'with', 'that', 'this',
]);

/** 资料正文切段：按空行 / 编号小节切，太长的段再按句号切一刀 */
export function chunkText(text, maxLen = 600) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  const blocks = raw.split(/\n\s*\n|(?=\n\s*\d+[.、])/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const b of blocks) {
    if (b.length <= maxLen) { out.push(b); continue; }
    // 超长段：按句号切，仍然超长就硬切（宁可片段长一点，也别丢内容）
    let buf = '';
    for (const part of b.split(/(?<=[。！？；])/)) {
      if ((buf + part).length > maxLen && buf) { out.push(buf.trim()); buf = part; }
      else buf += part;
    }
    if (buf.trim()) out.push(buf.trim());
    // 兜底：整段没有任何标点时（讲义里常见的连续文字 / 公式表），
    // 上面按句号切的结果仍然是一整段 —— 这里按 maxLen 硬切，
    // 否则「超长段不超长」这条保证形同虚设。
    for (const seg of out.splice(out.length - 1, 1)) {
      if (seg.length <= maxLen) { out.push(seg); continue; }
      for (let i = 0; i < seg.length; i += maxLen) out.push(seg.slice(i, i + maxLen));
    }
  }
  return out;
}

/**
 * 关键词打分。
 *
 * 权重设计（都是「讲得清」的直觉，不做魔法数）：
 *  · 词频取对数，抑制长文档里某个词刷分；
 *  · 命中标题的权重是正文的 3 倍（标题是老师给的定位信息，最可信）；
 *  · 命中标签再加权 2 倍；
 *  · 资料整体越短，单个命中越值钱（同样命中，短资料的相关度更高）。
 */
function scoreChunk(queryTokens, doc) {
  const titleTokens = new Set(tokenize(doc.title));
  const tagTokens = new Set(tokenize((doc.tags || '').split(',').join(' ')));
  const bodyTokens = tokenize(doc.content);
  const bodyCount = new Map();
  for (const t of bodyTokens) bodyCount.set(t, (bodyCount.get(t) || 0) + 1);

  let score = 0;
  for (const qt of queryTokens) {
    if (STOP.has(qt)) continue;
    const inTitle = titleTokens.has(qt);
    const inTag = tagTokens.has(qt);
    const n = bodyCount.get(qt) || 0;
    if (!inTitle && !inTag && !n) continue;
    const tf = n ? 1 + Math.log(n) : 0;
    if (inTitle) score += 3;
    if (inTag) score += 2;
    score += tf;
  }
  // 长度归一：短资料命中更值钱
  const lenFactor = 1 / (1 + Math.log(1 + doc.content.length / 400));
  return score * lenFactor;
}

/**
 * 召回：按「学科 + 题目文本」找最相关的若干段。
 *
 * @param ownerId   当前账号
 * @param subject   学科（可空）
 * @param queryText 题目文本（可空；空则按学科各取靠前几段）
 * @param limit     最多返回几段
 */
export async function recallKnowledge({ ownerId, subject = null, queryText = '', limit = 4 }) {
  if (!ownerId) return [];
  const capped = Math.min(Math.max(Number(limit) || 0, 0), 8);
  if (capped === 0) return [];

  // 只查「自己的 + 共享的」；shared 的资料对所有人可见（老师主动公开的校本资料）
  const [rows] = await pool.query(
    `SELECT id, owner_id, title, subject, content, tags, visibility, use_count
       FROM knowledge_docs
      WHERE (owner_id = ? OR visibility = 'shared')
        AND (? IS NULL OR subject IS NULL OR subject = ?)
      ORDER BY updated_at DESC
      LIMIT 400`,
    [ownerId, subject, subject],
  );
  if (!rows.length) return [];

  const queryTokens = tokenize(queryText);
  const candidates = [];
  for (const row of rows) {
    for (const chunk of chunkText(row.content)) {
      const s = scoreChunk(queryTokens, { ...row, content: chunk });
      if (s > 0.35) candidates.push({ row, chunk, score: s });
    }
  }
  if (!candidates.length) return [];

  candidates.sort((a, b) => b.score - a.score);
  // 同一份资料最多取两段，避免一份长讲义把提示词占满
  const perDoc = new Map();
  const picked = [];
  for (const c of candidates) {
    const n = perDoc.get(c.row.id) || 0;
    if (n >= 2) continue;
    perDoc.set(c.row.id, n + 1);
    picked.push(c);
    if (picked.length >= capped) break;
  }
  return picked.map((c) => ({
    id: c.row.id,
    title: c.row.title,
    subject: c.row.subject,
    visibility: c.row.visibility,
    snippet: c.chunk.slice(0, 600),
    score: Number(c.score.toFixed(4)),
  }));
}

/**
 * 把召回结果拼成给模型看的「校本资料摘录」段落。
 * 没有召回时返回空串 —— 绝不塞占位文字去浪费 token。
 */
export function formatKnowledgeContext(items) {
  if (!items || !items.length) return '';
  const lines = items.map((it, i) => {
    const tag = it.subject ? `【${it.subject}】` : '';
    return `资料 ${i + 1}${tag}《${it.title}》：\n${it.snippet}`;
  });
  return [
    '',
    '以下是从这位老师的校本资料里召回的相关片段（比通用知识更贴合他所在学校的口径）：',
    ...lines,
    '',
    '如果这些片段与题目口径不一致，**以片段为准**；片段没覆盖的部分再用自己的物理/化学/数学知识。',
  ].join('\n');
}

/* ------------------------------------------------------------------ 资料管理 */

export async function saveDoc({ ownerId, title, subject = null, content, tags = '', visibility = 'private' }) {
  const t = String(title || '').trim().slice(0, 160);
  const c = String(content || '').trim();
  if (!t) throw new Error('资料要有个标题');
  if (!c) throw new Error('资料内容是空的');
  const vis = visibility === 'shared' ? 'shared' : 'private';
  const [r] = await pool.query(
    `INSERT INTO knowledge_docs (owner_id, title, subject, content, tags, visibility)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [ownerId, t, subject ? String(subject).slice(0, 32) : null, c.slice(0, 60000), String(tags || '').slice(0, 255), vis],
  );
  return getDoc(ownerId, r.insertId);
}

export async function listDocs({ ownerId, scope = 'mine', subject = null }) {
  const where = scope === 'shared' ? "visibility = 'shared'" : 'owner_id = ?';
  const args = scope === 'shared' ? [] : [ownerId];
  let sql = `SELECT id, owner_id, title, subject, LEFT(content, 200) AS excerpt, tags, visibility, use_count, created_at, updated_at
               FROM knowledge_docs WHERE ${where}`;
  if (subject) { sql += ' AND (subject IS NULL OR subject = ?)'; args.push(subject); }
  sql += ' ORDER BY updated_at DESC LIMIT 200';
  const [rows] = await pool.query(sql, args);
  return rows;
}

export async function getDoc(ownerId, id) {
  const [rows] = await pool.query(
    'SELECT * FROM knowledge_docs WHERE id = ? AND (owner_id = ? OR visibility = ?)',
    [id, ownerId, 'shared'],
  );
  return rows[0] || null;
}

export async function updateDoc(ownerId, id, patch = {}) {
  const doc = await getDoc(ownerId, id);
  if (!doc) return null;
  if (doc.owner_id !== ownerId) return null;   // 共享资料只读
  const sets = [];
  const args = [];
  if (typeof patch.title === 'string' && patch.title.trim()) { sets.push('title = ?'); args.push(patch.title.trim().slice(0, 160)); }
  if (typeof patch.content === 'string' && patch.content.trim()) { sets.push('content = ?'); args.push(patch.content.trim().slice(0, 60000)); }
  if (typeof patch.subject === 'string' || patch.subject === null) { sets.push('subject = ?'); args.push(patch.subject ? String(patch.subject).slice(0, 32) : null); }
  if (typeof patch.tags === 'string') { sets.push('tags = ?'); args.push(patch.tags.slice(0, 255)); }
  if (patch.visibility === 'shared' || patch.visibility === 'private') { sets.push('visibility = ?'); args.push(patch.visibility); }
  if (!sets.length) return getDoc(ownerId, id);
  args.push(id, ownerId);
  await pool.query(`UPDATE knowledge_docs SET ${sets.join(', ')} WHERE id = ? AND owner_id = ?`, args);
  return getDoc(ownerId, id);
}

export async function deleteDoc(ownerId, id) {
  const [r] = await pool.query('DELETE FROM knowledge_docs WHERE id = ? AND owner_id = ?', [id, ownerId]);
  return r.affectedRows > 0;
}

/** 记录一次命中（谁被召回了），供老师知道哪份资料最有用 */
export async function markDocUsed(ids) {
  if (!ids || !ids.length) return;
  const clean = ids.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!clean.length) return;
  await pool.query(`UPDATE knowledge_docs SET use_count = use_count + 1 WHERE id IN (${clean.map(() => '?').join(',')})`, clean);
}

export async function knowledgeStats(ownerId) {
  const [rows] = await pool.query(
    `SELECT
       SUM(CASE WHEN owner_id = ? THEN 1 ELSE 0 END) AS mine,
       SUM(CASE WHEN owner_id <> ? AND visibility = 'shared' THEN 1 ELSE 0 END) AS shared,
       COALESCE(SUM(CASE WHEN owner_id = ? THEN use_count ELSE 0 END), 0) AS used
       FROM knowledge_docs`,
    [ownerId, ownerId, ownerId],
  );
  const r = rows[0] || {};
  return { mine: Number(r.mine || 0), shared: Number(r.shared || 0), used: Number(r.used || 0) };
}
