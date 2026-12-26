/**
 * 课表时间的**唯一真源**（V1.8.5）。
 *
 * 为什么要抽出来：之前主进程（schedule-service）与渲染层（SchedulePanel）各有一套
 * 时间解析与合法性判断，两套口径会互相打架：
 * - 主进程 parseHm 拒绝 "24:00"，渲染层 toMinutes 却算出 1440；
 * - 渲染层把「结束早于开始」一律判成错误 → 合法的跨夜课（23:30→00:10）被误报成填写有误；
 * - 主进程则把「结束早于开始」一律当跨零点 → 把**填反**的 10:00→09:00 撑成一节
 *   23 小时的课，于是从早上 7 点起就一直判「正在上课」，悬浮球整夜静音。
 *
 * 抽到 shared 之后两边用同一套规则，上面这些冲突自然消失。
 */

/** 一天的分钟数 */
export const MINUTES_PER_DAY = 1440;

/**
 * 「夜课」的判定窗口：只有**深夜开始 + 次日凌晨结束**才算是跨零点的课。
 * 结束时刻早于开始时刻时，只有落在这个窗口里才按跨零点解释；
 * 否则（例如 10:00→09:00）就是时间填反了，属于无效录入。
 */
export const NIGHT_START_MIN = 20 * 60; // 20:00 起算
export const NIGHT_END_MAX_MIN = 6 * 60; // 到 06:00 止

/**
 * "HH:mm" → 自零点起的分钟数；非法返回 null。
 * 接受 "24:00"（= 1440，课表里表示「到午夜」）；"24:30" 这类不合法。
 */
export function parseLessonHm(hm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hm ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
  if (min < 0 || min > 59) return null;
  if (h < 0) return null;
  if (h === 24) return min === 0 ? MINUTES_PER_DAY : null;
  if (h > 24) return null;
  return h * 60 + min;
}

/**
 * 该节是否跨零点（结束时刻数值早于开始时刻，如 23:30–00:10 → 1410 / 10）。
 * 只认「深夜开始 + 凌晨结束」，避免把填反的时间当成夜课。
 */
export function isCrossMidnight(startMin: number, endMin: number): boolean {
  if (endMin >= startMin) return false;
  return startMin >= NIGHT_START_MIN && endMin <= NIGHT_END_MAX_MIN;
}

/**
 * 该节的时长（分钟）。
 * 跨零点的节 = 1440 - start + end；普通节 = end - start。
 * 注意：这里**不**对「很长的课」设上限——超长的节是用户自己填的，尊重用户；
 * 真正要拦的是「结束早于开始」这种填反（由 isValidLessonRange 判掉）。
 */
export function lessonDurationMinutes(startMin: number, endMin: number): number {
  return isCrossMidnight(startMin, endMin)
    ? MINUTES_PER_DAY - startMin + endMin
    : endMin - startMin;
}

/**
 * 一节课的时间范围是否有效。
 * ① 起止都能解析；② 结束早于开始时，必须是合法的夜课，否则算「填反了」。
 */
export function isValidLessonRange(startHm: string, endHm: string): boolean {
  const s = parseLessonHm(startHm);
  const e = parseLessonHm(endHm);
  if (s == null || e == null) return false;
  if (e >= s) return true;
  return isCrossMidnight(s, e);
}

/** 把结束时刻展平到「开始时刻之后」的连续时间轴上：跨零点的节等价于 end + 1440 */
export function lessonEndOnAxis(startMin: number, endMin: number): number {
  return isCrossMidnight(startMin, endMin) ? endMin + MINUTES_PER_DAY : endMin;
}
