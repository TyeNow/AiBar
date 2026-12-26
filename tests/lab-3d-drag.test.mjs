/**
 * Vbeta-fix1：3D 图上直接拖（化学键 / 键角 / 原子间距 / 动点）回归。
 *
 * 老师原话：「A4.必须要有动画与实验，我给你举一个例子，滑动变阻器在试验台是可以
 * 移动滑片的，动点是可以移动的，化学键是可以3D拖动可视化的」。
 *
 * 2D 已经有 lab-plane-2d.test.mjs 守 GeoGebra 式拖动；这组守 3D 的同一套语义，
 * 外加三条这条链路独有的坑：
 *  ① drags 必须放在 spec 顶层 —— 挂在 object 上会被 expandOneObject() 展开时丢掉；
 *  ② 带 drags 的 3D 场景不能破坏 requireRich 硬规则，也不能破坏二次校验幂等；
 *  ③ 一条坏手柄只丢自己，不能让老师白等一轮视觉模型。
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

const drag = dist('shared/lab-drag3d.js');
const scene = dist('shared/lab-scene.js');

const resolved = (over = {}) =>
  drag.resolveDrag3D({
    param: 'bond',
    label: '拖动改键长',
    from: [0, 0, 0],
    to: [4, 0, 0],
    min: 0.6,
    max: 2.4,
    step: 0.05,
    ...over,
  });

/** 满足 3D requireRich 的甲烷场景：4+ 实体、4 种 kind、体/面类、2 条引用参数的读数 */
const molecule = () => ({
  title: '甲烷 C–H 键长与键角',
  subject: 'chemistry',
  brief: '拖动 3D 图上的黄色手柄改变 C–H 键长',
  principle: '正四面体键角约 109.5°',
  hint: '拖黄色手柄，原子球和键会一起伸缩',
  view: '3d',
  params: [
    { key: 'bond', label: 'C–H 键长', min: 0.6, max: 2.4, step: 0.05, def: 1.09, unit: 'Å' },
    { key: 'ang', label: '键角', min: 90, max: 120, step: 1, def: 109.5, unit: '°' },
  ],
  objects: [
    { kind: 'sphere', at: [0, 0, 0], size: [0.6, 0.6, 0.6], color: '#88bbff' },
    { kind: 'sphere', at: ['bond', 0, 0], size: [0.4, 0.4, 0.4], color: '#ffd166' },
    { kind: 'box', at: [0, 1, 0], size: [1, 0.2, 1], color: '#7fd1ff' },
    { kind: 'cylinder', at: [0, -1, 0], size: [0.3, 1, 0.3], color: '#9fd2ff' },
    { kind: 'plane', at: [0, -2, 0], size: [4, 0.1, 4], color: '#4b6b8a' },
    { kind: 'line', points: [[0, 0, 0], ['bond', 0, 0]], color: '#ff9f9f' },
    { kind: 'label', text: 'C', at: [0, 0.8, 0] },
  ],
  readouts: [
    { label: '键长', expr: 'bond', unit: 'Å' },
    { label: '原子间距', expr: '2*bond*sin(ang*pi/360)', unit: 'Å' },
  ],
  drags: [
    { param: 'bond', from: [0, 0, 0], to: [4, 0, 0], label: '拖动改键长' },
    { param: 'ang', axis: 'y', span: 2, label: '拖动改键角' },
  ],
});

test('defaultDragTrack：按轴生成对称轨道，span 有上限', () => {
  const x = drag.defaultDragTrack([1, 2, 3], 'x', 2);
  assert.deepEqual(x.from, [-1, 2, 3]);
  assert.deepEqual(x.to, [3, 2, 3]);
  const y = drag.defaultDragTrack([0, 0, 0], 'y', 1.5);
  assert.deepEqual(y.from, [0, -1.5, 0]);
  assert.deepEqual(y.to, [0, 1.5, 0]);
  const z = drag.defaultDragTrack([0, 0, 0], 'z', 999);
  assert.equal(z.to[2], 12, 'span 必须被夹到 12，防止模型写个天文数字把相机拉飞');
});

test('resolveDrag3D：min/max 倒置归一、退化轨道拒绝、非法 step 兜底', () => {
  const r = resolved({ min: 2.4, max: 0.6, step: 0 });
  assert.ok(r);
  assert.equal(r.min, 0.6);
  assert.equal(r.max, 2.4);
  assert.ok(r.step > 0, 'step=0 必须兜底，否则量化会除零');
  assert.equal(drag.resolveDrag3D({ param: 'a', from: [1, 1, 1], to: [1, 1, 1], min: 0, max: 1, step: 0.1 }), null);
});

test('projectDragValue：端点 / 中点 / 越界钳制 / 斜轨道投影', () => {
  const r = resolved();
  assert.equal(drag.projectDragValue(r, [0, 0, 0]), 0);
  assert.equal(drag.projectDragValue(r, [4, 0, 0]), 1);
  assert.equal(drag.projectDragValue(r, [2, 0, 0]), 0.5);
  assert.equal(drag.projectDragValue(r, [-9, 0, 0]), 0, '拖出轨道左侧应钳到 0');
  assert.equal(drag.projectDragValue(r, [99, 0, 0]), 1, '拖出轨道右侧应钳到 1');
  const diag = resolved({ from: [0, 0, 0], to: [3, 3, 0] });
  assert.ok(Math.abs(drag.projectDragValue(diag, [1.5, 1.5, 0]) - 0.5) < 1e-9, '斜轨道投影必须单调');
});

test('dragParamValue：按 step 量化并钳制在 min/max 内', () => {
  const r = resolved();
  assert.equal(drag.dragParamValue(r, 0), 0.6);
  assert.equal(drag.dragParamValue(r, 1), 2.4);
  const mid = drag.dragParamValue(r, 0.5);
  assert.ok(Math.abs(mid - 1.5) <= r.step, `中点应落在量化格点上，实际 ${mid}`);
  assert.equal(drag.dragParamValue(r, -5), 0.6);
  assert.equal(drag.dragParamValue(r, 5), 2.4);
});

test('拖动往返一致：参数值 → 手柄位置 → 投影回参数值（3D 版 GeoGebra 核心）', () => {
  const r = resolved();
  for (const v of [0.6, 0.9, 1.09, 1.5, 2.1, 2.4]) {
    const p = drag.dragHandleAt(r, v);
    const t01 = drag.projectDragValue(r, p);
    const back = drag.dragParamValue(r, t01);
    assert.ok(Math.abs(back - v) <= r.step + 1e-6, `往返不一致：${v} → ${back}`);
  }
  assert.deepEqual(drag.dragHandleAt(r, r.min), [0, 0, 0]);
  assert.deepEqual(drag.dragHandleAt(r, r.max), [4, 0, 0]);
});

test('validateDrag3D：接受合法声明，拒绝未声明参数 / 非法 axis / 坏坐标', () => {
  assert.equal(drag.validateDrag3D({ param: 'bond', from: [0, 0, 0], to: [4, 0, 0] }, ['bond']), null);
  assert.match(drag.validateDrag3D({ param: 'nope' }, ['bond']), /未声明的参数/);
  assert.match(drag.validateDrag3D({ param: 'bond', axis: 'w' }, ['bond']), /axis/);
  assert.match(drag.validateDrag3D({ param: 'bond', at: [0, 1] }, ['bond']), /3 元数组/);
  assert.match(drag.validateDrag3D({ param: 'bond', span: -1 }, ['bond']), /span/);
  assert.match(drag.validateDrag3D({ param: 'bond', at: [0, Infinity, 0] }, ['bond']), /非有限/);
});

test('带 drags 的 3D 场景通过 requireRich，drags 原样保留在 spec 顶层', () => {
  const r = scene.parseLabSceneSpec(JSON.stringify(molecule()), { requireRich: true });
  assert.equal(r.ok, true, `3D 可拖场景被误杀：${r.reason}`);
  assert.equal(r.spec.view, '3d');
  assert.equal(r.spec.drags.length, 2);
  assert.equal(r.spec.drags[0].param, 'bond');
  assert.equal(r.spec.drags[1].axis, 'y');
  assert.ok(r.spec.objects.some((o) => JSON.stringify(o.at).includes('bond')), '物体坐标必须引用被拖参数');
});

test('坏手柄只丢自己并记 warning，不整份打回模型重做', () => {
  const m = molecule();
  m.drags.push({ param: 'missing', from: [0, 0, 0], to: [1, 0, 0] });
  m.drags.push({ param: 'bond', at: 'bad' });
  const r = scene.parseLabSceneSpec(JSON.stringify(m), { requireRich: true });
  assert.equal(r.ok, true, `一条坏手柄不该毁掉整场实验：${r.reason}`);
  assert.equal(r.spec.drags.length, 2, '非法手柄应被丢弃，合法的留下');
  assert.ok(r.warnings.some((w) => /3D 拖动手柄/.test(w)), '丢弃原因要写进 warnings');
});

test('drags 二次校验幂等（parse → recheck → strictVars 三次走同一份 spec）', () => {
  const first = scene.parseLabSceneSpec(JSON.stringify(molecule()), { requireRich: true });
  assert.equal(first.ok, true);
  const second = scene.validateLabSceneSpec(first.spec, { requireRich: true });
  assert.equal(second.ok, true, `二次校验不该把 drags 弄丢：${second.reason ?? ''}`);
  assert.equal(second.spec.drags.length, first.spec.drags.length);
  assert.deepEqual(second.spec.drags, first.spec.drags);
});

test('2D 场景不受 3D drags 影响（视图分流互不串台）', () => {
  const m = molecule();
  m.view = '2d';
  m.plane = {
    elements: [{ id: 'c', kind: 'cell', at: [100, 300] }],
    params: m.params,
    readouts: [{ label: '键长', expr: 'bond' }],
    draggables: [{ id: 'h', kind: 'slider', param: 'bond', track: [100, 200, 500, 200] }],
  };
  const r = scene.parseLabSceneSpec(JSON.stringify(m), { requireRich: true });
  assert.equal(r.ok, true, `2D 不该被顶层 drags 干扰：${r.reason}`);
  assert.equal(r.spec.view, '2d');
  assert.equal(r.spec.drags, undefined, '2D 走 plane.draggables，不应带 3D drags');
});

test('提示词把 3D drags 规范同时下发到 system / user / 桌面端补充文本', () => {
  const sys = scene.buildSceneSystemPrompt();
  const usr = scene.buildSceneUserPrompt('化学', '');
  const section = drag.drag3DPromptSection();
  assert.match(sys, /"drags"|drags/);
  assert.match(sys, /化学键长|键角/);
  assert.match(usr, /顶层 drags/);
  assert.match(section, /from→to|from.*to/);
  assert.match(section, /黄色手柄/);
  assert.ok(section.length < 1400, '补充文本要克制，别把未升级云端的上下文撑爆');
});

test('AI 生成场景下方向键不能切回内置实验（会丢题目场景）', () => {
  const win = read('src/renderer/components/LabWindow.tsx');
  const m = /if \(\(e\.key === 'ArrowLeft'[\s\S]{0,420}?chooseExperiment\(next\);/.exec(win);
  assert.ok(m, '找不到方向键切换内置实验的分支');
  assert.match(m[0], /!specRef\.current/, 'AI 场景必须挡住方向键，否则老师误按就丢当前题目');
});

test('交付物里不残留旧版本号：编译产物去注释 + 版本说明与实现一致', () => {
  const tsconfig = JSON.parse(read('tsconfig.electron.json'));
  assert.equal(tsconfig.compilerOptions.removeComments, true, '编译产物不该带历史版本注释');
  const v = read('src/main/app-version.ts');
  assert.match(v, /Vbeta-fix\[N\]/, '版本注释要描述当前实现');
  assert.doesNotMatch(v, /展示.*V1\.0\.0-alpha|老师看到的版本名是 `Valpha`/);
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.displayVersion, /^Vbeta-fix\d+$/);
});

test('源码接线：手柄真的被画出来、能被拾取、拖动时不复位时间', () => {
  const gen = read('src/renderer/lab/generated-scene.ts');
  const win = read('src/renderer/components/LabWindow.tsx');
  const ipc = read('src/main/ipc.ts');
  const css = read('src/renderer/components/LabWindow.css');
  assert.match(gen, /pickables/, '渲染层必须暴露可拾取手柄');
  assert.match(gen, /dragSpecOf/, '命中后要能反查数值化轨道');
  assert.match(gen, /spec\.drags/, '手柄必须读 spec 顶层 drags，不能挂在展开后的物体上');
  assert.match(gen, /userData\.labDrag/);
  assert.match(win, /Raycaster|raycaster/, '3D 拖动必须走射线拾取');
  assert.match(win, /projectDragValue/);
  assert.match(win, /dragParamValue/);
  assert.match(win, /dragActiveRef\.current/, '拖动中不能复位时间 / 物理状态');
  assert.match(win, /lab-drag-hint/, '要给出可发现的操作提示');
  assert.match(css, /\.lab-drag-hint/);
  assert.match(ipc, /drag3DPromptSection/, '未升级云端也要靠补充文本拿到 3D 拖动规范');
  assert.match(ipc, /text: SCENE_VIEW_HINT/);
  assert.match(ipc, /view:"3d"：[\s\S]*?drags/, '重试提示的 3D 分档也要提醒写 drags');
});
