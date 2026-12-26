/**
 * 课表面板的纯逻辑（渲染层测试补强）。
 *
 * 为什么要抽出来：SchedulePanel.tsx 里承载业务判断的部分（摘要文案、时间轴节点占比、
 * 相位）与「怎么画」耦合在一起——改一个文案或阈值就要动几百行的组件，
 * 而且这些逻辑恰恰是最容易悄悄坏掉的地方：
 * - 摘要文案分四种情形（现在第几节 / 课间 / 放学 / 今天没课），分错了用户就被误导；
 * - 节点占比算错，时间轴就会挤成一团；
 * - 时间口径与主进程不一致，跨零点的夜课就会被算成负数。
 *
 * 抽到本文件后，这些判断变成**纯函数**：不碰 window / store / DOM，只依赖入参，
 * 于是可以在纯 Node 里直接跑单测（与 shared/lesson-time.ts 同一个套路）。
 *
 * V2.0 改版（产品口径重大变更：**AiBAR 完全不做课表**）：
 * 老师改课表只会去改 ClassIsland（第三方软件），AiBAR **只负责从 ClassIsland 读课表**。
 * 于是本文件的职责收缩成一件事：**只读展示**——
 * 摘要、时间轴节点占比、相位、空态、以及「未检测到 ClassIsland」的引导态。
 *
 * 已经**整段删除**的东西（不要再请回来）：
 * - 手填作息全套（`WeekTemplateConf` / `BLANK_WEEK_TEMPLATE` / `buildTemplatePeriods`
 *   / `templatePreviewText` / `manualSkeletonPoints` …）：AiBAR 不该替老师假设一份作息，
 *   作息的唯一真相在 ClassIsland 的 TimeLayout 里；
 * - 截图识别状态机全套（`RecognitionPhase` / `recognitionReducer` /
 *   `normalizeRecognizedLessons` …）：识别是为了「生成课表」，课表都不做了，识别没有落点；
 * - 「周模板一键铺开」「课表编辑器」对应的落盘逻辑；
 * - 课表骨架与星期工具（`toSkeletonPoints` / `expandPoints` / `appendWeekLessons`
 *   / `spreadStats` / `spreadToastText` / `SkeletonPoint` / `uniqueDays` / `daysLabel`
 *   / `affectedDays` / `sortWeekLessons` / `WEEK_TEMPLATE_DAYS` …）：它们是「铺开一周课表」
 *   这条流水线的工具，流水线本身已经删了，留着只会让人误以为还能生成课表；
 * - 行内校验与顺延窗口（`buildRowErrors` / `nextLessonWindow` / `reindexLessons`）：
 *   属于「逐行编辑课表」，只读展示不需要。
 *
 * 纪律：本文件只允许 import「类型」与 shared 下的纯常量模块；
 * 任何运行时依赖（window.aibar、zustand、CSS）都不许进来——否则纯 Node 测不了。
 */
import type {
  ClassIslandPhase,
  LessonState,
  ScheduleLesson,
  ScheduleSource,
  ScheduleState,
} from '../../../shared/types';
import { SUBJECT_LABEL } from '../../../shared/subjects';
import { lessonDurationMinutes, parseLessonHm } from '../../../shared/lesson-time';
import { currentLessonOf } from '../../../shared/schedule-current';

/** 星期下拉：0=周日 … 6=周六；-1=每天都上 */
export const WEEKDAY_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: -1, label: '每天' },
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 0, label: '周日' },
];

/** 每节课在时间轴上的状态文案（也是图例文案） */
export const STATE_LABEL: Record<LessonState, string> = {
  done: '已讲',
  current: '正在讲',
  next: '待备',
  upcoming: '未上',
};

/** 一天里首个起始时间 / 单节默认时长（分钟）：仅作通用常识值，不代表任何一所学校的作息 */
export const LESSON_DEFAULT_MIN = 40;
export const DAY_FIRST_START = '08:00';

/** 节点字号降级阈值：轴占比低于它就不显示完整文案（避免挤成一团） */
export const NODE_FULL_PCT = 14;
export const NODE_SHORT_PCT = 7;

/**
 * "HH:mm" → 当日分钟数；解析失败返回 -1。
 * 规则与主进程共用 shared/lesson-time：接受 "24:00"，
 * 跨零点的夜课按「深夜开始 + 凌晨结束」判定，两端口径不再分裂。
 */
export function toMinutes(hhmm: string): number {
  const v = parseLessonHm(hhmm);
  return v == null ? -1 : v;
}

/** 分钟数 → "HH:mm"，超出 23:59 的部分折回当日末尾 */
export function fromMinutes(total: number): string {
  const v = Math.max(0, Math.min(23 * 60 + 59, Math.round(total)));
  const h = Math.floor(v / 60);
  const m = v % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * 单节课的展示名。有 SubjectKey 走标准标签；无 SubjectKey 但有原始科目名时（如「通用技术」「班会」「体育」，
 * 从 ClassIsland 导入），显示原始名而不是一律当成「自习」，避免导入后科目名丢失。
 * 两者都没有（真正的空节）才回退到「自习」。
 */
export function subjectName(l: ScheduleLesson): string {
  if (l.subject) return SUBJECT_LABEL[l.subject];
  return l.subjectName?.trim() || '自习';
}

/** 星期数值 → 中文标签；-1（每天）与越界值都回退成「每天」 */
export function weekdayLabel(weekday: number): string {
  const hit = WEEKDAY_OPTIONS.find((o) => o.value === weekday);
  return hit ? hit.label : '每天';
}

/** 两节课的星期范围是否可能撞上（-1 表示每天都上，与任何一天都算重叠） */
export function weekdayOverlap(a: number, b: number): boolean {
  return a === -1 || b === -1 || a === b;
}

/** 节点悬停 / 点击时展示的完整信息 */
export function lessonTip(l: ScheduleLesson, state: LessonState): string {
  const parts = [`第 ${l.index} 节`, `${l.start}–${l.end}`, subjectName(l)];
  if (l.className) parts.push(l.className);
  if (l.topic) parts.push(`《${l.topic}》`);
  parts.push(weekdayLabel(l.weekday));
  parts.push(STATE_LABEL[state]);
  return parts.join(' · ');
}

/** 节点上显示多少字：宽 → 「3 物理」，中 → 「3」，窄 → 科目首字 */
export function nodeText(l: ScheduleLesson, pct: number): string {
  const name = subjectName(l);
  if (pct >= NODE_FULL_PCT) return `${l.index} ${name}`;
  if (pct >= NODE_SHORT_PCT) return String(l.index);
  return name.slice(0, 1);
}

/** 时间轴上的一个节点 */
export interface AxisItem {
  lesson: ScheduleLesson;
  /** 该节时长占全天跨度的百分比（用于决定节点上显示多少字） */
  pct: number;
  /** 用于 flexGrow 的时长权重（分钟） */
  minutes: number;
  state: LessonState;
}

/**
 * 时间轴的节点布局：宽度按该节时长占全天跨度的比例分配。
 *
 * 口径与组件里原实现逐字一致：
 * - 全天跨度 = 最晚结束 − 最早开始（至少 1，避免除零）；
 * - 时长用主进程同一套规则：跨零点的夜课（23:30→00:10）是 40 分钟，不是 -1400；
 * - 时间解析不出来的节按等分处理（pct = 100 / 节数），权重兜底为 1 分钟。
 */
export function buildAxisItems(schedule: ScheduleState): AxisItem[] {
  const list = schedule.today ?? [];
  const marks = list.map((l) => ({ s: toMinutes(l.start), e: toMinutes(l.end) }));
  const starts = marks.map((m) => m.s).filter((v) => v >= 0);
  const ends = marks.map((m) => m.e).filter((v) => v >= 0);
  const spanStart = starts.length > 0 ? Math.min(...starts) : 0;
  const spanEnd = ends.length > 0 ? Math.max(...ends) : 0;
  const span = Math.max(1, spanEnd - spanStart);
  return list.map((l, i) => {
    const s = marks[i].s;
    const e = marks[i].e;
    const ok = s >= 0 && e >= 0;
    const dur = ok ? lessonDurationMinutes(s, e) : 0;
    const minutes = dur > 0 ? dur : 1;
    const pct = ok ? Math.min(100, (minutes / span) * 100) : 100 / Math.max(1, list.length);
    return {
      lesson: l,
      pct,
      minutes,
      state: schedule.states?.[i] ?? 'upcoming',
    };
  });
}

/** 顶部摘要：现在第几节 + 下节什么时候（人话） */
export interface ScheduleSummary {
  currentText: string;
  nextText: string;
}

/**
 * 课表摘要文案。
 *
 * 分支顺序不能改（每一条都对应一种真实场景）：
 * 1. 今天一节都没有 → currentText 留空（空态卡片已经说了「今天没有课」，
 *    这里再补一句「今天的课上完了」会让两处文案互相打架）；
 * 2. 有当前节 → 「现在第 N 节 · 科目」；
 * 3. 课间 → 「现在是课间」；
 * 4. 放学 → 「今天的课上完了」；
 * 5. 其余 → 「当前不在上课时段」。
 */
export function buildSummary(schedule: ScheduleState): ScheduleSummary {
  const list = schedule.today ?? [];
  /**
   * fix22：当前节次的取法改为共用 `shared/schedule-current.ts`。
   *
   * 旧实现按 `currentIndex` 找：`list.find(l => l.index === currentIndex) ?? list[currentIndex - 1]`。
   * 但 `currentIndex` 是**节次号**而不是数组下标（ClassIsland 的节次号可以跳号，
   * 如 1/2/5），于是：
   *  - 节次号跳号时 `list[currentIndex - 1]` 可能是 undefined；
   *  - 节次号整体偏移时 find 命中的是**另一节**（数学课上显示语文）。
   * 更糟的是课间/放学时 `currentIndex` 仍留着上一节课的值 —— 于是课间还显示
   * 「现在第 1 节 · 语文」，看起来像还在上课。
   *
   * 现在统一按 `states` 里的 'current' 找（与 `today` 同序同长，无需索引换算），
   * 找不到（确实没在上课）才按节次号兜底。口径与主进程完全一致。
   */
  const cur = currentLessonOf(schedule) ?? undefined;
  let currentText = '';
  if (list.length === 0) {
    currentText = '';
  } else if (cur) {
    currentText = `现在第 ${cur.index} 节 · ${subjectName(cur)}`;
  } else if (schedule.phase === 'breaking') {
    currentText = '现在是课间';
  } else if (schedule.phase === 'after-school') {
    currentText = '今天的课上完了';
  } else {
    currentText = '当前不在上课时段';
  }
  let nextText = '';
  if (schedule.next) {
    const tail = schedule.minutesToNext != null ? `（还有 ${schedule.minutesToNext} 分钟）` : '';
    nextText = `下节 ${schedule.next.start} ${subjectName(schedule.next)}${tail}`;
  }
  return { currentText, nextText };
}

/** 顶栏 now/next 预览条的相位（驱动态点颜色，仅用既有 token） */
export type NowPhase = 'on-class' | 'breaking' | 'after-school' | 'idle';

/** 未启用课表时一律是 idle（没有态点颜色可言） */
export function buildNowPhase(enabled: boolean, phase: ClassIslandPhase): NowPhase {
  if (!enabled) return 'idle';
  if (phase === 'on-class') return 'on-class';
  if (phase === 'breaking') return 'breaking';
  if (phase === 'after-school') return 'after-school';
  return 'idle';
}

/** 顶栏「今天 N 节 / 未启用」那一行 */
export function headNote(enabled: boolean, todayCount: number): string {
  return enabled ? `今天 ${todayCount} 节` : '未启用';
}

/**
 * V1.12「课表来源」徽标的文案（空串 = 不显示徽标）。
 *
 * 为什么要有它：老师改课/调课是在 ClassIsland 里改的，AIBAR 读的是档案。
 * 读实时模式时得让老师知道「现在看到的是 ClassIsland 里的最新课表」，
 * 否则他会以为 AiBAR 存了一份自己的课表。
 *
 * - `classisland` → 「实时读取 ClassIsland」
 * - `imported` / 字段缺失 → 「已导入的课表」（老用户看到的就是这个，行为不变）
 */
export function sourceBadgeText(source: ScheduleSource | undefined): string {
  return source === 'classisland' ? '实时读取 ClassIsland' : '已导入的课表';
}

/**
 * V1.12「今天课表被调过」的提示（空串 = 不提示）。
 *
 * - 今天被 ClassIsland 临时调课了 → 一句人话提醒（老师会奇怪「怎么今天的课变了」）
 * - 实时读取失败 → 一句人话说明「现在用的是已导入的课表」
 * - 其余 → 空串（不打扰）
 */
export function liveNoticeText(state: ScheduleState): string {
  if (state.liveError) return state.liveError;
  if (state.adjustedToday) return '今天的课表在 ClassIsland 里被调过了';
  return '';
}

/** 空态占位的两种情形（其余情况不渲染空态，时间轴照常显示） */
export type EmptyStateKind = 'disabled' | 'no-lessons';

/**
 * 空态文案。
 *
 * 两条文案都不再提「添加一节 / 录入」——AiBAR 已经没有自建课表的能力，
 * 课表只能从 ClassIsland 读，指引必须指向 ClassIsland，不能指向一个不存在的按钮。
 */
export const EMPTY_STATE_TEXT: Record<EmptyStateKind, { title: string; sub: string }> = {
  disabled: {
    title: '课表还没开启',
    sub: '开启后 AiBAR 才知道「下节是什么」——先打开下面的「启用课表」开关，再从 ClassIsland 导入课表。',
  },
  'no-lessons': {
    title: '今天没有课',
    sub: '课表来自 ClassIsland：今天没课通常是周末或节假日，不用管；也可以点上面的「导入课表」重新读一次。',
  },
};

/**
 * 今天没课时说「今天没有课」、上完课时说「今天的课上完了」——两件事必须分开。
 * 主进程在今天一节都没有时也会给 phase='after-school'，若按 phase 判断，
 * 周末早上 8 点打开就会显示「今天的课都上完了」，纯误导。
 */
export function emptyStateKind(enabled: boolean, todayCount: number): EmptyStateKind | null {
  if (!enabled) return 'disabled';
  if (todayCount === 0) return 'no-lessons';
  return null;
}

/** 当前时间指示线的位置（百分比）；没有进度时返回 null（不画线） */
export function progressPercent(progress: number | null): number | null {
  return progress != null ? Math.max(0, Math.min(1, progress)) * 100 : null;
}

/* ============================================================
 * 「未检测到 ClassIsland」引导态（V2.0）
 *
 * 产品口径：**AiBAR 完全不做课表**——老师改课表只会去改 ClassIsland，
 * AiBAR 只负责从 ClassIsland 读课表。所以「读不到」的时候，
 * 面板不许显示一片空白、也不许暗示「你自己录一节吧」，只能说清两件事：
 *   ① 课表来自 ClassIsland，AiBAR 自己不存；
 *   ② 老师下一步该做什么（装 / 打开 ClassIsland → 回设置页点「导入课表」）。
 *
 * 判定口径（不能说谎）：
 * - 「读得到」的证据有两个：ClassIsland 的作息读回来了，或今天确实有课；
 * - 还在读（classislandOk === null）时**不判定**——否则每次打开设置页都会闪一下
 *   「未检测到 ClassIsland」，老师会被这句吓到；
 * - 作息读回来了但今天没课（周末 / 节假日）**不算读不到**：那是真的没课，
 *   交给「今天没有课」空态去说，说「未检测到 ClassIsland」是句假话。
 * ============================================================ */

/** 引导态的两种情形；`null` = 读到了数据，正常走只读展示 */
export type MissingClassIslandKind = 'not-enabled' | 'no-data';

/** 引导态主文案 */
export const MISSING_CLASSISLAND_TITLE = '未检测到 ClassIsland';

/**
 * 引导态副文案：先说清「AiBAR 自己不存课表」，再给出下一步。
 * 「上面的「导入课表」」指的就是设置页里挂在课表面板上方的「本机 ClassIsland」卡片。
 */
export const MISSING_CLASSISLAND_TEXT: Record<MissingClassIslandKind, string> = {
  'not-enabled':
    'AiBAR 自己不存课表，课表只能从 ClassIsland 读。请先安装并打开 ClassIsland，再打开下面的「启用课表」开关，然后点上面「本机 ClassIsland」里的「导入课表」。',
  'no-data':
    'AiBAR 自己不存课表，课表只能从 ClassIsland 读。请先安装并打开 ClassIsland（并确认它的课表已经配好），再点上面「本机 ClassIsland」里的「导入课表」。',
};

/**
 * 要不要显示「未检测到 ClassIsland」引导态。
 *
 * @param enabled 课表开关（settings.schedule.enabled）
 * @param todayCount 今天的节次数
 * @param classislandOk ClassIsland 的作息读回来了吗；`null` = 还没读回来（正在读）
 */
export function missingClassIslandKind(
  enabled: boolean,
  todayCount: number,
  classislandOk: boolean | null,
): MissingClassIslandKind | null {
  // 开关没开：先引导老师开开关，读不读得到是下一步的事
  if (!enabled) return 'not-enabled';
  // 读得到的两种证据：作息读回来了，或今天确实有课
  if (classislandOk === true || todayCount > 0) return null;
  // 还在读：不判定，避免闪一下「未检测到」
  if (classislandOk === null) return null;
  return 'no-data';
}
