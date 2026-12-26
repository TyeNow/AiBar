/**
 * ClassIsland 周次（单 / 双 / 三 / 多周轮换）语义的单测。
 *
 * 被测模块：dist-electron/main/classisland-week.js（纯函数，不 import electron）
 * 运行：npm run build 后 `node --test tests/classisland-week.test.mjs`
 *
 * 依据（写死在断言里，防以后被人「顺手改坏」）：
 * - ClassIsland 仓库 commit 3fc7dc8c `ClassIsland.Shared/Models/Profile/TimeRule.cs`
 *   WeekCountDiv：0=不轮换，n=第 n 周；WeekCountDivTotal：多周轮换总周数（默认 2，双周轮换）
 * - `ClassIsland/Services/LessonsService.cs`
 *   `GetCyclePositionsByDate()`：位置 = `(elapsedWeeks + offset) % cycleLength`（负数补齐）+1，1-based
 *   `CheckClassPlan()`：`WeekCountDiv == 0` 或 `WeekCountDiv == 本周位置` 才上
 * - `ClassIsland/Models/Settings.cs`
 *   `SingleWeekStartTime`（单周开始时间）、`MultiWeekRotationOffset`（默认 [-1,-1,0,0,0]）、
 *   `MultiWeekRotationMaxCycle`（旧版默认 4）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const mod = require(path.join(here, '..', 'dist-electron', 'main', 'classisland-week.js'));

const {
  cyclePosition,
  weeksElapsed,
  weekIndexOf,
  planActiveInWeek,
  makeWeekResolution,
  positionFor,
  offsetFor,
  describeCycle,
  parseDateValue,
  formatLocalDate,
  DEFAULT_MAX_CYCLE,
} = mod;

/** 构造「显式第 N 周」的周次上下文（避免测试依赖运行当天的真实日期） */
function weekAt(index, extra = {}) {
  return makeWeekResolution({ explicitIndex: index, ...extra });
}

/* ============================================================ */
/* 1. 周次序号：单周开始时间 → 第几周                             */
/* ============================================================ */

test('周次：单周开始时间 2026-09-07（周一）→ 当天是第 1 周', () => {
  const start = new Date(2026, 8, 7); // 2026-09-07
  assert.equal(weeksElapsed(start, start), 0);
  assert.equal(weekIndexOf(start, start), 1);
  // 同周内任意一天（含周日）都应是第 1 周
  assert.equal(weekIndexOf(new Date(2026, 8, 13), start), 1);
  // 下一周周一
  assert.equal(weekIndexOf(new Date(2026, 8, 14), start), 2);
  // 第 3 周周三
  assert.equal(weekIndexOf(new Date(2026, 8, 23), start), 3);
});

test('周次：单周开始时间之前 → 第几周为 0 或负，makeWeekResolution 夹到 1（不吐负数给 UI）', () => {
  const start = new Date(2026, 8, 7);
  assert.equal(weekIndexOf(new Date(2026, 8, 1), start), 0);
  const week = makeWeekResolution({ start, date: new Date(2026, 8, 1) });
  assert.equal(week.index, 1, '早于单周开始时间的日期不该让 UI 显示「第 0 周」');
  assert.equal(week.source, 'settings');
});

/* ============================================================ */
/* 2. 周期位置：与 LessonsService.GetCyclePositionsByDate 等价     */
/* ============================================================ */

test('周期位置：双周 = 1,2,1,2（1-based，与 ClassIsland 一致）', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((w) => cyclePosition(w, 2)), [1, 2, 1, 2, 1, 2]);
});

test('周期位置：三周轮换 = 1,2,3,1,2,3', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((w) => cyclePosition(w, 3)), [1, 2, 3, 1, 2, 3, 1]);
});

test('周期位置：四周 / 九周（官网称最高 9 周轮换）都对', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map((w) => cyclePosition(w, 4)), [1, 2, 3, 4, 1]);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((w) => cyclePosition(w, 9)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 1]);
});

test('周期位置：偏移（MultiWeekRotationOffset）与 C# 负数取模补齐同语义', () => {
  // offset=1 时双周起点后移一周
  assert.deepEqual([1, 2, 3].map((w) => cyclePosition(w, 2, 1)), [2, 1, 2]);
  // 负数第几周也不会产生 0 或负数位置（C#：负数取模为负，需要 +len 补齐）
  assert.equal(cyclePosition(-1, 3), 2);
  assert.equal(cyclePosition(0, 2), 2);
  // 非法 total 兜底成 1，不抛异常
  assert.equal(cyclePosition(3, 0), 1);
  assert.equal(cyclePosition(3, Number.NaN), 1);
});

test('偏移取值：缺省 0（对应默认 [-1,-1,0,0,0] 里 2/3/4 周都是 0）', () => {
  assert.equal(offsetFor(undefined, 2), 0);
  assert.equal(offsetFor({}, 3), 0);
  assert.equal(offsetFor({ 3: 1 }, 3), 1);
  assert.equal(offsetFor({ 3: Number.NaN }, 3), 0);
});

test('positionFor 会缓存：同一周期长度只算一次，结果稳定', () => {
  const week = weekAt(5);
  const first = positionFor(week, 3);
  assert.equal(first, cyclePosition(5, 3));
  assert.equal(week.positions[3], first, '位置要写回 positions 供 UI 显示「本周第 2/3 周」');
  assert.equal(positionFor(week, 3), first);
});

/* ============================================================ */
/* 3. 「这份课表本周上不上」——单 / 双 / 三周                        */
/* ============================================================ */

const rule = (weekCountDiv, weekCountDivTotal = 2) => ({ weekDay: 1, weekCountDiv, weekCountDivTotal });

test('不轮换（WeekCountDiv=0）→ 每周都上，position 为 null', () => {
  for (const w of [1, 2, 3, 9]) {
    const verdict = planActiveInWeek(rule(0), weekAt(w));
    assert.equal(verdict.active, true, `第 ${w} 周都该上`);
    assert.equal(verdict.reason, 'no-rotation');
    assert.equal(verdict.position, null);
  }
});

test('单周课表只在单周（1/3/5）上，双周（2/4/6）不上', () => {
  const single = rule(1, 2);
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((w) => planActiveInWeek(single, weekAt(w)).active),
    [true, false, true, false, true, false],
  );
  const verify = planActiveInWeek(single, weekAt(2));
  assert.equal(verify.reason, 'other-week');
  assert.equal(verify.position, 2, '第 2 周在双周周期里的位置是 2，用于给老师解释');
});

test('双周课表只在双周（2/4/6）上', () => {
  const double = rule(2, 2);
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((w) => planActiveInWeek(double, weekAt(w)).active),
    [false, true, false, true, false, true],
  );
});

test('三周轮换：第 2 周的课表在第 2/5/8 周上', () => {
  const third = rule(2, 3);
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8].map((w) => planActiveInWeek(third, weekAt(w)).active),
    [false, true, false, false, true, false, false, true],
  );
});

test('三周轮换 + 偏移：设置里给了 offset 时按 offset 平移（不忽略用户的设置）', () => {
  const shifted = planActiveInWeek(rule(1, 3), weekAt(1, { offsets: { 3: 1 } }));
  assert.equal(shifted.active, false, 'offset=1 时第 1 周在周期里是第 2 位，第 1 周的课表不该上');
  assert.equal(shifted.position, 2);
});

test('WeekCountDivTotal 非法（0/1）→ 降级为「每周都上」而不是整份丢掉', () => {
  const broken = planActiveInWeek(rule(2, 1), weekAt(3));
  assert.equal(broken.active, true);
  assert.equal(broken.reason, 'invalid-total');
});

test('WeekCountDiv 大于总周数 → 永远匹配不上（与 CheckClassPlan 一致）', () => {
  const impossible = planActiveInWeek(rule(5, 3), weekAt(2));
  assert.equal(impossible.active, false, '周期里没有第 5 位，这块课表在 ClassIsland 里也永远不会上');
});

/* ============================================================ */
/* 4. 周次来源（settings / explicit / fallback）                  */
/* ============================================================ */

test('周次来源：读到单周开始时间 → settings；显式指定优先于设置；都没有 → fallback 第 1 周', () => {
  const start = new Date(2026, 8, 7);
  const fromSettings = makeWeekResolution({ start, date: new Date(2026, 8, 23) });
  assert.equal(fromSettings.source, 'settings');
  assert.equal(fromSettings.index, 3);
  assert.equal(fromSettings.start, '2026-09-07');
  assert.match(fromSettings.text, /第 3 周/);

  const explicit = makeWeekResolution({ start, date: new Date(2026, 8, 23), explicitIndex: 1 });
  assert.equal(explicit.source, 'explicit');
  assert.equal(explicit.index, 1);

  const fallback = makeWeekResolution({ date: new Date(2026, 8, 23) });
  assert.equal(fallback.source, 'fallback');
  assert.equal(fallback.index, 1, '不知道当前周时按第 1 周降级（并会在 text 里说明）');
  assert.equal(fallback.start, null);
  assert.match(fallback.text, /没找到.*单周开始时间/);
});

test('最大周期：default 4，越界（0 / 99）回落默认，9 合法', () => {
  assert.equal(DEFAULT_MAX_CYCLE, 4);
  assert.equal(makeWeekResolution({ maxCycle: 0 }).maxCycle, 4);
  assert.equal(makeWeekResolution({ maxCycle: 99 }).maxCycle, 4);
  assert.equal(makeWeekResolution({ maxCycle: 9 }).maxCycle, 9);
  assert.equal(makeWeekResolution({ maxCycle: 3 }).maxCycle, 3);
});

/* ============================================================ */
/* 5. 日期解析容错（脏值不许抛异常、不许算错）                      */
/* ============================================================ */

test('日期解析：认 ISO / 斜杠 / 点号 / Date / 秒与毫秒时间戳', () => {
  assert.equal(formatLocalDate(parseDateValue('2026-09-07T00:00:00')), '2026-09-07');
  assert.equal(formatLocalDate(parseDateValue('2026-09-07')), '2026-09-07');
  assert.equal(formatLocalDate(parseDateValue('2026/9/7 0:00:00')), '2026-09-07');
  assert.equal(formatLocalDate(parseDateValue('2026.9.7')), '2026-09-07');
  assert.equal(formatLocalDate(parseDateValue(new Date(2026, 8, 7, 15, 30))), '2026-09-07');
  const ms = new Date(2026, 8, 7).getTime();
  assert.equal(formatLocalDate(parseDateValue(ms)), '2026-09-07');
  assert.equal(formatLocalDate(parseDateValue(Math.floor(ms / 1000))), '2026-09-07', '秒级时间戳也要认');
});

test('日期解析：脏值一律 null，绝不抛异常/进位', () => {
  assert.equal(parseDateValue(''), null);
  assert.equal(parseDateValue(null), null);
  assert.equal(parseDateValue({}), null);
  assert.equal(parseDateValue('不是日期'), null);
  assert.equal(parseDateValue('2026-02-31'), null, '2 月 31 日必须被拒，不能被 Date 自动进位成 3 月 3 日');
  assert.equal(parseDateValue('2026-13-01'), null);
});

test('describeCycle：2 周说「单周/双周」，多周说「第 x/y 周」，0 说「每周」', () => {
  assert.equal(describeCycle(0, 2), '每周');
  assert.equal(describeCycle(1, 2), '单周');
  assert.equal(describeCycle(2, 2), '双周');
  assert.equal(describeCycle(2, 3), '第 2/3 周');
  assert.equal(describeCycle(0, 4), '每周');
});

test('makeWeekResolution 不会把非法 offsets 带进结果（只留 2..9 的整数键）', () => {
  const week = makeWeekResolution({ offsets: { 0: 5, 1: 5, 2: 0, 3: 1, 11: 2, 4: Number.NaN } });
  assert.deepEqual(Object.keys(week.offsets).sort(), ['2', '3']);
  assert.equal(week.offsets[3], 1);
});
