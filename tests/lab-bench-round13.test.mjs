/**
 * lab-bench-round13.test.mjs —— 第 13 轮「持续出题 → 生成实验 → 校验质量 → 优化」基准套题。
 *
 * 与 lab-benchmark.test.mjs（golden 基线）互补：本文件全是**全新**题，覆盖
 * 力学（抛体 / 斜面 / 阿特伍德机 / 单摆简谐）、圆周与振动、交变电场、
 * LC 振荡、RC 充电、化学 3D 分子（键长 / 键角可拖）、数学立体、生物酶动力学、
 * 数学种群增长。每题都是「模型应当输出的原始 scene JSON」离线 fixture。
 *
 * harness 逐题做四件生产链路同款校验：
 *   ① 真实编译产物 parseLabSceneSpec（2D 走 rescuePlane，3D 走 requireRich）；
 *   ② 校验质量：无拒绝、无死控件、读数变量全声明、无 bogus 自动补参；
 *   ③ 仿真干跑：默认参数 + 参数边界扫掠 + 长时间步进，读数 / 状态必须有界；
 *   ④ 3D 题：requireRich 通过 + 每个拖动手柄能解析成有效轨道 + 几何引用被拖参数。
 *
 * 任何一题失败都意味着「生成准确 / 质量无误」这一轮不达标，必须定位根因
 * （提示词缺口 or 校验护栏漏洞）并最小修复，绝不通过放宽物理校验蒙混过关。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SRC = '/root/.codebuddy/artifact/2f8a7d30-9c21-4f0b-1d6d-9a6433ce8000/aibar/ex/AiBAR-源码-Vbeta/source';
const S = require(`${SRC}/dist-electron/shared/lab-scene.js`);
const A = require(`${SRC}/dist-electron/shared/lab-audit.js`);
const E = require(`${SRC}/dist-electron/shared/lab-expr.js`);
const D = require(`${SRC}/dist-electron/shared/lab-drag3d.js`);
const M = require(`${SRC}/dist-electron/shared/lab-sim.js`);

const RESERVED = new Set(['t', 'pi', 'e']);

// ───────────────────────────── 全新题集（模型原始 spec） ─────────────────────────────

/** @type {Array<{id:string, discipline:string, view:'2d'|'3d', json:any, expect?:{drags?:number}}>} */
const BENCH = [
  // 1. 力学·单摆小角度简谐（2D 动态，读数引用 state 变量 theta）
  {
    id: 'r13-pendulum-shm', discipline: 'physics', view: '2d',
    json: {
      title: '单摆的小角度振动', subject: 'physics', view: '2d',
      brief: '摆长 L 的单摆做小角度摆动，摆角 theta 随时间按余弦变化', principle: 'T=2π√(L/g)，θ(t)=θ0·cos(√(g/L)·t)',
      hint: '拖动摆长 L，观察周期怎么变',
      params: [
        { key: 'L', label: '摆长', min: 0.3, max: 3, step: 0.1, def: 1, unit: 'm' },
        { key: 'g', label: '重力加速度', min: 1, max: 20, step: 0.1, def: 9.8, unit: 'm/s²' },
      ],
      plane: {
        elements: [
          { id: 'pivot', kind: 'circle', at: [400, 80], label: '悬点' },
          { id: 'rod', kind: 'line', at: [400, 80], to: ['400+220*sin(theta)', '80+220*cos(theta)'] },
          { id: 'bob', kind: 'circle', at: ['400+220*sin(theta)', '80+220*cos(theta)'], label: '摆球' },
        ],
        wires: [],
        readouts: [
          { label: '当前摆角', expr: 'theta*180/pi', unit: '°' },
          { label: '周期', expr: '2*pi*sqrt(L/g)', unit: 's' },
        ],
      },
      motion: { state: ['theta', 'omega'], init: ['0.2', 0], derivs: ['omega', '-(g/L)*theta'] },
    },
  },

  // 2. 力学·阿特伍德机（2D 静态）
  {
    id: 'r13-atwood', discipline: 'physics', view: '2d',
    json: {
      title: '阿特伍德机', subject: 'physics', view: '2d',
      brief: '滑轮两端挂着质量 m1 与 m2 的物体，求加速度与绳张力', principle: 'a=(m2-m1)g/(m1+m2)，T=2m1m2g/(m1+m2)',
      hint: '把 m2 调到远大于 m1，加速度接近 g',
      params: [
        { key: 'm1', label: '左物块质量', min: 0.5, max: 10, step: 0.1, def: 2, unit: 'kg' },
        { key: 'm2', label: '右物块质量', min: 0.5, max: 10, step: 0.1, def: 5, unit: 'kg' },
        { key: 'g', label: '重力加速度', min: 1, max: 20, step: 0.1, def: 9.8, unit: 'm/s²' },
      ],
      plane: {
        elements: [
          { id: 'pulley', kind: 'circle', at: [480, 140], label: '定滑轮' },
          { id: 'left', kind: 'box', at: [300, 320], label: 'm1' },
          { id: 'right', kind: 'box', at: [660, 320], label: 'm2' },
        ],
        wires: [{ points: [[300, 140], [480, 140], [660, 140], [660, 320]] }],
        readouts: [
          { label: '加速度 a', expr: '(m2-m1)*g/(m1+m2)', unit: 'm/s²' },
          { label: '绳张力 T', expr: '2*m1*m2*g/(m1+m2)', unit: 'N' },
        ],
      },
    },
  },

  // 3. 力学·水平抛体射程（2D 静态）
  {
    id: 'r13-horizontal-projectile', discipline: 'physics', view: '2d',
    json: {
      title: '平抛运动射程', subject: 'physics', view: '2d',
      brief: '从高 h 处以水平初速度 v0 抛出一个小球，求飞行时间与水平射程', principle: 't=√(2h/g)，R=v0·t',
      hint: '增大初速度 v0，射程线性变大',
      params: [
        { key: 'v0', label: '水平初速度', min: 1, max: 30, step: 0.5, def: 12, unit: 'm/s' },
        { key: 'h', label: '抛出高度', min: 1, max: 200, step: 1, def: 45, unit: 'm' },
        { key: 'g', label: '重力加速度', min: 1, max: 20, step: 0.1, def: 9.8, unit: 'm/s²' },
      ],
      plane: {
        elements: [
          { id: 'ball', kind: 'circle', at: [120, 120], label: '小球' },
          { id: 'ground', kind: 'line', at: [80, 500], to: [880, 0] },
          { id: 'path', kind: 'curve', at: [120, 120], expr: '120+400*x', x0: 0, x1: 1 },
        ],
        wires: [],
        readouts: [
          { label: '飞行时间', expr: 'sqrt(2*h/g)', unit: 's' },
          { label: '水平射程', expr: 'v0*sqrt(2*h/g)', unit: 'm' },
        ],
      },
    },
  },

  // 4. 电学·交变电场中的往复运动（2D 动态，导数显式依赖 t，读数引用 state x）
  {
    id: 'r13-ac-field', discipline: 'physics', view: '2d',
    json: {
      title: '交变电场中的往复运动', subject: 'physics', view: '2d',
      brief: '带电粒子在交变电场中受力 a=a0·cos(2πt/T)，从静止开始往复振动', principle: 'a(t)=a0·cos(2πt/T)，振幅=a0/ω²，ω=2π/T',
      hint: '调大周期 T，粒子摆动的幅度变大',
      params: [
        { key: 'a0', label: '加速度幅值', min: 1, max: 20, step: 0.5, def: 10, unit: 'm/s²' },
        { key: 'T', label: '交变周期', min: 0.5, max: 4, step: 0.1, def: 2, unit: 's' },
      ],
      plane: {
        elements: [
          { id: 'top', kind: 'line', at: [120, 140], to: [720, 0], label: '上极板' },
          { id: 'bot', kind: 'line', at: [120, 460], to: [720, 0], label: '下极板' },
          { id: 'particle', kind: 'circle', at: ['100+400*(0.5+x/6)', 300], label: '粒子' },
          { id: 'arrow', kind: 'arrow', at: [180, 300], to: [60, 0] },
        ],
        wires: [],
        readouts: [
          { label: '振动振幅', expr: 'a0*T*T/(4*pi*pi)', unit: 'm' },
          { label: '最大速度', expr: 'a0*T/(2*pi)', unit: 'm/s' },
          { label: '当前位移', expr: 'x', unit: 'm' },
        ],
      },
      motion: { state: ['x', 'v'], init: [0, 0], derivs: ['v', 'a0*cos(2*pi*t/T)'] },
    },
  },

  // 5. 电学·LC 振荡电路（2D 动态，状态耦合，读数引用 state q）
  {
    id: 'r13-lc-oscillator', discipline: 'physics', view: '2d',
    json: {
      title: 'LC 电磁振荡', subject: 'physics', view: '2d',
      brief: '电感 L 与电容 Cp 组成振荡回路，初始电荷 Q0，求振荡周期与最大电流', principle: 'T=2π√(LC)，Imax=Q0/√(LC)',
      hint: '增大电感 L，周期变长',
      params: [
        { key: 'L', label: '电感', min: 0.2, max: 3, step: 0.1, def: 1, unit: 'H' },
        { key: 'Cp', label: '电容', min: 0.2, max: 3, step: 0.1, def: 1, unit: 'F' },
        { key: 'Q0', label: '初始电荷', min: 0.2, max: 3, step: 0.1, def: 1, unit: 'C' },
      ],
      plane: {
        elements: [
          { id: 'cap', kind: 'box', at: [260, 300], label: '电容' },
          { id: 'coil', kind: 'curve', at: [660, 300], expr: 'sin(6*x)', x0: 0, x1: 6 },
        ],
        wires: [{ points: [[260, 300], [460, 160], [660, 300]] }],
        readouts: [
          { label: '振荡周期', expr: '2*pi*sqrt(L*Cp)', unit: 's' },
          { label: '最大电流', expr: 'Q0/sqrt(L*Cp)', unit: 'A' },
          { label: '当前电荷', expr: 'q', unit: 'C' },
        ],
      },
      motion: { state: ['q', 'i'], init: ['Q0', 0], derivs: ['i', '-q/(L*Cp)'] },
    },
  },

  // 6. 化学·水分子键长键角可拖（3D，drags，requireRich）
  {
    id: 'r13-water-3d', discipline: 'chemistry', view: '3d',
    json: {
      title: '水分子的键长与键角', subject: 'chemistry', view: '3d',
      brief: '拖动 3D 图上的手柄改变 O–H 键长 bond 与键角 ang', principle: 'H₂O 键角约 104.5°，H···H 距离=2·bond·sin(ang/2)',
      hint: '拖黄色手柄，两个氢原子与键一起张合',
      view: '3d',
      params: [
        { key: 'bond', label: 'O–H 键长', min: 0.6, max: 2.4, step: 0.05, def: 0.96, unit: 'Å' },
        { key: 'ang', label: '键角', min: 90, max: 120, step: 0.5, def: 104.5, unit: '°' },
      ],
      objects: [
        { kind: 'sphere', at: [0, 0, 0], size: [0.7, 0.7, 0.7], color: '#ff6b6b' },
        { kind: 'sphere', at: ['bond*sin(ang*pi/360)', 'bond*cos(ang*pi/360)', 0], size: [0.45, 0.45, 0.45], color: '#ffffff' },
        { kind: 'sphere', at: ['-bond*sin(ang*pi/360)', 'bond*cos(ang*pi/360)', 0], size: [0.45, 0.45, 0.45], color: '#ffffff' },
        { kind: 'line', points: [[0, 0, 0], ['bond*sin(ang*pi/360)', 'bond*cos(ang*pi/360)', 0]], color: '#ffd166' },
        { kind: 'line', points: [[0, 0, 0], ['-bond*sin(ang*pi/360)', 'bond*cos(ang*pi/360)', 0]], color: '#ffd166' },
        { kind: 'cylinder', at: [0, -1, 0], r: 0.25, h: 1.6, color: '#7fd1ff' },
        { kind: 'plane', at: [0, -2, 0], size: [6, 0.1, 6], color: '#4b6b8a' },
        { kind: 'label', text: 'O', at: [0, 0.9, 0] },
      ],
      readouts: [
        { label: 'O–H 键长', expr: 'bond', unit: 'Å' },
        { label: 'H···H 距离', expr: '2*bond*sin(ang*pi/360)', unit: 'Å' },
      ],
      drags: [
        { param: 'bond', at: ['bond*1.8', 0, 0], from: [0, 0, 0], to: [4, 0, 0], label: '拖动改键长' },
        { param: 'ang', from: [2, 0, 0], to: [4, 0, 0], label: '拖动改键角' },
      ],
    },
    expect: { drags: 2 },
  },

  // 7. 数学·圆柱体积与表面积（3D，drags，requireRich）
  {
    id: 'r13-cylinder-3d', discipline: 'math', view: '3d',
    json: {
      title: '圆柱的体积与表面积', subject: 'math', view: '3d',
      brief: '底面半径 r、高 h 的圆柱，求体积与表面积', principle: 'V=πr²h，S=2πr²+2πrh',
      hint: '拖动手柄改变圆柱的高 h',
      view: '3d',
      params: [
        { key: 'r', label: '底面半径', min: 0.5, max: 4, step: 0.1, def: 2 },
        { key: 'h', label: '高', min: 1, max: 6, step: 0.1, def: 3 },
      ],
      objects: [
        { kind: 'cylinder', at: [0, 0, 0], r: 'r', h: 'h', color: '#88aaff' },
        { kind: 'sphere', at: ['r+2.5', 0, 0], size: [0.6, 0.6, 0.6], color: '#ffcc00' },
        { kind: 'box', at: ['-r-2.5', 0, 0], size: [0.6, 0.6, 0.6], color: '#ff6688' },
        { kind: 'plane', at: [0, '-h/2-0.3', 0], size: [12, 0.1, 12], color: '#cccccc' },
        { kind: 'line', points: [[0, '-h/2', 0], [0, 'h/2', 0]], color: '#7fd1ff' },
        { kind: 'label', text: 'h', at: [0.4, 'h/2', 0] },
      ],
      readouts: [
        { label: '体积 V', expr: 'pi*r*r*h' },
        { label: '表面积 S', expr: '2*pi*r*r+2*pi*r*h' },
      ],
      drags: [
        { param: 'h', at: [0, 'h/2', 0], from: [0, 0, 0], to: [0, 6, 0], label: '拖动改圆柱高' },
      ],
    },
    expect: { drags: 1 },
  },

  // 8. 生物·酶促反应米氏方程（2D 函数关系示意）
  {
    id: 'r13-enzyme-mm', discipline: 'biology', view: '2d',
    json: {
      title: '酶促反应的米氏曲线', subject: 'biology', view: '2d',
      brief: '最大反应速率 Vmax、米氏常数 Km，底物浓度 S 时的反应速度是多少', principle: 'v=Vmax·S/(Km+S)',
      hint: '当 S=Km 时，反应速度恰好是 Vmax 的一半',
      params: [
        { key: 'Vmax', label: '最大反应速率', min: 20, max: 200, step: 5, def: 100, unit: 'μmol/min' },
        { key: 'Km', label: '米氏常数', min: 0.5, max: 10, step: 0.1, def: 2, unit: 'mmol/L' },
      ],
      plane: {
        elements: [
          { id: 'curve', kind: 'curve', at: [480, 380], expr: 'Vmax*x/(Km+x)', x0: 0, x1: 10 },
          { id: 'mark', kind: 'circle', at: [480, 200], label: 'S=Km' },
        ],
        wires: [],
        readouts: [
          { label: 'S=Km 时速度', expr: 'Vmax/2', unit: 'μmol/min' },
          { label: 'S=5 时速度', expr: 'Vmax*5/(Km+5)', unit: 'μmol/min' },
        ],
      },
    },
  },

  // 9. 数学·逻辑斯谛种群增长（2D 动态，读数引用 state N）
  {
    id: 'r13-logistic', discipline: 'math', view: '2d',
    json: {
      title: '逻辑斯谛种群增长', subject: 'math', view: '2d',
      brief: '内禀增长率 r、环境容纳量 K、初始种群 N0，种群数量随时间趋于 K', principle: 'dN/dt=rN(1−N/K)，最大增长速率在 N=K/2 处',
      hint: '把 K 调大，种群最终稳定值更高',
      params: [
        { key: 'r', label: '内禀增长率', min: 0.1, max: 1.5, step: 0.05, def: 0.5 },
        { key: 'K', label: '环境容纳量', min: 20, max: 500, step: 10, def: 100 },
        { key: 'N0', label: '初始种群', min: 1, max: 50, step: 1, def: 10 },
      ],
      plane: {
        elements: [
          { id: 'dot', kind: 'circle', at: ['100+500*(N/K)', 300], label: '当前种群' },
          { id: 'cap', kind: 'line', at: [600, 100], to: [0, 400], label: 'N=K' },
        ],
        wires: [],
        readouts: [
          { label: '环境容纳量 K', expr: 'K' },
          { label: '最大增长速率', expr: 'r*K/4' },
          { label: '当前种群 N', expr: 'N' },
        ],
      },
      motion: { state: ['N'], init: ['N0'], derivs: ['r*N*(1-N/K)'] },
    },
  },

  // 10. 电学·RC 充电（2D 动态，读数引用 state q）
  {
    id: 'r13-rc-charge', discipline: 'physics', view: '2d',
    json: {
      title: 'RC 电路的充电过程', subject: 'physics', view: '2d',
      brief: '电阻 R 与电容 Cp 串联接在电压 Vs 上，电容器电荷随时间增长', principle: 'dq/dt=(Vs−q/Cp)/(R·Cp)，时间常数 τ=RC',
      hint: '增大电阻 R，充电变慢',
      params: [
        { key: 'R', label: '电阻', min: 0.2, max: 3, step: 0.1, def: 1, unit: 'Ω' },
        { key: 'Cp', label: '电容', min: 0.2, max: 3, step: 0.1, def: 1, unit: 'F' },
        { key: 'Vs', label: '电源电压', min: 1, max: 12, step: 0.5, def: 5, unit: 'V' },
      ],
      plane: {
        elements: [
          { id: 'bat', kind: 'battery', at: [180, 300], label: '电源' },
          { id: 'res', kind: 'resistor', at: [480, 300], label: '电阻' },
          { id: 'cap', kind: 'capacitor', at: [780, 300], label: '电容' },
        ],
        wires: [{ points: [[180, 300], [480, 300], [780, 300]] }],
        readouts: [
          { label: '时间常数 τ', expr: 'R*Cp', unit: 's' },
          { label: '最终电荷', expr: 'Cp*Vs', unit: 'C' },
          { label: '当前电荷', expr: 'q', unit: 'C' },
        ],
      },
      motion: { state: ['q'], init: [0], derivs: ['(Vs-q/Cp)/(R*Cp)'] },
    },
  },
];

// ───────────────────────────── 通用 harness ─────────────────────────────

function parseCase(q) {
  return S.parseLabSceneSpec(JSON.stringify(q.json), q.view === '3d' ? { requireRich: true } : { rescuePlane: true });
}

function defaultParams(spec) {
  const p = {};
  for (const x of spec.params) p[x.key] = typeof x.def === 'number' ? x.def : Number(x.def);
  return p;
}

/** 把读数格式化结果断言成「有界数值」：不能是 NaN 占位「—」，也不能发散 */
function assertReadoutsBounded(spec, params, state, t, where) {
  const ro = M.sceneReadouts(spec, params, state, t);
  for (const r of ro) {
    assert.notEqual(r.value, '—', `${where}：读数「${r.label}」算出 NaN/发散`);
    if (typeof r.value === 'number') {
      assert.ok(Number.isFinite(r.value), `${where}：读数「${r.label}」非有限`);
      assert.ok(Math.abs(r.value) < 1e8, `${where}：读数「${r.label}」量级失控 ${r.value}`);
    }
  }
}

/** 解析一条 3D 手柄成数值化轨道；表达式坐标用 sim 的求值器在当前参数下求值 */
function resolveDrag(spec, rawDrag, env) {
  const p = spec.params.find((x) => x.key === rawDrag.param);
  if (!p) return null;
  const vec = (v) => (Array.isArray(v) && v.length === 3
    ? v.map((c) => (typeof c === 'number' ? c : M.evalLike(c, env)))
    : undefined);
  return D.resolveDrag3D({
    param: rawDrag.param,
    label: rawDrag.label,
    at: rawDrag.at ? vec(rawDrag.at) : undefined,
    from: rawDrag.from ? vec(rawDrag.from) : undefined,
    to: rawDrag.to ? vec(rawDrag.to) : undefined,
    min: p.min, max: p.max,
    step: p.step > 0 ? p.step : (p.max - p.min) / 100,
  });
}

function checkCase(q) {
  const r = parseCase(q);
  assert.equal(r.ok, true, `${q.id}：解析被拒 —— ${r.reason || ''} ${JSON.stringify(r.warnings || [])}`);

  const spec = r.spec;
  const stateNames = new Set(spec.motion?.state ?? []);
  const declared = new Set(spec.params.map((p) => p.key));

  // 质量护栏：不能有「生成告警」（拒绝 / 自动补参 / 丢手柄 / 丢物体 / 读数被忽略）
  const badWarn = (r.warnings || []).filter((w) => /已自动补充参数|仿真量级疑似失控|3D 拖动手柄|无法识别的物体|读数.*已忽略|未声明变量/.test(w));
  assert.deepEqual(badWarn, [], `${q.id}：生成告警不干净 ${JSON.stringify(badWarn)}`);

  // 关键回归：motion.state 变量绝不能被当成「题目参数」补进 params（会产生永远拖不动的死滑块）
  const collisions = spec.params.filter((p) => stateNames.has(p.key)).map((p) => p.key);
  assert.deepEqual(collisions, [], `${q.id}：状态变量被误补成参数 ${collisions.join(',')}`);

  // 无死控件：每个参数要么被表达式引用，要么在题干出现
  const refs = A.collectSceneExprVars(spec, [...declared]);
  const text = [spec.brief, spec.principle, spec.hint].filter(Boolean).join(' ');
  const dead = spec.params.filter((p) => {
    if (RESERVED.has(p.key) || refs.has(p.key)) return false;
    return !(text ? new RegExp(`\\b${p.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text) : false);
  }).map((p) => p.key);
  assert.deepEqual(dead, [], `${q.id}：死控件 ${dead.join(',')}`);

  // 读数变量全声明（参数 ∪ 状态变量 ∪ 保留常量）
  const undeclared = new Set();
  const scan = (expr) => {
    if (typeof expr !== 'string') return;
    const head = expr.indexOf('?') >= 0 ? expr.slice(0, expr.indexOf('?')) : expr;
    for (const v of E.exprVars(head, [...declared])) {
      if (!declared.has(v) && !stateNames.has(v) && !RESERVED.has(v)) undeclared.add(v);
    }
  };
  for (const ro of spec.readouts) { scan(ro.expr); if (ro.text?.when) scan(ro.text.when); }
  assert.deepEqual([...undeclared], [], `${q.id}：读数引用未声明变量 ${[...undeclared].join(',')}`);

  // 仿真干跑①：默认参数下读数必须有界
  const params = defaultParams(spec);
  const st0 = M.initialSceneState(spec, params);
  assertReadoutsBounded(spec, params, st0, 0, `${q.id}/默认`);

  // 仿真干跑②：每个参数在 min / max 边界时读数仍有界（参数扫掠）
  for (const p of spec.params) {
    for (const edge of [p.min, p.max]) {
      const pe = { ...params, [p.key]: edge };
      const se = M.initialSceneState(spec, pe);
      assertReadoutsBounded(spec, pe, se, 0, `${q.id}/${p.key}=${edge}`);
    }
  }

  // 仿真干跑③：长时间步进，状态与读数都不发散
  let state = st0;
  let t = 0;
  for (let i = 0; i < 300; i += 1) {
    state = M.advanceScene(spec, params, state, t, 0.05);
    t += 0.05;
    for (const s of state) {
      assert.ok(Number.isFinite(s), `${q.id}：第 ${i} 步状态非有限`);
      assert.ok(Math.abs(s) < 1e8, `${q.id}：第 ${i} 步状态发散 ${s}`);
    }
    if (i % 50 === 0) assertReadoutsBounded(spec, params, state, t, `${q.id}/t=${t.toFixed(2)}`);
  }

  // 3D 专项：requireRich 已由 parse 保证；手柄必须解析成功且几何引用被拖参数
  if (q.view === '3d') {
    assert.equal(spec.view, '3d', `${q.id}：view 应为 3d`);
    const drags = spec.drags ?? [];
    if (q.expect?.drags != null) {
      assert.equal(drags.length, q.expect.drags, `${q.id}：手柄数应为 ${q.expect.drags}，实际 ${drags.length}`);
    }
    const env = M.sceneEnv(spec, params, st0, 0);
    for (const d of drags) {
      const resolved = resolveDrag(spec, d, env);
      assert.ok(resolved, `${q.id}：手柄「${d.param}」解析成退化轨道`);
      assert.ok(resolved.max > resolved.min, `${q.id}：手柄「${d.param}」参数区间非法`);
    }
    for (const d of drags) {
      const used = spec.objects.some((o) => [o.at, o.to, o.from, o.size, o.r, o.h].some((f) => JSON.stringify(f ?? '').includes(d.param)));
      assert.ok(used, `${q.id}：没有任何几何引用被拖参数「${d.param}」，拖了看不见变化`);
    }
  }

  return r;
}

// ───────────────────────────── 逐题回归 ─────────────────────────────

for (const q of BENCH) {
  test(`R13·${q.id}（${q.discipline}/${q.view}）：解析→校验→仿真干跑全程达标`, () => {
    checkCase(q);
  });
}

test('R13·题集健全性：≥8 题、覆盖多学科、2D/3D 兼具、含可拖 3D 题', () => {
  assert.ok(BENCH.length >= 8, `题数应≥8，实际 ${BENCH.length}`);
  const discs = new Set(BENCH.map((q) => q.discipline));
  assert.ok(discs.size >= 3, `学科应≥3，实际 ${[...discs].join('/')}`);
  assert.ok(BENCH.some((q) => q.view === '2d'), '应含 2D 题');
  assert.ok(BENCH.some((q) => q.view === '3d'), '应含 3D 题');
  assert.ok(BENCH.some((q) => q.expect?.drags > 0), '应含可拖 3D 题');
});

test('R13·校验幂等：每道题 parse 后的 spec 再走一遍 validate 结果一致', () => {
  for (const q of BENCH) {
    const first = checkCase(q);
    const opts = q.view === '3d' ? { requireRich: true } : {};
    const second = S.validateLabSceneSpec(first.spec, opts);
    assert.equal(second.ok, true, `${q.id}：二次校验被拒 ${second.reason || ''}`);
    assert.equal(second.spec.params.length, first.spec.params.length, `${q.id}：二次校验参数数变化（幂等破坏）`);
    assert.deepEqual(
      (second.spec.drags ?? []).map((d) => d.param),
      (first.spec.drags ?? []).map((d) => d.param),
      `${q.id}：二次校验手柄变化（幂等破坏）`,
    );
  }
});
