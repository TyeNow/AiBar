/**
 * N10 主动模式自检面板：八行门控纯函数单测。
 *
 * 被测对象：dist-electron/shared/active-mode-diag.js
 *
 * 重点不是「能生成八行」，而是**每一行都能单独说清怎么办**：
 * 用户报「主动模式没用」时，客服要的是「第 4 行红了：你勾的是白板，现在是 PPT」。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { buildDiag, summarizeDiag, formatDiagText } = require(
  path.join(here, '..', 'dist-electron', 'shared', 'active-mode-diag.js'),
);

const NOW = new Date(2026, 10, 3, 14, 0, 0).getTime();

/** 全绿输入：开会、有课表、在上课、勾了 PPT、PPT 正在放映、探针可用、授权改写 */
function healthy(overrides = {}) {
  return {
    activeModeOn: true,
    classIslandOk: true,
    inClass: true,
    triggers: ['ppt'],
    detectedSource: 'ppt-slideshow',
    slideshow: true,
    probeOk: true,
    compatMode: false,
    voiceOk: true,
    consent: 'rewrite',
    nextLessonAt: null,
    ...overrides,
  };
}

/** 按 key 取行（顺序断言另有用例） */
function rowOf(rows, key) {
  const found = rows.find((r) => r.key === key);
  assert.ok(found, `应有 ${key} 这一行`);
  return found;
}

// ============ 一、基本形态 ============

test('全绿场景：八行全绿，汇总为「8 项中 8 项正常」', () => {
  const rows = buildDiag(healthy(), NOW);
  assert.equal(rows.length, 8);
  assert.deepEqual(rows.map((r) => r.ok), [true, true, true, true, true, true, true, true]);
  assert.equal(summarizeDiag(rows).text, '8 项中 8 项正常');
});

test('八行顺序固定（顺序即排查顺序：开关 → 课表 → 上课 → 触发 → 放映 → 兼容 → 语音 → 授权）', () => {
  const rows = buildDiag(healthy(), NOW);
  assert.deepEqual(
    rows.map((r) => r.key),
    ['active-mode', 'classisland', 'in-class', 'trigger', 'slideshow', 'compat', 'voice', 'consent'],
  );
  // 顺序与输入无关：故意把值都改红，顺序仍不变
  const red = buildDiag(
    healthy({
      activeModeOn: false,
      classIslandOk: false,
      inClass: false,
      triggers: [],
      detectedSource: null,
      slideshow: false,
      probeOk: false,
      compatMode: true,
      voiceOk: false,
      consent: 'none',
    }),
    NOW,
  );
  assert.deepEqual(red.map((r) => r.key), rows.map((r) => r.key));
});

test('每一行的 hint 都不为空（复制出去的文本必须自解释）', () => {
  for (const input of [healthy(), buildDiagAllRed()]) {
    for (const row of buildDiag(input, NOW)) {
      assert.ok(row.hint && row.hint.length > 0, `${row.key} 的 hint 不能为空`);
      assert.ok(row.label && row.value, `${row.key} 的 label/value 不能为空`);
    }
  }
});

/** 全红输入（兼容模式那行仍绿） */
function buildDiagAllRed() {
  return healthy({
    activeModeOn: false,
    classIslandOk: false,
    inClass: false,
    triggers: [],
    detectedSource: null,
    slideshow: false,
    probeOk: false,
    compatMode: true,
    voiceOk: false,
    consent: 'none',
  });
}

// ============ 二、逐行制造红灯（至少 5 行） ============

test('第 1 行：主动模式关闭 → 红灯，提示「去设置里打开」', () => {
  const row = rowOf(buildDiag(healthy({ activeModeOn: false }), NOW), 'active-mode');
  assert.equal(row.ok, false);
  assert.match(row.hint, /主动模式已关闭，去设置里打开/);
});

test('第 2 行：读不到课表 → 红灯，提示检查 ClassIsland', () => {
  const row = rowOf(buildDiag(healthy({ classIslandOk: false }), NOW), 'classisland');
  assert.equal(row.ok, false);
  assert.match(row.hint, /没读到课表，检查 ClassIsland 是否在运行/);
});

test('第 3 行：不在上课时段 → 红灯，若有下节课要补「下一节 HH:mm」', () => {
  const next = new Date(2026, 10, 3, 15, 10, 0).getTime();
  const row = rowOf(buildDiag(healthy({ inClass: false, nextLessonAt: next }), NOW), 'in-class');
  assert.equal(row.ok, false);
  assert.match(row.hint, /现在不在上课时段/);
  assert.match(row.hint, /下一节 15:10/);
  assert.match(row.value, /15:10/);

  const noNext = rowOf(buildDiag(healthy({ inClass: false, nextLessonAt: null }), NOW), 'in-class');
  assert.equal(noNext.ok, false);
  assert.equal(noNext.hint, '现在不在上课时段');
});

test('第 4 行：勾了白板但检测到 PPT → 红灯，且文案要同时说出「勾了什么 / 检测到什么」', () => {
  const row = rowOf(
    buildDiag(healthy({ triggers: ['seewo-whiteboard'], detectedSource: 'ppt-slideshow' }), NOW),
    'trigger',
  );
  assert.equal(row.ok, false);
  assert.match(row.value, /已勾选 希沃白板/);
  assert.match(row.value, /检测到 PPT 放映/);
  assert.match(row.hint, /你勾的是希沃白板，现在是「PPT 放映」/);
  assert.match(row.hint, /去设置里把「PPT 放映」也勾上/);
});

test('第 4 行：多选命中任一即绿（勾白板+PPT，检测到白板）', () => {
  const row = rowOf(
    buildDiag(
      healthy({ triggers: ['seewo-whiteboard', 'ppt'], detectedSource: 'seewo-courseware' }),
      NOW,
    ),
    'trigger',
  );
  assert.equal(row.ok, true);
  assert.match(row.value, /检测到 希沃白板/);
});

test('第 4 行：一个都没勾 → 红灯（这是配置问题，不是「没检测到」）', () => {
  const row = rowOf(buildDiag(healthy({ triggers: [] }), NOW), 'trigger');
  assert.equal(row.ok, false);
  assert.match(row.hint, /没有勾选任何触发方式/);
});

test('第 4 行：勾了但什么都没检测到 → 红灯，提示先打开放映/白板', () => {
  const row = rowOf(buildDiag(healthy({ detectedSource: null, slideshow: false }), NOW), 'trigger');
  assert.equal(row.ok, false);
  assert.match(row.hint, /先把 PPT 点进放映/);
});

test('第 5 行：检测到 PowerPoint 但没在放映 → 红灯', () => {
  const row = rowOf(
    buildDiag(healthy({ slideshow: false, detectedSource: 'ppt-slideshow' }), NOW),
    'slideshow',
  );
  assert.equal(row.ok, false);
  assert.match(row.hint, /检测到 PowerPoint 但没在放映/);
});

// ============ 三、特殊口径 ============

test('第 5 行：probeOk=false → 专用文案「检测精度下降…已回退进程判定」', () => {
  const row = rowOf(buildDiag(healthy({ probeOk: false }), NOW), 'slideshow');
  assert.equal(row.ok, false);
  assert.match(row.hint, /检测精度下降（窗口探针不可用），已回退进程判定/);
});

test('第 6 行：兼容模式不算失败（ok 恒 true，值里写明「兼容模式」）', () => {
  const row = rowOf(buildDiag(healthy({ compatMode: true, classIslandOk: false }), NOW), 'compat');
  assert.equal(row.ok, true, '没课表是机型能力边界，不是红灯');
  assert.match(row.value, /兼容模式/);
  assert.match(row.hint, /无课表，仅按检测源判断/);

  const normal = rowOf(buildDiag(healthy({ compatMode: false }), NOW), 'compat');
  assert.equal(normal.ok, true);
  assert.match(normal.value, /正常模式/);
});

test('第 7 行：语音不可用 → 红灯，说明「只在兼容模式 + 上课时可用」', () => {
  const row = rowOf(buildDiag(healthy({ voiceOk: false }), NOW), 'voice');
  assert.equal(row.ok, false);
  assert.match(row.hint, /语音只在兼容模式 \+ 上课时可用/);
});

test('第 8 行：未授权 → 红灯，但强调「可生成图解」；只读授权算绿', () => {
  const none = rowOf(buildDiag(healthy({ consent: 'none' }), NOW), 'consent');
  assert.equal(none.ok, false);
  assert.match(none.hint, /本节课未授权改写，可生成图解/);

  const readonly = rowOf(buildDiag(healthy({ consent: 'readonly' }), NOW), 'consent');
  assert.equal(readonly.ok, true);
  assert.match(readonly.value, /只读/);

  const rewrite = rowOf(buildDiag(healthy({ consent: 'rewrite' }), NOW), 'consent');
  assert.equal(rewrite.ok, true);
});

// ============ 四、汇总与复制文本 ============

test('汇总按实际绿灯数统计', () => {
  const rows = buildDiag(healthy({ activeModeOn: false, consent: 'none' }), NOW);
  const sum = summarizeDiag(rows);
  assert.equal(sum.total, 8);
  assert.equal(sum.ok, 6);
  assert.equal(sum.text, '8 项中 6 项正常');
});

test('复制文本：红灯带「怎么办」，绿灯带 [OK] 标记', () => {
  const rows = buildDiag(
    healthy({ triggers: ['seewo-whiteboard'], detectedSource: 'ppt-slideshow', consent: 'none' }),
    NOW,
  );
  const text = formatDiagText(rows);
  assert.match(text, /主动模式自检（8 项中 6 项正常）/);
  assert.match(text, /\[!!\] 触发方式命中：/);
  assert.match(text, /\[OK\] 主动模式开关：已开启/);
  assert.match(text, /—— 你勾的是希沃白板/);
});

test('时间只从入参进来：nextLessonAt 用「还有几分钟」而不是读系统时钟', () => {
  const next = NOW + 8 * 60_000;
  const row = rowOf(buildDiag(healthy({ inClass: false, nextLessonAt: next }), NOW), 'in-class');
  assert.match(row.hint, /8 分钟后/);
  // 同一个输入、不同 now → 分钟数跟着 now 变（说明没有偷偷读全局时钟）
  const row2 = rowOf(
    buildDiag(healthy({ inClass: false, nextLessonAt: next }), NOW + 4 * 60_000),
    'in-class',
  );
  assert.match(row2.hint, /4 分钟后/);
});
