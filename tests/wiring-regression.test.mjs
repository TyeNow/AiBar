/**
 * V1.0 发售前：课表兜底接线的回归测试。
 *
 * ## 为什么这个文件被重写过两次
 *
 * 第一次（V1.0 发售前 QA 复审）：测的是**从 main.ts 抄过来的副本函数** ——
 * 结果「改对」与「没改」两种状态下测试都是全绿，缺陷处于**零保护**状态。
 * QA 在复审时明确指出：接线层缺口并没有真正补上。
 *
 * 第二次（现在）：**直接 require 编译产物里的真实模块**
 * （`dist-electron/main/schedule-fallback.js`），并由 `main.ts` 也调用同一份实现。
 * 于是「测的和跑的」不可能再分家 —— 这才是真正的接线层覆盖。
 *
 * ## 缺陷原委（QA 查出）
 *
 * `main.ts` 里取当前科目写的是 `st.today[st.currentIndex - 1]`，
 * 但 `currentIndex` 的语义是「第几节课」——`schedule-service.ts` 第 354 行
 * `currentIndex = list[i].index || i + 1` 取的是课节**自身的节次号**，
 * ClassIsland 里可以跳号（如 1、2、5），它**不是数组下标**。
 *
 * 实测两种错法：
 * - 节次号跳号 1/2/5，正在上物理 → `today[4]` 是 undefined → 得到 `null`
 *   （兜底被判为无效 → 便携版按科目触发整个失效，退化为检测型）；
 * - 节次号整体偏移（today.index = 2/3/4），正在上数学 → `today[1]` → **得到 physics**
 *   （完全错误的科目，比取到 null 更危险 —— 会按错误的科目触发）。
 *
 * 运行：npm run build 后执行 node --test tests/wiring-regression.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

/** 真实实现 —— 与 main.ts 调用的是同一份 */
const { currentSubjectOf, scheduleFallbackOf } = require(
  path.join(here, '..', 'dist-electron', 'main', 'schedule-fallback.js'),
);

/* ---------- 造课表状态 ---------- */

/** 节次号可跳号（1、2、5），states 与 today 同序同长 */
function stateWithSkippedIndex() {
  return {
    enabled: true,
    phase: 'on-class',
    currentIndex: 5, // 正在上的是「第 5 节」
    today: [
      { id: 'a', index: 1, start: '08:00', end: '08:45', subject: 'chinese' },
      { id: 'b', index: 2, start: '08:55', end: '09:40', subject: 'math' },
      { id: 'c', index: 5, start: '10:00', end: '10:45', subject: 'physics' },
    ],
    states: ['done', 'done', 'current'],
  };
}

/** 节次号整体偏移（today.index = 2/3/4，currentIndex = 3） */
function stateWithShiftedIndex() {
  return {
    enabled: true,
    phase: 'on-class',
    currentIndex: 3,
    today: [
      { id: 'a', index: 2, start: '08:00', end: '08:45', subject: 'chinese' },
      { id: 'b', index: 3, start: '08:55', end: '09:40', subject: 'math' },
      { id: 'c', index: 4, start: '10:00', end: '10:45', subject: 'physics' },
    ],
    states: ['done', 'current', 'upcoming'],
  };
}

/* ---------- ① 当前科目的取法（真实实现） ---------- */

test('接线①：节次号跳号时，当前科目取对（正在上物理 → physics）', () => {
  assert.equal(currentSubjectOf(stateWithSkippedIndex()), 'physics');
});

test('接线①：节次号整体偏移时，当前科目取对（正在上数学 → math）', () => {
  assert.equal(currentSubjectOf(stateWithShiftedIndex()), 'math');
});

test('接线①：没有正在上的节次时返回 null（不猜）', () => {
  const st = { ...stateWithSkippedIndex(), states: ['done', 'done', 'upcoming'], phase: 'breaking' };
  assert.equal(currentSubjectOf(st), null);
});

test('接线①：states 为空数组时返回 null（不越界）', () => {
  const st = { ...stateWithSkippedIndex(), states: [], today: [] };
  assert.equal(currentSubjectOf(st), null);
});

test('接线①：states 与 today 长度不一致时也不越界（脏数据不崩）', () => {
  const st = { ...stateWithSkippedIndex(), states: ['current'] };
  const got = currentSubjectOf(st);
  assert.ok(got === null || typeof got === 'string');
});

test('接线①：旧写法确实取错（缺陷复现证据，钉住它以防有人改回去）', () => {
  // 旧实现：把 currentIndex 当数组下标
  const buggy = (st) => {
    const current = st.currentIndex > 0 ? st.today[st.currentIndex - 1] : null;
    return current?.subject ?? null;
  };
  // 跳号场景：取到 undefined → null
  assert.equal(buggy(stateWithSkippedIndex()), null);
  assert.notEqual(buggy(stateWithSkippedIndex()), 'physics');
  // 偏移场景：取到完全错误的科目（比 null 更危险）
  assert.equal(buggy(stateWithShiftedIndex()), 'physics');
  assert.notEqual(buggy(stateWithShiftedIndex()), 'math');
});

/* ---------- ② 兜底三档口径（真实实现） ---------- */

test('接线②：课间不算有效状态源（检测型触发不被挤掉）', () => {
  const st = { ...stateWithSkippedIndex(), phase: 'breaking' };
  assert.equal(scheduleFallbackOf(st), null);
});

test('接线②：放学不算有效状态源', () => {
  const st = { ...stateWithSkippedIndex(), phase: 'after-school' };
  assert.equal(scheduleFallbackOf(st), null);
});

test('接线②：课表没启用时不算有效状态源', () => {
  const st = { ...stateWithSkippedIndex(), enabled: false };
  assert.equal(scheduleFallbackOf(st), null);
});

test('接线②：在上课但科目为空（自习/空节）不算有效状态源', () => {
  const st = { ...stateWithSkippedIndex(), today: stateWithSkippedIndex().today.map((l) => ({ ...l, subject: null })) };
  assert.equal(scheduleFallbackOf(st), null);
});

test('接线②：在上课 + 有科目 → 有效，给出正确的相位与科目', () => {
  const got = scheduleFallbackOf(stateWithSkippedIndex());
  assert.ok(got, '应当是有效状态源');
  assert.equal(got.phase, 'on-class');
  assert.equal(got.subject, 'physics');
});

/* ---------- ③ 接线是否真的生效（行为断言，不是源码正则） ---------- */

test('接线③：makeScheduleFallback 真的把课表状态映射成兜底值（断言返回值）', () => {
  const { makeScheduleFallback } = require(
    path.join(here, '..', 'dist-electron', 'main', 'schedule-fallback.js'),
  );
  // 假的课表服务：只实现 getState
  const fakeSchedule = { getState: () => stateWithSkippedIndex() };
  const reader = makeScheduleFallback(fakeSchedule);
  const got = reader();
  assert.ok(got, '兜底读值器必须返回有效值（不是 null、不是被丢弃的调用）');
  assert.equal(got.phase, 'on-class');
  assert.equal(got.subject, 'physics');
});

test('接线③：makeScheduleFallback 每次调用都重新取状态（不缓存）', () => {
  const { makeScheduleFallback } = require(
    path.join(here, '..', 'dist-electron', 'main', 'schedule-fallback.js'),
  );
  let calls = 0;
  let current = stateWithSkippedIndex();
  const reader = makeScheduleFallback({
    getState: () => {
      calls += 1;
      return current;
    },
  });
  assert.equal(reader().subject, 'physics');
  current = { ...stateWithSkippedIndex(), today: stateWithSkippedIndex().today.map((l) => ({ ...l, subject: 'math' })) };
  assert.equal(reader().subject, 'math', '状态变了必须重新求值（不能缓存第一次的结果）');
  assert.equal(calls, 2);
});

test('接线③：makeScheduleFallback 在课间返回 null（不是半截状态）', () => {
  const { makeScheduleFallback } = require(
    path.join(here, '..', 'dist-electron', 'main', 'schedule-fallback.js'),
  );
  const reader = makeScheduleFallback({
    getState: () => ({ ...stateWithSkippedIndex(), phase: 'breaking' }),
  });
  assert.equal(reader(), null);
});

test('接线③：main.ts 必须把工厂挂上去（不许再就地写逻辑、也不许丢掉返回值）', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(here, '..', 'src', 'main', 'main.ts'), 'utf8');
  // 必须 import 工厂
  assert.match(
    src,
    /import\s*\{[^}]*makeScheduleFallback[^}]*\}\s*from\s*'\.\/schedule-fallback'/,
    'main.ts 必须 import makeScheduleFallback',
  );
  // 必须作为参数传给 setScheduleFallback（而不是调用后丢掉返回值）
  assert.match(
    src,
    /setScheduleFallback\(\s*makeScheduleFallback\(/,
    'main.ts 必须把 makeScheduleFallback 的结果传给 setScheduleFallback',
  );
  // **不许**再出现旧的下标换算写法
  assert.doesNotMatch(
    src,
    /today\[\s*st\.currentIndex\s*-\s*1\s*\]/,
    'main.ts 里不许再用 currentIndex 当下标取科目（那正是缺陷③）',
  );
});
