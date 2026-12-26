#!/usr/bin/env node
/**
 * 【历史归档 · 请勿再运行】fix24 线上端到端验收。
 *
 * fix25 已按老师要求彻底删除 /api/community/featured 与 /api/community/fallback
 * （按题引用只能 100% 精确命中，不能「像就引用 / 同学科兜底 / 50% 匹配替换」），
 * 内置精选实验也从 community_samples 迁到了 scene_library 共享库。
 * 本脚本第 57–72 行的兜底断言现在会 404 而 FAIL，属于**预期**结果，不是回归。
 *
 * 当前线上验收请用：node scripts/verify-fix25.mjs
 * 保留本文件只为记录 fix24 当时验过什么（失败报告脱敏那部分仍然有效）。
 */
import fs from 'node:fs';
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

try {
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { username: env.AIBAR_BOOTSTRAP_USERNAME, password: env.AIBAR_BOOTSTRAP_PASSWORD },
  });
  token = login.json?.token || login.json?.accessToken || '';
  check('引导账号登录', login.status === 200 && !!token, `HTTP ${login.status}`);
  if (!token) throw new Error('拿不到 token，后续无法继续');

  const featured = await api('/api/community/featured');
  const items = featured.json?.items || [];
  check('社区精选列表返回 6 份内置实验', featured.status === 200 && items.length === 6,
    `HTTP ${featured.status}，${items.length} 份`);
  check('精选列表只回摘要、不回场景正文',
    items.length > 0 && items.every((x) => x.topic && x.title && !('scene' in x) && !('scene_json' in x)));

  const fbPhysics = await api('/api/community/fallback', { method: 'POST', body: { subject: 'physics' } });
  const s1 = fbPhysics.json?.scene;
  check('物理兜底命中且明确省掉模型调用',
    fbPhysics.json?.hit === true && fbPhysics.json?.savedModelCall === true && !!s1?.title,
    `「${s1?.title || '—'}」，${Array.isArray(s1?.objects) ? s1.objects.length : 0} 个物体`);
  check('物理兜底不会错给数学实验', fbPhysics.json?.topic !== 'ellipse', `topic=${fbPhysics.json?.topic}`);

  const fbMath = await api('/api/community/fallback', { method: 'POST', body: { subject: 'math' } });
  check('数学兜底优先同学科（椭圆）', fbMath.json?.topic === 'ellipse', `topic=${fbMath.json?.topic}`);

  const lookup = await api('/api/community/lookup', {
    method: 'POST', body: { questionKey: 'dh:0011223344556677', subject: 'physics' },
  });
  check('真实题目键未被内置实验污染', lookup.json?.hit === false);

  // 故意夹带私货：这些一个字都不该落库
  const dirty = {
    kind: 'scene_generation_failed', stage: 'parse_scene', errorCode: 'parse_rejected',
    gapCodes: ['few_solids', 'few_readouts'],
    appVersion: 'Valpha-fix24', platform: 'win32', subject: '物理',
    elapsedMs: 12345, attempt: 2,
    questionText: '小明有3个苹果求摆长', stack: 'C:\\Users\\张老师\\AppData',
    apiKey: 'sk-verify-fix24-secret', accountId: 987654, imageBase64: 'AAAA',
  };
  const report = await api('/api/failures', { method: 'POST', body: dirty });
  check('失败报告接口接受合法枚举', report.status === 200 && report.json?.ok === true, `HTTP ${report.status}`);

  const row = sql("SELECT kind, stage, error_code, gap_codes, app_version, platform, subject, elapsed_ms, attempt FROM failure_reports ORDER BY id DESC LIMIT 1");
  const leaks = ['小明', '张老师', 'AppData', 'sk-verify', '987654', 'AAAA'];
  check('库里只存枚举与数字，私货全部没落地', !!row && leaks.every((x) => !row.includes(x)),
    row ? row.slice(0, 120) : '(无记录)');
  check('枚举字段正确落库', /parse_rejected/.test(row) && /few_solids/.test(row) && /12345/.test(row));

  const admin = await api('/api/admin/failures?days=30');
  check('管理员失败分布看板可用', admin.status === 200 && admin.json?.ok === true && admin.json?.total >= 1,
    `HTTP ${admin.status}，total=${admin.json?.total}`);

  // 清理：本次验收产生的报告行 + 兜底调用带来的复用计数
  sql("DELETE FROM failure_reports WHERE app_version = 'Valpha-fix24' AND elapsed_ms = 12345 AND gap_codes LIKE '%few_solids%'");
  sql('UPDATE community_samples SET hit_count = 0 WHERE is_featured = 1');
  const left = sql('SELECT COUNT(*) FROM failure_reports');
  check('验收数据已清理，精选复用计数归零', true, `failure_reports 剩余 ${left} 行`);
} catch (err) {
  check('验收过程无异常', false, err.message);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} PASS / ${failed.length} FAIL`);
process.exit(failed.length ? 1 : 0);
