/**
 * lab-motion-scale.test.mjs —— Vbeta-fix11 3D 动态仿真尺度护栏回归。
 *
 * 复现「电子在交变电场中运动」截图里的读数失控 bug：模型把真实电子常量（e=1.6e-19、
 * m=9.1e-31）塞进 motion 导数、且忘了让驱动随时间 t 交变，导致 RK4 积分出的速度/位移
 * 以 1e11~1e31 量级单调发散（速度超光速、位移飞出宇宙）。
 *
 * 本测试保证：
 *   A. 此类失控场景会被 checkMotionRunaway 检出（warnings 含"失控"），老师能在说明里看到；
 *   B. 改用示意归一化参数 + cos(2*pi*t/T) 交变驱动后，读数有界、不再有失控告警；
 *   C. 合法的快速运动（抛体、阻尼简谐）不被误判为失控（护栏不误伤）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const SRC = '/root/.codebuddy/artifact/2f8a7d30-9c21-4f0b-1d6d-9a6433ce8000/aibar/ex/AiBAR-源码-Vbeta/source';
const S = require(`${SRC}/dist-electron/shared/lab-scene.js`);
const SIM = require(`${SRC}/dist-electron/shared/lab-sim.js`);
const parse = S.parseLabSceneSpec;
const { advanceScene, sceneReadouts, initialSceneState } = SIM;

// 实体≥4 的通用外壳（axes 不算实体，需另配实体球/板）
function shell(extra = []) {
  return [
    { kind: 'box', at: ['-3', 0, 0], size: [0.2, 4, 4], color: '#4488ff' },
    { kind: 'box', at: ['3', 0, 0], size: [0.2, 4, 4], color: '#ff4466' },
    { kind: 'sphere', at: ['0', 0, 0], radius: 0.25, color: '#ffffff' },
    { kind: 'sphere', at: ['-3', 1.8, 0], radius: 0.2, color: '#ffcc44' },
    { kind: 'axes', at: [0, 0, 0] },
    ...extra,
  ];
}

// A. 出错场景：真实电子常量 + 恒定加速度（漏写 t 依赖 → 单向逃逸）
const broken = JSON.stringify({
  title: '电子在交变电场中运动', subject: 'physics',
  brief: '电子在两平行板间受交变电压作用', principle: 'a = eU0/(md)', hint: '拖动 U0/T/d 观察',
  params: [
    { key: 'U0', label: '电压幅度 U₀', min: 0.1, max: 10, step: 0.1, def: 5, unit: 'V' },
    { key: 'T', label: '周期 T', min: 0.1, max: 5, step: 0.1, def: 1, unit: 's' },
    { key: 'd', label: '板间距 d', min: 0.1, max: 3, step: 0.1, def: 1, unit: 'm' },
    { key: 'e', label: '电子电荷 e', min: 1e-19, max: 2e-19, step: 1e-20, def: 1.6e-19, unit: 'C' },
    { key: 'm', label: '电子质量 m', min: 9e-32, max: 1e-30, step: 1e-32, def: 9.1e-31, unit: 'kg' },
  ],
  objects: shell(),
  motion: { state: ['x', 'v'], init: [0, 0], derivs: ['v', 'e*U0/(m*d)'] },
  readouts: [
    { label: '加速度', expr: 'e*U0/(m*d)', unit: 'm/s²' },
    { label: '速度', expr: 'v', unit: 'm/s' },
    { label: '位移', expr: 'x', unit: 'm' },
  ],
});

// B. 整改后：示意归一化参数 + cos 交变驱动
const fixed = JSON.stringify({
  title: '电子在交变电场中运动（示意）', subject: 'physics',
  brief: '演示电子在交变电场中的往复运动', principle: 'a = a0·cos(2πt/T)', hint: '拖动 a0/T 观察',
  params: [
    { key: 'a0', label: '加速度幅值 a₀', min: 1, max: 20, step: 1, def: 10, unit: 'm/s²' },
    { key: 'T', label: '周期 T', min: 0.2, max: 5, step: 0.1, def: 1, unit: 's' },
  ],
  objects: shell(),
  motion: { state: ['x', 'v'], init: [0, 0], derivs: ['v', 'a0*cos(2*pi*t/T)'] },
  readouts: [
    { label: '加速度', expr: 'a0*cos(2*pi*t/T)', unit: 'm/s²' },
    { label: '速度', expr: 'v', unit: 'm/s' },
    { label: '位移', expr: 'x', unit: 'm' },
  ],
});

// C. 合法快速运动：抛体（大初速，但有界）
const projectile = JSON.stringify({
  title: '抛体运动', subject: 'physics',
  brief: '以初速度抛出', principle: 'x=v0·cosθ·t, y=v0·sinθ·t-0.5·g·t²', hint: '拖动 v0/θ',
  params: [
    { key: 'v0', label: '初速度 v₀', min: 1, max: 40, step: 1, def: 20, unit: 'm/s' },
    { key: 'theta', label: '倾角 θ', min: 5, max: 80, step: 1, def: 45, unit: '°' },
    { key: 'g', label: '重力加速度 g', min: 1, max: 20, step: 0.1, def: 9.8, unit: 'm/s²' },
  ],
  objects: shell([{ kind: 'sphere', at: ['x', 'y', 0], radius: 0.25, color: '#88ff88' }]),
  motion: {
    state: ['x', 'y', 'vx', 'vy'],
    init: [0, 0, 'v0*cos(theta*pi/180)', 'v0*sin(theta*pi/180)'],
    derivs: ['vx', 'vy', '0', '-g'],
  },
  readouts: [
    { label: '水平速度', expr: 'vx', unit: 'm/s' },
    { label: '竖直速度', expr: 'vy', unit: 'm/s' },
    { label: '高度', expr: 'y', unit: 'm' },
  ],
});

// D. 合法：阻尼简谐振动（状态变量互相耦合，有界）
const shm = JSON.stringify({
  title: '弹簧振子', subject: 'physics',
  brief: '阻尼简谐振动', principle: 'x″ = -k·x - b·v', hint: '拖动 k/b',
  params: [
    { key: 'k', label: '劲度系数 k', min: 1, max: 20, step: 1, def: 5 },
    { key: 'b', label: '阻尼 b', min: 0, max: 5, step: 0.1, def: 0.5 },
  ],
  objects: shell([{ kind: 'sphere', at: ['x', 0, 0], radius: 0.25, color: '#88ffcc' }]),
  motion: { state: ['x', 'v'], init: ['2', '0'], derivs: ['v', '-k*x - b*v'] },
  readouts: [
    { label: '位移', expr: 'x', unit: 'm' },
    { label: '速度', expr: 'v', unit: 'm/s' },
  ],
});

function maxReadoutAbs(spec, seconds) {
  const params = {};
  for (const p of spec.params) params[p.key] = p.def;
  let st = initialSceneState(spec, params);
  let t = 0;
  let maxAbs = 0;
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps; i += 1) {
    st = advanceScene(spec, params, st, t, 1 / 60);
    t += 1 / 60;
    for (const ro of sceneReadouts(spec, params, st, t)) {
      const v = Math.abs(Number(ro.value));
      if (Number.isFinite(v) && v > maxAbs) maxAbs = v;
    }
  }
  return maxAbs;
}

test('A. 失控场景被检出：warnings 含"失控"', () => {
  const r = parse(broken, { requireRich: true });
  assert.ok(r.ok, `应解析成功，实得: ${r.reason}`);
  assert.ok(
    (r.warnings || []).some((w) => w.includes('失控')),
    `应有失控告警，warnings=${JSON.stringify(r.warnings)}`,
  );
});

test('B. 归一化+cos交变：无失控告警且读数有界', () => {
  const r = parse(fixed, { requireRich: true });
  assert.ok(r.ok, `应解析成功，实得: ${r.reason}`);
  assert.ok(
    !(r.warnings || []).some((w) => w.includes('失控')),
    `不应有失控告警，warnings=${JSON.stringify(r.warnings)}`,
  );
  const maxAbs = maxReadoutAbs(r.spec, 2);
  assert.ok(maxAbs < 100, `读数应保持在合理量级，实得 maxAbs=${maxAbs}`);
});

test('C. 抛体：合法快速运动不被误判失控', () => {
  // 抛体读数引用的是状态变量（vx/vy/y），不要求 rich；此处只验证护栏不误伤
  const r = parse(projectile, { requireRich: false });
  assert.ok(r.ok, r.reason);
  assert.ok(
    !(r.warnings || []).some((w) => w.includes('失控')),
    `抛体不应误判，warnings=${JSON.stringify(r.warnings)}`,
  );
  const maxAbs = maxReadoutAbs(r.spec, 3);
  assert.ok(maxAbs < 500, `抛体读数应有界，实得 maxAbs=${maxAbs}`);
});

test('D. 阻尼简谐：有界耦合不被误判失控', () => {
  // 简谐读数引用的是状态变量（x/v），不要求 rich；此处只验证护栏不误伤
  const r = parse(shm, { requireRich: false });
  assert.ok(r.ok, r.reason);
  assert.ok(
    !(r.warnings || []).some((w) => w.includes('失控')),
    `简谐不应误判，warnings=${JSON.stringify(r.warnings)}`,
  );
  const maxAbs = maxReadoutAbs(r.spec, 5);
  assert.ok(maxAbs < 10, `简谐读数应有界衰减，实得 maxAbs=${maxAbs}`);
});
