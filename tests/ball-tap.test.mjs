/**
 * Valpha-fix12：点球分流的单测。
 *
 * 两轮真机反馈打出来的规则：
 *  - fix11：「非主动模式下面点击球应该弹出实况窗，你怎么弹出的是实验台？」
 *  - fix12：「现在 PPT 打开了，点击球又是只打开实况窗，没有打开实验台」
 *
 * 两条都不满，说明判据本身错了：`activeMode.active` 是"六道门全绿"的派生值，
 * 老师心里只有一件事——**屏幕上是不是正在放课件**。所以规则改成两问：
 *   ① 主动模式整条链路成立 → 实验台；
 *   ② 否则只要此刻真的有放映窗口（PPT / 白板 / 展台） → 也进实验台；
 *   ③ 都没有 → 实况窗。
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

test('主动模式整条链路成立 → 实验台', () => {
  assert.equal(ballTapTarget({ active: true, demoDetected: false }), 'lab');
  assert.equal(ballTapTarget({ active: true, demoDetected: true }), 'lab');
});

test('PPT 正在放映（哪怕课表没读到、active 为假）→ 实验台', () => {
  // 这就是老师这次的场景：PPT 全屏放着，但 activeMode 的六道门没全绿
  assert.equal(ballTapTarget({ active: false, demoDetected: true }), 'lab');
});

test('既没在上课、屏幕上也没放东西 → 实况窗（老师只想问一句）', () => {
  assert.equal(ballTapTarget({ active: false, demoDetected: false }), 'live');
});

test('出口只有 lab / live 两个，不存在第三种含糊状态', () => {
  const seen = new Set([
    ballTapTarget({ active: true, demoDetected: true }),
    ballTapTarget({ active: true, demoDetected: false }),
    ballTapTarget({ active: false, demoDetected: true }),
    ballTapTarget({ active: false, demoDetected: false }),
  ]);
  assert.deepEqual([...seen].sort(), ['lab', 'live']);
});

test('契约：WindowCommand 里有 ball-tap，且球体两处出口都发它', () => {
  const types = read('src/shared/types.ts');
  assert.match(types, /\| \{ cmd: 'ball-tap' \}/, '类型里必须有 ball-tap');

  const ball = onlyCode(read('src/renderer/components/Ball.tsx'));
  const taps = ball.match(/cmd: 'ball-tap'/g) ?? [];
  assert.ok(taps.length >= 2, `onBallClick 与 emitTap 都要发 ball-tap（实际 ${taps.length} 处）`);
});

test('接线：主进程同时看 activeMode 与实时检测快照', () => {
  const ipc = read('src/main/ipc.ts');
  const branch = ipc.slice(ipc.indexOf("case 'ball-tap':"), ipc.indexOf("case 'close-lab':"));
  assert.ok(branch.length > 200, 'ball-tap 分支切片失效');
  assert.match(branch, /await deps\.detector\.sampleNow\(\)/, 'fix13：必须点球时现采即时事实，不能读 3s 轮询缓存');
  assert.doesNotMatch(branch, /deps\.detector\.getDetection\(\)/, 'ball-tap 分支不许再读轮询缓存');
  assert.match(branch, /ballTapTarget\(\{\s*active:\s*deps\.activeMode\.getState\(\)\.active,\s*demoDetected\s*\}\)/,
    '两个现场事实都要传进去');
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
