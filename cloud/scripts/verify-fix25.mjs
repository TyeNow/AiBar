#!/usr/bin/env node
/**
 * fix25 线上端到端验收（在服务器 /opt/aibar-cloud 目录下跑）。
 *
 * 验的是「真的通了」而不是「代码看起来对」：
 *   登录 → 网页共享库能看到 16 份官方实验且都不在「我的场景」→ 3 条私密草稿已发布
 *   → featured/fallback 兜底接口确实 404
 *   → 社区查询对「不存在的题」和「同学科但不同的题」都不命中（绝不 50% 匹配替换）
 *   → 对精确题目指纹命中且明确带 exactMatch
 *   → 失败报告夹带私货后读库确认一个字都没落地 → 清理测试数据。
 *
 * 用法：cd /opt/aibar-cloud && node scripts/verify-fix25.mjs
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const env = {};
for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
  const s = line.trim();
  if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('=');
  if (i < 0) continue;
  const k = s.slice(0, i).trim();
  const v = s.slice(i + 1).trim().replace(/^["']|["']$/g, '');
  if (k) env[k] = v;
}
const BASE = `http://127.0.0.1:${env.PORT || 3001}`;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const sql = (statement) => execFileSync('mysql', [
  '-h', env.DB_HOST || '127.0.0.1', '-P', env.DB_PORT || '3306',
  '-u', env.DB_USER, '-N', '-B', env.DB_NAME, '-e', statement,
], { encoding: 'utf8', env: { ...process.env, MYSQL_PWD: env.DB_PASSWORD } }).trim();

/** 与 src/services/community.js 的 communityFingerprint 同口径（验收用，故意独立实现以抓漂移） */
const normalizeQuestionKey = (raw) => String(raw ?? '').normalize('NFKC')
  .replace(/\s+/g, '')
  .replace(/[，。；：？！（）、“”"']/g, (c) => ({
    '，': ',', '。': '.', '；': ';', '：': ':', '？': '?', '！': '!',
    '（': '(', '）': ')', '、': ',',
  }[c] ?? ''))
  .toLowerCase().slice(0, 2000);
const fingerprint = (qk, subject) => crypto.createHash('sha256')
  .update([normalizeQuestionKey(qk), String(subject || '').trim()].join('\u0001'))
  .digest('hex');

let token = '';
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const TEMP_QK = 'dh:verifyfix25exact';
const TEMP_SUBJECT = 'physics';
const TEMP_ANON = 'verify_fix25';

try {
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { username: env.AIBAR_BOOTSTRAP_USERNAME, password: env.AIBAR_BOOTSTRAP_PASSWORD },
  });
  token = login.json?.token || login.json?.accessToken || '';
  check('引导账号登录', login.status === 200 && !!token, `HTTP ${login.status}`);
  if (!token) throw new Error('拿不到 token，后续无法继续');

  /* ---------------------------------------------- ① 官方实验真的发布在共享库 */
  const wanted = JSON.parse(fs.readFileSync('data/shared-experiments.json', 'utf8'));
  const shared = await api('/api/scenes?scope=shared&limit=200');
  const items = shared.json?.items || [];
  check('共享库接口可用', shared.status === 200 && shared.json?.ok === true, `HTTP ${shared.status}`);
  check('共享库里每份都是已共享状态',
    items.length > 0 && items.every((x) => x.visibility === 'shared'),
    `共 ${items.length} 份`);

  const official = items.filter((x) => x.source === 'official');
  check('16 份官方共享实验已发布且不多不少', official.length === 16,
    `官方 ${official.length} 份 / 期望 ${wanted.length} 份`);
  const titles = new Set(items.map((x) => x.title));
  const missing = wanted.filter((x) => !titles.has(x.scene.title)).map((x) => x.topic);
  check('16 个官方实验标题在共享库里都能搜到', missing.length === 0,
    missing.length ? `缺：${missing.join(',')}` : wantSubjects(wanted));
  check('官方实验不挂在登录账号下（不会跑回「我的场景」）',
    official.length > 0 && official.every((x) => x.mine === false),
    `mine=true 的有 ${official.filter((x) => x.mine).length} 份`);

  const first = official[0];
  if (first) {
    const detail = await api(`/api/scenes/${first.id}`);
    const scene = detail.json?.item?.scene;
    check('共享实验正文可读且是完整实验场景',
      detail.status === 200 && !!scene?.title &&
      Array.isArray(scene.params) && scene.params.length >= 2 &&
      Array.isArray(scene.objects) && scene.objects.length >= 4 &&
      Array.isArray(scene.readouts) && scene.readouts.length >= 2,
      `「${scene?.title || '—'}」${Array.isArray(scene?.objects) ? scene.objects.length : 0} 个物体`);
  } else {
    check('共享实验正文可读且是完整实验场景', false, '共享库里没有官方实验');
  }

  const drafts = Number(sql("SELECT COUNT(*) FROM scene_library WHERE id IN (5,6,7) AND visibility='shared' AND review_status != 'removed'"));
  check('老师「我的场景」里那 3 条私密草稿已发布为共享', drafts === 3, `已共享 ${drafts}/3`);

  /* --------------------------------- ② 模糊兜底通道确实不存在，按题只认精确命中 */
  const featured = await api('/api/community/featured');
  check('列内置实验的 /featured 接口已删除', featured.status === 404, `HTTP ${featured.status}`);
  const fallback = await api('/api/community/fallback', { method: 'POST', body: { subject: 'physics' } });
  check('按学科抓相近实验的 /fallback 接口已删除', fallback.status === 404, `HTTP ${fallback.status}`);

  const absent = await api('/api/community/lookup', {
    method: 'POST', body: { questionKey: 'dh:no_such_question_0000', subject: 'physics' },
  });
  check('不存在的题目键不命中，且不假称精确命中',
    absent.json?.hit === false && absent.json?.exactMatch !== true,
    `hit=${absent.json?.hit}`);

  const sibling = await api('/api/community/lookup', {
    method: 'POST', body: { questionKey: 'dh:verifyfix25different', subject: TEMP_SUBJECT },
  });
  check('同学科但不同题目依然不命中（绝不 50% 匹配替换）',
    sibling.json?.hit === false && sibling.json?.exactMatch !== true,
    `hit=${sibling.json?.hit}`);

  // 临时插一条「精确题目指纹」样本，验证命中通道和 exactMatch 标记，验完立刻删
  const fp = fingerprint(TEMP_QK, TEMP_SUBJECT);
  sql(`DELETE FROM community_samples WHERE fingerprint = '${fp}'`);
  sql(`INSERT INTO community_samples (fingerprint, anonymous_id, subject, title, question_excerpt, scene_json)
       VALUES ('${fp}', '${TEMP_ANON}', '${TEMP_SUBJECT}', '验收临时样本', '', '{}')`);
  const exact = await api('/api/community/lookup', {
    method: 'POST', body: { questionKey: TEMP_QK, subject: TEMP_SUBJECT },
  });
  check('精确题目指纹命中，且明确标注 exactMatch（桌面端只认这个）',
    exact.json?.hit === true && exact.json?.exactMatch === true &&
    exact.json?.savedModelCall === true && !!exact.json?.scene,
    `hit=${exact.json?.hit}, exactMatch=${exact.json?.exactMatch}`);
  sql(`DELETE FROM community_samples WHERE fingerprint = '${fp}'`);

  const builtin = Number(sql("SELECT COUNT(*) FROM community_samples WHERE anonymous_id = 'builtin'"));
  check('fix24 错位的 builtin 伪样本已清空', builtin === 0, `残留 ${builtin} 条`);

  /* ---------------------------------------------- ③ 失败报告脱敏（fix24 能力回归） */
  const dirty = {
    kind: 'scene_generation_failed', stage: 'parse_scene', errorCode: 'parse_rejected',
    gapCodes: ['few_solids', 'few_readouts'],
    appVersion: 'Valpha-fix25', platform: 'win32', subject: '物理',
    elapsedMs: 12345, attempt: 2,
    questionText: '小明有3个苹果求摆长', stack: 'C:\\Users\\张老师\\AppData',
    apiKey: 'sk-verify-fix25-secret', accountId: 987654, imageBase64: 'AAAA',
  };
  const report = await api('/api/failures', { method: 'POST', body: dirty });
  check('失败报告接口接受合法枚举', report.status === 200 && report.json?.ok === true, `HTTP ${report.status}`);

  const row = sql('SELECT kind, stage, error_code, gap_codes, app_version, platform, subject, elapsed_ms, attempt FROM failure_reports ORDER BY id DESC LIMIT 1');
  const leaks = ['小明', '张老师', 'AppData', 'sk-verify', '987654', 'AAAA'];
  check('库里只存枚举与数字，私货全部没落地', !!row && leaks.every((x) => !row.includes(x)),
    row ? row.slice(0, 120) : '(无记录)');
  check('枚举字段正确落库', /parse_rejected/.test(row) && /few_solids/.test(row) && /12345/.test(row));

  const admin = await api('/api/admin/failures?days=30');
  check('管理员失败分布看板可用', admin.status === 200 && admin.json?.ok === true && admin.json?.total >= 1,
    `HTTP ${admin.status}，total=${admin.json?.total}`);

  sql("DELETE FROM failure_reports WHERE app_version = 'Valpha-fix25' AND elapsed_ms = 12345");
  const left = Number(sql('SELECT COUNT(*) FROM failure_reports'));
  const tempLeft = Number(sql(`SELECT COUNT(*) FROM community_samples WHERE anonymous_id = '${TEMP_ANON}'`));
  const reportLeft = Number(sql("SELECT COUNT(*) FROM failure_reports WHERE app_version='Valpha-fix25' AND elapsed_ms=12345"));
  check('验收临时数据已清理', tempLeft === 0 && reportLeft === 0,
    `failure_reports 剩余 ${left} 行，临时社区样本 ${tempLeft} 条`);
} catch (err) {
  check('验收过程无异常', false, err.message);
} finally {
  // 异常路径也要把临时样本清掉，绝不把测试数据留在生产库
  try { sql(`DELETE FROM community_samples WHERE anonymous_id = '${TEMP_ANON}'`); } catch { /* 忽略 */ }
  try { sql("DELETE FROM failure_reports WHERE app_version = 'Valpha-fix25' AND elapsed_ms = 12345"); } catch { /* 忽略 */ }
}

function wantSubjects(list) {
  const s = [...new Set(list.map((x) => x.subject))];
  return `覆盖 ${s.join('/')}`;
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} PASS / ${failed.length} FAIL`);
process.exit(failed.length ? 1 : 0);
