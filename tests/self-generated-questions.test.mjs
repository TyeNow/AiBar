/**
 * Vbeta-fix5 自建题库效果验收（老师要求「自己生成题目然后测试是否有效果」）。
 *
 * 这里不测「窗口有没有弹出来」，测的是**一道题最后有没有变成一幅能看、能拖、
 * 会动、读数会变的实验**。两组用例：
 *
 *  A. 模型按规范输出场景：走完整产品链路
 *     parseLabSceneSpec(requireRich + rescuePlane) → 主进程 recheck → 渲染层 strictVars
 *     → renderPlaneSvg / sceneReadouts / 动画 / 拖动手柄往返；
 *  B. 模型输出错误（3D 空壳、硬塞元件）：走本地 rescueSceneView 按题干重解释，
 *     验「元件只按题取」「不凭空造滑片」「平面图不被压成 3D」。
 *
 * 说明：本沙箱没有真实模型 Key，也没有部署云端网关，所以「模型输出」由本文件
 * 按项目提示词规范自己构造；**从题目到画面、读数、交互的每一环都是产品真实代码**。
 * 真实模型输出质量只能由老师在真机上验收。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = (p) => require(path.join(root, 'dist-electron', p));
const SCENE = dist('shared/lab-scene.js');
const PLANE = dist('shared/lab-plane.js');
const RESCUE = dist('shared/lab-scene-rescue.js');
const SIM = dist('shared/lab-sim.js');
const EXPR = dist('shared/lab-expr.js');
const DRAG3D = dist('shared/lab-drag3d.js');

/* ---------------------------------------------------------------- 通用工具 */

/** 完整产品链路：解析 → 主进程二次校验 → 渲染层 strictVars，任何一环不过都算效果失败 */
function fullChain(raw, label) {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  const p = SCENE.parseLabSceneSpec(text, { requireRich: true, rescuePlane: true });
  assert.equal(p.ok, true, `${label} 解析失败：${p.ok ? '' : p.reason}`);
  const recheck = SCENE.validateLabSceneSpec(p.spec, { strictVars: true, requireRich: true });
  assert.equal(recheck.ok, true, `${label} 主进程二次校验失败：${recheck.ok ? '' : recheck.reason}`);
  const strict = SCENE.validateLabSceneSpec(recheck.spec, { strictVars: true });
  assert.equal(strict.ok, true, `${label} 渲染层校验失败：${strict.ok ? '' : strict.reason}`);
  return strict.spec;
}

function paramsOf(spec) {
  return Object.fromEntries(spec.params.map((p) => [p.key, p.def]));
}

/** SVG 是否真画出了东西，且没有把模型文本当 HTML 塞进画面 */
function assertSvgEffect(spec, label) {
  const params = paramsOf(spec);
  const svg = PLANE.renderPlaneSvg(spec.plane, params, 0);
  assert.match(svg, /^<svg /, `${label} 必须生成本地 SVG`);
  const drawn = [...svg.matchAll(/data-element-id="/g)].length;
  assert.equal(drawn, spec.plane.elements.length, `${label} 每个元件都要真的画出来`);
  assert.ok((svg.match(/<\w/g) || []).length > 10, `${label} SVG 不能是空壳`);
  const handles = [...svg.matchAll(/data-drag="/g)].length;
  assert.equal(handles, spec.plane.draggables.length, `${label} 每个可拖对象都要有手柄`);
  assert.doesNotMatch(svg, /<sub|<sup|<script|<html|NaN|undefined|Infinity/,
    `${label} 画面里不能出现 HTML 残留或非法数值`);
  assert.doesNotMatch(svg, /&(?!amp;|lt;|gt;|quot;|#39;|#\d+;)\w+;/,
    `${label} 不能出现未转义的实体`);
  return svg;
}

/** 拖动手柄：参数 → 坐标 → 反投影，要能往返；不同参数值手柄要真的移动 */
function assertDragEffect(spec, label) {
  const params = paramsOf(spec);
  const env = PLANE.planeEnv(params, 0);
  for (const d of spec.plane.draggables) {
    if (d.kind === 'toggle' || d.kind === 'switch' || d.kind === 'connection') continue;
    if (!(d.track || d.path || d.circle)) continue;
    const a = PLANE.findDragPoint(d, 0.2, env);
    const b = PLANE.findDragPoint(d, 0.8, env);
    assert.ok(Math.hypot(b[0] - a[0], b[1] - a[1]) > 20,
      `${label} 手柄 ${d.id} 必须随参数移动（不能贴死在一点）`);
    const back = PLANE.dragValueFromPoint(d, a[0], a[1], env);
    assert.ok(Math.abs(back - 0.2) < 0.08,
      `${label} 手柄 ${d.id} 拖到哪就该停在哪，实测 ${back}`);
  }
}

/** 读数：能编译、能算出有限数，改参数要跟着变 */
function assertReadoutEffect(spec, label) {
  const params = paramsOf(spec);
  const env = PLANE.planeEnv(params, 0);
  const numeric = spec.plane.readouts.filter((r) => !r.text);
  for (const r of numeric) {
    const c = EXPR.compileExpr(r.expr);
    assert.equal(c.ok, true, `${label} 读数「${r.label}」表达式编译失败：${c.ok ? '' : c.error}`);
    const v = c.expr.eval(env);
    assert.ok(Number.isFinite(v), `${label} 读数「${r.label}」算出 ${v}`);
  }
  // 至少一条读数要真的引用了可调参数（否则只是静态文字）
  const varying = numeric.filter((r) => {
    const c = EXPR.compileExpr(r.expr);
    const keys = [...c.expr.vars].filter((k) => k !== 't' && k !== 'pi' && k !== 'e');
    if (!keys.length) return false;
    const alt = { ...env };
    for (const k of keys) alt[k] = (env[k] ?? 1) * 1.37 + 0.11;
    return Math.abs(c.expr.eval(alt) - c.expr.eval(env)) > 1e-6;
  });
  return varying.length;
}

/** 动画：值随时间变化，且能覆盖到参数上（画面与读数用的是同一份 effective params） */
function assertAnimationEffect(spec, label) {
  const anim = spec.plane.animation;
  if (!anim) return false;
  const times = [0, 0.4, 0.7, 1.1, 1.5, 2.4, 3.3, 4.2];
  const vs = times.map((t) => PLANE.planeAnimationValue(anim, t));
  assert.ok(new Set(vs.map((v) => v.toFixed(4))).size > 1, `${label} 动画不能是静止的`);
  // 不能只取单个时刻：loop 动画在某个 t 上恰好等于参数默认值是完全合法的
  // （dur=5 / from=0 / to=1 时 t=1.5 → 0.3，而题目 def 正好也是 0.3）。
  const def = paramsOf(spec)[anim.param];
  const changed = times.filter((t) => {
    const eff = PLANE.effectivePlaneParams(spec.plane, paramsOf(spec), t);
    return Number.isFinite(eff[anim.param]) && Math.abs(eff[anim.param] - def) > 1e-6;
  });
  assert.ok(changed.length >= 2, `${label} 动画必须在多数时刻真的改变参数`);
  for (const t of times) {
    assert.ok(Number.isFinite(PLANE.effectivePlaneParams(spec.plane, paramsOf(spec), t)[anim.param]),
      `${label} 动画参数必须落到 params 上`);
  }
  // 画面上的动点 / 滑片与右侧读数必须对齐：动画播放时至少一条读数要跟着变
  const numeric = spec.plane.readouts.filter((r) => !r.text);
  if (numeric.length) {
    const rows = times.map((t) => {
      const env = PLANE.planeEnv(PLANE.effectivePlaneParams(spec.plane, paramsOf(spec), t), t);
      return numeric.map((r) => {
        const c = EXPR.compileExpr(r.expr);
        return c.ok ? c.expr.eval(env) : NaN;
      });
    });
    const anyVaries = numeric.some((_r, i) =>
      new Set(rows.map((row) => Number(row[i]).toFixed(4))).size > 1);
    assert.ok(anyVaries, `${label} 动画播放时至少一条读数要跟着联动`);
  }
  return true;
}

/* ---------------------------------------------------------------- A 组：按规范输出 */

const P = (key, min, max, def, extra = {}) => ({ key, label: key, min, max, step: (max - min) / 100, def, ...extra });
const scene2d = (title, brief, subject, params, plane) => ({
  version: 1, title, subject, brief, principle: '按题生成的示意实验', hint: '拖动黄色手柄',
  view: '2d', params, plane,
});

const A_CASES = [
  {
    id: 'circuit-rheostat',
    label: '物理·滑动变阻器分压电路',
    scene: scene2d(
      '滑动变阻器分压电路',
      '如图电路，电源电动势 6V、内阻不计，滑动变阻器 R 与定值电阻串联，开关 S 控制电路，电流表读干路电流。移动滑片改变接入电阻。',
      'physics',
      [P('x', 0, 1, 0.35, { kind: 'slider' }), P('sw', 0, 1, 1, { kind: 'toggle' }), P('R', 1, 100, 50)],
      {
        elements: [
          { id: 'bat', kind: 'battery', at: [140, 300], label: '电源 6V' },
          { id: 'sw', kind: 'switch', at: [260, 300], bind: 'sw' },
          { id: 'r1', kind: 'rheostat', at: [460, 200], label: '滑动变阻器' },
          { id: 'r2', kind: 'resistor', at: [640, 300], label: 'R₀' },
          { id: 'am', kind: 'ammeter', at: [800, 300] },
        ],
        wires: [
          { points: [[140, 300], [260, 300]] }, { from: 'sw', to: 'r1' },
          { from: 'r1', to: 'r2' }, { from: 'r2', to: 'am' },
        ],
        draggables: [
          { id: 'slide', kind: 'slider', param: 'x', track: [390, 160, 530, 160], host: 'r1', label: '滑片' },
          { id: 'swh', kind: 'toggle', param: 'sw' },
        ],
        readouts: [
          { label: '接入电阻', expr: 'R*x', unit: 'Ω' },
          { label: '干路电流', expr: '6*sw/(R*x+10)', unit: 'A' },
        ],
        animation: { param: 'x', from: 0.05, to: 0.95, dur: 4, mode: 'pingpong' },
      },
    ),
    expectKinds: ['battery', 'switch', 'rheostat', 'ammeter'],
    forbidKinds: ['voltmeter'],
    expectDrag: 2, expectVarying: 2, expectAnimation: true,
  },
  {
    id: 'ohmmeter-halfscale',
    label: '物理·电阻表满偏与半偏（用户真机反馈：不该有滑动变阻器）',
    scene: scene2d(
      '电阻表满偏与半偏',
      '一个由表头、电源和调零电阻组成的电阻表，红黑表笔接待测电阻。表头满偏电流为 Ig，接入 R₁ 时指针半偏，求待测电阻。题目里没有滑动变阻器，也没有开关。',
      'physics',
      [P('R1', 1, 200, 100), P('Rg', 1, 100, 50), P('E', 0.5, 9, 1.5)],
      {
        elements: [
          { id: 'bat', kind: 'battery', at: [180, 300], label: '电源 E' },
          { id: 'am', kind: 'ammeter', at: [420, 300], label: '表头' },
          { id: 'r1', kind: 'resistor', at: [620, 300], label: 'R₁' },
          { id: 'term', kind: 'terminal', at: [800, 300], label: 'A、B' },
        ],
        wires: [{ points: [[180, 300], [420, 300]] }, { from: 'am', to: 'r1' }, { from: 'r1', to: 'term' }],
        draggables: [],
        readouts: [
          { label: '半偏待测电阻', expr: 'Rg', unit: 'Ω' },
          { label: '满偏电流', expr: 'E/(Rg+R1)', unit: 'A' },
        ],
        animation: null,
      },
    ),
    expectKinds: ['battery', 'ammeter', 'resistor', 'terminal'],
    forbidKinds: ['rheostat', 'switch', 'voltmeter'],
    expectDrag: 0, expectVarying: 1, expectAnimation: false,
  },
  {
    id: 'ammeter-to-voltmeter',
    label: '物理·电流表改装为电压表（「改装为」不是另一只电压表）',
    scene: scene2d(
      '把电流表改装为电压表',
      '有一只表头，内阻 Rg，满偏电流 Ig。要把它改装为电压表，需要串联一只分压电阻。求串联电阻阻值。',
      'physics',
      [P('Rg', 1, 200, 100), P('Ig', 0.001, 0.01, 0.003), P('U', 0.5, 15, 3)],
      {
        elements: [
          { id: 'g', kind: 'galvanometer', at: [300, 300], label: '表头 Rg' },
          { id: 'r', kind: 'resistor', at: [600, 300], label: '分压电阻' },
          { id: 't', kind: 'terminal', at: [820, 300] },
        ],
        wires: [{ from: 'g', to: 'r' }, { from: 'r', to: 't' }],
        draggables: [],
        readouts: [{ label: '串联电阻', expr: 'U/Ig-Rg', unit: 'Ω' }],
        animation: null,
      },
    ),
    expectKinds: ['galvanometer', 'resistor'],
    forbidKinds: ['voltmeter', 'rheostat', 'switch'],
    expectDrag: 0, expectVarying: 1, expectAnimation: false,
  },
  {
    id: 'geometry-moving-point',
    label: '数学·三角形边上动点（2D 也要能像几何画板一样拖）',
    scene: scene2d(
      '正方形内动点 P 的面积',
      '如图，正方形 ABCD 边长为 4，动点 P 从 A 出发沿 AB、BC 匀速移动。求三角形 APD 的面积随 P 位置的变化。',
      'math',
      [P('u', 0, 1, 0.3, { kind: 'position' }), P('a', 1, 8, 4, { kind: 'length' })],
      {
        elements: [
          { id: 'sq', kind: 'polygon', at: [480, 300], points: [[240, 140], [720, 140], [720, 460], [240, 460]] },
          { id: 'tri', kind: 'polyline', at: [0, 0], points: [[240, 140], ['240+480*u', 140], [240, 460], [240, 140]] },
          { id: 'la', kind: 'text', at: [230, 120], label: 'A' },
          { id: 'lb', kind: 'text', at: [730, 120], label: 'B' },
        ],
        wires: [],
        draggables: [{ id: 'p', kind: 'point', param: 'u', path: [[240, 140], [720, 140], [720, 460]], label: '动点 P' }],
        readouts: [{ label: '三角形面积', expr: 'a*a*u/2', unit: 'cm²' }],
        animation: { param: 'u', from: 0, to: 1, dur: 5, mode: 'loop' },
      },
    ),
    expectKinds: ['polygon'],
    forbidKinds: [],
    expectDrag: 1, expectVarying: 1, expectAnimation: true,
  },
  {
    id: 'lens-imaging',
    label: '物理·凸透镜成像光路图（2D、物距可调）',
    scene: scene2d(
      '凸透镜成像',
      '凸透镜焦距 f=10cm，物体放在距透镜 u 处，画出三条特殊光线并求像距 v 与放大率。',
      'physics',
      [P('u', 12, 60, 30, { kind: 'length' }), P('f', 5, 20, 10, { kind: 'length' })],
      {
        elements: [
          { id: 'axis', kind: 'axis', at: [480, 320] },
          { id: 'lens', kind: 'lens', at: [480, 320], label: '凸透镜' },
          { id: 'obj', kind: 'arrow', at: [240, 320], to: [240, 200], label: '物' },
          { id: 'ray1', kind: 'ray', at: [240, 200], to: [820, 320] },
          { id: 'ray2', kind: 'ray', at: [240, 200], to: [820, 440] },
        ],
        wires: [],
        draggables: [{ id: 'objh', kind: 'handle', param: 'u', track: [160, 200, 440, 200], label: '拖动改变物距' }],
        readouts: [
          { label: '像距', expr: 'u*f/(u-f)', unit: 'cm' },
          { label: '放大率', expr: 'f/(u-f)', unit: '×' },
        ],
        animation: null,
      },
    ),
    expectKinds: ['lens', 'ray', 'axis'],
    forbidKinds: [],
    expectDrag: 1, expectVarying: 2, expectAnimation: false,
  },
  {
    id: 'quadratic-function-en',
    label: '数学·函数图像（brief 含英文 function，不能当代码注入拒绝）',
    scene: scene2d(
      'Quadratic function graph',
      'Graph of quadratic function y = a*x^2 + b*x + c; drag the vertex to change the coefficient a.',
      'math',
      [P('a', -3, 3, 1, { kind: 'value' }), P('b', -4, 4, 0), P('c', -4, 4, 0)],
      {
        elements: [
          { id: 'ax', kind: 'axis', at: [480, 300] },
          { id: 'cv', kind: 'curve', at: [480, 300], expr: 'a*x*x+b*x+c', x0: -4, x1: 4 },
          { id: 'dot', kind: 'dot', at: [480, 300] },
        ],
        wires: [],
        draggables: [{ id: 'ah', kind: 'handle', param: 'a', track: [300, 80, 660, 80], label: '拖动改 a' }],
        readouts: [{ label: 'f(2)', expr: 'a*4+b*2+c' }, { label: '判别式', expr: 'b*b-4*a*c' }],
        animation: null,
      },
    ),
    expectKinds: ['curve', 'axis'],
    forbidKinds: [],
    expectDrag: 1, expectVarying: 2, expectAnimation: false,
  },
  {
    id: 'genetics',
    label: '生物·遗传图解（无可拖量，draggables 必须为空）',
    scene: scene2d(
      '孟德尔一对相对性状杂交图解',
      '亲本高茎 DD 与矮茎 dd 杂交，写出 F1 基因型与 F2 性状分离比。这是遗传图解，没有任何可拖动的量。',
      'biology',
      [P('p', 0, 1, 0.75, { kind: 'ratio' })],
      {
        elements: [
          { id: 'p1', kind: 'text', at: [200, 160], label: 'P: DD × dd' },
          { id: 'p2', kind: 'text', at: [200, 260], label: 'F1: Dd（高茎）' },
          { id: 'p3', kind: 'text', at: [200, 360], label: 'F2: 3 高 : 1 矮' },
          { id: 'box', kind: 'rect', at: [480, 270] },
        ],
        wires: [],
        draggables: [],
        readouts: [{ label: '显性性状比例', expr: 'p', unit: '' }],
        animation: null,
      },
    ),
    expectKinds: ['text', 'rect'],
    forbidKinds: [],
    expectDrag: 0, expectVarying: 1, expectAnimation: false,
  },
  {
    id: 'chemistry-molecule-3d',
    label: '化学·甲烷分子空间构型（3D + 可拖键长）',
    scene: {
      version: 1, title: '甲烷分子的空间构型', subject: 'chemistry',
      brief: '甲烷 CH₄ 是正四面体结构，碳原子在中心，四个氢原子在顶点。拖动黄色手柄改变 C–H 键长，键角保持 109.5°。',
      principle: 'sp3 杂化', hint: '拖动黄色手柄改键长', view: '3d',
      params: [P('bond', 0.6, 2.4, 1.2, { kind: 'bond' }), P('theta', 90, 120, 109.47, { kind: 'angle' })],
      objects: [
        { kind: 'sphere', r: 0.42, at: [0, 0, 0] },
        { kind: 'sphere', r: 0.24, at: ['bond', 'bond', 'bond'] },
        { kind: 'sphere', r: 0.24, at: ['-bond', '-bond', 'bond'] },
        { kind: 'sphere', r: 0.24, at: ['-bond', 'bond', '-bond'] },
        { kind: 'sphere', r: 0.24, at: ['bond', '-bond', '-bond'] },
        { kind: 'cylinder', r: 0.05, h: 'bond*1.7', at: [0, 0, 0] },
        { kind: 'line', points: [[0, 0, 0], ['bond', 'bond', 'bond']] },
        { kind: 'arc', at: [0, 0, 0], r: 0.9 },
        { kind: 'measure', at: [0, 0, 0], label: '109.5°' },
      ],
      drags: [{ param: 'bond', from: [0.6, 0, 0], to: [2.4, 0, 0], label: '拖动改键长' }],
      readouts: [
        { label: '键长', expr: 'bond*1.732', unit: 'Å' },
        { label: '键角', expr: 'theta', unit: '°' },
        { label: '四面体体积', expr: 'bond*bond*bond*0.47', unit: 'Å³' },
      ],
      motion: null,
    },
    expectKinds: [], forbidKinds: [], expect3d: true, expectVarying3d: 2, expectDrags3d: 1,
  },
  {
    id: 'pendulum-3d',
    label: '物理·单摆周期（3D + 数值积分动画 + 读数引用参数）',
    scene: {
      version: 1, title: '单摆周期与摆长', subject: 'physics',
      brief: '一根长为 L 的轻绳悬挂小球，小角度摆动。改变摆长观察周期变化。',
      principle: 'T = 2π√(L/g)', hint: '拖动滑块改摆长', view: '3d',
      params: [P('L', 0.2, 3, 1, { kind: 'length' }), P('g', 1, 20, 9.8)],
      objects: [
        { kind: 'cylinder', r: 0.03, h: 'L', at: [0, 1, 0] },
        { kind: 'sphere', r: 0.22, at: ['L*0.5', 0, 0] },
        { kind: 'box', size: [3, 0.1, 2], at: [0, 2, 0] },
        { kind: 'line', points: [[0, 2, 0], ['L*0.5', 0, 0]] },
        { kind: 'arrow', from: ['L*0.5', 0, 0], to: ['L*0.5', -1, 0] },
      ],
      readouts: [
        { label: '周期', expr: '2*pi*sqrt(L/g)', unit: 's' },
        { label: '频率', expr: 'sqrt(g/L)/(2*pi)', unit: 'Hz' },
        { label: '重力', expr: 'g*2', unit: 'N' },
      ],
      motion: { state: ['theta', 'omega'], init: [0.3, 0], derivs: ['omega', '-g/L*sin(theta)'] },
    },
    expectKinds: [], forbidKinds: [], expect3d: true, expectVarying3d: 2, expectMotion: true,
  },
];

for (const c of A_CASES) {
  test(`A组｜${c.label}`, () => {
    const spec = fullChain(c.scene, c.label);
    assert.equal(spec.view, c.expect3d ? '3d' : '2d', `${c.label} 视图判定`);
    if (c.expect3d) {
      assert.ok(spec.objects.length >= 4, `${c.label} 3D 必须有实体，不能是空壳`);
      const kinds = new Set(spec.objects.map((o) => o.kind));
      assert.ok(kinds.size >= 3, `${c.label} 3D 组件种类要够`);
      const ro = SIM.sceneReadouts(spec, paramsOf(spec), [], 0);
      assert.ok(ro.length >= 2, `${c.label} 3D 读数要能算出来`);
      // 改参数，读数要跟着变
      const alt = { ...paramsOf(spec) };
      for (const k of Object.keys(alt)) alt[k] = alt[k] * 1.3 + 0.2;
      const ro2 = SIM.sceneReadouts(spec, alt, [], 0);
      const changed = ro.filter((r, i) => r.value !== ro2[i]?.value).length;
      assert.ok(changed >= (c.expectVarying3d || 1), `${c.label} 读数必须随参数联动，实测变了 ${changed} 条`);
      if (c.expectDrags3d) {
        assert.equal((spec.drags || []).length, c.expectDrags3d, `${c.label} 3D 拖动手柄`);
        for (const d of spec.drags) {
          const r = DRAG3D.resolveDrag3D({ drag: d, params: paramsOf(spec) });
          assert.ok(r, `${c.label} 3D 手柄要能解析出轨道`);
          const at0 = DRAG3D.dragHandleAt(r, 0.2);
          const at1 = DRAG3D.dragHandleAt(r, 0.8);
          assert.ok(Math.hypot(at0[0] - at1[0], at0[1] - at1[1], at0[2] - at1[2]) > 0.2,
            `${c.label} 3D 手柄要能移动`);
        }
      }
      if (c.expectMotion) {
        const s0 = SIM.initialSceneState(spec, paramsOf(spec));
        const s1 = SIM.advanceScene(spec, paramsOf(spec), s0, 0, 0.2);
        assert.notDeepEqual(s1, s0, `${c.label} 动画必须推进状态`);
      }
      return;
    }
    const kinds = spec.plane.elements.map((e) => e.kind);
    for (const k of c.expectKinds) assert.ok(kinds.includes(k), `${c.label} 缺少元件 ${k}，实际 ${kinds.join(',')}`);
    for (const k of c.forbidKinds) assert.ok(!kinds.includes(k), `${c.label} 不该出现元件 ${k}`);
    assert.equal(spec.plane.draggables.length, c.expectDrag, `${c.label} 可拖对象数量按题取`);
    assertSvgEffect(spec, c.label);
    assertDragEffect(spec, c.label);
    const varying = assertReadoutEffect(spec, c.label);
    assert.ok(varying >= (c.expectVarying || 0), `${c.label} 至少要 ${c.expectVarying} 条联动读数，实测 ${varying}`);
    const hasAnim = assertAnimationEffect(spec, c.label);
    assert.equal(hasAnim, c.expectAnimation, `${c.label} 动画有无要按题`);
    // 文本层不能有 HTML 残留（真机截图里 R<sub>总</sub> 被当纯文本显示）
    for (const s of [spec.title, spec.brief, spec.hint, ...spec.plane.readouts.map((r) => r.label)]) {
      assert.doesNotMatch(String(s), /<[a-zA-Z/][^>]*>/, `${c.label} 文本里不能有 HTML 标签：${s}`);
    }
  });
}

/* ---------------------------------------------------------------- B 组：模型输出错误，本地按题纠偏 */

function empty3d(title, brief, subject = 'physics') {
  return {
    version: 1, title, subject, brief, principle: '按题生成的示意实验', hint: '观察读数',
    view: '3d',
    params: [P('E', 0.5, 9, 1.5), P('R', 1, 100, 10)],
    objects: [{ kind: 'axes', len: 3 }, { kind: 'label', text: '示意', at: [0, 0, 0] }],
    readouts: [{ label: '电流', expr: 'E/R', unit: 'A' }],
  };
}

const B_CASES = [
  {
    id: 'rescue-circuit-with-rheostat',
    label: '电路题被吐成 3D 空壳（含滑动变阻器）',
    raw: empty3d('如图电路的动态分析',
      '如图电路，电源电动势 E、内阻 r，滑动变阻器与定值电阻串联，开关 S 闭合后移动滑片，电流表和电压表读数如何变化？'),
    expectView: '2d', expectKinds: ['battery', 'rheostat', 'ammeter', 'voltmeter', 'switch'],
    forbidKinds: [], expectDragAtLeast: 1,
  },
  {
    id: 'rescue-ohmmeter-no-rheostat',
    label: '电路题被吐成 3D 空壳（无滑动变阻器，绝不能硬加）',
    raw: empty3d('电阻表满偏与半偏',
      '如图，电源、表头与调零电阻组成电阻表，红黑表笔 A、B 接待测电阻 R₁。表头满偏时 AB 短接，半偏时求待测电阻。题目没有滑动变阻器，也没有开关。'),
    expectView: '2d', expectKinds: ['battery', 'ammeter', 'resistor'],
    forbidKinds: ['rheostat', 'switch', 'voltmeter'], expectDragAtMost: 0,
  },
  {
    id: 'rescue-ammeter-conversion',
    label: '「电流表改装为电压表」不能被理解成电路里有电压表',
    raw: empty3d('电流表改装为电压表',
      '有一只表头，内阻 Rg，满偏电流 Ig。要把它改装为电压表，需串联分压电阻，求阻值。'),
    expectView: '2d', expectKinds: ['battery', 'ammeter', 'resistor'],
    forbidKinds: ['voltmeter', 'rheostat'], expectDragAtMost: 0,
  },
  {
    id: 'rescue-terminal-voltage',
    label: '电源路端电压题（有滑动变阻器就保留）',
    raw: empty3d('电源路端电压随外电阻变化',
      '电源电动势 E、内阻 r，外电路接滑动变阻器，闭合开关 S，移动滑片改变外电阻，求路端电压 U 与输出功率。'),
    expectView: '2d', expectKinds: ['battery', 'rheostat', 'switch'],
    forbidKinds: [], expectDragAtLeast: 1,
  },
];

for (const c of B_CASES) {
  test(`B组｜${c.label}`, () => {
    const r = RESCUE.rescueSceneView(c.raw);
    assert.equal(r.rescued, true, `${c.label} 应触发本地按题纠偏：${r.reason}`);
    const spec = fullChain(r.scene, c.label);
    assert.equal(spec.view, c.expectView, `${c.label} 视图`);
    const kinds = spec.plane.elements.map((e) => e.kind);
    for (const k of c.expectKinds) assert.ok(kinds.includes(k), `${c.label} 缺少按题该有的元件 ${k}，实际 ${kinds.join(',')}`);
    for (const k of c.forbidKinds) assert.ok(!kinds.includes(k), `${c.label} 凭空多出元件 ${k}，实际 ${kinds.join(',')}`);
    // Vbeta-fix5：变阻器与电压表同时在题里时都要画出来，而且不能叠在同一坐标
    if (c.expectKinds.includes('rheostat') && c.expectKinds.includes('voltmeter')) {
      const rh = spec.plane.elements.find((e) => e.kind === 'rheostat');
      const vm = spec.plane.elements.find((e) => e.kind === 'voltmeter');
      assert.ok(rh && vm);
      assert.ok(Math.hypot(rh.at[0] - vm.at[0], rh.at[1] - vm.at[1]) > 40,
        `${c.label} 变阻器与电压表不能叠在同一个位置`);
    }
    if (c.expectDragAtLeast !== undefined) {
      assert.ok(spec.plane.draggables.length >= c.expectDragAtLeast, `${c.label} 可拖手柄不足`);
    }
    if (c.expectDragAtMost !== undefined) {
      assert.ok(spec.plane.draggables.length <= c.expectDragAtMost,
        `${c.label} 不该凭空造手柄，实际 ${spec.plane.draggables.length} 个`);
    }
    assertSvgEffect(spec, c.label);
    assertReadoutEffect(spec, c.label);
  });
}

/* ---------------------------------------------------------------- C 组：文本清洗与解析器误伤 */

test('C组｜含英文 function 的合法数学场景不能被当成代码注入拒绝', () => {
  const c = A_CASES.find((x) => x.id === 'quadratic-function-en');
  const spec = fullChain(c.scene, '英文 function 场景');
  assert.equal(spec.view, '2d');
  assert.match(spec.brief, /function/i, '题干里的英文说明应原样保留');
});

test('C组｜下标 / 上标 HTML 残留转成 Unicode，不留标签', () => {
  assert.equal(RESCUE.stripMarkup('R<sub>总</sub>'), 'R总');
  assert.equal(RESCUE.stripMarkup('R<sub>1</sub>'), 'R₁');
  assert.equal(RESCUE.stripMarkup('x<sup>2</sup>'), 'x²');
  assert.equal(RESCUE.stripMarkup('U<sub>ab</sub>'), 'Uab');
  const raw = { ...A_CASES[1].scene, title: 'R<sub>总</sub> 的测量', brief: '求 x<sup>2</sup> 与 R<sub>1</sub>' };
  const spec = fullChain(raw, 'HTML 标签清洗');
  assert.doesNotMatch(spec.title, /</);
  assert.doesNotMatch(spec.brief, /</);
});

test('C组｜真的代码注入仍然要拒绝', () => {
  for (const evil of ['<script>alert(1)</script>', 'function(){return 1}', '() => 1', 'eval("x")', 'new Function("x")']) {
    const raw = JSON.stringify({ ...A_CASES[1].scene, hint: evil });
    const r = SCENE.parseLabSceneSpec(raw, { requireRich: true, rescuePlane: true });
    assert.equal(r.ok, false, `必须拒绝：${evil}`);
  }
});

test('C组｜英文数学表述里的 function 放行，命名函数定义仍拒绝', () => {
  const c = A_CASES.find((x) => x.id === 'quadratic-function-en');
  for (const brief of [
    'Graph of quadratic function y = a*x^2 + b*x + c.',
    'The function f(x) = 2*x + 1 has a root at x = -0.5.',
    'A periodic function is shown; find its maximum value.',
  ]) {
    const spec = fullChain({ ...c.scene, brief }, `英文数学表述 ${brief.slice(0, 24)}`);
    assert.equal(spec.view, '2d');
    assert.match(spec.brief, /function/i);
  }
  // 收紧守卫不能把真函数定义一并放过去（含函数体 / generator / 箭头函数 / 模块导入）
  for (const evil of [
    'function f(x) { return x*x; }',
    'function* gen() { yield 1 }',
    'function () { return 1 }',
    'const f = () => 1',
    'import fs from "fs"',
  ]) {
    const raw = JSON.stringify({ ...c.scene, hint: evil });
    const r = SCENE.parseLabSceneSpec(raw, { requireRich: true, rescuePlane: true });
    assert.equal(r.ok, false, `必须拒绝：${evil}`);
  }
});

test('C组｜否定语境只否定被否定的元件，「无论开关」「内阻不计」不能误伤', () => {
  const raw = { params: [], readouts: [] };
  const neg = RESCUE.circuitFeatures(raw, '电路中不用电压表，改用电流表测量，滑动变阻器与开关 S 串联。');
  assert.equal(neg.voltmeter, false, '「不用电压表」必须否定');
  assert.equal(neg.ammeter, true, '「改用电流表」不能被连带否定');
  assert.equal(neg.rheostat, true, '变阻器是肯定提及');
  assert.equal(neg.switchKeys.length, 1, '开关 S 是肯定提及');

  const positive = RESCUE.circuitFeatures(raw, '无论开关 S 是否闭合，滑动变阻器都要接入；电源内阻不计。');
  assert.equal(positive.switchKeys.length, 1, '「无论开关」是肯定语境，不能当成没有开关');
  assert.equal(positive.rheostat, true, '「滑动变阻器都要接入」是肯定');
  assert.equal(positive.battery, true, '「电源」不能被「内阻不计」误伤');
});

/* ---------------------------------------------------------------- D 组：画面 / 读数 / 提示语一致性 */

test('D组｜暂停 / 拖动时画面与读数用同一份参数，不能「图在 0.35、数按 0.72 算」', () => {
  const c = A_CASES.find((x) => x.id === 'geometry-moving-point');
  const spec = fullChain(c.scene, '动点动画一致性');
  const params = paramsOf(spec);
  const t = 1.1;
  const animated = PLANE.planeFrameParams(spec.plane, params, t, true, false);
  const paused = PLANE.planeFrameParams(spec.plane, params, t, false, false);
  const dragging = PLANE.planeFrameParams(spec.plane, params, t, true, true);
  assert.notEqual(animated.u, params.u, '播放中动画要覆盖参数');
  assert.deepEqual(paused, params, '暂停后必须回到老师手动拖到的值');
  assert.deepEqual(dragging, params, '老师正在拖时不能被动画弹回去');
  assert.notEqual(
    PLANE.renderPlaneSvg(spec.plane, animated, t),
    PLANE.renderPlaneSvg(spec.plane, paused, t),
    '播放 / 暂停画面必须真的不一样',
  );
  const area = EXPR.compileExpr(spec.plane.readouts[0].expr);
  assert.equal(
    area.expr.eval(PLANE.planeEnv(paused, t)),
    area.expr.eval(PLANE.planeEnv(params, t)),
    '暂停时读数必须等于手动参数下的读数',
  );
  assert.notEqual(
    area.expr.eval(PLANE.planeEnv(animated, t)),
    area.expr.eval(PLANE.planeEnv(params, t)),
    '播放时读数必须跟着动画变',
  );
});

test('D组｜无可拖对象的题，画布上不出现手柄，SVG 仍不是空壳', () => {
  for (const id of ['ohmmeter-halfscale', 'ammeter-to-voltmeter', 'genetics']) {
    const c = A_CASES.find((x) => x.id === id);
    const spec = fullChain(c.scene, id);
    assert.equal(spec.plane.draggables.length, 0, `${id} 按题不该有可拖量`);
    const svg = assertSvgEffect(spec, id);
    assert.doesNotMatch(svg, /data-drag=/, `${id} 不该画出手柄`);
  }
});
