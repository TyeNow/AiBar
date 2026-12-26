/**
 * Vbeta-fix8：电路物理救援回归。
 *
 * 真机反复反馈「生成无效果 / 无效」：2D 电路图里滑片能拖、电流表与灯泡读数都在，
 * 但拖动滑片时读数纹丝不动 —— 因为模型把「电流表读数」写成了独立输入参数，而滑片
 * 位置 x 没被任何读数引用。本组测试锁定这个「滑片脱节」签名，并确认救援只在脱节时触发。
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

const { repairCircuitPlane } = dist('shared/lab-plane.js');
const { parseLabSceneSpec } = dist('shared/lab-scene.js');
const { compileExpr } = dist('shared/lab-expr.js');

/** 复刻截图里那张「灯泡正常发光时的电阻」—— 脱节电路（电流表读数是独立参数，x 未驱动任何读数） */
function disconnectedScene() {
  return {
    version: 1,
    title: '灯泡正常发光时的电阻',
    subject: 'physics',
    brief: '滑动变阻器滑片移动使灯泡正常发光，求此时灯泡电阻',
    view: '2d',
    params: [
      { key: 'I', label: '电流表读数', min: 0.5, max: 2, step: 0.01, def: 1.43, unit: 'A' },
      { key: 'Vr', label: '灯泡额定电压', min: 1, max: 10, step: 0.1, def: 6.3, unit: 'V' },
      { key: 'x', label: '滑片位置', min: 0, max: 1, step: 0.01, def: 0.66 },
    ],
    plane: {
      elements: [
        { id: 'bat', kind: 'battery', at: [160, 300], label: '电源 8V' },
        { id: 'am', kind: 'ammeter', at: [340, 170], label: '表头 Rg' },
        { id: 'lamp', kind: 'lamp', at: [520, 170], label: 'L' },
        { id: 'rh', kind: 'rheostat', at: [820, 310], label: '滑动变阻器' },
      ],
      wires: [
        { points: [[160, 300], [160, 170], [820, 170]] },
        { points: [[160, 300], [160, 450], [820, 450], [820, 310]] },
      ],
      draggables: [
        { id: 'slide', kind: 'slider', param: 'x', track: [775, 278, 865, 278], host: 'rh', label: '拖我：滑片' },
      ],
      readouts: [
        { label: '灯泡电阻', expr: 'Vr/I', unit: 'Ω' },
        { label: '灯泡功率', expr: 'Vr*I', unit: 'W' },
      ],
      animation: null,
    },
  };
}

function evalPlane(plane, params) {
  const out = {};
  for (const r of plane.readouts) {
    const c = compileExpr(r.expr);
    out[r.label] = c.ok ? Number(c.expr.eval(params).toFixed(3)) : Number.NaN;
  }
  return out;
}

test('脱节电路：救援把滑片接回，拖动 x 时读数联动变化', () => {
  const parsed = parseLabSceneSpec(JSON.stringify(disconnectedScene()), { requireRich: true, rescuePlane: true });
  assert.equal(parsed.ok, true, '脱节电路应仍能生成');
  const plane = parsed.spec.plane;
  const exprs = plane.readouts.map((r) => r.expr);
  // 电流表读数变成 x 的派生量
  assert.ok(exprs.some((e) => /2\s*-\s*x\s*\*/.test(e)), `应出现 I(x)=2-x*… 派生量，实际：${exprs.join(' | ')}`);
  // 电流表读数不再是独立参数
  const keys = plane.paramSpecs.map((p) => p.key);
  assert.ok(!keys.includes('I'), '电流表读数应从可调参数中移除，改为派生读数');
  assert.ok(keys.includes('x') && keys.includes('Vr'), '滑片 x 与额定电压 Vr 应保留为参数');

  // 拖动滑片：电阻/功率必须变化
  const a = evalPlane(plane, { x: 0.1, Vr: 6.3 });
  const b = evalPlane(plane, { x: 0.9, Vr: 6.3 });
  assert.notEqual(a['灯泡电阻'], b['灯泡电阻'], '拖动滑片应改变灯泡电阻');
  assert.notEqual(a['灯泡功率'], b['灯泡功率'], '拖动滑片应改变灯泡功率');
  // 电流表读数随滑片单调下降（电阻越大电流越小）
  const i0 = evalPlane(plane, { x: 0, Vr: 6.3 })['电流表读数'];
  const i1 = evalPlane(plane, { x: 1, Vr: 6.3 })['电流表读数'];
  assert.ok(i0 > i1, `电流表应随滑片单调下降（x=0:${i0} > x=1:${i1}）`);
  assert.ok(i0 <= 2 + 1e-9 && i1 >= 0.5 - 1e-9, '电流表读数应落在原量程 [0.5, 2] 内');
});

test('已连通电路：读数本来引用 x，救援不误改', () => {
  const scene = disconnectedScene();
  // 把读数直接写成引用 x（模型本来就连好了）
  scene.plane.readouts = [
    { label: '灯泡电阻', expr: 'Vr/(2-x*1.5)', unit: 'Ω' },
    { label: '灯泡功率', expr: 'Vr*(2-x*1.5)', unit: 'W' },
  ];
  const parsed = parseLabSceneSpec(JSON.stringify(scene), { requireRich: true, rescuePlane: true });
  const plane = parsed.spec.plane;
  // 电流表读数不应被二次插入（没多余派生量）
  const roLabels = plane.readouts.map((r) => r.label);
  const ammeterCount = roLabels.filter((l) => /电流表/.test(l)).length;
  assert.ok(ammeterCount <= 1, `已连通电路不应被救援插入重复电流表读数（实际 ${ammeterCount} 个）`);
});

test('非电路平面：没有变阻器滑片则不触发救援', () => {
  const plane = {
    width: 960, height: 600,
    paramSpecs: [{ key: 'x', label: '动点', min: 0, max: 1, step: 0.01, def: 0.5 }],
    elements: [{ id: 'p', kind: 'dot', at: [100, 100], label: 'P' }],
    wires: [],
    draggables: [{ id: 'd', kind: 'point', param: 'x', track: [50, 100, 800, 100], label: '动点' }],
    readouts: [{ label: 'y', expr: '2*x' }],
    animation: null,
  };
  const r = repairCircuitPlane(plane);
  assert.equal(r.changed, false, '没有变阻器/电流表的平面不应被救援');
});

test('变阻器存在但 x 已被读数引用：不重复改造', () => {
  const plane = {
    width: 960, height: 600,
    paramSpecs: [
      { key: 'x', label: '滑片位置', min: 0, max: 1, step: 0.01, def: 0.5 },
      { key: 'I', label: '电流表读数', min: 0.5, max: 2, step: 0.01, def: 1.43, unit: 'A' },
    ],
    elements: [
      { id: 'rh', kind: 'rheostat', at: [820, 310], label: '滑动变阻器' },
      { id: 'am', kind: 'ammeter', at: [340, 170] },
    ],
    wires: [],
    draggables: [{ id: 's', kind: 'slider', param: 'x', track: [775, 278, 865, 278], host: 'rh', label: '滑片' }],
    readouts: [{ label: '电流', expr: 'I*x' }],
    animation: null,
  };
  const r = repairCircuitPlane(plane);
  assert.equal(r.changed, false, 'x 已被读数引用时不应重复改造');
});
