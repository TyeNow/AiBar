/**
 * 课表面板（SchedulePanel）渲染层逻辑的单测 —— **只读展示**部分。
 *
 * 产品口径：**AiBAR 完全不做课表**。老师改课表只会去改 ClassIsland，AiBAR 只负责
 * 从 ClassIsland 读课表。所以这份单测只覆盖「读到了怎么展示、读不到怎么引导」：
 * - 摘要文案分四种情形（现在第几节 / 课间 / 放学 / 今天没课），分错了用户就被误导；
 * - 时间轴节点按占比排布，算错就挤成一团；
 * - 「未检测到 ClassIsland」判定说谎（周末说成没装 ClassIsland）比不说更糟。
 *
 * 三者都是**悄悄坏掉就没声音**的地方，所以留在纯函数里跑单测。
 * 与「新增一节 / 逐行编辑 / 行内校验 / 一键铺开 / 截图识别」相关的能力已整块删除，
 * 对应的用例也一并删除（另有 ui-schedule-template.test.mjs 已整文件删除）。
 *
 * 这些判断都住在 src/renderer/features/schedule/logic.ts（纯函数），
 * 本文件直接跑**真实编译产物** dist-electron/renderer/features/schedule/logic.js。
 *
 * 运行：npm run build 后执行  node --test tests/ui-schedule.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const logic = require(
  path.join(here, '..', 'dist-electron', 'renderer', 'features', 'schedule', 'logic.js'),
);

const {
  EMPTY_STATE_TEXT,
  MISSING_CLASSISLAND_TEXT,
  MISSING_CLASSISLAND_TITLE,
  STATE_LABEL,
  WEEKDAY_OPTIONS,
  buildAxisItems,
  buildNowPhase,
  buildSummary,
  emptyStateKind,
  fromMinutes,
  headNote,
  lessonTip,
  liveNoticeText,
  missingClassIslandKind,
  nodeText,
  progressPercent,
  sourceBadgeText,
  subjectName,
  toMinutes,
  weekdayLabel,
  weekdayOverlap,
} = logic;

/** 造一节课 */
function lesson(over) {
  return {
    id: 'l1',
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

/** 造一份课表快照 */
function schedule(over) {
  return {
    enabled: true,
    today: [],
    states: [],
    currentIndex: 0,
    next: null,
    minutesToNext: null,
    phase: 'disconnected',
    progress: null,
    ...over,
  };
}

test('摘要：今天一节都没有时 currentText 为空（不与空态卡片的「今天没有课」打架）', () => {
  const s = buildSummary(schedule({ today: [], phase: 'after-school' }));
  assert.equal(s.currentText, '', '今天没课时摘要必须留空');
  assert.equal(s.nextText, '');
});

test('摘要：正在讲 → 「现在第 N 节 · 科目」', () => {
  const s = buildSummary(
    schedule({
      today: [lesson({ index: 1, subject: 'physics' }), lesson({ id: 'l2', index: 2 })],
      states: ['done', 'current'],
      currentIndex: 2,
      phase: 'on-class',
    }),
  );
  assert.equal(s.currentText, '现在第 2 节 · 数学');
});

test('摘要：currentIndex 对不上 index 时回落到同位置的节次', () => {
  const s = buildSummary(
    schedule({
      today: [lesson({ index: 1 }), lesson({ id: 'l2', index: 5, subject: 'chinese' })],
      states: ['done', 'current'],
      currentIndex: 2, // 没有任何一节的 index 是 2
      phase: 'on-class',
    }),
  );
  assert.equal(s.currentText, '现在第 5 节 · 语文', '应回落到列表里的第 2 个元素');
});

test('摘要：课间 / 放学 / 不在上课时段，三种文案各一句', () => {
  const today = [lesson({ index: 1 })];
  assert.equal(
    buildSummary(schedule({ today, phase: 'breaking' })).currentText,
    '现在是课间',
  );
  assert.equal(
    buildSummary(schedule({ today, phase: 'after-school' })).currentText,
    '今天的课上完了',
  );
  assert.equal(
    buildSummary(schedule({ today, phase: 'on-class' })).currentText,
    '当前不在上课时段',
  );
});

test('摘要：下节课带倒计时与不带倒计时两种写法', () => {
  const next = lesson({ id: 'n', index: 3, start: '10:05', subject: 'chemistry' });
  const withTail = buildSummary(schedule({ next, minutesToNext: 12 }));
  assert.equal(withTail.nextText, '下节 10:05 化学（还有 12 分钟）');
  const noTail = buildSummary(schedule({ next, minutesToNext: null }));
  assert.equal(noTail.nextText, '下节 10:05 化学');
});

test('科目名：有标准科目走标准标签，有原始名走原始名，都没有才是「自习」', () => {
  assert.equal(subjectName(lesson({ subject: 'physics' })), '物理');
  assert.equal(subjectName(lesson({ subject: null, subjectName: '通用技术' })), '通用技术');
  assert.equal(subjectName(lesson({ subject: null, subjectName: '  ' })), '自习');
  assert.equal(subjectName(lesson({ subject: null })), '自习');
});

test('星期标签与重叠判定：-1（每天）与任何一天都算撞上', () => {
  assert.equal(weekdayLabel(-1), '每天');
  assert.equal(weekdayLabel(1), '周一');
  assert.equal(weekdayLabel(0), '周日');
  assert.equal(weekdayLabel(6), '周六');
  assert.equal(weekdayLabel(99), '每天', '越界值回退成「每天」');
  assert.equal(weekdayOverlap(-1, 3), true);
  assert.equal(weekdayOverlap(1, 1), true);
  assert.equal(weekdayOverlap(1, 2), false);
});

test('时间轴节点：状态来自 states，缺省为 upcoming', () => {
  const axis = buildAxisItems(
    schedule({
      today: [lesson({ id: 'a' }), lesson({ id: 'b', index: 2, start: '09:00', end: '09:40' })],
      states: ['current'],
    }),
  );
  assert.equal(axis.length, 2);
  assert.equal(axis[0].state, 'current');
  assert.equal(axis[1].state, 'upcoming', 'states 缺位时按未上处理');
});

test('时间轴节点：宽度按该节时长占全天跨度的比例分配', () => {
  const axis = buildAxisItems(
    schedule({
      today: [
        lesson({ id: 'a', start: '08:00', end: '08:45' }), // 45 分钟
        lesson({ id: 'b', index: 2, start: '08:55', end: '09:35' }), // 40 分钟
      ],
    }),
  );
  // 全天跨度 = 09:35 − 08:00 = 95 分钟
  assert.equal(axis[0].minutes, 45);
  assert.equal(axis[1].minutes, 40);
  assert.ok(Math.abs(axis[0].pct - (45 / 95) * 100) < 1e-9, `实际 ${axis[0].pct}`);
  assert.ok(Math.abs(axis[1].pct - (40 / 95) * 100) < 1e-9, `实际 ${axis[1].pct}`);
});

test('时间轴节点：跨零点的夜课时长按 40 分钟算，不是负数', () => {
  const axis = buildAxisItems(
    schedule({ today: [lesson({ start: '23:30', end: '00:10' })] }),
  );
  assert.equal(axis[0].minutes, 40, '夜课不能被算成 -1400 分钟');
});

test('时间轴节点：时间填不出来的节按等分兜底，权重至少 1 分钟', () => {
  const axis = buildAxisItems(
    schedule({
      today: [
        lesson({ id: 'a', start: '乱填', end: '乱填' }),
        lesson({ id: 'b', index: 2, start: '09:00', end: '09:40' }),
      ],
    }),
  );
  assert.equal(axis[0].minutes, 1);
  assert.ok(Math.abs(axis[0].pct - 50) < 1e-9, `等分应是 50，实际 ${axis[0].pct}`);
});

test('节点文字：宽显示「序号 科目」，中等只显示序号，窄只显示科目首字', () => {
  const l = lesson({ subject: 'physics' });
  assert.equal(nodeText(l, 20), '1 物理');
  assert.equal(nodeText(l, 14), '1 物理', '阈值 14 仍是完整文案');
  assert.equal(nodeText(l, 13.9), '1');
  assert.equal(nodeText(l, 7), '1');
  assert.equal(nodeText(l, 6.9), '物');
});

test('节点悬停提示：节次 / 时间 / 科目 / 班级 / 课题 / 星期 / 状态依次拼接', () => {
  const tip = lessonTip(
    lesson({ index: 2, start: '08:00', end: '08:45', subject: 'physics', className: '初二(3)班', topic: '浮力' }),
    'current',
  );
  assert.equal(tip, '第 2 节 · 08:00–08:45 · 物理 · 初二(3)班 · 《浮力》 · 周一 · 正在讲');
});

test('顶栏相位：没启用课表一律 idle', () => {
  assert.equal(buildNowPhase(false, 'on-class'), 'idle');
  assert.equal(buildNowPhase(true, 'on-class'), 'on-class');
  assert.equal(buildNowPhase(true, 'breaking'), 'breaking');
  assert.equal(buildNowPhase(true, 'after-school'), 'after-school');
  assert.equal(buildNowPhase(true, 'disconnected'), 'idle');
});

test('空态：没启用说「课表还没开启」，今天没课说「今天没有课」，有课则不空态', () => {
  assert.equal(emptyStateKind(false, 0), 'disabled');
  assert.equal(emptyStateKind(true, 0), 'no-lessons');
  assert.equal(emptyStateKind(true, 3), null);
  assert.equal(EMPTY_STATE_TEXT.disabled.title, '课表还没开启');
  assert.equal(EMPTY_STATE_TEXT['no-lessons'].title, '今天没有课');
});

test('空态文案：一律指向 ClassIsland，不再出现「添加一节」', () => {
  for (const kind of ['disabled', 'no-lessons']) {
    const text = EMPTY_STATE_TEXT[kind];
    assert.ok(text.sub.includes('ClassIsland'), `${kind} 的副文案要指向 ClassIsland`);
    assert.ok(!text.sub.includes('添加一节'), `${kind} 不能再引导老师去手录课表`);
    assert.ok(!text.sub.includes('录入'), `${kind} 不能再引导老师去手录课表`);
  }
});

test('顶栏「今天 N 节 / 未启用」', () => {
  assert.equal(headNote(false, 0), '未启用');
  assert.equal(headNote(true, 3), '今天 3 节');
});

test('V1.12 课表来源徽标：实时模式说清是从 ClassIsland 现读的，其余说「已导入的课表」', () => {
  assert.equal(sourceBadgeText('classisland'), '实时读取 ClassIsland');
  assert.equal(sourceBadgeText('imported'), '已导入的课表');
  assert.equal(sourceBadgeText(undefined), '已导入的课表', '老配置没有这个字段 → 徽标按已导入的课表');
});

test('V1.12 提示行：实时读取失败 / 今天被调课，各说一句人话；其余不打扰', () => {
  const base = { enabled: true, today: [], states: [], currentIndex: 0, next: null, minutesToNext: null, phase: 'after-school', progress: null };
  const failReason = '读不到 ClassIsland 课表，暂时用已导入的课表';
  assert.equal(liveNoticeText(base), '', '一切正常时不显示提示');
  assert.equal(liveNoticeText({ ...base, liveError: failReason }), failReason, '失败原因原样透出');
  assert.ok(liveNoticeText({ ...base, adjustedToday: true }).includes('调过'));
  // 失败优先于调课提示（失败时其实不知道有没有调课）
  assert.equal(
    liveNoticeText({ ...base, adjustedToday: true, liveError: failReason }),
    failReason,
    '两者同时成立时先说失败（那更要紧）',
  );
});

test('当前时间指示线：进度归一到 0–100%，没进度就不画线', () => {
  assert.equal(progressPercent(null), null);
  assert.equal(progressPercent(0.5), 50);
  assert.equal(progressPercent(2), 100, '超界要被夹住');
  assert.equal(progressPercent(-1), 0);
});

test('分钟换算：接受 24:00，超出当日末尾的时间折回 23:59', () => {
  assert.equal(toMinutes('08:00'), 480);
  assert.equal(toMinutes('24:00'), 1440);
  assert.equal(toMinutes('乱填'), -1);
  assert.equal(fromMinutes(480), '08:00');
  assert.equal(fromMinutes(1450), '23:59');
  assert.equal(fromMinutes(-5), '00:00');
});

test('未检测到 ClassIsland：没启用 / 读不到，两种情形都给引导态', () => {
  assert.equal(missingClassIslandKind(false, 3, true), 'not-enabled', '开关没开就先引导开开关');
  assert.equal(missingClassIslandKind(false, 0, null), 'not-enabled');
  assert.equal(missingClassIslandKind(true, 0, false), 'no-data', '作息读不到且今天没课');
});

test('未检测到 ClassIsland：读到了就不提示，今天有课也不提示，还在读也不提示', () => {
  assert.equal(
    missingClassIslandKind(true, 0, true),
    null,
    '作息读到了但今天没课 → 那是真的没课，交给「今天没有课」空态，不能说没检测到',
  );
  assert.equal(missingClassIslandKind(true, 5, true), null);
  assert.equal(
    missingClassIslandKind(true, 5, false),
    null,
    '作息没读到但今天有课（之前导入过）→ 正常展示，不算读不到',
  );
  assert.equal(
    missingClassIslandKind(true, 0, null),
    null,
    '还在读的时候不判定，否则每次打开设置页都会闪一下「未检测到」',
  );
});

test('引导文案：主文案固定，副文案说清「AiBAR 不存课表」并指向导入入口', () => {
  assert.equal(MISSING_CLASSISLAND_TITLE, '未检测到 ClassIsland');
  for (const kind of ['not-enabled', 'no-data']) {
    const text = MISSING_CLASSISLAND_TEXT[kind];
    assert.ok(text.includes('ClassIsland'), `${kind} 要点明 ClassIsland`);
    assert.ok(text.includes('导入课表'), `${kind} 要给出下一步（导入入口）`);
    assert.ok(!text.includes('添加一节'), `${kind} 不能再引导老师去手录课表`);
  }
  assert.ok(
    MISSING_CLASSISLAND_TEXT['not-enabled'].includes('启用课表'),
    '没启用时要顺带说开开关',
  );
});

test('常量：星期选项、状态标签', () => {
  assert.equal(WEEKDAY_OPTIONS.length, 8, '每天 + 周一…周六 + 周日');
  assert.equal(WEEKDAY_OPTIONS[0].label, '每天');
  assert.equal(WEEKDAY_OPTIONS[WEEKDAY_OPTIONS.length - 1].label, '周日');
  assert.equal(STATE_LABEL.done, '已讲');
  assert.equal(STATE_LABEL.current, '正在讲');
  assert.equal(STATE_LABEL.next, '待备');
  assert.equal(STATE_LABEL.upcoming, '未上');
});
