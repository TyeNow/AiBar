/**
 * fix23 云端回归：社区样本 / 结构门槛 / 缓存指纹稳定性 / 提示词不重复。
 *
 * 实证来源：线上 scene_cache 的 4 条真实生成记录，用桌面端 requireRich 回放
 * 3 条全部被拒（空场景、实体 3 个 + label 5 个、读数 0 条）。
 * 这些用例把「云端必须能识别不合格场景」和「同题指纹必须稳定」钉死。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const { assessSceneStructure } = await import('../src/services/scene-validate.js');
const { communityFingerprint, normalizeQuestionKey } = await import('../src/services/community.js');
const { fingerprintOf } = await import('../src/services/scene-cache.js');
const { buildMessages } = await import('../src/services/providers.js');

/* 线上真实样本（结构精简，保留关键统计） */
const realSamples = [
  { title: '桌面环境', params: [], objects: [], readouts: [] },
  {
    title: '单摆运动',
    params: [{ key: 'L' }, { key: 'theta' }],
    objects: [
      { kind: 'sphere' }, { kind: 'line' }, { kind: 'arrow' },
      { kind: 'label' }, { kind: 'label' }, { kind: 'label' },
      { kind: 'label' }, { kind: 'label' }, { kind: 'axes' },
    ],
    readouts: [{ label: 'T', expr: '2*pi*sqrt(L/9.8)' }, { label: 'v', expr: 'theta*L' }, { label: 'a', expr: 'theta' }],
  },
  {
    title: '过原点与圆相切的直线',
    params: [{ key: 'r' }],
    objects: Array.from({ length: 9 }, (_, i) => ({ kind: i % 2 ? 'line' : 'arrow' })),
    readouts: [],
  },
];

const goodScene = {
  title: '抛体运动',
  params: [{ key: 'v0' }, { key: 'angle' }],
  objects: [
    { kind: 'sphere' }, { kind: 'plane' }, { kind: 'curve' },
    { kind: 'arrow' }, { kind: 'label' },
  ],
  readouts: [{ label: '射程', expr: 'v0*v0*sin(2*angle)/9.8' }, { label: '最高点', expr: 'v0*sin(angle)' }],
};

/* ---------------------------------------------- ① 云端能识别不合格场景 */
test('线上 3 份真实场景：云端结构门槛必须全部判不合格', () => {
  for (const s of realSamples) {
    const r = assessSceneStructure(s);
    assert.equal(r.ok, false, `${s.title} 曾被桌面端打回，云端不能当成功`);
    assert.ok(r.gaps.length > 0);
  }
  const reasons = realSamples.map((s) => assessSceneStructure(s).gaps.join('；'));
  assert.match(reasons[0], /没有任何物体/);
  assert.match(reasons[1], /实体|文字标签/);
  assert.match(reasons[2], /读数|体\/面/);
});

test('结构合格的场景能过，且复合原语按实体计入', () => {
  const r = assessSceneStructure(goodScene);
  assert.equal(r.ok, true, r.gaps.join('；'));
  assert.ok(r.stats.kinds >= 3);
});

test('null / 数组 / 缺字段不崩', () => {
  for (const v of [null, undefined, [], 'x', {}, { objects: 'no' }]) {
    const r = assessSceneStructure(v);
    assert.equal(r.ok, false);
    assert.ok(Array.isArray(r.gaps));
  }
});

test('gateway 写缓存/云库前必须先过结构门槛，且响应带 sceneQuality', () => {
  const g = read('src/routes/gateway.js');
  const gate = g.indexOf('assessSceneStructure(parsedScene)');
  const write = g.indexOf('putSceneCache({');
  assert.ok(gate >= 0, '必须调用结构判定');
  assert.ok(write > gate, '结构判定必须排在写缓存之前');
  assert.match(g, /quality\?\.ok/, '写库条件必须包含结构合格');
  assert.match(g, /sceneQuality:/, '响应必须带结构结论');
  assert.match(g, /questionKey/, '必须接收稳定题目键');
  assert.match(g, /retryHint/, '必须接收独立的重试提示');
});

/* ---------------------------------------------- ② 缓存指纹稳定 */
test('有 questionKey 时：重试提示与截图字节变化都不改变指纹', () => {
  const base = { accountId: 7, task: 'scene', subject: 'physics', modelKey: 'm', promptProfile: 'general', questionKey: 'dhash:abcdef' };
  const a = fingerprintOf({ ...base, text: '第一轮', imageBase64: 'AAAA' });
  const b = fingerprintOf({ ...base, text: '上一轮没有成功：实体只有 3 个…', imageBase64: 'BBBB' });
  const c = fingerprintOf({ ...base, text: '', imageBase64: '' });
  assert.equal(a, b, '同一道题重试不应换指纹（线上 4 次生成 4 个指纹的 bug）');
  assert.equal(a, c, '截图字节不该参与指纹');
});

test('没传 questionKey 的老客户端沿用旧口径（不会因为升级而全部 miss）', () => {
  const base = { accountId: 7, task: 'scene', subject: 'physics' };
  const a = fingerprintOf({ ...base, text: '某道题', imageBase64: 'AAAA' });
  const b = fingerprintOf({ ...base, text: '某道题', imageBase64: 'BBBB' });
  assert.notEqual(a, b, '旧口径下图片仍参与哈希');
});

test('communityFingerprint 不受空白/标点/大小写影响，但不同题不同', () => {
  assert.equal(communityFingerprint('  单摆  周期 T？  ', 'physics'),
    communityFingerprint('单摆周期T?', 'physics'));
  assert.notEqual(communityFingerprint('单摆周期', 'physics'),
    communityFingerprint('平抛初速度', 'physics'));
  assert.equal(normalizeQuestionKey('  ＡＢＣ  '), 'abc');
});

/* ---------------------------------------------- ③ 提示词不重复、不污染指纹 */
test('buildMessages：retryHint 只追加一次，且不把生成指令塞进 extra', () => {
  const msgs = buildMessages({
    task: 'scene', subject: 'physics', text: '', imageBase64: '',
    retryHint: '实体只有 3 个；读数 0 条',
  });
  const user = msgs.find((m) => m.role === 'user');
  const userText = user.content.find((c) => c.type === 'text').text;
  assert.equal((userText.match(/【上一轮的具体问题/g) || []).length, 1, '修正清单只能出现一次');
  assert.match(userText, /实体只有 3 个/);
  const without = buildMessages({ task: 'scene', subject: 'physics', text: '', imageBase64: '' });
  const plain = without.find((m) => m.role === 'user').content.find((c) => c.type === 'text').text;
  assert.doesNotMatch(plain, /上一轮/);
});

/* ---------------------------------------------- ④ 隐私与迁移 */
test('社区表不含题目原文/截图/账号字段，且语句幂等', () => {
  const sql = read('src/migrations/0008_community.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS community_samples/);
  assert.match(sql, /anonymous_id/);
  assert.match(sql, /UNIQUE KEY uk_cs_fingerprint/);
  assert.doesNotMatch(sql, /image_base64|owner_id|account_id|user_id/i, '不得存可识别信息或截图');
  assert.match(sql, /question_excerpt\s+VARCHAR\(300\)/, '摘要长度必须受限');
});

test('社区服务：匿名 ID 白名单、事件白名单、命中失败降级', () => {
  const c = read('src/services/community.js');
  const r = read('src/routes/community.js');
  assert.match(c, /A-Za-z0-9_-/, '匿名 ID 必须做字符白名单');
  assert.match(c, /EVENT_KINDS/, '事件必须白名单');
  assert.match(c, /assessSceneStructure/, '收录前必须过结构门槛');
  assert.match(r, /degraded: true/, '查社区失败必须降级为未命中，不能阻断生成');
  assert.match(r, /savedModelCall: true/, '命中要明确告诉客户端别再调模型');
});

test('server.js 注册了社区路由', () => {
  assert.match(read('src/server.js'), /await fastify\.register\(communityRoutes\)/);
});
