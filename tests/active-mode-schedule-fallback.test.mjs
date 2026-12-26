/**
 * V1.12 课表兜底的单测：ClassIsland 进程连不上时，主动模式用课表推出的相位与科目。
 *
 * 这条路径是**便携版的最后一环**。Windows 上只有 zip 便携版，ClassIsland 本机
 * 不提供 HTTP 接口，所以便携版用户的 `classisland.getStatus()` 永远是 disconnected ——
 * 拿不到「当前科目」，按科目触发就永远不成立。
 * 课表服务已能从档案实时算出这些（临时调课、多周轮换都算得对），这里测的就是
 * 「主动模式确实用上了它，且优先级正确」。
 *
 * 运行：npm run build 后执行 node --test tests/active-mode-schedule-fallback.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { ActiveModeService } = require(
  path.join(here, '..', 'dist-electron', 'main', 'active-mode.js'),
);

/* ---------- 测试替身 ---------- */

/** 可编程的 ClassIsland 客户端（只提供主动模式用到的那两个方法） */
function fakeClassIsland(initial = { presence: true, phase: 'disconnected', subject: null }) {
  const listeners = new Set();
  const state = { ...initial };
  return {
    getStatus: () => ({ ...state }),
    on: (_ev, cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    /** 模拟 ClassIsland 状态变化 */
    set(patch) {
      Object.assign(state, patch);
      listeners.forEach((cb) => cb({ ...state }));
    },
  };
}

/** 可编程的检测器（需要 on()，主动模式构造时会订阅它的 change 事件） */
function fakeDetector(initial = { seewoWhiteboard: false, ppt: false, seewoVisualizer: false }) {
  const state = { ...initial };
  const listeners = new Set();
  return {
    getDetection: () => ({ ...state }),
    on: (_ev, cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    /** 模拟检测结果变化 */
    set(patch) {
      Object.assign(state, patch);
      listeners.forEach((cb) => cb({ ...state }));
    },
  };
}

/** 最小设置：主动模式开着、允许检测触发 */
function settings(over = {}) {
  return {
    activeMode: true,
    detectBoardEnabled: true,
    activeSubjectModes: {
      chinese: 'off',
      math: 'always',
      english: 'off',
      physics: 'off',
      chemistry: 'off',
      biology: 'off',
      politics: 'off',
      history: 'off',
      geography: 'off',
    },
    ...over,
  };
}

/**
 * 造一个 ActiveModeService。
 * @param fallback 课表兜底读值器；不传 = 不接线（模拟旧行为）
 */
function makeService({ fallback, ci, det, s } = {}) {
  const settingsReader = () => s ?? settings();
  const svc = new ActiveModeService(
    settingsReader,
    ci ?? fakeClassIsland(),
    det ?? fakeDetector(),
  );
  if (fallback !== undefined) svc.setScheduleFallback(fallback);
  return svc;
}

/* ---------- ① 课表兜底接上后，便携版场景能拿到当前科目 ---------- */

test('ClassIsland 进程连不上时，课表兜底提供科目 → 按科目触发成立', () => {
  const svc = makeService({
    fallback: () => ({ phase: 'on-class', subject: 'math' }),
  });
  svc.refresh();
  const st = svc.getState();
  assert.equal(st.subject, 'math', '应当用课表推出的科目');
  assert.equal(st.phase, 'on-class');
  assert.equal(st.active, true, '数学配的是 always，应当启用');
});

test('课表兜底可用时，ClassIsland 实时状态优先（两者不一致时以 ClassIsland 为准）', () => {
  const ci = fakeClassIsland({ presence: true, phase: 'on-class', subject: 'physics' });
  const svc = makeService({
    ci,
    fallback: () => ({ phase: 'on-class', subject: 'math' }),
  });
  svc.refresh();
  assert.equal(svc.getState().subject, 'physics', 'ClassIsland 实时状态优先');
});

test('ClassIsland 说 disconnected 时，即使它带着 subject 也不采信', () => {
  // 脏快照：phase 断了却带着科目 —— 不能拿它当有效状态源
  const ci = fakeClassIsland({ presence: true, phase: 'disconnected', subject: 'math' });
  const svc = makeService({
    ci,
    fallback: () => ({ phase: 'on-class', subject: 'chemistry' }),
  });
  svc.refresh();
  assert.equal(svc.getState().subject, 'chemistry', 'disconnected 时应当走课表兜底');
});

/* ---------- ② 没有兜底 / 兜底不可用时，行为与旧版一致 ---------- */

test('不接线兜底：ClassIsland 断开时拿不到科目（老行为不变）', () => {
  const svc = makeService(); // 不传 fallback = 不接线
  svc.refresh();
  assert.equal(svc.getState().subject, null);
  assert.equal(svc.getState().phase, 'disconnected');
});

test('兜底返回 null：按无课表处理，不影响检测型触发', () => {
  const det = fakeDetector({ ppt: true });
  const svc = makeService({ fallback: () => null, det });
  svc.refresh();
  const st = svc.getState();
  assert.equal(st.trigger, 'ppt', '应当走检测型触发');
  assert.equal(st.active, true);
});

test('兜底抛异常：不能把主动模式打死，且仍走检测型触发', () => {
  const det = fakeDetector({ seewoWhiteboard: true });
  const svc = makeService({
    det,
    fallback: () => {
      throw new Error('读盘炸了');
    },
  });
  svc.refresh();
  const st = svc.getState();
  assert.equal(st.active, true, '兜底失败不该让主动模式整体失效');
  assert.equal(st.trigger, 'seewo-whiteboard');
});

test('兜底返回 disconnected：等同于没有课表，走检测型触发', () => {
  const det = fakeDetector({ ppt: true });
  const svc = makeService({ det, fallback: () => ({ phase: 'disconnected', subject: null }) });
  svc.refresh();
  assert.equal(svc.getState().trigger, 'ppt');
});

test('兜底返回 on-class 但科目为 null：不视为有效状态源（触发按检测走）', () => {
  const det = fakeDetector({ ppt: true });
  const svc = makeService({ det, fallback: () => ({ phase: 'on-class', subject: null }) });
  svc.refresh();
  const st = svc.getState();
  // 有科目才谈「按科目触发」；科目为空时应退回检测型触发
  assert.equal(st.subject, null);
  assert.equal(st.trigger, 'ppt', '科目为空时应走检测型触发');
});

/* ---------- ③ 兜底值会随 ClassIsland 状态变化而更新 ---------- */

test('ClassIsland 状态变化时，兜底路径也会重新求值', () => {
  let fallbackValue = { phase: 'on-class', subject: 'math' };
  const svc = makeService({
    fallback: () => fallbackValue,
  });
  svc.refresh();
  assert.equal(svc.getState().subject, 'math');
  // 课表变了（老师调课）→ 兜底值变了 → 主动模式要跟上
  fallbackValue = { phase: 'on-class', subject: 'biology' };
  svc.refresh();
  assert.equal(svc.getState().subject, 'biology', '兜底值变化后应重新求值');
});

/* ---------- ④ 许可闸门仍然优先 ---------- */

test('课表兜底给出的科目，许可被否决时照样不启用', () => {
  const svc = makeService({
    fallback: () => ({ phase: 'on-class', subject: 'math' }),
  });
  svc.setLessonConsentReader(() => 'denied');
  assert.equal(svc.getState().active, false, '许可否决应压过课表兜底');
});
