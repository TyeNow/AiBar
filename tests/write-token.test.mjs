/**
 * R09：PPT 写入的一次性授权令牌。
 *
 * 用户明确要求「即使设置里开了允许授权，每次改 PPT 都必须弹窗」。
 * 这条测试守的就是「不能变相变成永久同意」：
 * ① 令牌用完即废，不可复用；
 * ② 换文件/换改动即失效；
 * ③ **失败的消费不消耗额度**（否则攻击者用错参数就能把合法令牌烧掉）；
 * ④ 过期失效。
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const mod = nodeRequire(path.join(here, '..', 'dist-electron', 'main', 'lesson-consent.js'));
const { issueWriteToken, consumeWriteToken, __resetWriteTokensForTest, WRITE_TOKEN_TTL_MS } = mod;

const FILE = 'C://Users//T//demo.pptx';
const HASH = 'sha256:abc123';
const T0 = 1_700_000_000_000; // 固定时间，避免依赖真实时钟

beforeEach(() => __resetWriteTokensForTest());

test('正常消费成功', () => {
  const t = issueWriteToken(FILE, HASH, T0, 'tok-1');
  assert.deepEqual(consumeWriteToken(t, FILE, HASH, T0 + 1000), { ok: true });
});

test('同一令牌第二次消费失败（一次性）', () => {
  const t = issueWriteToken(FILE, HASH, T0, 'tok-2');
  assert.equal(consumeWriteToken(t, FILE, HASH, T0 + 1000).ok, true);
  const second = consumeWriteToken(t, FILE, HASH, T0 + 2000);
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'already-consumed');
});

test('换文件即失效', () => {
  const t = issueWriteToken(FILE, HASH, T0, 'tok-3');
  const r = consumeWriteToken(t, 'C://Users//T//other.pptx', HASH, T0 + 1000);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'file-mismatch');
});

test('换改动即失效（diff 不匹配）', () => {
  const t = issueWriteToken(FILE, HASH, T0, 'tok-4');
  const r = consumeWriteToken(t, FILE, 'sha256:different', T0 + 1000);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'diff-mismatch');
});

test('过期失效', () => {
  const t = issueWriteToken(FILE, HASH, T0, 'tok-5');
  const r = consumeWriteToken(t, FILE, HASH, T0 + WRITE_TOKEN_TTL_MS + 1);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'expired');
});

test('刚好在有效期内仍可用', () => {
  const t = issueWriteToken(FILE, HASH, T0, 'tok-6');
  assert.equal(consumeWriteToken(t, FILE, HASH, T0 + WRITE_TOKEN_TTL_MS).ok, true);
});

test('失败的消费不消耗额度：用错文件试一次后，正确文件仍可用', () => {
  const t = issueWriteToken(FILE, HASH, T0, 'tok-7');
  assert.equal(consumeWriteToken(t, 'C://wrong.pptx', HASH, T0 + 100).ok, false);
  assert.equal(consumeWriteToken(t, FILE, HASH, T0 + 200).ok, true, '前面那次失败不该烧掉令牌');
});

test('null / undefined 不崩，返回 already-consumed', () => {
  for (const v of [null, undefined]) {
    const r = consumeWriteToken(v, FILE, HASH, T0);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'already-consumed');
  }
});

test('坏 issuedAt（NaN）视为过期，不放行', () => {
  const t = { ...issueWriteToken(FILE, HASH, T0, 'tok-8'), issuedAt: Number.NaN };
  const r = consumeWriteToken(t, FILE, HASH, T0);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'expired');
});

test('两个不同令牌互不影响', () => {
  const a = issueWriteToken(FILE, HASH, T0, 'tok-a');
  const b = issueWriteToken(FILE, HASH, T0, 'tok-b');
  assert.equal(consumeWriteToken(a, FILE, HASH, T0 + 10).ok, true);
  assert.equal(consumeWriteToken(b, FILE, HASH, T0 + 20).ok, true, 'b 不该被 a 的消费影响');
});
