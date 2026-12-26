/**
 * ball-logic.ts —— 悬浮球手势判定的**纯逻辑**（V1.8.7）。
 *
 * 为什么抽出来：V1.8.7 把「球本体左键任何位置都只做一件事（打开/聚焦聊天窗）」
 * 定死之后，判定规则本身（什么算点击、什么算长按、什么算拖拽、拖完松手该不该
 * 再触发一次）就成了最容易写错、又最难靠肉眼验证的部分。放进纯函数后，
 * 规则可以被单测逐条钉死，而不是只能靠真机上手试。
 *
 * 三条规则（对应三类最常被投诉的手势）：
 * 1. **点击**：按下到抬起位移 < `TAP_MAX_MOVE` 且时长 < `TAP_MAX_MS` → 触发动作。
 *    超过任一阈值 → 不触发动作（长按/拖动）。
 * 2. **拖动后松手不重复触发**：拖动过的这次抬起绝不能再触发一次点击动作
 *    （否则用户把球拖到边缘松手，会同时「贴边」+「弹聊天窗」）。
 * 3. **取消**：pointercancel 一律不触发动作，且不残留任何状态。
 */

/** 点击判据：位移上限（DIP） */
export const TAP_MAX_MOVE = 5;
/** 点击判据：时长上限（ms） */
export const TAP_MAX_MS = 300;

/** 一次指针手势的结果 */
export type GestureOutcome = 'tap' | 'drag' | 'cancel';

/** 手势输入：按下时的快照 + 抬起时的位置与类型 */
export interface GestureInput {
  /** 按下时的屏幕坐标 */
  downX: number;
  downY: number;
  /** 抬起时的屏幕坐标 */
  upX: number;
  upY: number;
  /** 按下到抬起的时长（ms） */
  durationMs: number;
  /** 本次手势过程中是否已经越过拖动阈值（越过即视为拖动） */
  moved: boolean;
  /** 是否是 pointercancel（系统取消，例如窗口失焦） */
  cancelled: boolean;
}

/**
 * 判定一次手势的结果。
 *
 * @param input 手势输入
 */
export function classifyGesture(input: GestureInput): GestureOutcome {
  if (input.cancelled) return 'cancel';
  if (input.moved) return 'drag';
  const dx = input.upX - input.downX;
  const dy = input.upY - input.downY;
  if (Math.hypot(dx, dy) >= TAP_MAX_MOVE) return 'drag';
  if (input.durationMs >= TAP_MAX_MS) return 'drag';
  return 'tap';
}

/**
 * 这次抬起是否应当触发点击动作。
 *
 * 与 `classifyGesture` 的区别：这里额外考虑了「上一次手势是拖动」的抑制 ——
 * 拖动后浏览器仍会补一个 click 事件，若不抑制就会在贴边的同一瞬间弹出聊天窗。
 *
 * @param gesture 本次手势分类结果
 * @param justDragged 上一次手势是否为拖动（拖动后紧跟的那次 click 必须被吃掉）
 */
export function shouldTriggerClick(gesture: GestureOutcome, justDragged: boolean): boolean {
  if (justDragged) return false;
  return gesture === 'tap';
}
