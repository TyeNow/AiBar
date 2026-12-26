/**
 * Valpha-fix6：AI 按题生成实验（声明式场景）回归。
 *
 * 老师原话：「不是选内置可视化实验，而是 ai 读取屏幕内容根据题目上的内容生成实验」。
 * 这一版把「从 10 个白名单里挑一个」换成了「模型写一份声明式场景 JSON，本地校验后真渲染、
 * 真积分」。这组测试守的就是这条链路上的四个要害，任何一个失守都会退回上一版的行为：
 *
 *  ① **安全性**：表达式解释器不用 eval / 函数构造器，没有属性访问、没有字符串，
 *     未知函数与超长/深嵌套表达式一律编译失败。模型是会被注入的，这层不能靠自觉。
 *  ② **不静默降级**：写错变量名、参数超限、尺寸为负 —— 必须整份拒绝并给出原因，
 *     绝不能「猜一个修正值」然后给老师一个算错的实验。
 *  ③ **真算**：通用 RK4 与解析解对照（自由落体、简谐、时变受迫），不是摆样子。
 *  ④ **真接线**：主进程必须走 runAiScene（读题生成），不得残留 runAiLabPick 主链路；
 *     渲染层必须能建生成场景、按 motion 推进、按 readouts 显示。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const nodeRequire = createRequire(import.meta.url);
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const dist = (rel) => nodeRequire(path.join(root, 'dist-electron', rel));

const expr = dist('shared/lab-expr.js');
const scene = dist('shared/lab-scene.js');
const sim = dist('shared/lab-sim.js');

/** 一份最小的合法场景，各测试按需改字段 */
const baseScene = () => ({
  title: '斜面上的木块',
  subject: 'physics',
  brief: '倾角 30° 的木块是否下滑',
  principle: 'a = g(sinθ − μcosθ)',
  hint: '把 μ 拖大看临界',
  params: [
    { key: 'theta', label: '倾角', min: 5, max: 70, step: 1, def: 30, unit: '°' },
    { key: 'mu', label: '摩擦因数', min: 0, max: 1, step: 0.02, def: 0.2 },
  ],
  objects: [
    { kind: 'plane', size: [7, 0.15, 3], at: [0, 2, 0], rot: [0, 0, 'theta'], color: '#4b6b8a' },
    { kind: 'box', size: [0.9, 0.6, 0.8], at: ['-s*cos(theta*pi/180)', '2-s*sin(theta*pi/180)+0.45', 0] },
  ],
  motion: {
    state: ['s', 'v'],
    init: [0, 0],
    derivs: ['v', '9.8*max(0,sin(theta*pi/180)-mu*cos(theta*pi/180))'],
    stop: 's>6.6',
  },
  readouts: [
    { label: '加速度', expr: '9.8*max(0,sin(theta*pi/180)-mu*cos(theta*pi/180))', unit: 'm/s²' },
    { label: '位移', expr: 's', unit: 'm' },
  ],
});

// ——————————————————————————————————————————————
// ① 表达式解释器的安全边界
// ——————————————————————————————————————————————

test('表达式：四则运算与幂的优先级正确', () => {
  assert.equal(expr.evalExpr('1+2*3', {}), 7);
  assert.equal(expr.evalExpr('(1+2)*3', {}), 9);
  assert.equal(expr.evalExpr('2^3^2', {}), 512, '幂右结合');
  assert.equal(expr.evalExpr('-2^2', {}), -4, '-x^2 解析为 -(x^2)');
  assert.equal(expr.evalExpr('10%3', {}), 1);
});

test('表达式：白名单函数与常量可用', () => {
  assert.equal(expr.evalExpr('sqrt(16)', {}), 4);
  assert.equal(expr.evalExpr('max(3,1,2)', {}), 3);
  assert.equal(expr.evalExpr('clamp(5,0,3)', {}), 3);
  assert.ok(Math.abs(expr.evalExpr('sin(pi/2)', {}) - 1) < 1e-12);
  assert.ok(Math.abs(expr.evalExpr('atan2(1,1)', {}) - Math.PI / 4) < 1e-12);
});

test('表达式：绝不执行代码（无 eval / 函数构造器 / 属性访问 / 字符串）', () => {
  const bad = [
    'process.exit(1)',
    'globalThis.constructor',
    'this.constructor',
    'a.b',
    'a[0]',
    '"abc"',
    'x=1',
    'x;y',
    '(()=>1)()',
    'function(){}',
    'eval("1")',
    'new Function("return 1")',
    'alert(1)',
  ];
  for (const src of bad) {
    const r = expr.compileExpr(src);
    assert.equal(r.ok, false, `必须拒绝：${src}`);
    assert.ok(r.error && r.error.length > 0, `拒绝时必须给原因：${src}`);
    assert.ok(Number.isNaN(expr.evalExpr(src, {})), `求值必须返回 NaN：${src}`);
  }
});

test('表达式：资源上限（超长 / 深嵌套 / 巨量节点）', () => {
  assert.equal(expr.compileExpr('1+'.repeat(200) + '1').ok, false, '超长必须拒绝');
  assert.equal(expr.compileExpr('('.repeat(40) + '1' + ')'.repeat(40)).ok, false, '深嵌套必须拒绝');
  assert.equal(expr.compileExpr(Array.from({ length: 300 }, () => 'a').join('+')).ok, false, '节点过多必须拒绝');
  assert.equal(expr.compileExpr('').ok, false, '空表达式必须拒绝');
});

test('表达式：未知变量返回 NaN，不抛异常', () => {
  const r = expr.compileExpr('u*2');
  assert.equal(r.ok, true, '未知变量在编译期合法（运行期才知道有没有）');
  assert.ok(Number.isNaN(r.expr.eval({})));
  assert.ok(Number.isNaN(expr.evalExpr('1/0', {})));
});

test('表达式：变量名可被提取，用于校验是否声明', () => {
  const vars = expr.exprVars('a*sin(theta)+t');
  assert.deepEqual([...vars].sort(), ['a', 't', 'theta']);
});

// ——————————————————————————————————————————————
// ② 场景校验：宁可整份拒绝
// ——————————————————————————————————————————————

test('场景：合法示例通过，且不产生警告', () => {
  const r = scene.validateLabSceneSpec(baseScene());
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.spec.title, '斜面上的木块');
  assert.equal(r.spec.params.length, 2);
  assert.equal(r.spec.objects.length, 2);
  assert.equal(r.spec.motion.state.join(','), 's,v');
  assert.deepEqual(r.warnings, []);
});

test('场景：未声明的变量自动补成参数（Valpha-fix11 不再整份拒绝）', () => {
  const s = baseScene();
  s.motion.derivs[1] = '9.8*sin(angle)';
  const r = scene.validateLabSceneSpec(s);
  // fix11 决策：模型常忘声明 d / angle 这类符号，整份拒绝等于把一道好题判死。
  // 现在补成带默认值的滑块，公式原样保留 —— 结构层宽容，表达式编译仍严格。
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  const added = r.spec.params.find((p) => p.key === 'angle');
  assert.ok(added, 'angle 必须被补成参数');
  assert.ok(added.min < added.def && added.def < added.max, '补出来的参数必须有可用区间');
  assert.match(r.warnings.join('\n'), /已自动补充参数「angle」/);
});

test('场景：自动补参有上限，超了仍然明确拒绝（不无限兜底）', () => {
  const s = baseScene();
  // 13 个未声明变量（上限 12）：第 13 个必须报错，而不是默默忽略
  const many = Array.from({ length: 13 }, (_, i) => `q${String.fromCharCode(97 + i)}`).join('+');
  s.readouts = [{ label: 'x', expr: many }];
  const r = scene.validateLabSceneSpec(s);
  assert.equal(r.ok, false);
  assert.match(r.reason, /自动补参已达上限/);
});

test('场景：参数 / 物体 / 读数超限一律拒绝', () => {
  const manyParams = baseScene();
  manyParams.params = Array.from({ length: 7 }, (_, i) => ({
    key: `p${i}`,
    min: 0,
    max: 1,
    def: 0.5,
  }));
  assert.match(scene.validateLabSceneSpec(manyParams).reason, /参数最多/);

  const manyObjects = baseScene();
  manyObjects.objects = Array.from({ length: 49 }, () => ({ kind: 'sphere', r: 0.5, at: [0, 0, 0] }));
  assert.match(scene.validateLabSceneSpec(manyObjects).reason, /物体最多/);

  const manyReadouts = baseScene();
  manyReadouts.readouts = Array.from({ length: 7 }, () => ({ label: 'x', expr: '1' }));
  assert.match(scene.validateLabSceneSpec(manyReadouts).reason, /读数最多/);
});

test('场景：非法数值与结构被拒绝（不猜修正值）', () => {
  const zeroR = baseScene();
  zeroR.objects = [{ kind: 'sphere', r: 0, at: [0, 0, 0] }];
  assert.match(scene.validateLabSceneSpec(zeroR).reason, /必须大于 0/);

  const badSize = baseScene();
  badSize.objects = [{ kind: 'box', size: [1, -1, 1] }];
  assert.match(scene.validateLabSceneSpec(badSize).reason, /必须大于 0/);

  const badRange = baseScene();
  badRange.params = [{ key: 'x', min: 5, max: 5, def: 5 }];
  assert.match(scene.validateLabSceneSpec(badRange).reason, /max 必须大于 min/);

  const badKey = baseScene();
  badKey.params = [{ key: '2x', min: 0, max: 1 }];
  assert.match(scene.validateLabSceneSpec(badKey).reason, /key 不合法/);

  const dupKey = baseScene();
  dupKey.params = [
    { key: 'x', min: 0, max: 1 },
    { key: 'x', min: 0, max: 1 },
  ];
  assert.match(scene.validateLabSceneSpec(dupKey).reason, /参数名重复/);

  const badKind = baseScene();
  badKind.objects = [{ kind: 'torus', at: [0, 0, 0] }];
  // 根上修复后：单个非法 kind 不再枪毙整场，而是丢弃该物体并告警；
  // 只要还有合法物体，场景整体成功（物理表达式仍按整场校验，不会算错）。
  const oneBad = baseScene();
  oneBad.objects = [{ kind: 'torus', at: [0, 0, 0] }, { kind: 'sphere', r: 0.3, at: [1, 0, 0] }];
  const oneBadR = scene.validateLabSceneSpec(oneBad);
  assert.equal(oneBadR.ok, true, oneBadR.ok ? '' : oneBadR.reason);
  assert.equal(oneBadR.spec.objects.length, 1, '非法 kind 的物体应被丢弃');
  assert.ok(oneBadR.warnings.some((w) => /torus|不支持|忽略/.test(w)), `应告警说明丢弃了物体，实际：${oneBadR.warnings.join(' | ')}`);

  // 全部物体都是非法 kind → 丢弃后场景为空 → 仍整份拒绝
  const allBadR = scene.validateLabSceneSpec(badKind);
  assert.equal(allBadR.ok, false);
  assert.match(allBadR.reason, /torus|支持 kind/);

  const notObj = scene.validateLabSceneSpec('nope');
  assert.equal(notObj.ok, false);

  const noTitle = baseScene();
  noTitle.title = '';
  assert.match(scene.validateLabSceneSpec(noTitle).reason, /title/);
});

test('场景：state 与参数重名、derivs 长度不匹配都被拒绝', () => {
  const clash = baseScene();
  clash.motion.state = ['theta', 'v'];
  clash.motion.init = [0, 0];
  assert.match(scene.validateLabSceneSpec(clash).reason, /重名/);

  const lenMismatch = baseScene();
  lenMismatch.motion.derivs = ['v'];
  assert.match(scene.validateLabSceneSpec(lenMismatch).reason, /等长/);
});

test('场景：颜色非法回落默认值，控制字符被清掉', () => {
  const s = baseScene();
  s.objects[1].color = 'red; drop table';
  s.brief = '正常\u0000文字';
  const r = scene.validateLabSceneSpec(s);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.match(r.spec.objects[1].color, /^#[0-9a-f]{6}$/);
  assert.equal(r.spec.brief, '正常 文字');
});

// ——————————————————————————————————————————————
// ②' 模型回复解析：代码特征拒绝 + 从噪声里找 JSON
// ——————————————————————————————————————————————

test('解析：夹在解说文字与 ``` 代码块里的 JSON 能取出来', () => {
  const text = `好的，这道题是斜面滑块。\n\`\`\`json\n${JSON.stringify(baseScene())}\n\`\`\`\n希望有帮助。`;
  const r = scene.parseLabSceneSpec(text);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.spec.title, '斜面上的木块');
});

test('解析：含代码 / 标记语言直接拒绝', () => {
  for (const bad of [
    '{"title":"x","objects":[{"kind":"box"}]} <script>alert(1)</script>',
    'const f = () => 1; {"title":"x"}',
    '{"title":"x","principle":"new Function(\'1\')"}',
  ]) {
    const r = scene.parseLabSceneSpec(bad);
    assert.equal(r.ok, false, `必须拒绝：${bad}`);
  }
});

test('解析：不是 JSON / 空回复给出明确原因', () => {
  assert.match(scene.parseLabSceneSpec('我不知道').reason, /没有 JSON/);
  assert.match(scene.parseLabSceneSpec('').reason, /没有回复内容/);
});

test('解析：多段 JSON 里挑出第一个能通过校验的', () => {
  const text = `先给个草案 {"title":"草案","params":[]}\n最终版：${JSON.stringify(baseScene())}`;
  const r = scene.parseLabSceneSpec(text);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.spec.title, '斜面上的木块');
});

// ——————————————————————————————————————————————
// ③ 通用 RK4：与解析解对照
// ——————————————————————————————————————————————

const runFor = (spec, params, total, dt = 1 / 60) => {
  let state = sim.initialSceneState(spec, params);
  let t = 0;
  while (t < total - 1e-9) {
    const h = Math.min(dt, total - t);
    state = sim.advanceScene(spec, params, state, t, h);
    t += h;
  }
  return { state, t };
};

test('RK4：自由落体与解析解 ½gt² 一致', () => {
  const s = {
    title: '自由落体',
    params: [{ key: 'g', min: 1, max: 20, def: 9.8 }],
    objects: [{ kind: 'sphere', r: 0.3, at: [0, '5-h', 0] }],
    motion: { state: ['h', 'vh'], init: [0, 0], derivs: ['vh', 'g'] },
    readouts: [{ label: '下落高度', expr: 'h' }],
  };
  const r = scene.validateLabSceneSpec(s);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  const { state } = runFor(r.spec, { g: 9.8 }, 1.0);
  assert.ok(Math.abs(state[0] - 0.5 * 9.8) < 1e-3, `h=${state[0]} 应≈4.9`);
  assert.ok(Math.abs(state[1] - 9.8) < 1e-3, `vh=${state[1]} 应≈9.8`);
});

test('RK4：简谐振动保周期（与解析解逐点对照）', () => {
  const s = {
    title: '弹簧振子',
    params: [{ key: 'w', min: 1, max: 8, def: 2 }],
    objects: [{ kind: 'sphere', r: 0.2, at: ['x', 0, 0] }],
    motion: { state: ['x', 'vx'], init: [1, 0], derivs: ['vx', '-w*w*x'] },
    readouts: [{ label: '位移', expr: 'x' }],
  };
  const r = scene.validateLabSceneSpec(s);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  const w = 2;
  for (const T of [0.5, 1.5, 3.0]) {
    const { state } = runFor(r.spec, { w }, T);
    assert.ok(Math.abs(state[0] - Math.cos(w * T)) < 5e-3, `T=${T} 时 x=${state[0]} 应≈${Math.cos(w * T)}`);
  }
});

test('RK4：导数可以依赖时间 t（时变受迫振动）', () => {
  const s = {
    title: '受迫振动',
    params: [{ key: 'w', min: 1, max: 4, def: 1 }],
    objects: [{ kind: 'sphere', r: 0.2, at: ['x', 0, 0] }],
    motion: { state: ['x', 'vx'], init: [0, 0], derivs: ['vx', '-w*w*x+cos(t)'] },
    readouts: [],
  };
  const r = scene.validateLabSceneSpec(s);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  // w=1 时解析解 x = (sin t − t cos t)/2 的一半... 直接用另一个独立写法核对：
  // 令 w=1，方程 x'' + x = cos t，特解 x = (t/2) sin t，初值 x(0)=0, x'(0)=0
  const { state } = runFor(r.spec, { w: 1 }, 2.0);
  const expect = (2 / 2) * Math.sin(2); // x = (t/2) sin t，t=2
  assert.ok(Math.abs(state[0] - expect) < 5e-2, `x=${state[0]} 应≈${expect}`);
  // 关键：如果 t 没被推进（fix6 修过的 bug），结果会退化成无驱动 → 恒为 0
  assert.ok(Math.abs(state[0]) > 0.5, '若 t 未传入，结果会恒为 0，说明时变导数没生效');
});

test('RK4：细分子步保证参数极端时不发散到 Infinity', () => {
  const s = {
    title: '极端参数',
    params: [{ key: 'k', min: 1, max: 5000, def: 5000 }],
    objects: [{ kind: 'sphere', r: 0.2, at: [0, 'x', 0] }],
    motion: { state: ['x', 'vx'], init: [1, 0], derivs: ['vx', '-k*x'] },
    readouts: [],
  };
  const r = scene.validateLabSceneSpec(s);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  const { state } = runFor(r.spec, { k: 5000 }, 0.5);
  assert.ok(state.every((v) => Number.isFinite(v)), `状态出现非有限值：${state}`);
});

test('停止条件与读数：按表达式真算，NaN 显示「—」而不是 0', () => {
  const r = scene.validateLabSceneSpec(baseScene());
  assert.equal(r.ok, true);
  const spec = r.spec;
  assert.equal(sim.sceneIsDynamic(spec), true);

  assert.equal(sim.sceneStopped(spec, { theta: 30, mu: 0.2 }, [0, 0], 0), false);
  assert.equal(sim.sceneStopped(spec, { theta: 30, mu: 0.2 }, [7, 1], 1), true);

  const ro = sim.sceneReadouts(spec, { theta: 30, mu: 0.2 }, [1.5, 2.0], 0.5);
  assert.equal(ro.length, 2);
  const a = ro[0].value;
  assert.ok(typeof a === 'number' && a > 3 && a < 5, `加速度应≈3.2，实际 ${a}`);
  assert.equal(ro[1].value, 1.5, '位移读数直接取状态');

  const nanScene = scene.validateLabSceneSpec({
    title: '坏读数',
    params: [],
    objects: [{ kind: 'sphere', r: 1 }],
    readouts: [{ label: '坏', expr: 'sqrt(-1)' }],
  });
  assert.equal(nanScene.ok, true);
  const nanRo = sim.sceneReadouts(nanScene.spec, {}, [], 0);
  assert.equal(nanRo[0].value, '—');
});

test('静态场景：无 motion 时 isDynamic=false，advanceScene 返回空数组不崩', () => {
  const r = scene.validateLabSceneSpec({
    title: '几何演示',
    params: [{ key: 'a', min: 0, max: 5, def: 2 }],
    objects: [{ kind: 'box', size: ['a', 1, 1], at: [0, 0, 0] }],
    readouts: [{ label: '边长', expr: 'a' }],
  });
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(sim.sceneIsDynamic(r.spec), false);
  assert.deepEqual(sim.advanceScene(r.spec, { a: 2 }, [], 0, 0.016), []);
});

// ——————————————————————————————————————————————
// ④ 真接线：主进程与渲染层
// ——————————————————————————————————————————————

test('接线：主进程走 runAiScene（读题生成），不再残留选题主链路', () => {
  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /function runAiScene/, '必须存在 runAiScene');
  assert.match(ipc, /buildSceneSystemPrompt\(\)/, '必须用场景提示词');
  assert.match(ipc, /parseLabSceneSpec\(/, '必须用场景解析');
  assert.match(ipc, /validateLabSceneSpec\(/, '生成后必须二次校验');
  assert.match(ipc, /scene: spec/, '成功的会话必须带上 scene');
  assert.doesNotMatch(ipc, /runAiLabPick/, '选题主链路必须移除');
  assert.doesNotMatch(ipc, /buildLabSystemPrompt/, '选题提示词必须移除');
  assert.doesNotMatch(ipc, /parseAiLabPick/, '选题解析必须移除');
});

test('接线：生成中只弹小窗，生成结束必有可验证的实验台（Vbeta-fix4）', () => {
  const ipc = read('src/main/ipc.ts');
  const open = ipc.slice(ipc.indexOf('function handleOpenLab'));
  assert.doesNotMatch(open, /windows\.showLab\(pending\)/, '不许再抢先弹内置实验大窗');
  assert.match(open, /showLabProgress\(/, '生成期间显示「生成中」小窗');
  // fix4：失败也必须落到一个可玩窗口，否则老师点完球「窗口都消失了，验证都没法」
  assert.match(open, /if \(labSession\) windows\.showLab\(labSession\)/, '生成结束（含失败）都要开实验台');
  assert.doesNotMatch(open, /if \(r\.ok && labSession\)/, '不能只在成功时开窗');
  assert.match(open, /void runAiScene\(deps, gen, signal, forceRefresh\)/, '必须后台生成（fix16 代次 + fix6 强制刷新）');
  assert.match(open, /\.then\(settle\)/, '成功与失败统一收口到 settle');
  assert.match(open, /labGeneratingPending = false/, '收尾必须无条件复位，状态机不能卡在生成中');
  assert.match(open, /labAutoAi !== false/, '必须受开关控制');
  // 失败分支不得清空当前实验
  assert.doesNotMatch(open, /catch[\s\S]{0,200}labSession = base/, '失败时不能把实验清回内置');
});

test('接线：渲染层能建生成场景、推进物理、显示读数', () => {
  const win = read('src/renderer/components/LabWindow.tsx');
  assert.match(win, /createGeneratedScene/, '必须能建生成场景');
  assert.match(win, /validateLabSceneSpec\(s\.scene/, '收到 scene 必须二次校验');
  assert.match(win, /advanceScene\(/, '必须按 motion 推进');
  assert.match(win, /sceneReadouts\(/, '必须按 readouts 显示');
  assert.match(win, /sceneStopped\(/, '必须响应停止条件');

  const gen = read('src/renderer/lab/generated-scene.ts');
  for (const kind of ['box', 'sphere', 'cylinder', 'plane', 'line', 'arrow', 'axes', 'label']) {
    assert.match(gen, new RegExp(`'${kind}'`), `渲染器必须支持 kind=${kind}`);
  }
  // 断言的是「真实代码里没有动态求值」，不是「文件里没有这两个词」——
  // 注释里会提到 eval / new Function（正是解释为什么不用它们），必须先把注释和字符串剥掉
  const code = gen
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
  assert.doesNotMatch(code, /\bnew\s+Function\b/, '渲染层不得使用 new Function');
  // 排除 `c.expr.eval(env)` —— 那是我们自己的解释器对象的方法名，不是全局 eval
  assert.doesNotMatch(code, /(^|[^.\w])eval\s*\(/, '渲染层不得调用全局 eval');
});

test('接线：合同层允许 scene 透传，默认开启自动生成，设置页可见', () => {
  const types = read('src/shared/types.ts');
  assert.match(types, /scene\?: unknown/, 'LabSession 必须能携带 scene');
  assert.match(types, /labAutoAi: boolean/);

  const store = read('src/main/store.ts');
  assert.match(store, /labAutoAi: true/, '默认必须开启');
  assert.match(store, /typeof merged\.labAutoAi !== 'boolean'/, '脏值必须回落默认');

  const reg = read('src/renderer/components/settings/registry.ts');
  assert.match(reg, /general\.labAutoAi/, '开关必须进可见性总表');

  const general = read('src/renderer/components/settings/GeneralGroup.tsx');
  assert.match(general, /settingId="general\.labAutoAi"/, '开关必须真的画出来');

  const inv = JSON.parse(read('docs/ui-inventory.json'));
  const ids = JSON.stringify(inv);
  assert.match(ids, /general\.labAutoAi/, '清单里必须有这一项');
});
