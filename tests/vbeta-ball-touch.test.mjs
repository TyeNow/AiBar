/**
 * Vbeta 一体机拖动手感回归。
 *
 * 四处改动都是「低帧率 / 大屏 / 掌触」这类只有一体机才暴露的问题，
 * 桌面鼠标上永远复现不了，所以阈值与判定全部抽成 `ball-geometry.ts` 纯函数逐条钉死，
 * 再用静态接线断言保证 Ball.tsx 真的用上了它们（不然纯函数绿了、页面没变）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installCompilerHooks } from './helpers/dom.mjs';

// 直接 require .ts 源文件，不依赖 dist-electron 是否是刚 build 的
installCompilerHooks();
const require = createRequire(import.meta.url);
const {
  DRAG_THRESHOLD_TOUCH_PX,
  DRAG_THRESHOLD_TOUCH_LARGE_PX,
  FLUSH_FALLBACK_MS,
  PALM_CONTACT_MIN_PX,
  PALM_SUPPRESS_MS,
  dragThreshold,
  isLargeScreenTouch,
  isPalmTouch,
  shouldBeginDrag,
} = require('../src/shared/ball-geometry.ts');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BALL = fs.readFileSync(path.join(ROOT, 'src/renderer/components/Ball.tsx'), 'utf8');

test('大屏触控阈值：只有「非鼠标 + 工作区 ≥1920 DIP」才放宽，鼠标永远不受影响', () => {
  assert.equal(dragThreshold('touch'), DRAG_THRESHOLD_TOUCH_PX, '旧口径默认不变');
  assert.equal(dragThreshold('pen'), DRAG_THRESHOLD_TOUCH_PX);
  assert.equal(dragThreshold('mouse'), 4);
  assert.equal(dragThreshold('touch', true), DRAG_THRESHOLD_TOUCH_LARGE_PX);
  assert.equal(dragThreshold('pen', true), DRAG_THRESHOLD_TOUCH_LARGE_PX);
  assert.equal(dragThreshold('mouse', true), 4, '鼠标哪怕挂 4K 屏也不能放宽');
  assert.ok(DRAG_THRESHOLD_TOUCH_LARGE_PX > DRAG_THRESHOLD_TOUCH_PX);

  assert.equal(isLargeScreenTouch(1920, 'touch'), true);
  assert.equal(isLargeScreenTouch(1919, 'touch'), false);
  assert.equal(isLargeScreenTouch(3840, 'pen'), true);
  assert.equal(isLargeScreenTouch(3840, 'mouse'), false);
  assert.equal(isLargeScreenTouch(Number.NaN, 'touch'), false, '非法宽度不能当成大屏');
});

test('大屏阈值只影响「轻点 vs 拖动」的判定，不改变纯增量位置公式', () => {
  assert.equal(shouldBeginDrag(9, 'touch'), true, '普通触摸 9 DIP 仍可拖');
  assert.equal(shouldBeginDrag(9, 'touch', DRAG_THRESHOLD_TOUCH_LARGE_PX), false, '大屏上 9 DIP 判为轻点');
  assert.equal(shouldBeginDrag(12, 'touch', DRAG_THRESHOLD_TOUCH_LARGE_PX), true);
  assert.equal(shouldBeginDrag(Number.NaN, 'touch', 12), false);
});

test('掌触抑制：大接触椭圆拦下，指尖 / 笔 / 尺寸未知一律放行', () => {
  const ball = 96;
  const limit = Math.max(PALM_CONTACT_MIN_PX, ball * 0.42);
  assert.equal(isPalmTouch('touch', limit - 1, 12, ball), false, '指尖接触不该被误杀');
  assert.equal(isPalmTouch('touch', 80, 60, ball), true, '掌根压屏应拦下');
  assert.equal(isPalmTouch('touch', 200, 120, ball), true);
  assert.equal(isPalmTouch('mouse', 200, 120, ball), false, '鼠标 width/height 不参与');
  assert.equal(isPalmTouch('pen', 200, 120, ball), false, '笔尖接触小，笔不拦');
  assert.equal(isPalmTouch('touch', 1, 1, ball), false, '驱动报 1×1＝尺寸未知，必须放行');
  assert.equal(isPalmTouch('touch', Number.NaN, 10, ball), false);
  assert.equal(isPalmTouch('touch', 40, 40, 240), false, '球越大，允许的指尖接触也越大');
  assert.ok(PALM_SUPPRESS_MS >= 500, '要能盖住「掌触 → 补发 click」的整段延迟');
});

test('rAF 兜底常量与写入锁重排：常量合理，且两条通道互斥', () => {
  assert.ok(FLUSH_FALLBACK_MS >= 16 && FLUSH_FALLBACK_MS <= 60, '兜底要比一帧长、又不能慢到能看出来');
  assert.match(BALL, /setTimeout\(flushPending, FLUSH_FALLBACK_MS\)/);
  // 两个通道谁先到谁取消另一个：一次 pending 只写一次
  assert.match(BALL, /cancelAnimationFrame\(d\.rafId\)/);
  assert.match(BALL, /clearTimeout\(d\.flushTimerId\)/);
  assert.match(BALL, /if \(d\.rafId !== null \|\| d\.flushTimerId !== null\) return;/);
  // 写入锁挡掉的那一帧必须重新排队，否则手指停住时球僵在半路
  assert.match(BALL, /d\.flushTimerId = setTimeout\(\(\) => \{\s*\n\s*d\.flushTimerId = null;\s*\n\s*scheduleFlush\(\);/);
  // 松手要清掉兜底定时器，不能留一个跨手势的野 timer
  assert.match(BALL, /if \(d\.flushTimerId !== null\) \{\s*\n\s*clearTimeout\(d\.flushTimerId\);/);
});

test('接线：掌触在 startDrag 最前面拦下，click 兜底也被吃掉', () => {
  assert.match(BALL, /isPalmTouch\(e\.pointerType, e\.width, e\.height, ballSize\)/);
  assert.match(BALL, /logDrag\('drag:palm-reject'/);
  assert.match(BALL, /palmUntilRef\.current = performance\.now\(\) \+ PALM_SUPPRESS_MS/);
  // 球态 + 细线态两条 click 兜底都要挡
  const guards = BALL.match(/if \(performance\.now\(\) < palmUntilRef\.current\) return;/g) ?? [];
  assert.equal(guards.length, 2, 'onBallClick 与 onLineClick 各一道守卫');
});

test('接线：阈值整次拖动固定，不逐帧重算；且没有引入第二套 mouse 监听', () => {
  assert.match(BALL, /d\.threshold = dragThreshold\(e\.pointerType, isLargeScreenTouch\(currentWorkArea\(\)\.width, e\.pointerType\)\)/);
  assert.match(BALL, /shouldBeginDrag\(Math\.hypot\(dx, dy\), ev\.pointerType, d\.threshold\)/);
  assert.match(BALL, /logDrag\('drag:begin', \{ pointerType: ev\.pointerType, threshold: d\.threshold \}\)/);
  // 单事件源铁律：拖动过程只吃 Pointer Events
  const dragBlock = BALL.slice(BALL.indexOf('function startDrag'), BALL.indexOf('function emitTap'));
  assert.doesNotMatch(dragBlock, /addEventListener\('mousemove'/);
  assert.doesNotMatch(dragBlock, /addEventListener\('mouseup'/);
});
