/**
 * Vbeta-fix2：按题视图纠偏 / 3D 空壳救援 回归。
 *
 * 真机反馈：屏幕上是一道「电源路端电压计算」的平面电路图，AI 按题生成却给了
 * 一个标着 3D、只有透视网格和几根彩线的空壳；读数算对了但画面上没有电源、
 * 开关、电阻，也没有可拖的滑片 —— 老师原话「生成无效果」。
 *
 * 这组测试把那道题的原始 3D 空壳喂进生产链路（parseLabSceneSpec requireRich），
 * 断言桌面端能自包含地把它救成可拖 2D 电路图，且不破坏立体题 / 已有 2D 场景。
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

const rescue = dist('shared/lab-scene-rescue.js');
const scene = dist('shared/lab-scene.js');
const plane = dist('shared/lab-plane.js');

/** 复刻真机截图里那份「物理算对、画面空壳」的 3D 场景 */
const circuitShell3D = () => ({
  version: 1,
  title: '电源路端电压计算',
  subject: 'physics',
  brief: '求开关S₁闭合、S₂断开时的路端电压',
  principle: '路端电压 U = E - Ir，其中 I 为总电流',
  hint: '拖动滑片改变电阻，观察路端电压变化',
  params: [{ key: 'R', label: '电阻 R₁=R₂', min: 1, max: 10, step: 0.1, def: 1, unit: 'Ω' }],
  objects: [
    { kind: 'axes', at: [0, 0, 0] },
    { kind: 'line', at: [0, 0, 0], to: [1, 0, 0] },
    { kind: 'line', at: [0, 0, 0], to: [0, 1, 0] },
    { kind: 'line', at: [0, 0, 0], to: [0, 0, 1] },
    { kind: 'label', at: [0.2, 0.2, 0], label: 'U' },
  ],
  motion: null,
  readouts: [
    { label: '路端电压 U', expr: '1.5-1*0.5', unit: 'V' },
    { label: '电路总电阻 R<sub>总</sub>', expr: 'R+0.5', unit: 'Ω' },
  ],
});

test('真机电路题的 3D 空壳 → 本地救成 2D 电路图，读数与参数原样复用', () => {
  const r = rescue.rescueSceneView(circuitShell3D());
  assert.equal(r.rescued, true, '电路题必须纠偏，不能继续给 3D 空壳');
  assert.equal(r.kind, 'circuit');
  assert.equal(r.scene.view, '2d');
  assert.match(r.reason, /2D 电路图/);

  const p = r.scene.plane;
  const kinds = p.elements.map((e) => e.kind);
  assert.ok(kinds.includes('battery'), '必须有电源符号');
  assert.equal(kinds.filter((k) => k === 'switch').length, 2, 'S₁ / S₂ 两个开关');
  assert.ok(kinds.includes('resistor') && kinds.includes('rheostat'), '必须有定值电阻与滑动变阻器');
  assert.ok(p.wires.length >= 3, '主回路导线必须连起来');
  assert.ok(p.animation && p.animation.param === 'x', '必须有动画（老师要求「必须要有动画与实验」）');

  const dk = p.draggables.map((d) => d.kind);
  assert.ok(dk.includes('slider'), '必须有图上可拖的滑片');
  assert.equal(dk.filter((k) => k === 'switch').length, 2, '开关必须能点着拨');
  for (const d of p.draggables) {
    assert.ok(p.readouts !== undefined);
    assert.ok(r.scene.params.some((q) => q.key === d.param), `拖动手柄 ${d.id} 的参数 ${d.param} 必须在 params 里`);
  }

  // 模型算对的两条读数一条都不能丢，且第二条引用原参数 R
  assert.equal(p.readouts.length, 2);
  assert.ok(p.readouts.some((q) => q.expr === '1.5-1*0.5'));
  assert.ok(p.readouts.some((q) => q.expr === 'R+0.5'));
  assert.ok(r.scene.params.some((q) => q.key === 'R'), '原参数 R 必须保留，否则读数会在校验里被丢');
});

test('生产链路 parseLabSceneSpec(requireRich:true) 能把空壳变成可打开的 2D spec', () => {
  const parsed = scene.parseLabSceneSpec(JSON.stringify(circuitShell3D()), { requireRich: true, rescuePlane: true });
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.reason);
  assert.equal(parsed.spec.view, '2d');
  // Vbeta-fix3：元件数量按题干走，不再断言「至少 8 个」的固定模板规模
  assert.ok(parsed.spec.plane && parsed.spec.plane.elements.length >= 4);
  assert.ok(parsed.warnings.some((w) => /2D 电路图/.test(w)), '救援说明要带进 note，让老师知道发生了什么');
  assert.equal(parsed.spec.readouts.length, 2);
  // <sub> 必须在界面文本里消失
  const labels = parsed.spec.readouts.map((q) => q.label).join('|');
  assert.ok(!labels.includes('<') && !labels.includes('>'), `读数名不该残留 HTML 标签：${labels}`);
  assert.match(labels, /电路总电阻 R总/);

  // 二次校验（主进程 recheck / 渲染层 strictVars）必须幂等
  const again = scene.validateLabSceneSpec(parsed.spec);
  assert.equal(again.ok, true, again.ok ? '' : again.reason);
  assert.equal(again.spec.view, '2d');
  assert.equal(again.spec.readouts.length, 2);
});

test('救援后的电路图能渲染成内联 SVG，且带可拖手柄、没有脚本', () => {
  const parsed = scene.parseLabSceneSpec(JSON.stringify(circuitShell3D()), { requireRich: true, rescuePlane: true });
  assert.equal(parsed.ok, true);
  const params = { R: 1, x: 0.5, y: 0.5, sw1: 1, sw2: 0 };
  const svg = plane.renderPlaneSvg(parsed.spec.plane, params, 1.2);
  assert.match(svg, /<svg/);
  assert.match(svg, /data-drag="slide"/, '滑片手柄必须可拾取');
  assert.match(svg, /data-drag="sw1d"/, '开关必须可点击');
  assert.ok(!/<script|<html|javascript:/i.test(svg), '模型内容不能变成可执行标记');
  assert.ok(svg.includes('电源'), '图上要看得见电源标注');
});

test('立体几何 / 分子构型不被误判成平面', () => {
  const solid = {
    ...circuitShell3D(),
    title: '正方体截面与空间几何',
    brief: '空间中棱锥的体积与二面角',
    principle: '立体几何，绕轴旋转截面',
    hint: '',
    params: [{ key: 'a', label: '棱长', min: 1, max: 5, step: 0.1, def: 2 }],
    objects: [
      { kind: 'polyhedron', at: [0, 0, 0] },
      { kind: 'box', at: [1, 0, 0] },
      { kind: 'sphere', at: [0, 1, 0] },
      { kind: 'plane', at: [0, 0, 1] },
    ],
    readouts: [{ label: '体积', expr: 'a*a*a' }],
  };
  const r = rescue.rescueSceneView(solid);
  assert.equal(r.rescued, false, '明确立体且有实质 3D 实体时必须放行');
  assert.equal(r.scene, solid);
});

test('模型已经给出 2D 平面场景时不干预（零迁移）', () => {
  const given = {
    version: 1, title: '串联电路', subject: 'physics',
    brief: '串联分压', principle: '', hint: '拖动滑片',
    view: '2d',
    params: [{ key: 'x', label: '滑片', min: 0, max: 1, step: 0.01, def: 0.5 }],
    plane: {
      elements: [{ id: 'bat', kind: 'battery', at: [160, 300] }],
      wires: [], draggables: [{ id: 's', kind: 'slider', param: 'x', track: [100, 300, 300, 300] }],
      readouts: [{ label: '位置', expr: 'x' }],
      animation: null,
    },
  };
  const r = rescue.rescueSceneView(given);
  assert.equal(r.rescued, false);
  assert.equal(r.scene, given);
  const parsed = scene.parseLabSceneSpec(JSON.stringify(given), { requireRich: true, rescuePlane: true });
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.reason);
  assert.equal(parsed.spec.plane.elements[0].kind, 'battery');
});

test('平面几何 / 光路 / 函数图等非电路题也能拿到可拖 2D 图', () => {
  for (const [title, brief, marker] of [
    ['动点轨迹', '三角形中动点 P 的运动与相似证明', 'dot'],
    ['凸透镜成像', '光路折射与焦距成像', 'mirror'],
    ['二次函数图像', '抛物线的斜率与极值', 'curve'],
  ]) {
    const raw = { ...circuitShell3D(), title, brief, principle: '', hint: '', params: [], readouts: [] };
    const r = rescue.rescueSceneView(raw);
    assert.equal(r.rescued, true, `${title} 应该纠偏`);
    assert.equal(r.scene.view, '2d');
    const kinds = r.scene.plane.elements.map((e) => e.kind);
    assert.ok(kinds.includes(marker), `${title} 模板应含 ${marker}`);
    assert.ok(r.scene.plane.draggables.some((d) => d.kind === 'point' || d.kind === 'position'));
    assert.ok(r.scene.plane.animation, '都要有动画');
    const parsed = scene.parseLabSceneSpec(JSON.stringify(raw), { requireRich: true, rescuePlane: true });
    assert.equal(parsed.ok, true, `${title}: ${parsed.ok ? '' : parsed.reason}`);
  }
});

test('stripMarkup 把 HTML 下标 / 上标转成 Unicode，并去掉其余标签与实体', () => {
  assert.equal(rescue.stripMarkup('R<sub>1</sub>', 20), 'R₁');
  assert.equal(rescue.stripMarkup('R<sub>总</sub>', 20), 'R总');
  assert.equal(rescue.stripMarkup('x<sup>2</sup>+y<sup>2</sup>', 30), 'x²+y²');
  assert.equal(rescue.stripMarkup('<b>U</b>&nbsp;=&nbsp;E-Ir', 30), 'U = E-Ir');
  assert.equal(rescue.stripMarkup('a<br/>b', 20), 'a b');
  assert.equal(rescue.stripMarkup(123, 20), '');
});

test('3D 场景里的读数标签同样被清洗（asText 共用 stripMarkup）', () => {
  const solid = {
    ...circuitShell3D(),
    title: '正方体截面与空间几何',
    brief: '空间中棱锥的体积与二面角',
    principle: '立体几何', hint: '',
    params: [{ key: 'a', label: '棱长', min: 1, max: 5, step: 0.1, def: 2 }],
    objects: [
      { kind: 'polyhedron', at: [0, 0, 0] }, { kind: 'box', at: [1, 0, 0] },
      { kind: 'sphere', at: [0, 1, 0] }, { kind: 'plane', at: [0, 0, 1] },
      { kind: 'cylinder', at: [0, 0, 2] }, { kind: 'box', at: [-1, 0, 0] },
      { kind: 'sphere', at: [0, -1, 0] },
    ],
    readouts: [
      { label: '体积 a<sup>3</sup>', expr: 'a*a*a' },
      { label: '棱长 R<sub>1</sub>', expr: 'a' },
    ],
  };
  const parsed = scene.parseLabSceneSpec(JSON.stringify(solid), { requireRich: true, rescuePlane: true });
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.reason);
  const labels = parsed.spec.readouts.map((q) => q.label).join('|');
  assert.ok(!labels.includes('<') && !labels.includes('>'), labels);
  assert.match(labels, /体积 a³/);
  assert.match(labels, /棱长 R₁/);
});

test('带数字下标的参数名不再撞车（R1/R2/sw1/sw2 是初高中最常见写法）', () => {
  const r = plane.validateLabPlaneSpec({
    params: [
      { key: 'R1', label: '电阻 R₁', min: 1, max: 10, step: 0.1, def: 1 },
      { key: 'R2', label: '电阻 R₂', min: 1, max: 10, step: 0.1, def: 1 },
      { key: 'sw1', label: '开关 S₁', min: 0, max: 1, step: 1, def: 1 },
      { key: 'sw2', label: '开关 S₂', min: 0, max: 1, step: 1, def: 0 },
    ],
    elements: [{ id: 'bat', kind: 'battery', at: [120, 300] }],
    wires: [],
    draggables: [
      { id: 'd1', kind: 'slider', param: 'R1', track: [100, 300, 300, 300] },
      { id: 'd2', kind: 'slider', param: 'R2', track: [100, 400, 300, 400] },
      { id: 's1', kind: 'switch', param: 'sw1', track: [100, 200, 200, 200] },
      { id: 's2', kind: 'switch', param: 'sw2', track: [300, 200, 400, 200] },
    ],
    readouts: [{ label: '总电阻', expr: 'R1+R2' }],
    animation: null,
  });
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.deepEqual(r.params.map((p) => p.key), ['R1', 'R2', 'sw1', 'sw2']);
  assert.equal(r.spec.draggables.length, 4, '四个可拖对象都得留下');
  assert.equal(r.spec.readouts.length, 1, '引用 R1/R2 的读数不能因参数丢失而被跳过');
  assert.ok(!r.warnings.some((w) => /重复|不在 params/.test(w)), r.warnings.join('；'));
  const svg = plane.renderPlaneSvg(r.spec, { R1: 1, R2: 1, sw1: 1, sw2: 0 }, 0);
  assert.match(svg, /data-drag="s1"/);
  assert.match(svg, /data-drag="s2"/);
});

test('救援只在生产链路显式开启；校验层默认保持 3D 零迁移', () => {
  // 用一份有实质 3D 实体、但题干明确是电路的场景：默认必须保持 3D，开启后才纠偏。
  const withSolids = {
    ...circuitShell3D(),
    objects: [
      { kind: 'box', at: [0, 0, 0] }, { kind: 'sphere', at: [1, 0, 0] },
      { kind: 'cylinder', at: [0, 1, 0] }, { kind: 'plane', at: [0, 0, 1] },
      { kind: 'axes', at: [0, 0, 0] },
    ],
  };
  const raw = JSON.stringify(withSolids);
  // 默认（不开启救援）用宽松校验即可：这里只验证「视图不被改、3D 物体不被清空」
  const plain = scene.parseLabSceneSpec(raw);
  assert.equal(plain.ok, true, plain.ok ? '' : plain.reason);
  assert.notEqual(plain.spec.view, '2d', '不传 rescuePlane 时不得改变既有 3D 场景');
  assert.ok(plain.spec.objects.length >= 4, '原 3D 物体必须原样保留');

  const enabled = scene.parseLabSceneSpec(raw, { requireRich: true, rescuePlane: true });
  assert.equal(enabled.ok, true, enabled.ok ? '' : enabled.reason);
  assert.equal(enabled.spec.view, '2d', '明确电路信号即使有 3D 实体也要纠偏');
  assert.equal(enabled.spec.objects.length, 0);
});

test('源码接线：徽标按视图显示、救援层挂在 parse 入口', () => {
  const jsx = read('src/renderer/components/LabWindow.tsx');
  assert.ok(!/<span className="lab-logo">3D<\/span>/.test(jsx), '不能再写死 3D');
  assert.match(jsx, /isPlane \? '2D' : '3D'/);

  const src = read('src/shared/lab-scene.ts');
  assert.match(src, /rescueSceneView\(pruned\.scene\)/, '救援必须挂在 parseLabSceneSpec（参数按题剔除之后）而不是单条云端分支');
  assert.match(src, /pruneSceneParams\(p\.value\)/, '参数保真也要挂在 parse 入口');
  assert.match(src, /opts\.rescuePlane === true/, '救援必须是显式开关，不能默认开启');
  assert.match(src, /stripMarkup\(v, max\)/, 'asText 必须共用标签清洗');
  assert.ok(!/const clean = v\.replace\(\/\[\\u0000/.test(src), '旧 asText 实现应已替换');

  const ipc = read('src/main/ipc.ts');
  assert.equal((ipc.match(/rescuePlane: true/g) ?? []).length, 2, '云端与本地两条生成链路都要开启救援');
});
