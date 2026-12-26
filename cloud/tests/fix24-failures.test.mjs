/**
 * fix24/fix25 云端回归：匿名失败报告 / 官方共享实验 / 按题 100% 精确命中 / Gitee 附件上限。
 *
 * 守三个要害：
 *  ① 失败报告**绝不能变成内容收集器**——题目、堆栈、Key、账号一个都进不来；
 *  ② 官方预设实验必须真的发布在「共享库」(scene_library visibility=shared)，
 *     且每份都过结构门槛（不然塞进实验台就是白屏）；
 *  ③ 按题自动引用**只能是精确等值命中**——不存在任何「像就引用 / 同学科兜底 /
 *     50% 匹配替换」的通道。这是 fix25 老师定下的硬规则，注释里说明历史可以，
 *     但可执行代码里一旦重新出现这些函数 / 路由，测试必须红。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeFailureReport, FAILURE_ENUMS } from '../src/services/failure-reports.js';
import { assessSceneStructure } from '../src/services/scene-validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
/** 只看可执行代码：注释里允许解释「为什么删掉了某条通道」 */
const codeOnly = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/* ------------------------------------------------ ① 脱敏：塞什么都进不来 */
test('失败报告只收敛成枚举与数字，任何自由文本都被丢弃', () => {
  const dirty = {
    kind: '随便什么类型',
    stage: '../../etc/passwd',
    errorCode: '题目原文：小明有 3 个苹果，求摆长',
    gapCodes: ['few_solids', 'sk-abcdefghijklmn', '这是题目原文', 'few_solids'],
    appVersion: 'Valpha-fix25',
    platform: 'win32',
    subject: '物理',
    elapsedMs: 99_999_999,
    attempt: 999,
    // 这些字段即使出现也一律不读
    stack: 'Error: at C:\\Users\\张老师\\AppData\\...',
    imageBase64: 'data:image/png;base64,AAAA',
    apiKey: 'sk-super-secret',
    accountId: 12345,
    message: '模型返回了题目原文',
  };
  const r = normalizeFailureReport(dirty);
  assert.equal(r.kind, 'unknown');
  assert.equal(r.stage, 'unknown');
  assert.equal(r.errorCode, 'unknown');
  assert.deepEqual(r.gapCodes, ['few_solids', 'unknown']);
  assert.equal(r.appVersion, 'Valpha-fix25');
  assert.equal(r.platform, 'win32');
  assert.equal(r.subject, '物理');
  assert.equal(r.elapsedMs, 600_000);
  assert.equal(r.attempt, 10);
  const flat = JSON.stringify(r);
  for (const bad of ['小明', 'sk-', '张老师', 'AppData', 'base64', '12345', '模型返回']) {
    assert.ok(!flat.includes(bad), `不该出现：${bad}`);
  }
  assert.deepEqual(Object.keys(r).sort(), [
    'appVersion', 'attempt', 'elapsedMs', 'errorCode', 'gapCodes',
    'kind', 'platform', 'stage', 'subject',
  ].sort());
});

test('合法枚举原样保留；null / 数组 / 字符串请求体不炸', () => {
  const r = normalizeFailureReport({
    kind: 'scene_generation_failed',
    stage: 'parse_scene',
    errorCode: 'parse_rejected',
    gapCodes: ['few_readouts', 'no_param_ref'],
    elapsedMs: 1234,
    attempt: 2,
  });
  assert.equal(r.errorCode, 'parse_rejected');
  assert.deepEqual(r.gapCodes, ['few_readouts', 'no_param_ref']);
  assert.equal(r.elapsedMs, 1234);
  for (const v of [null, undefined, [], 'x', 42]) {
    assert.doesNotThrow(() => normalizeFailureReport(v));
    assert.equal(normalizeFailureReport(v).errorCode, 'unknown');
  }
  assert.ok(FAILURE_ENUMS.KINDS.has('app_crash'));
  assert.ok(FAILURE_ENUMS.ERROR_CODES.has('renderer_crashed'));
});

test('表结构里没有账号 / 消息 / 堆栈 / 图片字段，路由不读 auth.uid', () => {
  const sql = read('src/migrations/0009_failure_reports.sql');
  const table = sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS failure_reports'), sql.indexOf('ENGINE=InnoDB', sql.indexOf('CREATE TABLE IF NOT EXISTS failure_reports')));
  assert.match(table, /kind/);
  assert.match(table, /error_code/);
  assert.match(table, /gap_codes/);
  for (const bad of ['account_id', 'tenant_id', 'message', 'stack', 'image', 'question_text', 'api_key']) {
    assert.ok(!table.includes(bad), `失败报告表不该有字段 ${bad}`);
  }
  const route = read('src/routes/failures.js');
  // 注释里会解释「不读 uid」，断言只看代码本身
  const routeCode = codeOnly(route);
  assert.match(route, /requireAuth/, '仍要登录才能提交，防匿名刷接口');
  assert.doesNotMatch(routeCode, /request\.auth\.uid/, '绝不记录谁报的');
  assert.match(read('src/server.js'), /failureRoutes/);
});

test('管理员看板存在，且非 owner 看不到', () => {
  const route = read('src/routes/failures.js');
  assert.match(route, /\/api\/admin\/failures/);
  assert.match(route, /role !== 'owner'/);
  const svc = read('src/services/failure-reports.js');
  assert.match(svc, /failureReportStats/);
  assert.match(svc, /GROUP BY error_code/);
});

/* ------------------------------------------------ ② 官方共享实验（发布到共享库） */
test('16 份官方共享实验全部过云端结构门槛，且覆盖高中四科', () => {
  const items = JSON.parse(read('data/shared-experiments.json'));
  assert.equal(items.length, 16);
  const topics = new Set();
  const subjects = new Set();
  for (const it of items) {
    assert.ok(it.topic && it.subject && Array.isArray(it.keywords) && it.keywords.length,
      `${it.topic} 元信息要全`);
    assert.ok(!topics.has(it.topic), `主题重复：${it.topic}`);
    topics.add(it.topic);
    subjects.add(it.subject);
    // 共享实验是「供人浏览」的资源，绝不伪装成某道真实题目的 dHash 键
    assert.ok(!('questionKey' in it), `${it.topic} 不该带题目键`);
    assert.ok(!String(it.topic).startsWith('builtin:'), `${it.topic} 不该用 builtin 伪键`);
    const scene = it.scene;
    assert.ok(String(scene.title || '').trim(), `${it.topic} 要有标题`);
    assert.ok(String(scene.brief || '').trim(), `${it.topic} 共享前必须写一句简介`);
    assert.ok(Array.isArray(scene.tags) && scene.tags.length, `${it.topic} 要有检索标签`);
    assert.equal(scene.subject, it.subject, `${it.topic} 场景内学科要和元信息一致`);
    const q = assessSceneStructure(scene);
    assert.equal(q.ok, true, `${it.topic}：${q.gaps.join('；')}`);
    assert.ok(q.stats.solids >= 4 && q.stats.kinds >= 3 && q.stats.readouts >= 2);
  }
  for (const s of ['physics', 'chemistry', 'biology', 'math']) {
    assert.ok(subjects.has(s), `共享实验要覆盖 ${s}`);
  }
});

test('fix25：可执行代码里不存在任何模糊兜底通道，按题引用只认精确等值', () => {
  const svc = read('src/services/community.js');
  const route = read('src/routes/community.js');
  for (const [name, src] of [['service', svc], ['route', route]]) {
    const code = codeOnly(src);
    assert.doesNotMatch(code, /featuredFallback/, `${name} 不该再有兜底函数`);
    assert.doesNotMatch(code, /listFeaturedSamples/, `${name} 不该再列内置实验`);
    assert.doesNotMatch(code, /\/api\/community\/fallback/, `${name} 不该再有 fallback 路由`);
    assert.doesNotMatch(code, /\/api\/community\/featured/, `${name} 不该再有 featured 路由`);
  }
  assert.match(svc, /WHERE fingerprint = \? LIMIT 1/, '只能按题目指纹等值查');
  const svcCode = codeOnly(svc);
  assert.doesNotMatch(svcCode, /LIKE|ORDER BY \(subject = \?\)|is_featured = 1/,
    '禁止相似度 / 同学科排序 / 精选兜底');
  assert.match(route, /exactMatch: true/, '/lookup 必须明确标注这是精确命中');
  assert.match(route, /savedModelCall: true/, '只有精确命中才省掉模型调用');
  // 注释里要写清「这是故意删的」，防止后人以为是漏实现又给加回来
  assert.match(svc, /故意删掉了/);
  assert.match(route, /故意不再有/);
});

test('迁移幂等；发布脚本写的是 scene_library 共享状态，不是 community_samples', () => {
  const sql = read('src/migrations/0009_failure_reports.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS failure_reports/);
  assert.match(sql, /PREPARE stmt_featured/);
  assert.match(sql, /DEALLOCATE PREPARE stmt_idx/);
  assert.match(sql, /fix25 起/, '迁移注释要说明这三列在 fix25 已停用');

  const seed = read('scripts/seed-shared-experiments.mjs');
  assert.match(seed, /INSERT INTO scene_library/);
  assert.match(seed, /'official', 'shared', 'auto'/, '官方实验直接以共享状态入库');
  assert.match(seed, /const OFFICIAL_OWNER_ID = 0/,
    '官方资源不挂任何真实账号，免得又跑回「我的场景」');
  assert.match(seed, /assessSceneStructure/, '发布前必须过结构门槛');
  assert.match(seed, /ON DUPLICATE KEY UPDATE/, '可重复跑');
  assert.doesNotMatch(seed, /use_count = 0/, '重复跑不能清掉老师手动引用计数');
  assert.doesNotMatch(seed, /INSERT INTO community_samples/, '绝不往按题匹配表里塞预设实验');
  assert.match(seed, /DELETE FROM community_samples WHERE anonymous_id = 'builtin'/,
    '清掉 fix24 注入的错位伪样本');
  assert.match(seed, /DRAFTS_TO_PUBLISH/, '只发布明确列出的 3 条私密草稿');
  assert.match(seed, /WHERE id = \? AND visibility = 'private'/,
    '绝不 blanket-update 所有 private，新沉淀草稿仍默认私密');

  // 部署脚本必须同步并调用新种子脚本，不能再调旧脚本
  const deploy = read('scripts/deploy.sh');
  assert.match(deploy, /seed-shared-experiments\.mjs/);
  assert.doesNotMatch(deploy, /node scripts\/seed-community\.mjs/,
    '旧脚本会往按题匹配表写伪样本且依赖已删的 fallback，不能再被部署调用');
});

/* ------------------------------------------------ ③ Gitee 附件上限 */
test('上传脚本挡住 Gitee 100M 单附件上限并提示 1G 总量', () => {
  const s = read('scripts/upload-release-assets.mjs');
  assert.match(s, /GITEE_ASSET_LIMIT = 100_000_000/);
  assert.match(s, /bytes\.length > GITEE_ASSET_LIMIT/);
  assert.match(s, /总量上限 1G/);
  assert.match(s, /help\.gitee\.com\/repository\/release\/create/);
});
