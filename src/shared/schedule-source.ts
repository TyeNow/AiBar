/**
 * 「课表来源」的唯一判定口径（shared 层，主进程与设置页共用一份）。
 *
 * 为什么单独一个文件：`scheduleSource` 的默认值必须是 `imported`，而且
 * 「老配置里根本没有这个字段」这件事必须被当成**正常情况**处理，不能报错、
 * 更不能因为升级就改变老用户的行为。这条判定只有一处实现，就不会两边口径分裂。
 *
 * 规则（只有两条，别加第三条）：
 * - 字段值恰好是 `'classisland'` → 用 ClassIsland 实时重读；
 * - 其余一切（undefined / null / 拼错的字符串 / 老配置没有这个键）→ `imported`（导入快照）。
 */
import type { ScheduleSource } from './types';

/** 默认来源：导入快照（老用户的行为，升级后不变） */
export const DEFAULT_SCHEDULE_SOURCE: ScheduleSource = 'imported';

/** 实时来源：每次重算都重读 ClassIsland 档案 */
export const CLASSISLAND_SCHEDULE_SOURCE: ScheduleSource = 'classisland';

/** 合法来源清单（设置页下拉与脏值兜底共用） */
export const SCHEDULE_SOURCES: readonly ScheduleSource[] = ['imported', 'classisland'];

/**
 * 把任意来源值收敛成合法来源。
 *
 * 认不出来的（尤其是老配置里的 `undefined`）一律回落 `imported`——
 * 「读不到这个设置」绝不等于「读实时课表」。
 */
export function resolveScheduleSource(raw: unknown): ScheduleSource {
  return raw === CLASSISLAND_SCHEDULE_SOURCE ? CLASSISLAND_SCHEDULE_SOURCE : DEFAULT_SCHEDULE_SOURCE;
}
