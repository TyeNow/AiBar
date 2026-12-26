/**
 * 主进程「读 ClassIsland 作息」的单测。
 *
 * 这是课表时间口径的地基：`extractTeachingTimePoints` 把 TimeLayout 的「上课」时间点读成骨架。
 * 读歪一个时间点，铺出来整周课表的时间全歪（老师要逐节改 35 行）；
 * 把「课间」当成「上课」读进来，就会铺出一堆 10 分钟的空节。
 *
 * 【V1.10 口径变更】作息读取不再对外暴露 IPC 通道，改由主进程内部直接调用（许可协议要用下课
 * 时间点算「距下课还有几分钟」），所以这里测的函数签名一字未动，只是调用方换了。
 * 原先同文件里的「视觉模型回包解析」用例随截图识别能力一并删除——AiBAR 不再自建课表。
 *
 * 跑的是真实编译产物 dist-electron/main/schedule-service.js。
 * 运行：npm run build 后执行  node --test tests/schedule-timelayout.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const svc = require(path.join(here, '..', 'dist-electron', 'main', 'schedule-service.js'));

const { extractTeachingTimePoints } = svc;

const LAYOUT_MAIN = '11111111-1111-1111-1111-111111111111';
const LAYOUT_SPARE = '22222222-2222-2222-2222-222222222222';
const SUBJECT_PHYSICS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

/**
 * 一份「像 ClassIsland 真实档案」的最小 JSON：
 * - TimeLayouts 两份（含一个 Name，用来验证回执里点出作息名）；
 * - Layouts 里混着「上课」(TimeType 0) 与「课间」(TimeType 1)；
 * - 第一条上课时间点带 DefaultClassId 指向「物理」；
 * - 还有一条时间填反的（10:00→09:50），必须被丢弃；
 * - ClassPlans 绑定主作息，用于「自动挑哪一份时间表」。
 */
function makeProfile(overrides = {}) {
  return JSON.stringify({
    Name: '高二(1)班',
    TimeLayouts: {
      [LAYOUT_MAIN]: {
        Name: '秋季作息',
        Layouts: [
          { StartTime: '08:00:00', EndTime: '08:45:00', TimeType: 0, DefaultClassId: SUBJECT_PHYSICS },
          { StartTime: '08:45:00', EndTime: '08:55:00', TimeType: 1 },
          { StartTime: '08:55:00', EndTime: '09:40:00', TimeType: 0 },
          { StartTime: '10:00:00', EndTime: '09:50:00', TimeType: 0 },
        ],
      },
      [LAYOUT_SPARE]: {
        Name: '备用作息',
        Layouts: [{ StartTime: '13:00:00', EndTime: '13:40:00', TimeType: 0 }],
      },
    },
    Subjects: {
      [SUBJECT_PHYSICS]: { Name: '物理' },
    },
    ClassPlans: {
      'plan-mon': {
        Name: '周一',
        TimeLayoutId: LAYOUT_MAIN,
        IsEnabled: true,
        IsOverlay: false,
      },
    },
    ...overrides,
  });
}

/* ============================================================
 * 一、TimeLayout → 上课时间点
 * ============================================================ */

test('TimeLayout：只收 TimeType==0 的「上课」时间点，课间与填反的时间点都不收', () => {
  const made = extractTeachingTimePoints(makeProfile());
  assert.equal(made.ok, true, made.reason);
  assert.equal(made.layoutName, '秋季作息', '回执里要点出用的是哪份作息');
  assert.deepEqual(
    made.points.map((p) => `${p.start}-${p.end}`),
    ['08:00-08:45', '08:55-09:40'],
    '课间 08:45–08:55 不进骨架；10:00→09:50 填反的丢弃',
  );
  assert.deepEqual(
    made.points.map((p) => p.index),
    [1, 2],
    'index 是「第几节」，1 起连续',
  );
  assert.ok(made.reason.includes('2 个上课时间点'), made.reason);
});

test('TimeLayout：时间点带 DefaultClassId 的预填科目（GUID → Subjects 表 → SubjectKey）', () => {
  const made = extractTeachingTimePoints(makeProfile());
  assert.equal(made.points[0].subject, 'physics', 'DefaultClassId 指向「物理」要预填成 physics');
  assert.equal(made.points[0].subjectName, '', '认得出标准科目就不用再给原名');
  assert.equal(made.points[1].subject, null, '没带 DefaultClassId 的留空，老师手填');
});

test('TimeLayout：DefaultClassId 认成非标准科目时保留原名（不硬塞成「自习」）', () => {
  const text = makeProfile({
    Subjects: { [SUBJECT_PHYSICS]: { Name: '通用技术' } },
  });
  const made = extractTeachingTimePoints(text);
  assert.equal(made.points[0].subject, null);
  assert.equal(made.points[0].subjectName, '通用技术');
});

test('TimeLayout：默认挑「启用且非临时层」的课表绑定的那份时间表', () => {
  const made = extractTeachingTimePoints(makeProfile());
  assert.equal(made.layoutName, '秋季作息');
});

test('TimeLayout：可以显式指定要哪一份时间表（preferredLayoutId）', () => {
  const made = extractTeachingTimePoints(makeProfile(), LAYOUT_SPARE);
  assert.equal(made.ok, true);
  assert.equal(made.layoutName, '备用作息');
  assert.deepEqual(
    made.points.map((p) => `${p.start}-${p.end}`),
    ['13:00-13:40'],
  );
});

test('TimeLayout：跨零点的夜课（23:30→00:10）算合法一节，结束按当日写法折回 00:10', () => {
  const text = makeProfile({
    TimeLayouts: {
      [LAYOUT_MAIN]: {
        Name: '晚自习作息',
        Layouts: [{ StartTime: '23:30:00', EndTime: '00:10:00', TimeType: 0 }],
      },
    },
  });
  const made = extractTeachingTimePoints(text);
  assert.equal(made.ok, true);
  assert.equal(made.points.length, 1);
  assert.equal(made.points[0].start, '23:30');
  assert.equal(made.points[0].end, '00:10');
});

test('TimeLayout：时间点乱序时按开始时间排序后重编号（骨架上墙要按时间读）', () => {
  const text = makeProfile({
    TimeLayouts: {
      [LAYOUT_MAIN]: {
        Name: '乱序作息',
        Layouts: [
          { StartTime: '14:00:00', EndTime: '14:45:00', TimeType: 0 },
          { StartTime: '08:00:00', EndTime: '08:45:00', TimeType: 0 },
        ],
      },
    },
  });
  const made = extractTeachingTimePoints(text);
  assert.deepEqual(
    made.points.map((p) => `${p.index}:${p.start}`),
    ['1:08:00', '2:14:00'],
  );
});

/* ============================================================
 * 二、读不到时的人话（回退到手填作息的入口）
 * ============================================================ */

test('读不到：JSON 坏掉 → ok:false + 人话，不抛异常', () => {
  const made = extractTeachingTimePoints('这不是 JSON');
  assert.equal(made.ok, false);
  assert.deepEqual(made.points, []);
  assert.ok(made.reason.includes('JSON'), made.reason);
});

test('读不到：档案里没有 TimeLayouts → 明确说「没有时间表」', () => {
  const made = extractTeachingTimePoints(JSON.stringify({ Name: '空档案' }));
  assert.equal(made.ok, false);
  assert.ok(made.reason.includes('没有时间表'), made.reason);
});

test('读不到：时间表里只有课间、没有「上课」时段 → 说出是哪份时间表', () => {
  const text = makeProfile({
    TimeLayouts: {
      [LAYOUT_MAIN]: {
        Name: '只有课间',
        Layouts: [{ StartTime: '08:00:00', EndTime: '08:10:00', TimeType: 1 }],
      },
    },
    ClassPlans: {},
  });
  const made = extractTeachingTimePoints(text);
  assert.equal(made.ok, false);
  assert.equal(made.layoutName, '只有课间');
  assert.ok(made.reason.includes('只有课间'), made.reason);
  assert.ok(made.reason.includes('上课'), made.reason);
});

test('读不到：空文本 / 数组根节点都被挡住', () => {
  assert.equal(extractTeachingTimePoints('').ok, false);
  assert.equal(extractTeachingTimePoints('[]').ok, false);
});
