/**
 * 点球路由（Valpha-fix16）——点球之后到底进实验台还是实况窗。
 *
 * ## 演化过程（每轮都是真机反馈打出来的，别轻易回潮）
 *
 * - fix4：点球 → 一律开实验台，还顺手把 `activeMode` 写成 true。老师的体验是
 *   「我只是点一下球想聊天，结果被强行开启上课模式」。
 * - fix11：改成「`activeMode.getState().active` 为真才开实验台」，并定下
 *   「打开一个工具 ≠ 打开一种教学模式」这条边界（点球不许写 settings.activeMode）。
 * - fix12：`active` 是**六道门全绿**的派生值，PPT 明明全屏放映、课表没读到就进不了
 *   实验台。于是放宽成 `active || demoDetected`——只要此刻屏上真的在放东西就进实验台。
 * - fix13/14：分流必须**点球那一刻现采** `sampleNow()`，不能读 3s 轮询缓存。
 *
 * ## fix16：fix12 那一下放宽过头了
 *
 * 老师原话：
 *   「主动模式下没有上课或者没有检测到 PPT 白板展台的时候点球应该打开实况窗，
 *    只有在对应模式检测到对应程序以后，再是点击球以后生成题解」
 *   「认证程序 + 在上课 注意调试模式独立判断，只认程序」
 *
 * `active || demoDetected` 的毛病：`demoDetected` 只看「屏上有没有东西」，
 * **完全不看在不在上课**。于是课间、放学、自习时老师随手放着一页 PPT，
 * 点球照样被劫持去截屏 + 烧一次视觉模型生成题解——那不是他要的。
 * 反过来，`active` 里掺了课表许可、本节课确认等一堆自动化闸门，也不该用来
 * 决定「老师显式点球」这个意图。
 *
 * 现在把两件事**拆成两个独立的现场事实**，并且都要求成立：
 *  ① 认证程序：当前模式认可的那个程序（PPT / 希沃白板 / 视频展台）此刻真被检测到；
 *  ② 在上课：课表 / 课堂状态源说现在确实在上课。
 *
 * 只有 ①+② 都成立才「点球 → 生成题解（实验台）」；缺任何一条都回实况窗。
 * **调试模式独立判断**：它的全部意义就是「不看课表」，所以调试态下只认 ①，
 * 不看 ②（也不看科目配置、不看本节许可）。
 *
 * ## 仍然不做的事
 *
 * 不写 `settings.activeMode`。打开一个工具 ≠ 打开一种教学模式 —— fix11 定下的边界，
 * 不许回潮。
 */

import type { ActiveTrigger } from './types';

/** 点球之后的落点窗口：实验台 / 实况窗 */
export type BallTapTarget = 'lab' | 'live';

/**
 * 分流所需的四个现场事实。
 *
 * 全部由主进程在点球那一刻现读 / 现采，不掺轮询缓存；
 * 做成纯数据是为了让规则本身是纯函数，测试可以逐条钉死，不必启动 Electron。
 */
export interface BallTapContext {
  /** 主动模式功能总开关。关着 → 点球只是聊天，一律实况窗（fix11 边界） */
  activeModeOn: boolean;
  /** 是否处于调试模式。调试态**只认程序**，不看课表 */
  debugMode: boolean;
  /** 此刻是否在上课（课表 / 课堂状态源判定）。调试模式下此值被忽略 */
  inClass: boolean;
  /** 是否检测到「当前模式认可」的对应程序 */
  programDetected: boolean;
}

/**
 * 单一真源：**认证程序 + 在上课**才生成题解，否则回实况窗。
 *
 * 真值表（非调试模式）：
 * | 程序 | 上课 | 落点 |
 * | ---- | ---- | ---- |
 * |  ✓   |  ✓   | lab  |
 * |  ✓   |  ✗   | live |
 * |  ✗   |  ✓   | live |
 * |  ✗   |  ✗   | live |
 *
 * 调试模式：程序 ✓ → lab；程序 ✗ → live（`inClass` 完全不参与）。
 */
export function ballTapTarget(ctx: BallTapContext): BallTapTarget {
  // 功能没开：点球只是普通聊天，连「认证程序」都谈不上
  if (!ctx.activeModeOn) return 'live';
  // 「没检测到对应程序」是老师明确点名的回落条件，优先级最高
  if (!ctx.programDetected) return 'live';
  // 调试模式独立判断：只认程序，不看在不在上课
  if (ctx.debugMode) return 'lab';
  // 正常模式：还要真的在上课
  return ctx.inClass ? 'lab' : 'live';
}

/* ============================================================ */
/* 「认证程序」：当前模式认可的那个程序，此刻真被检测到了吗        */
/* ============================================================ */

/** 现采的程序检测快照（只取需要的三个布尔，不把整个 DetectionState 拖进来） */
export interface ProgramDetection {
  ppt?: boolean;
  seewoWhiteboard?: boolean;
  seewoVisualizer?: boolean;
  /**
   * PPT 是否**真在全屏放映**。
   *
   * fix17 教训：`sampleNow()` 的口径是「进程在即判演示」——那是给自动门控用的，
   * 因为老师备课时也开着 PowerPoint，拿窗口枚举去否决会漏判真放映。
   * 但这个口径一旦被点球复用，就变成「只要电脑上开着 PPT，点球永远出题解」，
   * 老师原话是「无论如何点球出的都是图解，没有弹出实况窗」。
   * 所以点球这条路上必须用真放映信号。
   */
  slideshow?: boolean;
  /** 窗口枚举是否成功。false = 无法判定，此时退回进程信号，避免 WPS 场景永远进不去 */
  probeOk?: boolean;
}

export interface ProgramGateInput {
  /** 点球那一刻 `sampleNow()` 的即时结果 */
  det: ProgramDetection;
  /**
   * 当前模式认可的检测源（由 `resolveSubjectTriggers(settings, subject)` 解析好）。
   * 空数组 = 这一科没配触发方式 / 无科目可查，此时退化成通用检测源。
   */
  allowed: readonly ActiveTrigger[];
  debugMode: boolean;
  /** 调试模式是否连白板 / 展台一并放宽（对应 settings.debugMode.includeWhiteboard） */
  debugIncludeWhiteboard: boolean;
  /** 程序检测总开关 */
  detectBoardEnabled: boolean;
}

/** 没有科目可查时的通用检测源（与便携版「靠检测触发」的既有口径一致） */
const ALL_PROGRAM_TRIGGERS: readonly ActiveTrigger[] = [
  'ppt',
  'seewo-whiteboard',
  'seewo-visualizer',
];

/**
 * 某个检测源此刻是否真的命中。
 *
 * `always` / `off` 不是程序检测：前者是「上课即触发」的旧语义，后者是老师的明确关闭。
 * 它们一律返回 false —— 用户要的是「检测到对应程序」，不是「配置上允许触发」。
 */
function triggerHit(trigger: ActiveTrigger, det: ProgramDetection): boolean {
  if (trigger === 'ppt') {
    if (det.ppt !== true) return false;
    if (det.slideshow === true) return true;
    // 枚举失败：拿不到「是否放映」这个事实，只能退回进程信号（否则 WPS 用户永远进不去）
    return det.probeOk === false;
  }
  if (trigger === 'seewo-whiteboard') return det.seewoWhiteboard === true;
  if (trigger === 'seewo-visualizer') return det.seewoVisualizer === true;
  return false;
}

/**
 * 「对应模式检测到对应程序」。
 *
 * - **调试模式**：与 `ActiveModeService` 的 `debugHit` 同口径 —— 默认只认 PPT，
 *   勾了 `includeWhiteboard` 才连希沃白板 / 视频展台一起认。这里刻意不检查
 *   `detectBoardEnabled`：`sampleNow()` 无论如何都会采进程，调试模式的意义正是
 *   「别拿课表和开关拦我，只告诉我程序在不在」。
 * - **正常模式**：必须先开着程序检测（关了就谈不上「检测到」）；再按当前科目
 *   勾选的检测源逐一比对，任一命中即算「认证程序」。没配触发方式时退化为通用三源。
 */
export function programDetectedForTap(input: ProgramGateInput): boolean {
  if (input.debugMode) {
    if (input.det.ppt === true) return true;
    if (!input.debugIncludeWhiteboard) return false;
    return input.det.seewoWhiteboard === true || input.det.seewoVisualizer === true;
  }
  if (!input.detectBoardEnabled) return false;
  const sources = input.allowed.length > 0 ? input.allowed : ALL_PROGRAM_TRIGGERS;
  return sources.some((t) => triggerHit(t, input.det));
}
