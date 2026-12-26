/**
 * Valpha-fix16：点球分流的单测。
 *
 * 老师原话：
 *   「主动模式下没有上课或者没有检测到 PPT 白板展台的时候点球应该打开实况窗，
 *    只有在对应模式检测到对应程序以后，再是点击球以后生成题解」
 *   「认证程序 + 在上课 注意调试模式独立判断，只认程序」
 *
 * fix12 的 `active || demoDetected` 被驳回：它只看「屏上有没有东西」，
 * 课间 / 放学随手开一页 PPT 也会被劫持去截屏烧模型。现在改成两个**独立且都必需**
 * 的现场事实：① 认证程序（对应模式认可的程序此刻真被检测到）② 在上课。
 * 调试模式独立判断，只认 ①，不看 ②。
 *
 * 另外钉死两条边界：
 *  · 点球不许写 `settings.activeMode`（打开工具 ≠ 打开教学模式）；
 *  · 实验台已经开着时点球不许重跑按题生成（否则每点一次烧一次模型调用）。
 *
 * 运行：npm run build 后 node --test tests/ball-tap.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const { ballTapTarget } = require(path.join(root, 'dist-electron', 'shared', 'ball-action.js'));

/** 去掉注释行，只留真实代码（注释里提到旧行为是说明，不算残留） */
function onlyCode(src) {
  return src
    .split('\n')
    .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
    .join('\n');
}

const ctx = (over = {}) => ({
  activeModeOn: true,
  debugMode: false,
  inClass: true,
  programDetected: true,
  ...over,
});

test('认证程序 + 在上课 → 才生成题解（实验台）', () => {
  assert.equal(ballTapTarget(ctx()), 'lab');
});

test('没在上课 → 实况窗，哪怕 PPT 正放着', () => {
  assert.equal(ballTapTarget(ctx({ inClass: false })), 'live');
});

test('没检测到对应程序 → 实况窗，哪怕课表说在上课', () => {
  assert.equal(ballTapTarget(ctx({ programDetected: false })), 'live');
});

test('两个条件都缺 → 实况窗（老师只想问一句）', () => {
  assert.equal(ballTapTarget(ctx({ inClass: false, programDetected: false })), 'live');
});

test('主动模式功能没开 → 一律实况窗，程序与课表都不参与', () => {
  for (const inClass of [true, false]) {
    for (const programDetected of [true, false]) {
      assert.equal(ballTapTarget(ctx({ activeModeOn: false, inClass, programDetected })), 'live');
    }
  }
});

test('调试模式独立判断：只认程序，不看在不在上课', () => {
  assert.equal(ballTapTarget(ctx({ debugMode: true, inClass: false })), 'lab');
  assert.equal(ballTapTarget(ctx({ debugMode: true, inClass: true })), 'lab');
  assert.equal(ballTapTarget(ctx({ debugMode: true, inClass: false, programDetected: false })), 'live');
  // 调试模式也不豁免功能总开关
  assert.equal(ballTapTarget(ctx({ debugMode: true, activeModeOn: false })), 'live');
});

test('正常模式完整真值表：只有 (程序 ✓, 上课 ✓) 落 lab', () => {
  const table = [];
  for (const programDetected of [true, false]) {
    for (const inClass of [true, false]) {
      table.push([programDetected, inClass, ballTapTarget(ctx({ programDetected, inClass }))]);
    }
  }
  assert.deepEqual(table, [
    [true, true, 'lab'],
    [true, false, 'live'],
    [false, true, 'live'],
    [false, false, 'live'],
  ]);
});

test('出口只有 lab / live 两个，不存在第三种含糊状态', () => {
  const seen = new Set();
  for (const activeModeOn of [true, false]) {
    for (const debugMode of [true, false]) {
      for (const inClass of [true, false]) {
        for (const programDetected of [true, false]) {
          seen.add(ballTapTarget({ activeModeOn, debugMode, inClass, programDetected }));
        }
      }
    }
  }
  assert.deepEqual([...seen].sort(), ['lab', 'live']);
});

test('契约：WindowCommand 里有 ball-tap，且球体两处出口都发它', () => {
  const types = read('src/shared/types.ts');
  assert.match(types, /\| \{ cmd: 'ball-tap' \}/, '类型里必须有 ball-tap');

  const ball = onlyCode(read('src/renderer/components/Ball.tsx'));
  const taps = ball.match(/cmd: 'ball-tap'/g) ?? [];
  assert.ok(taps.length >= 2, `onBallClick 与 emitTap 都要发 ball-tap（实际 ${taps.length} 处）`);
});

test('接线：点球现采程序事实，并按「认证程序 + 在上课」四要素分流', () => {
  const ipc = read('src/main/ipc.ts');
  const branch = ipc.slice(ipc.indexOf("case 'ball-tap':"), ipc.indexOf("case 'close-lab':"));
  assert.ok(branch.length > 200, 'ball-tap 分支切片失效');
  assert.match(branch, /await deps\.detector\.sampleNow\(\)/, 'fix13：必须点球时现采即时事实，不能读 3s 轮询缓存');
  assert.doesNotMatch(branch, /deps\.detector\.getDetection\(\)/, 'ball-tap 分支不许再读轮询缓存');
  assert.match(branch, /programDetectedForTap\(\{/, '必须按当前模式认可的检测源判定「认证程序」');
  assert.match(branch, /debugMode:\s*debugOn/, '调试模式要独立传给判据');
  assert.match(branch, /activeModeOn:\s*s\.activeMode === true/, '功能总开关要传给判据');
  assert.match(branch, /inClass,/, '「在上课」要传给判据');
  assert.match(branch, /programDetected,/, '「认证程序」要传给判据');
  assert.match(branch, /windows\.showLive\(\)/, '判定为 live 时必须真的打开实况窗');
  assert.match(branch, /await handleOpenLab\(deps\)/, '判定为 lab 时走实验台链路');
});

test('边界：实验台已开着时点球不重跑按题生成', () => {
  const ipc = read('src/main/ipc.ts');
  const branch = ipc.slice(ipc.indexOf("case 'ball-tap':"), ipc.indexOf("case 'close-lab':"));
  assert.match(branch, /windows\.isLabVisible\(\)[\s\S]{0,140}return;/, '已可见时必须早退，不落到 handleOpenLab');
});

test('反向边界：打开实验台不再顺手把主动模式打开', () => {
  const ipc = read('src/main/ipc.ts');
  const openBody = ipc.slice(ipc.indexOf('async function handleOpenLab'), ipc.indexOf('async function runAiScene'));
  assert.ok(openBody.length > 200, 'handleOpenLab 边界切片失效，检查函数名');
  assert.doesNotMatch(openBody, /updateSettings\(\{ activeMode: true \}\)/, 'handleOpenLab 不许改 activeMode 开关');
  assert.doesNotMatch(openBody, /activeMode\.refresh\(\)/, 'handleOpenLab 不许顺手 refresh 主动模式');
  assert.doesNotMatch(ipc, /已自动开启主动模式/, '旧的「点球即开主动模式」日志必须消失');
});
