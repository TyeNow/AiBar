/**
 * Valpha-fix14：模板主路径「不得回归」守卫 + 跨学科实时生成验收。
 *
 * 老师两轮驳回 fix13：
 *  「你所谓让AI生成的实验都是一样的？！」
 *  「我说了是让AI实时生成！不是你搞一个示例实验！」
 *  「你为什么认为只有物理一个学科需要强化？数学立体几何？化学分子构造就不需要强化了？」
 *
 * fix13 把按题生成改成「模型读题 → 选内置实验 id → 换标题/抽参数」，本质是从固定清单里挑，
 * 被当场否定。fix14 生产链路只剩一条：**模型按这道题实时写 DSL 场景**，本地校验 + 展开 +
 * 解释执行；内置实验库只作左侧手动可玩实验，绝不参与「按题生成」。
 *
 * 这里同时钉死三件事：
 *  ① 旧模板解析器 / 格式 A / 实验清单 / overrides 不得回到生产代码；
 *  ② requireRich 会把「一个球 + 一行常数读数」打回，逼模型真按题搭结构；
 *  ③ 数学与化学两道题展开出**不同**的几何结构，且 glyph.altWhen 真的会翻转而不是静默忽略。
 *
 * 运行：npm run build 后 node --test tests/lab-no-template.test.mjs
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
const exists = (p) => fs.existsSync(path.join(root, p));

const scene = require(path.join(root, 'dist-electron', 'shared', 'lab-scene.js'));
const prim = require(path.join(root, 'dist-electron', 'shared', 'lab-primitives.js'));
const { parseLabSceneSpec, validateLabSceneSpec, buildSceneSystemPrompt, buildSceneUserPrompt } = scene;
const { COMPOSITE_KINDS, normComposite } = prim;

// ---------------------------------------------------------------- ① 模板主路径不得回归

test('fix14：lab-rich 模板解析器已从源码与产物里删除', () => {
  assert.equal(exists('src/shared/lab-rich.ts'), false, '格式 A 解析器不该还在源码树');
  assert.equal(exists('dist-electron/shared/lab-rich.js'), false, '构建产物里也不该有旧模块');
});

test('fix14：生产链路只剩「模型实时 DSL」一条解析路径', () => {
  const ipc = read('src/main/ipc.ts');
  // Vbeta-fix2：唯一解析入口不变，只是多了一个显式开启的视图纠偏开关
  assert.match(ipc, /parseLabSceneSpec\(raw, \{ requireRich: true, rescuePlane: true \}\)/, '唯一解析入口');
  assert.doesNotMatch(ipc, /parseAiRichPick|makeSessionOverrides|matchRichExperiment|richPick|richCatalogText/);
  assert.doesNotMatch(ipc, /overrides:/, '不许再给会话贴一层模板题文');
  assert.match(ipc, /source: 'local', note: message/, '两轮失败保留当前实验，不切本地模板兜底');
});

test('fix14：提示词不含实验清单 / 格式 A / 题型对照表', () => {
  const p = buildSceneSystemPrompt();
  const u = buildSceneUserPrompt('物理', '');
  assert.doesNotMatch(p, /格式 A|格式 B|实验清单|题型 → 实验|wire-loop-induction|richCatalogText/);
  assert.doesNotMatch(u, /格式 A|实验清单/);
  assert.match(p, /为这道具体的题实时生成，不是从模板里挑/);
  assert.match(u, /不要输出实验 id 或任何清单选择/);
});

test('fix14：LabSession / 渲染层不再有 overrides 题文覆盖', () => {
  assert.doesNotMatch(read('src/shared/types.ts'), /overrides\?:|overrides:/);
  assert.doesNotMatch(read('src/renderer/components/LabWindow.tsx'), /session\?\.overrides|overrides: undefined/);
});

test('fix14：9 种复合原语来自单一事实源，且跨学科中立', () => {
  assert.deepEqual([...COMPOSITE_KINDS], [
    'polyhedron', 'lattice', 'curve', 'surface', 'field', 'glyph', 'ring', 'arc', 'measure',
  ]);
  const p = buildSceneSystemPrompt();
  for (const k of COMPOSITE_KINDS) assert.ok(p.includes(`· ${k}`), `提示词缺 ${k}`);
  for (const s of ['【数学·', '【化学·', '【物理·', '【生物·']) {
    assert.ok(p.includes(s), `提示词缺 ${s} 的组合示例`);
  }
});

// ---------------------------------------------------------------- ② requireRich 真验收

test('fix14：一个球 + 常数读数 → 打回，理由可回灌模型', () => {
  const thin = {
    title: '磁场方向', subject: 'physics', brief: '判断方向', principle: '右手定则', hint: '看图',
    params: [{ key: 'I', label: '电流', min: 0, max: 5, step: 0.1, def: 2, unit: 'A' }],
    objects: [{ kind: 'sphere', r: 0.3, at: [0, 0, 0] }, { kind: 'label', text: 'B', at: [1, 0, 0] }],
    readouts: [{ label: '常数', expr: '3.14', unit: '' }],
  };
  const r = validateLabSceneSpec(thin, { requireRich: true });
  assert.equal(r.ok, false);
  assert.match(r.reason, /至少 4 个|至少 3 种|至少 2 条|引用.*参数|不够像/);
});

test('fix14：换一道题就换一套结构（数学 vs 化学，不是换标题）', () => {
  const MATH = {
    title: '正方体截面与二面角', subject: 'math', brief: '棱长 a 的正方体截面', principle: 'V=a³', hint: '拖 a',
    params: [{ key: 'a', label: '棱长', min: 0.5, max: 4, step: 0.1, def: 2, unit: 'm' }],
    objects: [
      { kind: 'polyhedron', verts: [[0, 0, 0], ['a', 0, 0], ['a', 'a', 0], [0, 'a', 0], [0, 0, 'a'], ['a', 0, 'a'], ['a', 'a', 'a'], [0, 'a', 'a']], faces: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5]], balls: true, ballR: 0.12, labels: ['A', 'B', 'C', 'D'], color: '#8fd0ff' },
      { kind: 'arc', at: [0, 0, 0], r: 0.7, a0: 0, a1: 90, label: '90°' },
      { kind: 'measure', from: [0, 0, 0], to: ['a', 0, 0], label: 'a' },
    ],
    readouts: [{ label: '体积', expr: 'a^3', unit: 'm³' }, { label: '面对角线', expr: 'a*sqrt(2)', unit: 'm' }],
  };
  const CHEM = {
    title: '甲烷分子的空间构型', subject: 'chemistry', brief: '正四面体 CH₄', principle: 'sp³', hint: '拖键长',
    params: [{ key: 'l', label: '键长', min: 0.5, max: 3, step: 0.05, def: 1.1, unit: 'Å' }],
    objects: [
      { kind: 'polyhedron', verts: [[0, 0, 0], ['l', 'l', 'l'], ['l', '-l', '-l'], ['-l', 'l', '-l'], ['-l', '-l', 'l']], edges: [[0, 1], [0, 2], [0, 3], [0, 4]], balls: true, ballR: 0.22, labels: ['C', 'H', 'H', 'H', 'H'] },
      { kind: 'lattice', at: ['-l', '-l', '-l'], u: ['l/2', 0, 0], v: [0, 'l/2', 0], nu: 2, nv: 2, mode: 'glyph' },
      { kind: 'arc', at: [0, 0, 0], r: 0.6, a0: 0, a1: 109.5, label: '109.5°' },
      { kind: 'measure', from: [0, 0, 0], to: ['l', 'l', 'l'], label: 'C–H' },
      { kind: 'ring', at: [0, 0, 0], r: 'l*1.4', dr: 0.3, count: 2, plane: 'xz' },
    ],
    readouts: [{ label: '键长', expr: 'l*sqrt(3)', unit: 'Å' }, { label: '原子数', expr: 'l/l*5', unit: '个' }],
  };
  const m = parseLabSceneSpec(JSON.stringify(MATH), { requireRich: true });
  const c = parseLabSceneSpec(JSON.stringify(CHEM), { requireRich: true });
  assert.equal(m.ok, true, m.ok ? '' : m.reason);
  assert.equal(c.ok, true, c.ok ? '' : c.reason);
  const sig = (p) => p.spec.objects.length + ':' + [...new Set(p.spec.objects.map((o) => o.kind))].sort().join(',');
  assert.notEqual(sig(m), sig(c), '两道题不能展开成同一套结构');
  assert.ok(m.spec.objects.length > 8 && c.spec.objects.length > 8, '复合原语必须真展开');
  assert.ok(m.spec.objects.some((o) => o.kind === 'line'), '数学题要有棱线');
  assert.ok(c.spec.objects.some((o) => o.kind === 'sphere'), '化学题要有原子球');
});

// ---------------------------------------------------------------- ③ 提示词宣传的功能必须真生效

test('fix14：glyph.altWhen 真的展开成两组互斥符号（不再静默忽略）', () => {
  const r = normComposite({
    kind: 'glyph', at: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], nu: 2, nv: 2,
    symbol: '×', alt: '⊙', altWhen: 'I<0',
  }, 0);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.objects.length, 8, '4 个格点 × 2 组符号');
  const mains = r.objects.filter((o) => o.text === '×');
  const alts = r.objects.filter((o) => o.text === '⊙');
  assert.equal(mains.length, 4);
  assert.equal(alts.length, 4);
  assert.ok(mains.every((o) => o.when === 'I>=0'), `主符号条件应取反：${mains[0].when}`);
  assert.ok(alts.every((o) => o.when === 'I<0'));
  // 条件必须能被生产表达式编译器接受（cond 模式），否则翻转依旧是假的
  const { compileExpr } = require(path.join(root, 'dist-electron', 'shared', 'lab-expr.js'));
  for (const w of [mains[0].when, alts[0].when]) {
    const cc = compileExpr(w, 'cond');
    assert.equal(cc.ok, true, `${w} 编译失败：${cc.ok ? '' : cc.error}`);
    assert.notEqual(cc.expr.eval({ I: -1 }), cc.expr.eval({ I: 1 }), '两组条件必须互补');
  }
});

test('fix14：when + altWhen 同时写 → 两组符号各自带条件，不丢 × / ⊙ 阵列', () => {
  // 真机物理题原样输出：× 在 I>0、⊙ 在 I<0。旧实现把整组丢了，画面又只剩文字。
  const r = normComposite({
    kind: 'glyph', at: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], nu: 2, nv: 2,
    symbol: '×', alt: '⊙', altWhen: 'I<0', when: 'I>0',
  }, 0);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.objects.length, 8, '4 个格点 × 2 组符号，一组都不能少');
  const mains = r.objects.filter((o) => o.text === '×');
  const alts = r.objects.filter((o) => o.text === '⊙');
  assert.equal(mains.length, 4);
  assert.equal(alts.length, 4);
  assert.ok(mains.every((o) => o.when === 'I>0'));
  assert.ok(alts.every((o) => o.when === 'I<0'));
});

test('fix14：定性方向读数被归一化并真能按条件显示文字（真机物理题回归）', () => {
  const raw = JSON.stringify({
    title: '通电直导线的磁场', subject: 'physics', brief: '判断磁场方向', principle: '安培定则', hint: '拖 I',
    params: [{ key: 'I', label: '电流 I', min: -5, max: 5, step: 0.1, def: 2, unit: 'A' }],
    objects: [
      { kind: 'cylinder', r: 0.02, h: 2, at: [0, 0, 0] },
      { kind: 'sphere', r: 0.05, at: [0.1, 0, 0] },
      { kind: 'ring', at: [0, 0, 0], r: 1, dr: 0.3, count: 3 },
      { kind: 'glyph', at: [0, 0, 0], nu: 1, nv: 1, symbol: '×', alt: '⊙', altWhen: 'I<0', when: 'I>0' },
    ],
    readouts: [
      { label: 'A点磁感应强度', expr: '4*pi*1e-7*I/(2*pi*0.1)', unit: 'T' },
      { label: 'B点磁场方向', expr: 'I>0?"垂直纸面向里":"垂直纸面向外"', unit: '' },
    ],
  });
  const r = parseLabSceneSpec(raw, { requireRich: true });
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.spec.readouts.length, 2, '两条读数都保留，定性结论不再被丢');
  assert.ok(r.spec.readouts[1].text, '文本三元应归一化成 text 读数');
  assert.equal(r.spec.readouts[1].text.when, 'I>0');

  const { sceneReadouts } = require(path.join(root, 'dist-electron', 'shared', 'lab-sim.js'));
  const at = (I) => sceneReadouts(r.spec, { I }, [], 0).find((x) => x.label === 'B点磁场方向');
  assert.equal(at(2).value, '垂直纸面向里', 'I>0 显示 yes');
  assert.equal(at(-2).value, '垂直纸面向外', 'I<0 显示 no');
  const mag = sceneReadouts(r.spec, { I: 2 }, [], 0).find((x) => x.label === 'A点磁感应强度');
  assert.match(String(mag.value), /e-6|E-6/, `微小磁感应强度不能显示成 0：${mag.value}`);
  assert.ok(r.spec.objects.some((o) => o.kind === 'line'), 'ring / glyph 都真的展开了');
});

test('fix14：乱码读数只丢这一条并告警，不连坐整场；丢光后 requireRich 仍打回', () => {
  const mk = (readouts) => JSON.stringify({
    title: '通电直导线的磁场', subject: 'physics', brief: '判断方向', principle: '安培定则', hint: '看图',
    params: [{ key: 'I', label: '电流 I', min: 0, max: 5, step: 0.1, def: 2, unit: 'A' }],
    objects: [
      { kind: 'cylinder', r: 0.02, h: 2, at: [0, 0, 0] },
      { kind: 'ring', at: [0, 0, 0], r: 1, dr: 0.3, count: 3 },
      { kind: 'glyph', at: [0, 0, 0], nu: 2, nv: 2, symbol: '×' },
    ],
    readouts,
  });
  const mixed = parseLabSceneSpec(mk([
    { label: '电流', expr: 'I', unit: 'A' },
    { label: '坏读数', expr: 'sin(', unit: '' },
    { label: '电流二倍', expr: '2*I', unit: 'A' },
  ]), { requireRich: true });
  assert.equal(mixed.ok, true, mixed.ok ? '' : mixed.reason);
  assert.equal(mixed.spec.readouts.length, 2, '坏读数被丢，两条好读数保留');
  assert.ok(mixed.warnings.some((w) => /已忽略/.test(w)), `告警要说明：${mixed.warnings.join(' | ')}`);

  const allBad = parseLabSceneSpec(mk([{ label: '坏读数', expr: 'sin(', unit: '' }]), { requireRich: true });
  assert.equal(allBad.ok, false);
  assert.match(allBad.reason, /读数只有 0 条|至少 2 条/);
});
