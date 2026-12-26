/**
 * N15 会话治理：用户报「未知原因产生大量新会话」。
 *
 * 这组测试的重点不是"功能对不对"，而是**统计现象能不能被结构挡住**：
 * 半小时刷出几十条空会话，靠人点半小时验证既慢又不可复现；
 * 用「构造 250 条会话」这种极端输入一次性证明规则有效，才是可靠的做法。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const { sessionKeyOf, findByKey, pruneEmptySessions, capSessions } = nodeRequire(
  path.join(here, '..', 'dist-electron', 'shared', 'session-hygiene.js'),
);

function sess(id, { msgs = 0, updatedAt = 1000, pinned = false, key } = {}) {
  return {
    id,
    title: id,
    pinned,
    messages: Array.from({ length: msgs }, (_, i) => ({ id: `${id}-${i}` })),
    createdAt: updatedAt,
    updatedAt,
    ...(key ? { key } : {}),
  };
}

test('sessionKeyOf：同一天同一 key（跨小时稳定）', () => {
  const a = sessionKeyOf(new Date(2026, 10, 3, 8, 0, 0));
  const b = sessionKeyOf(new Date(2026, 10, 3, 20, 30, 0));
  assert.equal(a, b);
  assert.equal(a, '2026-11-03:adhoc');
});

test('sessionKeyOf：换一天就换 key', () => {
  assert.notEqual(sessionKeyOf(new Date(2026, 10, 3, 23, 59)), sessionKeyOf(new Date(2026, 10, 4, 0, 1)));
});

test('findByKey：同 key 只返回第一条，没有则 null', () => {
  const list = [sess('a', { key: 'k1' }), sess('b', { key: 'k1' })];
  assert.equal(findByKey(list, 'k1').id, 'a');
  assert.equal(findByKey(list, 'k2'), null);
});

test('pruneEmptySessions：只留 1 条空会话，其余丢弃', () => {
  const list = [sess('e1'), sess('e2'), sess('e3'), sess('full', { msgs: 2 })];
  const r = pruneEmptySessions(list, 'e1');
  assert.equal(r.removed, 2);
  assert.equal(r.kept.filter((s) => s.messages.length === 0).length, 1);
  assert.ok(r.kept.some((s) => s.id === 'full'), '有消息的会话不能被清');
});

test('pruneEmptySessions：优先保留活跃的那条空会话', () => {
  const list = [sess('e1'), sess('e2'), sess('e3')];
  const r = pruneEmptySessions(list, 'e3');
  assert.ok(r.kept.some((s) => s.id === 'e3'), '活跃会话不该被当成垃圾清掉');
});

test('pruneEmptySessions：本来就干净时不动', () => {
  const list = [sess('a', { msgs: 1 }), sess('b', { msgs: 3 })];
  const r = pruneEmptySessions(list, 'a');
  assert.equal(r.removed, 0);
  assert.equal(r.kept.length, 2);
});

test('capSessions：不超过上限时原样返回（同一顺序）', () => {
  const list = [sess('a'), sess('b'), sess('c')];
  const r = capSessions(list, 200);
  assert.deepEqual(r.kept.map((s) => s.id), ['a', 'b', 'c']);
  assert.equal(r.removed, 0);
});

test('capSessions：250 条压到 200，且留下的是最新的 200 条', () => {
  const list = Array.from({ length: 250 }, (_, i) => sess(`s${i}`, { updatedAt: i }));
  const r = capSessions(list, 200);
  assert.equal(r.kept.length, 200);
  assert.equal(r.removed, 50);
  // 最旧的 s0..s49 应被归档
  assert.ok(!r.kept.some((s) => s.id === 's0'));
  assert.ok(r.kept.some((s) => s.id === 's249'));
});

test('capSessions：置顶会话即使很旧也必须保留', () => {
  const list = Array.from({ length: 250 }, (_, i) => sess(`s${i}`, { updatedAt: i }));
  list[0].pinned = true; // s0 最旧但置顶
  const r = capSessions(list, 200);
  assert.ok(r.kept.some((s) => s.id === 's0'), '置顶被归档 = 用户觉得软件在丢他的东西');
  assert.equal(r.kept.length, 201);
});

test('capSessions：压完保持原有列表顺序（unshift 出来的习惯顺序）', () => {
  const list = Array.from({ length: 10 }, (_, i) => sess(`s${i}`, { updatedAt: i }));
  const r = capSessions(list, 5);
  assert.deepEqual(r.kept.map((s) => s.id), ['s5', 's6', 's7', 's8', 's9']);
});

test('组合：先清空再压上限，不会让空会话把有用会话挤出去', () => {
  // 场景：250 条里前 100 条是空的，且空会话的 updatedAt 最新（刚被刷出来的）
  const empties = Array.from({ length: 100 }, (_, i) => sess(`e${i}`, { updatedAt: 10000 + i }));
  const real = Array.from({ length: 150 }, (_, i) => sess(`r${i}`, { updatedAt: 1000 + i }));
  const pruned = pruneEmptySessions([...empties, ...real], 'e0');
  assert.equal(pruned.kept.filter((s) => s.messages.length === 0).length, 1);
  const capped = capSessions(pruned.kept, 200);
  assert.equal(capped.removed, 0, '清完空会话后 151 条 < 200，不该再归档任何真实会话');
});
