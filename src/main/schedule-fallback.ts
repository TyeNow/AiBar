/**
 * schedule-fallback.ts —— 课表兜底接线用的**纯函数**（V1.0.0-alpha）。
 *
 * 为什么单独抽出来（这是发售前 QA 查出的一个真问题）：
 * 缺陷③「兜底取当前科目用错下标」原本发生在 `main.ts` 的 `setScheduleFallback` 回调里。
 * 那时我**只改了注释没改代码**，而配套的测试测的是**从 main.ts 抄过来的副本函数** ——
 * 于是「改对」与「没改」两种状态下测试都是全绿，缺陷处于**零保护**状态。
 * QA 在复审时明确指出：接线层缺口并没有真正补上。
 *
 * 所以这里的纪律是：**取当前科目的逻辑只能有一份实现**，
 * 由 `main.ts` 与测试**共同 require**，谁也跑不掉。
 * 以后要改这个逻辑，改这里一处即可；测试会跟着一起变红。
 */
import type { ScheduleState } from '../shared/types';
import type { SubjectKey } from '../shared/types';

/**
 * 从课表状态里取「当前正在上的那一节的科目」。
 *
 * ## 为什么不能按 `currentIndex` 当下标用
 *
 * `ScheduleState.currentIndex` 的语义是**「第几节课」**，不是数组下标。
 * `schedule-service.ts` 里是：
 * ```ts
 * currentIndex = list[i].index || i + 1;
 * ```
 * 取的是课节**自身的节次号**（`ScheduleLesson.index`）。ClassIsland 的节次号可以跳号
 * （如 1、2、5 —— 缺考、取消的节次），于是 `currentIndex - 1` 未必是它在 `today` 数组里的位置。
 *
 * 实测两种错法：
 * - 节次号跳号 1/2/5，正在上物理 → `today[4]` 是 undefined → 取到 `null`
 *   （兜底被判为无效 → 便携版按科目触发整个失效）；
 * - 节次号整体偏移（today.index = 2/3/4），正在上数学 → `today[1]` → **取到 physics**（完全错误的科目）。
 *
 * ## 为什么 `states` 是准的
 *
 * `ScheduleState.states` 与 `today` **同序同长**（都由 `schedule-service.ts` 里同一个
 * `list` map 出来），且值 `'current'` 正是「正在上的那一节」。
 * 直接按状态找，不需要任何索引换算。
 *
 * @param st 课表状态
 * @returns 当前科目的 SubjectKey；当前没有正在上的节次时返回 null
 */
export function currentSubjectOf(st: ScheduleState): SubjectKey | null {
  const slotIdx = st.states.findIndex((x) => x === 'current');
  if (slotIdx >= 0) {
    const hit = st.today[slotIdx];
    if (hit) return hit.subject ?? null;
  }
  /**
   * `states` 里没有 'current' ⇒ **此刻没有正在上的节次**，返回 null。
   *
   * ⚠️ 这里绝不能再去用 `currentIndex` 找 —— `currentIndex` 是「课表里第几节课」，
   * 它在课间/放学时依然保留着上一节课的值（`schedule-service.ts` 只在
   * `currentIndex > 0` 时用它推 phase，不会在课上结束时清零）。
   * 所以「states 没有 current」却用 currentIndex 去找，会得到**上一节课的科目** ——
   * 正是本次要修的那个缺陷的同源错误，只是换了个入口。
   *
   * 唯一例外：`states` 与 `today` 长度不一致（脏数据）时，`states` 不可信，
   * 这时退回到按节次号找（`renderer/features/schedule/logic.ts` 同一套双保险）。
   */
  if (st.states.length !== st.today.length) {
    if (st.currentIndex > 0) {
      const byIndex = st.today.find((l) => l.index === st.currentIndex);
      if (byIndex) return byIndex.subject ?? null;
      const byPos = st.today[st.currentIndex - 1];
      if (byPos) return byPos.subject ?? null;
    }
  }
  return null;
}

/**
 * 课表兜底的整体判定：这次重算要不要用课表推出来的相位与科目。
 *
 * 与 `active-mode.ts` 的兜底口径保持一致（**两边必须同口径**，否则会出现
 * 「这里说可用、那里说不算」的分裂）：
 * - 课表没启用 → 不可用；
 * - 相位是 disconnected → 不可用；
 * - 课间 / 放学 → **不算有效课堂状态源**（课间不代表「老师此刻不开这个软件」，
 *   若当成有效就会挤掉检测型触发）；
 * - 在上课但科目为空（自习 / 空节 / 科目认不出）→ 不足以支撑按科目触发。
 *
 * @param st 课表状态
 * @returns 有效时返回 { phase, subject }；无效时返回 null
 */
export function scheduleFallbackOf(
  st: ScheduleState,
): { phase: ScheduleState['phase']; subject: SubjectKey | null } | null {
  if (!st.enabled || st.phase === 'disconnected') return null;
  if (st.phase !== 'on-class') return null;
  const subject = currentSubjectOf(st);
  if (!subject) return null;
  return { phase: st.phase, subject };
}

/**
 * 造一个「读课表服务当前快照 → 兜底值」的读取器，供 `main.ts` 直接挂给 ActiveModeService。
 *
 * ## 为什么要有这个工厂（V1.0.0-alpha 审查查出的工程质量债）
 *
 * 原来 `main.ts` 里是就地写的一段箭头函数，测试只能对它做**源码正则**
 * （`assert.match(src, /scheduleFallbackOf\(/)`）。这种做法挡不住「代码在、结果丢」：
 * 把 `return scheduleFallbackOf(st)` 改成 `void scheduleFallbackOf(st); return null;`、
 * 或把返回值换成硬编码，正则照样匹配、测试照样全绿 —— 与上一轮「注释对、代码错」
 * 是同一类漏洞。
 *
 * 抽成工厂后，测试可以拿一个假的 schedule 对象（只实现 `getState`）直接调用它，
 * **断言返回值**。这样「接线是否真的生效」才被真正覆盖。
 */
export function makeScheduleFallback(
  schedule: { getState: () => ScheduleState },
): () => { phase: ScheduleState['phase']; subject: SubjectKey | null } | null {
  return () => scheduleFallbackOf(schedule.getState());
}
