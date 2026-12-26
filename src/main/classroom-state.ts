/**
 * classroom-state.ts（fix4）——按 ClassIsland **官方开发文档**收口课堂状态口径。
 *
 * ## 为什么不继续自己猜
 *
 * 老师原话：「课前没有弹出协议，请认真读取 classisland 开发文档」「你的上下课逻辑混乱」。
 * 查证到的官方契约（都是公开文档，不是推测）：
 *
 * - `LessonsService` / `IPublicLessonsService`
 *   https://docs-v1.classisland.tech/dev/lessons-service.html
 *   https://api.docs.classisland.tech/api/ClassIsland.Shared.IPC.Abstractions.Services.IPublicLessonsService.html
 *   → `CurrentState: TimeState`、`CurrentSubject`、`NextClassSubject`、
 *     `NextClassTimeLayoutItem`、`OnClassLeftTime`（距上课剩余时间）、
 *     `IsClassPlanEnabled` / `IsClassPlanLoaded`、`IsLessonConfirmed`。
 *   外部进程经 `ClassIsland.IPC.v2.Server` 命名管道（dotnetCampus.Ipc）读这些属性。
 * - `TimeState` 枚举
 *   https://api.docs.classisland.tech/api/ClassIsland.Shared.Enums.TimeState.html
 *   → None=0 / OnClass=1 / PrepareOnClass=2 / Breaking=3 / AfterSchool=4。
 * - `TimeLayoutItem`
 *   https://api.docs.classisland.tech/api/ClassIsland.Shared.Models.Profile.TimeLayoutItem.html
 *   → `TimeType: 0 上课 / 1 课间 / 2 分割线 / 3 行动`，`BreakName` / `BreakNameText` 是**官方课间名称**。
 *
 * fix3 之前把「课间」靠 `subjectName` 关键词猜（「午休」「大课间」…），是无奈之举：
 * 档案里真正的权威判据是 `TimeType === 1`，名称在 `BreakNameText`。
 * 本模块把这两条官方判据收在一处，供 `preclass-from-schedule.ts` 与 `ipc.ts` 共同引用，
 * 避免「一个地方按关键词、另一个地方按 currentIndex」继续打架。
 *
 * ## 纪律
 *
 * - 纯函数、不读盘、不碰 electron，可在 Node 里直接单测；
 * - 只做**判定与映射**，不新建第二套调度器（PreclassScheduler 那套死码不再复制）；
 * - 所有调用点都真实接线，见 `tests/fix4-classroom-state.test.mjs`。
 */
import type { ClassIslandPhase } from '../shared/types';

/** 官方 `TimeState` 枚举值（ClassIsland.Shared.Enums.TimeState） */
export const CI_TIME_STATE = {
  None: 0,
  OnClass: 1,
  PrepareOnClass: 2,
  Breaking: 3,
  AfterSchool: 4,
} as const;

/** 官方 `TimeLayoutItem.TimeType` 取值 */
export const CI_TIME_TYPE = {
  Class: 0,
  Breaking: 1,
  Divider: 2,
  Action: 3,
} as const;

/** 官方枚举名（有些档案版本把 TimeType 序列化成字符串） */
const BREAK_TYPE_WORDS = /^(break|breaking|rest|课间|休息)$/i;

/** 官方 `BreakNameText` / 常见课间名称兜底（仅在没有 TimeType 时才用） */
const BREAK_NAME_WORDS = /课间|大课间|休息|午休|眼保健操|广播操|课间操|课外活动/i;

export interface OfficialBreakInput {
  /** `TimeLayoutItem.TimeType`；未知传 null */
  timeType?: number | string | null;
  /** `IPublicLessonsService.CurrentState`；未知传 null */
  timeState?: number | string | null;
  /** `TimeLayoutItem.BreakNameText`（官方课间名称） */
  breakName?: string | null;
  /** 导入课表后的 `subjectName`（老档案没有 TimeType 时的兜底） */
  subjectName?: string | null;
}

/**
 * 这一节/这一刻是不是「休息」而不是正课。
 *
 * 判定优先级严格按官方字段的可信度：
 *  ① `TimeType === 1`（课间）或 `TimeState === Breaking` → 铁证，直接判休息；
 *  ② `TimeType === 0` 且没有其它休息证据 → **铁证是正课**，不再被名称误伤；
 *  ③ 只有官方 `BreakName` 非空 → 判休息；
 *  ④ 以上都没有（老档案 / 手工课表）→ 退回 `subjectName` 关键词。
 *
 * 关键：② 不能漏。fix3 的纯关键词实现会把「班会」「自习」误判（它们 subject 为 null），
 * 也会把名字里带「课间」二字的自定义正课误判；有 TimeType 时以官方类型为准。
 */
export function isOfficialBreak(input: OfficialBreakInput | null | undefined): boolean {
  if (!input) return false;
  const type = normalizeType(input.timeType);
  const state = normalizeType(input.timeState);

  if (state === CI_TIME_STATE.Breaking) return true;
  if (type === CI_TIME_TYPE.Breaking) return true;
  if (type === CI_TIME_TYPE.Class && state !== CI_TIME_STATE.PrepareOnClass) return false;

  const breakName = typeof input.breakName === 'string' ? input.breakName.trim() : '';
  if (breakName) return true;

  const name = typeof input.subjectName === 'string' ? input.subjectName.trim() : '';
  return BREAK_NAME_WORDS.test(name);
}

/** 数字 / 数字串 / 官方英文枚举名 → 数字；认不出返回 null */
function normalizeType(v: number | string | null | undefined): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  if (BREAK_TYPE_WORDS.test(s)) return CI_TIME_TYPE.Breaking;
  if (/^(class|lesson|onclass|上课|课程)$/i.test(s)) return CI_TIME_TYPE.Class;
  if (/^(divider|split|分割|分隔)$/i.test(s)) return CI_TIME_TYPE.Divider;
  if (/^(action|行动)$/i.test(s)) return CI_TIME_TYPE.Action;
  if (/^(breaking|afterschool|none|prepareonclass)$/i.test(s)) {
    const map: Record<string, number> = {
      breaking: CI_TIME_STATE.Breaking,
      afterschool: CI_TIME_STATE.AfterSchool,
      none: CI_TIME_STATE.None,
      prepareonclass: CI_TIME_STATE.PrepareOnClass,
      onclass: CI_TIME_STATE.OnClass,
    };
    return map[s.toLowerCase()] ?? null;
  }
  return null;
}

/** 官方 `TimeState` → 本工程的 phase（唯一映射表） */
export function mapTimeStateToPhase(state: number | string | null | undefined): ClassIslandPhase | null {
  const n = normalizeType(state);
  switch (n) {
    case CI_TIME_STATE.OnClass:
      return 'on-class';
    case CI_TIME_STATE.Breaking:
    case CI_TIME_STATE.PrepareOnClass:
      return 'breaking';
    case CI_TIME_STATE.AfterSchool:
      return 'after-school';
    case CI_TIME_STATE.None:
      return 'disconnected';
    default:
      return null;
  }
}

/** 统一相位判定的输入 */
export interface UnifiedPhaseInput {
  /** ClassIsland 本体上报的相位（便携版常为 disconnected，不代表没课） */
  classIslandPhase?: ClassIslandPhase | null;
  /** 官方 TimeState（若通过 IPC / 档案拿到） */
  timeState?: number | string | null;
  /** 课表引擎按今日课表算出的相位 */
  schedulePhase?: ClassIslandPhase | null;
  /** 当前是否落在官方 TimeType=1 的课间区间内 */
  inOfficialBreak?: boolean;
  /** 屏幕检测判定的相位（最低优先级） */
  detectorPhase?: ClassIslandPhase | null;
}

export interface UnifiedPhase {
  phase: ClassIslandPhase;
  /** 依据来源，诊断面板原样展示，便于老师看出「为什么显示上课/课间」 */
  source: 'time-state' | 'official-break' | 'classisland' | 'schedule' | 'detector' | 'fallback';
}

/**
 * **上下课相位的单一真源**。
 *
 * 修的是「上下课逻辑混乱」：fix3 里 `main.ts` 三条广播各带一份 phase，
 * 许可链路用 `classisland.getStatus().phase`（便携版恒 disconnected）、
 * 界面用课表 phase、主动模式用 effectivePhase，于是「上课 / 课间 / 未连接」能同时出现。
 *
 * 优先级：官方 TimeState > 官方课间区间 > ClassIsland 本体（**仅当它不是 disconnected**）
 * > 课表引擎 > 屏幕检测。便携版 `disconnected` 不再抢在课表前面。
 */
export function resolveUnifiedPhase(input: UnifiedPhaseInput): UnifiedPhase {
  const mapped = mapTimeStateToPhase(input.timeState);
  if (mapped) return { phase: mapped, source: 'time-state' };
  if (input.inOfficialBreak) return { phase: 'breaking', source: 'official-break' };

  const ci = input.classIslandPhase;
  if (ci && ci !== 'disconnected') return { phase: ci, source: 'classisland' };

  const sp = input.schedulePhase;
  if (sp && sp !== 'disconnected') return { phase: sp, source: 'schedule' };

  const dp = input.detectorPhase;
  if (dp && dp !== 'disconnected') return { phase: dp, source: 'detector' };

  return { phase: 'breaking', source: 'fallback' };
}

/**
 * 设置页「连接状态」的**不矛盾**措辞。
 *
 * 老师原话：「classisland 在设置页面一直显示『未连接』但下文一直显示已经连接」。
 * 根因是两处说的根本不是同一件事：上方是「程序进程在不在」，下方是「课表档案读没读到」。
 * 这里把它们合成一句人话，任何一处都不再单独声称「已连接 / 未连接」。
 */
export function classroomConnectionLabel(input: {
  programRunning: boolean;
  scheduleLoaded: boolean;
}): { connected: boolean; title: string; detail: string } {
  const { programRunning, scheduleLoaded } = input;
  if (programRunning && scheduleLoaded) {
    return {
      connected: true,
      title: 'ClassIsland 程序正在运行，课表档案已读取',
      detail: '课表与上下课时间以课表档案为准。',
    };
  }
  if (!programRunning && scheduleLoaded) {
    return {
      connected: true,
      title: '课表档案已读取（未检测到 ClassIsland 程序）',
      detail: '便携版 / 绿色版常检测不到进程，属正常现象；课表、课前提醒、上下课判定照常可用。',
    };
  }
  if (programRunning && !scheduleLoaded) {
    return {
      connected: false,
      title: 'ClassIsland 程序正在运行，但还没读到课表档案',
      detail: '请在下方「ClassIsland 目录」里手动指定便携版的目录，或点「一键导入课表」。',
    };
  }
  return {
    connected: false,
    title: '未检测到 ClassIsland 程序，也未读到课表档案',
    detail: '可手动指定 ClassIsland 目录；不装 ClassIsland 也能用截图提问与手动图解。',
  };
}
