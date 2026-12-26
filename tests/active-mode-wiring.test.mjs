/**
 * R12 端到端：状态机**驱动运行时**，不再是孤岛。
 *
 * 这一组测试和生产代码走同一条路：`ActiveModeService.recompute()` 把
 * 「设置 + 课表 + 检测」推导成 active，再把推导结果翻译成状态机事件；
 * 老师点击 / 截屏完成 / 生成完成由 ipc 层 dispatch 进来。
 *
 * 断言的是**完整一节课的相位序列**：
 *   OFF → IN_CLASS → READY → CAPTURING → ANALYZING → RESULT → DISMISSED → ARMED
 *
 * 为什么必须有这一组：上一轮状态机有 19 项单测，但它只是被 `reduce()` 单独调用，
 * 没有任何一行生产代码用过它 —— 老师完全看不见。单测绿 ≠ 接线成功。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const { ActiveModeService } = nodeRequire(path.join(here, '..', 'dist-electron', 'main', 'active-mode.js'));

/** 造一个最小可用环境：三份输入快照都能被测试随时改写 */
function makeHarness(over = {}) {
  const settings = {
    activeMode: true,
    activeSubjectModes: { math: 'always' },
    detectBoardEnabled: true,
    ...over.settings,
  };
  const classIslandStatus = { phase: 'on-class', subject: 'math', ...over.classIsland };
  const detection = { ppt: false, seewoWhiteboard: false, seewoVisualizer: false, ...over.detection };
  const listeners = { ci: new Set(), det: new Set() };

  const classisland = {
    getStatus: () => classIslandStatus,
    on: (_e, cb) => {
      listeners.ci.add(cb);
      return () => listeners.ci.delete(cb);
    },
  };
  const detector = {
    getDetection: () => detection,
    on: (_e, cb) => {
      listeners.det.add(cb);
      return () => listeners.det.delete(cb);
    },
  };
  const svc = new ActiveModeService(() => settings, classisland, detector);
  return {
    svc,
    settings,
    classIslandStatus,
    detection,
    /** 改检测结果并像真实上游那样触发一次重算 */
    setDetection(patch) {
      Object.assign(detection, patch);
      for (const cb of listeners.det) cb(detection);
    },
    setClassIsland(patch) {
      Object.assign(classIslandStatus, patch);
      for (const cb of listeners.ci) cb(classIslandStatus);
    },
    setSettings(patch) {
      Object.assign(settings, patch);
      svc.refresh();
    },
  };
}

const phase = (svc) => svc.getState().machine?.phase;

test('接线：首次重算就带上 machine 字段，不是 undefined（老状态里根本没有这一位）', () => {
  const h = makeHarness();
  // 构造后第一次重算才会把 active 推导出来；这里先手动触发
  h.svc.refresh();
  assert.equal(phase(h.svc), 'IN_CLASS');
  assert.equal(h.svc.getState().active, true);
});

test('接线：没开主动模式 → OFF', () => {
  const h = makeHarness({ settings: { activeMode: false } });
  h.svc.refresh();
  assert.equal(phase(h.svc), 'OFF');
});

test('接线：打开主动模式且在上课 → 直接进 IN_CLASS', () => {
  const h = makeHarness();
  h.svc.refresh();
  assert.equal(phase(h.svc), 'IN_CLASS');
});

test('端到端：检测到放映 → READY（这是球开始提示的那一刻）', () => {
  const h = makeHarness();
  h.svc.refresh();
  h.setDetection({ ppt: true });
  assert.equal(phase(h.svc), 'READY');
  assert.equal(h.svc.getState().machine?.trigger, 'ppt-slideshow');
});

test('端到端：老师点击 → CAPTURING → ANALYZING → RESULT', () => {
  const h = makeHarness();
  h.svc.refresh();
  h.setDetection({ ppt: true });

  h.svc.dispatch({ type: 'teacherTap' });
  assert.equal(phase(h.svc), 'CAPTURING');

  h.svc.dispatch({ type: 'captureDone', imagePath: '/tmp/a.png' });
  assert.equal(phase(h.svc), 'ANALYZING');

  h.svc.dispatch({ type: 'analysisDone', artifact: { kind: 'diagram', sourceAt: 1 } });
  assert.equal(phase(h.svc), 'RESULT');
});

test('端到端：生成失败 → ERROR，且错误信息进 lastError', () => {
  const h = makeHarness();
  h.svc.refresh();
  h.setDetection({ ppt: true });
  h.svc.dispatch({ type: 'teacherTap' });
  h.svc.dispatch({ type: 'captureDone', imagePath: '/tmp/a.png' });
  h.svc.dispatch({ type: 'analysisFail', reason: '模型超时' });
  assert.equal(phase(h.svc), 'ERROR');
  assert.match(h.svc.getMachine().lastError ?? '', /模型超时/);
});

test('端到端：老师关掉结果 → DISMISSED，同一触发源不重复提示', () => {
  const h = makeHarness();
  h.svc.refresh();
  h.setDetection({ ppt: true });
  h.svc.dispatch({ type: 'teacherTap' });
  h.svc.dispatch({ type: 'captureDone', imagePath: '/tmp/a.png' });
  h.svc.dispatch({ type: 'analysisDone', artifact: { kind: 'diagram', sourceAt: 1 } });
  h.svc.dispatch({ type: 'teacherDismiss' });
  assert.equal(phase(h.svc), 'DISMISSED');

  // 同一个触发源再报一次检测，不该被弹回 READY（否则老师关不掉它）
  h.svc.refresh();
  assert.equal(phase(h.svc), 'DISMISSED');
});

test('端到端：下课 → lessonEnd 回到 ARMED 并清空触发源', () => {
  const h = makeHarness();
  h.svc.refresh();
  h.setDetection({ ppt: true });
  assert.equal(phase(h.svc), 'READY');

  h.setClassIsland({ phase: 'breaking' });
  assert.equal(phase(h.svc), 'ARMED');
  assert.equal(h.svc.getMachine().trigger, null);
});

test('端到端：关掉主动模式 → OFF', () => {
  const h = makeHarness();
  h.svc.refresh();
  h.setDetection({ ppt: true });
  h.setSettings({ activeMode: false });
  assert.equal(phase(h.svc), 'OFF');
});

test('连点保护：CAPTURING 期间再点一次不会重置进度', () => {
  const h = makeHarness();
  h.svc.refresh();
  h.setDetection({ ppt: true });
  h.svc.dispatch({ type: 'teacherTap' });
  assert.equal(phase(h.svc), 'CAPTURING');
  h.svc.dispatch({ type: 'teacherTap' }); // 快速双击的第二下
  assert.equal(phase(h.svc), 'CAPTURING', '不该回到 READY 也不能重新开始');
});

test('副作用：READY 时会发 announceReady（球拿它做提示动画）', () => {
  const h = makeHarness();
  const seen = [];
  h.svc.onEffect((e) => seen.push(e.type));
  h.svc.refresh();
  h.setDetection({ ppt: true });
  assert.ok(seen.includes('announceReady'), `实际收到：${seen.join(',')}`);
});

test('副作用：关模式会发 stopVoice 与 clearBadge', () => {
  const h = makeHarness();
  const seen = [];
  h.svc.refresh();
  h.svc.onEffect((e) => seen.push(e.type));
  h.setSettings({ activeMode: false });
  assert.ok(seen.includes('stopVoice'));
  assert.ok(seen.includes('clearBadge'));
});

test('状态广播：相位变化会广播，同相位重复重算不重复广播', () => {
  const h = makeHarness();
  let emits = 0;
  h.svc.on('change', () => {
    emits += 1;
  });
  h.svc.refresh();
  const afterFirst = emits;
  assert.ok(afterFirst >= 1);
  h.svc.refresh();
  h.svc.refresh();
  assert.equal(emits, afterFirst, '同输入重复重算不该产生新广播');
});

test('兼容模式门控：课表缺席时按 active 代表「在上课」', () => {
  const h = makeHarness({ classIsland: { phase: 'disconnected', subject: null } });
  h.svc.refresh();
  // 兼容模式下没有课表，"在上课"只能由主动模式是否被检测触发来代表。
  // 什么都没检测到时 active 不成立 → 不该听、不该识别。
  assert.equal(h.svc.getState().active, false, '没有检测到任何东西时不该激活');
  assert.equal(h.svc.canListenNow(true), false);
  assert.equal(h.svc.canRecognizeNow(), false);

  h.setDetection({ ppt: true });
  assert.equal(h.svc.getState().active, true);
  assert.equal(h.svc.canListenNow(true), true, '兼容模式 + 在上课 + 老师开了语音 → 可以听');
  assert.equal(h.svc.canListenNow(false), false, '老师没开语音就不能听');
  assert.equal(h.svc.canRecognizeNow(), true);
});
