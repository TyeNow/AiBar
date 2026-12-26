/**
 * Valpha-fix13：通电直导线磁场 · 线框电磁感应（富实验）回归测试。
 *
 * 老师原话：「效果仍然不佳，难道什么电流和磁感线只是文字？我给你看看真正的实验长什么样子」。
 * 这张参考图里是：电流箭头、左 × 右 ⊙ 的磁场符号阵列、可平移的两个线框、
 * 磁通量 Φ / 感应电动势 ε / 感应电流方向 / r₁ r₂ 的真实读数。
 *
 * 所以这里钉死的不是「有没有 objects」，而是：
 *  · 读数必须来自 B=μ₀I/2πr 与 Φ=∫B·dS，且随参数、随平移连续变化；
 *  · 电流反向时 × / ⊙ 整片翻面、Φ 与 ε 变号（不是换一行文字）；
 *  · 线框到位后 ε 归零（楞次定律的物理边界）；
 *  · 3D 场景里真的有箭头 / 符号阵列 / 两个线框 / 距离标注。
 *
 * 运行：npm run build 后 node --test tests/wire-loop.test.mjs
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

const spec = require(path.join(root, 'dist-electron', 'shared', 'lab-spec.js'));
const phy = require(path.join(root, 'dist-electron', 'shared', 'lab-physics.js'));

const ID = 'wire-loop-induction';
const def = () => spec.defaultLabParams(ID);

test('目录：富实验有 7 条可互动参数，文案齐全，四科仍齐', () => {
  const e = spec.getLabExperiment(ID);
  assert.ok(e, '实验必须在本地目录里，不能靠模型现编');
  assert.equal(e.subject, 'physics');
  assert.equal(e.dynamic, true, '线框要能平移演示');
  assert.equal(e.params.length, 7);
  assert.ok(e.brief && e.principle && e.hint);
  assert.match(e.principle, /μ₀I|μ0I|2πr/);
  assert.equal(spec.LAB_EXPERIMENT_IDS.length, 11);
});

test('物理：默认电流向下 → 左 × 右 ⊙（与老师参考图一致）', () => {
  const f = phy.wireLoopPhysics(def(), [0, 0]);
  assert.equal(f.currentSign, -1);
  assert.equal(f.rightSign, 1, '右侧 ⊙ 出纸面');
  assert.equal(f.leftSign, -1, '左侧 × 入纸面');
});

test('物理：B=μ₀I/(2πr)，默认值算出来是 8 μT，且 B₁>B₂', () => {
  const f = phy.wireLoopPhysics(def(), [0, 0]);
  // μ₀·2/(2π·0.05) = 8×10⁻⁶ T
  assert.ok(Math.abs(f.B1 - 8e-6) < 1e-12, `B₁=${f.B1}`);
  assert.ok(f.B1 > f.B2);
  assert.ok(Math.abs(f.B2 - (8e-6 * 0.05) / 0.13) < 1e-12);
  const doubled = phy.wireLoopPhysics({ ...def(), current: 4 }, [0, 0]);
  assert.ok(Math.abs(doubled.B1 - 2 * f.B1) < 1e-12, '电流翻倍，B 必须翻倍');
});

test('物理：Φ=K·ln(r₂/r₁)，线框平移后磁通量单调减小', () => {
  const p = def();
  const a = phy.wireLoopPhysics(p, [0, 0]);
  const K = (phy.MU_0 * p.current * p.loopHeight) / (2 * Math.PI);
  assert.ok(Math.abs(a.flux - K * Math.log(a.r2 / a.r1)) < 1e-18, '磁通量必须是解析积分，不是拍脑袋常数');
  const travel = phy.wireLoopTravel(p);
  const b = phy.wireLoopPhysics(p, [0.5, 0.5 * travel]);
  const c = phy.wireLoopPhysics(p, [1, travel]);
  assert.ok(b.r1 > a.r1 && c.r1 > b.r1, '平移进度必须真的推动 r₁');
  assert.ok(Math.abs(b.flux) < Math.abs(a.flux));
  assert.ok(Math.abs(c.flux) < Math.abs(b.flux));
  assert.ok(a.emf > 0 && c.emf === 0, '到位后停下，ε 必须归零');
  assert.match(c.induced, /无/);
});

test('物理：电流反向 → × / ⊙ 翻面、Φ 与 ε 变号、感应电流方向反转', () => {
  const p = def();
  const down = phy.wireLoopPhysics(p, [0, 0]);
  const up = phy.wireLoopPhysics({ ...p, direction: 1 }, [0, 0]);
  assert.equal(up.rightSign, -down.rightSign);
  assert.equal(up.leftSign, -down.leftSign);
  assert.ok(Math.abs(up.flux + down.flux) < 1e-18);
  assert.ok(Math.abs(up.emf + down.emf) < 1e-18);
  assert.notEqual(up.induced, down.induced);
  assert.match(down.induced, /逆时针/);
  assert.match(up.induced, /顺时针/);
});

test('物理：匝数 N 放大总磁链与 ε，速度 v 只放大 ε', () => {
  const p = def();
  const base = phy.wireLoopPhysics(p, [0, 0]);
  const n5 = phy.wireLoopPhysics({ ...p, turns: 5 }, [0, 0]);
  assert.ok(Math.abs(n5.fluxTotal - 5 * base.fluxTotal) < 1e-18);
  assert.ok(Math.abs(n5.emf - 5 * base.emf) < 1e-18);
  const fast = phy.wireLoopPhysics({ ...p, speed: 0.06 }, [0, 0]);
  assert.ok(Math.abs(fast.flux - base.flux) < 1e-18, '磁通量与速度无关');
  assert.ok(Math.abs(fast.emf - 2 * base.emf) < 1e-18, 'ε 与速度成正比');
});

test('积分：advanceLab 匀速推进并钉在终点，不改坏参数', () => {
  const p = def();
  let s = phy.initialLabState(ID, p);
  assert.deepEqual(s, [0, 0]);
  for (let i = 0; i < 600; i += 1) s = phy.advanceLab(ID, p, s, 1 / 60);
  assert.equal(s[0], 1, '必须停在 progress=1，不能越界');
  assert.ok(s[1] > 0 && s[1] <= phy.wireLoopTravel(p) + 1e-12);
  const weird = phy.advanceLab(ID, { ...p, r1: Number.NaN }, s, 1 / 60);
  assert.ok(Number.isFinite(weird[0]) && Number.isFinite(weird[1]), 'coerce 必须挡住坏参数');
});

test('读数：12 行全是真数值 / 判定结论，含 Φ、ε、方向、r₁ r₂', () => {
  const p = def();
  const r = phy.labReadouts(ID, p, phy.initialLabState(ID, p), 0);
  assert.ok(r.length >= 10, `读数太少：${r.length}`);
  const labels = r.map((x) => x.label).join('|');
  for (const key of ['磁通量', '感应电动势', '感应电流方向', 'r₁', 'r₂', '磁场方向']) {
    assert.ok(labels.includes(key), `缺读数：${key}`);
  }
  for (const x of r) {
    if (typeof x.value === 'number') assert.ok(Number.isFinite(x.value), `${x.label} 不能是 NaN/Inf`);
  }
  const flux = r.find((x) => x.label.includes('磁通量'));
  assert.ok(Math.abs(flux.value) > 0, '不能是「本题未给出读数」那种空态');
});

test('接线：3D 场景真的画箭头 / ×⊙ 阵列 / 两个线框 / 距离标注', () => {
  const scenes = read('src/renderer/lab/scenes.ts');
  const body = scenes.slice(scenes.indexOf('class WireLoopScene'), scenes.indexOf('const FACTORY'));
  assert.ok(body.length > 1000, '富实验场景代码切片失效');
  assert.match(body, /glyph\('I'/, '要有电流标注');
  assert.match(body, /arrowHead\(from, to, C\.blue\)/, '要有真正的电流箭头几何');
  assert.match(body, /'⊙'/, '要有出纸面符号');
  assert.match(body, /'×'/, '要有入纸面符号');
  assert.match(body, /lineFrom\(loopCorners/, '要有实线线框');
  assert.match(body, /'a′'/, '要有新线框顶点标签');
  assert.match(body, /Math\.cos\(a\)/, '要有环绕导线的磁感线');
  assert.match(body, /addInducedArrows/, '要有感应电流方向箭头');
  assert.match(body, /measure1|r₁/, '要有距离标注');
  assert.match(body, /wireLoopPhysics\(/, '方向必须与物理内核同源');
  assert.match(scenes, /'wire-loop-induction': \(\) => new WireLoopScene\(\)/, '必须注册进工厂');

  const physics = read('src/shared/lab-physics.ts');
  assert.match(physics, /case 'wire-loop-induction':/, '物理内核要有分支');
  assert.match(read('src/shared/lab-spec.ts'), /id: 'wire-loop-induction'/);
});

test('验收：真机 WebGL 脚本把富实验列入逐个切换清单', () => {
  const script = read('scripts/lab-webgl-check.mjs');
  assert.match(script, /'wire-loop-induction',/, '新实验必须参与真机逐个渲染验收');
});
