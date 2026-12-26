// 场景 kind 容错回归（fix10 / 根上修复）
//
// 背景：用户连续遇到「按题生成没成功，已保留当前实验：objects[N].kind 不认识：xxx」。
// 根因不是某一个词，而是「封闭白名单 + 遇到未知 kind 整份枪毙」的架构——
// 模型每发明一个近义词（axis / vector / text / curve / point / rect …）就冒出一个新错误。
//
// 本测试固化根上修复后的行为：
//  1. 近义词自动映射到标准 kind（axis→axes 等），场景照常成功；
//  2. 实在映射不上的未知 kind → 丢弃该物体并告警，而不是枪毙整场；
//  3. 全部物体都丢光 → 才整份拒绝；
//  4. 物理表达式仍按整场校验，不因容错而算错。
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { test } from 'node:test';
import assert from 'node:assert';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { parseLabSceneSpec, validateLabSceneSpec, buildSceneSystemPrompt, LAB_OBJECT_KINDS } = require(
  join(here, '..', 'dist-electron', 'shared', 'lab-scene.js'),
);

const base = () => ({
  title: 't', subject: 'physics', brief: 'b', principle: 'p', hint: 'h',
  params: [], objects: [], motion: { state: [], init: [], derivs: [] }, readouts: [],
});

test('近义词 axis → axes，场景成功（就是用户报的那个错）', () => {
  const s = base();
  s.objects = [
    { kind: 'axes', len: 3 },
    { kind: 'axis', len: 2 }, // 模型常把 axes 写成 axis
    // fix12：坐标轴不算实体，场景里必须还有真正画出来的东西，否则是空壳
    { kind: 'sphere', r: 0.3, at: [0, 0, 0] },
  ];
  const r = validateLabSceneSpec(s);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.spec.objects.length, 3, 'axis 应被归一化为 axes 并保留');
  assert.equal(r.spec.objects[1].kind, 'axes');
});

test('常见错写全部被映射到标准 kind', () => {
  // 每个错写都给出「映射后的标准 kind 所需的必填字段」，否则会被正确丢弃（那不是映射失败）。
  const cases = [
    ['vector', 'arrow', { from: [0, 0, 0], to: [1, 0, 0] }],
    ['force', 'arrow', { from: [0, 0, 0], to: [0, 1, 0] }],
    ['text', 'label', { text: 'mg' }],
    ['curve', 'line', { points: [[0, 0, 0], [1, 1, 0]] }],
    ['point', 'sphere', { at: [0, 0, 0] }],
    ['rect', 'box', { at: [0, 0, 0] }],
    ['tube', 'cylinder', { r: 0.3, h: 1 }],
    ['ground', 'plane', { at: [0, 0, 0] }],
  ];
  for (const [wrong, want, extra] of cases) {
    const s = base();
    // label 不是实体，补一个球保证场景不是空壳；断言仍只看第一个物体
    s.objects = [{ kind: wrong, ...extra }, { kind: 'sphere', r: 0.2, at: [0, 0, 0] }];
    const r = validateLabSceneSpec(s);
    assert.equal(r.ok, true, `「${wrong}」应被接受：${r.ok ? '' : r.reason}`);
    assert.equal(r.spec.objects[0].kind, want, `「${wrong}」应映射为 ${want}`);
  }
});

test('point/dot 缺少 r 时默认成小球，不被丢弃', () => {
  const s = base();
  s.objects = [{ kind: 'dot', at: [1, 2, 0] }];
  const r = validateLabSceneSpec(s);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.spec.objects[0].kind, 'sphere');
  assert.equal(r.spec.objects[0].r, 0.15);
});

test('映射不上的未知 kind → 丢弃该物体 + 告警，其余照常渲染', () => {
  const s = base();
  s.objects = [
    { kind: 'torus', at: [0, 0, 0] }, // 真不支持
    { kind: 'sphere', r: 0.3, at: [1, 0, 0] },
  ];
  const r = validateLabSceneSpec(s);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.spec.objects.length, 1, 'torus 应被丢弃');
  assert.equal(r.spec.objects[0].kind, 'sphere');
  assert.ok(r.warnings.some((w) => /torus|不支持|忽略/.test(w)), `应告警：${r.warnings.join(' | ')}`);
});

test('全部物体都丢光 → 整份拒绝，并列出支持的 kind', () => {
  const s = base();
  s.objects = [{ kind: 'torus', at: [0, 0, 0] }, { kind: 'octahedron', at: [1, 0, 0] }];
  const r = validateLabSceneSpec(s);
  assert.equal(r.ok, false);
  assert.match(r.reason, /torus|支持 kind|不支持/);
});

test('解析层端到端：含 axis 的 JSON 通过 parseLabSceneSpec', () => {
  const raw = JSON.stringify({
    title: '单摆', subject: 'physics', brief: '周期', principle: 'T=2π√(L/g)', hint: '拖 L',
    params: [{ key: 'L', label: '摆长', min: 0.2, max: 2, step: 0.1, def: 1, unit: 'm' }],
    objects: [
      { kind: 'axes', len: 3 },
      { kind: 'axis', len: 2 },
      { kind: 'sphere', r: 0.2, at: [0, '-L', 0], color: '#ffcc00' },
    ],
    motion: { state: ['theta'], init: ['0.3'], derivs: ['-(9.8/L)*sin(theta)'] },
    readouts: [{ label: '周期', expr: '2*pi*sqrt(L/9.8)', unit: 's' }],
  });
  const r = parseLabSceneSpec(raw);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  // 两个坐标轴归一化后应为 2 个 axes
  assert.equal(r.spec.objects.filter((o) => o.kind === 'axes').length, 2);
});

test('系统提示词的 kind 清单由单一事实源生成，并点名 axis→axes', () => {
  const p = buildSceneSystemPrompt();
  for (const k of LAB_OBJECT_KINDS) assert.ok(p.includes(`· ${k}`), `提示词应列出 ${k}`);
  assert.ok(p.includes('axes 而不是 axis'), '应明确提示坐标轴线用 axes 而非 axis');
  // 单一事实源：提示词里不应出现手敲的旧清单里才有的误导
  assert.ok(!/只用这些，不要自造/.test(p));
});

test('fix14：提示词列出 9 种跨学科复合原语，且不再有实验清单 / 格式 A', () => {
  const p = buildSceneSystemPrompt();
  for (const k of ['polyhedron', 'lattice', 'curve', 'surface', 'field', 'glyph', 'ring', 'arc', 'measure']) {
    assert.ok(p.includes(`· ${k}`), `提示词应列出复合原语 ${k}`);
  }
  // 跨学科：四个学科都得有示范，不能只讲物理
  for (const s of ['【数学·', '【化学·', '【物理·', '【生物·']) {
    assert.ok(p.includes(s), `提示词应有 ${s} 的组合示例`);
  }
  // fix13 的模板主路径必须彻底消失
  assert.doesNotMatch(p, /格式 A|格式 B|实验清单|题型 → 实验|wire-loop-induction/);
  assert.doesNotMatch(p, /优先调用本地真实验|不要输出实验 id 或任何清单选择/);
});
