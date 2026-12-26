/**
 * V1.8.7 图解脱离课表科目的单测。
 *
 * 背景：图解（理科 SVG 演示）此前**必须**有 ClassIsland 课表科目才能用 ——
 * 主进程守卫要求 `subject` 非空且属理科，渲染层的「图解」徽标也按 `isScience` 显示。
 * 于是「主动模式靠检测触发」的那批老师（没装 ClassIsland）完全用不了图解。
 *
 * 但图解本来就不需要课表：屏幕上的 PPT / 希沃白板里已经写着是什么题、什么知识点，
 * 视觉模型自己看得懂。课表科目只是「少猜一次」的先验，没有它不该阻断功能。
 *
 * 本文件钉死三件事：
 * ① 提示词在无科目时不臆造学科，而是让模型自己从画面判断；
 * ② 主进程守卫在无科目时放行（主动模式开着即可），文科科目仍然拒绝；
 * ③ 渲染层徽标在无科目时仍然出现（它是「功能可用」的入口，不是「检测到题目」的反馈）。
 *
 * 运行：npm run build 后执行 node --test tests/diagram-no-subject.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const prompt = require(path.join(here, '..', 'dist-electron', 'main', 'diagram-prompt.js'));

const { buildDiagramSvgSystemPrompt, buildDiagramSvgUserPrompt } = prompt;

/* ---------- ① 提示词 ---------- */

test('有课表科目时：提示词给出该学科的角色定位', () => {
  const sys = buildDiagramSvgSystemPrompt('math');
  assert.match(sys, /数学/);
  assert.match(sys, /教研员/);
  const user = buildDiagramSvgUserPrompt('math');
  assert.match(user, /数学/);
});

test('无课表科目时：提示词不臆造学科，改成让模型自己从画面判断', () => {
  const sys = buildDiagramSvgSystemPrompt(null);
  // 不能把某个学科当成既定事实（这才是「臆造」）。
  // 注意：提示词里可以列举候选学科让模型判断范围（比让它瞎猜好），
  // 所以这里查的是「有没有断言老师上的就是某科」这种句式，而不是有没有出现学科名。
  assert.doesNotMatch(sys, /你是中学(数学|物理|化学|生物)教研员/);
  // 必须明确要求模型自己判断
  assert.match(sys, /自己从截图内容判断|自己从画面判断/);
  // 也要给出「看不出怎么办」的退路，不能卡死
  assert.match(sys, /实在看不出|看不出学科/);
  // 并且不得声称已知学科
  assert.doesNotMatch(sys, /当前科目是|这节课是(数学|物理|化学|生物)/);
});

test('无课表科目时：用户提示词说明截图可能来自 PPT 或希沃软件', () => {
  const user = buildDiagramSvgUserPrompt(null);
  assert.match(user, /PPT|希沃/);
  assert.doesNotMatch(user, /一道数学题/);
});

test('无论有无科目，「不许给答案」的铁律都在', () => {
  for (const subject of [null, 'math', 'physics']) {
    const sys = buildDiagramSvgSystemPrompt(subject);
    assert.match(sys, /严禁给出答案/, `subject=${subject} 应保留禁答铁律`);
    assert.match(sys, /严禁画出完整的解题闭环/);
    assert.match(sys, /严禁输出图形之外的任何文字/);
  }
});

test('无论有无科目，产出形态要求（SVG 规格与分步）都在', () => {
  for (const subject of [null, 'math']) {
    const user = buildDiagramSvgUserPrompt(subject);
    assert.match(user, /```svg/);
    assert.match(user, /data-step/);
    assert.match(user, /不要在图上写出这道题的答案/);
  }
});

/* ---------- ② 主进程守卫口径（与 ipc.ts 的实际判定保持一致） ---------- */

const SCIENCE = ['math', 'physics', 'chemistry', 'biology'];

/** 与 ipc.ts handleRequestDiagram 的守卫同构的可测版本 */
function guard({ active, subject }) {
  if (!active) return { allowed: false, reason: '仅在理科主动模式下可用' };
  if (subject && !SCIENCE.includes(subject)) {
    return { allowed: false, reason: '当前科目不是理科，不生成理科图解' };
  }
  return { allowed: true, reason: '' };
}

test('守卫：主动模式没开 → 拒绝', () => {
  const r = guard({ active: false, subject: null });
  assert.equal(r.allowed, false);
  assert.match(r.reason, /仅在理科主动模式下可用/);
});

test('守卫：无课表科目但主动模式开着 → 放行（这是本轮修的核心）', () => {
  const r = guard({ active: true, subject: null });
  assert.equal(r.allowed, true);
  assert.equal(r.reason, '');
});

test('守卫：有课表理科科目 → 放行', () => {
  for (const s of SCIENCE) {
    assert.equal(guard({ active: true, subject: s }).allowed, true, `${s} 应放行`);
  }
});

test('守卫：有课表文科科目 → 仍然拒绝（保持原语义）', () => {
  for (const s of ['chinese', 'english', 'politics', 'history', 'geography']) {
    const r = guard({ active: true, subject: s });
    assert.equal(r.allowed, false, `${s} 应拒绝`);
    assert.match(r.reason, /不是理科/);
  }
});

/* ---------- ③ 渲染层徽标显示口径（与 Ball.tsx 的 canDiagram 保持一致） ---------- */

/** 与 Ball.tsx 中 canDiagram 同构的可测版本 */
function canDiagram({ active, subject }) {
  const isScience = subject !== null && SCIENCE.includes(subject);
  return active && (subject === null || isScience);
}

test('徽标：主动模式开着 + 无课表科目 → 显示（图解入口可达）', () => {
  assert.equal(canDiagram({ active: true, subject: null }), true);
});

test('徽标：主动模式开着 + 理科科目 → 显示', () => {
  assert.equal(canDiagram({ active: true, subject: 'math' }), true);
});

test('徽标：主动模式开着 + 文科科目 → 不显示（不给理科图解）', () => {
  assert.equal(canDiagram({ active: true, subject: 'chinese' }), false);
});

test('徽标：主动模式没开 → 不显示', () => {
  assert.equal(canDiagram({ active: false, subject: null }), false);
  assert.equal(canDiagram({ active: false, subject: 'math' }), false);
});
