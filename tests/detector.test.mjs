/**
 * DetectorService 单测（V1.6 回归审查）。
 *
 * 说明：src/main/detector.ts 只依赖 node:child_process（无 electron 运行时依赖），
 * 编译产物 dist-electron/main/detector.js 可在纯 Node 里 require。
 *
 * 覆盖点：快照拷贝语义、启停生命周期（定时器不泄漏）、监听器回调异常不冒泡。
 * 运行：npm run build 后执行  node --test tests/detector.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { DetectorService } = require(path.join(here, '..', 'dist-electron', 'main', 'detector.js'));

test('getDetection 返回快照拷贝，外部篡改不影响内部状态', () => {
  const d = new DetectorService();
  const snap = d.getDetection();
  snap.ppt = true;
  snap.seewoWhiteboard = true;
  assert.equal(d.getDetection().ppt, false);
  assert.equal(d.getDetection().seewoWhiteboard, false);
});

test('start/stop 生命周期：stop 后定时器清空且可重复调用', () => {
  const d = new DetectorService();
  assert.equal(d.isRunning(), false);
  d.start();
  assert.equal(d.isRunning(), true, 'start 后应处于运行态');
  d.stop();
  assert.equal(d.isRunning(), false, 'stop 后定时器应清空');
  assert.doesNotThrow(() => d.stop(), '重复 stop 应安全');
});

test('start 重复调用不叠加定时器', () => {
  const d = new DetectorService();
  d.start();
  const first = d.isRunning();
  d.start();
  d.start();
  assert.equal(first, true);
  d.stop();
  assert.equal(d.isRunning(), false, '一次 stop 即清空（未叠加多个定时器）');
});

test('监听器回调抛错不冒泡到广播方（emit 内部兜底）', () => {
  const d = new DetectorService();
  const seen = [];
  d.on('change', () => {
    throw new Error('监听方炸了');
  });
  d.on('change', (s) => seen.push(s));
  // emit 是编译后的普通方法（TS private 仅编译期约束），直接触发以验证兜底
  const state = { ppt: true, seewoWhiteboard: false, seewoVisualizer: false };
  assert.doesNotThrow(() => d.emit(state));
  assert.equal(seen.length, 1, '第二个监听器仍应收到广播');
  assert.deepEqual(seen[0], state);
});

test('退订函数生效：unsubscribe 后不再收到广播', () => {
  const d = new DetectorService();
  let count = 0;
  const off = d.on('change', () => {
    count += 1;
  });
  d.emit({ ppt: false, seewoWhiteboard: false, seewoVisualizer: false });
  assert.equal(count, 1);
  off();
  d.emit({ ppt: true, seewoWhiteboard: false, seewoVisualizer: false });
  assert.equal(count, 1, '退订后不应再收到广播');
});
