/**
 * fix3 回归：课前协议、课表兜底、课间判定、静默改写、球隐藏下改写。
 *
 * 用户这一轮的四句话：
 *  「课前没有弹出协议，课表读取成功但是显示没有找到？」
 *  「你是否把 课间休息 定义为 上课了？」
 *  「请在设置中加上『取消课前提醒』选项」
 *  「在设置中支持打开静默修改 PPT，在球隐藏状态下可以修改 PPT」
 *
 * 这个文件只做两件不会骗人的事：
 *  ① 纯函数单测（课表兜底 / 休息节识别 / 相位修正）；
 *  ② 静态接线断言（几个「造好没接上」的老坑：数据源、开关、静默分支、可见控件）。
 *
 * 运行：npm run build 后 node --test tests/fix3-preclass-rewrite.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, '..', rel), 'utf8');

const {
  deriveNextLessonFromState,
  isBreakLesson,
  correctBreakPhase,
} = require(path.join(here, '..', 'dist-electron', 'main', 'preclass-from-schedule.js'));

const lesson = (over = {}) => ({
  id: 'l1',
  index: 1,
  start: '08:00',
  end: '08:45',
  subject: 'math',
  subjectName: '数学',
  className: '初二(3)班',
  topic: '浮力',
  weekday: 1,
  ...over,
});

/* ============================================================ */
/* ① 纯函数：课表兜底                                            */
/* ============================================================ */

test('课表兜底：今日课表有下一节 → 给出分钟数、科目、节次', () => {
  const state = {
    enabled: true,
    today: [lesson({ start: '08:00', end: '08:45' }), lesson({ id: 'l2', index: 2, start: '09:00', end: '09:45', subject: 'physics', subjectName: '物理' })],
    currentIndex: 0,
    phase: 'breaking',
  };
  const r = deriveNextLessonFromState(state, new Date(2026, 10, 5, 8, 58, 0));
  assert.equal(r.minutesToClassStart, 2, '课前 2 分钟');
  assert.equal(r.subject, 'physics');
  assert.equal(r.lessonIndex, 2);
});

test('课表兜底：这正是「课表读成功却课前不弹」的修复点 —— 不依赖档案时间点', () => {
  // 只读课表状态，不传任何 ClassIsland 档案时间点；照样算得出来
  const state = { enabled: true, today: [lesson({ start: '10:00', subject: 'chinese', subjectName: '语文' })], currentIndex: 0, phase: 'breaking' };
  const r = deriveNextLessonFromState(state, new Date(2026, 10, 5, 9, 59, 30));
  assert.equal(r.minutesToClassStart, 1);
  assert.equal(r.subject, 'chinese');
});

test('课表兜底：跳过休息节，否则会弹出一个没有科目的课前协议', () => {
  const state = {
    enabled: true,
    today: [
      lesson({ id: 'b', index: 2, start: '08:50', end: '09:00', subject: null, subjectName: '课间休息' }),
      lesson({ id: 'c', index: 3, start: '09:00', end: '09:45', subject: 'english', subjectName: '英语' }),
    ],
    currentIndex: 0,
    phase: 'breaking',
  };
  const r = deriveNextLessonFromState(state, new Date(2026, 10, 5, 8, 48, 0));
  assert.equal(r.lessonIndex, 3);
  assert.equal(r.subject, 'english');
});

test('课表兜底：今天没有下一节 / 脏值 → 安全返回 null，不抛错', () => {
  assert.deepEqual(deriveNextLessonFromState(null), { minutesToClassStart: null, subject: null, lessonIndex: 0 });
  assert.deepEqual(deriveNextLessonFromState({ today: [] }), { minutesToClassStart: null, subject: null, lessonIndex: 0 });
  assert.deepEqual(deriveNextLessonFromState({ today: [null, { start: 'bad', subject: 3 }] }), {
    minutesToClassStart: null, subject: null, lessonIndex: 0,
  });
});

/* ============================================================ */
/* ② 纯函数：休息节识别（用户问「是否把课间休息定义为上课了」）   */
/* ============================================================ */

test('休息节：课间 / 大课间 / 午休 / 眼保健操 都算休息', () => {
  for (const name of ['课间', '大课间', '课间休息', '午休', '眼保健操', '广播操', '课外活动']) {
    assert.equal(isBreakLesson(lesson({ subject: null, subjectName: name })), true, name);
  }
});

test('休息节：自习 / 班会 / 体育 / 名字为空 都不算休息（不能误伤正课）', () => {
  for (const name of ['自习', '班会', '体育', '通用技术', '']) {
    assert.equal(isBreakLesson(lesson({ subject: null, subjectName: name })), false, name || '(空)');
  }
  assert.equal(isBreakLesson(lesson({ subject: 'math', subjectName: '数学' })), false);
  assert.equal(isBreakLesson(null), false);
  // 只有 subject===null 不足以判休息
  assert.equal(isBreakLesson({ subject: null }), false);
});

test('相位修正：正在讲的那一节是休息节 → on-class 修正为 breaking', () => {
  const state = {
    phase: 'on-class',
    currentIndex: 2,
    today: [lesson({ index: 1 }), lesson({ index: 2, subject: null, subjectName: '大课间' })],
  };
  assert.equal(correctBreakPhase(state).phase, 'breaking');
  // 正课不动
  const normal = { phase: 'on-class', currentIndex: 1, today: [lesson({ index: 1 })] };
  assert.equal(correctBreakPhase(normal).phase, 'on-class');
});

/* ============================================================ */
/* ③ 静态接线：课前链路真的换了数据源                            */
/* ============================================================ */

test('接线：ipc.ts 的 readLessonStart 改为「课表优先、档案兜底」', () => {
  const src = read('src/main/ipc.ts');
  assert.match(src, /from '\.\/preclass-from-schedule'/, '必须导入课表兜底模块');
  const fn = src.slice(src.indexOf('const readLessonStart'), src.indexOf('const readLessonStart') + 1800);
  assert.match(fn, /deriveNextLessonFromState\(schedule\?\.getState\(\)/, '① 先读今日课表');
  assert.match(fn, /return \{ \.\.\.fromSchedule, scheduleHasNext: true \}/, '② 课表有值就直接用，并标记「课表明确给出了下一节」');
  assert.match(fn, /resolveClassStart\(timePointCache\.points/, '③ 课表没数据才回落档案时间点');
});

test('fix4b 接线：课前科目以课表「下一节」为准，不拿上一节主科顶替', () => {
  const src = read('src/main/ipc.ts');
  assert.match(src, /scheduleHasNext: boolean;/, '「课表是否明确给出下一节」必须单独建模');
  assert.match(src, /return \{ \.\.\.fromSchedule, scheduleHasNext: true \}/, '课表命中 → true');
  assert.match(src, /scheduleHasNext: false,/, '档案兜底 → false');
  assert.match(src, /const scheduleKnowsNext = preEnabled && startInfo\.scheduleHasNext === true;/);
  assert.match(
    src,
    /const askSubject = scheduleKnowsNext\s*\?\s*startInfo\.subject\s*:\s*\(startInfo\.subject \?\? status\.subject\);/,
    '课表说下一节非主科（subject=null）时必须如实传 null，不许用 status.subject 顶替',
  );
  assert.match(src, /subject: askSubject,/);
  assert.doesNotMatch(
    src,
    /const askSubject = preEnabled \? \(startInfo\.subject \?\? status\.subject\) : status\.subject/,
    '旧的 nullish 兜底会让「下一节自习」被上一节主科顶替，等于绕过主科闸门，不能回潮',
  );
});

test('fix4b 纯函数：课表给出「下一节自习」时 subject 为 null（应不弹，不应兜底成主科）', () => {
  const state = {
    today: [
      { id: 'l1', index: 1, start: '08:00', end: '08:45', subject: 'math', subjectName: '数学' },
      { id: 'l2', index: 2, start: '08:55', end: '09:40', subject: null, subjectName: '自习' },
    ],
    phase: 'breaking',
    currentIndex: 1,
  };
  const r = deriveNextLessonFromState(state, new Date(2026, 10, 4, 8, 53, 0));
  assert.equal(r.minutesToClassStart, 2);
  assert.equal(r.lessonIndex, 2);
  assert.equal(r.subject, null, '自习不是主科，必须为 null，让许可闸门如实不弹');
});

test('fix4 接线：许可判定与界面共用统一相位，不再各读各的 status.phase', () => {
  const src = read('src/main/ipc.ts');
  assert.match(src, /resolveUnifiedPhase\(\{/, '课堂状态单一真源必须真的被调用，不能只写模块');
  assert.match(src, /phase: unified\.phase,/, '许可闸门要读统一相位');
  assert.match(
    src,
    /isNowInOfficialBreak\(readOfficialBreakIntervals\(store\)/,
    '官方 TimeType=1 课间区间必须真的参与相位判定',
  );
  assert.match(src, /classroomConnectionLabel\(\{/, '不矛盾的连接状态措辞要接进运行时日志');
});

test('接线：导入课表成功时把命中的 ClassIsland 目录一起存下来', () => {
  const src = read('src/main/ipc.ts');
  const handler = src.slice(src.indexOf('IPC.CLASSISLAND_IMPORT_SCHEDULE'), src.indexOf('IPC.CLASSISLAND_IMPORT_SCHEDULE') + 2200);
  assert.match(handler, /classIslandDirPath: res\.dir/, '否则探测卡下次又报「未找到」');
});

test('接线：schedule-service 的 phase 不再把休息节判成上课', () => {
  const src = read('src/main/schedule-service.ts');
  assert.match(src, /from '\.\/preclass-from-schedule'/);
  assert.match(src, /const onBreak = currentIndex > 0 && isBreakLesson\(currentLesson\)/);
  assert.match(src, /if \(onBreak\) phase = 'breaking'/);
  assert.match(src, /!isBreakLesson\(tail\)/, '夜课尾巴同样不能把休息节判上课');
});

/* ============================================================ */
/* ④ 静态接线：静默改写 / 球隐藏 / 安全底线                      */
/* ============================================================ */

test('接线：静默改写跳过确认弹窗，但备份/令牌/回读/回执一条不减', () => {
  const src = read('src/main/ipc.ts');
  assert.match(src, /const silent = rewriteCfg\?\.silent === true/);
  const fn = src.slice(src.indexOf('async function handleRewritePpt'), src.indexOf('async function handleRewritePpt') + 12000);
  assert.match(fn, /if \(!silent\) \{[\s\S]*?dialog\.showMessageBox/, '非静默仍逐次确认');
  assert.match(fn, /静默改写：跳过确认弹窗/, '静默分支要有可追溯日志');
  assert.match(fn, /fs\.promises\.copyFile\(file, backup\)/, '备份照旧');
  assert.match(fn, /issueWriteToken\(/, '一次性令牌照旧');
  assert.match(fn, /runPptRewrite\(\{[\s\S]*?buf: await fs\.promises\.readFile\(file\)/, '回读照旧');
  assert.match(fn, /writeReceipt\(/, '回执照旧');
});

test('接线：球隐藏开关读真实窗口可见性，不猜状态标志', () => {
  const src = read('src/main/ipc.ts');
  assert.match(src, /rewriteCfg\?\.allowWhenBallHidden === false/);
  assert.match(src, /const ball = windows\.getBall\(\)/);
  assert.match(src, /!ball \|\| !ball\.isVisible\(\)/);
  assert.match(src, /title: '悬浮球隐藏时已禁用改写'/);
});

test('接线：托盘菜单是球隐藏时的改写入口，文案不再写死「逐次确认」', () => {
  const src = read('src/main/ipc.ts');
  assert.match(src, /label: '改写课件里的答案（本地）'/);
  assert.doesNotMatch(src, /改写课件里的答案（本地、逐次确认）/);
  assert.match(src, /cmd: 'rewrite-ppt'/);
});

test('默认值安全：静默默认关、球隐藏下可改写默认开', () => {
  const store = read('src/main/store.ts');
  assert.match(store, /silent: false/);
  assert.match(store, /allowWhenBallHidden: true/);
  const migrate = read('src/shared/settings-migrate.ts');
  assert.match(migrate, /silent: src\.silent === true/);
  assert.match(migrate, /allowWhenBallHidden: src\.allowWhenBallHidden !== false/);
  const types = read('src/shared/types.ts');
  assert.match(types, /silent\?: boolean/);
  assert.match(types, /allowWhenBallHidden\?: boolean/);
});

/* ============================================================ */
/* ⑤ 静态接线：新控件真的画出来并登记（不重演「代码在、入口不可达」） */
/* ============================================================ */

test('接线：设置页有「取消课前提醒」开关且真绑定 preclassConsent.enabled', () => {
  const ui = read('src/renderer/components/settings/ClassIslandGroup.tsx');
  assert.match(ui, /settingId="preclassConsent\.enabled"/);
  assert.match(ui, /preclassConsent:\s*\{[\s\S]*?enabled: v/);
  assert.match(ui, /checked=\{s\.preclassConsent\?\.enabled !== false\}/);
});

test('接线：课件分组有两个新开关，且写盘前文案随静默设置变化', () => {
  const ui = read('src/renderer/components/settings/CoursewareGroup.tsx');
  assert.match(ui, /settingId="pptRewrite\.silent"/);
  assert.match(ui, /settingId="pptRewrite\.allowWhenBallHidden"/);
  assert.match(ui, /silent\s*\?\s*'静默改写已开启/, '上屏文案不能写死「逐次确认」');
  assert.match(ui, /PowerPoint 正在全屏放映时会独占锁定/, '「实时修改」的技术边界要如实写在页面上');
});

test('接线：四个新控件都登记进 registry 与 ui-inventory（可见性三方对账）', () => {
  const reg = read('src/renderer/components/settings/registry.ts');
  const inv = read('docs/ui-inventory.json');
  for (const id of ['pptRewrite.silent', 'pptRewrite.allowWhenBallHidden', 'pptRewrite.realtime', 'preclassConsent.enabled']) {
    assert.ok(reg.includes(`id: '${id}'`), `registry 缺 ${id}`);
    assert.ok(inv.includes(`"id": "${id}"`), `ui-inventory 缺 ${id}`);
  }
});
