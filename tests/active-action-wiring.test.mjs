/**
 * N08 接线回归（Valpha-fix3）：**动作路由必须真的被生产代码调用**。
 *
 * ## 为什么要有这个文件
 *
 * 连续两轮栽在同一个坑：`shared/action-router.ts` 写好了、12 组单测全绿，
 * 但整个产物里没有任何一行生产代码引用它（上一轮我解包 app.asar 实测：
 * `routeAction` 只出现在它自己文件里）。测试绿 ≠ 功能存在。
 *
 * 本文件两件事：
 *  ① 静态接线断言：主进程源码必须 import 且调用路由适配层，诊断面板必须展示理由。
 *     这是防止「又造好一个没接上」的硬闸门，不依赖 DOM / 不依赖 electron。
 *  ② `active-action` 适配层的纯函数单测：不造假定入参、保守降级、科目不决定动作。
 *
 * 运行：npm run build 后 node --test tests/active-action-wiring.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, '..', rel), 'utf8');

const { buildActiveAction, toRouteInput } = require(
  path.join(here, '..', 'dist-electron', 'shared', 'active-action.js'),
);
const { routeAction } = require(path.join(here, '..', 'dist-electron', 'shared', 'action-router.js'));

/* ============================================================ */
/* ① 静态接线：路由必须真的进运行时                              */
/* ============================================================ */

test('接线：主进程 ipc.ts 必须 import 且调用 buildActiveAction', () => {
  const src = read('src/main/ipc.ts');
  assert.match(src, /from '\.\.\/shared\/active-action'/, '必须从 shared 适配层导入');
  assert.match(src, /buildActiveAction\s*\(/, '必须真的调用一次（不是只 import）');
});

test('接线：诊断面板必须把路由理由展示给老师看', () => {
  const src = read('src/main/ipc.ts');
  assert.match(src, /reasons/, '诊断文案里要出现 reasons');
  assert.match(src, /为什么|理由|路由|这一下/, '要有一句人话引导');
});

test('接线：DIAGRAM_READY 载荷带得上路由结论（渲染层可显示「为什么」）', () => {
  const types = read('src/shared/types.ts');
  // 这个字符串出现两次：① IPC 常量表 ② AiBarEventMap 载荷定义。取最后一次。
  const start = types.lastIndexOf("'aibar:diagram:ready'");
  assert.ok(start > 0, '事件载荷定义应存在');
  // 载荷是一个多行对象，截止到下一个事件键；别用固定字符数（曾因注释变长误判）
  const next = types.indexOf("'aibar:", start + 30);
  const evt = types.slice(start, next > start ? next : start + 900);
  assert.match(evt, /routeAction\?/, '要有可选的路由动作字段');
  assert.match(evt, /routeReasons\?/, '要有可选的路由理由字段');
});

/* ============================================================ */
/* ② 适配层：不造假、保守降级                                    */
/* ============================================================ */

const seed = (over = {}) => ({
  inClass: true,
  subject: 'physics',
  trigger: 'ppt',
  questionDetected: false,
  rewriteLevel: 0,
  consent: 'none',
  hasRewriteTarget: false,
  ...over,
});

test('没有视觉分类器时：screenKind=unknown + confidence=0，绝不冒充识别结果', () => {
  const input = toRouteInput(seed());
  assert.equal(input.screenKind, 'unknown');
  assert.equal(input.confidence, 0);
  assert.equal(buildActiveAction(seed()).result.action, 'summary');
});

test('只检测到「有题」时：置信度封顶 0.75，不冒充几何/函数识别', () => {
  const input = toRouteInput(seed({ questionDetected: true }));
  assert.equal(input.screenKind, 'question-only');
  assert.equal(input.confidence, 0.75);
  // 0.75 < 0.85，路由不会贸然出图解（规格：低置信先给摘要/模型，别画错）
  assert.notEqual(buildActiveAction(seed({ questionDetected: true })).result.action, 'diagram');
});

test('没跑过 PPT 结构解析就绝不声称有答案块（不误改课件）', () => {
  const input = toRouteInput(seed({
    rewriteLevel: 3, consent: 'rewrite', hasRewriteTarget: false,
  }));
  assert.equal(input.hasRewriteTarget, false);
  assert.notEqual(routeAction(input).action, 'rewrite-ppt');
});

test('三条件齐全才改写：目标块 + 档位非 0 + 本节授权', () => {
  const full = seed({ hasRewriteTarget: true, rewriteLevel: 3, consent: 'rewrite' });
  assert.equal(buildActiveAction(full).result.action, 'rewrite-ppt');
  assert.notEqual(buildActiveAction({ ...full, consent: 'readonly' }).result.action, 'rewrite-ppt');
  assert.notEqual(buildActiveAction({ ...full, rewriteLevel: 0 }).result.action, 'rewrite-ppt');
});

test('科目不决定动作类别：同内容换科目，动作类不变', () => {
  const a = buildActiveAction(seed({ subject: 'physics', screenKind: 'text', confidence: 0.95 }));
  const b = buildActiveAction(seed({ subject: 'chinese', screenKind: 'text', confidence: 0.95 }));
  assert.equal(a.result.action, b.result.action, '纯文字页不能因为科目不同而一个摘要一个图解');
});

test('检测源映射：白板 / 展台 / PPT 各自落到正确的 RouteTrigger', () => {
  assert.equal(toRouteInput(seed({ trigger: 'seewo-whiteboard' })).trigger, 'seewo-courseware');
  assert.equal(toRouteInput(seed({ trigger: 'seewo-visualizer' })).trigger, 'seewo-visualizer');
  assert.equal(toRouteInput(seed({ trigger: 'ppt' })).trigger, 'ppt-slideshow');
  assert.equal(toRouteInput(seed({ trigger: null })).trigger, 'ppt-slideshow');
});

test('未上课一律 none，理由是人话', () => {
  const r = buildActiveAction(seed({ inClass: false, screenKind: 'figure', confidence: 0.99 }));
  assert.equal(r.result.action, 'none');
  assert.ok(r.result.reasons.some((s) => /上课/.test(s)));
});

test('脏入参不崩：subject/trigger/level 为脏值也不抛', () => {
  for (const bad of [null, undefined, 123, {}, 'garbage']) {
    assert.doesNotThrow(() => toRouteInput(seed({ subject: bad, trigger: bad, rewriteLevel: bad })));
  }
});

test('reasons 全是人话：不出现内部枚举名', () => {
  const cases = [
    seed(), seed({ questionDetected: true }),
    seed({ inClass: false }),
    seed({ hasRewriteTarget: true, rewriteLevel: 3, consent: 'rewrite', screenKind: 'question-with-answer', confidence: 0.9 }),
  ];
  for (const c of cases) {
    const { reasons } = buildActiveAction(c).result;
    assert.ok(reasons.length > 0, '每条决策都要有理由');
    for (const r of reasons) {
      assert.doesNotMatch(r, /ppt-slideshow|seewo-courseware|question-only|LOW_CONFIDENCE/);
    }
  }
});
