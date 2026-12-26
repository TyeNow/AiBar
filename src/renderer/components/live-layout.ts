/**
 * 实况窗拉伸自适应（R03）的纯逻辑。
 *
 * 需求原话拆成三条可测的判据：
 * ① 窗口变宽 / 变高越过阈值时，从单列切「主区 + 侧页」双栏；缩回单列——**阈值是常量**，
 *    所以它们住在这里（而不是散落在 CSS 媒体查询里），可以被单测钉住；
 * ② 切栏位不许丢滚动位置——`clampScrollTop()` 给出「还原到哪」的纯计算；
 * ③ 点课堂类按钮后 180ms 内收起——`CLASS_ACTION_COLLAPSE_MS` 是那个 180。
 *
 * 为什么不用 `window.resize` 轮询、也不只靠 CSS 媒体查询：
 * - `window.resize` 在 Windows 上是「窗口已经画完才轮到 JS」，拖动边框时会慢一帧，
 *   最容易表现成「拖宽了还是单列，松手才跳」；`ResizeObserver` 直接观察根节点盒子，
 *   与渲染同帧。这里只放判据，观察器在 LiveWindow.tsx 里挂。
 * - 只靠 CSS 媒体查询的话，JS 侧不知道现在是哪一栏，就没法在切栏前后保存/还原滚动位置，
 *   也没法给「侧页」加 `aria-hidden`。所以判据必须也在 JS 里有一份——两者共用本文件的常量。
 *
 * 纯函数，不 import React / DOM，可直接单测。
 */

/** 展开态阈值：宽度 ≥ 520px 视为「够宽」，切双栏（主区 + 侧页） */
export const LIVE_EXPAND_WIDTH = 520;

/** 长窗态阈值：高度 ≥ 640px 视为「够高」，侧页可以纵向铺开（课时轴 / 待办不再被压扁） */
export const LIVE_TALL_HEIGHT = 640;

/** 课堂类按钮（上课 / 下课 / 课堂面板入口）点击后，实况窗收起的时限（ms） */
export const CLASS_ACTION_COLLAPSE_MS = 180;

/** 侧页宽度：展开态下侧页固定宽度（主区吃掉剩余空间） */
export const LIVE_SIDE_PANEL_WIDTH = 268;

/** 单列态的列模板（主区独占一行） */
export const LIVE_COLUMNS_SINGLE = 'minmax(0, 1fr)';

/** 双栏态的列模板：主区弹性 + 侧页定宽 */
export const LIVE_COLUMNS_SPLIT = `minmax(0, 1fr) ${LIVE_SIDE_PANEL_WIDTH}px`;

/** 进入双栏所需的宽度（导出给 CSS 变量/测试共用同一个数字） */
export function isWideEnough(width: number): boolean {
  return Number.isFinite(width) && width >= LIVE_EXPAND_WIDTH;
}

/** 是否长窗（高度阈值） */
export function isTallEnough(height: number): boolean {
  return Number.isFinite(height) && height >= LIVE_TALL_HEIGHT;
}

export interface LiveLayout {
  /** 双栏（主区 + 侧页） */
  split: boolean;
  /** 长窗态（高度够） */
  tall: boolean;
  /** CSS grid-template-columns（单列 / 双栏两套，切换时只换这一个属性，避免重排抖动） */
  columns: string;
  /** 侧页是否渲染：只有双栏才挂载（单列时根本不进 DOM，避免无谓的订阅与布局计算） */
  sidePanel: boolean;
}

/**
 * 由窗口尺寸求出布局。
 *
 * 两个阈值是**正交**的：宽但矮 → 双栏但侧页内容收起；窄但高 → 单列长窗。
 * 把「宽」和「高」混成一个「大/小」二值，是 V1 里「拉伸后侧页被压成一条缝」的根因。
 */
export function resolveLiveLayout(size: { width: number; height: number }): LiveLayout {
  const split = isWideEnough(size.width);
  return {
    split,
    tall: isTallEnough(size.height),
    columns: split ? LIVE_COLUMNS_SPLIT : LIVE_COLUMNS_SINGLE,
    sidePanel: split,
  };
}

/**
 * 切栏位后把滚动位置还原到「合理的地方」。
 *
 * 为什么要夹一遍：单列时长列表可以滚到 900px，切成双栏后列表变短（侧页分走内容），
 * 浏览器会把 scrollTop 自动夹到新的最大值——但 React 重挂载子树时可能把它重置成 0。
 * 还原时用同一个夹取口径，就能保证「至少停在不越界的位置」，而不是被拉回顶部。
 *
 * @param saved 切栏前记录的 scrollTop
 * @param scrollHeight 切栏后的内容高度
 * @param clientHeight 切栏后的可视高度
 */
export function clampScrollTop(saved: number, scrollHeight: number, clientHeight: number): number {
  if (!Number.isFinite(saved) || saved <= 0) return 0;
  const max = Math.max(0, Math.round(scrollHeight) - Math.round(clientHeight));
  return Math.min(Math.round(saved), max);
}

/** 课堂类动作：这三类点击之后窗要收起（上课 / 下课 / 打开课堂面板） */
export type LiveClassAction = 'class-start' | 'class-end' | 'open-teaching';

/**
 * 点击后是否要收起实况窗（R03）。
 *
 * 为什么这也要用纯函数表达：它是一条**产品规则**（不是渲染细节）——
 * 「老师开始上课了，AiBAR 不该还占着半张屏」，以后新增课堂动作（比如「投屏」）
 * 只需要在这里加一个 kind，不必去 LiveWindow 的 JSX 里再写一个 if。
 */
export function shouldCollapseOnClassAction(action: LiveClassAction | null | undefined): boolean {
  return action === 'class-start' || action === 'class-end' || action === 'open-teaching';
}

/**
 * 收起的实现方式：把实况窗藏起来（回到球态 / 迷你态由主进程保持的窗口状态决定）。
 *
 * 放在这里是为了让「180ms 后到底做什么」不只存在于 JSX 的 setTimeout 里——
 * 单测能断言「课堂动作 → close-live 命令」这条映射没有被悄悄改成别的窗口命令。
 */
export const CLASS_ACTION_COMMAND = { cmd: 'close-live' } as const;
