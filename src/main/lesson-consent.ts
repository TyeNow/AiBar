/**
 * 本节课许可协议：**纯逻辑层**——「该不该弹 / 按节次指纹记忆 / 迟到答复校验 / 决策落账」。
 *
 * 为什么要单独一层：这三条规则全是产品口径，一旦写歪就是把老师的东西动了还没告知
 * （理科会截屏识题、文科会读写老师打开的 PPT）。所以：
 * - 本文件**不 import electron / fs**，可以被 `tests/lesson-consent-gate.test.mjs` 直接指着跑；
 * - 所有外部副作用（落盘、开窗、触发主动模式重算）都从 `LessonConsentGateDeps` 注入，
 *   逻辑本身只做纯推导，同一输入必得同一输出。
 *
 * 产品口径（逐条对应实现）：
 * 1. 触发时机：**距离本节课下课还有 `LEAD_MINUTES`（2）分钟时**才弹，不再「上课就弹」。
 *    「下课时间」一律由 ClassIsland 的作息时间点反推（见 `resolveClassEnd`），
 *    本文件不内置任何固定作息——不猜、不兜底成默认值。
 * 2. 只对九门主课：九科之外（体育/信息/美术/自习/班会）一律不弹；见 `isPrimarySubject`。
 * 3. 每科每天只弹一次（上午下午都有数学，只有上午弹）；见 `isAskedToday` / `markAsked`。
 * 4. 设置里关掉主动模式则不弹；见 `shouldAskLessonConsent` 的第一条判定。
 * 5. 「本次不用」/ 关闭 = 本节课不激活，且**本节课不再弹**：按「日期 + 节次」记指纹，
 *    见 `lateLessons` / `declinedLessons`（两者都随跨天整份清零，不依赖定时器）。
 * 6. 迟到进入：本节次**首次**被观测到时就已临近下课（或已下课）→ 本节课全程不弹
 *    （按「已关闭」处理）；见 `evaluate` 里的 `firstSeen` 判定。
 * 7. 老师正忙（别的功能窗抢着焦点）→ **不抢焦点**，把弹窗排队，等空闲再弹；
 *    见 `setBusyReader` 与 `queued`。
 * 8. 点「确认」= 本节课激活主动模式：`markGranted` + `onGranted`（主进程据此重算主动模式）。
 * 9. 同一「日期 + 科目」问过就记下来并落盘，重启后当天不再弹；见 `markAsked` 的注释。
 * 10. 弹窗**不自动关闭**、按钮**没有倒计时锁**（V1.8.6 裁决）：本文件只负责「弹不弹」，
 *     何时收窗由老师的答复唯一决定。
 */
import type {
  ClassIslandPhase,
  LessonConsentDecision,
  LessonConsentMemory,
  LessonConsentRequest,
  ScheduleTimePoint,
  Settings,
  SubjectKey,
} from '../shared/types';
// 日期键复用课表链路的 dayKey：本地时区 YYYY-MM-DD，全应用只有这一份口径
// （用 toISOString().slice(0,10) 是 UTC，在 UTC+8 的 00:00–08:00 之间会差一天）。
// 该模块不 import electron，可被 Node 单测直接 require。
import { dayKey } from './schedule-service';

/* ============================================================ */
/* 一、主课清单与展示名                                          */
/* ============================================================ */

/**
 * 九门主课 = 内部 `SubjectKey` 全集。
 *
 * 刻意**不用** `Object.keys(SUBJECT_LABELS)` 之类派生写法：这份清单是产品口径
 * （「只对九门主课弹」），写死成一等公民，改动时看得见 diff。
 */
export const PRIMARY_SUBJECTS: readonly SubjectKey[] = [
  'chinese',
  'math',
  'english',
  'physics',
  'chemistry',
  'biology',
  'politics',
  'history',
  'geography',
];

/** 学科中文名（弹窗 chip 用；主进程给，渲染层不查表） */
export const SUBJECT_LABELS: Record<SubjectKey, string> = {
  chinese: '语文',
  math: '数学',
  english: '英语',
  physics: '物理',
  chemistry: '化学',
  biology: '生物',
  politics: '政治',
  history: '历史',
  geography: '地理',
};

/**
 * 是否是九门主课之一（类型守卫）。
 *
 * 入参故意收 `unknown`：subject 来自 ClassIsland 的 HTTP 桥接 / 手动设置，脏值成本很高。
 * 认不出的值一律 false → 不弹（宁可漏弹一次，也不能对自习课弹「我会看你的屏幕」）。
 *
 * @param value 运行时任意值
 * @returns 命中的学科 key
 */
export function isPrimarySubject(value: unknown): value is SubjectKey {
  return typeof value === 'string' && (PRIMARY_SUBJECTS as readonly string[]).includes(value);
}

/**
 * 学科展示名；认不出时给「本学科」而不是空串（弹窗出现空白标签比不弹更让人困惑）。
 *
 * @param value 运行时任意值
 * @returns 中文展示名
 */
export function subjectLabelOf(value: unknown): string {
  return isPrimarySubject(value) ? SUBJECT_LABELS[value] : '本学科';
}

/* ============================================================ */
/* 二、按天记忆（「今天哪几科已问过」）                            */
/* ============================================================ */

/** 空记录（date 由调用方填今天的键） */
export function emptyConsentMemory(): LessonConsentMemory {
  return { date: '', asked: [], granted: [] };
}

/** 把任意读到的值收敛成合法学科数组（去重 + 剔除脏值） */
function normalizeSubjects(list: unknown): SubjectKey[] {
  if (!Array.isArray(list)) return [];
  const out: SubjectKey[] = [];
  for (const item of list) {
    if (isPrimarySubject(item) && !out.includes(item)) out.push(item);
  }
  return out;
}

/**
 * 规范化「今天已问过」记录：**跨天即整份作废**。
 *
 * 为什么在这里清零而不是开一个定时器在 0 点拨一下：应用可能整夜不退出（老师挂机），
 * 也可能凌晨才启动。把「日期对不上 = 昨天的记录不算」写进读取路径，就永远不需要依赖
 * 某个定时器准时触发——漏跑一次定时器不该导致第二天不弹协议（那是合规问题）。
 *
 * @param raw 磁盘上读到的值（可能缺失 / 脏）
 * @param today 今天的本地日期键
 * @returns 干净的记录（date 恒等于 today）
 */
export function normalizeConsentMemory(raw: unknown, today: string): LessonConsentMemory {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { date: today, asked: [], granted: [] };
  }
  const record = raw as Partial<LessonConsentMemory>;
  if (typeof record.date !== 'string' || record.date !== today) {
    return { date: today, asked: [], granted: [] };
  }
  return { date: today, asked: normalizeSubjects(record.asked), granted: normalizeSubjects(record.granted) };
}

/** 这一科今天问过没有（口径 3 / 8） */
export function isAskedToday(memory: unknown, today: string, subject: unknown): boolean {
  if (!isPrimarySubject(subject)) return false;
  return normalizeConsentMemory(memory, today).asked.includes(subject);
}

/**
 * 记「这一科今天问过了」。
 *
 * 时机很重要：**弹窗前就记**（见 `LessonConsentGate.evaluate`）。
 * 若等老师答完再记，老师在弹窗期间强杀进程 / 断电，重启后同一节课会再弹一次；
 * 而「先记后弹」的最坏结果只是这一节不激活（老师没答 = 没同意），方向是安全的那一侧。
 */
export function markAsked(
  memory: unknown,
  today: string,
  subject: unknown,
): LessonConsentMemory {
  const next = normalizeConsentMemory(memory, today);
  if (!isPrimarySubject(subject) || next.asked.includes(subject)) return next;
  return { ...next, asked: [...next.asked, subject] };
}

/** 记「这一科今天确认使用」（口径 6；只影响当天） */
export function markGranted(
  memory: unknown,
  today: string,
  subject: unknown,
): LessonConsentMemory {
  const next = normalizeConsentMemory(memory, today);
  if (!isPrimarySubject(subject)) return next;
  const granted = next.granted.includes(subject) ? next.granted : [...next.granted, subject];
  const asked = next.asked.includes(subject) ? next.asked : [...next.asked, subject];
  return { ...next, asked, granted };
}

/**
 * 本节课许可对主动模式的结论。
 *
 * - `null`      → 这一节没被问过（或不是主课）：**不改变**主动模式的原有判定；
 * - `'granted'` → 老师确认过：同样不改变（正常启用）；
 * - `'denied'`  → 问过但没确认（点了「本节课不用」/ 还没答）：本节**不启用**主动模式。
 *
 * 为什么「还没答」也算 denied：主动模式会读老师的 PPT，在老师点头之前一个字节都不该动。
 *
 * @param memory 已问过记录
 * @param today 今天的日期键
 * @param subject 当前科目
 * @returns 结论或 null
 */
export function consentVerdict(
  memory: unknown,
  today: string,
  subject: unknown,
): 'granted' | 'denied' | null {
  if (!isPrimarySubject(subject)) return null;
  const record = normalizeConsentMemory(memory, today);
  if (!record.asked.includes(subject)) return null;
  return record.granted.includes(subject) ? 'granted' : 'denied';
}

/* ============================================================ */
/* 三、「该不该弹」判定                                          */
/* ============================================================ */

/** 判定结果的原因（全部是人话里能直接用的一句；也是单测的断言面） */
export type ConsentSkipReason =
  /** 该弹 */
  | 'ok'
  /** 设置里关了主动模式（口径 4） */
  | 'active-mode-off'
  /** 不在上课（口径 1） */
  | 'not-on-class'
  /** 不是九门主课 / 科目认不出（口径 2） */
  | 'subject-not-primary'
  /** 已经在等老师答复（窗口可能被 hide 了，调用方应重新亮出来） */
  | 'already-pending'
  /** 这一科今天已经问过（口径 3 / 9） */
  | 'asked-today'
  /** 迟到进入：本节次首次被观测到时就已临近下课 / 已下课 → 本节课不弹（口径 6） */
  | 'late-entry'
  /** 老师在这节课上选过「本次不用」/ 关闭过 → 本节课不再弹（口径 5） */
  | 'lesson-declined'
  /** 读不到 ClassIsland 的作息 → 不知道还有几分钟下课 → 不弹（口径 1） */
  | 'no-class-end'
  /** 离下课还早（> LEAD_MINUTES）→ 不弹（口径 1） */
  | 'too-early'
  /** 老师正在用别的功能（别处有焦点）→ 排队等空闲，本轮不抢焦点（口径 7） */
  | 'busy'
  /** 排队期间等到下课都过去了 → 这一轮作废 */
  | 'queue-expired';

/**
 * 「这一节已经不弹了」的节次级原因（闸门按「日期 + 节次」指纹记住）。
 *
 * 与 `ConsentSkipReason` 的其它项分开：这两个是**状态**（记住了这一节就不弹），
 * 其余是一次性判定（换个时刻可能就该弹了）。
 */
export type ConsentLessonSkipReason = 'late-entry' | 'lesson-declined';

/**
 * 提前多少分钟弹（产品裁决：下课前 2 分钟）。
 *
 * 为什么是常量而不是设置项：这是「老师什么时候被打断」的体验口径，写死一份才能让
 * 所有判定（提前量 / 迟到进入 / 排队过期）共用同一个刻度，不会出现三处各写一个 2。
 */
export const LEAD_MINUTES = 2;

/** `shouldAskLessonConsent` 的入参 */
export interface ConsentAskInput {
  /** settings.activeMode */
  activeMode: boolean;
  /** ClassIsland 上报的 phase（脏值按 not-on-class 处理） */
  phase: ClassIslandPhase | string;
  /** ClassIsland 上报的科目（脏值 / null 一律不弹） */
  subject: unknown;
  /** 今天的日期键 */
  date: string;
  /** 已问过记录 */
  memory: unknown;
  /** 当前是否已有一个待答复的提问 */
  pending: boolean;
  /**
   * 距离本节课下课还有几分钟（来自 ClassIsland 作息时间点；已下课为负数）。
   * `null` / 非数字 = 读不到作息 → 不弹（宁可漏弹一次，也不能按猜的时间弹）。
   */
  minutesToClassEnd?: number | null;
  /** 本节次（1 起；0 = 未知），仅用于按节次指纹的判定 */
  lessonIndex?: number;
  /** 本节次级别的「已经不弹了」状态（由闸门按指纹记住；null = 这一节还没被判过） */
  lessonSkip?: ConsentLessonSkipReason | null;
  /**
   * N09：距**下一节开始**还有几分钟。
   *
   * 与 `minutesToClassEnd` 是两条独立的口径，同时传时**优先用这条**（课前优先）：
   * 用户要的是"上课前 2 分钟就问"，而不是"快下课时才问"。
   * 传 `undefined` = 不走课前分支，行为与旧版逐字一致（这是老测试不受影响的原因）。
   */
  minutesToClassStart?: number | null;
  /** N09：课前分支的提前量（分钟），来自 `settings.preclassConsent.leadSeconds / 60` */
  leadMinutes?: number;
  /** N09：是否允许课前（phase 还不是 on-class 时）提问 */
  allowPreclass?: boolean;
  /**
   * Valpha-fix7：「老师点了拒绝（本节课不用）→ 下一节课是否继续弹」。
   *
   * `true` 时本节已拒绝的那一节**不再拦**（把 `lessonSkip` 里的 `lesson-declined` 忽略掉），
   * 于是下一次 evaluate（下一节、或老师手动清记忆后）会重新问一次。
   *
   * 注意它**只**影响 `lesson-declined`，不影响 `late-entry`：
   * 迟到进入不是"老师拒绝"，而是"软件加入太晚、本节不打扰"，
   * 这两件事的成因不同，混成一个开关会让"我只想让拒绝可撤销，怎么连迟到也变了"。
   * 默认 `false` = 维持历史口径（拒绝后本节不再弹）。
   */
  askAgainAfterDecline?: boolean;
}

/** `shouldAskLessonConsent` 的出参 */
export interface ConsentAskResult {
  ask: boolean;
  reason: ConsentSkipReason;
  /** 收敛后的科目 key（不是主课时为 null） */
  subject: SubjectKey | null;
  /**
   * 课前弹窗的**显示用**科目标签（fix4b 起仅作显示，不参与判定）。
   *
   * 产品口径是「只有主课会弹出」：非主科 / 读不到科目在课前分支第一行就返回不弹，
   * 根本走不到赋值这里。因此这个值实际上恒等于 `subjectLabelOf(subject)`；
   * 保留字段是为了让 `ask()` 的显示链路与 `evaluate()` 的判定链路显式分离，
   * 防止以后有人图省事把「显示文案」又塞回去当判定依据。
   */
  subjectLabel?: string;
}

/** `LessonConsentGate.evaluate` 的入参（局部接口，不动 shared/types 里的既有类型） */
export interface ConsentEvaluateInput {
  /** ClassIsland 上报的 phase（脏值按 not-on-class 处理） */
  phase: ClassIslandPhase | string;
  /** ClassIsland 上报的科目（脏值 / null 一律不弹） */
  subject: unknown;
  /** 距本节课下课还有几分钟（已下课为负数）；null = 读不到作息 → 不弹 */
  minutesToClassEnd?: number | null;
  /** 本节次（1 起；不给则回落到 deps.readLessonIndex） */
  lessonIndex?: number;
  /** N09：距下一节开始还有几分钟（传了才走课前分支；不传 = 与旧版逐字一致） */
  minutesToClassStart?: number | null;
  /** N09：课前提前量（分钟） */
  leadMinutes?: number;
  /** N09：是否允许课前（phase 还不是 on-class）提问 */
  allowPreclass?: boolean;
  /** Valpha-fix7：「拒绝后下一节继续弹」（见 ConsentAskInput 同名注释） */
  askAgainAfterDecline?: boolean;
}

/** 「现在离下课还有几分钟」的推导结果 */
export interface ClassEndInfo {
  /** 距本节课下课还有几分钟（已下课为负数）；读不到作息时为 null */
  minutesToClassEnd: number | null;
  /** 本节次（1 起；不在任何一节内 / 读不到作息时为 0） */
  lessonIndex: number;
}

/**
 * Valpha-fix2 N09：距**下一节开始**还有多久。
 *
 * 旧口径问的是「距**下课**还有几分钟」——快下课时才问「下节课要不要用」。
 * 用户的原话是「课前两分钟不弹」，他要的是**上课前 2 分钟**问「马上这节课要不要开」。
 * 两者差整整一节课，所以必须另算一个「距上课」。
 *
 * 与 `resolveClassEnd` 完全同构：同样的时间点来源（ClassIsland TimeLayout）、
 * 同样的「读不到就返回 null，绝不猜」。区别只有一处——这里找的是**还没开始的那一节**。
 */
export interface ClassStartInfo {
  /** 距下一节开始还有几分钟；读不到作息时为 null */
  minutesToClassStart: number | null;
  /** 下一节的节次（1 起；读不到作息时为 0） */
  lessonIndex: number;
}

/** 挂起等空闲的提问（老师正忙时不抢焦点） */
export interface QueuedConsent {
  /** 本节次指纹 `${date}#${lessonIndex}` */
  key: string;
  date: string;
  subject: SubjectKey;
  lessonIndex: number;
  /** 入队时距下课还有几分钟（用于判定「排队期间这节课都上完了」） */
  minutesToClassEnd: number;
  /** 入队时刻（ms） */
  queuedAt: number;
}

/** 「HH:mm」→ 当日分钟数；认不出（脏值 / 越界）返回 null */
function minutesOfDay(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const matched = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!matched) return null;
  const hour = Number(matched[1]);
  const minute = Number(matched[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/** 把「距下课几分钟」收敛成数字：非有限数一律 null（读不到就不弹，绝不猜） */
export function normalizeMinutesToClassEnd(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * N09：规整「距上课还有几分钟」。
 *
 * 与 `normalizeMinutesToClassEnd` 的唯一区别：**undefined 也要当"没给"**。
 * 因为课前分支是用「传没传这个字段」来开关的，把 undefined 混进数值判定里
 * 会让不想走课前分支的老调用方被意外带进去。
 */
export function normalizeMinutesToClassStart(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  return normalizeMinutesToClassEnd(value);
}

/**
 * 在 ClassIsland 的作息时间点里，用「当前时刻」定位现在是第几节、距下课还有几分钟。
 *
 * 为什么不内置任何固定作息兜底：产品口径是「课表与时间的读取一律以 ClassIsland 为准」。
 * 读不到时间点时返回 `minutesToClassEnd: null`，由上游按「不知道就不弹」处理——
 * 编一套默认作息顶上去，弹出的时间就会和教室里的铃声对不上，那比不弹更糟。
 *
 * 三种落点：
 * - 正落在某一节内 → 这一节的结束时间 − 现在（正数）；
 * - 落在两节之间 / 放学后 → 取**最近一节已结束**的课，差值为**负数**（表示已下课）；
 * - 还没到第一节 → 取下一节的结束时间（很大的正数），判定上等价于「离下课还早」。
 *
 * @param points ClassIsland 作息时间点（脏值 / 空数组都安全）
 * @param now 当前时刻（默认 `new Date()`；单测注入固定时间）
 * @returns 距下课分钟数 + 本节次
 */
export function resolveClassEnd(points: unknown, now: Date = new Date()): ClassEndInfo {
  const list: unknown[] = Array.isArray(points) ? points : [];
  const nowSec: number = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  /** 正在上的那一节 */
  let current: { index: number; endSec: number } | null = null;
  /** 已经开始且已结束的最后一节（课间 / 放学后落在这里） */
  let past: { index: number; endSec: number } | null = null;
  /** 还没开始的下一节 */
  let upcoming: { index: number; endSec: number } | null = null;

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const point = raw as Partial<ScheduleTimePoint>;
    const startMin: number | null = minutesOfDay(point.start);
    const endMin: number | null = minutesOfDay(point.end);
    if (startMin === null || endMin === null) continue;
    // 跨零点的夜课：档案里是当日写法（23:50 → 00:10），这里展平到次日分钟数
    const endSec: number = (endMin > startMin ? endMin : endMin + 1440) * 60;
    const index: number = normalizeLessonIndex(point.index);
    const startSec: number = startMin * 60;
    if (nowSec >= startSec && nowSec < endSec) {
      if (!current) current = { index, endSec };
    } else if (nowSec >= endSec) {
      if (!past || endSec > past.endSec) past = { index, endSec };
    } else if (!upcoming || endSec < upcoming.endSec) {
      upcoming = { index, endSec };
    }
  }

  const toMinutes = (endSec: number): number => Math.floor((endSec - nowSec) / 60);
  if (current) return { minutesToClassEnd: toMinutes(current.endSec), lessonIndex: current.index };
  if (past) return { minutesToClassEnd: toMinutes(past.endSec), lessonIndex: past.index };
  // 还没上第一节：给不出「第几节」，只给一个大到必然被判为「离下课还早」的值
  if (upcoming) return { minutesToClassEnd: toMinutes(upcoming.endSec), lessonIndex: 0 };
  return { minutesToClassEnd: null, lessonIndex: 0 };
}

/**
 * N09：算「距下一节开始还有几分钟」。
 *
 * 口径与 `resolveClassEnd` 严格一致（同一个时间点数组、同样不猜）：
 * - 只取**开始时间严格大于现在**的节，取最近的那一节；
 * - 向上取整：剩 119.4 分钟报 120，避免「差 0.1 分钟」被截成 119 而错过阈值；
 * - 没有任何后续节次 → null（调用方据此判「不弹」，而不是拿一个默认值凑）。
 */
export function resolveClassStart(points: unknown, now: Date = new Date()): ClassStartInfo {
  const list: unknown[] = Array.isArray(points) ? points : [];
  const nowSec: number = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  let next: { index: number; startSec: number } | null = null;

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const point = raw as Partial<ScheduleTimePoint>;
    const startMin: number | null = minutesOfDay(point.start);
    if (startMin === null) continue;
    const startSec: number = startMin * 60;
    if (nowSec >= startSec) continue; // 已经开始了，不是"下一节"
    if (!next || startSec < next.startSec) {
      next = { index: normalizeLessonIndex(point.index), startSec };
    }
  }

  if (!next) return { minutesToClassStart: null, lessonIndex: 0 };
  return {
    minutesToClassStart: Math.ceil((next.startSec - nowSec) / 60),
    lessonIndex: next.index,
  };
}

/**
 * 该不该现在弹「本节课许可协议」。
 *
 * 判定顺序即产品优先级，顺序本身有含义（同一时刻多个条件不满足时，reason 要指向最先卡住的那条）：
 * ① 主动模式关了 → 主动模式根本不会跑，弹窗没有意义（口径 4）；
 * ② 不在上课 → 口径 1 要求只在 on-class 弹；
 * ③ 不是九门主课 → 口径 2（体育/信息/美术/自习/班会一律不弹，含科目识别不出）；
 * ④ 已经在等答复 → 不重复发问（调用方只会把已有窗口重新亮出来）；
 * ⑤ 本节次已被判过「不弹」→ 口径 5（本次不用）/ 口径 6（迟到进入）；
 * ⑥ 这一科今天问过 → 口径 3 / 9；
 * ⑦ 读不到下课时间 → 不弹（不猜时间，口径 1）；
 * ⑧ 离下课还早（> `LEAD_MINUTES`）→ 不弹（口径 1）。
 *
 * @param input 判定输入（全部显式传入，不做隐式读全局）
 * @returns 判定结果 + 原因
 */
export function shouldAskLessonConsent(input: ConsentAskInput): ConsentAskResult {
  /**
   * fix4b：**恢复产品口径**。
   *
   * 老师 2026-11-06 明确纠正：「那个协议是只有主课会弹出，并且必须打开主动模式，
   * 这个你应该不能改」。fix4 曾把这两闸仅对课前分支（`allowPreclass`）放宽，
   * 属于擅自改产品语义，这里整段回滚：
   *  ① `activeMode` 是**无条件第一闸**，课前 / 课中一律要求，没有例外；
   *  ② 科目一律收敛到九门主科（`isPrimarySubject`），非主科 / 未知科目都不弹。
   *
   * 「课前没弹协议」不靠放宽这两闸解决，真正可修的是**数据源**，这些 fix3/fix4 的
   * 改动全部保留：课表优先推导下一节、课前用课表科目兜底 `status.subject`、
   * 官方 `TimeType=1` 课间区间、相位单一真源、以及 fix4b 新增的「为什么没弹」可见诊断。
   */
  const subject: SubjectKey | null = isPrimarySubject(input.subject) ? input.subject : null;
  if (input.activeMode !== true) return { ask: false, reason: 'active-mode-off', subject };
  /** 显示用标签：主科走原有科目名；`subjectLabel` 一路带到 ask()，不改变判定 */
  const preLabel: string = subject ? subjectLabelOf(subject) : '本节课';

  /**
   * N09 课前分支（旁路，**不改变下面旧链的任何一步顺序**）。
   *
   * 为什么必须是旁路而不是把 phase 条件放宽：旧链的 `phase === 'on-class'` 是
   * 「已经在上课了」才问，而课前那一刻 phase 通常还是 `breaking`。把条件放宽会让
   * 「课间」也按"距下课"的旧口径判，逻辑就串了；而且这个函数的判定顺序被
   * `tests/lesson-consent-gate.test.mjs` 里一条「判定优先级」用例钉着——
   * 顺序本身是产品语义（先报最本质的原因），不能因为新功能打乱。
   *
   * 所以：只有显式传了 `allowPreclass` 的调用方才走这里；一旦在这里**没能问成**
   * （主科不对 / 已问过 / 本节已拒…），就继续往下走旧链，让 reason 由旧顺序给出。
   */
  const startMin: number | null = normalizeMinutesToClassStart(input.minutesToClassStart);
  if (input.allowPreclass === true && startMin !== null) {
    // 课前模式下 phase 一定是 breaking，旧链的 not-on-class 会抢先遮住真正原因，
    // 所以这里把「为什么没弹」逐条说清楚（诊断面板/日志要靠它）。
    if (subject === null) return { ask: false, reason: 'subject-not-primary', subject: null };
    if (input.pending === true) return { ask: false, reason: 'already-pending', subject, subjectLabel: preLabel };
    if (input.lessonSkip === 'late-entry') return { ask: false, reason: 'late-entry', subject, subjectLabel: preLabel };
    /**
     * Vbeta-fix12 根因修复（课前分支）：同一节课被老师点过「本节课不用」后，**本节一律静默**，
     * 与 askAgainAfterDecline 开关无关。
     *
     * 旧实现（fix7）在这里写了 `lessonSkip==='lesson-declined' && askAgain!==true`——开关一开，
     * 本节拒绝这道闸就被放开；紧接着下面「今天问过」那道闸又被同一个开关一并放开，
     * 两闸同时失效 → 老师课前点任意按钮（触发 SETTINGS_SET / ClassIsland change / 30s tick
     * 都会重新 evaluate）就让同一节课反复弹窗。这与 fix7 设计文档「只放开拒绝记忆、不放开
     * 今天问过，否则同一节课反复弹」的口径**正好相反**，是实现的逻辑颠倒。
     *
     * 正确的语义分工：
     * - 本节拒绝（lessonSkip==='lesson-declined'，按「日期#节次」指纹命中）→ 本节永不重弹；
     * - 「下一节课重新问」由下面 `asked-today` 的开关放行实现——下一节 lessonIndex 变化、
     *   lessonSkip 不再命中 declined，只有按科目记的 asked 还拦着，此时才需要开关放行。
     */
    if (input.lessonSkip === 'lesson-declined') {
      return { ask: false, reason: 'lesson-declined', subject, subjectLabel: preLabel };
    }
    // Vbeta-fix12：askAgain 只放开「下一节」的「今天问过」拦截；同一节早已在上一行 return。
    if (isAskedToday(input.memory, input.date, subject) && input.askAgainAfterDecline !== true) {
      return { ask: false, reason: 'asked-today', subject, subjectLabel: preLabel };
    }
    const lead: number =
      typeof input.leadMinutes === 'number' && input.leadMinutes > 0 ? input.leadMinutes : LEAD_MINUTES;
    // 离上课不超过 lead 分钟就问；已经过了开课时间（负值）也允许补问一次
    return startMin <= lead
      ? { ask: true, reason: 'ok', subject, subjectLabel: preLabel }
      : { ask: false, reason: 'too-early', subject, subjectLabel: preLabel };
  }

  if (input.phase !== 'on-class') return { ask: false, reason: 'not-on-class', subject };
  if (subject === null) return { ask: false, reason: 'subject-not-primary', subject: null };
  if (input.pending === true) return { ask: false, reason: 'already-pending', subject };
  if (input.lessonSkip === 'late-entry') return { ask: false, reason: 'late-entry', subject };
  /**
   * Vbeta-fix12 根因修复（课中分支，与课前分支同一口径）：同一节课被拒绝后本节一律静默，
   * 与 askAgainAfterDecline 无关。旧实现让开关放开这道闸、又用同一个开关放开
   * 「今天问过」，两闸同失 → 同一节课反复弹窗（详见课前分支的同名注释）。
   */
  if (input.lessonSkip === 'lesson-declined') {
    return { ask: false, reason: 'lesson-declined', subject };
  }
  /**
   * Vbeta-fix12：askAgain 只放开「下一节」的「今天问过」拦截。
   * 下一节 lessonIndex 变化 → lessonSkip 不再命中 declined，只有按科目记的 asked 还拦着，
   * 此时开关才该放行（这才是 fix7「拒绝后下一节继续弹」的真实意图）。
   */
  if (isAskedToday(input.memory, input.date, subject) && input.askAgainAfterDecline !== true) {
    return { ask: false, reason: 'asked-today', subject };
  }
  const minutes: number | null = normalizeMinutesToClassEnd(input.minutesToClassEnd);
  if (minutes === null) return { ask: false, reason: 'no-class-end', subject };
  if (minutes > LEAD_MINUTES) return { ask: false, reason: 'too-early', subject };
  return { ask: true, reason: 'ok', subject };
}

/* ============================================================ */
/* 四、迟到答复校验                                              */
/* ============================================================ */

/** 一轮待答的提问（主进程内存里唯一真源） */
export interface PendingConsent {
  requestId: string;
  subject: SubjectKey;
  subjectLabel: string;
  lessonIndex: number;
  date: string;
}

/** 答复被丢弃的原因 */
export type DecisionRejectReason =
  /** 当前没有待答提问（已答过 / 已被换课丢弃） */
  | 'no-pending'
  /** 载荷形状不对（缺字段 / accepted 不是布尔） */
  | 'bad-decision'
  /** requestId 对不上 → 这是上一轮（上一节课）的迟到答复 */
  | 'stale-request'
  /** 学科对不上 */
  | 'subject-mismatch'
  /** 节次对不上 */
  | 'lesson-mismatch'
  /** 日期对不上（跨天迟到 / 待答本身是昨天的） */
  | 'stale-date';

/** 校验 + 收敛后的答复 */
export interface DecisionResult {
  ok: boolean;
  reason: DecisionRejectReason | 'ok';
  /** 仅 ok 时可信；被丢弃时恒 false */
  accepted: boolean;
  /** 参与本次校验的待答提问（被丢弃时原样带回，便于调用方判断是否要清理） */
  pending: PendingConsent | null;
}

/** 节次收敛：非正整数（0 / NaN / 负数 / 字符串）一律视为「未知」= 0，与弹窗显示口径一致 */
export function normalizeLessonIndex(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * 校验老师回传的答复。
 *
 * 这是「迟到的答复不能误激活下一节」的唯一防线，所以四条都必须逐字比对：
 * - `requestId`：这一轮提问的标识，换轮即换号（最硬的判据）；
 * - `subject` / `lessonIndex`：即便 requestId 巧合相同也不会错配到别的课；
 * - `date`：连「今天」都变了（老师 23:59 点了按钮、IPC 在 00:00 之后才到）就整条作废。
 *
 * 注意 `pending.date !== today` 也算过期：不是答复的问题，而是这条待答本身就是昨天的。
 *
 * @param pending 主进程当前待答的提问（null = 没有待答）
 * @param decision 渲染层回传的答复（可能脏）
 * @param today 主进程当前日期键
 * @returns 校验结果（ok=true 时 accepted 可信）
 */
export function validateConsentDecision(
  pending: PendingConsent | null,
  decision: unknown,
  today: string,
): DecisionResult {
  if (!pending) {
    return { ok: false, reason: 'no-pending', accepted: false, pending: null };
  }
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) {
    return { ok: false, reason: 'bad-decision', accepted: false, pending };
  }
  const d = decision as Partial<LessonConsentDecision>;
  if (typeof d.requestId !== 'string' || typeof d.accepted !== 'boolean') {
    return { ok: false, reason: 'bad-decision', accepted: false, pending };
  }
  if (d.requestId !== pending.requestId) {
    return { ok: false, reason: 'stale-request', accepted: false, pending };
  }
  if (d.subject !== pending.subject) {
    return { ok: false, reason: 'subject-mismatch', accepted: false, pending };
  }
  if (normalizeLessonIndex(d.lessonIndex) !== pending.lessonIndex) {
    return { ok: false, reason: 'lesson-mismatch', accepted: false, pending };
  }
  if (d.date !== pending.date || pending.date !== today) {
    return { ok: false, reason: 'stale-date', accepted: false, pending };
  }
  return { ok: true, reason: 'ok', accepted: d.accepted, pending };
}

/* ============================================================ */
/* 五、闸门：把上面几块串成「可被主进程直接用的对象」               */
/* ============================================================ */

/**
 * 闸门的外部依赖。**所有副作用都从这里进来**，因此本类可以脱离 Electron 单测：
 * 落盘、开窗、关窗、触发主动模式重算、当前节次、时钟、requestId 生成器。
 */
export interface LessonConsentGateDeps {
  /** 读 settings（每次判定都重读：老师可能刚在设置里关掉主动模式） */
  readSettings: () => Settings;
  /** 读「今天已问过」记录（主进程从 store 取） */
  readMemory: () => LessonConsentMemory;
  /** 写回记录（主进程负责落盘；失败由调用方兜住，闸门不感知异步） */
  writeMemory: (memory: LessonConsentMemory) => void;
  /** 把弹窗真的弹出来（主进程：确保窗口存在 → show → 抢焦点 → 推送提问） */
  show: (request: LessonConsentRequest) => void;
  /** 收起弹窗（**不销毁**，下次直接复用） */
  hide: () => void;
  /** 老师点了「确认使用」：主进程据此重算主动模式 */
  onGranted: (subject: SubjectKey, lessonIndex: number, date: string) => void;
  /** 当前节次（取不到给 0，弹窗据此不显示「第 N 节」） */
  readLessonIndex?: () => number;
  /** 时钟（单测注入固定时间） */
  now?: () => Date;
  /** requestId 生成器（单测注入固定序列） */
  newRequestId?: (date: string, subject: SubjectKey, lessonIndex: number, at: Date) => string;
  /** 日志（主进程传 console.log；单测收集起来断言） */
  log?: (message: string) => void;
  /**
   * 排队复查间隔（ms；默认 1000）。
   *
   * 只在「有排队 + 老师正忙」期间存在，空闲后立刻弹并清掉定时器，
   * 所以这不是一个常驻轮询——它只是「老师什么时候空下来」这件事的唯一探针。
   */
  queuedRetryMs?: number;
}

/** 排队复查的默认间隔（1s：老师松手后 1 秒内就弹，体感是「等你用完就问」） */
const QUEUED_RETRY_MS = 1000;

/**
 * 默认 requestId：`日期#科目#节次#时间戳-随机`。
 * 只要同一天同一节不会重号即可（真正防错配靠它跟 pending 的比对，而不是全局唯一性）。
 */
function defaultRequestId(date: string, subject: SubjectKey, lessonIndex: number, at: Date): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `${date}#${subject}#${lessonIndex}#${at.getTime().toString(36)}-${random}`;
}

/** 本节课许可闸门：主进程侧的**唯一**判定入口 */
export class LessonConsentGate {
  /** 当前待答的提问；null = 没有在等老师答复 */
  private pending: PendingConsent | null = null;
  /** 课已结束仍需按钮答复释放模态锁，但过期许可绝不能激活另一节课。 */
  private pendingExpired = false;
  /** 每一节**首次**被观测到时距下课还有几分钟（键 = `${date}#${lessonIndex}`） */
  private readonly firstSeen: Map<string, number> = new Map<string, number>();
  /** 迟到进入的节次：首次观测就已临近下课 / 已下课 → 本节课全程不弹 */
  private readonly lateLessons: Set<string> = new Set<string>();
  /** 老师选了「本次不用」/ 关闭过的节次 → 本节课不再弹 */
  private readonly declinedLessons: Set<string> = new Set<string>();
  /** 老师正忙时挂起的提问（等空闲再弹） */
  private queued: QueuedConsent | null = null;
  /** 「老师正忙」读值器（由主进程注入：别的窗有焦点即为忙） */
  private busyReader: (() => boolean) | null = null;
  /** 排队复查定时器（只在有排队期间存在） */
  private queueTimer: NodeJS.Timeout | null = null;
  /** 上面这些内存状态属于哪一天（跨天即整份作废，不依赖任何定时器） */
  private stateDate = '';

  constructor(private readonly deps: LessonConsentGateDeps) {}

  /** 当前待答的提问（拷贝；渲染层 `CONSENT_PENDING` 拉的就是它） */
  getPending(): PendingConsent | null {
    return this.pending ? { ...this.pending } : null;
  }

  /**
   * 注入「老师正忙」的读值器。
   *
   * 忙的含义由接线方定义（本项目：除悬浮球 / 许可窗之外的窗口正拿着焦点）。
   * 忙的时候**不抢焦点**——把这一轮提问挂进队列，空闲后再弹。
   * 不传 / 传 null 则视为「永远不忙」（回退到直接弹）。
   *
   * @param reader 返回 true = 老师正在用别的功能，别去打扰
   */
  setBusyReader(reader: (() => boolean) | null): void {
    this.busyReader = reader;
  }

  /**
   * 主动模式该不该在这一节生效（由 ActiveModeService 通过读值器调用）。
   * 每次调用都按「今天」重算，所以跨天不需要任何清理动作。
   */
  getVerdict(subject: unknown): 'granted' | 'denied' | null {
    return consentVerdict(this.deps.readMemory(), this.today(), subject);
  }

  /**
   * 按 ClassIsland 当前状态 + 「距下课几分钟」判定并（必要时）弹窗。
   *
   * 调用时机（主进程接线处）：classisland `change` 事件、设置变更后补判一次，
   * 以及**周期性复查**（新口径是时间驱动的：要等到下课前 `LEAD_MINUTES` 分钟才弹，
   * 光靠事件会漏掉「时间走到了但状态没变」的那一次）。
   *
   * 重复调用是安全的：同一节次靠指纹去重，不会重复弹。
   *
   * @param input phase + subject（ClassIsland 状态快照）+ 距下课分钟数 + 节次
   * @returns 判定结果（不弹时 reason 说明为什么，便于排查「这节课怎么没弹」）
   */
  evaluate(input: ConsentEvaluateInput): ConsentAskResult {
    const at: Date = this.deps.now ? this.deps.now() : new Date();
    const date: string = dayKey(at);
    this.rolloverIfNeeded(date);

    const wanted: SubjectKey | null = isPrimarySubject(input.subject) ? input.subject : null;
    const minutes: number | null = normalizeMinutesToClassEnd(input.minutesToClassEnd);
    const lessonIndex: number = normalizeLessonIndex(
      input.lessonIndex ?? (this.deps.readLessonIndex ? this.deps.readLessonIndex() : 0),
    );
    const key: string = lessonKeyOf(date, lessonIndex);

    // 这一节**首次**被观测到：记下当时距下课几分钟。
    // 若首次观测就已经进入「下课前 LEAD_MINUTES 分钟」窗口（含已下课、负数），
    // 说明 AiBAR 是中途才看到这节课——按「已关闭」处理，本节课全程不再弹（口径 6）。
    if (!this.firstSeen.has(key) && minutes !== null) {
      this.firstSeen.set(key, minutes);
      if (minutes <= LEAD_MINUTES) {
        this.lateLessons.add(key);
        this.log(
          `迟到进入：第 ${lessonIndex} 节首次观测时距下课 ${minutes} 分钟（${date}），本节课不再弹`,
        );
      }
    }

    // 模态问题只能经按钮结束；换课、下课、跨天都不能自动解除输入锁。
    if (this.pending) {
      /**
       * N09：课前问的那一次，phase 一直是 `breaking`（还没上课）。
       * 旧逻辑「phase 不是 on-class 就作废」会让课前弹窗在 30 秒后被下一轮 tick 干掉——
       * 老师还没看清就没了。所以课前模式下把 `breaking` 也算合法相位。
       */
      const phaseStillValid =
        input.phase === 'on-class' || (input.allowPreclass === true && input.phase === 'breaking');
      if (this.pending.subject !== wanted || this.pending.date !== date ||
          this.pending.lessonIndex !== lessonIndex || !phaseStillValid) {
        this.pendingExpired = true;
      }
      this.safeShow({ ...this.pending });
      return { ask: false, reason: 'already-pending', subject: this.pending.subject };
    }

    // 上一轮因为「老师正忙」挂起了：还是同一节 → 先看空闲没有，空闲就补弹；
    // 已经换了一节 → 旧的排队失去意义，直接丢掉，按当前这一节重新走一遍判定。
    if (this.queued) {
      if (this.queued.key !== key) {
        this.log('排队的提问已换节，丢弃');
        this.dropQueued();
      } else if (this.isBusy()) {
        return { ask: false, reason: 'busy', subject: wanted };
      } else {
        return this.flushQueued(at);
      }
    }

    const settings: Settings = this.deps.readSettings();
    const memory: LessonConsentMemory = normalizeConsentMemory(this.deps.readMemory(), date);
    const result: ConsentAskResult = shouldAskLessonConsent({
      activeMode: settings.activeMode === true,
      phase: input.phase,
      subject: input.subject,
      date,
      memory,
      pending: this.pending !== null,
      minutesToClassEnd: minutes,
      lessonIndex,
      lessonSkip: this.lessonSkipOf(key),
      // N09：课前口径透传（老调用方不传 → undefined → 走旧分支，行为不变）
      minutesToClassStart: input.minutesToClassStart,
      leadMinutes: input.leadMinutes,
      allowPreclass: input.allowPreclass,
      // Valpha-fix7：「拒绝后下一节继续弹」透传（老调用方不传 → undefined → 走历史口径）
      askAgainAfterDecline: input.askAgainAfterDecline,
    });

    if (!result.ask || result.subject === null) {
      this.log(`不弹许可协议：${result.reason}`);
      return result;
    }

    const subject: SubjectKey = result.subject;
    // 老师正在用别的功能 → 不抢焦点，挂起等空闲（口径 7）
    if (this.isBusy()) {
      this.queued = {
        key,
        date,
        subject,
        lessonIndex,
        minutesToClassEnd: minutes ?? LEAD_MINUTES,
        queuedAt: at.getTime(),
      };
      this.ensureQueueTimer();
      this.log(`老师正忙，许可协议排队等空闲：${subjectLabelOf(subject)} 第 ${lessonIndex} 节`);
      return { ask: false, reason: 'busy', subject };
    }
    // fix4b：只把**显示用**标签带到弹窗；能走到这里的一定是九门主科（见 shouldAskLessonConsent）。
    return this.ask(subject, lessonIndex, date, at, result.subjectLabel);
  }

  /**
   * 处理老师的答复。
   *
   * 三种结局：
   * - 校验不过（迟到 / 错配 / 无待答）→ 丢掉，窗口状态**不动**（可能是别的轮次正在问）；
   * - accepted → 记 granted + onGranted（主进程重算主动模式 → 本节启用）；
   * - !accepted → 记「本节已拒绝」（本节课不再弹）+ 收窗；`asked` 已在弹窗前写过，
   *   所以本节自然被判 denied。
   *
   * @param decision 渲染层回传的答复（可能脏 / 可能是迟到的那一条）
   * @returns 校验结果
   */
  decide(decision: unknown): DecisionResult {
    const today: string = this.today();
    const pending: PendingConsent | null = this.pending;
    // 先校验原问题身份；跨天匹配答复也允许关闭，但只按拒绝处理。
    const result: DecisionResult = validateConsentDecision(pending, decision, pending?.date ?? today);
    if (result.ok && (this.pendingExpired || pending?.date !== today)) result.accepted = false;
    if (!result.ok || !pending) {
      // 迟到答复：**绝不能**顺手把窗口收了或把本节激活——那正是「误激活下一节」的发生方式。
      this.log(`答复被丢弃：${result.reason}`);
      return result;
    }
    this.pending = null;
    if (result.accepted) {
      const memory: LessonConsentMemory = normalizeConsentMemory(this.deps.readMemory(), pending.date);
      try {
        this.deps.writeMemory(markGranted(memory, pending.date, pending.subject));
      } catch (err) {
        // 落盘失败也要继续激活：老师已经同意了，本节该生效；只是「重启后当天不再问」这条退化
        this.log(`写「确认使用」记录失败：${describeError(err)}`);
      }
    } else {
      // 「本次不用」/ 关闭：按「日期 + 节次」记住，本节课不再弹（口径 5）
      this.declinedLessons.add(lessonKeyOf(pending.date, pending.lessonIndex));
    }
    this.safeHide();
    if (result.accepted) {
      try {
        this.deps.onGranted(pending.subject, pending.lessonIndex, pending.date);
      } catch (err) {
        this.log(`触发主动模式重算失败：${describeError(err)}`);
      }
    }
    this.log(result.accepted ? '老师确认：本节启用主动模式' : '老师选择：本节不用');
    return result;
  }

  /**
   * Valpha-fix7：清空**所有**弹窗记忆（老师要求「清除当前所有弹窗记忆」）。
   *
   * 一次清掉四类：
   * 1. 内存里「本节已拒绝」的节次指纹（`declinedLessons`）；
   * 2. 内存里「迟到进入」的节次指纹（`lateLessons`）；
   * 3. 内存里的排队（排队的提问清掉后不会再补弹）；
   * 4. 落盘的「今天问过哪几科」（`asked` / `granted`，经 `writeMemory` 写回空记录）。
   *
   * **不清**正在等老师答复的那一轮（`pending`）：那是老师眼前正看着的窗，
   * 清记忆顺手把它关掉会很怪（他会以为自己点错了）。要收窗请用 `clearPending`。
   *
   * @returns 实际清掉了什么（给设置页回一句话，不做假成功）
   */
  clearAllMemory(): { declined: number; late: number; askedCleared: boolean; queued: boolean } {
    const declined = this.declinedLessons.size;
    const late = this.lateLessons.size;
    const queued = this.queued !== null;
    this.declinedLessons.clear();
    this.lateLessons.clear();
    this.firstSeen.clear();
    this.dropQueued();
    let askedCleared = false;
    try {
      const today = this.today();
      this.deps.writeMemory({ date: today, asked: [], granted: [] });
      askedCleared = true;
    } catch (err) {
      this.log(`清空「今天问过」记录失败：${describeError(err)}`);
    }
    this.log(
      `已清除弹窗记忆：拒绝 ${declined} 节、迟到 ${late} 节、排队 ${queued ? 1 : 0} 个、当天记录 ${askedCleared ? '已清' : '未清'}`,
    );
    return { declined, late, askedCleared, queued };
  }

  /**
   * 丢弃当前待答（退出 / 关窗兜底用）。
   * 只丢「问题」，不改记忆：`asked` 已在弹窗前写过，所以这一节按「没确认」处理（安全侧）。
   */
  clearPending(): void {
    this.pending = null;
  }

  /**
   * 释放闸门持有的定时器（主进程退出 / 单测收尾用）。
   *
   * 定时器只在「有排队」期间存在，正常路径下早就自己清掉了；这里兜住
   * 「退出时正好有一轮在排队」这一种情况，避免留下挂着的主进程句柄。
   */
  dispose(): void {
    this.dropQueued();
  }

  // ---- 内部小工具 ----

  /** 真正发一轮提问：建号 → 先记「今天问过」→ 弹窗 */
  private ask(
    subject: SubjectKey,
    lessonIndex: number,
    date: string,
    at: Date,
    label?: string,
  ): ConsentAskResult {
    const memory: LessonConsentMemory = normalizeConsentMemory(this.deps.readMemory(), date);
    const requestId: string = this.deps.newRequestId
      ? this.deps.newRequestId(date, subject, lessonIndex, at)
      : defaultRequestId(date, subject, lessonIndex, at);
    this.pendingExpired = false;
    const request: LessonConsentRequest = {
      requestId,
      subject,
      // fix4b：label 只影响显示，缺省回落到主科名；判定绝不读它
      subjectLabel: label?.trim() || subjectLabelOf(subject),
      lessonIndex,
      date,
    };
    this.pending = {
      requestId,
      subject,
      subjectLabel: request.subjectLabel,
      lessonIndex,
      date,
    };
    // 先记「今天问过这一科」再弹：插入即最坏情况（进程被杀）只是本节不激活，
    // 而不是重启后同一节课再被问一遍。
    try {
      this.deps.writeMemory(markAsked(memory, date, subject));
    } catch (err) {
      this.log(`写「已问过」记录失败（仍继续弹窗）：${describeError(err)}`);
    }
    this.safeShow(request);
    this.log(`弹许可协议：${request.subjectLabel} 第 ${lessonIndex} 节（${date}）`);
    return { ask: true, reason: 'ok', subject };
  }

  /** 把排队的那一轮补弹出来 */
  private flushQueued(at: Date): ConsentAskResult {
    const queued: QueuedConsent | null = this.queued;
    if (!queued) return { ask: false, reason: 'no-class-end', subject: null };
    const elapsedMin: number = (at.getTime() - queued.queuedAt) / 60_000;
    const leftMin: number = queued.minutesToClassEnd - elapsedMin;
    // 排队期间这节课都上完了（下课已过去 LEAD_MINUTES 分钟以上）→ 这一轮作废。
    // 不作废的话，老师的答疑窗一关，就会为「十分钟前那节课」弹出一个许可协议。
    if (leftMin < -LEAD_MINUTES) {
      this.log('排队的提问已过期（下课已过去），丢弃');
      const subject: SubjectKey = queued.subject;
      this.dropQueued();
      return { ask: false, reason: 'queue-expired', subject };
    }
    const { subject, lessonIndex, date } = queued;
    this.dropQueued();
    return this.ask(subject, lessonIndex, date, at);
  }

  /** 排队复查定时器：只在有排队时存在，空闲补弹 / 过期后自行清掉 */
  private ensureQueueTimer(): void {
    if (this.queueTimer) return;
    const ms: number = this.deps.queuedRetryMs ?? QUEUED_RETRY_MS;
    this.queueTimer = setInterval(() => {
      this.tickQueued();
    }, Math.max(1, ms));
    // 不阻止进程退出：这只是个探针，不该让主进程（或单测进程）为它挂着
    if (typeof this.queueTimer.unref === 'function') this.queueTimer.unref();
  }

  private tickQueued(): void {
    if (!this.queued) {
      this.clearQueueTimer();
      return;
    }
    const at: Date = this.deps.now ? this.deps.now() : new Date();
    if (this.isBusy()) return;
    this.flushQueued(at);
  }

  private clearQueueTimer(): void {
    if (!this.queueTimer) return;
    clearInterval(this.queueTimer);
    this.queueTimer = null;
  }

  private dropQueued(): void {
    this.queued = null;
    this.clearQueueTimer();
  }

  private isBusy(): boolean {
    if (!this.busyReader) return false;
    try {
      return this.busyReader() === true;
    } catch (err) {
      // 读值器自己炸了：按「不忙」处理（最坏是弹一次），不能因为探针坏了就永远不弹
      this.log(`读「老师正忙」失败，按空闲处理：${describeError(err)}`);
      return false;
    }
  }

  /** 这一节的「已经不弹了」状态（迟到进入 / 本次不用） */
  private lessonSkipOf(key: string): ConsentLessonSkipReason | null {
    if (this.lateLessons.has(key)) return 'late-entry';
    if (this.declinedLessons.has(key)) return 'lesson-declined';
    return null;
  }

  /**
   * 跨天即整份作废。
   *
   * 为什么写在读取路径而不是开一个 0 点定时器：应用可能整夜不退出，也可能凌晨才启动。
   * 「日期对不上 = 昨天的状态不算」写进每一次 evaluate，就永远不需要依赖某个定时器准时触发。
   */
  private rolloverIfNeeded(date: string): void {
    if (this.stateDate === date) return;
    if (this.stateDate !== '') this.log('跨天：清空本节次级别的许可状态');
    this.stateDate = date;
    this.firstSeen.clear();
    this.lateLessons.clear();
    this.declinedLessons.clear();
    this.dropQueued();
  }

  private today(): string {
    return dayKey(this.deps.now ? this.deps.now() : new Date());
  }

  private safeShow(request: LessonConsentRequest): void {
    try {
      this.deps.show(request);
    } catch (err) {
      this.log(`弹窗失败：${describeError(err)}`);
    }
  }

  private safeHide(): void {
    try {
      this.deps.hide();
    } catch (err) {
      this.log(`收起弹窗失败：${describeError(err)}`);
    }
  }

  private log(message: string): void {
    if (this.deps.log) this.deps.log(message);
  }
}

/** 本节次指纹：`日期键#节次`（口径 5 / 6 / 7 的去重粒度） */
export function lessonKeyOf(date: string, lessonIndex: number): string {
  return `${date}#${normalizeLessonIndex(lessonIndex)}`;
}

/** 错误转文案（本模块不依赖任何日志设施，统一在这里收敛） */
function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/* ============================================================ */
/* R09 写入级一次性授权（与上面的「课堂级」授权是两个层级，叠加用） */
/* ============================================================ */

/**
 * ## 为什么需要「写入级」授权，而不是复用课堂级
 *
 * 课堂级授权（`consentVerdict` / `isAskedToday`）回答的是「这节课要不要启用主动模式」，
 * 粒度是「一天 + 一科」，问过一次当天就不再问。
 *
 * 但用户对 PPT 改写的要求是**相反**的：
 *
 * > 「即使设置里开了允许授权，**每次**改 PPT 都必须弹窗。」
 *
 * 这两件事不冲突，是**两级**：
 * - 课堂级：这节课要不要玩（避免了每节课都打扰）
 * - 写入级：**这一次**要不要动这个文件（每次都需要，这是隐私底线）
 *
 * 所以写入级不能有「今天问过就不再问」的记忆，只能是**一次性凭证**：
 * 发一次、用一次、用完立刻作废。也不许缓存到设置里 —— 缓存就等于「永久同意」。
 */

/** 写入令牌有效期（毫秒）。超过即作废，防止弹窗挂一夜后被别人拿去用。 */
export const WRITE_TOKEN_TTL_MS = 10 * 60_000;

export interface WriteToken {
  /** 一次性凭证 id（随机串，仅用于去重，不含任何业务信息） */
  readonly id: string;
  /** 这份令牌只对哪个文件有效 */
  readonly filePath: string;
  /** 只对「这套改动」有效：改动了别的内容，旧令牌必须失效 */
  readonly diffHash: string;
  readonly issuedAt: number;
}

/** 已消费的令牌 id。模块级状态是刻意的：令牌的语义就是「全局只认一次」。 */
const consumedTokens = new Set<string>();

/** 仅供测试重置（生产代码不应调用） */
export function __resetWriteTokensForTest(): void {
  consumedTokens.clear();
}

/**
 * 签发一次性写入令牌。
 *
 * `diffHash` 必须是「这次要写的内容」的稳定哈希（建议对结构化 diff 做 sha256），
 * 这样即使弹窗被挂起、文件在此期间被改动，令牌也会因为 diff 不匹配而失效。
 */
export function issueWriteToken(
  filePath: string,
  diffHash: string,
  now: number,
  id: string,
): WriteToken {
  return { id, filePath, diffHash, issuedAt: now };
}

export type WriteTokenReject =
  | 'already-consumed'
  | 'file-mismatch'
  | 'diff-mismatch'
  | 'expired';

export interface WriteTokenResult {
  ok: boolean;
  reason?: WriteTokenReject;
}

/**
 * 消费令牌。**只有全部校验通过才置为已消费**，任一不通过都不消耗额度
 * （避免攻击者用错参数把合法令牌消耗掉）。
 *
 * 校验顺序刻意从便宜到贵：先查 Set，再比字符串，最后才看时间。
 */
export function consumeWriteToken(
  token: WriteToken | null | undefined,
  filePath: string,
  diffHash: string,
  now: number,
): WriteTokenResult {
  if (!token) return { ok: false, reason: 'already-consumed' };
  if (consumedTokens.has(token.id)) return { ok: false, reason: 'already-consumed' };
  if (token.filePath !== filePath) return { ok: false, reason: 'file-mismatch' };
  if (token.diffHash !== diffHash) return { ok: false, reason: 'diff-mismatch' };
  if (!Number.isFinite(token.issuedAt) || now - token.issuedAt > WRITE_TOKEN_TTL_MS) {
    return { ok: false, reason: 'expired' };
  }
  consumedTokens.add(token.id);
  return { ok: true };
}
