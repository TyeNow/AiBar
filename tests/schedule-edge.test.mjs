/**
 * 课表引擎的边界回归测试（V1.8.5）。
 *
 * 覆盖三个此前会真出问题的场景：
 * ① **时间填反**（10:00→09:00）：原实现一律当跨零点 → 撑出一节 23 小时的课，
 *    从早上 7 点起就一直判「正在上课」，悬浮球整夜静音。现在这类节被剔除。
 * ② **跨零点的夜课过了午夜会从「今天」消失**：老师明明还在上课，
 *    却因为 now.getDay() 变成第二天而被踢出今天的课表（球恢复呼吸、AI 误判没课）。
 * ③ **"24:00" 结束时间**：主进程此前解析失败 → states 与 currentIndex 两套兜底自相矛盾。
 *
 * 做法：替换全局 Date 做可控时钟，跑真实编译产物。
 * 运行：npm run build 后执行  node --test tests/schedule-edge.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { ScheduleService } = require(path.join(here, '..', 'dist-electron', 'main', 'schedule-service.js'));

const RealDate = Date;
let fakeNow = null;

class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(fakeNow.getTime());
    else super(...args);
  }
  static now() {
    return fakeNow.getTime();
  }
}
globalThis.Date = FakeDate;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 2026-10-29 周四；2026-10-27 周二；2026-10-28 周三 */
function at(y, m, d, hh, mm) {
  fakeNow = new RealDate(y, m - 1, d, hh, mm, 0, 0);
  return fakeNow;
}

function lesson(over) {
  return { id: 'x', index: 1, start: '08:00', end: '08:45', subject: 'math', className: '', topic: '', weekday: 4, ...over };
}

/** 起一个服务、跑一次 tick、拿到快照、停掉（finally 保证定时器被清掉） */
async function snapshotAt(lessons, when) {
  when();
  const service = new ScheduleService(() => ({ schedule: { enabled: true, prepLeadMin: 10, lessons } }));
  try {
    service.start();
    await sleep(80);
    return service.getState();
  } finally {
    service.dispose();
  }
}

test('时间填反的课被剔除：不会撑出 23 小时的课，也不会整天判「正在上课」', async () => {
  // 10:00 → 09:00：填反了
  const reversed = lesson({ start: '10:00', end: '09:00' });
  const state = await snapshotAt([reversed], () => at(2026, 10, 29, 10, 30));
  assert.equal(state.today.length, 0, '填反的节不应出现在今天');
  assert.notEqual(state.phase, 'on-class', '填反的节不该让系统判成正在上课');
  assert.equal(state.currentIndex, 0);
});

test('时间填反的课：早上 7 点也不该判成「正在上课」', async () => {
  const reversed = lesson({ start: '10:00', end: '09:00' });
  const state = await snapshotAt([reversed], () => at(2026, 10, 29, 7, 0));
  assert.notEqual(state.phase, 'on-class', '7 点时不该被一节填反的课带进上课态');
});

test('合法的跨零点夜课：23:40 判「正在上课」', async () => {
  // 周四的夜课 23:30 → 00:10
  const night = lesson({ id: 'n', index: 3, start: '23:30', end: '00:10', subject: 'physics', weekday: 4 });
  const state = await snapshotAt([night], () => at(2026, 10, 29, 23, 40));
  assert.equal(state.phase, 'on-class', '夜课进行中应判上课');
  assert.equal(state.currentIndex, 3);
  assert.equal(state.today.length, 1);
});

test('跨零点夜课过了午夜仍在「今天」里（不能因为 getDay 变了就消失）', async () => {
  // 周二（10-27）的夜课 23:30 → 00:10；时钟在**周三**（10-28）00:05
  const night = lesson({ id: 'n', index: 5, start: '23:30', end: '00:10', subject: 'chemistry', weekday: 2 });
  const state = await snapshotAt([night], () => at(2026, 10, 28, 0, 5));
  assert.equal(state.today.length, 1, '跨午夜还在上的课必须出现在今天');
  assert.equal(state.phase, 'on-class', '老师还在上课，phase 应为 on-class');
  assert.equal(state.currentIndex, 5);
  assert.equal(state.today[0].subject, 'chemistry');
});

test('"24:00" 作为结束时间可用（不再解析失败导致状态自相矛盾）', async () => {
  const long = lesson({ id: 'l', index: 1, start: '09:00', end: '24:00', subject: 'chinese' });
  const state = await snapshotAt([long], () => at(2026, 10, 29, 10, 0));
  assert.equal(state.today.length, 1, '24:00 结束时间的节不该被丢掉');
  assert.equal(state.phase, 'on-class');
  // 同一份快照里 states 与 currentIndex 必须自洽（不能一个说「正在讲」一个说「未上」）
  assert.equal(state.states[0], 'current', 'states 应与 phase/currentIndex 自洽');
  assert.equal(state.currentIndex, 1);
});
