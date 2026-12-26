/**
 * 抢答计时（B2 行为契约）—— 纯函数，不读时钟（时间显式入参）。
 *
 * 契约要点（docs/V1.8-设计-接口与实现.md §4.4 B2，已冻结）：
 * 1. `running === false`（未开始 / 已停止）时 `buzz` **忽略**，不写 results；
 * 2. 同名重复 `buzz` **忽略**，保留首次 `ms`（老师手快双击是最常见误触）；
 * 3. 同毫秒多人 → 名次按 `buzz` **调用顺序**（results 数组顺序）决定，tie-break 固定；
 * 4. `startDrill` 在 `running === true` 时**幂等**，不重置 `startedAt`；
 * 5. `stopDrill` 保留 `results` 与 `startedAt`；`resetDrill` 全清；
 * 6. `name` 为空 → 自动命名「N 号举手」（N = 当前 results 长度 + 1）。
 */

/** 一次举手成绩 */
export interface DrillResult {
  id: string;
  name: string;
  /** 从开始到举手的毫秒数 */
  ms: number;
}

/** 抢答轮次状态 */
export interface DrillState {
  running: boolean;
  startedAt: number | null;
  results: DrillResult[];
}

/** 空轮次 */
export const EMPTY_DRILL: DrillState = { running: false, startedAt: null, results: [] };

/** 自动命名前缀（name 为空时使用，形如「1 号举手」） */
export const AUTO_NAME_SUFFIX = ' 号举手';

/** 生成自动名：N = 当前 results 长度 + 1 */
export function autoDrillName(resultCount: number): string {
  return `${resultCount + 1}${AUTO_NAME_SUFFIX}`;
}

/** 规范化姓名：去空白；空串走自动命名 */
export function normalizeDrillName(name: string | undefined, resultCount: number): string {
  const trimmed = (name ?? '').trim();
  return trimmed === '' ? autoDrillName(resultCount) : trimmed;
}

/**
 * 开始一轮。已在跑 → 返回**原对象**（幂等，不重置 startedAt）。
 * 未开始（含已停止）→ 从 nowTs 起算，清空上一轮成绩。
 */
export function startDrillState(state: DrillState, nowTs: number): DrillState {
  if (state.running && state.startedAt !== null) return state;
  return { running: true, startedAt: nowTs, results: [] };
}

/**
 * 记一次举手。
 * @returns 新状态；被忽略时返回**原对象**（调用方可用 `===` 判断「这次 buzz 无效」）
 */
export function buzzState(state: DrillState, name: string | undefined, nowTs: number, id: string): DrillState {
  if (!state.running || state.startedAt === null) return state; // 未开始 / 已停止：忽略
  const who = normalizeDrillName(name, state.results.length);
  if (state.results.some((r) => r.name === who)) return state; // 同名重复：忽略，保留首次 ms
  const ms = Math.max(0, nowTs - state.startedAt);
  return { ...state, results: [...state.results, { id, name: who, ms }] };
}

/** 停止：保留 results 与 startedAt（要给学生看成绩与总时长） */
export function stopDrillState(state: DrillState): DrillState {
  if (!state.running) return state;
  return { ...state, running: false };
}

/** 重置：全清 */
export function resetDrillState(): DrillState {
  return { running: false, startedAt: null, results: [] };
}

/** 带名次的结果（按 ms 升序；同 ms 按举手顺序，即 results 原顺序——tie-break 固定） */
export interface RankedDrillResult extends DrillResult {
  rank: number;
}

/** 排名：升序稳定排序（Array.prototype.sort 在 V8 中稳定，且同 ms 时比较器返回 0 保持原顺序） */
export function rankResults(results: DrillResult[]): RankedDrillResult[] {
  return results
    .map((r, i) => ({ ...r, __i: i }))
    .sort((a, b) => (a.ms === b.ms ? a.__i - b.__i : a.ms - b.ms))
    .map((r, i) => ({ id: r.id, name: r.name, ms: r.ms, rank: i + 1 }));
}

/** 本轮已进行毫秒数（未开始返回 0） */
export function drillElapsedMs(state: DrillState, nowTs: number): number {
  if (state.startedAt === null) return 0;
  return Math.max(0, nowTs - state.startedAt);
}
