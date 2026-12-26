/**
 * Valpha-fix16：「认证程序」判据的单测。
 *
 * 用户要求「只有在**对应模式检测到对应程序**以后，才是点击球以后生成题解」，
 * 且「调试模式独立判断，只认程序」。
 *
 * 这里钉死三件容易被糊弄过去的事：
 *  · 「对应」是真的对应 —— 勾了 PPT 却只检测到白板，不算命中；
 *  · `always` / `off` 不是程序检测，不能冒充「检测到了」；
 *  · 调试模式只认程序，连「程序检测总开关」都不该拦它。
 *
 * 运行：npm run build 后 node --test tests/ball-tap-gate.test.mjs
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

const { programDetectedForTap } = require(path.join(root, 'dist-electron', 'shared', 'ball-action.js'));

const det = (over = {}) => ({
  ppt: false,
  seewoWhiteboard: false,
  seewoVisualizer: false,
  // fix17：默认「没在放映、枚举成功」——只有显式给 slideshow:true 才算真放映
  slideshow: false,
  probeOk: true,
  ...over,
});

const input = (over = {}) => ({
  det: det(),
  allowed: [],
  debugMode: false,
  debugIncludeWhiteboard: false,
  detectBoardEnabled: true,
  ...over,
});

/* ---------------- 正常模式：对应程序 ---------------- */

test('程序检测总开关关掉 → 不算检测到（即便 PPT 真的在放映）', () => {
  assert.equal(programDetectedForTap(input({ detectBoardEnabled: false, det: det({ ppt: true }) })), false);
});

test('没配触发方式 → 退化成通用三源，任一被检测到即命中', () => {
  assert.equal(programDetectedForTap(input({ det: det({ ppt: true, slideshow: true }) })), true);
  assert.equal(programDetectedForTap(input({ det: det({ seewoWhiteboard: true }) })), true);
  assert.equal(programDetectedForTap(input({ det: det({ seewoVisualizer: true }) })), true);
  assert.equal(programDetectedForTap(input()), false);
});

/**
 * fix17 的核心修复。
 *
 * 线上反馈：「无论如何点球出的都是图解，没有弹出实况窗」。
 * 根因是 `sampleNow()` 的「进程在即判演示」被点球复用了 —— 老师备课开着 PPT，
 * 进程一直在，于是点球永远命中「认证程序」。点球这条路必须要求**真放映**。
 */
test('PPT 进程开着但没在放映 → 不命中（备课也开着 PPT）', () => {
  assert.equal(
    programDetectedForTap(input({ det: det({ ppt: true, slideshow: false, probeOk: true }) })),
    false,
    '进程在 ≠ 在讲课',
  );
  assert.equal(
    programDetectedForTap(input({ det: det({ ppt: true, slideshow: true, probeOk: true }) })),
    true,
  );
});

test('窗口枚举失败（probeOk=false）时无法判定放映态，退回进程信号（WPS 兜底）', () => {
  assert.equal(
    programDetectedForTap(input({ det: det({ ppt: true, slideshow: false, probeOk: false }) })),
    true,
  );
  assert.equal(
    programDetectedForTap(input({ det: det({ ppt: false, slideshow: false, probeOk: false }) })),
    false,
  );
});

test('「对应」是真的对应：勾了 PPT 却只检测到白板 → 不命中', () => {
  assert.equal(
    programDetectedForTap(input({ allowed: ['ppt'], det: det({ seewoWhiteboard: true }) })),
    false,
  );
  assert.equal(
    programDetectedForTap(input({ allowed: ['ppt'], det: det({ ppt: true, slideshow: true }) })),
    true,
  );
});

test('多选检测源：任一勾选项被现采命中即成立', () => {
  const allowed = ['ppt', 'seewo-whiteboard'];
  assert.equal(programDetectedForTap(input({ allowed, det: det({ seewoWhiteboard: true }) })), true);
  assert.equal(programDetectedForTap(input({ allowed, det: det({ ppt: true, slideshow: true }) })), true);
  assert.equal(programDetectedForTap(input({ allowed, det: det({ seewoVisualizer: true }) })), false);
});

test('always / off 不是程序检测，不能冒充「检测到了对应程序」', () => {
  assert.equal(
    programDetectedForTap(input({ allowed: ['always'], det: det({ ppt: true }) })),
    false,
    'always = 上课即触发，跟检测到程序是两回事',
  );
  assert.equal(programDetectedForTap(input({ allowed: ['off'], det: det({ ppt: true }) })), false);
});

/* ---------------- 调试模式：只认程序 ---------------- */

test('调试模式默认只认 PPT（与 ActiveModeService 的 debugHit 同口径）', () => {
  const base = { debugMode: true };
  assert.equal(programDetectedForTap(input({ ...base, det: det({ ppt: true }) })), true);
  assert.equal(programDetectedForTap(input({ ...base, det: det({ seewoWhiteboard: true }) })), false);
  assert.equal(programDetectedForTap(input({ ...base, det: det({ seewoVisualizer: true }) })), false);
});

test('调试模式勾了 includeWhiteboard → 连白板 / 展台一起认', () => {
  const base = { debugMode: true, debugIncludeWhiteboard: true };
  assert.equal(programDetectedForTap(input({ ...base, det: det({ seewoWhiteboard: true }) })), true);
  assert.equal(programDetectedForTap(input({ ...base, det: det({ seewoVisualizer: true }) })), true);
  assert.equal(programDetectedForTap(input({ ...base })), false);
});

test('调试模式独立判断：不被程序检测总开关拦住', () => {
  assert.equal(
    programDetectedForTap(input({ debugMode: true, detectBoardEnabled: false, det: det({ ppt: true }) })),
    true,
  );
});

test('调试模式也不是无条件放行：没程序就不命中', () => {
  assert.equal(programDetectedForTap(input({ debugMode: true, debugIncludeWhiteboard: true })), false);
});

/* ---------------- 接线 ---------------- */

test('接线：allowed 来自当前科目配置，调试两个参数来自 settings.debugMode', () => {
  const ipc = read('src/main/ipc.ts');
  const branch = ipc.slice(ipc.indexOf("case 'ball-tap':"), ipc.indexOf("case 'close-lab':"));
  assert.match(branch, /resolveSubjectTriggers\(s, am\.subject\)/, '检测源要按当前科目解析');
  assert.match(branch, /debugMode:\s*debugOn/);
  assert.match(branch, /debugIncludeWhiteboard:\s*s\.debugMode\?\.includeWhiteboard === true/);
  assert.match(branch, /detectBoardEnabled:\s*s\.detectBoardEnabled === true/);
});

test('接线：「在上课」只认课表给出的 on-class，没有状态源一律回实况窗', () => {
  const ipc = read('src/main/ipc.ts');
  const branch = ipc.slice(ipc.indexOf("case 'ball-tap':"), ipc.indexOf("case 'close-lab':"));
  assert.match(branch, /const inClass = am\.phase === 'on-class';/);
  // fix17：删掉「无状态源时由 programDetected 代表上课」的兜底 ——
  // 它和「进程在即判演示」叠在一起，就是「无论如何都出图解」的根因。
  assert.doesNotMatch(branch, /scheduleAvailable/);
  assert.doesNotMatch(branch, /phase !== 'disconnected' \? am\.phase === 'on-class'/);
  assert.match(branch, /sampleNow\(\)/);
  assert.match(branch, /programDetectedForTap\(/);
});
