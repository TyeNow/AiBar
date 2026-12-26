/**
 * fix4 回归：按 ClassIsland 官方开发文档收口课堂状态 + 本轮 11 条实机反馈的**静态接线**断言。
 *
 * 为什么静态接线和纯逻辑各占一半：这个项目反复出现过「纯函数全绿但生产链路零引用」
 * （routeAction / probeNow / buildReceipt / correctBreakPhase 都踩过）。所以每修一处都同时
 * 钉住「逻辑对」和「真的接上了」两件事，缺一不算修好。
 *
 * 官方文档依据写在 src/main/classroom-state.ts 顶部，这里也钉一条防回潮断言。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
const nodeRequire = createRequire(import.meta.url);
const cs = nodeRequire(path.join(root, 'dist-electron', 'main', 'classroom-state.js'));
const ss = nodeRequire(path.join(root, 'dist-electron', 'main', 'schedule-service.js'));

/* ============================================================ */
/* 一、官方 TimeState / TimeType 语义（纯函数）                    */
/* ============================================================ */

test('官方 TimeState 枚举值与开发文档一致', () => {
  assert.deepEqual(
    { ...cs.CI_TIME_STATE },
    { None: 0, OnClass: 1, PrepareOnClass: 2, Breaking: 3, AfterSchool: 4 },
  );
  assert.deepEqual(
    { ...cs.CI_TIME_TYPE },
    { Class: 0, Breaking: 1, Divider: 2, Action: 3 },
  );
});

test('TimeType=1 是课间的铁证，哪怕名字像正课', () => {
  assert.equal(cs.isOfficialBreak({ timeType: 1, subjectName: '语文' }), true);
  assert.equal(cs.isOfficialBreak({ timeType: '1' }), true);
  assert.equal(cs.isOfficialBreak({ timeState: cs.CI_TIME_STATE.Breaking }), true);
});

test('TimeType=0 是正课的铁证，名字带「大课间」也不误判', () => {
  // fix3 纯关键词实现在这里会误伤；官方类型优先才是对的
  assert.equal(cs.isOfficialBreak({ timeType: 0, subjectName: '大课间' }), false);
});

test('没有官方类型时才回落到 BreakName / subjectName 关键词', () => {
  assert.equal(cs.isOfficialBreak({ breakName: '大课间' }), true);
  assert.equal(cs.isOfficialBreak({ subjectName: '午休' }), true);
  assert.equal(cs.isOfficialBreak({ subjectName: '班会' }), false, '自习/班会不能被误判成休息');
  assert.equal(cs.isOfficialBreak({ subject: null }), false);
  assert.equal(cs.isOfficialBreak(null), false);
});

test('TimeState → phase 唯一映射表', () => {
  assert.equal(cs.mapTimeStateToPhase(1), 'on-class');
  assert.equal(cs.mapTimeStateToPhase(3), 'breaking');
  assert.equal(cs.mapTimeStateToPhase(2), 'breaking'); // PrepareOnClass 归课间
  assert.equal(cs.mapTimeStateToPhase(4), 'after-school');
  assert.equal(cs.mapTimeStateToPhase(0), 'disconnected');
  assert.equal(cs.mapTimeStateToPhase(99), null);
});

test('便携版 disconnected 不再抢在课表前面（修「上下课逻辑混乱」）', () => {
  const r = cs.resolveUnifiedPhase({
    classIslandPhase: 'disconnected',
    schedulePhase: 'on-class',
  });
  assert.equal(r.phase, 'on-class');
  assert.equal(r.source, 'schedule');
});

test('官方课间区间优先级高于课表猜测', () => {
  const r = cs.resolveUnifiedPhase({
    classIslandPhase: 'on-class',
    schedulePhase: 'on-class',
    inOfficialBreak: true,
  });
  assert.equal(r.phase, 'breaking');
  assert.equal(r.source, 'official-break');
});

test('官方 TimeState 优先级最高', () => {
  const r = cs.resolveUnifiedPhase({ timeState: 3, classIslandPhase: 'on-class' });
  assert.equal(r.phase, 'breaking');
  assert.equal(r.source, 'time-state');
});

test('设置页连接状态措辞不再自相矛盾', () => {
  const onlyFile = cs.classroomConnectionLabel({ programRunning: false, scheduleLoaded: true });
  assert.equal(onlyFile.connected, true, '课表档案读到了就该算可用');
  assert.match(onlyFile.title, /课表档案已读取/);
  assert.match(onlyFile.detail, /便携版/);
  assert.doesNotMatch(onlyFile.title, /^未连接/);

  const neither = cs.classroomConnectionLabel({ programRunning: false, scheduleLoaded: false });
  assert.equal(neither.connected, false);
  assert.match(neither.detail, /手动指定/);
});

test('isNowInOfficialBreak 按官方区间判定当前时刻', () => {
  const intervals = [{ start: '09:40', end: '10:00', breakName: '大课间' }];
  assert.equal(ss.isNowInOfficialBreak(intervals, new Date(2026, 10, 4, 9, 50)), true);
  assert.equal(ss.isNowInOfficialBreak(intervals, new Date(2026, 10, 4, 10, 0)), false);
  assert.equal(ss.isNowInOfficialBreak([], new Date(2026, 10, 4, 9, 50)), false);
});

/* ============================================================ */
/* 二、真实接线（防止「造好没接上」）                              */
/* ============================================================ */

test('接线：官方文档依据写在 classroom-state.ts 里，不许退化回自己猜', () => {
  const src = read('src/main/classroom-state.ts');
  assert.match(src, /docs-v1\.classisland\.tech\/dev\/lessons-service\.html/);
  assert.match(src, /api\.docs\.classisland\.tech\/api\/ClassIsland\.Shared\.Enums\.TimeState\.html/);
  assert.match(src, /api\.docs\.classisland\.tech\/api\/ClassIsland\.Shared\.Models\.Profile\.TimeLayoutItem\.html/);
  assert.match(src, /IPublicLessonsService|ClassIsland\.IPC\.v2\.Server/);
});

test('接线：archive 解析真的保留了官方 TimeType=1 课间区间', () => {
  const src = read('src/main/schedule-service.ts');
  assert.match(src, /breakIntervals:\s*OfficialBreakInterval\[\]/);
  assert.match(src, /if \(itemType === 1\)/, 'TimeType=1 分支必须真的解析');
  assert.match(src, /export function isNowInOfficialBreak/);
});

test('接线：休息节判定真的改用官方判据（不再自己维护关键词表）', () => {
  const src = read('src/main/preclass-from-schedule.ts');
  assert.match(src, /import \{ isOfficialBreak \} from '\.\/classroom-state'/);
  assert.match(src, /return isOfficialBreak\(\{/);
  assert.doesNotMatch(src, /BREAK_KEYWORDS/, '关键词表只允许留在 classroom-state 一处');
});

test('接线：ipc.ts 课堂相位走单一真源，且官方课间真的参与', () => {
  const src = read('src/main/ipc.ts');
  assert.match(src, /resolveUnifiedPhase\(\{/, '单一真源必须被调用');
  assert.match(src, /phase: unified\.phase,/, '许可闸门读统一相位');
  assert.match(src, /isNowInOfficialBreak\(readOfficialBreakIntervals\(store\)/);
  assert.match(src, /classroomConnectionLabel\(\{/);
});

test('接线：点球发 ball-tap（语义命令），由主进程按实时主动模式分流', () => {
  const ball = read('src/renderer/components/Ball.tsx');
  for (const fn of ['function onBallClick(', 'function emitTap(']) {
    const start = ball.indexOf(fn);
    assert.ok(start > 0, `找不到 ${fn}`);
    const body = ball.slice(start, start + 1400);
    // 只查真实代码行：注释里写「不是 show-live」是说明，不该算成残留
    const code = body
      .split('\n')
      .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
      .join('\n');
    assert.match(code, /cmd: 'ball-tap'/, `${fn} 必须发 ball-tap，让主进程按主动模式分流`);
    // Valpha-fix11：点球不再固定开实验台，也不再自己猜该弹实况窗 —— 判定只有主进程那一份
    assert.doesNotMatch(code, /cmd: 'open-lab'/, `${fn} 不能再无条件开实验台`);
    assert.doesNotMatch(code, /cmd: 'show-live'/, `${fn} 不能自己判成实况窗（会与主进程抢真源）`);
  }
  assert.doesNotMatch(ball, /from '\.\/DiagramPanel'/, '球窗不能再挂 420px 的 SVG 浮层');
  assert.doesNotMatch(ball, /IPC\.DIAGRAM_READY/, '球窗不能再等一个永远不会来的回推，否则卡在「图解中…」');
  const badge = read('src/shared/ball-badge.ts');
  assert.doesNotMatch(
    badge.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n'),
    /待命/,
    '「待命」入口必须消失',
  );
});

test('接线：主进程点球分流按实时主动模式 + 当场检测，且不再偷改 activeMode 开关', () => {
  const src = read('src/main/ipc.ts');
  // Valpha-fix11 反向决策：点球不再顺手打开主动模式（老师原话：非主动模式点球应弹实况窗）
  assert.doesNotMatch(src, /已自动开启主动模式/, '点球不能再偷偷把主动模式打开');
  assert.doesNotMatch(
    src.slice(src.indexOf('async function handleOpenLab'), src.indexOf('async function runAiScene')),
    /updateSettings\(\{ activeMode: true \}\)/,
    '打开实验台不等于打开教学模式：显式入口也不该改全局开关',
  );
  // 分流点必须有：正在讲课（含 PPT 正在放映）→ 实验台；否则 → 实况窗
  assert.match(src, /case 'ball-tap':/);
  // fix16：判据从 `active || demoDetected` 收紧成「认证程序 + 在上课」，
  // 调试模式独立判断（只认程序）。四个现场事实都要传给单一真源。
  assert.match(src, /programDetectedForTap\(\{/, '必须先按当前模式判定「认证程序」');
  assert.match(src, /activeModeOn: s\.activeMode === true/, '总开关要传给判据');
  assert.match(src, /debugMode: debugOn/, '调试模式要独立传给判据');
  assert.match(src, /inClass,/, '「在上课」要传给判据');
  assert.match(src, /programDetected,/, '「认证程序」要传给判据');
  assert.match(
    src,
    /await deps\.detector\.sampleNow\(\)/,
    'fix13：点球必须现采一次即时检测（一次性窗口枚举），不能读带 6s 去抖的轮询缓存',
  );
  assert.match(src, /=== 'live'[\s\S]{0,120}windows\.showLive\(\)/);
  assert.doesNotMatch(src, /仅在理科主动模式下可用/, '旧拒绝文案不能回潮');
});

test('接线：会话创建有主进程防抖 + 渲染层冷却（双保险）', () => {
  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /SESSION_CREATE_COOLDOWN_MS = 2000/);
  assert.match(ipc, /function guardedCreateSession/);
  assert.match(ipc, /return store\.getOrCreateSession\(\)/, '冷却期内必须走幂等');
  const ball = read('src/renderer/components/Ball.tsx');
  assert.match(ball, /SHAKE_COOLDOWN_MS = 2000/);
  assert.match(ball, /lastShakeAtRef\.current/);
});

test('接线：图解模型有独立 API Key / 地址 / 模型，且真的走 diagram 模态', () => {
  const types = read('src/shared/types.ts');
  assert.match(types, /diagramApi:\s*\{\s*baseUrl: string; apiKey: string; model: string\s*\}/);
  const store = read('src/main/store.ts');
  assert.match(store, /diagramApi:\s*\{\s*baseUrl: '', apiKey: '', model: ''\s*\}/);
  assert.match(store, /merged\.diagramApi =/, '老配置缺字段要做对象内合并');
  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /'chat' \| 'vision' \| 'diagram' \| 'imagegen'/);
  assert.match(ai, /const cfg = this\.configFor\(modality, model\)/);
  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /\n\s*'diagram',\n/, '图解链路必须显式传 diagram 模态');
  const model = read('src/renderer/components/settings/ModelGroup.tsx');
  assert.match(model, /modality="diagram"/);
  assert.match(model, /data-setting-id="model\.diagramApi"/);
  assert.match(model, /s\.diagramApi/);
});

test('接线：实况窗显示在任务栏，且作用对象不是球', () => {
  const types = read('src/shared/types.ts');
  assert.match(types, /liveShowInTaskbar: boolean/);
  const general = read('src/renderer/components/settings/GeneralGroup.tsx');
  assert.match(general, /settingId="general\.liveShowInTaskbar"/);
  assert.match(general, /实况窗/);
  const windows = read('src/main/windows.ts');
  /*
   * fix8：lab 成了 PPT 边栏（无边框浮层、点球随时唤出），不再恒进任务栏。
   * 这条测试的**原意**没变 —— `liveShowInTaskbar` 只能作用于 live，其余窗口一律不受它影响。
   */
  assert.match(
    windows,
    /skipTaskbar:\s*role === 'lab' \? true : role === 'live' \? this\.store\.getSettings\(\)\.liveShowInTaskbar === false : true/,
    '开关只能作用于 live；lab 是边栏，不进任务栏',
  );
  assert.match(windows, /setSkipTaskbar\(/, '设置变更要即时生效，不能只重启才管用');
});

test('Vbeta：实况窗删掉「课堂」chip，教学面板改从命令面板「课堂纪要」直达', () => {
  const src = read('src/renderer/components/LiveWindow.tsx');
  assert.ok(!src.includes('data-live-class-action="open-teaching"'), '课堂 chip 必须删掉');
  assert.doesNotMatch(src, /onClassAction|runClassAction/, 'class-action 死链路要清干净');
  assert.match(src, /<TeachingPanel onClose=\{closePanel\} \/>/, '教学面板本体保留，需要时仍打得出');
  assert.doesNotMatch(src, /activePanel === 'teaching'/, '教学面板不再占 activePanel 互斥位');

  const store = read('src/renderer/stores/ui-store.ts');
  assert.doesNotMatch(store, /'teaching'/, 'ui-store 不该残留 teaching 面板类型');

  const logic = read('src/renderer/features/command-palette/logic.ts');
  assert.match(logic, /id: 'class-minutes'/);
  assert.match(logic, /label: '课堂纪要'/);
  assert.match(logic, /课后|本节课/, '要能按「课后 / 本节课」搜到');
  const palette = read('src/renderer/components/CommandPalette.tsx');
  assert.match(palette, /useTeachingStore\.getState\(\)\.openPanel\('minutes'\)/, '直达课堂纪要页签');
  assert.match(palette, /useUiStore\.getState\(\)\.closePanel\(\)/, '先收互斥浮层再开，避免叠窗');

  // 用真实设置按钮作锚点：文件里还有个「AI 连接状态点」也会发 show-settings，别 slice 错
  const sIdx = src.indexOf('className="live-side-settings"');
  assert.ok(sIdx > 0, '找不到侧栏设置入口');
  const settingsBtn = src.slice(sIdx, sIdx + 400);
  assert.match(settingsBtn, /onCollapse\(\)/, '设置入口仍要收侧栏');
  assert.match(settingsBtn, /show-settings/);
});

test('接线：文科麦克风不再依赖主动模式已激活，默认开', () => {
  const ball = read('src/renderer/components/Ball.tsx');
  assert.match(ball, /const inClassNow = scheduleRuntime\.phase === 'on-class'/);
  assert.match(ball, /const listeningActive = \(isActive \|\| inClassNow\) && isLiberal && voiceRecognitionEnabled/);
  assert.match(ball, /scheduleRuntime\.subject/, '便携版读不到科目时要用课表兜底');
  const store = read('src/main/store.ts');
  assert.match(store, /voiceRecognition: \{ enabled: true/);
});

test('接线：截图链路修了 crop 缩放与纯色误判', () => {
  const src = read('src/main/screenshot-service.ts');
  assert.match(src, /thumbnail/, 'crop 要按 thumbnail 实际尺寸换算');
  assert.match(src, /isSolidColor/);
  assert.doesNotMatch(src, /throw new Error\([^)]*受保护/, '纯色屏不该直接判失败');
});

test('接线：可见性三方对账登记了两条新控件', () => {
  const registry = read('src/renderer/components/settings/registry.ts');
  assert.match(registry, /id: 'general\.liveShowInTaskbar'/);
  assert.match(registry, /id: 'model\.diagramApi'/);
  const inventory = JSON.parse(read('docs/ui-inventory.json'));
  const flat = JSON.stringify(inventory);
  assert.match(flat, /general\.liveShowInTaskbar/);
  assert.match(flat, /model\.diagramApi/);
});
