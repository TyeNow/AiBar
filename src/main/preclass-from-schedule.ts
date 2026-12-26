/**
 * preclass-from-schedule.ts（fix3）——课前时间/科目的**课表兜底**与「休息节」识别。
 *
 * ## 修的是什么（用户原话）
 *
 * > 「【重大】课前没有弹出协议，课表读取成功但是显示没有找到？
 * >   然后你是否把 课间休息 定义为 上课了？请检查」
 *
 * 排查结论：`ipc.ts` 的 `readLessonStart()` 原来**只**走
 * `readTeachingTimePoints(store)` → `resolveClassStart(points)`，那是从 ClassIsland
 * 档案里抽「作息时间点」的独立路径。老师「一键导入课表」成功，写进的是
 * `settings.schedule.lessons`，**跟这条档案时间点路径毫无关系**。于是会出现：
 * 今日课表已经有课、界面也显示得出来，但档案时间点读不到 → `minutesToClassStart = null`
 * → `shouldAskLessonConsent` 的课前分支整段跳过 → 课前永远不弹协议。
 *
 * 另外课前那一刻 `classisland.getStatus().subject` 通常还是 `null` / 上一节的科目，
 * 课前分支又要求 `subject` 必须是九门主科，第二道闸也把弹窗挡死了。
 *
 * ## 本文件提供的两件东西
 *
 * 1. `deriveNextLessonFromState(state, now)`：从**已经在用的今日课表**推导
 *    「距下一节还有几分钟 / 下一节什么科目 / 第几节」，跳过休息类节次。
 *    它不读盘、不碰 electron，纯函数可在 Node 里单测。
 * 2. `isBreakLesson(lesson)`：识别 ClassIsland 有时会把「课间 / 午休 / 大课间」
 *    也排成一节带起止时间的节次。`schedule-service` 的 phase 计算里只要
 *    `currentIndex > 0` 就判 `on-class`，这类伪节次会让「课间」被显示成「上课」。
 *
 * ## 纪律
 *
 * - 只 import 类型，不 import ScheduleService 实例，不读全局状态；
 * - 所有时间都是本地时区，与 `dayKey` / `resolveClassStart` 的口径一致；
 * - 名字缺失时不猜：只有 `subjectName` 明确含休息关键词才算休息节，
 *   绝不因为 `subject === null` 就把「自习 / 班会」误判成休息。
 */
import type { ScheduleLesson, ScheduleState, SubjectKey } from '../shared/types';
import { isOfficialBreak } from './classroom-state';

/**
 * fix4：休息节判定改为**调用官方判据**，不再在这里自己维护关键词表。
 * 官方 `TimeLayoutItem.TimeType = 1` 与 `BreakNameText` 是权威依据，
 * 见 `classroom-state.ts` 顶部列出的 ClassIsland 开发文档。
 */

/**
 * 这一节是不是「休息」而不是正课。
 *
 * 为什么只看 `subjectName`：ClassIsland 把「自习 / 班会 / 通用技术」也导出成
 * `subject: null`，但那些是真实节次，课前该照常提醒、也该照常算「上课」。
 * 用 `subject === null` 判休息会把它们全误伤。
 */
export function isBreakLesson(
  lesson:
    | Pick<ScheduleLesson, 'subject' | 'subjectName' | 'timeType' | 'breakName'>
    | null
    | undefined,
): boolean {
  if (!lesson) return false;
  return isOfficialBreak({
    timeType: lesson.timeType ?? null,
    breakName: lesson.breakName ?? null,
    subjectName: lesson.subjectName ?? null,
  });
}

/** 从课表推导出的「下一节」信息（与 ipc.ts 的 readLessonStart 返回形状对齐 + subject） */
export interface NextLessonFromSchedule {
  /** 距下一节上课还有几分钟；今天没有下一节为 null */
  minutesToClassStart: number | null;
  /** 下一节的科目（null = 自习 / 非主科 / 读不到） */
  subject: SubjectKey | null;
  /** 下一节的节次（1 起）；读不到为 0 */
  lessonIndex: number;
}

/** "HH:mm" → 当天的分钟数；非法返回 null */
function minutesOfHm(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h > 23 || min > 59) return null;
  return h * 60 + min;
}

/**
 * 从今日课表状态推导「下一节」。
 *
 * 为什么自己按 `start` 重算而不用 `state.minutesToNext`：
 * `compute()` 里 `minutesToNext` 用的是「下一节 start − 下一节时间轴上的 now」，
 * 在跨零点 / 夜课投影下可能为负或失真；而课前判定只关心「现在到下一节 start
 * 还有几分钟」，用挂钟时间直接减最不容易出错。
 *
 * 休息节会被跳过：否则课前 2 分钟可能算出「下一节是课间」，弹出一个没有科目的协议。
 *
 * @param state 今日课表快照（`schedule.getState()` 的返回值；脏值安全）
 * @param now 当前时刻（可注入，单测用）
 */
export function deriveNextLessonFromState(
  state: ScheduleState | null | undefined,
  now: Date = new Date(),
): NextLessonFromSchedule {
  const empty: NextLessonFromSchedule = {
    minutesToClassStart: null,
    subject: null,
    lessonIndex: 0,
  };
  if (!state || !Array.isArray(state.today) || state.today.length === 0) return empty;

  const nowMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  let best: { startMin: number; lesson: ScheduleLesson } | null = null;

  for (const lesson of state.today) {
    if (!lesson || isBreakLesson(lesson)) continue;
    const startMin = minutesOfHm(lesson.start);
    if (startMin === null || startMin <= nowMin) continue; // 只看还没开始的正课
    if (!best || startMin < best.startMin) best = { startMin, lesson };
  }

  if (!best) return empty;
  const idx = Number(best.lesson.index);
  return {
    minutesToClassStart: Math.max(1, Math.ceil(best.startMin - nowMin)),
    subject: best.lesson.subject ?? null,
    lessonIndex: Number.isFinite(idx) && idx > 0 ? Math.floor(idx) : 0,
  };
}

/**
 * `state.phase` 的课间修正：当前正在讲的那一节如果是休息节，相位应报「课间」。
 *
 * 不改动 `currentIndex`（第几节的显示仍按课表），只修正对外的 phase，
 * 避免牵动进度条 / 今日课表高亮等一大片既有行为。
 *
 * @returns 修正后的 phase；无需修正时原样返回
 */
export function correctBreakPhase<T>(state: T): T {
  const s = state as unknown as ScheduleState | null;
  if (!s || s.phase !== 'on-class' || !Array.isArray(s.today)) return state;
  const current = s.today.find((l) => Number(l?.index) === Number(s.currentIndex));
  if (!isBreakLesson(current)) return state;
  return { ...(state as unknown as object), phase: 'breaking' } as T;
}
