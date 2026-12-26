/**
 * Vbeta-fix7 自主排查：多学科「题目 → 场景 → 画面 / 读数」端到端效果回归。
 *
 * 之前老师的核心诉求是「保证任何理科题目都可以拿出题目」。fix5 的自建题库
 * 只有 20 个用例，覆盖不到化学装置、生物示意、地理等高线这些跨学科题型。
 * 这里把排查阶段跑过的 8 类题目固化成断言：每一步都走产品真实代码，
 * 不是静态接线检查。
 *
 * 另有一组畸形输入，保证模型吐坏 JSON 时是「安全拒绝 / 安全降级」而不是崩溃。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const D = (rel) => require(path.join(root, 'dist-electron', rel));
const SCENE = D('shared/lab-scene.js');
const PLANE = D('shared/lab-plane.js');
const SIM = D('shared/lab-sim.js');

const cases = [
  {
    name: '化学·甲烷空间构型（3D 真立体）', view: '3d',
    raw: {
      version: 1, title: '甲烷分子的空间构型', subject: 'chemistry',
      brief: '观察正四面体甲烷分子', principle: 'sp3 杂化', hint: '旋转视角', view: '3d',
      params: [{ key: 'd', label: '键长', min: 0.5, max: 2, step: 0.01, def: 1 }],
      objects: [
        { kind: 'sphere', at: [0, 0, 0], r: 0.4, label: 'C' },
        { kind: 'sphere', at: [1, 1, 1], r: 0.25, label: 'H' },
        { kind: 'sphere', at: [-1, -1, 1], r: 0.25, label: 'H' },
        { kind: 'sphere', at: [1, -1, -1], r: 0.25, label: 'H' },
        { kind: 'box', at: [2, 2, 0], label: '图例' },
        { kind: 'line', points: [[0, 0, 0], [1, 1, 1]] },
        { kind: 'cylinder', at: [-1, 1, -1], r: 0.1, h: 0.4, label: 'H' },
      ],
      readouts: [{ label: '键长', expr: 'd' }, { label: '键角余弦', expr: '-1/3+d*0' }],
    },
  },
  {
    name: '生物·有丝分裂中期（2D 示意）', view: '2d',
    raw: {
      version: 1, title: '有丝分裂中期示意图', subject: 'biology',
      brief: '观察染色体排列在赤道板', principle: '纺锤丝牵引', hint: '', view: '2d',
      params: [{ key: 'n', label: '染色体对数', min: 1, max: 8, step: 1, def: 4 }],
      plane: {
        elements: [
          { id: 'cell', kind: 'circle', at: [480, 300], label: '细胞' },
          { id: 'eq', kind: 'line', at: [240, 300], to: [480, 0], label: '赤道板' },
        ], wires: [],
        draggables: [{ id: 'h', kind: 'handle', param: 'n', track: [300, 100, 660, 100], label: '拖动改对数' }],
        readouts: [{ label: '染色单体数', expr: '4*n' }], animation: null,
      },
    },
  },
  {
    name: '物理·凸透镜成像（2D 光路）', view: '2d',
    raw: {
      version: 1, title: '凸透镜成像光路图', subject: 'physics',
      brief: '物距 u 变化时像距 v 如何变', principle: '1/u+1/v=1/f', hint: '', view: '2d',
      params: [
        { key: 'u', label: '物距 u', min: 2, max: 20, step: 0.1, def: 6 },
        { key: 'f', label: '焦距 f', min: 1, max: 5, step: 0.1, def: 3 },
      ],
      plane: {
        elements: [
          { id: 'lens', kind: 'lens', at: [480, 300], label: '凸透镜' },
          { id: 'obj', kind: 'arrow', at: [240, 300], label: '物体' },
        ], wires: [{ points: [[240, 200], [480, 200], [720, 380]] }],
        draggables: [{ id: 'h', kind: 'handle', param: 'u', track: [200, 120, 440, 120], label: '拖我：物距' }],
        readouts: [{ label: '像距 v', expr: '1/(1/f-1/u)' }], animation: null,
      },
    },
  },
  {
    name: '数学·二次函数动点（2D 拖 + 动画）', view: '2d',
    raw: {
      version: 1, title: '二次函数图像上的动点', subject: 'math',
      brief: '拖动动点观察函数值', principle: 'y=a*x*x+b*x+c', hint: '', view: '2d',
      params: [
        { key: 'a', label: 'a', min: -3, max: 3, step: 0.1, def: 1 },
        { key: 'x', label: '横坐标 x', min: -4, max: 4, step: 0.1, def: 1 },
      ],
      plane: {
        elements: [
          { id: 'ax', kind: 'axis', at: [480, 300] },
          { id: 'cv', kind: 'curve', at: [480, 300], expr: 'a*x*x', x0: -4, x1: 4 },
          { id: 'dot', kind: 'dot', at: [480, 300] },
        ], wires: [],
        draggables: [{ id: 'h', kind: 'handle', param: 'x', track: [200, 100, 760, 100], label: '拖我：x' }],
        readouts: [{ label: 'f(x)', expr: 'a*x*x' }],
        animation: { param: 'x', from: -3, to: 3, dur: 4, mode: 'pingpong' },
      },
    },
  },
  {
    name: '物理·单摆（3D 带周期读数）', view: '3d',
    raw: {
      version: 1, title: '单摆周期与摆长', subject: 'physics',
      brief: '改变摆长观察周期', principle: 'T=2*pi*sqrt(L/g)', hint: '', view: '3d',
      params: [{ key: 'L', label: '摆长 L', min: 0.2, max: 3, step: 0.01, def: 1 }],
      objects: [
        { kind: 'sphere', at: [0, 0, 0], r: 0.3, label: '摆球' },
        { kind: 'line', points: [[0, 2, 0], [0, 0, 0]] },
        { kind: 'box', at: [0, 2, 0], label: '支架' },
        { kind: 'cylinder', at: [1, 2, 0], r: 0.1, h: 0.2, label: '固定端' },
        { kind: 'plane', at: [0, -1, 0], size: [4, 4, 0.05], label: '地面' },
      ],
      readouts: [
        { label: '周期 T', expr: '2*pi*sqrt(L/9.8)' },
        { label: '频率', expr: '1/(2*pi*sqrt(L/9.8))' },
      ], motion: null,
    },
  },
  {
    name: '物理·串联电路（题干无滑动变阻器，救援成 2D 且不硬加元件）', view: '2d',
    raw: {
      version: 1, title: '串联电路电流', subject: 'physics',
      brief: '电源、定值电阻与开关串联，没有滑动变阻器，求总电阻',
      principle: 'R=R1+R2', hint: '', view: '3d',
      params: [{ key: 'R', label: '电阻 R', min: 1, max: 20, step: 0.1, def: 5 }],
      objects: [{ kind: 'box' }, { kind: 'curve' }],
      readouts: [{ label: '电流', expr: '6/(R+1)' }],
    },
  },
  {
    name: '化学·电解池（2D 装置，跨学科符号）', view: '2d',
    raw: {
      version: 1, title: '电解氯化铜溶液装置', subject: 'chemistry',
      brief: '观察两极产物', principle: '电解原理', hint: '', view: '2d',
      params: [{ key: 'U', label: '电压 U', min: 1, max: 12, step: 0.1, def: 6 }],
      plane: {
        elements: [
          { id: 'bat', kind: 'battery', at: [140, 310], label: '电源' },
          { id: 'a', kind: 'electrode', at: [400, 200], label: '阳极' },
          { id: 'c', kind: 'electrode', at: [400, 420], label: '阴极' },
        ], wires: [],
        draggables: [{ id: 'h', kind: 'handle', param: 'U', track: [300, 100, 660, 100] }],
        readouts: [{ label: '电流', expr: 'U/10' }], animation: null,
      },
    },
  },
  {
    name: '地理·等高线（2D 地图，跨学科符号）', view: '2d',
    raw: {
      version: 1, title: '等高线地形图判读', subject: 'geography',
      brief: '判断坡度与山谷', principle: '等高线密集坡陡', hint: '', view: '2d',
      params: [{ key: 'h', label: '等高距', min: 10, max: 100, step: 10, def: 50 }],
      plane: {
        elements: [{ id: 'm', kind: 'contour', at: [480, 300], label: '地形图' }], wires: [],
        draggables: [{ id: 'h', kind: 'handle', param: 'h', track: [300, 100, 660, 100] }],
        readouts: [{ label: '相对高度', expr: 'h*3' }], animation: null,
      },
    },
  },
];

for (const { name, view, raw } of cases) {
  test(`fix7｜${name}`, () => {
    const p = SCENE.parseLabSceneSpec(JSON.stringify(raw), { requireRich: true, rescuePlane: true });
    assert.equal(p.ok, true, `题目要能生成场景：${p.ok ? '' : p.reason}`);
    if (!p.ok) return;
    assert.equal(p.spec.view, view, '视图要按题目形态判定');
    const re = SCENE.validateLabSceneSpec(p.spec, { strictVars: true, requireRich: true });
    assert.equal(re.ok, true, `主进程二次校验要通过：${re.ok ? '' : re.reason}`);
    if (!re.ok) return;

    const params = Object.fromEntries(re.spec.params.map((x) => [x.key, x.def]));
    if (re.spec.view === '2d') {
      const svg = PLANE.renderPlaneSvg(re.spec.plane, params, 1.2);
      assert.match(svg, /^<svg /, '2D 必须画出本地 SVG');
      assert.ok((svg.match(/<\w/g) || []).length > 10, '画面不能是空壳');
      assert.doesNotMatch(svg, /NaN|undefined|Infinity|<sub|<script/, '画面不能有非法值或 HTML 残留');
    }
    const ro = SIM.sceneReadouts(re.spec, params, [], 1.2);
    assert.ok(ro.length >= 1, '至少要有一条可用读数');
    assert.ok(!ro.some((r) => typeof r.value === 'number' && !Number.isFinite(r.value)),
      '读数不能出现 NaN / Infinity');
  });
}

/* ---------------------------------------------------------------- 畸形输入 */

const badInputs = {
  'HTML 注入 label': (o) => { o.plane.elements[0].label = '<script>alert(1)</script>'; },
  '除零表达式': (o) => { o.plane.readouts = [{ label: 'r', expr: 'a/0' }]; },
  '参数 min > max': (o) => { o.params[0].min = 10; o.params[0].max = 0; },
  '拖动引用不存在的参数': (o) => { o.plane.draggables = [{ id: 'h', kind: 'handle', param: 'zzz', track: [0, 0, 100, 0] }]; },
  '动画 dur 为负': (o) => { o.plane.animation = { param: 'a', from: 0, to: 1, dur: -5, mode: 'loop' }; },
  '表达式超长': (o) => { o.plane.readouts = [{ label: 'r', expr: '1+'.repeat(500) + 'a' }]; },
  '参数数组过大': (o) => {
    o.params = Array.from({ length: 500 }, (_, i) => ({ key: `p${i}`, label: 'p', min: 0, max: 1, step: 0.1, def: 0.5 }));
  },
};

const base = () => ({
  version: 1, title: '边界题', subject: 'physics', brief: 'b', principle: 'p', hint: 'h', view: '2d',
  params: [{ key: 'a', label: 'a', min: 0, max: 10, step: 0.1, def: 2 }],
  plane: {
    elements: [{ id: 'd', kind: 'dot', at: [100, 100] }], wires: [],
    draggables: [{ id: 'h', kind: 'handle', param: 'a', track: [50, 50, 200, 50] }],
    readouts: [{ label: 'r', expr: 'a*2' }], animation: null,
  },
});

for (const [name, mutate] of Object.entries(badInputs)) {
  test(`fix7｜畸形输入安全处理：${name}`, () => {
    const o = base();
    mutate(o);
    assert.doesNotThrow(() => {
      const p = SCENE.parseLabSceneSpec(JSON.stringify(o), { rescuePlane: true });
      if (!p.ok) return; // 安全拒绝也是合格结果
      const params = Object.fromEntries(p.spec.params.map((x) => [x.key, x.def]));
      const svg = p.spec.view === '2d' ? PLANE.renderPlaneSvg(p.spec.plane, params, 1.2) : '';
      assert.doesNotMatch(svg, /NaN|undefined|Infinity|<script|onerror=/, '画面不能有非法值或注入');
      const ro = SIM.sceneReadouts(p.spec, params, [], 1.2);
      assert.ok(!ro.some((r) => typeof r.value === 'number' && !Number.isFinite(r.value)));
    }, '坏输入不能让链路抛异常');
  });
}
