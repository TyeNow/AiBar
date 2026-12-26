/**
 * V1.8.7 悬浮球手势判定的单测。
 *
 * 这批规则以前散在 Ball.tsx 的事件回调里，只能靠真机上手试：
 * 「快速连点会不会弹两个窗」「双击会不会触发两次」「长按会不会误触发」
 * 「拖完松手会不会又弹一次」「系统取消会不会留下残状态」。
 * V1.8.7 把它们抽成 features/ball/logic.ts 的纯函数后，就能逐条钉死。
 *
 * 运行：npm run build 后执行 node --test tests/ball-logic.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { classifyGesture, shouldTriggerClick, TAP_MAX_MOVE, TAP_MAX_MS } = require(
  path.join(here, '..', 'dist-electron', 'renderer', 'features', 'ball', 'logic.js'),
);

/** 构造一次手势输入（默认值给的是「标准点击」） */
function gesture(over = {}) {
  return {
    downX: 100,
    downY: 100,
    upX: 100,
    upY: 100,
    durationMs: 100,
    moved: false,
    cancelled: false,
    ...over,
  };
}

test('普通点击判定为 tap', () => {
  assert.equal(classifyGesture(gesture()), 'tap');
});

test('位移达到阈值即算拖动（不再触发点击）', () => {
  const g = gesture({ upX: 100 + TAP_MAX_MOVE, upY: 100 });
  assert.equal(classifyGesture(g), 'drag');
});

test('位移未达阈值但斜向移动同样按距离判定', () => {
  // 3-4-5 三角形：位移 5 恰好触阈
  const g = gesture({ upX: 103, upY: 104 });
  assert.equal(classifyGesture(g), 'drag');
  // 位移 4（在阈值内）仍是点击
  const near = gesture({ upX: 102, upY: 102 });
  assert.equal(classifyGesture(near), 'tap');
});

test('长按（超过时长阈值）判定为拖动，不触发点击', () => {
  const g = gesture({ durationMs: TAP_MAX_MS });
  assert.equal(classifyGesture(g), 'drag');
});

test('系统取消（pointercancel）判定为 cancel，绝不触发点击', () => {
  const g = gesture({ cancelled: true });
  assert.equal(classifyGesture(g), 'cancel');
  // 即使位移极小、时长极短，取消也要压过一切
  const cancelledTap = gesture({ cancelled: true, durationMs: 1, upX: 100 });
  assert.equal(classifyGesture(cancelledTap), 'cancel');
});

test('已被标记 moved 的手势优先判定为拖动', () => {
  const g = gesture({ moved: true });
  assert.equal(classifyGesture(g), 'drag');
});

test('拖动后浏览器补发的 click 必须被吃掉（贴边瞬间不弹聊天窗）', () => {
  assert.equal(shouldTriggerClick('tap', true), false);
  assert.equal(shouldTriggerClick('tap', false), true);
  assert.equal(shouldTriggerClick('drag', false), false);
  assert.equal(shouldTriggerClick('cancel', false), false);
});

test('快速连点与双击：每次都是合法 tap，不会被误判成拖动', () => {
  // 连点两次：每次独立判定，两次都应触发（由调用方决定要不要节流）
  assert.equal(classifyGesture(gesture({ durationMs: 40 })), 'tap');
  assert.equal(classifyGesture(gesture({ durationMs: 60 })), 'tap');
  // 双击的第二次：位移与时长都在正常范围
  assert.equal(classifyGesture(gesture({ upX: 102, upY: 101, durationMs: 80 })), 'tap');
});

test('拖动后松手：整条链路都不会触发点击', () => {
  const g = gesture({ moved: true, upX: 400, upY: 400 });
  const outcome = classifyGesture(g);
  assert.equal(outcome, 'drag');
  assert.equal(shouldTriggerClick(outcome, true), false);
  assert.equal(shouldTriggerClick(outcome, false), false);
});
