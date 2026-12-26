/**
 * Vbeta / #69 桌面端回归：把「慢」真正掐掉，而不是只调提示词。
 *
 * 三个钉子：
 *  ① 单次超时按总预算摊派 —— 以前单次写死 60s，第一轮耗掉 55s 后第二轮还能再等 60s，
 *     ipc 里的 MAX_TOTAL_MS=90s 形同虚设，老师最坏要等 115 秒；
 *  ② 登录失效 / 超时 / 输出被截断 / 主动取消不再无条件白重试一整轮；
 *  ③ 社区优先查询最多等 3 秒，这个「加速」通道不许反过来拖慢主链路。
 *
 * 同时守住 fix25 硬规则：#69 不许把「像就引用 / 同学科兜底」偷偷改回来。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const nodeRequire = createRequire(import.meta.url);
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const dist = (rel) => nodeRequire(path.join(root, 'dist-electron', rel));
/** 只看可执行代码：注释里允许解释「为什么这样改」 */
const codeOnly = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const { classifyError } = dist('main/failure-codes.js');

/* ------------------------------------------------ ① 错误分类 */
test('classifyError 把「输出截断」单独归类，且排在「云端生成失败」之前', () => {
  assert.equal(classifyError('上游输出被长度上限截断，场景 JSON 不完整'), 'upstream_truncated');
  // 桌面端拼出来的完整错误带 502 前缀；若先落到 upstream_error 就会被当成网络抖动白重试
  assert.equal(
    classifyError('云端生成失败（502）：上游输出被长度上限截断，场景 JSON 不完整'),
    'upstream_truncated',
  );
  assert.equal(classifyError('云端生成超时（41 秒没有响应）'), 'upstream_timeout');
  assert.equal(classifyError('云端登录已失效，请重新登录'), 'upstream_auth');
  assert.equal(classifyError('云端生成失败（502）：网络不可达'), 'upstream_error');
  assert.equal(classifyError('已取消'), 'cancelled');
});

/* ------------------------------------------------ ② 不再白重试 */
test('不可重试错误直接 break，只有网络抖动/内容不合格才进第二轮', () => {
  const ipc = codeOnly(read('src/main/ipc.ts'));
  assert.match(ipc, /classifyError\(lastReason\)/);
  for (const c of ['upstream_auth', 'upstream_timeout', 'upstream_truncated', 'cancelled']) {
    assert.match(ipc, new RegExp(`code === '${c}'`));
  }
  const cloud = ipc.slice(ipc.indexOf('if (cloudReady)'), ipc.indexOf('if (!hasKey)'));
  const catchAt = cloud.indexOf('} catch (err) {');
  const breakAt = cloud.indexOf('break;', catchAt);
  const contAt = cloud.indexOf('continue;', catchAt);
  assert.ok(catchAt > 0 && breakAt > catchAt && contAt > breakAt,
    'catch 里必须先能 break，再保留 continue');
});

/* ------------------------------------------------ ③ 总预算（Vbeta-fix6 收紧） */
test('单次超时按剩余总预算摊派，55 秒预算不再被撑到 115 秒', () => {
  const ipc = codeOnly(read('src/main/ipc.ts'));
  assert.match(ipc, /const remainingMs = MAX_TOTAL_MS - \(Date\.now\(\) - startedAt\)/);
  assert.match(ipc, /MAX_TOTAL_MS = 55_000/, '总预算由 90 秒收紧到 55 秒');
  assert.match(ipc, /const attemptTimeoutMs = Math\.max\(5_000, Math\.min\(35_000, remainingMs\)\)/);
  assert.match(ipc, /timeoutMs: attemptTimeoutMs/);
  assert.match(ipc, /MAX_TOTAL_MS/);
  // 旧的「只在第二轮入口查一次总耗时」的写法必须消失
  assert.doesNotMatch(ipc, /attempt > 1 && Date\.now\(\) - startedAt > MAX_TOTAL_MS/);
});

test('cloudComplete 接受 timeoutMs 并钳在 [1s, 35s]，超时文案用实际秒数', () => {
  const a = codeOnly(read('src/main/ai-service.ts'));
  assert.match(a, /timeoutMs\?: number/);
  assert.match(a, /Math\.max\(1_000, Math\.min\(35_000, Math\.round\(args\.timeoutMs \?\? 35_000\)\)\)/);
  assert.match(a, /setTimeout\(\(\) => controller\.abort\(\), timeoutMs\)/);
  assert.match(a, /Math\.round\(timeoutMs \/ 1000\)/);
  assert.doesNotMatch(a, /60 秒没有响应/, '超时文案不能再写死 60 秒');
  assert.match(a, /Math\.min\(timeoutMs, Math\.max\(0, Date\.now\(\) - startedAt\)\)/,
    '遥测也要用实际超时口径，不能继续按 60 秒封顶');
});

/* ------------------------------------------------ ④ 社区查询 & 同题秒回 */
test('社区优先查询最多等 0.8 秒，超时当未命中而不是拖慢生成', () => {
  const a = codeOnly(read('src/main/ai-service.ts'));
  const at = a.indexOf('/api/community/lookup');
  assert.ok(at > 0, '社区查询入口还在');
  assert.match(a.slice(at, at + 500), /, 800,/, '社区查询要走短超时');
  assert.match(a, /timeoutMs = 10_000/, '其它云端请求仍用 10 秒默认超时，不被误改');
  // 仍然只认 100% 精确命中
  assert.match(a, /r\?\.exactMatch === true/);
});

test('Vbeta-fix6：同题秒回缓存，命中不再调用模型', () => {
  const ipc = codeOnly(read('src/main/ipc.ts'));
  assert.match(ipc, /SCENE_CACHE_TTL_MS = 5 \* 60_000/);
  assert.match(ipc, /sceneResultCache\.get\(questionKey\)/, '生成前先查同题缓存');
  assert.match(ipc, /cacheSceneResult\(questionKey/, '成功结果写回缓存（fix7 起走统一容量/指纹治理入口）');
  assert.match(ipc, /forceRefresh/, '「重新读题」要能强制绕过缓存');
  assert.match(ipc, /同题秒回/);
  // 缓存未命中才编码图片：JPEG 编码必须在缓存判断之后
  const cacheAt = ipc.indexOf('sceneResultCache.get(questionKey)');
  const encodeAt = ipc.indexOf('const imageUrl = visionSizedDataUrl(shot.path)');
  assert.ok(cacheAt > 0 && encodeAt > cacheAt, '命中时连 JPEG 编码都要省掉');
});

/* ------------------------------------------------ ⑤ 不破坏 fix25 硬规则 */
test('#69 没有把 fix25「绝不模糊替换」的硬规则改回去', () => {
  for (const f of ['src/main/ipc.ts', 'src/main/ai-service.ts']) {
    const s = read(f);
    assert.doesNotMatch(s, /communityFeaturedFallback/);
    assert.doesNotMatch(s, /\/api\/community\/fallback/);
  }
});
