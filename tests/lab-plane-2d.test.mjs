/**
 * Vbeta-fix1：2D 可互动平面实验回归。
 *
 * 老师原话：「必须根据题目智能判断 3D 还是 2D，即使是 2d 也要支持移动，
 * 就像几何画板 geogebra 一样」「要给出例如滑动变阻器的滑片位置 / 动点的位置，
 * 而不是单纯调边长」。
 *
 * 这组测试守五条要害：
 *  ① **2D 不能套 3D 硬规则**：一张标准串联电路图没有体/面类实体、没有 4 个 3D 物体，
 *     若走 requireRich 会被整份打回，老师白等两轮视觉模型。
 *  ② **手柄真的跟着参数动**：renderPlaneSvg 必须把 0~1 归一化值与参数 min/max 对齐。
 *     此前直接把真实值传给 findDragPoint，clamp(v,0,1) 恒为 1 → 滑片永远贴死在终点。
 *  ③ **拖到哪停在哪**：findDragPoint / dragValueFromPoint 往返一致，否则图上拖和侧栏读数对不上。
 *  ④ **符号库覆盖初高中**：电路 / 光学 / 力学 / 几何常用符号与别名都在，模型换个词不至于丢整份场景。
 *  ⑤ **版本号与链路接线**：关于界面不能残留 V1.0.0-Alpha，云端补充提示词必须真的发出去。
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

const plane = dist('shared/lab-plane.js');
const scene = dist('shared/lab-scene.js');

/** 一道典型的「滑动变阻器调光」题，模型应判为 2D */
const circuit = () => ({
  title: '滑动变阻器改变小灯泡亮度',
  subject: 'physics',
  brief: '闭合开关，移动滑片，观察电流表示数',
  principle: 'I = U / (R·x + R₀)',
  hint: '直接拖图上的黄色滑片，也能点开关拨动',
  view: '2d',
  params: [
    { key: 'x', label: '滑片位置', min: 0, max: 1, step: 0.01, def: 0.5, kind: 'slider', dragId: 'slide' },
    { key: 'sw', label: '开关', min: 0, max: 1, step: 1, def: 1, kind: 'toggle' },
    { key: 'R', label: '变阻器总阻值', min: 10, max: 100, step: 1, def: 50, unit: 'Ω' },
  ],
  plane: {
    elements: [
      { id: 'bat', kind: 'battery', at: [160, 300], label: '电源 6V' },
      { id: 'sw', kind: 'switch', at: [260, 300], bind: 'sw' },
      { id: 'r1', kind: 'rheostat', at: [400, 180], label: '滑动变阻器' },
      { id: 'am', kind: 'ammeter', at: [600, 300] },
    ],
    wires: [
      { points: [[160, 300], [260, 300]] },
      { from: 'sw', to: 'r1' },
      { from: 'r1', to: 'am' },
    ],
    draggables: [
      { id: 'slide', kind: 'slider', param: 'x', track: [340, 150, 460, 150], host: 'r1', label: '滑片' },
    ],
    readouts: [
      { label: '接入电阻', expr: 'R*x', unit: 'Ω' },
      { label: '电流', expr: '6*sw/(R*x+10)', unit: 'A' },
    ],
    animation: { param: 'x', from: 0.05, to: 0.95, dur: 4, mode: 'pingpong' },
  },
});

/** 把「模型原始输出」折成 validateLabPlaneSpec 认识的形状 */
function rawPlane(c = circuit()) {
  return {
    params: c.params,
    ...c.plane,
  };
}

function validPlane(c = circuit()) {
  const r = plane.validateLabPlaneSpec(rawPlane(c), { requireRich: true });
  assert.equal(r.ok, true, `2D 场景应通过校验：${r.reason}`);
  return r.spec;
}

test('2D 电路图走自己的校验口径，不被 3D 的 requireRich 打回', () => {
  const r = scene.parseLabSceneSpec(JSON.stringify(circuit()), { requireRich: true });
  assert.equal(r.ok, true, `2D 场景被误杀：${r.reason}`);
  assert.equal(r.spec.view, '2d');
  assert.equal(r.spec.objects.length, 0, '2D 不应产生 3D 物体');
  assert.equal(r.spec.plane.elements.length, 4);
  assert.ok(r.spec.plane.draggables.length >= 1, '滑片必须可拖');
  assert.equal(r.spec.readouts.length, 2);
});

test('没有读数的作图/证明题在 2D 下也算通过，3D 空壳仍被拒', () => {
  const noReadouts = rawPlane();
  noReadouts.readouts = [];
  const r = plane.validateLabPlaneSpec(noReadouts, { requireRich: true });
  assert.equal(r.ok, true, `作图题不该因缺读数被打回：${r.reason}`);

  const empty3d = {
    title: '空壳', subject: 'physics', brief: '', principle: '', hint: '',
    params: [], objects: [], readouts: [],
  };
  assert.equal(scene.parseLabSceneSpec(JSON.stringify(empty3d), { requireRich: true }).ok, false);
});

test('老场景不写 view 时仍按 3D 处理（零迁移）', () => {
  const legacy = {
    title: '斜面', subject: 'physics',
    params: [{ key: 'a', label: 'a', min: 0, max: 10, step: 1, def: 1 }],
    objects: [
      { kind: 'box', at: [0, 0, 0], size: [1, 1, 1] },
      { kind: 'sphere', at: [1, 0, 0], size: [1] },
      { kind: 'cylinder', at: [2, 0, 0], size: [1, 1] },
      { kind: 'plane', at: [0, -1, 0], size: [4, 0.1, 4] },
    ],
    readouts: [{ label: 'a', expr: 'a' }, { label: '2a', expr: '2*a' }],
  };
  // 这里只验「不写 view 仍走 3D 路径」，用宽容解析避开 requireRich 的实体数门槛
  // （3D 硬规则本身由 lab-scene.test.mjs 那组守，不在这里重复构造一份富场景）。
  const r = scene.parseLabSceneSpec(JSON.stringify(legacy));
  assert.equal(r.ok, true, `老 3D 场景应照旧通过：${r.reason}`);
  assert.notEqual(r.spec.view, '2d');
  assert.ok(r.spec.objects.length >= 3, '老场景的 3D 物体应原样保留');
});

test('滑片手柄位置随参数真实变化（归一化回归）', () => {
  const spec = validPlane();
  const handleX = (svg) => {
    const g = /<g data-drag="slide"[\s\S]*?transform="translate\(([-\d.]+),([-\d.]+)\)"/.exec(svg);
    assert.ok(g, 'SVG 里找不到滑片手柄');
    return Number(g[1]);
  };
  const at0 = handleX(plane.renderPlaneSvg(spec, { x: 0, sw: 1, R: 50 }));
  const at1 = handleX(plane.renderPlaneSvg(spec, { x: 1, sw: 1, R: 50 }));
  const atMid = handleX(plane.renderPlaneSvg(spec, { x: 0.5, sw: 1, R: 50 }));
  assert.ok(at1 - at0 > 100, `滑片应沿轨道移动，实际 ${at0} → ${at1}`);
  assert.ok(at0 < atMid && atMid < at1, `中间值应落在两端之间：${at0}/${atMid}/${at1}`);
});

test('参数量纲不是 0~1 时，手柄仍按 min/max 正确换算', () => {
  const c = circuit();
  c.params[0] = { key: 'x', label: '滑片位置', min: 0, max: 100, step: 1, def: 50, kind: 'slider' };
  const spec = validPlane(c);
  const handleX = (svg) => {
    const g = /<g data-drag="slide"[\s\S]*?transform="translate\(([-\d.]+),([-\d.]+)\)"/.exec(svg);
    assert.ok(g);
    return Number(g[1]);
  };
  const lo = handleX(plane.renderPlaneSvg(spec, { x: 0, sw: 1, R: 50 }));
  const hi = handleX(plane.renderPlaneSvg(spec, { x: 100, sw: 1, R: 50 }));
  assert.ok(hi - lo > 100, `0~100Ω 的滑片也必须能拖满全程，实际 ${lo} → ${hi}`);
});

test('图上拖动与参数值往返一致（GeoGebra 式拖动核心）', () => {
  const spec = validPlane();
  const d = spec.draggables[0];
  const env = plane.planeEnv({ x: 0.4, sw: 1, R: 50 });
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    const [x, y] = plane.findDragPoint(d, v, env);
    const back = plane.dragValueFromPoint(d, x, y, env);
    assert.ok(Math.abs(back - v) < 0.02, `往返不一致：${v} → ${back}`);
  }
});

test('动画值按参数 min/max 钳制，读数与画面同源', () => {
  const spec = validPlane();
  for (const t of [0, 0.7, 2, 3.9, 7.3]) {
    const eff = plane.effectivePlaneParams(spec, { x: 0.5, sw: 1, R: 50 }, t);
    assert.ok(eff.x >= 0 && eff.x <= 1, `t=${t} 时 x 越界：${eff.x}`);
    assert.equal(eff.R, 50, '没被动画绑定的参数不应被改动');
  }
});

test('初高中电路/光学/力学符号与常见别名齐全', () => {
  const required = [
    'cell', 'battery', 'dcSource', 'acSource', 'switch', 'switchClosed', 'knifeSwitch',
    'rheostat', 'potentiometer', 'lamp', 'motor', 'buzzer', 'heater',
    'ammeter', 'voltmeter', 'galvanometer', 'ohmmeter', 'multimeter',
    'diode', 'led', 'photodiode', 'transistor', 'thermistor', 'photoresistor',
    'capacitor', 'inductor', 'coil', 'transformer', 'fuse', 'ground', 'junction',
    'resistor', 'relay', 'compass', 'magnet',
    'dot', 'line', 'polyline', 'polygon', 'rect', 'circle', 'arc', 'arrow', 'axis', 'curve', 'text',
    'mirror', 'lens', 'prism', 'ray', 'spring', 'pulley', 'incline', 'block', 'pendulum',
    'molecule', 'orbit', 'field',
    // Vbeta-fix7：跨学科装置符号（化学 / 生物 / 地理）
    'electrode', 'plate', 'membrane', 'screen', 'contour', 'map',
  ];
  for (const k of required) {
    assert.ok(plane.PLANE_SYMBOLS[k], `缺少符号 ${k}`);
    // fix7：符号在表里还不够，模型按提示词写出来的名字必须真能被归一化认出来。
    // 旧实现把 dcSource / switchClosed 这类驼峰名小写化后查表，全部查不到。
    assert.equal(plane.normalizeSymbolKind(k), k, `符号 ${k} 必须能被 normalizeSymbolKind 认出来`);
  }
  assert.equal(plane.normalizeSymbolKind('variable resistor'), 'rheostat');
  assert.equal(plane.normalizeSymbolKind('currentMeter'), 'ammeter');
  assert.equal(plane.normalizeSymbolKind('lightBulb'), 'lamp');
  assert.equal(plane.normalizeSymbolKind('convexLens'), 'lens');
  assert.equal(plane.normalizeSymbolKind('dcsource'), 'dcSource', '小写写法也要认');
  assert.equal(plane.normalizeSymbolKind('planeMirror'), 'mirror', '驼峰别名要能命中');
  assert.equal(plane.normalizeSymbolKind('lightRay'), 'ray');
  assert.equal(plane.normalizeSymbolKind('inclinePlane'), 'incline');
  assert.equal(plane.normalizeSymbolKind('anode'), 'electrode');
  assert.equal(plane.normalizeSymbolKind('contourline'), 'contour');
  assert.equal(plane.normalizeSymbolKind('完全不认识的符号'), null);
});

test('SVG 由本地拼装：模型文本被转义，不出现脚本/外链', () => {
  const raw = rawPlane();
  raw.elements = [
    { id: 'evil', kind: 'text', at: [100, 100], label: '<script>alert(1)</script>' },
    { id: 'x', kind: 'resistor', at: [300, 100] },
  ];
  const r = plane.validateLabPlaneSpec(raw);
  assert.equal(r.ok, true, r.reason);
  const svg = plane.renderPlaneSvg(r.spec, { x: 0.5, sw: 1, R: 50 });
  assert.ok(!/<script/i.test(svg), '不该出现未转义的 script 标签');
  assert.ok(!/javascript:/i.test(svg));
  assert.ok(!/<foreignObject|onerror=|onload=/i.test(svg));
  assert.match(svg, /^<svg /);
});

test('提示词明确要求按题判断 2D/3D，且 2D 必须带可拖对象', () => {
  const sys = scene.buildSceneSystemPrompt();
  assert.match(sys, /view:\s*"2d"/);
  assert.match(sys, /view:\s*"3d"/);
  assert.match(sys, /draggables/);
  assert.match(sys, /滑动变阻器|rheostat/);
  // 3D 硬规则必须被限定在 3D 视图内，不能再当成全局要求去骂平面图
  assert.match(sys, /3D 场景写法|view:"2d" 时不必写 objects/);
  const user = scene.buildSceneUserPrompt('物理', '');
  assert.match(user, /先判断视图|2D/);
});

test('版本号为 Vbeta-fixN，关于界面与 NSIS 不再残留 V1.0.0-Alpha', () => {
  // 断言形态而不是写死某个 fix 编号：每次修复递增版本号时测试不该跟着改。
  const pkg = JSON.parse(read('package.json'));
  const ver = JSON.parse(read('build/version.json'));
  assert.match(pkg.displayVersion, /^Vbeta-fix\d+$/);
  assert.match(pkg.version, /^1\.0\.0-beta\.\d+$/);
  assert.equal(ver.display, pkg.displayVersion, '运行时展示版本必须与 package.json 一致');
  assert.equal(ver.version, pkg.version);
  assert.ok(!/alpha/i.test(pkg.displayVersion + pkg.version + ver.display + ver.version));
  const yml = read('electron-builder.yml');
  assert.match(yml, new RegExp(`Setup-${pkg.displayVersion}`));
  assert.match(yml, new RegExp(`release-${pkg.displayVersion}`));
});

test('桌面端把 2D 规范随 scene 请求下发，未升级的云端也能出 2D', () => {
  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /planePromptSection/);
  assert.match(ipc, /SCENE_VIEW_HINT/);
  assert.match(ipc, /text: SCENE_VIEW_HINT/);
  // 重试提示不能再拿 3D 规则去纠正 2D
  assert.match(ipc, /view:"2d"/);
  assert.doesNotMatch(ipc, /请逐条修正后重新输出完整 JSON：≥4 实体/);
});

test('内置实验清单已下线，布局改为上画布下参数', () => {
  const tsx = read('src/renderer/components/LabWindow.tsx');
  const css = read('src/renderer/components/LabWindow.css');
  assert.doesNotMatch(tsx, /className="lab-list"/);
  assert.match(tsx, /PlaneStage/);
  assert.match(css, /flex-direction:\s*column/);
  assert.match(css, /\.lab-list\s*\{\s*display:\s*none/);
  assert.match(css, /\.plane-stage\s*\{/);
  assert.match(css, /lab-param-groups/);
});
