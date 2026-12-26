/**
 * community.js —— 社区题目样本（fix23 / 解题优先从社区获得）。
 *
 * 逻辑很简单：一份「结构合格」的场景按题目指纹存一份；别人遇到同一道题先查这里，
 * 命中就不调模型。真正难的是**隐私与质量**，所以这里钉死四条：
 *   ① 题目原文 / 截图 base64 永不入库，只有不可逆指纹；
 *   ② 贡献者只记匿名 ID，不记账号 id；
 *   ③ 只有 assessSceneStructure() 判合格才收录（线上实测云端曾把残缺场景入库）；
 *   ④ 查询命中只回场景，不回任何贡献者信息。
 */
import crypto from 'node:crypto';
import { pool } from '../db.js';
import { assessSceneStructure } from './scene-validate.js';

/** 归一化题目键：与 scene-cache 的 normalizeQuestion 同口径，避免两处漂移 */
export function normalizeQuestionKey(raw) {
  let s = String(raw ?? '').normalize('NFKC');
  s = s.replace(/\s+/g, '').replace(/[，。；：？！（）、“”"']/g, (c) => ({
    '，': ',', '。': '.', '；': ';', '：': ':', '？': '?', '！': '!',
    '（': '(', '）': ')', '、': ',',
  }[c] ?? ''));
  return s.toLowerCase().slice(0, 2000);
}

/**
 * 社区指纹：题目键 + 学科。
 * 刻意**不含模型 / 账号 / 时间戳** —— 社区是全项目共享的，同一道题应该只占一份。
 */
export function communityFingerprint(questionKey, subject) {
  const payload = [normalizeQuestionKey(questionKey), String(subject || '').trim()].join('\u0001');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/** 匿名 ID 校验：只允许 [a-zA-Z0-9_-]，长度 ≤64，防止塞入可识别信息 */
function safeAnonymousId(raw) {
  const s = String(raw ?? '').trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : '';
}

/**
 * 查社区命中 —— **按题目指纹精确等值，这是唯一的自动引用通道**（fix25）。
 *
 * 只用 fingerprint = ? 做等值查询：没有 LIKE、没有关键词、没有「同学科找一份相近的」、
 * 没有按相似度排序。题目信息（数值 / 条件 / 设问）可以完全不一样，
 * 所以绝不允许 50% 匹配就把别人的场景顶替过来。
 * 命中即累加 hit_count（写失败不影响返回）。
 * @returns {{scene: object, title: string, hitCount: number} | null}
 */
export async function lookupCommunitySample(questionKey, subject) {
  if (!questionKey) return null;
  const fp = communityFingerprint(questionKey, subject);
  const [rows] = await pool.query(
    'SELECT scene_json, title, hit_count FROM community_samples WHERE fingerprint = ? LIMIT 1',
    [fp],
  );
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) return null;
  let scene = null;
  try {
    scene = typeof row.scene_json === 'string' ? JSON.parse(row.scene_json) : row.scene_json;
  } catch {
    return null;
  }
  if (!scene || typeof scene !== 'object') return null;
  void pool.query(
    'UPDATE community_samples SET hit_count = hit_count + 1 WHERE fingerprint = ?',
    [fp],
  ).catch(() => undefined);
  return { scene, title: String(row.title || ''), hitCount: Number(row.hit_count || 0) };
}

/**
 * 收录一份样本。
 * 返回 { ok, reason }：不合格 / 参数缺失一律不写库，但**不抛异常**（不拖累生成链路）。
 */
export async function publishCommunitySample({ questionKey, subject, scene, anonymousId, excerpt }) {
  const assessment = assessSceneStructure(scene);
  if (!assessment.ok) {
    return { ok: false, reason: `场景未达标，未收录：${assessment.gaps.slice(0, 2).join('；')}` };
  }
  if (!questionKey) return { ok: false, reason: '缺少题目指纹' };
  const fp = communityFingerprint(questionKey, subject);
  const anon = safeAnonymousId(anonymousId);
  const text = String(excerpt ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, 300);
  const title = String(scene?.title ?? '').slice(0, 200);
  try {
    await pool.query(
      `INSERT INTO community_samples
         (fingerprint, anonymous_id, subject, title, question_excerpt, scene_json)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE hit_count = hit_count`,
      [fp, anon, String(subject || '').slice(0, 32), title, text, JSON.stringify(scene)],
    );
    return { ok: true, fingerprint: fp };
  } catch (err) {
    return { ok: false, reason: `写入失败：${err.message}` };
  }
}

/** 撤回：按匿名 ID 删（不需要账号、不需要身份证明） */
export async function withdrawCommunitySamples(anonymousId) {
  const anon = safeAnonymousId(anonymousId);
  if (!anon) return 0;
  const [res] = await pool.query('DELETE FROM community_samples WHERE anonymous_id = ?', [anon]);
  return res.affectedRows || 0;
}

export async function communityStats() {
  const [rows] = await pool.query(
    'SELECT COUNT(*) AS total, COALESCE(SUM(hit_count), 0) AS hits FROM community_samples',
  );
  const r = Array.isArray(rows) ? rows[0] : {};
  return { total: Number(r.total || 0), hits: Number(r.hits || 0) };
}

/*
 * fix25：这里**故意删掉了** listFeaturedSamples / featuredFallback（fix24 的兜底通道）。
 * 老师明确要求：按题引用共享库内容只能 100% 精确命中，不能「像就引用 / 同学科兜底 /
 * 50% 匹配替换」——题目信息可以完全不一样，拿相近实验顶替是错的。
 * 官方预设的高中实验现在发布在共享库 scene_library 表、visibility=shared，
 * 由老师主动浏览、手动载入；社区精确命中仍只走上面的 lookupCommunitySample。
 */

/** 匿名事件白名单：只接受这几种结构化计数，任何自由文本都进不来 */
const EVENT_KINDS = new Set([
  'lab_open', 'scene_generate', 'scene_community_hit', 'scene_cache_hit',
  'scene_failed', 'snapshot_saved', 'settings_opened',
]);

export async function recordAnonymousEvent({ kind, appVersion, platform, subject }) {
  if (!EVENT_KINDS.has(String(kind))) return false;
  await pool.query(
    'INSERT INTO anonymous_events (event_kind, app_version, platform, subject) VALUES (?, ?, ?, ?)',
    [String(kind), String(appVersion || '').slice(0, 40), String(platform || '').slice(0, 20), String(subject || '').slice(0, 32)],
  );
  return true;
}
