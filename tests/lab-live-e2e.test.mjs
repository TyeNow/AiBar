// Valpha-fix15：真机产物端到端回归。
//
// 这一版最痛的教训不是「模型写错」，而是「验证脚本说通过，装到产品里却打不开」：
//   · 数学题真机展开 51 个物体，parse 通过，实验台二次校验用 MAX_OBJECTS=48 拒掉 → 回退单摆；
//   · 物理题定性方向读数在二次校验里被吞（2 条 → 1 条）。
// 旧测试只验 parseLabSceneSpec，而产品链路是 parse → 主进程 recheck → 渲染层 strictVars。
// 本文件把三科**真机模型原始回复**固化成夹具，强制走完整链路，钉死这个「自己验自己」的漏洞。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const shared = path.join(root, 'dist-electron', 'shared');
const { parseLabSceneSpec, validateLabSceneSpec, buildSceneSystemPrompt } = require(path.join(shared, 'lab-scene.js'));
const { sceneReadouts } = require(path.join(shared, 'lab-sim.js'));
const { compileExpr, EXPR_FUNCTION_NAMES, FN_ALIASES } = require(path.join(shared, 'lab-expr.js'));

const DATA = JSON.parse(
  fs.readFileSync(path.join(here, 'fixtures', 'live-scene-raws.json'), 'utf8'),
);

const parseAll = () => DATA.cases.map((c) => {
  const r = parseLabSceneSpec(c.raw, { requireRich: true });
  assert.equal(r.ok, true, `${c.title} 真机产物必须能解析：${r.ok ? '' : r.reason}`);
  return { ...c, spec: r.spec };
});

test('fix15：三科真机产物走完整产品链路（parse → 主进程 → 渲染层）都能打开', () => {
  for (const { title, spec } of parseAll()) {
    const first = validateLabSceneSpec(spec, { strictVars: true }); // 主进程 recheck
    assert.equal(first.ok, true, `${title} 主进程二次校验失败：${first.ok ? '' : first.reason}`);
    const second = validateLabSceneSpec(first.spec, { strictVars: true }); // 渲染层 strictVars
    assert.equal(second.ok, true, `${title} 渲染层校验失败：${second.ok ? '' : second.reason}`);
    assert.equal(second.spec.objects.length, spec.objects.length, `${title} 二次校验不能截断物体`);
    assert.equal(second.spec.readouts.length, spec.readouts.length, `${title} 二次校验不能吞读数`);
    assert.equal(second.spec.expanded, true, `${title} 展开标记必须保留，校验才幂等`);
  }
});

test('fix15：真机数学题 51 个展开物体不再被「物体最多 48 个」拒之门外', () => {
  const math = parseAll().find((c) => c.subject === 'math');
  assert.ok(math);
  assert.ok(math.spec.objects.length > 48, `夹具要真的大于 48，实际 ${math.spec.objects.length}`);
  const v = validateLabSceneSpec(math.spec, { strictVars: true });
  assert.equal(v.ok, true, v.ok ? '' : v.reason);
  assert.doesNotMatch(v.ok ? '' : v.reason, /物体最多 48/);
});

test('fix15：定性方向读数经二次校验仍显示文字，并随参数翻转', () => {
  const physics = parseAll().find((c) => c.subject === 'physics');
  const v = validateLabSceneSpec(physics.spec, { strictVars: true });
  assert.equal(v.ok, true);
  const text = v.spec.readouts.find((r) => r.text);
  assert.ok(text, '定性读数在二次校验后必须还在');
  const params = Object.fromEntries(v.spec.params.map((p) => [p.key, p.def]));
  const at = (I) => sceneReadouts(v.spec, { ...params, I }, [], 0).find((x) => x.label === text.label)?.value;
  assert.notEqual(at(2), at(-2), '方向文字必须随电流翻转');
  assert.match(String(at(2)), /纸面/);
});

test('fix15：三科真机产物展开结构互不相同（不是换标题的同一个实验）', () => {
  const sigs = parseAll().map(({ spec }) =>
    `${spec.objects.length}:${[...new Set(spec.objects.map((o) => o.kind))].sort().join(',')}`);
  assert.equal(new Set(sigs).size, 3, `三道题结构必须各不相同：${sigs.join(' | ')}`);
});

// ---------------------------------------------------------------- 表达式预处理层

test('fix15：反三角函数别名在编译器层归一，不再靠逐词补', () => {
  for (const [alias, std] of Object.entries(FN_ALIASES)) {
    assert.ok(EXPR_FUNCTION_NAMES.includes(std), `别名 ${alias} 指向的 ${std} 必须是真函数`);
  }
  const a = compileExpr('arccos(-1/3)*180/pi');
  const b = compileExpr('acos(-1/3)*180/pi');
  assert.equal(a.ok, true, a.ok ? '' : a.error);
  assert.equal(b.ok, true);
  assert.ok(Math.abs(a.expr.eval({}) - b.expr.eval({})) < 1e-9, 'arccos 与 acos 必须算出同一个值');
  assert.ok(Math.abs(a.expr.eval({}) - 109.47) < 0.1, '反余弦结果应≈109.47°（真机数学题的二面角）');
  const upper = compileExpr('ARCCOS(0)');
  assert.equal(upper.ok, true, '大小写折叠也要生效');
});

test('fix15：布尔字面量是常量，不会被自动补参生成「true」滑块', () => {
  const c = compileExpr('true+1');
  assert.equal(c.ok, true, c.ok ? '' : c.error);
  assert.equal(c.expr.eval({}), 2);
  assert.equal([...c.expr.vars].includes('true'), false, 'true 不能出现在变量集合里');
  const f = compileExpr('false*9');
  assert.equal(f.ok, true);
  assert.equal(f.expr.eval({}), 0);
});

// ---------------------------------------------------------------- 提示词与空壳验收

test('fix15：提示词钉死「示意单位 / 实体为主 / 函数单一事实源」', () => {
  const p = buildSceneSystemPrompt();
  assert.match(p, /示意单位/, '必须明确禁止把 SI 量纲当坐标');
  assert.match(p, /0\.1 m/, '真机翻车实例要写进提示词');
  assert.match(p, /体\/面类物体/, '要求实体几何，不能只有线和字');
  assert.match(p, /label 只留/, '限制文字标签数量');
  for (const fn of ['arccos', 'acos']) assert.ok(p.includes(fn), `提示词应含 ${fn}`);
});

test('fix15：纯线条示意图仍被 requireRich 打回；fix23：实体够用时多余 label 改为自动收起', () => {
  const base = {
    title: '文字堆砌反例', subject: 'physics', brief: 'b', principle: 'p', hint: 'h',
    params: [{ key: 'I', label: 'I', min: -2, max: 2, step: 0.1, def: 1 }],
    readouts: [{ label: 'a', expr: 'I*2' }, { label: 'b', expr: 'I+1' }],
  };
  const manyLabels = {
    ...base,
    objects: [
      { kind: 'cylinder', r: 0.1, h: 2, at: [0, 0, 0] },
      ...Array.from({ length: 20 }, (_, i) => ({ kind: 'label', text: `L${i}`, at: [i * 0.1, 0, 0] })),
    ],
  };
  const r1 = parseLabSceneSpec(JSON.stringify(manyLabels), { requireRich: true });
  assert.equal(r1.ok, false);
  // fix23：不再因为「标签太多」就整份打回，而是本地裁掉；这里仍然失败是因为实体太少
  assert.match(r1.reason, /实体只有 1 个/);

  // fix23：实体数量达标时，多几个 label 不该再让老师白等一轮视觉模型调用
  const richButWordy = {
    ...base,
    objects: [
      { kind: 'cylinder', r: 0.1, h: 2, at: [0, 0, 0] },
      { kind: 'sphere', r: 0.2, at: [1, 0, 0] },
      { kind: 'box', size: [1, 1, 1], at: [0, 1, 0] },
      { kind: 'arrow', from: [0, 0, 0], to: [1, 0, 0] },
      ...Array.from({ length: 20 }, (_, i) => ({ kind: 'label', text: `L${i}`, at: [i * 0.1, 0, 0] })),
    ],
  };
  const rTrim = parseLabSceneSpec(JSON.stringify(richButWordy), { requireRich: true });
  assert.equal(rTrim.ok, true, rTrim.ok ? '' : rTrim.reason);
  assert.ok(rTrim.warnings.some((w) => /自动收起/.test(w)), '要说明裁掉了多余文字标签');

  const onlyLines = {
    ...base,
    objects: [
      ...Array.from({ length: 6 }, (_, i) => ({ kind: 'line', points: [[0, i, 0], [1, i, 0]] })),
      { kind: 'arrow', from: [0, 0, 0], to: [0, 1, 0] },
      { kind: 'ring', at: [0, 0, 0], r: 1, count: 2 },
    ],
  };
  const r2 = parseLabSceneSpec(JSON.stringify(onlyLines), { requireRich: true });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /体\/面类实体/);
});
