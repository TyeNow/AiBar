/**
 * 点球路由（Valpha-fix12）——点球之后到底进实验台还是实况窗。
 *
 * ## 演化过程（两轮真机反馈打出来的）
 *
 * - fix4：点球 → 一律开实验台，还顺手把 `activeMode` 写成 true。老师的体验是
 *   「我只是点一下球想聊天，结果被强行开启上课模式」。
 * - fix11：改成「`activeMode.getState().active` 为真才开实验台」。老师把 PPT 打开、
 *   投影到黑板，点球 —— 还是只弹实况窗。因为那个 `active` 是**六道门全绿**才为真：
 *   总开关、课表在不在上课、科目认不认识、勾没勾 PPT 触发源、本节课许可……
 *   少任何一道，PPT 明明在全屏放映，程序却认为「没在上课」。
 * - fix12：按老师的心智模型分开看两件事。
 *
 * ## 判据
 *
 * 老师说「非主动模式下面点球应该弹实况窗」时，脑子里的「主动模式」= **屏幕上正放着东西**
 * （PPT 放映 / 希沃白板 / 展台），不是设置页里那一堆开关的组合。
 *
 * 所以：
 *  1. `active` 为真（整条链路都成立） → 实验台；
 *  2. 否则只要 `demoDetected` 为真（**此刻**真的有放映窗口） → 也进实验台；
 *  3. 两者都不成立 → 实况窗。
 *
 * 第 2 条是这次的关键：老师手动点球是**显式意图**，不该被「课表没读到 / 许可没确认 /
 * 总开关忘了开」这些自动化闸门拦住。那几道闸的职责是「不许自动弹东西」，
 * 不是「不许老师自己点开」。
 *
 * ## 仍然不做的事
 *
 * 不写 `settings.activeMode`。打开一个工具 ≠ 打开一种教学模式 —— 这是 fix11 定下的边界，
 * 不许回潮。
 */

/** 点球之后的落点窗口：实验台 / 实况窗 */
export type BallTapTarget = 'lab' | 'live';

/** 分流所需的两个现场事实 */
export interface BallTapContext {
  /** 主动模式派生状态：总开关 + 课堂状态 + 检测源 + 本节许可，全部成立才为 true */
  active: boolean;
  /** 此刻屏幕上是否真的有放映中的东西（PPT / 希沃白板 / 视频展台） */
  demoDetected: boolean;
}

/**
 * 单一真源：正在讲课（或屏幕上正放着课件）就是实验台，否则回实况窗。
 *
 * 纯函数，测试可以逐条钉死，不必启动 Electron。
 */
export function ballTapTarget(ctx: BallTapContext): BallTapTarget {
  if (ctx.active) return 'lab';
  if (ctx.demoDetected) return 'lab';
  return 'live';
}
