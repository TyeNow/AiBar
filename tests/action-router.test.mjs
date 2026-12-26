/**
 * action-router 路由口径单测（N08）。
 *
 * 被测模块：dist-electron/shared/action-router.js（纯函数，不 import electron）
 * 运行：npm run build 后 `node --test tests/action-router.test.mjs`
 *
 * 这里钉的是**产品口径**，不是实现细节：
 * - 科目绝不单独改变动作类别（旧实现「物理就出模型」必须消失）；
 * - 改写必须三条件齐全（目标块 / 档位 / 本节授权），缺一条都不能改老师的课件；
 * - 看不清就先给摘要（unknown 或低置信度），不做猜测性动作；
 * - 理由必须是老师看得懂的人话，不能把内部枚举值甩到界面上。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { routeAction, LOW_CONFIDENCE } = require(
  path.join(here, '..', 'dist-electron', 'shared', 'action-router.js'),
);

const SUBJECTS = [
  'chinese',
  'math',
  'english',
  'physics',
  'chemistry',
  'biology',
  'politics',
  'history',
  'geography',
];

/** 一份「课堂上、看得清、没授权改写」的基线输入，各用例只改自己关心的字段 */
function base(over = {}) {
  return {
    screenKind: 'text',
    subject: null,
    trigger: 'ppt-slideshow',
    hasRewriteTarget: false,
    rewriteLevel: 0,
    inClass: true,
    consent: 'none',
    confidence: 0.95,
    ...over,
  };
}

/* ① 时段闸门 ---------------------------------------------------- */

test('未上课（inClass=false）→ none，理由说清是时段问题', () => {
  for (const kind of ['question-with-answer', 'figure', 'experiment', 'text', 'unknown']) {
    const r = routeAction(base({ screenKind: kind, inClass: false, confidence: 0.99 }));
    assert.equal(r.action, 'none', `${kind} 在非上课时段也不该动手`);
    assert.ok(
      r.reasons.join(' ').includes('未在上课时段'),
      `理由要写明时段，实际：${r.reasons.join(' / ')}`,
    );
  }
});

/* ② 看不清 → 摘要 ------------------------------------------------ */

test('screenKind=unknown → summary（不猜）', () => {
  const r = routeAction(base({ screenKind: 'unknown', confidence: 0.99 }));
  assert.equal(r.action, 'summary');
  assert.ok(r.reasons.join(' ').includes('没认出'));
});

test('置信度 0.4（低于阈值）→ summary，任何科目/内容都一样', () => {
  assert.ok(LOW_CONFIDENCE > 0.4, '本用例的前提是 0.4 低于阈值');
  for (const kind of ['question-with-answer', 'figure', 'table', 'experiment']) {
    for (const subject of ['math', 'physics', null]) {
      const r = routeAction(base({ screenKind: kind, subject, confidence: 0.4 }));
      assert.equal(r.action, 'summary', `${kind}/${subject} 在低置信度下只能给摘要`);
    }
  }
});

/* ③ 物理/数学：同样一屏内容不同类别 ------------------------------ */

test('物理 + text → summary（不是 model：科目不能把文字变成模型）', () => {
  const r = routeAction(base({ screenKind: 'text', subject: 'physics' }));
  assert.equal(r.action, 'summary');
});

test('物理 + figure → model；数学 + figure → diagram（同类不同表达）', () => {
  const phys = routeAction(base({ screenKind: 'figure', subject: 'physics' }));
  const math = routeAction(base({ screenKind: 'figure', subject: 'math' }));
  assert.equal(phys.action, 'model');
  assert.equal(math.action, 'diagram');
  // 理由里要说清「为什么挑这种表达」，不能只说「因为你是数学」
  assert.ok(math.reasons.join(' ').includes('数学'), '理由要交代表达偏好');
});

test('同一幅图换九个科目：动作只在「图解/模型」之间挑，绝不跨到改写或摘要', () => {
  const actions = SUBJECTS.map(
    (subject) => routeAction(base({ screenKind: 'figure', subject })).action,
  );
  for (const a of actions) {
    assert.ok(['diagram', 'model'].includes(a), `图的动作只能是图解或模型，实际 ${a}`);
  }
  // 至少出现两种表达（否则「科目不影响表达」这条也退化成了空话）
  assert.ok(new Set(actions).size >= 2, '九科里应至少出现两种表达');
});

/* ④ 改写必须三条件齐全 ------------------------------------------ */

test('语文 + 有答案块 + 3 档 + 已授权 → rewrite-ppt，理由逐条交代', () => {
  const r = routeAction(
    base({
      screenKind: 'question-with-answer',
      subject: 'chinese',
      hasRewriteTarget: true,
      rewriteLevel: 3,
      consent: 'rewrite',
    }),
  );
  assert.equal(r.action, 'rewrite-ppt');
  const text = r.reasons.join(' / ');
  assert.ok(text.includes('答案块'), '理由要提到定位到答案块');
  assert.ok(text.includes('3 档'), '理由要提到档位');
  assert.ok(text.includes('授权'), '理由要提到本节授权');
});

test('数学 + 有答案块 + 档位 0 + 已授权 → 不是 rewrite-ppt（档位挡住了）', () => {
  const r = routeAction(
    base({
      screenKind: 'question-with-answer',
      subject: 'math',
      hasRewriteTarget: true,
      rewriteLevel: 0,
      consent: 'rewrite',
    }),
  );
  assert.notEqual(r.action, 'rewrite-ppt');
  assert.equal(r.action, 'summary');
  assert.ok(r.reasons.join(' ').includes('不改'), '理由要说明是档位为「不改」');
});

test('没有答案块（hasRewriteTarget=false）+ 已授权 + 3 档 → 不是 rewrite-ppt', () => {
  const r = routeAction(
    base({
      screenKind: 'question-with-answer',
      subject: 'chinese',
      hasRewriteTarget: false,
      rewriteLevel: 3,
      consent: 'rewrite',
    }),
  );
  assert.notEqual(r.action, 'rewrite-ppt');
  assert.ok(r.reasons.join(' ').includes('答案块'), '理由要说明没定位到答案块');
});

test('只读授权（readonly）→ 不改写；同样内容改成 rewrite 立刻改写', () => {
  const args = {
    screenKind: 'table',
    subject: 'geography',
    hasRewriteTarget: true,
    rewriteLevel: 2,
  };
  assert.notEqual(routeAction(base({ ...args, consent: 'readonly' })).action, 'rewrite-ppt');
  assert.equal(routeAction(base({ ...args, consent: 'rewrite' })).action, 'rewrite-ppt');
});

test('表格 + 已授权 + 3 档 → rewrite-ppt（表格也能定位答案块，不因形态被拒）', () => {
  const r = routeAction(
    base({
      screenKind: 'table',
      subject: 'history',
      hasRewriteTarget: true,
      rewriteLevel: 3,
      consent: 'rewrite',
    }),
  );
  assert.equal(r.action, 'rewrite-ppt');
});

/* ⑤ 实验 / 展台 -------------------------------------------------- */

test('视频展台 + experiment → model', () => {
  const r = routeAction(
    base({ screenKind: 'experiment', subject: 'chemistry', trigger: 'seewo-visualizer' }),
  );
  assert.equal(r.action, 'model');
  assert.ok(r.reasons.join(' ').includes('视频展台'), '理由要说明触发源');
});

/* ⑥ 只有题干：看内容特征，不看科目 --------------------------------- */

test('只有题干：九科动作完全一致（科目不参与这个分支）', () => {
  const actions = SUBJECTS.map(
    (subject) => routeAction(base({ screenKind: 'question-only', subject })).action,
  );
  assert.equal(new Set(actions).size, 1, `只有题干时动作不该随科目变：${actions.join(',')}`);
});

test('只有题干 + 展台触发 → model；只有题干 + PPT 高置信度 → diagram', () => {
  const visualizer = routeAction(
    base({ screenKind: 'question-only', trigger: 'seewo-visualizer', confidence: 0.95 }),
  );
  const slideshow = routeAction(
    base({ screenKind: 'question-only', trigger: 'ppt-slideshow', confidence: 0.92 }),
  );
  assert.equal(visualizer.action, 'model');
  assert.equal(slideshow.action, 'diagram');
});

/* ⑦ 理由是人话 -------------------------------------------------- */

test('理由不含内部枚举值（老师看不到 ppt-slideshow / question-only 这类词）', () => {
  const cases = [
    base({ screenKind: 'figure', subject: 'physics' }),
    base({ screenKind: 'question-only', trigger: 'seewo-courseware' }),
    base({ screenKind: 'unknown' }),
    base({ inClass: false }),
    base({ screenKind: 'text' }),
  ];
  const banned = [
    'ppt-slideshow',
    'seewo-courseware',
    'seewo-visualizer',
    'question-only',
    'question-with-answer',
    'rewrite-ppt',
    'unknown',
  ];
  for (const input of cases) {
    const text = routeAction(input).reasons.join(' / ');
    for (const word of banned) {
      assert.ok(!text.includes(word), `理由里不该出现内部值「${word}」：${text}`);
    }
    assert.ok(text.length > 0, '理由不能为空');
  }
});
