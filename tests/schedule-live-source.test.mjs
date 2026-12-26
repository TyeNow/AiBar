/**
 * V1.12 课表实时重读（课表来源）的单测。
 *
 * 被测模块（真实编译产物，不 import electron，可直接 node --test 跑）：
 * - dist-electron/main/schedule-service.js —— 课表引擎（来源判定 / 重读 / 回落）
 * - dist-electron/main/schedule-live.js    —— 真正去磁盘上重读 ClassIsland 档案的那一环
 * - dist-electron/shared/schedule-source.js —— 来源取值收敛（老配置缺字段 → imported）
 *
 * 覆盖六件事（每一条都对应一个真实缺陷或一条硬需求）：
 * ① 默认来源（老配置根本没有 scheduleSource 这个键）→ 只读导入快照，**一次档案都不碰**。
 * ② 来源=classisland → **每次重算都重新读档案**（用计数器证明读了两次就是两次，不是一次）。
 * ③ 读档案失败（返回 null / 直接抛异常）→ 回落到快照，不抛异常、phase 仍是合法值。
 * ④ honorOrderedSchedules 开着 → 「今天临时调课」顶替常规课表（科目被改掉）。
 * ⑤ 周次每次重算 → 双周课表在不同周次取到不同的课（跨周不滞留）。
 * ⑥ 档案里今天没课 → today 为空、phase 合理（不崩溃、也不把上一天的课端上来）。
 *
 * 运行：npm run build 后 `node --test tests/schedule-live-source.test.mjs`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const svc = require(path.join(here, '..', 'dist-electron', 'main', 'schedule-service.js'));
const live = require(path.join(here, '..', 'dist-electron', 'main', 'schedule-live.js'));
const src = require(path.join(here, '..', 'dist-electron', 'shared', 'schedule-source.js'));

const { ScheduleService } = svc;
const { readLiveSchedule } = live;
const { resolveScheduleSource, DEFAULT_SCHEDULE_SOURCE } = src;

/* ============================================================ */
/* 样本构造器                                                    */
/* ============================================================ */

/** 固定的假 GUID（diff 更干净） */
const ID = {
  layout: 'aaaaaaaa-0000-0000-0000-000000000001',
  chinese: 'bbbbbbbb-0000-0000-0000-000000000001',
  math: 'bbbbbbbb-0000-0000-0000-000000000002',
  planMonOdd: 'cccccccc-0000-0000-0000-000000000001',
  planMonEven: 'cccccccc-0000-0000-0000-000000000002',
  planTemp: 'cccccccc-0000-0000-0000-000000000003',
};

/** 一个「上课」时间点（TimeType=0）；时间用 System.Text.Json 序列化 TimeSpan 的形态 */
const cls = (start, end) => ({ StartTime: start, EndTime: end, TimeType: 0 });

/** 两节标准课：08:00-08:45 / 08:55-09:40 */
const stdLayout = () => ({
  Name: '标准时间表',
  Layouts: [cls('08:00:00', '08:45:00'), cls('08:55:00', '09:40:00')],
});

const subjects = () => ({
  [ID.chinese]: { Name: '语文', Initial: '语' },
  [ID.math]: { Name: '数学', Initial: '数' },
});

/** 造一份 ClassPlan */
function mkPlan({ name, weekDay = 1, div = 0, total = 2, classes = [], isOverlay = false }) {
  return {
    Name: name,
    TimeLayoutId: ID.layout,
    TimeRule: { WeekDay: weekDay, WeekCountDiv: div, WeekCountDivTotal: total },
    Classes: classes,
    IsEnabled: true,
    ...(isOverlay ? { IsOverlay: true } : {}),
  };
}

/** 造一份 Profile（字段名严格照 Profile.cs） */
function mkProfile({ classPlans = {}, ordered = null } = {}) {
  const root = {
    Name: '测试档案',
    TimeLayouts: { [ID.layout]: stdLayout() },
    ClassPlans: classPlans,
    Subjects: subjects(),
  };
  if (ordered) root.OrderedSchedules = ordered;
  return root;
}

/** 一节课（AiBAR 课表模型）；默认周一——本文件的 MON 是 2026-10-26（周一） */
function lesson(over) {
  return {
    id: 'x',
    index: 1,
    start: '08:00',
    end: '08:45',
    subject: 'math',
    className: '',
    topic: '',
    weekday: 1,
    ...over,
  };
}

/**
 * 造一个「ClassIsland 数据目录」到临时目录，返回该目录路径。
 * 布局：<dir>/Profiles/Default.json（+ 可选 <dir>/Settings.json）
 * 两种目录形态都能被 resolveProfilesDir 认出来（这正是便携版的两种填法）。
 */
function makeClassIslandDir(profile, settings = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-live-'));
  fs.mkdirSync(path.join(dir, 'Profiles'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Profiles', 'Default.json'), JSON.stringify(profile), 'utf8');
  if (settings) fs.writeFileSync(path.join(dir, 'Settings.json'), JSON.stringify(settings), 'utf8');
  return dir;
}

/** 2026-10-26 是周一 */
const MON = new Date(2026, 9, 26, 10, 0);
const MON_PREV = new Date(2026, 9, 19, 10, 0);

/* ============================================================ */
/* ① 默认来源 = imported：只读快照，档案一次都不碰                */
/* ============================================================ */

test('默认来源（老配置没有 scheduleSource 字段）→ 只读导入快照，完全不碰档案', () => {
  let reads = 0;
  const service = new ScheduleService(
    () => ({
      // 老用户的 settings.json 里**根本没有** scheduleSource 这个键
      schedule: { enabled: true, lessons: [lesson({ subject: 'chinese' })], prepLeadMin: 10 },
    }),
    () => {
      reads += 1;
      return { lessons: [lesson({ subject: 'physics' })], adjustedToday: false, hasRotation: false, tempPlanDetected: false, reason: 'x' };
    },
  );

  const state = service.compute(MON);
  assert.equal(reads, 0, '默认来源绝不能去读档案');
  assert.equal(state.source, 'imported');
  assert.equal(state.today.length, 1);
  assert.equal(state.today[0].subject, 'chinese', '用的一定是导入快照里的课');
  assert.equal(state.liveError, null);
});

test('来源显式写成 imported → 同样不碰档案（与默认值行为一致）', () => {
  let reads = 0;
  const service = new ScheduleService(
    () => ({
      scheduleSource: 'imported',
      schedule: { enabled: true, lessons: [lesson({ subject: 'chinese' })], prepLeadMin: 10 },
    }),
    () => {
      reads += 1;
      return null;
    },
  );
  service.compute(MON);
  assert.equal(reads, 0);
});

test('resolveScheduleSource：认不出来的值（undefined / 脏值）一律回落 imported', () => {
  assert.equal(resolveScheduleSource(undefined), 'imported');
  assert.equal(resolveScheduleSource(null), 'imported');
  assert.equal(resolveScheduleSource('classisland'), 'classisland');
  assert.equal(resolveScheduleSource('CLASSISLAND'), 'imported', '大小写不同的脏值不算数');
  assert.equal(resolveScheduleSource('nonsense'), 'imported');
  assert.equal(DEFAULT_SCHEDULE_SOURCE, 'imported');
});

/* ============================================================ */
/* ② 来源 = classisland：每次重算都重新读档案                    */
/* ============================================================ */

test('来源=classisland → 每次重算都重新读档案（读了两次就是两次，不是一次）', () => {
  let reads = 0;
  const service = new ScheduleService(
    () => ({
      scheduleSource: 'classisland',
      schedule: { enabled: true, lessons: [lesson({ subject: 'chinese' })], prepLeadMin: 10 },
    }),
    () => {
      reads += 1;
      // 每次读到的东西都不一样：能证明用的是**本次**读的结果，不是缓存
      return {
        lessons: [lesson({ subject: reads === 1 ? 'physics' : 'english' })],
        adjustedToday: false,
        hasRotation: false,
        tempPlanDetected: false,
        reason: 'x',
      };
    },
  );

  const first = service.compute(MON);
  assert.equal(reads, 1, '第一次重算必须读一次档案');
  assert.equal(first.source, 'classisland');
  assert.equal(first.today[0].subject, 'physics');

  const second = service.compute(MON);
  assert.equal(reads, 2, '第二次重算必须**再**读一次档案（不能只读一次然后缓存）');
  assert.equal(second.today[0].subject, 'english', '第二次的结果必须来自第二次的读取');
});

test('来源=classisland → 定时器跑起来时也是每次 tick 都重读', async () => {
  let reads = 0;
  const service = new ScheduleService(
    () => ({
      scheduleSource: 'classisland',
      schedule: { enabled: true, lessons: [], prepLeadMin: 10 },
    }),
    () => {
      reads += 1;
      return { lessons: [], adjustedToday: false, hasRotation: false, tempPlanDetected: false, reason: 'x' };
    },
  );
  try {
    service.start();
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(reads >= 1, '定时器至少要重读一次');
    service.refresh();
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(reads >= 2, 'refresh 之后还要再重读一次');
  } finally {
    service.dispose();
  }
});

/* ============================================================ */
/* ③ 读档案失败 → 回落到快照                                      */
/* ============================================================ */

test('读档案失败（返回 null）→ 回落到导入快照，phase 仍合法，不抛异常', () => {
  const service = new ScheduleService(
    () => ({
      scheduleSource: 'classisland',
      schedule: { enabled: true, lessons: [lesson({ subject: 'chinese' })], prepLeadMin: 10 },
    }),
    () => null,
  );

  const state = service.compute(MON);
  assert.equal(state.today.length, 1, '必须回落到导入快照');
  assert.equal(state.today[0].subject, 'chinese');
  assert.equal(state.source, 'imported', '回落后实际用的来源就是 imported');
  assert.ok(state.liveError, '必须带一句人话原因给 UI');
  assert.ok(['on-class', 'breaking', 'after-school', 'disconnected'].includes(state.phase), 'phase 必须是合法值');
});

test('读档案直接抛异常 → 同样回落到快照，不让异常冒到调用方', () => {
  const service = new ScheduleService(
    () => ({
      scheduleSource: 'classisland',
      schedule: { enabled: true, lessons: [lesson({ subject: 'chinese' })], prepLeadMin: 10 },
    }),
    () => {
      throw new Error('模拟 ClassIsland 正忙 / 磁盘炸了');
    },
  );

  const state = service.compute(MON);
  assert.equal(state.today.length, 1);
  assert.equal(state.today[0].subject, 'chinese');
  assert.equal(state.source, 'imported');
  assert.ok(state.liveError);
});

test('快照也是空的 + 读档案失败 → today 为空、phase 合法（不崩溃）', () => {
  const service = new ScheduleService(
    () => ({
      scheduleSource: 'classisland',
      schedule: { enabled: true, lessons: [], prepLeadMin: 10 },
    }),
    () => null,
  );
  const state = service.compute(MON);
  assert.equal(state.today.length, 0);
  assert.equal(state.phase, 'after-school');
  assert.ok(state.liveError);
});

/* ============================================================ */
/* ④ honorOrderedSchedules：今天的调课顶替常规课表                */
/* ============================================================ */

/**
 * 「今天临时调课」的档案样本（按 ClassIsland 的真实落盘形态构造）：
 * - ClassPlans 里多出一套 `IsOverlay: true` 的临时层课表（科目与常规课表不同）；
 * - OrderedSchedules 里多出「键=今天日期」的条目，**指向那份临时层课表**。
 *   值写成裸 GUID 字符串 —— ClassIsland 的 `Dictionary<DateTime, Guid>` 就是这么序列化的。
 */
function tempAdjustedProfile() {
  return mkProfile({
    classPlans: {
      [ID.planMonOdd]: mkPlan({
        name: '周一常规',
        weekDay: 1,
        classes: [{ SubjectId: ID.chinese, IsEnabled: true }],
      }),
      [ID.planTemp]: mkPlan({
        name: '今天临时调课',
        weekDay: 1,
        isOverlay: true,
        classes: [{ SubjectId: ID.math, IsEnabled: true }],
      }),
    },
    ordered: { '2026-10-26T00:00:00': ID.planTemp },
  });
}

test('honorOrderedSchedules 开着 → 「今天临时调课」顶替常规课表（科目被改掉）', () => {
  const dir = makeClassIslandDir(tempAdjustedProfile());
  try {
    const read = readLiveSchedule(dir, MON);
    assert.ok(read, '档案应该读得到');
    assert.equal(read.adjustedToday, true, '必须报出「今天被调课了」');

    const monday = read.lessons.filter((l) => l.weekday === 1);
    assert.equal(monday.length, 1, '今天的课表只应剩调课表那一份');
    assert.equal(monday[0].subject, 'math', '调课后的科目必须盖过常规课表（常规是语文）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('不 honorOrderedSchedules → 导入的是常规周课表（调课只影响某一天，不污染周课表）', () => {
  const parse = require(path.join(here, '..', 'dist-electron', 'main', 'classisland-parse.js'));
  const profile = tempAdjustedProfile();
  const weekMod = require(path.join(here, '..', 'dist-electron', 'main', 'classisland-week.js'));
  const week = weekMod.makeWeekResolution({ explicitIndex: 1 });

  const plain = parse.parseProfileDetailed(JSON.stringify(profile), { week, referenceDate: MON });
  assert.deepEqual(
    plain.lessons.map((l) => l.subject),
    ['chinese'],
    '默认导入常规周课表（语文）',
  );
  assert.equal(plain.adjustedToday, false, '默认不报「今天被调课」');
  assert.equal(plain.orderedScheduleCount, 1, '但要如实报出档案里有几条调课记录');
});

test('ScheduleService 走实时来源时，「今天调课」的科目直接出现在今天的课表里', () => {
  const dir = makeClassIslandDir(tempAdjustedProfile());
  try {
    const service = new ScheduleService(
      () => ({
        scheduleSource: 'classisland',
        schedule: { enabled: true, lessons: [], prepLeadMin: 10 },
      }),
      (now) => readLiveSchedule(dir, now),
    );
    const state = service.compute(MON);
    assert.equal(state.source, 'classisland');
    assert.equal(state.adjustedToday, true, '上层要能看出「今天课表被调过了」');
    assert.equal(state.today.length, 1);
    assert.equal(state.today[0].subject, 'math', '当前科目必须是调课后的数学');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ============================================================ */
/* ⑤ 周次每次重算：双周课表在不同周次取到不同的课                 */
/* ============================================================ */

test('轮换：双周课表在不同周次取到不同的课（周次每次重算，跨周不滞留）', () => {
  const profile = mkProfile({
    classPlans: {
      [ID.planMonOdd]: mkPlan({
        name: '周一单周',
        weekDay: 1,
        div: 1,
        total: 2,
        classes: [{ SubjectId: ID.chinese, IsEnabled: true }],
      }),
      [ID.planMonEven]: mkPlan({
        name: '周一双周',
        weekDay: 1,
        div: 2,
        total: 2,
        classes: [{ SubjectId: ID.math, IsEnabled: true }],
      }),
    },
  });
  // 单周开始时间 2026-09-07（周一）：2026-10-19 是第 7 周（位置 1），2026-10-26 是第 8 周（位置 2）
  const dir = makeClassIslandDir(profile, { SingleWeekStartTime: '2026-09-07T00:00:00' });
  try {
    const week1 = readLiveSchedule(dir, MON_PREV);
    const week2 = readLiveSchedule(dir, MON);

    assert.ok(week1 && week2, '两个周次都要读得到');
    assert.equal(week1.hasRotation, true, '要报出「本课表含单双周轮换」');

    const monday1 = week1.lessons.filter((l) => l.weekday === 1);
    const monday2 = week2.lessons.filter((l) => l.weekday === 1);
    assert.equal(monday1.length, 1);
    assert.equal(monday2.length, 1);
    assert.equal(monday1[0].subject, 'chinese', '第 7 周（位置 1）上单周课表');
    assert.equal(monday2[0].subject, 'math', '第 8 周（位置 2）上双周课表');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('轮换：同一个目录，隔一周再读一次，取到的课必须跟着换（不是第一次读的结果）', () => {
  const profile = mkProfile({
    classPlans: {
      [ID.planMonOdd]: mkPlan({
        name: '周一单周',
        weekDay: 1,
        div: 1,
        total: 2,
        classes: [{ SubjectId: ID.chinese, IsEnabled: true }],
      }),
      [ID.planMonEven]: mkPlan({
        name: '周一双周',
        weekDay: 1,
        div: 2,
        total: 2,
        classes: [{ SubjectId: ID.math, IsEnabled: true }],
      }),
    },
  });
  const dir = makeClassIslandDir(profile, { SingleWeekStartTime: '2026-09-07T00:00:00' });
  try {
    const first = readLiveSchedule(dir, MON_PREV);
    const second = readLiveSchedule(dir, MON);
    assert.equal(first.lessons[0].subject, 'chinese');
    assert.equal(second.lessons[0].subject, 'math');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ============================================================ */
/* ⑥ 档案里今天没课                                              */
/* ============================================================ */

test('档案里今天没课 → today 为空、phase 合理（不崩溃、也不端上别的课）', () => {
  // 只有周一有课；今天取周一 → 那天有课
  const profile = mkProfile({
    classPlans: {
      [ID.planMonOdd]: mkPlan({
        name: '周一课表',
        weekDay: 1,
        classes: [{ SubjectId: ID.chinese, IsEnabled: true }],
      }),
    },
  });
  const dir = makeClassIslandDir(profile);
  try {
    // 2026-10-27 是周二
    const tue = new Date(2026, 9, 27, 10, 0);
    const service = new ScheduleService(
      () => ({
        scheduleSource: 'classisland',
        schedule: { enabled: true, lessons: [], prepLeadMin: 10 },
      }),
      (now) => readLiveSchedule(dir, now),
    );
    const state = service.compute(tue);
    assert.equal(state.today.length, 0, '今天没课就该是空');
    assert.equal(state.phase, 'after-school');
    assert.equal(state.source, 'classisland', '读到了档案，只是今天没课');
    assert.equal(state.liveError, null, '「今天没课」不是「读不到档案」，不能报错');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('目录填错 / 档案不存在 → readLiveSchedule 返回 null（由上层回落快照）', () => {
  assert.equal(readLiveSchedule('', MON), null, '没填目录');
  assert.equal(readLiveSchedule(path.join(os.tmpdir(), 'aibar-does-not-exist-xyz'), MON), null, '目录不存在');
});

test('档案 JSON 损坏 → readLiveSchedule 返回 null（不抛异常）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-live-bad-'));
  try {
    fs.mkdirSync(path.join(dir, 'Profiles'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Profiles', 'Default.json'), '{ 这不是 JSON', 'utf8');
    assert.equal(readLiveSchedule(dir, MON), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ============================================================ */
/* 便携版目录形态                                                */
/* ============================================================ */

test('便携版两种目录填法都能读到：解压目录本身 / 解压目录下的 data 文件夹', () => {
  const profile = mkProfile({
    classPlans: {
      [ID.planMonOdd]: mkPlan({
        name: '周一课表',
        weekDay: 1,
        classes: [{ SubjectId: ID.chinese, IsEnabled: true }],
      }),
    },
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-portable-'));
  try {
    // 便携版形态：<解压目录>/data/Profiles/Default.json
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(path.join(dataDir, 'Profiles'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'Profiles', 'Default.json'), JSON.stringify(profile), 'utf8');

    const viaRoot = readLiveSchedule(root, MON);
    const viaData = readLiveSchedule(dataDir, MON);
    assert.ok(viaRoot && viaRoot.lessons.length === 1, '填解压目录本身要能读到');
    assert.ok(viaData && viaData.lessons.length === 1, '填 data 文件夹要能读到');
    assert.equal(viaRoot.lessons[0].subject, 'chinese');
    assert.equal(viaData.lessons[0].subject, 'chinese');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* ============================================================ */
/* ⑱ 多档案场景：最新那份本周轮空，不能被旧档案顶替                */
/* ============================================================ */
/*
 * V1.0.0-alpha 发售前审查查出的**阻塞缺陷**：
 * 旧实现的条件是 `parsed.ok && parsed.lessons.length > 0`，于是
 * 「最新档案本周轮空（单双周空白周）/ 被停用 / 超大小上限」时会继续往下翻，
 * 用旧档案（另一个班）的课表顶替 —— 课表面板显示另一个班的课，
 * 兜底还把那个班的科目喂给主动模式，且全程零提示。
 *
 * 老师建多份档案是受支持场景（「高一(3)班」「高二(1)班」各一份）。
 */
test('多档案：最新那份本周没课 → 返回空课表，不得用旧档案顶替', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-multi-'));
  try {
    fs.mkdirSync(path.join(dir, 'Profiles'), { recursive: true });

    // 旧档案（A班）：每周都有数学、物理 —— 故意造得"有课"
    const oldProfile = mkProfile({
      classPlans: {
        [ID.planMonOdd]: mkPlan({
          name: '高一3班',
          weekDay: 1,
          classes: [
            { SubjectId: ID.math, IsEnabled: true },
            { SubjectId: ID.physics, IsEnabled: true },
          ],
        }),
      },
    });
    const oldFile = path.join(dir, 'Profiles', 'A-高一3班.json');
    fs.writeFileSync(oldFile, JSON.stringify(oldProfile), 'utf8');
    fs.utimesSync(oldFile, new Date(2026, 9, 26, 9, 0), new Date(2026, 9, 26, 9, 0));

    // 最新档案（B班）：本周轮空（双周课表，但当前是单周）→ 0 节
    const newProfile = mkProfile({
      classPlans: {
        [ID.planMonEven]: mkPlan({
          name: '高二1班 双周',
          weekDay: 1,
          div: 2,
          total: 2,
          classes: [{ SubjectId: ID.chinese, IsEnabled: true }],
        }),
      },
    });
    const newFile = path.join(dir, 'Profiles', 'B-高二1班.json');
    fs.writeFileSync(newFile, JSON.stringify(newProfile), 'utf8');
    fs.utimesSync(newFile, new Date(2026, 9, 26, 10, 0), new Date(2026, 9, 26, 10, 0));

    const got = readLiveSchedule(dir, MON);
    assert.ok(got, '读得到档案（不是读不到）');
    assert.equal(
      got.lessons.length,
      0,
      '最新那份本周轮空 → 就是今天没课；不得用 A 班的课表顶替（那会显示另一个班的课）',
    );
    assert.notEqual(got.lessons[0]?.subject, 'math', '绝不能拿到另一个班的科目');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('多档案：最新那份坏掉 → 换下一份可读的（读不出来才换）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-multi2-'));
  try {
    fs.mkdirSync(path.join(dir, 'Profiles'), { recursive: true });

    const good = mkProfile({
      classPlans: {
        [ID.planMonOdd]: mkPlan({
          name: '高一3班',
          weekDay: 1,
          classes: [{ SubjectId: ID.math, IsEnabled: true }],
        }),
      },
    });
    const goodFile = path.join(dir, 'Profiles', 'A.json');
    fs.writeFileSync(goodFile, JSON.stringify(good), 'utf8');
    fs.utimesSync(goodFile, new Date(2026, 9, 26, 9, 0), new Date(2026, 9, 26, 9, 0));

    // 最新那份是坏 JSON
    const badFile = path.join(dir, 'Profiles', 'B.json');
    fs.writeFileSync(badFile, '{ 坏掉的 JSON', 'utf8');
    fs.utimesSync(badFile, new Date(2026, 9, 26, 10, 0), new Date(2026, 9, 26, 10, 0));

    const got = readLiveSchedule(dir, MON);
    assert.ok(got, '应当读到可用的一份');
    assert.equal(got.lessons.length, 1, '坏文件被跳过，用可读的那份');
    assert.equal(got.lessons[0].subject, 'math');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
