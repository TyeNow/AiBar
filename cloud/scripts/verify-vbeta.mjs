#!/usr/bin/env node
/**
 * Vbeta 线上端到端验收（在服务器 /opt/aibar-cloud 目录下跑）。
 *
 * 与 verify-fix25.mjs 互补：那份验「共享实验 / 精确命中 / 脱敏」，
 * 这份专验 #69 的云端改动**是否真的部署生效**，不靠「本地代码看起来对」：
 *   ① 运行时直接调 resolveGenerationParams：scene 输出下限、封顶、温度，chat 口径不变；
 *   ② 源码闸门：finish_reason=length 截断检测、截断不误伤 Key 状态灯；
 *   ③ 新错误码 upstream_truncated 进白名单，POST /api/failures 后读库确认
 *      落库正确、夹带的题目原文/堆栈/Key 一个字没进；清理测试数据；
 *   ④ fix25 硬规则回归：/featured、/fallback 仍 404，社区查询仍不假称命中。
 *
 * 用法：cd /opt/aibar-cloud && node scripts/verify-vbeta.mjs
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolveGenerationParams } from '../src/services/providers.js';
import { normalizeFailureReport } from '../src/services/failure-reports.js';
import { config } from '../src/config.js';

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

const TEMP_MARK = 'Vbeta';
const TEMP_ELAPSED = 67890;

try {
  /* --------------------------------- ① 服务活着 */
  const health = await api('/health');
  check('云端 /health 正常', health.status === 200 && health.json?.ok === true,
    `HTTP ${health.status}`);

  /* --------------------------------- ② 运行时参数（直接调部署后的函数） */
  const scene = resolveGenerationParams({ jsonMode: true });
  check('scene 输出下限已生效，不再是 2048', scene.outputTokens > 2048,
    `${scene.outputTokens} tokens`);
  check('scene 输出等于 config 下限', scene.outputTokens === config.gateway.sceneOutputTokens,
    `config=${config.gateway.sceneOutputTokens}`);
  check('scene 温度 ≤ 0.4', scene.temperature <= 0.4, `${scene.temperature}`);
  check('scene 请求小值会被抬到下限',
    resolveGenerationParams({ maxTokens: 512, jsonMode: true }).outputTokens >= 4096);
  const capped = resolveGenerationParams({ maxTokens: 999999, jsonMode: true });
  check('scene 输出有封顶（防止成本失控）',
    capped.outputTokens === config.gateway.sceneOutputTokensCap && capped.outputTokens <= 8192,
    `${capped.outputTokens}`);
  const chat = resolveGenerationParams({});
  check('chat 口径未受影响（2048 / 0.7）',
    chat.outputTokens === 2048 && chat.temperature === 0.7, JSON.stringify(chat));
  check('脏 maxTokens（Infinity / NaN）不产出非法 token',
    Number.isFinite(resolveGenerationParams({ maxTokens: Infinity, jsonMode: false }).outputTokens) &&
    Number.isFinite(resolveGenerationParams({ maxTokens: NaN, jsonMode: true }).outputTokens));

  /* --------------------------------- ③ 截断闸门已上线 */
  const providers = fs.readFileSync('src/services/providers.js', 'utf8');
  check('上游 finish_reason=length 截断闸门已部署',
    /finish_reason === 'length'/.test(providers) && /output_truncated/.test(providers));
  const gateway = fs.readFileSync('src/routes/gateway.js', 'utf8');
  check('截断不误伤 Key 状态灯', /err\?\.code !== 'output_truncated'/.test(gateway));
  check('upstream_truncated 已进失败报告白名单',
    normalizeFailureReport({ errorCode: 'upstream_truncated' }).errorCode === 'upstream_truncated');
  check('带原文的自由文本仍被降级为 unknown',
    normalizeFailureReport({ errorCode: '上游输出被截断：小明有3个苹果' }).errorCode === 'unknown');

  /* --------------------------------- ④ 登录 + 端到端落库 */
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { username: env.AIBAR_BOOTSTRAP_USERNAME, password: env.AIBAR_BOOTSTRAP_PASSWORD },
  });
  token = login.json?.token || login.json?.accessToken || '';
  check('引导账号登录', login.status === 200 && !!token, `HTTP ${login.status}`);

  const report = await api('/api/failures', {
    method: 'POST',
    body: {
      kind: 'scene_generation_failed', stage: 'cloud_generate',
      errorCode: 'upstream_truncated', gapCodes: ['unknown'],
      appVersion: TEMP_MARK, platform: 'win32', subject: '物理',
      elapsedMs: TEMP_ELAPSED, attempt: 1,
      questionText: '小明有3个苹果求摆长', stack: 'C:\\Users\\张老师\\AppData',
      apiKey: 'sk-vbeta-verify-secret', accountId: 987654, imageBase64: 'AAAA',
    },
  });
  check('截断码能被服务端接收', report.status === 200 && report.json?.ok === true,
    `HTTP ${report.status}`);

  const row = sql(`SELECT * FROM failure_reports WHERE app_version = '${TEMP_MARK}' AND elapsed_ms = ${TEMP_ELAPSED} ORDER BY id DESC LIMIT 1`);
  check('截断码正确落库（没被白名单降级成 unknown）', /upstream_truncated/.test(row),
    row ? row.slice(0, 120) : '(无记录)');
  const leaks = ['小明', '张老师', 'AppData', 'sk-vbeta', '987654', 'AAAA'];
  check('夹带的私货一个字没落地', !!row && leaks.every((x) => !row.includes(x)),
    row ? row.slice(0, 120) : '(无记录)');

  /* --------------------------------- ⑤ fix25 硬规则没被挤掉 */
  const featured = await api('/api/community/featured');
  check('列内置实验的 /featured 仍是 404', featured.status === 404, `HTTP ${featured.status}`);
  const fallback = await api('/api/community/fallback', { method: 'POST', body: { subject: 'physics' } });
  check('按学科抓相近实验的 /fallback 仍是 404', fallback.status === 404, `HTTP ${fallback.status}`);
  const absent = await api('/api/community/lookup', {
    method: 'POST', body: { questionKey: 'dh:vbeta_no_such_question', subject: 'physics' },
  });
  check('不存在的题不命中、不假称精确命中',
    absent.json?.hit === false && absent.json?.exactMatch !== true,
    `hit=${absent.json?.hit}`);
} catch (err) {
  check('验收过程无异常', false, err.message);
} finally {
  // 异常路径也清理，绝不把测试数据留在生产库
  try {
    sql(`DELETE FROM failure_reports WHERE app_version = '${TEMP_MARK}' AND elapsed_ms = ${TEMP_ELAPSED}`);
  } catch { /* 忽略 */ }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} PASS / ${failed.length} FAIL`);
process.exitCode = failed.length ? 1 : 0;
