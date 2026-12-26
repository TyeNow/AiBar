/**
 * lab-benchmark.test.mjs —— 试验台「基准回归套题」harness。
 *
 * 把 golden 题集（tests/fixtures/benchmark.mjs，手写理想样本）
 * 与 generated/ 目录里真实 HY3 生成的 JSON（见该目录 README）一起，
 * 逐一喂进真实解析管线 parseLabSceneSpec，断言：
 *   · 解析成功
 *   · 无死控件（参数既不被表达式引用、也不在题干出现）
 *   · 读数表达式变量全声明
 *   · 期望参数存在 / 被否定语境排除的参数消失
 *   · 读数数量达标、view 符合预期
 *
 * 这是「生成准确、质量无误」的回归基线：以后每次改提示词 / 改护栏，
 * 只要本套题全绿，就能证明没把已经能正确生成的题改坏。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const require = createRequire(import.meta.url);
const __here = dirname(fileURLToPath(import.meta.url));

const SRC = '/root/.codebuddy/artifact/2f8a7d30-9c21-4f0b-1d6d-9a6433ce8000/aibar/ex/AiBAR-源码-Vbeta/source';
const S = require(`${SRC}/dist-electron/shared/lab-scene.js`);
const A = require(`${SRC}/dist-electron/shared/lab-audit.js`);
const E = require(`${SRC}/dist-electron/shared/lab-expr.js`);

const parse = S.parseLabSceneSpec;
const { GOLDEN } = await import('./fixtures/benchmark.mjs');

const RESERVED = new Set(['t', 'pi', 'e']);

function referencedVars(spec) { return A.collectSceneExprVars(spec); }
function briefText(spec) { return [spec.brief, spec.principle, spec.hint].filter(Boolean).join(' '); }

function deadControls(spec) {
  const refs = referencedVars(spec);
  const text = briefText(spec);
  const dead = [];
  for (const p of spec.params) {
    const key = p.key;
    if (RESERVED.has(key)) continue;
    const ref = refs.has(key);
    const inText = text ? new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text) : false;
    if (!ref && !inText) dead.push(key);
  }
  return dead;
}

function undeclaredInReadouts(spec) {
  const keys = new Set(spec.params.map((p) => p.key));
  const bad = [];
  const scan = (expr) => {
    if (typeof expr !== 'string') return;
    const head = expr.indexOf('?') >= 0 ? expr.slice(0, expr.indexOf('?')) : expr;
    for (const v of E.exprVars(head)) if (!keys.has(v) && !RESERVED.has(v)) bad.push(v);
  };
  for (const r of spec.readouts) { scan(r.expr); if (r.text && r.text.when) scan(r.text.when); }
  return [...new Set(bad)];
}

function parseCase(json) {
  const view = json.view;
  const opts = view === '3d' ? { requireRich: true } : { rescuePlane: true };
  return parse(JSON.stringify(json), opts);
}

// 把不变量断言抽成公共函数，golden 与 generated 共用
function assertInvariants(name, r, expect = {}) {
  assert.equal(r.ok, true, `${name}：解析失败 —— ${r.reason || ''} ${JSON.stringify(r.warnings || [])}`);
  const dead = deadControls(r.spec);
  assert.deepEqual(dead, [], `${name}：存在死控件 ${dead.join(',')}`);
  const und = undeclaredInReadouts(r.spec);
  assert.deepEqual(und, [], `${name}：读数引用未声明变量 ${und.join(',')}`);
  if (expect.params) {
    const keys = r.spec.params.map((p) => p.key);
    for (const k of expect.params) assert.ok(keys.includes(k), `${name}：期望参数 ${k} 应存在，实际=${keys.join(',')}`);
  }
  if (expect.forbid) {
    const keys = r.spec.params.map((p) => p.key);
    for (const k of expect.forbid) assert.ok(!keys.includes(k), `${name}：被否定语境排除的参数 ${k} 不应出现，实际=${keys.join(',')}`);
  }
  if (expect.minReadouts != null) {
    assert.ok(r.spec.readouts.length >= expect.minReadouts, `${name}：读数应≥${expect.minReadouts}，实际 ${r.spec.readouts.length}`);
  }
  if (expect.view) {
    if (expect.view === '3d') assert.equal(r.spec.view, '3d', `${name}：view 应为 3d`);
    else assert.notEqual(r.spec.view, '3d', `${name}：view 不应是 3d`);
  }
}

// —— golden 题集 ——
for (const t of GOLDEN) {
  test(`基准·golden·${t.id}（${t.discipline}/${t.view}）：解析成功且无死控件、读数变量全声明`, () => {
    const r = parseCase(t.json);
    assertInvariants(`golden ${t.id}`, r, { ...(t.expect || {}), view: t.view });
  });
}

// —— generated/ 真实生成题（自动入选，可选 .expect.json 增强校验）——
const genDir = join(__here, 'fixtures', 'generated');
const genFiles = existsSync(genDir) ? readdirSync(genDir).filter((f) => f.endsWith('.json') && !f.endsWith('.expect.json')) : [];
for (const f of genFiles) {
  const name = f.replace(/\.json$/, '');
  const json = JSON.parse(readFileSync(join(genDir, f), 'utf8'));
  const expectPath = join(genDir, `${name}.expect.json`);
  const expect = existsSync(expectPath) ? JSON.parse(readFileSync(expectPath, 'utf8')) : {};
  test(`基准·generated·${name}：真实生成题通过基础回归`, () => {
    const r = parseCase(json);
    assertInvariants(`generated ${name}`, r, expect);
  });
}

test('基准·题集健全性：golden 覆盖多学科且 2D/3D 兼具', () => {
  const discs = new Set(GOLDEN.map((g) => g.discipline));
  assert.ok(discs.size >= 5, `学科覆盖应≥5，实际 ${[...discs].join('/')}`);
  assert.ok(GOLDEN.some((g) => g.view === '2d'), '应包含 2D 题');
  assert.ok(GOLDEN.some((g) => g.view === '3d'), '应包含 3D 题');
});
