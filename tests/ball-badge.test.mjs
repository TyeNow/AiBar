/**
 * R04 + R06：球徽标文案派生。
 *
 * 守两件事：
 * ① 不再出现「无论什么场景都写死图解」（R04 的根因）；
 * ② 判定不出时回落「解析」而不是「图解」（R06 明确要求 ——
 *    误标图解会让老师以为只能画图，从而不去点它）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const { ballBadgeLabel } = nodeRequire(
  path.join(here, '..', 'dist-electron', 'shared', 'ball-badge.js'),
);

const base = { active: true, busy: false, questionDetected: true, subject: null };

test('生成中优先于一切 → 识别中', () => {
  assert.equal(ballBadgeLabel({ ...base, busy: true }), '识别中');
  assert.equal(ballBadgeLabel({ ...base, busy: true, active: false }), '识别中');
});

// fix4：老师原话「主动模式不是在球上面搞一个【待命】然后老师点待命才出现图解！是点击整个球！」
// 徽标不再作为唯一入口、也不再用「待命」暗示「要先点一下才激活」，统一写「图解」；
// 真正触发图解的是点击整个球（见 fix4-classroom-state.test.mjs 的静态接线断言）。
test('主动模式没开 → 仍显示「图解」（不再有待命态）', () => {
  assert.equal(ballBadgeLabel({ ...base, active: false }), '图解');
});

test('还没检测到题目 → 仍显示「图解」（不再有待命态）', () => {
  assert.equal(ballBadgeLabel({ ...base, questionDetected: false }), '图解');
});

test('防回潮：徽标运行时文案与代码里都不再出现「待命」', () => {
  // ① 运行时：把所有分支都跑一遍，输出里不许有「待命」
  for (const c of [
    { ...base, active: false },
    { ...base, questionDetected: false },
    { ...base, busy: true },
    { ...base, subject: 'math' },
    { ...base, subject: 'physics' },
    base,
  ]) {
    assert.doesNotMatch(ballBadgeLabel(c), /待命/, '徽标不该再暗示「先点一下才激活」');
  }
  // ② 源码：注释里引用老师原话是允许的，但真实代码行不能有「待命」字面量
  const badge = readFileSync(path.join(here, '..', 'src', 'shared', 'ball-badge.ts'), 'utf8');
  const code = badge
    .split('\n')
    .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
    .join('\n');
  assert.doesNotMatch(code, /待命/, '出现「待命」就等于又把图解锁回徽标按钮里了');
});

test('数学 → 图解（几何/函数图象）', () => {
  assert.equal(ballBadgeLabel({ ...base, subject: 'math' }), '图解');
});

test('物理/化学/生物 → 模型（受力/结构/过程）', () => {
  for (const s of ['physics', 'chemistry', 'biology']) {
    assert.equal(ballBadgeLabel({ ...base, subject: s }), '模型', s);
  }
});

test('文科 → 解析（不画理科图）', () => {
  for (const s of ['chinese', 'english', 'politics', 'history', 'geography']) {
    assert.equal(ballBadgeLabel({ ...base, subject: s }), '解析', s);
  }
});

test('兜底：无科目无内容类型 → 解析，不是图解', () => {
  assert.equal(ballBadgeLabel({ ...base, subject: null }), '解析');
});

test('视觉内容类型优先于学科（数学课上的受力图仍显示模型）', () => {
  assert.equal(ballBadgeLabel({ ...base, subject: 'math', contentKind: 'model-object' }), '模型');
  assert.equal(ballBadgeLabel({ ...base, subject: 'physics', contentKind: 'geometry' }), '图解');
});

test('contentKind 为 null 时回落到学科推断（接入视觉分类前的正常路径）', () => {
  assert.equal(ballBadgeLabel({ ...base, subject: 'math', contentKind: null }), '图解');
});

test('回归：任何输入组合都不会返回「图解」以外的非法值', () => {
  const allowed = new Set(['图解', '模型', '解析', '识别中', '待命']);
  const subjects = [null, 'math', 'physics', 'chinese', 'geography'];
  for (const active of [true, false]) {
    for (const busy of [true, false]) {
      for (const q of [true, false]) {
        for (const subject of subjects) {
          const out = ballBadgeLabel({ active, busy, questionDetected: q, subject });
          assert.ok(allowed.has(out), `非法输出 ${out}（输入 ${JSON.stringify({ active, busy, q, subject })}）`);
        }
      }
    }
  }
});
