#!/usr/bin/env node
/**
 * 把「官方预设高中实验」发布到网页共享库（fix25）。
 *
 * 老师这次纠正的是两件事，脚本严格照做：
 *
 *  ① 共享资源要发布在「共享库」里，也就是 scene_library 的 visibility='shared'。
 *     fix24 把它们塞进了 community_samples（按题精确匹配用的表），网页根本看不到，
 *     还都是私密状态——那不是「发布共享」。
 *
 *  ② 桌面端按题引用**只允许 100% 精确命中**，绝不能「像就引用 / 同学科兜底 /
 *     50% 匹配就替换」。所以这 16 份官方实验只放在共享库，供老师主动浏览、手动载入，
 *     永不参与自动按题替换（那条通道只剩 community_samples 的 fingerprint 等值查询）。
 *
 * 本脚本做三件事，全部幂等，可以随每次部署重复跑：
 *   [1] 16 份官方实验写入 scene_library：owner 取平台管理员账号（不挂老师账号，
 *       免得预设实验又跑回「我的场景」），source='official'，visibility='shared'，
 *       指纹用稳定的 official:<topic>，发布前必须过云端结构门槛；
 *   [2] 把老师「我的场景」里那 3 条一直是私密状态的自动沉淀草稿发布为共享；
 *   [3] 清掉 fix24 注入 community_samples 的 anonymous_id='builtin' 伪样本
 *       （fallback 通道已删，这些数据永远不会被引用，留着只会误导）。
 *
 * 用法（在 aibar-cloud 根目录跑，需要 .env 里的数据库连接）：
 *   node scripts/seed-shared-experiments.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/db.js';
import { assessSceneStructure } from '../src/services/scene-validate.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const items = JSON.parse(
  fs.readFileSync(path.join(root, 'data', 'shared-experiments.json'), 'utf8'),
);

/** 官方实验指纹：与题目 dHash 完全隔离，绝不伪装成某道真实题目 */
const officialFingerprint = (topic) =>
  crypto.createHash('sha256').update(`aibar-official-experiment:${topic}`).digest('hex');

/**
 * fix25 的一次性发布动作：把老师在自己「我的场景」里看到、却一直是私密状态的
 * 3 份自动沉淀草稿改成共享。
 *
 * 用 id + title 双条件钉死、**绝不** blanket-update 所有 private 记录：
 * 以后老师做题新沉淀的草稿依然默认 private ——「绝不默认公开」这条隐私边界，
 * 不能因为重复跑部署脚本就被悄悄破坏。
 */
const DRAFTS_TO_PUBLISH = [
  [5, '单摆运动'],
  [6, '过原点与圆相切的直线'],
  [7, '分子空间构型与键角'],
];

const briefOf = (scene) => String(scene?.brief || '').trim().slice(0, 600);
const tagsOf = (scene) => (Array.isArray(scene?.tags)
  ? scene.tags.slice(0, 8).map((t) => String(t).trim().slice(0, 24)).filter(Boolean).join(',')
  : '');

/**
 * 官方资源归属：用 0 表示「系统」，不挂任何真实账号。
 *
 * 这一点很关键：网页控制台常用平台管理员 admin(id=1) 登录，老师本人是 id=2。
 * 只要挂在真实账号下，官方实验就会出现在那个账号的「我的场景」里——
 * 那正是老师这次不满意的现象。owner_id 没有外键约束，用 0 最干净：
 *   · listScenes(scope='mine') 查 owner_id = ?，任何真实账号都匹配不到 0；
 *   · listScenes(scope='shared') 查 visibility='shared'，官方实验正常可见；
 *   · updateScene/deleteScene 要求 owner 本人，老师改不了也删不掉官方资源。
 */
const OFFICIAL_OWNER_ID = 0;

/* ------------------------------------------------------------------ [1] 官方实验 */
console.log(`[seed] 官方资源归属 owner_id=${OFFICIAL_OWNER_ID}（系统，不进任何人的「我的场景」）`);

let written = 0;
for (const it of items) {
  const scene = it.scene;
  const quality = assessSceneStructure(scene);
  if (!quality.ok) {
    throw new Error(`官方实验「${it.topic}」结构不合格，拒绝发布：${quality.gaps.join('；')}`);
  }
  const title = String(scene.title || '').trim().slice(0, 160);
  const brief = briefOf(scene);
  if (!title || !brief) {
    throw new Error(`官方实验「${it.topic}」缺标题或简介，共享库里别人没法判断能不能用，拒绝发布`);
  }
  const subject = String(it.subject || scene.subject || '').slice(0, 32);
  await pool.query(
    `INSERT INTO scene_library
       (owner_id, fingerprint, title, subject, brief, tags, scene_json,
        source, visibility, review_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'official', 'shared', 'auto')
     ON DUPLICATE KEY UPDATE
       title = VALUES(title),
       subject = VALUES(subject),
       brief = VALUES(brief),
       tags = VALUES(tags),
       scene_json = VALUES(scene_json),
       source = 'official',
       visibility = 'shared',
       review_status = 'auto'`,
    // 刻意不动 use_count：老师手动引用过多少次，不该被重新部署清零
    [OFFICIAL_OWNER_ID, officialFingerprint(it.topic), title, subject, brief, tagsOf(scene), JSON.stringify(scene)],
  );
  written += 1;
  console.log(`[seed] ✓ ${it.topic.padEnd(12)} ${subject.padEnd(9)} ${title}`);
}
console.log(`[seed] 官方共享实验发布 ${written} 份`);

/* ------------------------------------------------------- [2] 发布已有的私密草稿 */
let published = 0;
for (const [id, title] of DRAFTS_TO_PUBLISH) {
  const [rows] = await pool.query(
    `SELECT id, title, brief, visibility, scene_json
       FROM scene_library
      WHERE id = ? AND owner_id = 2 AND source = 'generated' AND review_status != 'removed'`,
    [id],
  );
  const r = rows[0];
  if (!r || r.title !== title) {
    console.log(`[seed] · 草稿 #${id}「${title}」已不在原位置，跳过（不猜、不误伤新草稿）`);
    continue;
  }
  if (r.visibility === 'shared') {
    published += 1;
    console.log(`[seed] · 草稿 #${id}「${title}」已是共享状态`);
    continue;
  }
  let scene = null;
  try { scene = JSON.parse(r.scene_json); } catch { /* 下面按不合格处理 */ }
  const quality = scene ? assessSceneStructure(scene) : { ok: false, gaps: ['场景 JSON 无法解析'] };
  if (!quality.ok || !String(r.brief || '').trim()) {
    console.log(`[seed] · 草稿 #${id}「${title}」结构不合格或缺简介，保持私密：${quality.gaps.join('；')}`);
    continue;
  }
  await pool.query(
    "UPDATE scene_library SET visibility = 'shared' WHERE id = ? AND visibility = 'private'",
    [id],
  );
  published += 1;
  console.log(`[seed] ✓ 草稿 #${id}「${title}」已从私密发布为共享`);
}

/* --------------------------------------------------- [3] 清理错位的 builtin 伪样本 */
const [removed] = await pool.query(
  "DELETE FROM community_samples WHERE anonymous_id = 'builtin'",
);
console.log(`[seed] 清理 fix24 错位伪样本 ${Number(removed?.affectedRows ?? 0)} 条（community_samples 只留真实题目指纹）`);

/* ------------------------------------------------------------------ 汇总自检 */
const [summary] = await pool.query(
  `SELECT
     SUM(visibility = 'shared' AND review_status != 'removed') AS shared_total,
     SUM(visibility = 'shared' AND source = 'official' AND review_status != 'removed') AS official_shared,
     SUM(visibility = 'private' AND review_status != 'removed') AS private_left
   FROM scene_library`,
);
const s = summary[0] || {};
console.log(
  `[seed] 完成：共享库共 ${Number(s.shared_total ?? 0)} 份（其中官方 ${Number(s.official_shared ?? 0)} 份），` +
  `仍私密 ${Number(s.private_left ?? 0)} 份，3 条指定草稿已发布 ${published} 条`,
);
await pool.end();
