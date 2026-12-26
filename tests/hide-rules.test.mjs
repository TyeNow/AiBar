/**
 * N06 隐藏规则：「什么时候把球收起来」。
 *
 * 这组守的是「球消失且找不回来」——最典型的成因是规则匹配写宽了：
 * 一个空字符串、一条 `aibar`（把自己也匹配进去）、或者"最小化到托盘的程序也算运行中"，
 * 都会让球在老师眼皮底下永久消失。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const { matchProgramRule, findProgramHit, evaluateHideRules } = nodeRequire(
  path.join(here, '..', 'dist-electron', 'main', 'hide-rules.js'),
);

function win(over = {}) {
  return {
    handle: '1',
    pid: 100,
    process: 'NOTEPAD.EXE',
    className: 'Notepad',
    title: '无标题 - 记事本',
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    foreground: true,
    visible: true,
    ...over,
  };
}

// ---------------- 单条规则 ----------------

test('matchProgramRule：exe 名精确命中（大小写不敏感）', () => {
  assert.equal(matchProgramRule('notepad.exe', win()), true);
  assert.equal(matchProgramRule('NOTEPAD.EXE', win()), true);
});

test('matchProgramRule：用户不写 .exe 也认', () => {
  assert.equal(matchProgramRule('notepad', win()), true);
});

test('matchProgramRule：窗口标题包含即命中', () => {
  assert.equal(matchProgramRule('游戏', win({ title: '某某游戏 启动器' })), true);
});

test('matchProgramRule：空串必须不命中（空串会匹配一切 → 球永久消失）', () => {
  assert.equal(matchProgramRule('', win()), false);
  assert.equal(matchProgramRule('   ', win()), false);
});

test('matchProgramRule：拿不到进程名时退回标题匹配', () => {
  assert.equal(matchProgramRule('记事本', win({ process: '' })), true);
  assert.equal(matchProgramRule('notepad', win({ process: '' })), false);
});

test('matchProgramRule：不相关规则不误伤', () => {
  assert.equal(matchProgramRule('wps.exe', win()), false);
});

// ---------------- 列表匹配 ----------------

test('findProgramHit：命中第一条并返回窗口', () => {
  const hit = findProgramHit(['wps', 'notepad'], [win()]);
  assert.ok(hit);
  assert.equal(hit.rule, 'notepad');
  assert.equal(hit.window.process, 'NOTEPAD.EXE');
});

test('findProgramHit：不可见窗口不算（最小化到托盘的程序凭什么藏球）', () => {
  assert.equal(findProgramHit(['notepad'], [win({ visible: false })]), null);
});

test('findProgramHit：自己的进程必须排除（加了 aibar 也不能让球消失）', () => {
  const hit = findProgramHit(['aibar'], [win({ process: 'AIBAR.EXE', pid: 9 })], new Set([9]));
  assert.equal(hit, null);
});

test('findProgramHit：空列表不命中', () => {
  assert.equal(findProgramHit([], [win()]), null);
});

// ---------------- 汇总 ----------------

test('evaluateHideRules：上课规则优先', () => {
  const d = evaluateHideRules({ duringClass: true, programs: ['notepad'], inClass: true, windows: [win()] });
  assert.equal(d.hide, true);
  assert.equal(d.rule, 'during-class');
});

test('evaluateHideRules：上课规则开着但不在上课 → 不隐藏', () => {
  const d = evaluateHideRules({ duringClass: true, programs: [], inClass: false, windows: [] });
  assert.equal(d.hide, false);
});

test('evaluateHideRules：程序规则命中 → 隐藏且说明命中了哪条', () => {
  const d = evaluateHideRules({ duringClass: false, programs: ['notepad'], inClass: false, windows: [win()] });
  assert.equal(d.hide, true);
  assert.equal(d.rule, 'program');
  assert.ok(d.detail.includes('notepad'));
});

test('evaluateHideRules：窗口快照不可用 → 不可判定，绝不隐藏（否则探针慢一帧球就闪）', () => {
  const d = evaluateHideRules({ duringClass: false, programs: ['notepad'], inClass: false, windows: null });
  assert.equal(d.hide, false);
  assert.ok(d.detail.includes('暂不可用'));
});

test('evaluateHideRules：两条规则都没开 → 不隐藏', () => {
  const d = evaluateHideRules({ duringClass: false, programs: [], inClass: true, windows: [win()] });
  assert.equal(d.hide, false);
  assert.equal(d.rule, null);
});

test('evaluateHideRules：detail 永远非空（设置页「立即测试」要显示原因）', () => {
  const cases = [
    { duringClass: true, programs: [], inClass: true, windows: [] },
    { duringClass: false, programs: ['notepad'], inClass: false, windows: [win()] },
    { duringClass: false, programs: ['notepad'], inClass: false, windows: null },
    { duringClass: false, programs: [], inClass: false, windows: [] },
  ];
  for (const c of cases) assert.ok(evaluateHideRules(c).detail.length > 0);
});
