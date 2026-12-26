/**
 * Valpha-fix12：空壳场景（只有坐标轴 + 文字标签）必须被拒绝。
 *
 * 老师截图里的那条「成功」生成，画面只有一副空坐标轴和一行「通电直导线方向」，
 * 导线没有、磁场箭头没有、读数永远「正在计算…」。校验器当时只要求「至少一个物体」，
 * 于是空壳也算成功——比报错更糟，因为老师以为已经生成好了。
 *
 * 这里钉死：
 *  ① 只有 axes / label → 拒绝，且理由点名「没有实体」，能直接回灌模型重试；
 *  ② 真正的磁场题（导线 cylinder + 磁场 arrow + 磁感线 line）→ 通过；
 *  ③ 读数缺失只告警不拒绝（纯定性演示是合法的），但界面要如实说"没有读数"；
 *  ④ 接线：拒绝理由会进 runAiScene 的重试环（不是一巴掌打死）。
 *
 * 运行：npm run build 后 node --test tests/lab-scene-solid.test.mjs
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

const { validateLabSceneSpec, parseLabSceneSpec, buildSceneSystemPrompt } = require(
  path.join(root, 'dist-electron', 'shared', 'lab-scene.js'),
);

const base = () => ({
  title: '通电直导线磁场方向',
  subject: 'physics',
  brief: '演示通电直导线周围磁场方向分布',
  principle: '右手螺旋定则',
  hint: '移动线框观察方向不变',
  params: [],
  objects: [],
  readouts: [],
});

test('空壳：只有坐标轴 + 文字标签 → 拒绝，理由要点名"没有实体"', () => {
  const s = base();
  s.objects = [
    { kind: 'axes', len: 3 },
    { kind: 'label', text: '通电直导线方向', at: [0, 0, 0] },
  ];
  const r = validateLabSceneSpec(s);
  assert.equal(r.ok, false, '只有轴和字不算实验');
  assert.match(r.reason, /实体/, '理由里必须出现「实体」，模型才知道该补什么');
  assert.match(r.reason, /坐标轴|标签/, '要让模型知道被嫌弃的是什么');
});

test('空壳：只有 axes（连字都没有）→ 同样拒绝', () => {
  const s = base();
  s.objects = [{ kind: 'axes' }];
  const r = validateLabSceneSpec(s);
  assert.equal(r.ok, false);
  assert.match(r.reason, /实体/);
});

test('真实验：导线 cylinder + 磁场 arrow + 磁感线 line → 通过', () => {
  const s = base();
  s.objects = [
    { kind: 'axes', len: 3 },
    { kind: 'cylinder', r: 0.12, h: 4, at: [0, 2, 0], color: '#ffd479' },
    { kind: 'arrow', from: [1, 2, 0], to: [1.8, 2, 0], color: '#6bd0ff' },
    { kind: 'arrow', from: [-1, 2, 0], to: [-1.8, 2, 0], color: '#6bd0ff' },
    { kind: 'line', points: [[0, 2, 0], [1, 2, 0], [0, 2, 1], [-1, 2, 0], [0, 2, -1], [1, 2, 0]] },
    { kind: 'label', text: 'B', at: [1.9, 2, 0] },
  ];
  const r = validateLabSceneSpec(s);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.spec.objects.length, 6, '六件都要保留（轴与字只是不算"实体"）');
});

test('只有 label + 一个实体 → 通过（实体存在即可）', () => {
  const s = base();
  s.objects = [{ kind: 'label', text: 'mg' }, { kind: 'sphere', r: 0.3, at: [0, 0, 0] }];
  const r = validateLabSceneSpec(s);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
});

test('读数缺失：只告警不拒绝，且告警说清"没有读数"', () => {
  const s = base();
  s.objects = [{ kind: 'sphere', r: 0.3, at: [0, 0, 0] }];
  const r = validateLabSceneSpec(s);
  assert.equal(r.ok, true);
  assert.ok(
    r.warnings.some((w) => /没有给出可计算的读数/.test(w)),
    `应告警读数缺失：${r.warnings.join(' | ')}`,
  );
});

test('端到端：空壳 JSON 被 parseLabSceneSpec 拒绝（含 reason 可回灌）', () => {
  const raw = JSON.stringify({
    title: '通电直导线磁场方向',
    subject: 'physics',
    brief: '演示磁场方向',
    principle: '右手螺旋定则',
    params: [],
    objects: [{ kind: 'axes' }, { kind: 'label', text: '通电直导线方向', at: [0, 0, 0] }],
  });
  const r = parseLabSceneSpec(raw);
  assert.equal(r.ok, false);
  assert.match(r.reason, /实体/);
});

test('提示词：明确要求画实体，并给出跨学科的组件画法', () => {
  const p = buildSceneSystemPrompt();
  assert.match(p, /把题目里真实存在的结构画出来/);
  assert.match(p, /空场景/, '要告诉模型空场景会被判失败');
  assert.match(p, /cylinder/, '要给出导线/杆的画法');
  assert.match(p, /arrow/, '要给出矢量箭头的画法');
  // fix14：空壳验收写进硬约束，且跨学科（立体几何 / 分子 / 函数 / 磁场）
  assert.match(p, /至少 4 个实体物体/);
  assert.match(p, /至少 3 种不同的 kind/);
  assert.match(p, /至少 2 条 readouts/);
  assert.match(p, /立体几何|分子|函数图像|磁场方向/);
});

test('界面：读数空态区分「本题未给出读数」与「正在计算…」', () => {
  const src = read('src/renderer/components/LabWindow.tsx');
  assert.match(src, /本题未给出读数/, '没给读数时不能永远显示"正在计算…"');
  assert.match(src, /sceneSpec\.readouts/, '要用场景是否声明读数来判断，而不是看求值结果');
});

test('接线：拒绝理由会进重试环（模型能收到并改）', () => {
  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /MAX_SCENE_TRIES/);
  assert.match(ipc, /上一轮没有成功：\$\{lastReason\}/, '必须把确切原因回灌');
});
