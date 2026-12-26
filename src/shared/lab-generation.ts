/**
 * 题解生成的代次闸门（Valpha-fix16）。
 *
 * ## 为什么需要它
 *
 * 老师要求「题解可以支持叉掉，并且停止」。原来 `handleOpenLab` 里是
 * `void runAiScene(deps)` —— 生成在后台跑，老师点 × 只把窗口 `hide()` 了，
 * 于是几秒后模型返回，`windows.sendLabSpec()` 又把一个新题解推回屏幕：
 * 刚叉掉的东西自己弹回来，而且那次模型调用的钱已经烧掉了。
 *
 * ## 为什么光有 AbortController 不够
 *
 * abort 只能掐断**正在进行中的**网络请求，掐不断这些：
 *  - 请求已经返回、正在本地校验 / 组装 `LabSession` 的同步代码；
 *  - 循环里准备发起的**第二轮**重试；
 *  - 已经走到 `sendLabSpec()` 门口的结果。
 *
 * 所以再加一个单调递增的 `gen`：任何结果在推送前都要回来对一次代次，
 * 对不上就整包丢弃。`signal`（掐 IO）+ `gen`（挡结果）两道闸合起来，
 * 才是「叉掉并停止」，而不是「看起来关了」。
 *
 * 纯类、零 Electron 依赖，可以直接在 `node --test` 里跑行为断言。
 */

export interface LabGenerationTicket {
  /** 这一代的编号；`cancel()` / 下一次 `begin()` 都会让它失效 */
  gen: number;
  /** 透传给 `ai.complete` / `ai.cloudComplete` 的取消信号 */
  signal: AbortSignal;
}

export class LabGenerationGate {
  private gen = 0;
  private controller: AbortController | null = null;

  /**
   * 开新的一代，并**先叫停上一代**。
   *
   * 连点球 / 连点「重新读题」时不该叠两次生成：新代一开，旧代的请求立刻被 abort。
   */
  begin(): LabGenerationTicket {
    this.controller?.abort();
    this.gen += 1;
    const controller = new AbortController();
    this.controller = controller;
    return { gen: this.gen, signal: controller.signal };
  }

  /** 老师叉掉题解：让当前代失效、掐断在途请求 */
  cancel(): void {
    this.gen += 1;
    this.controller?.abort();
    this.controller = null;
  }

  /**
   * 这一代的结果还该不该推给窗口。
   *
   * 这是「不回弹」的唯一判定口：被叉掉的那一代永远返回 false，
   * 哪怕模型刚好在那一毫秒返回了结果。
   */
  isLive(ticket: LabGenerationTicket): boolean {
    return ticket.gen === this.gen && !ticket.signal.aborted;
  }
}
