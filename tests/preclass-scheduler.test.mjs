/**
 * N09 课前 120 秒预授权：判定 + 驱动单测。
 *
 * 被测对象：dist-electron/main/preclass-scheduler.js
 * 运行：npm run build 后 `node --test tests/preclass-scheduler.test.mjs`
 *
 * 这里只测「时间口径」，不测 UI、不测 IO —— 这正是本模块的设计前提：
 * 预授权只看时间，不看有没有检测到 PPT（用户三句原话里最容易写反的一条）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const {
  decidePreclass,
  PreclassScheduler,
  preclassLessonKey,
  LATE_GRACE_MS,
} = require(path.join(here, '..', 'dist-electron', 'main', 'preclass-scheduler.js'));

/** 本地时间点（月 11 = 12 月？不，10 = 11 月。这里用 2026-11-03） */
function at(hour, minute, second = 0, day = 3) {
  return new Date(2026, 10, day, hour, minute, second).getTime();
}

/** 14:00–14:45 的数学课 */
function mathLesson(day = 3) {
  return {
    id: 'L1',
    start: at(14, 0, 0, day),
    end: at(14, 45, 0, day),
    subject: 'math',
    name: '数学',
  };
}

/** 基础输入：单节课、提前 120s、开着功能 */
function baseInput(now, overrides = {}) {
  return {
    now,
    lessons: [mathLesson()],
    leadSeconds: 120,
    enabled: true,
    handled: new Set(),
    suppressedToday: false,
    ...overrides,
  };
}

// ============ 一、时间窗口（四条边界） ============

test('恰好 T-120s → 弹（提前量是闭区间）', () => {
  const start = at(14, 0);
  const d = decidePreclass(baseInput(start - 120_000));
  assert.equal(d.show, true);
  assert.equal(d.lessonId, 'L1');
  assert.equal(d.subject, 'math');
  assert.equal(d.startsAt, start);
  assert.equal(d.msUntilStart, 120_000);
});

test('T-119s → 弹（已进入窗口）', () => {
  const d = decidePreclass(baseInput(at(14, 0) - 119_000));
  assert.equal(d.show, true);
  assert.equal(d.msUntilStart, 119_000);
});

test('T-121s → 不弹，reason=too-early（早一秒都不弹）', () => {
  const d = decidePreclass(baseInput(at(14, 0) - 121_000));
  assert.deepEqual(d, { show: false, reason: 'too-early' });
});

test('已上课 30s → 仍在宽限内，照弹（老师刚进教室）', () => {
  const d = decidePreclass(baseInput(at(14, 0) + 30_000));
  assert.equal(d.show, true);
  assert.equal(d.msUntilStart, -30_000);
});

test('已上课 61s → 不弹，reason=too-late（老师已经开讲）', () => {
  const d = decidePreclass(baseInput(at(14, 0) + 61_000));
  assert.deepEqual(d, { show: false, reason: 'too-late' });
  assert.ok(LATE_GRACE_MS === 60_000, '宽限常量应为 60s（文案与判定共用同一刻度）');
});

// ============ 二、三条「不弹」的设置/记忆口径 ============

test('今天已处理过这一节 → already（幂等，不重复打扰）', () => {
  const lesson = mathLesson();
  const d = decidePreclass(
    baseInput(at(14, 0) - 60_000, {
      handled: new Set([preclassLessonKey(lesson.start, lesson.id)]),
    }),
  );
  assert.deepEqual(d, { show: false, reason: 'already' });
});

test('今天点了「今天不再提醒」→ suppressed', () => {
  const d = decidePreclass(baseInput(at(14, 0) - 60_000, { suppressedToday: true }));
  assert.deepEqual(d, { show: false, reason: 'suppressed' });
});

test('设置在关掉预授权 → disabled（即使正在窗口内）', () => {
  const d = decidePreclass(baseInput(at(14, 0) - 60_000, { enabled: false }));
  assert.deepEqual(d, { show: false, reason: 'disabled' });
});

test('没有课表 / 只有脏课 → no-lesson（检测不到课就不弹）', () => {
  assert.deepEqual(decidePreclass(baseInput(at(14, 0), { lessons: [] })).reason, 'no-lesson');
  const dirty = [{ id: '', start: 'x', end: null, subject: 'math' }, null, 42];
  assert.doesNotThrow(() => decidePreclass(baseInput(at(14, 0), { lessons: dirty })));
  assert.deepEqual(decidePreclass(baseInput(at(14, 0), { lessons: dirty })).reason, 'no-lesson');
});

// ============ 三、多节课的候选选择 ============

test('两节课时取「最近的一节」（不因为后排课而提前弹）', () => {
  const second = {
    id: 'L2',
    start: at(15, 0),
    end: at(15, 45),
    subject: 'physics',
  };
  const d = decidePreclass(baseInput(at(13, 58, 30), { lessons: [second, mathLesson()] }));
  assert.equal(d.show, true);
  assert.equal(d.lessonId, 'L1', '应弹 14:00 那节，而不是 15:00 那节');
});

test('刚上完的那节超时后，改为对下一节判定（不会对旧课弹）', () => {
  // 14:58:30：14:00 那节早结束了（too-late），15:00 那节还有 90s → 应弹 15:00
  const second = { id: 'L2', start: at(15, 0), end: at(15, 45), subject: 'physics' };
  const d = decidePreclass(baseInput(at(14, 58, 30), { lessons: [mathLesson(), second] }));
  assert.equal(d.show, true);
  assert.equal(d.lessonId, 'L2');
});

test('乱序传入的课表按上课时刻排序（顺序不可信）', () => {
  const early = { id: 'A', start: at(14, 0), end: at(14, 40), subject: 'chinese' };
  const late = { id: 'B', start: at(16, 0), end: at(16, 40), subject: 'english' };
  const d = decidePreclass(baseInput(at(13, 59), { lessons: [late, early] }));
  assert.equal(d.show, true);
  assert.equal(d.lessonId, 'A');
});

// ============ 四、驱动类：幂等 / 处理 / 抑制 / 跨天 ============

/** 造一个可推进时钟的调度器，返回事件收集器 */
function makeScheduler(startMs) {
  let now = startMs;
  const events = [];
  const handed = [];
  const scheduler = new PreclassScheduler({
    now: () => now,
    onChange: (cb) => {
      handed.push(cb);
    },
  });
  scheduler.subscribe((d) => events.push(d));
  return {
    scheduler,
    events,
    handed,
    setNow(value) {
      now = value;
    },
    advance(ms) {
      now += ms;
    },
    get now() {
      return now;
    },
  };
}

test('构造时把发布函数交给宿主（onChange 契约）', () => {
  const { handed } = makeScheduler(at(13, 50));
  assert.equal(handed.length, 1);
  assert.equal(typeof handed[0], 'function');
});

test('同一时刻重复 tick 只回调一次（幂等）', () => {
  const { scheduler, events } = makeScheduler(at(14, 0) - 60_000);
  scheduler.tick([mathLesson()], { preclassConsent: { enabled: true, leadSeconds: 120 } });
  scheduler.tick([mathLesson()], { preclassConsent: { enabled: true, leadSeconds: 120 } });
  scheduler.tick([mathLesson()], { preclassConsent: { enabled: true, leadSeconds: 120 } });
  assert.equal(events.length, 1);
  assert.equal(events[0].show, true);
});

test('同一节课内时间前进（msUntilStart 变化）不重复回调', () => {
  const { scheduler, events, advance } = makeScheduler(at(14, 0) - 119_000);
  scheduler.tick([mathLesson()], null);
  advance(30_000);
  scheduler.tick([mathLesson()], null);
  assert.equal(events.length, 1, '仍停在「这一节要弹」这个状态，不该再叫一次');
});

test('markHandled 后转为 already 并回调一次（状态确实变了）', () => {
  const lesson = mathLesson();
  const { scheduler, events } = makeScheduler(at(14, 0) - 60_000);
  scheduler.tick([lesson], null);
  assert.equal(events.length, 1);
  scheduler.markHandled(preclassLessonKey(lesson.start, lesson.id));
  scheduler.tick([lesson], null);
  assert.equal(events.length, 2);
  assert.deepEqual(events[1], { show: false, reason: 'already' });
  scheduler.tick([lesson], null);
  assert.equal(events.length, 2, 'already 是稳定状态，不重复回调');
});

test('suppressToday 后立即转为 suppressed', () => {
  const { scheduler, events } = makeScheduler(at(14, 0) - 60_000);
  scheduler.tick([mathLesson()], null);
  scheduler.suppressToday();
  scheduler.tick([mathLesson()], null);
  assert.equal(events.at(-1).reason, 'suppressed');
});

test('跨天后自动清掉「今天不再提醒」，且 handled 归零', () => {
  // 第 3 天：先弹一次，再点「今天不再提醒」
  const { scheduler, events, setNow } = makeScheduler(at(14, 0) - 60_000, 3);
  const day3 = mathLesson(3);
  scheduler.tick([day3], null);
  scheduler.markHandled(preclassLessonKey(day3.start, day3.id));
  scheduler.suppressToday();
  scheduler.tick([day3], null);
  assert.equal(events.at(-1).reason, 'suppressed');

  // 第 4 天同一时刻：抑制应失效（昨天点的按钮不管今天）
  const day4 = mathLesson(4);
  setNow(at(14, 0, 0, 4) - 60_000);
  scheduler.tick([day4], null);
  assert.equal(events.at(-1).show, true, '跨天后应重新弹');
  assert.equal(events.at(-1).lessonId, 'L1');
});

test('设置缺省（老配置没有 preclassConsent）→ 默认开启且提前 120s', () => {
  const { scheduler, events } = makeScheduler(at(14, 0) - 121_000);
  scheduler.tick([mathLesson()], undefined);
  assert.equal(events.at(-1).reason, 'too-early');
  scheduler.tick([mathLesson()], {});
  assert.equal(events.length, 1, '同一决策不重复回调');
  // 推进到窗口内就该弹（说明缺省 leadSeconds 是 120，不是 0 或无穷大）
  const s2 = makeScheduler(at(14, 0) - 120_000);
  s2.scheduler.tick([mathLesson()], {});
  assert.equal(s2.events.at(-1).show, true);
});

test('设置在 enabled=false 时 tick 回调 disabled', () => {
  const { scheduler, events } = makeScheduler(at(14, 0) - 60_000);
  scheduler.tick([mathLesson()], { preclassConsent: { enabled: false, leadSeconds: 120 } });
  assert.deepEqual(events.at(-1), { show: false, reason: 'disabled' });
});

test('reset 后状态清空，可重新弹', () => {
  const { scheduler, events } = makeScheduler(at(14, 0) - 60_000);
  scheduler.tick([mathLesson()], null);
  scheduler.markHandled(preclassLessonKey(at(14, 0), 'L1'));
  scheduler.suppressToday();
  scheduler.reset();
  scheduler.tick([mathLesson()], null);
  assert.equal(events.at(-1).show, true);
});

test('退订后不再收到回调', () => {
  const sink = [];
  let now = at(14, 0) - 60_000;
  const scheduler = new PreclassScheduler({ now: () => now, onChange: () => {} });
  const off = scheduler.subscribe((d) => sink.push(d));
  scheduler.tick([mathLesson()], null);
  off();
  now += 30_000;
  scheduler.tick([], null);
  assert.equal(sink.length, 1);
});
