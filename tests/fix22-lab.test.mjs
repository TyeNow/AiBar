/**
 * fix22 回归：实验台交互打磨 + 一个真 bug（枚举参数值空间错位）。
 *
 * 覆盖三组：
 *  ① **枚举参数值 ↔ 下标换算**（lab-spec.ts 的 optionIndexOf / optionValueAt / snapOptionValue）；
 *  ② **AI 场景枚举参数的规范化**（lab-scene.ts 的 normParam）：def 必须落在「合法选项值」上，
 *     且 max 要与选项个数对齐——这是 fix22 修掉的真 bug；
 *  ③ **界面接线**：截图合成（读数进 PNG）、键盘快捷键、恢复默认参数、复制读数。
 *
 * 运行：npm run build 后 node --test tests/fix22-lab.test.mjs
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

const spec = dist('shared/lab-spec.js');
const scene = dist('shared/lab-scene.js');

/* ============================================================
   ① 枚举参数的值 ↔ 下标换算
   ============================================================ */
test('枚举参数：值空间与下标空间可以互相换算', () => {
  const p = { key: 'kind', label: '类型', min: 1, max: 3, step: 1, def: 2, options: ['A', 'B', 'C'] };
  // 值 1 是第 0 项，值 2 是第 1 项
  assert.equal(spec.optionIndexOf(p, 1), 0);
  assert.equal(spec.optionIndexOf(p, 2), 1);
  assert.equal(spec.optionIndexOf(p, 3), 2);
  // 反向：第 i 项的值
  assert.equal(spec.optionValueAt(p, 0), 1);
  assert.equal(spec.optionValueAt(p, 2), 3);
});

test('枚举参数：越界的值夹到首末项，不返回 NaN', () => {
  const p = { key: 'kind', label: '类型', min: 1, max: 3, step: 1, def: 2, options: ['A', 'B', 'C'] };
  assert.equal(spec.optionIndexOf(p, -99), 0);
  assert.equal(spec.optionIndexOf(p, 99), 2);
  assert.equal(spec.optionValueAt(p, -5), 1);
  assert.equal(spec.optionValueAt(p, 99), 3);
});

test('枚举参数：吸附到最近的合法选项值', () => {
  const p = { key: 'kind', label: '类型', min: 1, max: 3, step: 1, def: 2, options: ['A', 'B', 'C'] };
  assert.equal(spec.snapOptionValue(p, 2), 2);
  assert.equal(spec.snapOptionValue(p, 2.4), 2);
  assert.equal(spec.snapOptionValue(p, 2.6), 3);
  assert.equal(spec.snapOptionValue(p, -1), 1);
  assert.equal(spec.snapOptionValue(p, 99), 3);
  // 非有限数回落默认
  assert.equal(spec.snapOptionValue(p, Number.NaN), 2);
});

test('内置实验的枚举参数仍是 min=0/step=1（下标 == 值），换算不改变它们', () => {
  // 内置实验的 kind / molecule / showH / direction 都是 0 起的下标语义
  const exps = spec.LAB_EXPERIMENTS;
  let checked = 0;
  for (const e of exps) {
    for (const p of e.params) {
      if (!p.options) continue;
      checked += 1;
      assert.equal(p.min, 0, `${e.id}.${p.key} 的 min 应为 0`);
      assert.equal(p.step, 1, `${e.id}.${p.key} 的 step 应为 1`);
      // 下标 == 值：换算函数必须给出恒等映射
      for (let i = 0; i < p.options.length; i += 1) {
        assert.equal(spec.optionIndexOf(p, i), i);
        assert.equal(spec.optionValueAt(p, i), i);
      }
    }
  }
  assert.ok(checked >= 4, `内置实验里至少应有 4 条枚举参数，实际 ${checked}`);
});

/* ============================================================
   ② AI 场景枚举参数的规范化（fix22 修掉的真 bug）
   ============================================================ */
test('AI 场景枚举参数：def 落在合法选项值上，max 与选项个数对齐', () => {
  const raw = {
    title: 't',
    subject: 'physics',
    brief: 'b',
    principle: 'p',
    objects: [{ kind: 'ball', at: [0, 0, 0] }],
    // 模型给了 1 起的值空间（旧实现会把 def 钳成下标，UI 与内核于是错位）
    params: [{ key: 'mode', label: '模式', min: 1, max: 3, step: 1, def: 2, options: ['A', 'B', 'C'] }],
    readouts: [{ label: 'x', expr: 'mode' }],
  };
  const v = scene.validateLabSceneSpec(raw);
  assert.ok(v.ok, `场景应当通过校验：${v.reason ?? ''}`);
  const p = v.spec.params[0];
  assert.equal(p.options.length, 3);
  // 三个选项 → 值空间 1 / 2 / 3，max 必须覆盖到最后一个
  assert.equal(p.min, 1);
  assert.equal(p.step, 1);
  assert.equal(p.max, 3);
  // def 必须是**某个合法选项的值**，而不是下标
  const legal = p.options.map((_, i) => spec.optionValueAt(p, i));
  assert.ok(legal.includes(p.def), `def=${p.def} 必须落在合法选项值 ${legal.join('/')} 上`);
  // 且 def 落在 [min, max]
  assert.ok(p.def >= p.min && p.def <= p.max);
});

test('AI 场景枚举参数：选项比区间多时 max 自动扩展，不丢选项', () => {
  const raw = {
    title: 't',
    subject: 'physics',
    brief: 'b',
    principle: 'p',
    objects: [{ kind: 'ball', at: [0, 0, 0] }],
    params: [{ key: 'mode', label: '模式', min: 0, max: 1, step: 1, def: 0, options: ['A', 'B', 'C'] }],
    readouts: [{ label: 'x', expr: 'mode' }],
  };
  const v = scene.validateLabSceneSpec(raw);
  assert.ok(v.ok);
  const p = v.spec.params[0];
  assert.equal(p.options.length, 3);
  // 三个选项都要有对应的合法值
  for (let i = 0; i < 3; i += 1) {
    const val = spec.optionValueAt(p, i);
    assert.ok(val >= p.min && val <= p.max, `第 ${i} 项的值 ${val} 必须落在 [${p.min}, ${p.max}]`);
  }
});

test('AI 场景枚举参数：非枚举参数不受影响', () => {
  const raw = {
    title: 't',
    subject: 'physics',
    brief: 'b',
    principle: 'p',
    objects: [{ kind: 'ball', at: [0, 0, 0] }],
    params: [{ key: 'theta', label: '倾角', min: 5, max: 70, step: 1, def: 30, unit: '°' }],
    readouts: [{ label: 'x', expr: 'theta' }],
  };
  const v = scene.validateLabSceneSpec(raw);
  assert.ok(v.ok);
  const p = v.spec.params[0];
  assert.equal(p.min, 5);
  assert.equal(p.max, 70);
  assert.equal(p.def, 30);
  assert.equal(p.options, undefined);
});

/* ============================================================
   ③ 界面接线
   ============================================================ */
test('实验台：读数与快捷键、恢复默认参数、复制读数都接上了', () => {
  const ui = read('src/renderer/components/LabWindow.tsx');
  // 截图合成：不再只是 canvas.toBlob
  assert.match(ui, /composeSnapshotBlob/);
  assert.match(ui, /from '\.\.\/lab\/snapshot'/);
  // 键盘快捷键：空格 / S / G / R / 数字 / 方向键
  for (const k of ["' '", "'s'", "'g'", "'r'"]) {
    assert.ok(ui.includes(`e.key === ${k}`), `缺少快捷键分支 ${k}`);
  }
  assert.match(ui, /e\.key >= '1' && e\.key <= '4'/);
  assert.match(ui, /ArrowLeft/);
  // 输入框聚焦时不抢键盘
  assert.match(ui, /inField/);
  // 恢复默认参数
  assert.match(ui, /const resetParams = useCallback/);
  assert.match(ui, /恢复默认参数/);
  // 复制读数
  assert.match(ui, /const copyReadouts = useCallback/);
  assert.match(ui, /navigator\.clipboard\.writeText/);
});

test('实验台截图合成模块：读数真的进 PNG（纯函数部分可单测）', () => {
  const snap = read('src/renderer/lab/snapshot.ts');
  assert.match(snap, /export function layoutSnapshot/);
  assert.match(snap, /export async function composeSnapshotBlob/);
  // 读数格式与 HUD 一致（统一走 formatSnapshotReadout）
  assert.match(snap, /export function formatSnapshotReadout/);
  // 画面是 drawImage 贴上去的，不是只导出 3D
  assert.match(snap, /ctx\.drawImage\(source, 0, 0, w, h\)/);
});

test('实验台样式：新增的标题行、迷你按钮、快捷键提示都有样式', () => {
  const css = read('src/renderer/components/LabWindow.css');
  assert.match(css, /\.lab-params-head/);
  assert.match(css, /\.lab-btn-mini/);
  assert.match(css, /\.lab-hint-keys/);
  // CSS 花括号必须平衡（此前有过「插进 @keyframes 里导致整块静默失效」的坑）
  const open = (css.match(/\{/g) || []).length;
  const close = (css.match(/\}/g) || []).length;
  assert.equal(open, close, 'LabWindow.css 花括号必须平衡');
});
