/**
 * preclass-scheduler.ts（N09）——课前 120 秒预授权弹窗的**时间判定 + 轻量驱动**。
 *
 * ## 用户原话
 *
 * > 「课前两分钟不弹；开了授权就不弹；检测不到就不弹」
 *
 * 三句话对应三条硬规则，也都曾是实现里被写错的地方：
 *
 * 1. **课前两分钟不弹** → 判定只允许「距上课 ≤ leadSeconds」这一个入口，
 *    早一秒都不弹（`too-early`）。反过来，一直在等「检测到 PPT」再弹也是错的。
 * 2. **开了授权就不弹** → 已经授权过的课（`handled`）不再重复问；今天点了
 *    「今天不再提醒」（`suppressedToday`）同样不再问。
 * 3. **检测不到就不弹** → 这里说的「检测不到」是**检测不到课表**（`no-lesson`），
 *    不是检测不到 PPT。预授权问的是「这节课要不要用」，与老师此刻开没开 PPT 无关 ——
 *    所以本文件**完全不看任何检测源**，只看时间。这是本功能最容易写歪的一处。
 *
 * ## 纪律
 *
 * - 纯逻辑 + 可注入时钟，不碰 IO、不碰窗口（`decidePreclass` 可以在 Node 里直接跑）；
 * - `tick` 幂等：同一分钟里重复调用不重复回调（宿主按 1s~30s 轮询都安全）；
 * - 跨天自动失效：`suppressedToday` / `handled` 按本地自然日清空，不依赖 0 点定时器
 *   （应用可能整夜不退出，也可能凌晨才启动）。
 */
import type { PreclassConsentSettings, SubjectKey } from '../shared/types';
import { clampLeadSeconds } from '../shared/settings-migrate';
// 日期键复用课表的 dayKey：本地时区 YYYY-MM-DD，全应用只有这一份口径
// （用 toISOString() 是 UTC，在 UTC+8 的 00:00–08:00 之间会差一天）。
import { dayKey } from './schedule-service';

/** 一节课（时间为 epoch ms；由接线方把课表换算好再传进来） */
export interface PreclassLesson {
  id: string;
  /** 上课时刻（ms） */
  start: number;
  /** 下课时刻（ms） */
  end: number;
  subject: SubjectKey;
  /** 展示名（可选；弹窗标题用，缺省时调用方自己按科目查表） */
  name?: string;
}

/** `decidePreclass` 的入参 */
export interface PreclassInput {
  /** 当前时刻（ms） */
  now: number;
  lessons: readonly PreclassLesson[];
  /** 提前量（秒） */
  leadSeconds: number;
  enabled: boolean;
  /** 今天已经处理过的课（`${dateKey}:${lessonId}`），用于幂等 */
  handled: ReadonlySet<string>;
  /** 今天用户点了「今天不再提醒」 */
  suppressedToday: boolean;
}

/** 不弹的原因（每一个都能直接对老师解释） */
export type PreclassSkipReason =
  | 'disabled'
  | 'suppressed'
  | 'already'
  | 'no-lesson'
  | 'too-late'
  | 'too-early';

/** 判定结果 */
export type PreclassDecision =
  | { show: false; reason: PreclassSkipReason }
  | {
      show: true;
      lessonId: string;
      subject: SubjectKey;
      startsAt: number;
      /** 距上课还有多少毫秒（已上课时为负） */
      msUntilStart: number;
    };

/**
 * 「刚上课多久之内还算这一节」的宽限。
 *
 * 为什么要留 60 秒：轮询粒度是秒级，老师也可能在上课铃响后 10 秒才切回桌面。
 * 卡死 `msUntilStart >= 0` 会让「铃响后 3 秒」这一次判定直接变成 `no-lesson`，
 * 而这一段正是最需要问的时候（还没开始讲课）。
 */
export const LATE_GRACE_MS = 60_000;

/** 本节次的幂等键：`日期键:lessonId`（与 `PreclassScheduler.markHandled` 同一口径） */
export function preclassLessonKey(startMs: number, lessonId: string): string {
  return `${dayKey(new Date(startMs))}:${lessonId}`;
}

/** 把任意 readings 收敛成合法课次（脏值丢弃，不抛错） */
function normalizeLessons(lessons: readonly PreclassLesson[] | null | undefined): PreclassLesson[] {
  const list: PreclassLesson[] = [];
  if (!Array.isArray(lessons)) return list;
  for (const raw of lessons) {
    if (!raw || typeof raw !== 'object') continue;
    const { id, start, end, subject, name } = raw as PreclassLesson;
    if (typeof id !== 'string' || !id) continue;
    if (typeof start !== 'number' || !Number.isFinite(start)) continue;
    if (typeof end !== 'number' || !Number.isFinite(end)) continue;
    if (typeof subject !== 'string' || !subject) continue;
    list.push({ id, start, end, subject, ...(typeof name === 'string' ? { name } : {}) });
  }
  // 按上课时刻排序：调用方给的顺序不可信（多周轮换 / 调课拼出来的课表常是乱序）
  return list.sort((a, b) => a.start - b.start);
}

/**
 * 现在该不该弹课前预授权。
 *
 * 判定顺序（顺序本身是产品口径）：
 * ① 设置里关了这个功能 → `disabled`；
 * ② 今天点过「今天不再提醒」→ `suppressed`；
 * ③ 没有任何可用的课 → `no-lesson`；
 * ④ 还没到提前量 → `too-early`（早一秒都不弹）；
 * ⑤ 这节课已经上了超过 1 分钟 → `too-late`（老师已经开始讲了，再弹只会添乱）；
 * ⑥ 这节课今天处理过 → `already`；
 * ⑦ 其余 → `show: true`。
 *
 * **本函数不看任何检测源**（PPT / 白板 / 展台都不看）：预授权是「按时间问」，不是「按检测问」。
 *
 * 候选课的选法：优先「刚上课但在 60 秒宽限内」的那一节，其次「最近的一节未开课」，
 * 都没有时取最后一节已开课的（这样会落到 `too-late`，而不是骗人说「今天没课」）。
 *
 * @param input 判定输入（全部显式传入，不读全局）
 * @returns 判定结果（`show: false` 时 reason 说明为什么）
 */
export function decidePreclass(input: PreclassInput): PreclassDecision {
  if (input.enabled !== true) return { show: false, reason: 'disabled' };
  if (input.suppressedToday === true) return { show: false, reason: 'suppressed' };

  const now = Number.isFinite(input.now) ? input.now : 0;
  const lessons = normalizeLessons(input.lessons);
  if (lessons.length === 0) return { show: false, reason: 'no-lesson' };

  // 候选：正在上的（含 60s 宽限） > 下一节 > 刚上完的最后一节
  let started: PreclassLesson | null = null;
  let upcoming: PreclassLesson | null = null;
  for (const lesson of lessons) {
    if (lesson.start <= now) started = lesson; // 已排序，循环结束时就是最近开课的一节
    else if (!upcoming) upcoming = lesson;
  }
  const startedRecently = started !== null && now - started.start <= LATE_GRACE_MS;
  const candidate: PreclassLesson =
    startedRecently || upcoming === null ? (started as PreclassLesson) : upcoming;
  if (!candidate) return { show: false, reason: 'no-lesson' };

  const msUntilStart = candidate.start - now;
  const lead = clampLeadSeconds(input.leadSeconds) * 1000;
  if (msUntilStart > lead) return { show: false, reason: 'too-early' };
  if (-msUntilStart > LATE_GRACE_MS) return { show: false, reason: 'too-late' };
  if (input.handled.has(preclassLessonKey(candidate.start, candidate.id))) {
    return { show: false, reason: 'already' };
  }
  return {
    show: true,
    lessonId: candidate.id,
    subject: candidate.subject,
    startsAt: candidate.start,
    msUntilStart,
  };
}

/** 决策指纹（用于「状态变化才回调」；刻意不含 msUntilStart，否则每秒都算一次变化） */
function fingerprintOf(decision: PreclassDecision): string {
  return decision.show ? `show:${decision.lessonId}` : `skip:${decision.reason}`;
}

/** 调度器依赖：时钟 + 「变化回调」的注册口 */
export interface PreclassSchedulerDeps {
  /** 时钟（单测注入固定时间） */
  now(): number;
  /**
   * 把「决策变化」的发布函数交给宿主（构造时调用一次）。
   *
   * 调用约定很容易搞反，写清：这里**由调度器调用**、参数是**调度器自己的发布函数** ——
   * 宿主拿到后通常只是存下来转交给自己的广播通道（例如主进程 `webContents.send`）。
   * 若宿主想在本进程里直接消费决策，用 `scheduler.subscribe(cb)`（同一份通知，带退订）。
   */
  onChange(cb: (decision: PreclassDecision) => void): void;
}

/** 只用到 preclassConsent 那一段的设置快照（宿主可以整个 Settings 直接传） */
export interface PreclassSettingsSnapshot {
  preclassConsent?: Partial<PreclassConsentSettings> | null;
}

/**
 * 轻量驱动：把「轮询 + 幂等 + 跨天」这三件脏活包起来，宿主只需要周期调 `tick`。
 *
 * 宿主接线姿势（主进程）：
 * ```ts
 * const scheduler = new PreclassScheduler({
 *   now: () => Date.now(),
 *   // 拿走发布函数（发给渲染层 / 或什么都不做，改用 subscribe）
 *   onChange: (publish) => { sendToRenderer = publish; },
 * });
 * // 进程内消费（推荐）：
 * scheduler.subscribe((d) => {
 *   if (d.show) openPreclassWindow(d); else closePreclassWindow();
 * });
 * setInterval(() => scheduler.tick(lessonsOfToday(), store.getSettings()), 1000);
 * ```
 *
 * 注意：`markHandled` 应该由**弹窗被关掉之后**调用（老师答完 / 关掉 / 上课了），
 * 不是弹之前 —— 弹之前记 handled 会让下一轮 tick 立刻把窗口收掉。
 */
export class PreclassScheduler {
  /** 今天已处理过的课（键 = `日期键:lessonId`） */
  private readonly handled = new Set<string>();
  /** 本地订阅者（`subscribe` 注册；与交给宿主的发布函数共用同一次通知） */
  private readonly listeners = new Set<(decision: PreclassDecision) => void>();
  /** 「今天不再提醒」记在哪一天（null = 今天没点过） */
  private suppressedDate: string | null = null;
  /** 上一次发布的决策指纹（同一分钟重复 tick 不重复回调） */
  private lastFingerprint: string | null = null;
  /** 当前状态属于哪一天（跨天整份作废，不依赖 0 点定时器） */
  private stateDate = '';
  /** 发布函数（构造时同一引用交给宿主） */
  private readonly publish: (decision: PreclassDecision) => void;

  constructor(private readonly deps: PreclassSchedulerDeps) {
    this.publish = (decision: PreclassDecision): void => {
      this.lastFingerprint = fingerprintOf(decision);
      this.listeners.forEach((cb) => {
        try {
          cb(decision);
        } catch (err) {
          console.error('[preclass] 变化回调异常', err);
        }
      });
    };
    // 同一引用交给宿主：宿主拿到的就是本类内部调用的那一个函数，不存在第二个真源
    deps.onChange(this.publish);
  }

  /** 订阅决策变化（返回退订函数） */
  subscribe(cb: (decision: PreclassDecision) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  /**
   * 推进一轮判定。**幂等**：同一秒重复调用不会重复回调（指纹相同的决策被吞掉）。
   *
   * @param lessons 今天的课（乱序 / 脏值都安全）
   * @param snapshot 设置快照（`preclassConsent.enabled` / `leadSeconds`）
   */
  tick(lessons: readonly PreclassLesson[], snapshot: PreclassSettingsSnapshot | null | undefined): void {
    const now = this.deps.now();
    this.rollover(now);
    const cfg = snapshot?.preclassConsent;
    const decision = decidePreclass({
      now,
      lessons,
      leadSeconds: clampLeadSeconds(cfg?.leadSeconds),
      enabled: cfg ? cfg.enabled !== false : true,
      handled: this.handled,
      suppressedToday: this.isSuppressed(now),
    });
    if (fingerprintOf(decision) === this.lastFingerprint) return;
    this.publish(decision);
  }

  /** 记「这节课处理过了」（幂等；键用 `preclassLessonKey(startsAt, lessonId)` 构造） */
  markHandled(key: string): void {
    if (typeof key === 'string' && key) this.handled.add(key);
  }

  /** 今天不再提醒（跨天自动失效） */
  suppressToday(): void {
    this.suppressedDate = this.todayOf(this.deps.now());
  }

  /** 清空全部状态（退出 / 测试用） */
  reset(): void {
    this.handled.clear();
    this.suppressedDate = null;
    this.stateDate = '';
    this.lastFingerprint = null;
  }

  // ---- 内部小工具 ----

  private todayOf(ms: number): string {
    return dayKey(new Date(ms));
  }

  private isSuppressed(now: number): boolean {
    return this.suppressedDate !== null && this.suppressedDate === this.todayOf(now);
  }

  /** 跨天：清 handled + 让 suppressedToday 自然失效（它的日期对不上就不是今天了）+ 允许首轮重新回调 */
  private rollover(now: number): void {
    const today = this.todayOf(now);
    if (this.stateDate === today) return;
    this.stateDate = today;
    this.handled.clear();
    this.lastFingerprint = null;
  }
}
