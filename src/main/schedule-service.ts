/**
 * ScheduleService（V1.8.4）：课表引擎。
 *
 * 定位变化（写给后来者，省得猜为什么这里空了一块）：
 *  V1.7 时这里还负责「主动推送决策」——课前 N 分钟备课建议、下课后复盘建议。
 *  V1.8.4 起主动推送的**建议条整条下线**：老师的 PPT 上本来就有答案与备课材料，
 *  课前/课间再弹一条「要不要我帮你备」只是打扰。主动模式保留下来的只有理科这条链路：
 *  看到题目 → 点球 → 出图解 / 动态演示。
 *
 *  所以本类现在只做一件事：**课表的时间推导**——按当前时间 + 教师自录课表，
 *  算出「今天上什么、现在第几节、下节还有多久」。纯函数推导，同一输入必得同一输出。
 *  这份快照被 ClassIsland 课表导入、今日时间轴等界面消费，因此课表数据结构一条都不能动。
 *
 * 关于 ClassIsland：它的 IPC 是 .NET 命名管道 + dotnetCampus.Ipc 二进制协议，
 * Electron/Node 侧无法直接消费（也不是几小时能实现的），所以数据侧走「教师自录课表 +
 * 可选 HTTP 桥接」；反向推送则由我们自己的大屏通知条承担（见 windows.ts 的 board 窗）。
 */
import type {
  ClassIslandPhase,
  LessonState,
  ScheduleLesson,
  ScheduleSource,
  ScheduleState,
  ScheduleTimePoint,
  Settings,
  SubjectKey,
} from '../shared/types';
import {
  isCrossMidnight as lessonIsCrossMidnight,
  isValidLessonRange,
  lessonEndOnAxis,
  parseLessonHm,
} from '../shared/lesson-time';
// V1.12 课表来源的唯一判定口径（老配置没有这个字段 → 一律 imported）
import { resolveScheduleSource } from '../shared/schedule-source';
/** fix3：ClassIsland 有时把「课间 / 午休」也排成一节，别把它算成正在上课 */
import { isBreakLesson } from './preclass-from-schedule';
// V1.9：读 ClassIsland TimeLayout 用的纯解析helper（该模块不 import electron / fs，可被单测直接跑）
import { entriesOf, fieldOf, subjectKeyOf, toDayMinutes, toHHmm } from './classisland-parse';

/** 轮询间隔：30s 足够（课表粒度是分钟），不必更密 */
const TICK_MS = 30_000;
/** 一天的分钟数：跨零点节的「+1440」全部来自这个常量，代码里不出现裸数字 */
const MINUTES_PER_DAY = 1440;
/** 课前备课提前量的默认值（V1.7 遗留；当前仅用于保留旧设置的兼容语义，已不再驱动任何推送） */
export const DEFAULT_PREP_LEAD_MIN = 10;

/**
 * V1.12：实时重读失败时给 UI 看的人话原因。
 * 老师只需要知道「没读到、现在用的是导入的课表」，不需要知道是目录没填还是 JSON 坏了。
 */
export const LIVE_READ_FAILED_REASON = '读不到 ClassIsland 课表，暂时用已导入的课表';

type SettingsReader = () => Settings;
type ChangeCallback = (state: ScheduleState) => void;

/** "HH:mm" → 自零点起的分钟数；非法返回 null（V1.8.5：接受 "24:00"，规则见 shared/lesson-time） */
export function parseHm(hm: string): number | null {
  return parseLessonHm(hm);
}

/** 自零点起的分钟数 → "HH:mm" */
export function fmtHm(minutes: number): string {
  const m = ((Math.floor(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/**
 * 该节是否跨零点：结束时刻在数值上早于开始时刻（如 23:30–00:10 → 1410 / 10）。
 * V1.8.5：只认「深夜开始 + 次日凌晨结束」这一种夜课形态。
 * 否则「结束早于开始」就是**时间填反**（10:00→09:00），当成交叉零点会撑出一节 23 小时的课，
 * 从早到晚一直判「正在上课」——悬浮球整夜静音。判定规则收敛到 shared/lesson-time，两端口径一致。
 */
export function isCrossMidnight(startMin: number, endMin: number): boolean {
  return lessonIsCrossMidnight(startMin, endMin);
}

/** 把结束时刻展平到「开始时刻之后」的连续时间轴上：跨零点的节等价于 end + 1440 */
function endOnAxis(startMin: number, endMin: number): number {
  return lessonEndOnAxis(startMin, endMin);
}

/**
 * 把「当前时刻」投影到与该节同一条连续时间轴上。
 *
 * 不跨零点的节：时刻就是它本身（保证普通课表行为一字不变）。
 * 跨零点的节（23:30–00:10）有两种需要投影的时刻，也有一种不能投影的时刻：
 *  - 00:05 落在零点后的尾巴 [0, endMin] 上，数值上小于 startMin，必须 +1440 才是「上课中」；
 *  - 00:15 已经下课，但同样小于 startMin，也要 +1440 才能判成「已讲完」；
 *  - 23:20 是「还没开始」，绝不能 +1440，否则会变成「已讲完」。
 * 后两者的区分：跨零点节在 (endMin, startMin) 之间是一段空档，取「离哪一端更近」——
 * 靠近 endMin 的一侧（刚下课不久）按已结束处理，靠近 startMin 的一侧（快上课了）按未开始处理。
 *
 * 【刻意保留的取舍】空档很长（23:30–00:10 这节课的空档有 23 小时），中段时刻没有客观答案：
 * 12:00 距下课已 11h50m、距上课还有 11h30m，判成「还没开始」更近，于是 phase 是 breaking 而非
 * after-school（v1.7 的旧实现在白天一律是 after-school）。这是有意为之，不是笔误：
 * 此刻确实还有一节没上的课，UI 会显示「距下节 690 分钟」，比一句「已放学」更有信息量。
 * 若要改成固定阈值（例如空档一律算已放学），改这一行即可，但请先确认 UI 的语义预期。
 */
function nowOnAxis(nowMin: number, startMin: number, endMin: number): number {
  if (!isCrossMidnight(startMin, endMin)) return nowMin;
  if (nowMin <= endMin) return nowMin + MINUTES_PER_DAY; // 零点后的尾巴：这节还没结束
  if (nowMin >= startMin) return nowMin; // 当天时段：正常比较
  return startMin - nowMin <= nowMin - endMin ? nowMin : nowMin + MINUTES_PER_DAY;
}

/** 当天日期键（YYYY-MM-DD）：按日去重 / 偏好记忆的基本单元 */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ============================================================ */
/* V1.12 课表实时重读：读档案的可注入实现                          */
/* ============================================================ */

/**
 * 一次「重读 ClassIsland 档案」的产物。
 *
 * `lessons` 是**整周**的节次（每条带 weekday），与导入快照 `Settings.schedule.lessons`
 * 同一形态——这样「今天是哪几节」的筛选逻辑在两种来源下完全一致，不会有两套口径。
 */
export interface LiveScheduleRead {
  /** 整周要上的课（已按周次轮换 / 今天的调课过滤）；读到档案但这周没排课时是空数组 */
  lessons: ScheduleLesson[];
  /** 今天的课被 ClassIsland 临时调课覆盖了（OrderedSchedules / 临时层课表生效） */
  adjustedToday: boolean;
  /** 档案里含单双周/多周轮换 */
  hasRotation: boolean;
  /** 档案里设了「临时启用的课表」（TempClassPlanId） */
  tempPlanDetected: boolean;
  /** 人话原因（成功也有一句，失败说明卡在哪） */
  reason: string;
}

/**
 * 读档案的实现（主进程注入真实的那个；单测注入假的来验证「每次重算都重读」）。
 *
 * 返回 `null` = **读不到档案**（目录没填 / 文件被删 / JSON 坏 / ClassIsland 正忙），
 * 调用方据此回落到导入快照。绝不能抛异常——那是「课表引擎整体失效」的前奏。
 */
export type LiveScheduleReader = (now: Date) => LiveScheduleRead | null;

/** 课表引擎：只算状态。所有时间计算集中在此，外部只消费快照 */
export class ScheduleService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private state: ScheduleState = {
    enabled: false,
    today: [],
    states: [],
    currentIndex: 0,
    next: null,
    minutesToNext: null,
    phase: 'disconnected',
    progress: null,
    source: 'imported',
  };
  private readonly listeners = new Set<ChangeCallback>();

  /**
   * @param readSettings 读设置（现读，不缓存）
   * @param liveReader 「每次重算都重读 ClassIsland 档案」的读取器；
   *   不传（老调用方）就永远是导入快照模式，行为与 V1.8 完全一致。
   */
  constructor(
    private readonly readSettings: SettingsReader,
    private readonly liveReader: LiveScheduleReader | null = null,
  ) {}

  getState(): ScheduleState {
    return { ...this.state, today: [...this.state.today], states: [...this.state.states] };
  }

  on(event: 'change', cb: ChangeCallback): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  start(): void {
    if (this.timer) return;
    this.running = true;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
  }

  /** 设置变更后立即重算（课表编辑后要马上看到时间轴变化） */
  refresh(): void {
    void this.tick();
  }

  private async tick(): Promise<void> {
    try {
      const next = this.compute(new Date());
      if (!this.running) return;
      const changed = !this.sameState(next);
      this.state = next;
      if (changed) this.emit(next);
    } catch (err) {
      console.error('[schedule] 重算失败，保持当前状态', err);
    }
  }

  /**
   * 重算：给定时刻 → 今日课表快照。
   *
   * 「课表来源」在这里生效（V1.12）：
   * - `imported`（默认，老配置就是这个）：只读 `Settings.schedule.lessons` 快照，**完全不碰档案**。
   * - `classisland`：**每次重算都重新读一遍 ClassIsland 档案** —— ClassIsland 里改了课、
   *   当天临时调了课，这里立刻跟上（这正是 V1.12 要修的缺陷）。
   *   读不到（目录没填 / 文件被删 / JSON 坏 / ClassIsland 正忙）→ **回落到快照**，
   *   且不让 phase 变成非法值、绝不抛异常（课表引擎失效会连累整个主动模式）。
   */
  compute(now: Date): ScheduleState {
    const s = this.readSettings();
    const cfg = s.schedule ?? { enabled: false, lessons: [], prepLeadMin: DEFAULT_PREP_LEAD_MIN };
    const source = resolveScheduleSource(s.scheduleSource);
    const weekday = now.getDay();
    const nowMin = now.getHours() * 60 + now.getMinutes();

    if (!cfg.enabled) {
      return {
        enabled: false,
        today: [],
        states: [],
        currentIndex: 0,
        next: null,
        minutesToNext: null,
        phase: 'disconnected',
        progress: null,
        source,
      };
    }

    /**
     * 「今天」的节次来自哪里：
     * - 实时模式：每次重算都重读档案（读不到 → 回落快照，liveError 说明为什么）。
     * - 快照模式：直接用导入快照，一行档案都不碰。
     */
    let lessons = cfg.lessons ?? [];
    let adjustedToday = false;
    let hasRotation = false;
    let tempPlanDetected = false;
    let liveError: string | null = null;
    let liveSource: ScheduleSource = 'imported';
    if (source === 'classisland') {
      const live = this.readLive(now);
      if (live) {
        lessons = live.lessons;
        adjustedToday = live.adjustedToday;
        hasRotation = live.hasRotation;
        tempPlanDetected = live.tempPlanDetected;
        liveSource = 'classisland';
      } else {
        // 回落：继续用导入快照（下面照常推导），并把原因带给 UI。
        liveError = LIVE_READ_FAILED_REASON;
      }
    }

    /**
     * 「今天」的节次：
     * ① **时间范围非法的节直接剔除**（起止填反等）。留着会把整天算歪：
     *    10:00→09:00 若被当成交叉零点，会撑出一节 23 小时的课，
     *    从早上 7 点起就一直判「正在上课」，悬浮球整夜静音。
     * ② 星期匹配今天的（weekday === -1 表示每天都上）。
     */
    const valid = lessons.filter((l) => l && isValidLessonRange(l.start, l.end));
    const today = valid
      .filter((l) => l.weekday === -1 || l.weekday === weekday)
      .slice()
      .sort((a, b) => (parseHm(a.start) ?? 0) - (parseHm(b.start) ?? 0));

    /**
     * 跨零点还没下课的夜课（昨天 23:30 开始，00:10 结束）必须补回来。
     * 过了午夜 now.getDay() 变成第二天，这节课会因为「星期不匹配」从今天消失——
     * 老师明明还在上课，悬浮球却恢复了呼吸、AI 也会误判成「没课」。
     * 注意它必须在「今天没课」的早退**之前**算出来，否则会被那句早退挡掉。
     */
    const tail = valid.find((l) => {
      if (l.weekday !== (weekday + 6) % 7) return false;
      const st = parseHm(l.start);
      const en = parseHm(l.end);
      if (st == null || en == null) return false;
      if (!lessonIsCrossMidnight(st, en)) return false;
      return nowMin <= en; // 零点后的尾巴还没下课
    });

    if (today.length === 0 && !tail) {
      return {
        enabled: true,
        today: [],
        states: [],
        currentIndex: 0,
        next: null,
        minutesToNext: null,
        phase: 'after-school',
        progress: null,
        source: liveSource,
        adjustedToday,
        hasRotation,
        tempPlanDetected,
        liveError,
      };
    }

    /** 「今天」的完整列表：今天的课 + 还在上的夜课尾巴 */
    const list = tail ? [...today, tail] : today;

    const first = parseHm(list[0].start) ?? 0;
    const lastStart = parseHm(list[list.length - 1].start) ?? 0;
    const lastEnd = parseHm(list[list.length - 1].end) ?? 0;
    /** 放学线：最后一节的结束时刻，跨零点时同样展平（00:10 → 1450） */
    const last = endOnAxis(lastStart, lastEnd);
    /** 这一天整体是否跨零点：末节结束时刻在数值上早于首节开始时刻（如 23:30 上课、00:10 放学） */
    const dayCrossesMidnight = isCrossMidnight(first, lastEnd);
    /** 当前时刻在「这一天」的时间轴上的位置 */
    const nowOnDay = nowOnAxis(nowMin, first, lastEnd);
    /**
     * 单节比较所用的「当前时刻」：
     * 一天整体跨零点时，午夜后的所有节次共用 nowOnDay——否则午夜前就已上完的节
     * （如 23:00–23:45）会在 00:00 之后被误判成「下一节」；
     * 一天不跨零点时，跨零点只可能发生在某一节内部，用该节自己的投影即可。
     */
    const nowForLesson = (st: number, en: number): number =>
      dayCrossesMidnight ? nowOnDay : nowOnAxis(nowMin, st, en);

    let currentIndex = 0;
    let nextIdx = -1;
    const states: LessonState[] = list.map((l) => {
      const st = parseHm(l.start);
      const en = parseHm(l.end);
      if (st == null || en == null) return 'upcoming';
      const nowOnLesson = nowForLesson(st, en);
      if (nowOnLesson >= endOnAxis(st, en)) return 'done';
      if (nowOnLesson >= st) return 'current';
      return 'upcoming';
    });
    for (let i = 0; i < list.length; i += 1) {
      const st = parseHm(list[i].start) ?? 0;
      const en = parseHm(list[i].end) ?? 0;
      const nowOnLesson = nowForLesson(st, en);
      if (nowOnLesson >= st && nowOnLesson < endOnAxis(st, en)) currentIndex = list[i].index || i + 1;
      if (nowOnLesson < st && nextIdx < 0) nextIdx = i;
    }
    if (nextIdx >= 0) states[nextIdx] = 'next';

    const next = nextIdx >= 0 ? list[nextIdx] : null;
    const minutesToNext = next
      ? (parseHm(next.start) ?? 0) - nowForLesson(parseHm(next.start) ?? 0, parseHm(next.end) ?? 0)
      : null;

    let phase: ClassIslandPhase;
    /**
     * fix3（用户：「你是否把 课间休息 定义为 上课了？」）：ClassIsland 档案偶尔会把
     * 「课间 / 大课间 / 午休」也导出成一节带起止时间的节次。原来只要 currentIndex > 0
     * 就判 on-class，正好把课间显示成「上课」。这里只按 subjectName 精确识别休息节，
     * 不误伤「自习 / 班会」这类 subject 为 null 的真实节次。
     */
    const currentLesson = list.find((l, i) => (l.index || i + 1) === currentIndex);
    const onBreak = currentIndex > 0 && isBreakLesson(currentLesson);
    if (onBreak) phase = 'breaking';
    else if (currentIndex > 0) phase = 'on-class';
    else if (nowOnDay >= last) phase = 'after-school';
    else phase = 'breaking';

    const span = last - first;
    let progress = span > 0 ? Math.min(1, Math.max(0, (nowOnDay - first) / span)) : null;

    /**
     * 夜课尾巴（已并进 list）：若它此刻正在上，就以它为当前这节，
     * 进度按**它自己的**时间轴算（当天的整体跨度对它没有意义）。
     */
    if (tail) {
      const tStart = parseHm(tail.start) ?? 0;
      const tEnd = parseHm(tail.end) ?? 0;
      const nowOnTail = nowOnAxis(nowMin, tStart, tEnd);
      const tEndOnAxis = endOnAxis(tStart, tEnd);
      if (nowOnTail >= tStart && nowOnTail < tEndOnAxis && !isBreakLesson(tail)) {
        currentIndex = tail.index || list.length;
        phase = 'on-class';
        const dur = tEndOnAxis - tStart;
        progress = dur > 0 ? Math.min(1, Math.max(0, (nowOnTail - tStart) / dur)) : null;
      }
    }

    return {
      enabled: true,
      today: list,
      states,
      currentIndex,
      next,
      minutesToNext,
      phase,
      progress,
      source: liveSource,
      adjustedToday,
      hasRotation,
      tempPlanDetected,
      liveError,
    };
  }

  /**
   * 读一次 ClassIsland 档案（实时模式专用）。
   *
   * 纪律（与项目既有风格一致）：
   * - **绝不抛异常**：读档案失败只 warn 一行并返回 null，让调用方回落到导入快照；
   * - 读取器本身也不该抛（它自己吞掉 fs 层的错），这里再兜一层底。
   */
  private readLive(now: Date): LiveScheduleRead | null {
    if (!this.liveReader) return null;
    try {
      return this.liveReader(now);
    } catch (err) {
      console.warn('[schedule] 读取 ClassIsland 课表失败，回落到已导入的课表：', err);
      return null;
    }
  }

  private sameState(next: ScheduleState): boolean {
    const a = this.state;
    if (a.enabled !== next.enabled) return false;
    if (a.currentIndex !== next.currentIndex) return false;
    if (a.minutesToNext !== next.minutesToNext) return false;
    if (a.phase !== next.phase) return false;
    // progress 必须参与比较：它是「当前时刻指示线」的位置，每分钟都在变。
    // 漏掉它 → 最后一节课期间（minutesToNext 恒为 null、currentIndex / phase / states 都不变）
    // 指示线整节课冻结不动，只在下课那一刻才跳到终点。
    if (a.progress !== next.progress) return false;
    if ((a.next?.id ?? null) !== (next.next?.id ?? null)) return false;
    if (a.today.length !== next.today.length) return false;
    if (next.states.join(',') !== a.states.join(',')) return false;
    // V1.12：实时模式下「今天被调课了」「轮换」「重读失败」都是要告诉老师的实情，
    // 变了就得重新广播（否则老师看到的还是上一帧的旧课表）。
    if ((a.source ?? 'imported') !== (next.source ?? 'imported')) return false;
    if (Boolean(a.adjustedToday) !== Boolean(next.adjustedToday)) return false;
    if (Boolean(a.hasRotation) !== Boolean(next.hasRotation)) return false;
    if ((a.liveError ?? null) !== (next.liveError ?? null)) return false;
    // 课表内容本身：实时模式下老师改了一节课（科目/时间变了）而节数不变时，
    // 上面那些字段全都一样，不比内容就发现不了变化。
    if (a.today.map((l) => `${l.id}|${l.start}|${l.end}|${l.subject ?? ''}`).join(',') !==
        next.today.map((l) => `${l.id}|${l.start}|${l.end}|${l.subject ?? ''}`).join(',')) {
      return false;
    }
    return true;
  }

  private emit(state: ScheduleState): void {
    for (const cb of this.listeners) {
      try {
        cb(state);
      } catch (err) {
        console.error('[schedule] 状态回调异常', err);
      }
    }
  }
}

/* ============================================================
 * 一、ClassIsland TimeLayout → 「上课时间点」列表（V1.9 产品口径）
 *
 * 为什么要读 ClassIsland 的作息，而不是自己存一份：
 * 「课表与时间的读取一律以 ClassIsland 为准」是这一版最硬的口径。作息（几点上课、
 * 一天几节、每节多长、课间多久）每学期只变一次，真正的差异只在科目——如果 AiBAR 再存
 * 一份作息，就会出现「AiBAR 里第 3 节 10:00 上课、ClassIsland 里 10:05」这种对不上的局面，
 * 老师要维护两套真相。所以 AiBAR 只把 TimeLayout 里的**上课时间点**读出来当骨架，
 * 按它展开成周一到周五的课表，自己不存作息参数。
 *
 * 为什么放在本文件：schedule-service 已经不 import electron / fs，能被 `node --test`
 * 直接指着编译产物跑单测；`classisland-*` 那三个文件同期由别人在改，这里只**用**它们的
 * 既有导出（fieldOf / entriesOf / toDayMinutes / toHHmm / subjectKeyOf），一个字都不改它们。
 *
 * 【V1.10 口径变更】作息读取**不再对外暴露 IPC 通道**，只有主进程自己调：铺开课表的 UI 已下线，
 * 现在唯一的消费方是「本节课许可协议」——它要用下课时间点算「距离下课还有几分钟」。
 * 因此 `extractTeachingTimePoints` 的导出签名保持不变，只是不再有渲染层经 IPC 打到它。
 *
 * 纪律：任何字段缺失、JSON 坏掉、结构对不上，一律不抛异常——返回 `ok:false` + 人话 reason，
 * 由渲染层退回「老师手填作息」。绝不在这里编一套默认作息顶上去（那正是本版删掉的东西）。
 * ============================================================ */

/**
 * 字段名别名表（与 classisland-parse 内部的表同源口径，但那边没导出常量，
 * 这里自建一份；大小写不敏感由 `fieldOf` 保证——ClassIsland 不同版本序列化命名策略变过）。
 */
const TL_ROOT_TIME_LAYOUTS = ['TimeLayouts', 'TimeLayout', 'TimeTables', 'Timetables'] as const;
const TL_ROOT_CLASS_PLANS = ['ClassPlans', 'ClassPlan', 'Schedules', 'Timetable'] as const;
const TL_ROOT_SUBJECTS = ['Subjects', 'Subject', 'Courses'] as const;
const TL_LAYOUT_ITEMS = ['Layouts', 'Items', 'TimePoints', 'Points'] as const;
const TL_LAYOUT_NAME = ['Name', 'Title'] as const;
const TL_ITEM_START = ['StartTime', 'Start', 'StartSecond', 'From'] as const;
const TL_ITEM_END = ['EndTime', 'End', 'EndSecond', 'To'] as const;
const TL_ITEM_TYPE = ['TimeType', 'Type', 'Kind'] as const;
/** 官方 `TimeLayoutItem.BreakName`（课间名称）；`BreakNameText` 是计算属性，档案里不落盘 */
const TL_ITEM_BREAKNAME = ['BreakName', 'BreakNameText', 'BreakTitle'] as const;
/** 时间点上可能带的「预填科目」：ClassIsland 用 `DefaultClassId` 指向 Subject 的 GUID */
const TL_ITEM_SUBJECT = ['DefaultClassId', 'DefaultSubjectId', 'DefaultClass', 'DefaultClassGuid'] as const;
const TL_PLAN_LAYOUT = ['TimeLayoutId', 'TimeLayout', 'LayoutId', 'TimeLayoutGuid'] as const;
const TL_PLAN_ENABLED = ['IsEnabled', 'Enabled'] as const;
const TL_PLAN_OVERLAY = ['IsOverlay', 'Overlay', 'IsOverlayClassPlan'] as const;
const TL_SUBJECT_NAME = ['Name', 'SubjectName', 'Title'] as const;

/** `TimeLayoutItem.TimeType`：0=上课（1=课间 2=分割线 3=行动） */
const TL_TIME_TYPE_CLASS = 0;

/** 夜课的判定门槛：18:00 之后开始、06:00 之前结束，才算「深夜开始 + 次日凌晨结束」 */
const NIGHT_START_MIN = 18 * 60;
const NIGHT_END_MIN = 6 * 60;

/** `TimeLayoutItem.TimeType` 收窄：数字、数字串、英文/中文枚举名都认；认不出按「上课」处理 */
function timeLayoutItemType(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return TL_TIME_TYPE_CLASS;
  if (/^\d+$/.test(s)) return Number(s);
  if (/split|divider|分隔|分割/i.test(s)) return 2;
  if (/break|课间|休息/i.test(s)) return 1;
  if (/action|行动/i.test(s)) return 3;
  if (/class|lesson|上课|课程/i.test(s)) return TL_TIME_TYPE_CLASS;
  return TL_TIME_TYPE_CLASS;
}

/** 安全取字符串（数字也当字符串用——有些版本把 GUID 序列化成别的形态） */
function textOf(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}

/** JSON 安全取对象 */
function objOf(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/** JSON 安全取数组（兼容「字典形态」：值就是元素） */
function arrayOf(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'object' && v !== null) return entriesOf(v).map(([, item]) => item);
  return [];
}

/** 布尔收窄：缺省时用 fallback（`IsEnabled` 默认 true、`IsOverlay` 默认 false） */
function boolOf(v: unknown, fallback: boolean): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return fallback;
}

/** 空 GUID / 全零 GUID：ClassIsland 用它表示「这个时间点没绑科目」 */
function isBlankGuid(s: string): boolean {
  const compact = s.replace(/[{}\-\s]/g, '');
  return compact === '' || /^0+$/.test(compact);
}

/** 看着像 GUID（8-4-4-4-12 或 32 位纯十六进制）：是的话就只能靠 Subjects 表反查名字了 */
function looksLikeGuid(s: string): boolean {
  const compact = s.replace(/[{}\-\s]/g, '');
  return /^[0-9a-f]{32}$/i.test(compact);
}

/** 一次「档案文本 → 上课时间点」的结果 */
export interface TimeLayoutExtractResult {
  ok: boolean;
  /** 时间表名称；读不到为空串 */
  layoutName: string;
  points: ScheduleTimePoint[];
  /**
   * fix4：官方 `TimeLayoutItem.TimeType === 1`（课间）区间。
   * 文档：https://api.docs.classisland.tech/api/ClassIsland.Shared.Models.Profile.TimeLayoutItem.html
   * 过去解析时把课间条目直接丢弃，phase 只能靠 `currentIndex > 0` 反推，
   * 于是「上课 / 课间 / 未连接」在不同窗口里各说各话。现在把权威区间保留下来。
   */
  breakIntervals: OfficialBreakInterval[];
  /** 人话原因（成功也有一句，直接展示） */
  reason: string;
}

/** 官方课间区间（`TimeType=1`），起止为 "HH:mm" */
export interface OfficialBreakInterval {
  start: string;
  end: string;
  /** `BreakNameText` / `BreakName`，可能为空串 */
  breakName: string;
}

/** 内部形态：先把起止统一成「当日分钟数（跨零点已展平到 >1440）」，排完序再转字符串 */
interface RawPoint {
  startMin: number;
  endMin: number;
  subject: SubjectKey | null;
  subjectName: string;
}

/** 从 Subjects 表里按 GUID 反查科目 */
function subjectOfPoint(
  item: Record<string, unknown>,
  subjectNames: ReadonlyMap<string, string>,
): { subject: SubjectKey | null; subjectName: string } {
  const raw = textOf(fieldOf(item, TL_ITEM_SUBJECT));
  if (!raw || isBlankGuid(raw)) return { subject: null, subjectName: '' };
  const byId = subjectNames.get(raw.toLowerCase());
  if (byId) {
    const key = subjectKeyOf(byId);
    // 认得出标准科目就用 key；认不出（「通用技术」「班会」）保留原名，别一律塞成「自习」
    return { subject: key, subjectName: key ? '' : byId };
  }
  // Subjects 表里没有：值可能就是科目名本身（手写 / 转换工具产物）
  if (!looksLikeGuid(raw)) {
    const key = subjectKeyOf(raw);
    return { subject: key, subjectName: key ? '' : raw };
  }
  return { subject: null, subjectName: '' };
}

/**
 * 挑一份时间表：
 * ① 调用方指定的 GUID 命中就用它（当前课表绑定的那份最贴近老师看到的作息）；
 * ② 否则取「启用且非临时层」的第一份课表绑定的时间表；
 * ③ 都没有就退化为 TimeLayouts 的第一项。
 */
function pickTimeLayout(
  root: Record<string, unknown>,
  layouts: ReadonlyArray<readonly [string, unknown]>,
  preferredLayoutId: string,
): readonly [string, unknown] {
  const want = preferredLayoutId.trim().toLowerCase();
  if (want) {
    const hit = layouts.find(([id]) => id === want);
    if (hit) return hit;
  }
  const plans = entriesOf(fieldOf(root, TL_ROOT_CLASS_PLANS));
  const usable = plans.filter(([, plan]) => {
    const obj = objOf(plan);
    return boolOf(fieldOf(obj, TL_PLAN_ENABLED), true) && !boolOf(fieldOf(obj, TL_PLAN_OVERLAY), false);
  });
  const ordered = usable.length > 0 ? usable : plans;
  for (const [, plan] of ordered) {
    const id = textOf(fieldOf(objOf(plan), TL_PLAN_LAYOUT)).toLowerCase();
    if (!id) continue;
    const hit = layouts.find(([layoutId]) => layoutId === id);
    if (hit) return hit;
  }
  return layouts[0];
}

/**
 * 从 ClassIsland 档案 JSON 文本里读出「上课时间点」列表
 * （`TimeLayout.Layouts` 里 `TimeType == 0` 的条目，按开始时间排序后 1 起编号）。
 *
 * @param profileText 档案文件全文（`Profiles/*.json`）
 * @param preferredLayoutId 优先使用的时间表 GUID（如当前课表绑定的那个）；不给则自动挑
 */
export function extractTeachingTimePoints(
  profileText: string,
  preferredLayoutId = '',
): TimeLayoutExtractResult {
  const empty = (reason: string, layoutName = ''): TimeLayoutExtractResult => ({
    ok: false,
    layoutName,
    points: [],
    breakIntervals: [],
    reason,
  });

  let root: unknown;
  try {
    root = JSON.parse(typeof profileText === 'string' ? profileText : '');
  } catch {
    return empty('ClassIsland 档案的 JSON 读不出来（可能不是档案文件）');
  }
  if (typeof root !== 'object' || root === null || Array.isArray(root)) {
    return empty('ClassIsland 档案的根节点不是一个对象，读不出作息');
  }
  const rootObj = root as Record<string, unknown>;

  const layouts = entriesOf(fieldOf(rootObj, TL_ROOT_TIME_LAYOUTS));
  if (layouts.length === 0) {
    return empty('这份档案里没有时间表（TimeLayouts），读不到作息');
  }

  /* ---------- Subjects 表：DefaultClassId → 科目名 ---------- */
  const subjectNames = new Map<string, string>();
  for (const [id, subject] of entriesOf(fieldOf(rootObj, TL_ROOT_SUBJECTS))) {
    const name = textOf(fieldOf(objOf(subject), TL_SUBJECT_NAME));
    if (id && name) subjectNames.set(id.toLowerCase(), name);
  }

  /* ---------- 选时间表 → 遍历条目，只留「上课」 ---------- */
  const [, picked] = pickTimeLayout(rootObj, layouts, preferredLayoutId);
  const pickedObj = objOf(picked);
  const layoutName = textOf(fieldOf(pickedObj, TL_LAYOUT_NAME));

  const raw: RawPoint[] = [];
  const breakIntervals: OfficialBreakInterval[] = [];
  for (const item of arrayOf(fieldOf(pickedObj, TL_LAYOUT_ITEMS))) {
    const obj = objOf(item);
    const itemType = timeLayoutItemType(fieldOf(obj, TL_ITEM_TYPE));
    if (itemType !== TL_TIME_TYPE_CLASS) {
      /**
       * fix4：官方 `TimeType=1`（课间）区间**不再丢弃**。
       * 过去只留上课时段，phase 只能靠 `currentIndex > 0` 猜，课间经常被显示成上课。
       */
      if (itemType === 1) {
        const bStart = toDayMinutes(fieldOf(obj, TL_ITEM_START));
        const bEnd = toDayMinutes(fieldOf(obj, TL_ITEM_END));
        if (bStart >= 0 && bEnd > bStart) {
          breakIntervals.push({
            start: toHHmm(bStart),
            end: toHHmm(bEnd),
            breakName: textOf(fieldOf(obj, TL_ITEM_BREAKNAME)),
          });
        }
      }
      continue;
    }

    const startMin = toDayMinutes(fieldOf(obj, TL_ITEM_START));
    const endRaw = toDayMinutes(fieldOf(obj, TL_ITEM_END));
    if (startMin < 0 || endRaw < 0) continue;

    /**
     * 结束不晚于开始：只有「深夜开始 + 次日凌晨结束」这种夜课算合法，
     * 其余（10:00→09:00 那种时间填反）直接丢弃——留着会撑出一节 23 小时的课，
     * 从早到晚一直判「正在上课」，悬浮球整夜静音（与 schedule-service 的既有口径一致）。
     */
    let endMin = endRaw;
    if (endRaw <= startMin) {
      const nightLesson = startMin >= NIGHT_START_MIN && endRaw <= NIGHT_END_MIN;
      if (!nightLesson) continue;
      endMin = endRaw + MINUTES_PER_DAY;
    }

    const { subject, subjectName } = subjectOfPoint(obj, subjectNames);
    raw.push({ startMin, endMin, subject, subjectName });
  }

  if (raw.length === 0) {
    const name = layoutName ? `「${layoutName}」` : '';
    return empty(`时间表${name}里没有可用的「上课」时段（TimeType=0）`, layoutName);
  }

  raw.sort((a, b) => a.startMin - b.startMin);
  const points: ScheduleTimePoint[] = raw.map((p, i) => ({
    start: toHHmm(p.startMin),
    end: toHHmm(p.endMin),
    index: i + 1,
    subject: p.subject,
    subjectName: p.subjectName,
  }));

  return {
    ok: true,
    layoutName,
    points,
    breakIntervals,
    reason: `已从 ClassIsland 的作息${layoutName ? `「${layoutName}」` : ''}读到 ${points.length} 个上课时间点、${breakIntervals.length} 个官方课间区间（TimeType=1）`,
  };
}

/**
 * fix4：判断当前时刻是否落在官方 `TimeType=1` 的课间区间内。
 * 供 `ipc.ts` 的课堂相位单一真源 `resolveUnifiedPhase` 使用。
 */
export function isNowInOfficialBreak(
  intervals: readonly OfficialBreakInterval[] | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!Array.isArray(intervals) || intervals.length === 0) return false;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  return intervals.some((it) => {
    const s = parseHm(it.start);
    const e = parseHm(it.end);
    if (s === null || e === null) return false;
    const end = e > s ? e : e + MINUTES_PER_DAY;
    return nowMin >= s && nowMin < end;
  });
}
