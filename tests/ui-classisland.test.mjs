/**
 * ClassIsland 设置分组（ClassIslandGroup）渲染层逻辑的单测。
 *
 * 覆盖三处最容易误导老师的判断：
 * ① 连接状态文案：没连上 ClassIsland、但用户手动指定了状态时要说清楚是哪来的，
 *    否则「未连接」下面却触发了主动模式，用户会以为出 bug；
 * ② 主动模式状态卡：运行中 / 待命 / 未开启 / 读取中 四态与对应的人话说明；
 * ③ 课表导入：探测卡徽标、覆盖保护（整体替换前先问一句）、导入回执文案。
 *
 * 跑真实编译产物 dist-electron/renderer/features/classisland/logic.js。
 * 运行：npm run build 后执行  node --test tests/ui-classisland.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const logic = require(
  path.join(here, '..', 'dist-electron', 'renderer', 'features', 'classisland', 'logic.js'),
);

const {
  PHASE_LABEL,
  activeModeCard,
  classIslandStatusText,
  detectCardSummary,
  importFailureText,
  importReceiptText,
  lessonIds,
  needsImportConfirm,
  phaseLabel,
} = logic;

/** 造一份探测结果 */
function detectResult(over) {
  return {
    found: true,
    dir: 'C:\\Program Files\\ClassIsland',
    feasible: true,
    reason: '',
    candidates: [],
    lessons: [],
    ...over,
  };
}

test('相位标签：四个相位各有人话', () => {
  assert.equal(PHASE_LABEL.disconnected, '未连接');
  assert.equal(PHASE_LABEL['on-class'], '上课');
  assert.equal(PHASE_LABEL.breaking, '课间');
  assert.equal(PHASE_LABEL['after-school'], '放学');
  assert.equal(phaseLabel('on-class'), '上课');
});

test('连接状态文案：连上了 → 「已连接 · 上课」', () => {
  assert.equal(
    classIslandStatusText({ presence: true, phase: 'on-class', subject: null }),
    '已连接 · 上课',
  );
  assert.equal(
    classIslandStatusText({ presence: true, phase: 'breaking', subject: null }),
    '已连接 · 课间',
  );
  assert.equal(
    classIslandStatusText({ presence: true, phase: 'after-school', subject: null }),
    '已连接 · 放学',
  );
});

test('连接状态文案：没连上 → 「未连接」', () => {
  assert.equal(
    classIslandStatusText({ presence: false, phase: 'disconnected', subject: null }),
    '未连接',
  );
});

test('连接状态文案：没连上但手动指定了相位 → 说清楚是哪来的', () => {
  assert.equal(
    classIslandStatusText({ presence: false, phase: 'on-class', subject: null }),
    '未连接 · 手动：上课',
  );
  assert.equal(
    classIslandStatusText({ presence: false, phase: 'after-school', subject: null }),
    '未连接 · 手动：放学',
  );
});

test('连接状态文案：还没读到状态 → 省略号', () => {
  assert.equal(classIslandStatusText(null), '…');
});

test('主动模式状态卡：没读到状态 → 读取中', () => {
  const card = activeModeCard(null, false);
  assert.equal(card.state, 'loading');
  assert.equal(card.pill, '读取中');
  assert.equal(card.detail, '正在读取运行状态…');
});

test('主动模式状态卡：正在介入 → 运行中 + 主进程给的原因', () => {
  const card = activeModeCard(
    { active: true, phase: 'on-class', subject: null, trigger: 'always', reason: '检测到希沃白板', questionDetected: false },
    false,
  );
  assert.equal(card.state, 'on');
  assert.equal(card.pill, '运行中');
  assert.equal(card.detail, '检测到希沃白板');
});

test('主动模式状态卡：介入了但没给原因 → 兜底「正在主动介入」', () => {
  const card = activeModeCard(
    { active: true, phase: 'on-class', subject: null, trigger: null, reason: '', questionDetected: false },
    true,
  );
  assert.equal(card.detail, '正在主动介入');
});

test('主动模式状态卡：没介入但开关开着 → 待命；开关也关 → 未开启', () => {
  const idle = {
    active: false,
    phase: 'breaking',
    subject: null,
    trigger: null,
    reason: '',
    questionDetected: false,
  };
  const standby = activeModeCard(idle, true);
  assert.equal(standby.state, 'standby');
  assert.equal(standby.pill, '待命');
  assert.equal(standby.detail, '已待命：等上课状态或触发条件满足后自动介入');

  const off = activeModeCard(idle, false);
  assert.equal(off.state, 'off');
  assert.equal(off.pill, '未开启');
  assert.equal(off.detail, '未开启：打开下方「主动模式」开关后才会介入');
});

test('探测卡：正在读 → 检测中', () => {
  const s = detectCardSummary({ phase: 'loading' });
  assert.equal(s.state, 'loading');
  assert.equal(s.pill, '检测中');
  assert.equal(s.result, null);
});

test('探测卡：读到课表 → 已找到', () => {
  const s = detectCardSummary({
    phase: 'done',
    r: detectResult({ lessons: [{ id: 'a' }] }),
  });
  assert.equal(s.state, 'ok');
  assert.equal(s.pill, '已找到');
  assert.equal(s.usable, true);
  assert.equal(s.found, true);
});

test('探测卡：找到了但读不出课表 → 读不出课表；什么都没找到 → 未找到', () => {
  const warn = detectCardSummary({ phase: 'done', r: detectResult({ feasible: false, lessons: [] }) });
  assert.equal(warn.state, 'warn');
  assert.equal(warn.pill, '读不出课表');
  assert.equal(warn.usable, false);

  const off = detectCardSummary({ phase: 'done', r: detectResult({ found: false, feasible: false }) });
  assert.equal(off.state, 'off');
  assert.equal(off.pill, '未找到');
});

test('探测卡：探测报错也按「未找到」处理（不崩、不空白）', () => {
  const s = detectCardSummary({ phase: 'error', msg: '读不了目录' });
  assert.equal(s.state, 'off');
  assert.equal(s.pill, '未找到');
});

test('导入覆盖保护：已有手录课表且内容不同 → 先问一句', () => {
  assert.equal(needsImportConfirm(['a'], ['b']), true);
  assert.equal(needsImportConfirm(['a', 'b'], ['b', 'a']), false, '同一份数据重复导入不必打扰');
  assert.equal(needsImportConfirm([], ['b']), false, '本来就没录过课，不用问');
  assert.equal(needsImportConfirm([], []), false);
});

test('导入覆盖保护：id 集合来自当前课表与待导入课表', () => {
  const cur = [{ id: 'a' }, { id: 'b' }];
  const incoming = [{ id: 'b' }, { id: 'c' }];
  assert.deepEqual(lessonIds(cur), ['a', 'b']);
  assert.equal(needsImportConfirm(lessonIds(cur), lessonIds(incoming)), true);
});

test('导入回执：今天有课 → 说清导入了几节、今天几节', () => {
  const res = {
    ok: true,
    lessons: [{ id: 'a', weekday: 1 }, { id: 'b', weekday: -1 }],
    reason: '',
  };
  assert.equal(
    importReceiptText(res, 1),
    '已导入 2 节，今日有 2 节，下面「今日课表」已刷新。',
  );
});

test('导入回执：今天没课（周末）→ 明确说课表已就位', () => {
  const res = { ok: true, lessons: [{ id: 'a', weekday: 2 }], reason: '' };
  assert.equal(importReceiptText(res, 1), '今日无课，课表已导入 1 节。');
});

test('导入失败：主进程给了原因就用它，没给就说「导入失败」', () => {
  assert.equal(importFailureText('文件不是 AiBAR 的备份'), '文件不是 AiBAR 的备份');
  assert.equal(importFailureText(''), '导入失败');
});
