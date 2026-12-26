/**
 * 随机点名（B1 行为契约）—— 纯函数，不读时钟、不读全局随机源之外的任何环境。
 *
 * 契约要点（docs/V1.8-设计-接口与实现.md §4.4 B1，已冻结）：
 * 1. 一轮内不重复：`calledIds` 里的 id 不再进入候选池；
 * 2. 一轮点完返回 `null`（**不是空字符串**），由 UI 提示「本轮已点完，是否重开一轮」；
 * 3. `calledIds` 里的 stale id（已不在当前名单里的）由本层**自然吸收**，无需主动清理；
 * 4. 随机源可注入（`rng`），便于单测确定化；缺省 `Math.random`。
 */
import type { Student } from './types';

/** 抽签可选参数 */
export interface PickRandomOptions {
  /** 是否排除本轮已点到的学生，默认 true */
  excludeCalled?: boolean;
  /** 随机源，返回 [0,1)；缺省 Math.random（单测注入以保证确定化） */
  rng?: () => number;
}

/**
 * 计算候选池：当前名单内、且（可选）不在本轮已点列表内的学生。
 * stale id（calledIds 里有但名单里没有）在 `has` 判定时自然失效，不需要额外清理。
 */
export function candidateStudents(
  students: Student[],
  calledIds: string[] = [],
  excludeCalled = true,
): Student[] {
  const list = Array.isArray(students) ? students : [];
  if (!excludeCalled) return list.slice();
  const called = new Set(Array.isArray(calledIds) ? calledIds : []);
  return list.filter((s) => s && typeof s.id === 'string' && !called.has(s.id));
}

/**
 * 随机抽一名学生。
 *
 * @returns 抽中的学生；候选池为空（名单为空 / 本轮已点完）时返回 `null`
 */
export function pickRandomStudent(
  students: Student[],
  calledIds: string[] = [],
  opts: PickRandomOptions = {},
): Student | null {
  const pool = candidateStudents(students, calledIds, opts.excludeCalled ?? true);
  if (pool.length === 0) return null;
  if (pool.length === 1) return pool[0];
  const raw = (opts.rng ?? Math.random)();
  // 防御：注入的随机源返回 NaN / 越界时退化为取首元素，而不是抽出 undefined
  const t = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0;
  const idx = Math.min(pool.length - 1, Math.floor(t * pool.length));
  return pool[idx];
}

/** 本轮是否已点完（无可抽候选人） */
export function isRoundComplete(students: Student[], calledIds: string[] = []): boolean {
  return candidateStudents(students, calledIds, true).length === 0;
}
