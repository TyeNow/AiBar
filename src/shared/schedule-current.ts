/**
 * 「当前正在上哪一节 / 什么科目」的唯一判定口径（shared 层）。
 *
 * ## 为什么提到 shared
 *
 * 原本这个逻辑住在 `src/main/schedule-fallback.ts`，只有主进程用。
 * 但渲染层有**三处**各自写着「按 currentIndex 找当前节」，
 * 三处口径还不一样 —— 结果是：
 *  - 设置页课表摘要显示「现在第 1 节 · 语文」，而实际在上数学；
 *  - 课堂纪要每行的学科标签错，导出后交给学生就是错的；
 *  - 悬浮球的「文科听声」按错误科目判定，数学课上听成语文。
 *
 * 修法不是「把三处各改对」，而是**让它们共用一份实现**——
 * 与 `schedule-fallback.ts` 文件头写的那条纪律一致：
 * 取当前科目的逻辑只能有一份实现，主进程与渲染层共同 require，谁也跑不掉。
 *
 * ## 关键语义：`currentIndex` 是「第几节课」，不是数组下标
 *
 * `ScheduleState.currentIndex` 取自课节自身的节次号（`ScheduleLesson.index`）：
 * ```ts
 * currentIndex = list[i].index || i + 1;
 * ```
 * ClassIsland 的节次号**可以跳号**（缺考、取消的节次，如 1、2、5），
 * 于是 `today[currentIndex - 1]` 未必是它在 `today` 数组里的位置。
 *
 * 实测两种错法：
 *  - 节次号跳号 1/2/5，正在上物理 → `today[4]` 是 undefined → 取到 null；
 *  - 节次号整体偏移（today.index = 2/3/4），正在上数学 → `today[1]` → **取到物理**（完全错误的科目）。
 *
 * 权威口径是 `states`：它与 `today` **同序同长**（同一个 list map 出来），
 * 值 `'current'` 正是「正在上的那一节」。直接按状态找，不需要任何索引换算。
 */
import type { ScheduleState, SubjectKey } from './types';

/** 一节课在 `today` 里的最小形状（避免整份 ScheduleState 到处传） */
export interface ScheduleTodayEntry {
  index?: number;
  subject?: SubjectKey | null;
}

/** 当前节次的最小形状 */
export interface ScheduleCurrentSlice {
  states?: readonly string[];
  today?: readonly ScheduleTodayEntry[];
  currentIndex?: number;
}

/**
 * 从课表状态里取「当前正在上的那一节的科目」。
 *
 * @returns 当前科目的 SubjectKey；当前没有正在上的节次时返回 null
 */
export function currentSubjectOf(st: ScheduleCurrentSlice | ScheduleState | null | undefined): SubjectKey | null {
  if (!st) return null;
  const states = st.states ?? [];
  const today = st.today ?? [];

  /**
   * `states` 与 `today` 长度不一致 = 脏数据，此时 `states` 不可信
   * （states 是按 today 的下标一一对应的，多一个少一个就整体错位）。
   * 这时**先**退回按节次号找，而不是先信 states。
   *
   * （原实现顺序反了：先查 states 再判长度，于是脏数据下仍会按错位的 states 取值，
   *   与它自己注释里写的「states 不可信时退回按节次号找」自相矛盾。这里把顺序改正。）
   */
  if (states.length !== today.length) {
    const ci = st.currentIndex ?? 0;
    if (ci > 0) {
      const byIndex = today.find((l) => l.index === ci);
      if (byIndex) return byIndex.subject ?? null;
      const byPos = today[ci - 1];
      if (byPos) return byPos.subject ?? null;
    }
    return null;
  }

  const slotIdx = states.findIndex((x) => x === 'current');
  if (slotIdx >= 0) {
    const hit = today[slotIdx];
    if (hit) return hit.subject ?? null;
  }

  /**
   * `states` 里没有 'current' ⇒ **此刻没有正在上的节次**，返回 null。
   *
   * ⚠️ 这里绝不能再去用 `currentIndex` 找 —— `currentIndex` 是「课表里第几节课」，
   * 它在课间/放学时依然保留着上一节课的值（`schedule-service.ts` 只在
   * `currentIndex > 0` 时用它推 phase，不会在课上结束时清零）。
   * 所以「states 没有 current」却用 currentIndex 去找，会得到**上一节课的科目**。
   */
  return null;
}

/**
 * 当前节次本身（要显示「现在第 N 节 · 科目」时用）。
 *
 * 与 `currentSubjectOf` 同源：**先按 states 找**，
 * 找不到（课间 / 放学 / 脏数据）才按节次号兜底。
 *
 * @returns 当前节次；没有则 null
 */
export function currentLessonOf<T extends ScheduleTodayEntry>(
  st: {
    states?: readonly string[];
    today?: readonly T[];
    currentIndex?: number;
  } | null
  | undefined,
): T | null {
  if (!st) return null;
  const states = st.states ?? [];
  const today = st.today ?? [];

  // 与 currentSubjectOf 同一条纪律：states 长度对不上（脏数据）时先信节次号
  if (states.length !== today.length) {
    return byLessonIndex(today, st.currentIndex ?? 0);
  }

  const slotIdx = states.findIndex((x) => x === 'current');
  if (slotIdx >= 0) {
    const hit = today[slotIdx];
    if (hit) return hit;
  }
  return null;
}

/** 按节次号找当前节（脏数据兜底用）：先按 index 精确匹配，再按下标 */
function byLessonIndex<T extends ScheduleTodayEntry>(today: readonly T[], currentIndex: number): T | null {
  if (currentIndex <= 0) return null;
  const byIndex = today.find((l) => l.index === currentIndex);
  if (byIndex) return byIndex;
  const byPos = today[currentIndex - 1];
  return byPos ?? null;
}
