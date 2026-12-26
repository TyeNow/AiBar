/**
 * ClassIsland 档案解析（含单 / 双 / 三周过滤）的单测。
 *
 * 被测模块：dist-electron/main/classisland-parse.js（纯函数，不 import electron）
 * 运行：npm run build 后 `node --test tests/classisland-parse.test.mjs`
 *
 * 样本来源 / 依据（⚠️ 本机 ClassIsland 2.1.0.1 的实机档案里只配了 WeekDay、没配单双周，
 * 所以单 / 双 / 三周样本按官方源码手工构造，字段名与序列化方式逐条对照）：
 * - ClassIsland 仓库 commit 3fc7dc8c（GitHub: ClassIsland/ClassIsland）
 *   · `ClassIsland.Shared/Models/Profile/Profile.cs`
 *     → 顶层 `{ Name, TimeLayouts: Guid→TimeLayout, ClassPlans: Guid→ClassPlan, Subjects: Guid→Subject,
 *                ClassPlanGroups, SelectedClassPlanGroupId, OrderedSchedules, TempClassPlanId }`
 *   · `ClassIsland.Shared/Models/Profile/ClassPlan.cs`
 *     → `{ Name, TimeLayoutId: Guid, TimeRule, Classes: ClassInfo[], IsEnabled, IsOverlay, AssociatedGroup }`
 *   · `ClassIsland.Shared/Models/Profile/TimeRule.cs`
 *     → `{ WeekDay, WeekCountDiv(0=不轮换, n=第 n 周), WeekCountDivTotal(默认 2) }`
 *   · `ClassIsland.Shared/Models/Profile/ClassInfo.cs`
 *     → `{ SubjectId: Guid, IsEnabled(默认 true), IsChangedClass }`；Index / CurrentTimeLayoutItem 为 [JsonIgnore]
 *       ⇒ `Classes[n]` 对应 `Layouts` 里第 n 个 `TimeType == 0` 的时间点
 *   · `ClassIsland.Shared/Models/Profile/TimeLayoutItem.cs`
 *     → `{ StartTime: TimeSpan("HH:mm:ss"), EndTime, TimeType(0=上课 1=课间 2=分割线 3=行动) }`
 *   · `ClassIsland.Shared/Models/Profile/ClassPlanGroup.cs`
 *     → `DefaultGroupGuid = ACAF4EF0-E261-4262-B941-34EA93CB4369`，`GlobalGroupGuid = Guid.Empty`
 * - `ClassIsland/Services/LessonsService.cs` → `CheckClassPlan()` 的过滤顺序（临时层 → 停用 → 星期 → 课表群 → 周次）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const parse = require(path.join(here, '..', 'dist-electron', 'main', 'classisland-parse.js'));
const weekMod = require(path.join(here, '..', 'dist-electron', 'main', 'classisland-week.js'));

const { parseProfileDetailed, parseProfileText, toScheduleLessons, subjectKeyOf, toDayMinutes, toHHmm } = parse;
const { makeWeekResolution } = weekMod;

/* ============================================================ */
/* 样本构造器                                                    */
/* ============================================================ */

/** 固定的假 GUID（避免每次跑测试生成随机值，diff 更干净） */
const ID = {
  layoutStd: 'aaaaaaaa-0000-0000-0000-000000000001',
  layoutCross: 'aaaaaaaa-0000-0000-0000-000000000002',
  layoutBreakOnly: 'aaaaaaaa-0000-0000-0000-000000000003',
  chinese: 'bbbbbbbb-0000-0000-0000-000000000001',
  math: 'bbbbbbbb-0000-0000-0000-000000000002',
  english: 'bbbbbbbb-0000-0000-0000-000000000003',
  planMonOdd: 'cccccccc-0000-0000-0000-000000000001',
  planMonEven: 'cccccccc-0000-0000-0000-000000000002',
  planTueW2: 'cccccccc-0000-0000-0000-000000000003',
  defaultGroup: 'acaf4ef0-e261-4262-b941-34ea93cb4369',
  globalGroup: '00000000-0000-0000-0000-000000000000',
  otherGroup: 'dddddddd-0000-0000-0000-000000000001',
};

/** 一个上课时间点（TimeType=0），时间用 System.Text.Json 序列化 TimeSpan 的形态 */
const cls = (start, end, extra = {}) => ({ StartTime: start, EndTime: end, TimeType: 0, ...extra });
/** 一个课间时间点（TimeType=1） */
const brk = (start, end) => ({ StartTime: start, EndTime: end, TimeType: 1 });

/** 两节标准课：08:00-08:45 / 08:55-09:40 */
const stdLayout = () => ({
  Name: '标准时间表',
  Layouts: [cls('08:00:00', '08:45:00'), brk('08:45:00', '08:55:00'), cls('08:55:00', '09:40:00')],
});

const subjects = () => ({
  [ID.chinese]: { Name: '语文', Initial: '语', TeacherName: '', IsOutDoor: false },
  [ID.math]: { Name: '数学', Initial: '数', TeacherName: '', IsOutDoor: false },
  [ID.english]: { Name: '英语', Initial: '英', TeacherName: '', IsOutDoor: false },
});

/** 造一份 Profile（字段名严格照 Profile.cs） */
function mkRoot({ name = '测试档案', timeLayouts = {}, classPlans = {}, subjectMap = subjects(), selectedGroupId, ordered, tempPlanId, extra = {} } = {}) {
  const root = { Name: name, TimeLayouts: timeLayouts, ClassPlans: classPlans, Subjects: subjectMap };
  if (selectedGroupId !== undefined) root.SelectedClassPlanGroupId = selectedGroupId;
  if (ordered) root.OrderedSchedules = ordered;
  if (tempPlanId) root.TempClassPlanId = tempPlanId;
  return { ...root, ...extra };
}

/** 造一份 ClassPlan */
function mkPlan({ name, layoutId = ID.layoutStd, weekDay = 1, div = 0, total = 2, classes = [], isEnabled, isOverlay, group }) {
  const plan = { Name: name, TimeLayoutId: layoutId, TimeRule: { WeekDay: weekDay, WeekCountDiv: div, WeekCountDivTotal: total }, Classes: classes };
  if (isEnabled !== undefined) plan.IsEnabled = isEnabled;
  if (isOverlay !== undefined) plan.IsOverlay = isOverlay;
  if (group !== undefined) plan.AssociatedGroup = group;
  return plan;
}

/** 用掉两节课的科目引用 */
const info = (subjectId) => ({ SubjectId: subjectId, IsEnabled: true, IsChangedClass: false });

/** 解析：默认「显式第 1 周」，需要别的周次就传 index */
function run(root, { weekIndex = 1, referenceDate, honorOrderedSchedules } = {}) {
  const week = makeWeekResolution({ explicitIndex: weekIndex });
  return parseProfileDetailed(JSON.stringify(root), { week, referenceDate, honorOrderedSchedules });
}

const startsOf = (lessons) => lessons.map((l) => l.startMin);
const subjectsOf = (lessons) => lessons.map((l) => l.subject);

/* ============================================================ */
/* 1. 单周 / 双周                                                 */
/* ============================================================ */

test('单双周：第 1 周只上单周课表，双周课表被跳过并给出原因', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: {
      [ID.planMonOdd]: mkPlan({ name: '周一课表 单周', div: 1, total: 2, classes: [info(ID.chinese), info(ID.math)] }),
      [ID.planMonEven]: mkPlan({ name: '周一课表 双周', div: 2, total: 2, classes: [info(ID.english), info(ID.math)] }),
    },
    selectedGroupId: ID.defaultGroup,
  });

  const res = run(root, { weekIndex: 1 });
  assert.equal(res.ok, true);
  assert.equal(res.lessons.length, 2, `第 1 周应有 2 节，实际 ${res.lessons.length}`);
  assert.deepEqual(subjectsOf(res.lessons), ['chinese', 'math']);
  assert.equal(res.hasRotation, true, '档案里有单双周，UI 要能显示「本课表含单双周」');

  assert.equal(res.counts.skippedByWeek, 1);
  const skipped = res.skipped.find((s) => s.reason === 'week');
  assert.ok(skipped, '双周课表必须出现在 skipped 里');
  assert.equal(skipped.planName, '周一课表 双周');
  assert.equal(skipped.weekCountDiv, 2);
  assert.equal(skipped.weekCountDivTotal, 2);
  assert.equal(skipped.weekPosition, 1, '第 1 周在任何长度周期里的位置都是 1（所以「第 2 周」的课表本周不上）');
  assert.equal(skipped.weekday, 1);
  assert.equal(skipped.lessonCount, 2, '被跳过的规模（2 节）要能说清');
  assert.match(skipped.detail, /双周/);
  assert.match(skipped.detail, /第 1\/2 周/);
  assert.match(skipped.detail, /本周不上/);
});

test('单双周：第 2 周反过来，只上双周课表', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: {
      [ID.planMonOdd]: mkPlan({ name: '周一课表 单周', div: 1, total: 2, classes: [info(ID.chinese), info(ID.math)] }),
      [ID.planMonEven]: mkPlan({ name: '周一课表 双周', div: 2, total: 2, classes: [info(ID.english), info(ID.math)] }),
    },
  });
  const res = run(root, { weekIndex: 2 });
  assert.deepEqual(subjectsOf(res.lessons), ['english', 'math']);
  assert.equal(res.counts.skippedByWeek, 1);
  assert.equal(res.skipped.find((s) => s.reason === 'week').planName, '周一课表 单周');
});

test('单双周：第 3 周与第 1 周相同（双周轮换的周期性）', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: {
      [ID.planMonOdd]: mkPlan({ name: '周一 单', div: 1, total: 2, classes: [info(ID.chinese), info(ID.math)] }),
      [ID.planMonEven]: mkPlan({ name: '周一 双', div: 2, total: 2, classes: [info(ID.english), info(ID.math)] }),
    },
  });
  assert.deepEqual(subjectsOf(run(root, { weekIndex: 1 }).lessons), ['chinese', 'math']);
  assert.deepEqual(subjectsOf(run(root, { weekIndex: 3 }).lessons), ['chinese', 'math']);
  assert.deepEqual(subjectsOf(run(root, { weekIndex: 4 }).lessons), ['english', 'math']);
});

/* ============================================================ */
/* 2. 三周轮换                                                    */
/* ============================================================ */

test('三周轮换：第 2/3 周的课表只在第 2/5 周上，第 1/3/4 周跳过', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: {
      [ID.planTueW2]: mkPlan({ name: '周二课表 第2周', weekDay: 2, div: 2, total: 3, classes: [info(ID.chinese), info(ID.math)] }),
    },
  });
  const active = [1, 2, 3, 4, 5, 6].map((w) => run(root, { weekIndex: w }).lessons.length);
  assert.deepEqual(active, [0, 2, 0, 0, 2, 0], `三周轮换命中周应为 2/5，实际 ${active.join(',')}`);

  const skipped = run(root, { weekIndex: 3 }).skipped.find((s) => s.reason === 'week');
  assert.ok(skipped);
  assert.equal(skipped.weekCountDivTotal, 3);
  assert.equal(skipped.weekPosition, 3, '第 3 周在 3 周周期里是第 3 位');
  assert.match(skipped.detail, /第 2\/3 周/, '人话里要写清「第 x/y 周」而不是含糊的「单双周」');
});

test('三周轮换 + 偏移：offset 生效（不忽略 Settings 的 MultiWeekRotationOffset）', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: {
      [ID.planTueW2]: mkPlan({ name: '周二 第1周', weekDay: 2, div: 1, total: 3, classes: [info(ID.chinese), info(ID.math)] }),
    },
  });
  const weekBase = makeWeekResolution({ explicitIndex: 1, offsets: { 3: 1 } });
  const shifted = parseProfileDetailed(JSON.stringify(root), { week: weekBase });
  assert.equal(shifted.lessons.length, 0, 'offset=1 时第 1 周在周期里是第 2 位，第 1 周的课表不该上');
  const weekNoShift = makeWeekResolution({ explicitIndex: 1 });
  assert.equal(parseProfileDetailed(JSON.stringify(root), { week: weekNoShift }).lessons.length, 2, '没有 offset 时第 1 周应命中');
});

/* ============================================================ */
/* 3. 跨零点                                                      */
/* ============================================================ */

test('跨零点：23:50 → 00:10 的课保留下来，结束时间不被判成「非法」（旧实现会整节丢掉）', () => {
  const root = mkRoot({
    timeLayouts: {
      [ID.layoutCross]: {
        Name: '晚自习时间表',
        Layouts: [cls('23:50:00', '00:10:00'), cls('00:10:00', '00:55:00')],
      },
    },
    classPlans: {
      [ID.planMonOdd]: mkPlan({ name: '周一晚自习', layoutId: ID.layoutCross, weekDay: 1, classes: [info(ID.math), info(ID.chinese)] }),
    },
  });
  const res = run(root);
  assert.equal(res.lessons.length, 2, `跨零点两节都要在，实际 ${res.lessons.length}`);

  const first = res.lessons.find((l) => l.startMin === 23 * 60 + 50);
  assert.ok(first, '23:50 那节必须在');
  assert.equal(first.endMin, 24 * 60 + 10, '结束时间应折算成次日 00:10（1450 分钟）');
  assert.equal(first.crossesMidnight, true, '要标记跨零点，UI 才能显示成 23:50-00:10');
  assert.equal(first.weekday, 1, '跨零点不改变星期归属（仍算周一那节）');

  const lessons = toScheduleLessons(res.lessons);
  const cross = lessons.find((l) => l.start === '23:50');
  assert.equal(cross.end, '00:10', 'ScheduleLesson 里应折算回 00:10');
  assert.equal(cross.start, '23:50');
});

/* ============================================================ */
/* 4. 缺字段 / 脏数据 / 空课表（容错，不许抛异常）                   */
/* ============================================================ */

test('缺字段：没有 TimeRule → 从课表名推断星期（并给出降级提示）', () => {
  const plan = { Name: '周三课表', TimeLayoutId: ID.layoutStd, Classes: ['语文', '数学'] };
  const res = run(mkRoot({ timeLayouts: { [ID.layoutStd]: stdLayout() }, classPlans: { [ID.planMonOdd]: plan } }));
  assert.equal(res.ok, true);
  assert.equal(res.lessons.length, 2);
  assert.ok(res.lessons.every((l) => l.weekday === 3), '应推断成周三');
  assert.ok(res.warnings.some((w) => /按名字推断为周三/.test(w)), `要有降级提示，实际 ${res.warnings.join(' | ')}`);
});

test('缺字段：没有 Subjects → 科目名留空但课仍在（不整份丢弃）', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: { [ID.planMonOdd]: mkPlan({ name: '周一', classes: [info(ID.chinese), info(ID.math)] }) },
    subjectMap: {},
  });
  const res = run(root);
  assert.equal(res.lessons.length, 2, '科目表缺失不该让整份课表消失');
  assert.deepEqual(res.lessons.map((l) => l.subjectName), ['', '']);
  assert.deepEqual(subjectsOf(res.lessons), [null, null]);
  assert.ok(res.warnings.some((w) => /没有科目表/.test(w)));
});

test('缺字段：没有 TimeLayoutId / 引用了不存在的时间表 → 跳过并说明', () => {
  const noLayout = mkPlan({ name: '周一（无时间表）', classes: [info(ID.chinese)] });
  delete noLayout.TimeLayoutId;
  const badLayout = mkPlan({ name: '周一（时间表丢了）', layoutId: 'ffffffff-0000-0000-0000-000000000000', classes: [info(ID.chinese)] });
  const res = run(
    mkRoot({
      timeLayouts: { [ID.layoutStd]: stdLayout() },
      classPlans: { p1: noLayout, p2: badLayout },
    }),
  );
  assert.equal(res.lessons.length, 0);
  assert.equal(res.skipped.filter((s) => s.reason === 'no-time-layout').length, 2);
  assert.ok(res.warnings.some((w) => w.length > 0));
});

test('脏 JSON / 非对象 / 空档案：一律不抛异常，返回可解释的空结果', () => {
  const bad = parseProfileDetailed('{不是合法json', { week: makeWeekResolution({ explicitIndex: 1 }) });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'bad-json');
  assert.deepEqual(bad.lessons, []);
  assert.ok(bad.warnings.length > 0, '失败也要给出人话原因');

  const arr = parseProfileDetailed('[]', { week: makeWeekResolution({ explicitIndex: 1 }) });
  assert.equal(arr.error, 'not-object');

  const empty = parseProfileDetailed('{}', { week: makeWeekResolution({ explicitIndex: 1 }) });
  assert.equal(empty.error, 'no-class-plans');

  const nullText = parseProfileDetailed('null', { week: makeWeekResolution({ explicitIndex: 1 }) });
  assert.equal(nullText.ok, false);

  // 顶层字段全错类型也不许炸
  const garbage = parseProfileDetailed('{"ClassPlans":"x","TimeLayouts":3,"Subjects":null}', {
    week: makeWeekResolution({ explicitIndex: 1 }),
  });
  assert.equal(garbage.ok, false);
  assert.equal(garbage.error, 'no-class-plans');
});

test('空课表：课表存在但时间表里只有课间 → 跳过并说明「没有上课时段」', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutBreakOnly]: { Name: '只有课间', Layouts: [brk('08:45:00', '08:55:00')] } },
    classPlans: { [ID.planMonOdd]: mkPlan({ name: '周一空课表', layoutId: ID.layoutBreakOnly, classes: [] }) },
  });
  const res = run(root);
  assert.equal(res.lessons.length, 0);
  assert.equal(res.skipped[0].reason, 'no-slots');
  assert.match(res.skipped[0].detail, /没有「上课」时段/);
});

test('空课表：Classes 为空（时间表有课时但一节没排）→ 跳过而不是产出空白课', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: { [ID.planMonOdd]: mkPlan({ name: '周一未排课', classes: [] }) },
  });
  const res = run(root);
  assert.equal(res.lessons.length, 0, '不该产出空白课');
  assert.equal(res.skipped[0].reason, 'no-slots');
});

/* ============================================================ */
/* 5. 时间解析失败（timeIssues）                                   */
/* ============================================================ */

test('时间解析失败：坏时间的节被跳过，但后面的节仍对齐到正确的科目/节次', () => {
  const root = mkRoot({
    timeLayouts: {
      [ID.layoutStd]: { Name: '半坏时间表', Layouts: [cls('不是时间', '08:45:00'), cls('08:55:00', '09:40:00')] },
    },
    classPlans: { [ID.planMonOdd]: mkPlan({ name: '周一', classes: [info(ID.math), info(ID.chinese)] }) },
  });
  const res = run(root);
  assert.equal(res.lessons.length, 1, '坏的那节跳过，好的那节保留');
  assert.equal(res.lessons[0].subject, 'chinese', '第 2 个上课时段必须仍对应 Classes[1]（语文），不能错位');
  assert.equal(res.lessons[0].startMin, 8 * 60 + 55);

  assert.equal(res.timeIssues.length, 1, `应记录 1 条时间错误，实际 ${res.timeIssues.length}`);
  const issue = res.timeIssues[0];
  assert.equal(issue.reason, 'bad-start');
  assert.equal(issue.slotIndex, 1);
  assert.equal(issue.planName, '周一');
  assert.match(issue.detail, /开始时间读不出来/);
  assert.equal(res.counts.timeErrors, 1);
});

test('时间解析失败：起止时间相同 → zero-length；超过 12 小时 → too-long（保留但告警）', () => {
  const zero = run(
    mkRoot({
      timeLayouts: { [ID.layoutStd]: { Name: 'x', Layouts: [cls('08:00:00', '08:00:00')] } },
      classPlans: { [ID.planMonOdd]: mkPlan({ name: '周一', classes: [info(ID.math)] }) },
    }),
  );
  assert.equal(zero.lessons.length, 0);
  assert.equal(zero.timeIssues[0].reason, 'zero-length');

  const long = run(
    mkRoot({
      timeLayouts: { [ID.layoutStd]: { Name: 'y', Layouts: [cls('08:00:00', '23:00:00')] } },
      classPlans: { [ID.planMonOdd]: mkPlan({ name: '周一', classes: [info(ID.math)] }) },
    }),
  );
  assert.equal(long.lessons.length, 1, '超长时段仍然保留（可能是连堂课），只是要告警');
  assert.equal(long.timeIssues[0].reason, 'too-long');
});

/* ============================================================ */
/* 6. 临时层 / 停用 / 课表群 / 同一天优先级                        */
/* ============================================================ */

test('临时层课表（IsOverlay）不进常规周课表', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: {
      [ID.planMonOdd]: mkPlan({ name: '临时层', isOverlay: true, classes: [info(ID.chinese), info(ID.math)] }),
    },
  });
  const res = run(root);
  assert.equal(res.lessons.length, 0);
  assert.equal(res.skipped[0].reason, 'overlay');
});

test('停用的课表（IsEnabled=false）不导入，并在 skipped 里说清', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: {
      [ID.planMonOdd]: mkPlan({ name: '停用课表', isEnabled: false, classes: [info(ID.chinese)] }),
      [ID.planMonEven]: mkPlan({ name: '正常课表', classes: [info(ID.math), info(ID.english)] }),
    },
  });
  const res = run(root);
  assert.equal(res.lessons.length, 2);
  assert.ok(res.skipped.some((s) => s.reason === 'disabled' && s.planName === '停用课表'));
});

test('课表群：不在当前课表群的课表不导入；全局课表群与当前群同天时按群优先级取一份', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    selectedGroupId: ID.defaultGroup,
    classPlans: {
      // 当前课表群（优先）
      selected: mkPlan({ name: '当前群 周一', group: ID.defaultGroup, classes: [info(ID.chinese), info(ID.math)] }),
      // 全局课表群（次优先，同一天会被当前群压掉）
      global: mkPlan({ name: '全局群 周一', group: ID.globalGroup, classes: [info(ID.english), info(ID.english)] }),
      // 别的课表群（不该导入）
      other: mkPlan({ name: '别的群 周一', group: ID.otherGroup, weekDay: 3, classes: [info(ID.english), info(ID.english)] }),
    },
  });
  const res = run(root);
  assert.deepEqual(subjectsOf(res.lessons), ['chinese', 'math'], '当前课表群优先级最高');
  const overlap = res.skipped.find((s) => s.reason === 'overlap');
  assert.ok(overlap, '被优先级压掉的课表要出现在 skipped 里');
  assert.equal(overlap.planName, '全局群 周一');
  assert.match(overlap.detail, /更高优先级/);
  const group = res.skipped.find((s) => s.reason === 'group');
  assert.ok(group, '不属于当前课表群的课表要单独说明');
  assert.equal(group.planName, '别的群 周一');
  assert.equal(res.counts.appliedPlans, 1);
});

test('ClassInfo.IsEnabled=false：这一节不导入，但整份课表仍生效', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: {
      [ID.planMonOdd]: mkPlan({
        name: '周一',
        classes: [{ SubjectId: ID.chinese, IsEnabled: false }, info(ID.math)],
      }),
    },
  });
  const res = run(root);
  assert.equal(res.lessons.length, 1);
  assert.equal(res.lessons[0].subject, 'math');
  assert.equal(res.plans.find((p) => p.applied).slotCount, 2, '摘要里时间表仍有 2 个上课时段');
});

test('ClassInfo.IsChangedClass=true：标记成临时换课（changed），不丢课', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: {
      [ID.planMonOdd]: mkPlan({
        name: '周一',
        classes: [{ SubjectId: ID.chinese, IsChangedClass: true }, info(ID.math)],
      }),
    },
  });
  const res = run(root);
  assert.equal(res.lessons[0].changed, true);
  assert.equal(res.lessons[1].changed, false);
});

/* ============================================================ */
/* 7. 预定调课 / 临时课表：读得到、报得出，默认不污染周课表          */
/* ============================================================ */

test('预定调课（OrderedSchedules）默认只报告不应用；显式 honorOrderedSchedules 才替换当天课表', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: {
      [ID.planMonOdd]: mkPlan({ name: '周一常规', classes: [info(ID.chinese), info(ID.math)] }),
      [ID.planMonEven]: mkPlan({ name: '周一调课表', classes: [info(ID.english), info(ID.english)] }),
    },
    ordered: { '2026-10-26T00:00:00': { ClassPlanId: ID.planMonEven } },
    tempPlanId: ID.planMonEven,
  });
  const referenceDate = new Date(2026, 9, 26);

  const def = run(root, { referenceDate });
  assert.equal(def.orderedScheduleCount, 1, '预定调课的条数要能报出来');
  assert.equal(def.tempPlanDetected, true, '临时课表要能报出来');
  assert.deepEqual(subjectsOf(def.lessons), ['chinese', 'math'], '默认导入的是常规周课表，不被某一天的调课污染');
  assert.ok(def.warnings.some((w) => /预定调课/.test(w)));
  assert.ok(def.warnings.some((w) => /临时启用的课表/.test(w)));

  const honored = run(root, { referenceDate, honorOrderedSchedules: true });
  assert.deepEqual(subjectsOf(honored.lessons), ['english', 'english'], '显式开启后应改用当天的调课表');
  assert.ok(honored.skipped.some((s) => s.reason === 'ordered-override'));
});

/* ============================================================ */
/* 8. 字段名容错 + 旧接口兼容                                     */
/* ============================================================ */

test('字段名容错：小写字段名 / Schedules 别名 / "Break" 字符串类型 / Start-End 别名 / 数组式课表', () => {
  const root = {
    name: '手写档案',
    timeLayouts: {
      L1: {
        name: '手写时间表',
        items: [
          { start: '08:00:00', end: '08:45:00', type: 'Class' },
          { start: '08:45:00', end: '08:55:00', type: 'Break' },
          { start: '08:55:00', end: '09:40:00', type: 0 },
        ],
      },
    },
    Schedules: [
      { Id: 'P1', Name: '周一课表', TimeLayout: 'L1', WeekRule: { WeekDay: 1 }, Lessons: ['语文', '数学'] },
    ],
    Courses: { c1: { Name: '语文' }, c2: { Name: '数学' } },
  };
  const res = parseProfileDetailed(JSON.stringify(root), { week: makeWeekResolution({ explicitIndex: 1 }) });
  assert.equal(res.ok, true, `应能解析，实际 error=${res.error} warnings=${res.warnings.join('|')}`);
  assert.equal(res.lessons.length, 2, 'Break 项不能算成上课时段');
  assert.deepEqual(subjectsOf(res.lessons), ['chinese', 'math']);
  assert.deepEqual(startsOf(res.lessons), [8 * 60, 8 * 60 + 55]);
});

test('旧接口 parseProfileText 仍返回 ParsedLesson[]，行为与 parseProfileDetailed().lessons 一致', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: { [ID.planMonOdd]: mkPlan({ name: '周一', classes: [info(ID.chinese), info(ID.math)] }) },
  });
  const text = JSON.stringify(root);
  const legacy = parseProfileText(text);
  const detailed = parseProfileDetailed(text, { week: makeWeekResolution({ explicitIndex: 1 }) }).lessons;
  assert.ok(Array.isArray(legacy));
  assert.equal(legacy.length, detailed.length);
  assert.deepEqual(legacy, detailed);
  assert.equal(legacy[0].weekday, 1);
  assert.equal(legacy[0].planName, '周一');
});

test('未知顶层字段只提示不报错（版本差异可解释）', () => {
  const root = mkRoot({
    timeLayouts: { [ID.layoutStd]: stdLayout() },
    classPlans: { [ID.planMonOdd]: mkPlan({ name: '周一', classes: [info(ID.chinese), info(ID.math)] }) },
    extra: { FutureFeature: { a: 1 } },
  });
  const res = run(root);
  assert.equal(res.ok, true);
  assert.deepEqual(res.unknownRootKeys, ['FutureFeature']);
  assert.ok(res.warnings.some((w) => /不认识的字段/.test(w)));
});

/* ============================================================ */
/* 9. 基础换算（历史导出，别被改坏）                                */
/* ============================================================ */

test('toDayMinutes：HH:mm:ss / HH:mm / 天数前缀 / 秒数 都对，坏值 -1', () => {
  assert.equal(toDayMinutes('08:00:00'), 480);
  assert.equal(toDayMinutes('08:00'), 480);
  assert.equal(toDayMinutes('1.00:10:00'), 1440 + 10);
  assert.equal(toDayMinutes('28800'), 480, '旧版 StartSecond 是「秒」');
  assert.equal(toDayMinutes(28800), 480);
  assert.equal(toDayMinutes('24:00:00'), 1440);
  assert.equal(toDayMinutes(''), -1);
  assert.equal(toDayMinutes('abc'), -1);
  assert.equal(toDayMinutes(-5), -1);
});

test('toHHmm：超过一天折算回 00:00-23:59（跨零点课表用）', () => {
  assert.equal(toHHmm(480), '08:00');
  assert.equal(toHHmm(1450), '00:10');
  assert.equal(toHHmm(-1), '23:59', '脏值也不该输出 -1:59 这种奇怪东西');
});

test('subjectKeyOf：别名与「包含即认」，非文化课映射 null', () => {
  assert.equal(subjectKeyOf('语文'), 'chinese');
  assert.equal(subjectKeyOf('高中物理'), 'physics');
  assert.equal(subjectKeyOf('道法'), 'politics');
  assert.equal(subjectKeyOf('体育'), null);
  assert.equal(subjectKeyOf('通用技术'), null);
  assert.equal(subjectKeyOf(''), null);
});
