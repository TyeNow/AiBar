/**
 * ClassIsland 课表档案解析（主进程，纯函数）——不 import electron、不碰文件系统。
 *
 * 一个函数吃「档案 JSON 文本」+「本周周次」，吐出：
 * ① 本周实际要上的课（`lessons`）
 * ② 被跳过的课 + 原因（`skipped`：单双三周不是本周 / 课表停用 / 临时层 / 课表群不符 / 同一天被更高优先级课表覆盖）
 * ③ 时间解析失败的条目（`timeIssues`）
 * ④ 每份课表的解析摘要（`plans`）
 * ⑤ 降级与兼容提示（`warnings` / `unknownRootKeys`）
 *
 * 结构与语义依据（ClassIsland 仓库 commit 3fc7dc8c，逐条对照源码，不是猜的）：
 * - `ClassIsland.Shared/Models/Profile/Profile.cs`
 *   `{ Name, TimeLayouts: Guid→TimeLayout, ClassPlans: Guid→ClassPlan, Subjects: Guid→Subject,
 *      ClassPlanGroups, SelectedClassPlanGroupId, OrderedSchedules, TempClassPlanId, ... }`
 * - `ClassIsland.Shared/Models/Profile/ClassPlan.cs`
 *   `{ Name, TimeLayoutId: Guid, TimeRule: TimeRule, Classes: ClassInfo[], IsEnabled, IsOverlay, AssociatedGroup }`
 * - `ClassIsland.Shared/Models/Profile/ClassInfo.cs`
 *   `{ SubjectId: Guid, IsEnabled（默认 true）, IsChangedClass }`；`Index` / `CurrentTimeLayoutItem` 都是 `[JsonIgnore]`
 *   → **Classes 的第 n 项对应 `Layouts` 里第 n 个 `TimeType == 0` 的时间点**（`CurrentTimeLayoutItem` 就是这么取的）
 * - `ClassIsland.Shared/Models/Profile/TimeLayoutItem.cs`
 *   `{ StartTime: TimeSpan, EndTime: TimeSpan, TimeType: int（0=上课 1=课间 2=分割线 3=行动）, BreakName, IsHideDefault }`
 *   TimeSpan 由 System.Text.Json 序列化成 `"HH:mm:ss"`；旧版还有 `StartSecond` / `EndSecond`（秒数）
 * - `ClassIsland.Shared/Models/Profile/Subject.cs`：`{ Name, Initial, TeacherName, IsOutDoor }`
 * - `ClassIsland.Shared/Models/Profile/ClassPlanGroup.cs`
 *   `DefaultGroupGuid = ACAF4EF0-E261-4262-B941-34EA93CB4369`，`GlobalGroupGuid = Guid.Empty`
 * - `ClassIsland/Services/LessonsService.cs` → `CheckClassPlan()`：
 *   临时层 / 停用 / 星期不符 / 课表群不符 → 不上；`WeekCountDiv == 0` → 每周都上；
 *   否则要求 `WeekCountDiv == 本周在周期里的位置`
 *
 * 纪律：任何字段缺失、类型不对、JSON 坏掉都**不抛异常**，一律降级并把「解析到了什么」如实返回。
 */

import type { ScheduleLesson, SubjectKey } from '../shared/types';
import { SUBJECT_LABEL } from '../shared/subjects';
import {
  describeCycle,
  makeWeekResolution,
  planActiveInWeek,
  type WeekResolution,
} from './classisland-week';

/* ============================================================ */
/* 结构建模（全部 unknown + 收窄，避免 any）                        */
/* ============================================================ */

/** 任意 JSON 对象 */
export type JsonObject = Record<string, unknown>;

/** ClassIsland 全局课表群 GUID（`ClassPlanGroup.GlobalGroupGuid = Guid.Empty`） */
export const GLOBAL_GROUP_ID = '00000000-0000-0000-0000-000000000000';

/** ClassIsland 默认课表群 GUID（`ClassPlanGroup.DefaultGroupGuid`） */
export const DEFAULT_GROUP_ID = 'acaf4ef0-e261-4262-b941-34ea93cb4369';

/** `TimeLayoutItem.TimeType`：0=上课 */
export const TIME_TYPE_CLASS = 0;

/** 一天分钟数 */
const MINUTES_PER_DAY = 24 * 60;

/** 单节最长时间上限（分钟）：超过它多半是「跨零点写错」，记录 issue 但仍保留 */
const MAX_SANE_LESSON_MIN = 12 * 60;

/** 允许的最大分钟值（跨零点 + 一日前缀） */
const MAX_MINUTES = 2 * MINUTES_PER_DAY;

/* ============================================================ */
/* 字段名别名表（容错：不同版本字段名可能不同）                       */
/* ============================================================ */

const ROOT_TIME_LAYOUTS = ['TimeLayouts', 'TimeLayout', 'TimeTables', 'Timetables'] as const;
const ROOT_CLASS_PLANS = ['ClassPlans', 'ClassPlan', 'Schedules', 'Timetable'] as const;
const ROOT_SUBJECTS = ['Subjects', 'Subject', 'Courses'] as const;
const ROOT_GROUPS = ['ClassPlanGroups', 'Groups'] as const;
const ROOT_SELECTED_GROUP = ['SelectedClassPlanGroupId', 'SelectedClassPlanGroup', 'CurrentClassPlanGroupId'] as const;
const ROOT_ORDERED = ['OrderedSchedules', 'OrderedSchedule', 'ReservedSchedules'] as const;
const ROOT_TEMP_PLAN = ['TempClassPlanId', 'TemporaryClassPlanId'] as const;
const ROOT_NAME = ['Name', 'ProfileName'] as const;

const LAYOUT_ITEMS = ['Layouts', 'Items', 'TimePoints', 'Points'] as const;
const LAYOUT_NAME = ['Name', 'Title'] as const;

const ITEM_START = ['StartTime', 'Start', 'StartSecond', 'From'] as const;
const ITEM_END = ['EndTime', 'End', 'EndSecond', 'To'] as const;
const ITEM_TYPE = ['TimeType', 'Type', 'Kind'] as const;

const PLAN_NAME = ['Name', 'Title', 'PlanName'] as const;
const PLAN_LAYOUT = ['TimeLayoutId', 'TimeLayout', 'LayoutId', 'TimeLayoutGuid'] as const;
const PLAN_RULE = ['TimeRule', 'Rule', 'WeekRule'] as const;
const PLAN_CLASSES = ['Classes', 'ClassInfos', 'Lessons', 'Courses'] as const;
const PLAN_ENABLED = ['IsEnabled', 'Enabled'] as const;
const PLAN_OVERLAY = ['IsOverlay', 'Overlay', 'IsOverlayClassPlan'] as const;
const PLAN_GROUP = ['AssociatedGroup', 'GroupId', 'Group', 'ClassPlanGroupId'] as const;

const RULE_DAY = ['WeekDay', 'DayOfWeek', 'Weekday', 'Day'] as const;
const RULE_DIV = ['WeekCountDiv', 'WeekDiv', 'WeekIndex', 'Week'] as const;
const RULE_TOTAL = ['WeekCountDivTotal', 'WeekDivTotal', 'WeekCountTotal', 'WeekTotal'] as const;

const CLASS_SUBJECT = ['SubjectId', 'Subject', 'CourseId', 'SubjectGuid'] as const;
const CLASS_ENABLED = ['IsEnabled', 'Enabled'] as const;
const CLASS_CHANGED = ['IsChangedClass', 'IsChanged', 'Changed'] as const;

const SUBJECT_NAME = ['Name', 'SubjectName', 'Title'] as const;
const SUBJECT_INITIAL = ['Initial', 'ShortName', 'Abbr'] as const;

/* ============================================================ */
/* 小工具（纯函数）                                              */
/* ============================================================ */

function isObject(v: unknown): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function objOf(v: unknown): JsonObject {
  return isObject(v) ? v : {};
}

function arrOf(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function strOf(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** 数字收窄：认 number 与「纯数字字符串」，认不出返回 null */
function numOf(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 布尔收窄：认 true/false、"true"/"false"、0/1；认不出返回 null（区别于 false） */
function boolOf(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return null;
}

/**
 * 大小写不敏感地取字段。
 * ClassIsland 不同版本的序列化命名策略变过（`TimeLayouts` / `timeLayouts`），
 * 硬编码单一写法会在真机上「文件读到了却解析成空」，所以统一走别名 + 忽略大小写。
 */
export function fieldOf(obj: JsonObject, names: readonly string[]): unknown {
  /**
   * 按**候选优先级**取字段，而不是按 JSON 里的键出现顺序。
   *
   * ## 这个 bug 让「ClassIsland 课堂模式」整体不可用（实测坐实）
   *
   * ClassIsland 2.x 的 `TimeLayoutItem` 同时序列化两个时间字段：
   *   `{ "StartSecond": "", "EndSecond": "", "StartTime": "07:20:00", "EndTime": "07:50:00", ... }`
   * 对象键顺序里 `StartSecond` 在前。原实现遍历对象键、命中即返回，于是**永远拿到空串**，
   * `StartTime` 一次也没被读过。
   *
   * 实测后果（真实档案 `data/Profiles/Default.json`，ClassIsland 2.0.0.2）：
   *   counts: { plans: 19, appliedPlans: 0, slots: 242, lessons: 0, timeErrors: 77 }
   *   77 个节次全部 `bad-start`（rawStart: ""）→ 课表展开成 0 条
   *   → 主动模式拿不到「现在哪节课 / 上什么科目」→ 老师看到的「识别不了课堂模式」
   *
   * 修两处：
   * 1. 遍历 `names`（调用方已按优先级排好：`StartTime` 在 `StartSecond` 之前）；
   * 2. **空串 / null 视为「没有这个值」**，继续找下一个候选 ——
   *    否则旧版档案里 `StartTime` 恰好为空时又会卡住。
   */
  const byLower = new Map<string, unknown>();
  for (const [k, v] of Object.entries(obj)) byLower.set(k.toLowerCase(), v);
  for (const n of names) {
    const key = n.toLowerCase();
    if (!byLower.has(key)) continue;
    const v = byLower.get(key);
    if (v === '' || v == null) continue; // 空值不算命中，继续下一个候选
    return v;
  }
  return undefined;
}

/** GUID / id 统一小写比较（ClassIsland 落盘大小写不保证稳定） */
function normId(v: unknown): string {
  return strOf(v).toLowerCase();
}

/**
 * 把「字典或数组」统一成 [id, value] 列表。
 * - 对象：键即 id（ClassIsland 的真实形态：`{ "<GUID>": {...} }`）
 * - 数组：元素里找 `Id` / `Guid`，找不到就用 `#序号` 兜底（手写/转换工具产物）
 */
export function entriesOf(v: unknown): Array<[string, unknown]> {
  if (Array.isArray(v)) {
    return v.map((item, index) => {
      const obj = objOf(item);
      const id = normId(fieldOf(obj, ['Id', 'Guid', 'Key'])) || `#${index}`;
      return [id, item] as [string, unknown];
    });
  }
  if (isObject(v)) {
    return Object.entries(v).map(([key, value]) => [normId(key), value] as [string, unknown]);
  }
  return [];
}

/**
 * .NET TimeSpan / 旧版秒数字符串 → 当日分钟数。
 *
 * 认得五种写法：
 * - `"HH:mm:ss"`（System.Text.Json 序列化 TimeSpan 的标准形态）
 * - `"HH:mm"`
 * - `"d.HH:mm:ss"`（带天数前缀，跨零点）
 * - `"HH:mm:ss.ffff"`（带小数秒）
 * - 纯数字（number 或数字串）：按「秒」处理，旧版 `StartSecond` / `EndSecond` 的语义
 *
 * 解析不出来（或超出 0..2880 分钟）返回 -1。返回 1440 表示当日 24:00，>1440 表示跨到次日。
 */
export function toDayMinutes(v: unknown): number {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) return -1;
    return normalizeMinutes(Math.round(v / 60));
  }
  const raw = strOf(v);
  if (!raw) return -1;
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    if (!Number.isFinite(seconds)) return -1;
    return normalizeMinutes(Math.round(seconds / 60));
  }
  const m = /^(?:(\d+)\.)?(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(raw);
  if (!m) return -1;
  const days = m[1] ? Number(m[1]) : 0;
  const h = Number(m[2]);
  const mi = Number(m[3]);
  if (!Number.isFinite(h) || !Number.isFinite(mi) || mi > 59) return -1;
  const total = days * MINUTES_PER_DAY + h * 60 + mi;
  return normalizeMinutes(total);
}

function normalizeMinutes(total: number): number {
  if (!Number.isFinite(total) || total < 0 || total > MAX_MINUTES) return -1;
  return Math.round(total);
}

/** 分钟数 → "HH:mm"（超过一天的部分按次日时间折算回 00:00-23:59） */
export function toHHmm(min: number): string {
  const rounded = Math.round(Number.isFinite(min) ? min : 0);
  const v = ((rounded % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const h = Math.floor(v / 60);
  const m = v % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * 科目名 → AiBAR SubjectKey。
 * 底表复用主进程与渲染层共用的 SUBJECT_LABEL，保证「课表写物理、别处显示 physics」这类错不再发生。
 * 认不出返回 null（课表里的 null = 自习/空节，这一节本身仍保留）。
 */
const SUBJECT_BY_NAME = new Map<string, SubjectKey>();
for (const [key, label] of Object.entries(SUBJECT_LABEL) as Array<[SubjectKey, string]>) {
  if (label) SUBJECT_BY_NAME.set(label, key);
}
/** 学校里常见的别名写法 */
const SUBJECT_ALIASES: ReadonlyArray<[string, SubjectKey]> = [
  ['外语', 'english'],
  ['道德与法治', 'politics'],
  ['道法', 'politics'],
  ['思想政治', 'politics'],
  ['思政', 'politics'],
  ['政治(道法)', 'politics'],
];
for (const [name, key] of SUBJECT_ALIASES) SUBJECT_BY_NAME.set(name, key);

/** 明确「不是文化课」的名字：映射到 null（自习/空节）而不是把这一节丢掉 */
const BLANK_SUBJECT_NAMES = new Set([
  '体育',
  '音乐',
  '美术',
  '信息',
  '信息技术',
  '自习',
  '课间休息',
  '休息',
  '???',
]);

export function subjectKeyOf(name: unknown): SubjectKey | null {
  const n = strOf(name);
  if (!n) return null;
  if (BLANK_SUBJECT_NAMES.has(n)) return null;
  const direct = SUBJECT_BY_NAME.get(n);
  if (direct) return direct;
  // 退一步：包含即认（如「高中物理」「物理（必修一）」）
  for (const [label, key] of SUBJECT_BY_NAME) {
    if (n.includes(label)) return key;
  }
  return null;
}

/** 稳定 id：同一天同一时间同一科目的课，每次导入都得到同一个 id，便于去重与 diff */
export function lessonId(weekday: number, startMin: number, subject: SubjectKey | null): string {
  return `ci-${weekday}-${toHHmm(startMin).replace(':', '')}-${subject ?? 'none'}`;
}

/** 星期中文名（下标 = .NET DayOfWeek） */
const WEEKDAY_NAME: readonly string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 从课表名推断星期（"周一课表" / "Monday" / "三"），用于 TimeRule.WeekDay 缺失时降级 */
export function weekdayFromName(name: unknown): number | null {
  const s = strOf(name);
  if (!s) return null;
  const cn = /周\s*([一二三四五六日天])/.exec(s) ?? /(?:^|[^一二三四五六日天])([一二三四五六日天])\s*课/.exec(s);
  if (cn) {
    const map: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
    const day = map[cn[1]];
    return typeof day === 'number' ? day : null;
  }
  const en = /\b(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day)?\b/i.exec(s);
  if (en) {
    const map: Record<string, number> = {
      sun: 0,
      mon: 1,
      tue: 2,
      tues: 2,
      wed: 3,
      thu: 4,
      thur: 4,
      thurs: 4,
      fri: 5,
      sat: 6,
    };
    const day = map[en[1].toLowerCase()];
    return typeof day === 'number' ? day : null;
  }
  return null;
}

/** `TimeLayoutItem.TimeType` 收窄：数字、数字串、英文/中文枚举名都认；认不出按「上课」处理 */
function timeTypeOf(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  const s = strOf(v);
  if (!s) return TIME_TYPE_CLASS;
  if (/^\d+$/.test(s)) return Number(s);
  if (/split|divider|分隔|分割/i.test(s)) return 2;
  if (/break|课间|休息/i.test(s)) return 1;
  if (/action|行动/i.test(s)) return 3;
  if (/class|lesson|上课|课程/i.test(s)) return 0;
  return TIME_TYPE_CLASS;
}

/* ============================================================ */
/* 对外数据结构                                                  */
/* ============================================================ */

/** 解析出来的一节课（转成 `ScheduleLesson` 之前的中间形态） */
export interface ParsedLesson {
  weekday: number;
  /** 开始（当日分钟数） */
  startMin: number;
  /** 结束（当日分钟数；跨零点时 > 1440） */
  endMin: number;
  /** 在该课表内的节次序号（`Layouts` 里第 n 个 TimeType==0） */
  index: number;
  subject: SubjectKey | null;
  /** ClassIsland 里写的原始科目名（认不出 SubjectKey 时仍能显示真名） */
  subjectName: string;
  planName: string;
  /** 来源课表 id（档案里的 GUID） */
  planId: string;
  /** 轮换序号：0=不轮换；n=第 n 周 */
  weekCountDiv: number;
  /** 轮换总周数 */
  weekCountDivTotal: number;
  /** 本周在这份课表周期里的位置（1-based）；不轮换为 null */
  weekPosition: number | null;
  /** `ClassInfo.IsChangedClass`：临时换课 */
  changed: boolean;
  /** 是否跨零点 */
  crossesMidnight: boolean;
}

/** 被跳过的课表 / 课的原因 */
export type SkipReason =
  | 'week'
  | 'disabled'
  | 'overlay'
  | 'group'
  | 'overlap'
  | 'no-weekday'
  | 'no-time-layout'
  | 'no-slots'
  | 'ordered-override'
  | 'temp-plan';

/** 一条「被跳过」的解释（供 UI 展示「哪些课因为单双周被跳过」） */
export interface SkippedPlan {
  planId: string;
  planName: string;
  /** 该课表对应星期几（-1 表示无法确定） */
  weekday: number;
  weekCountDiv: number;
  weekCountDivTotal: number;
  /** 本周在该课表周期里的位置；不轮换为 null */
  weekPosition: number | null;
  /** 课表里有几节有效课（被跳过的规模） */
  lessonCount: number;
  reason: SkipReason;
  /** 人话说明 */
  detail: string;
}

/** 一条时间解析失败记录（供 UI 展示「哪些课时间解析失败」） */
export interface TimeIssue {
  planId: string;
  planName: string;
  /** `Layouts` 里的下标（0-based，含非上课时间点） */
  layoutIndex: number;
  /** 该条时间点的序号（TimeType==0 的第几节，1-based） */
  slotIndex: number;
  rawStart: string;
  rawEnd: string;
  reason: 'bad-start' | 'bad-end' | 'zero-length' | 'too-long';
  detail: string;
}

/** 每份课表的解析摘要 */
export interface PlanSummary {
  id: string;
  name: string;
  /** 星期几；无法确定为 null */
  weekday: number | null;
  weekCountDiv: number;
  weekCountDivTotal: number;
  weekPosition: number | null;
  /** 本周是否采用这份课表（最终被导入的） */
  applied: boolean;
  skipReason: SkipReason | null;
  /** 时间表里的上课时段数 */
  slotCount: number;
  /** `Classes` 条目数 */
  classCount: number;
  isOverlay: boolean;
  isEnabled: boolean;
  groupId: string;
  timeLayoutId: string;
  timeLayoutName: string;
  /** 人话描述，可直接展示（如「周一 单周」） */
  label: string;
}

/** 完全解析结果（供 UI 做「解析到了什么」的解释） */
export interface ParsedProfile {
  ok: boolean;
  /** 失败原因（ok=true 时为 null） */
  error: 'bad-json' | 'not-object' | 'no-class-plans' | null;
  /** 失败原因（人话） */
  errorText: string;
  profileName: string;
  /** 本周实际要上的课（已按周次 / 课表群 / 优先级过滤、去重、排序） */
  lessons: ParsedLesson[];
  /** 被跳过的课表（含单双三周跳过） */
  skipped: SkippedPlan[];
  /** 时间解析失败条目 */
  timeIssues: TimeIssue[];
  /** 每份课表的摘要 */
  plans: PlanSummary[];
  warnings: string[];
  /** 顶层认不出的字段名（版本差异提示） */
  unknownRootKeys: string[];
  counts: {
    plans: number;
    appliedPlans: number;
    slots: number;
    lessons: number;
    skippedByWeek: number;
    skippedByOther: number;
    timeErrors: number;
  };
  week: WeekResolution;
  /** 档案里是否出现单/双/多周轮换（UI 可据此显示「本课表含单双周」） */
  hasRotation: boolean;
  /** 检测到的「今天有预定调课」条数（OrderedSchedules），未应用到周课表但如实报出 */
  orderedScheduleCount: number;
  /** 检测到临时课表（TempClassPlanId） */
  tempPlanDetected: boolean;
  /**
   * V1.12：**今天的课表确实被调过了**（`OrderedSchedules` 里键=今天日期的条目指向的那份
   * 课表，已经顶替了常规周课表）。
   *
   * 为什么单独给一个字段：`orderedScheduleCount` 只是「档案里有几条调课记录」，
   * 跟「今天这一天的课到底被换了没有」不是一回事（那条记录可能是下周的）。
   * 上层（ScheduleState / UI）要回答的是后者。
   */
  adjustedToday: boolean;
}

/** 解析选项 */
export interface ParseOptions {
  /** 本周周次解析结果；不传则按「第 1 周」降级（`fallback`） */
  week?: WeekResolution;
  /** 用于解释「今天有什么调课」的参考日期，默认今天 */
  referenceDate?: Date;
  /**
   * 是否把 `OrderedSchedules`（预定调课）应用到本周课表，默认 false。
   * 默认不应用：那是**某一天**的覆盖，把它烘进周课表会污染其它周。
   */
  honorOrderedSchedules?: boolean;
}

/* ============================================================ */
/* 内部：时间点 → 时段                                           */
/* ============================================================ */

interface SlotParse {
  layoutIndex: number;
  slotIndex: number;
  startMin: number;
  endMin: number;
  ok: boolean;
  issue: Omit<TimeIssue, 'planId' | 'planName'> | null;
}

function parseSlot(item: unknown, layoutIndex: number, slotIndex: number): SlotParse {
  const obj = objOf(item);
  const rawStart = String(fieldOf(obj, ITEM_START) ?? '');
  const rawEnd = String(fieldOf(obj, ITEM_END) ?? '');
  const startMin = toDayMinutes(fieldOf(obj, ITEM_START));
  let endMin = toDayMinutes(fieldOf(obj, ITEM_END));
  const base = { layoutIndex, slotIndex, startMin, endMin, rawStart, rawEnd };
  if (startMin < 0) {
    return {
      ...base,
      ok: false,
      issue: {
        layoutIndex,
        slotIndex,
        rawStart,
        rawEnd,
        reason: 'bad-start',
        detail: `第 ${slotIndex} 节的开始时间读不出来（原值「${rawStart}」）`,
      },
    };
  }
  if (endMin < 0) {
    return {
      ...base,
      ok: false,
      issue: {
        layoutIndex,
        slotIndex,
        rawStart,
        rawEnd,
        reason: 'bad-end',
        detail: `第 ${slotIndex} 节的结束时间读不出来（原值「${rawEnd}」）`,
      },
    };
  }
  // 起止相同 = 零长度（ClassIsland 的「分割线」就是这种写法，不该被当成跨零点的 24 小时）
  if (endMin === startMin) {
    return {
      ...base,
      ok: false,
      issue: {
        layoutIndex,
        slotIndex,
        rawStart,
        rawEnd,
        reason: 'zero-length',
        detail: `第 ${slotIndex} 节的起止时间相同（${toHHmm(startMin)} - ${toHHmm(endMin)}）`,
      },
    };
  }
  // 跨零点：ClassIsland 的 TimeSpan 只表示「一天内的时间」，跨零点的课会写成 23:50 → 00:10
  if (endMin < startMin) {
    const shifted = endMin + MINUTES_PER_DAY;
    if (shifted <= startMin) {
      return {
        ...base,
        ok: false,
        issue: {
          layoutIndex,
          slotIndex,
          rawStart,
          rawEnd,
          reason: 'zero-length',
          detail: `第 ${slotIndex} 节的起止时间相同（${toHHmm(startMin)} - ${toHHmm(endMin)}）`,
        },
      };
    }
    endMin = shifted;
  }
  const duration = endMin - startMin;
  if (duration > MAX_SANE_LESSON_MIN) {
    // 仍然保留，但记一条 issue：多半是「结束时间写成次日凌晨却没跨零点标记」
    return {
      ...base,
      endMin,
      ok: true,
      issue: {
        layoutIndex,
        slotIndex,
        rawStart,
        rawEnd,
        reason: 'too-long',
        detail: `第 ${slotIndex} 节长达 ${Math.round(duration / 60)} 小时（${toHHmm(startMin)} - ${toHHmm(endMin % MINUTES_PER_DAY)}）`,
      },
    };
  }
  return { ...base, endMin, ok: true, issue: null };
  // crosses 仅用于语义说明，lesson 里由 endMin > 1440 推导
}

/* ============================================================ */
/* 主解析                                                        */
/* ============================================================ */

/** 空解析结果（解析失败时也保证字段齐全，UI 不用做 null 判断） */
function emptyProfile(week: WeekResolution, error: ParsedProfile['error'], errorText: string): ParsedProfile {
  return {
    ok: false,
    error,
    errorText,
    profileName: '',
    lessons: [],
    skipped: [],
    timeIssues: [],
    plans: [],
    warnings: errorText ? [errorText] : [],
    unknownRootKeys: [],
    counts: {
      plans: 0,
      appliedPlans: 0,
      slots: 0,
      lessons: 0,
      skippedByWeek: 0,
      skippedByOther: 0,
      timeErrors: 0,
    },
    week,
    hasRotation: false,
    orderedScheduleCount: 0,
    tempPlanDetected: false,
    adjustedToday: false,
  };
}

/**
 * 解析一份档案 JSON 文本（纯函数，不碰文件系统）。
 *
 * @param text 档案 JSON 文本
 * @param options 周次等上下文
 */
export function parseProfileDetailed(text: string, options: ParseOptions = {}): ParsedProfile {
  const week = options.week ?? makeWeekResolution({ date: options.referenceDate });
  const referenceDate = options.referenceDate instanceof Date ? options.referenceDate : new Date();

  let root: unknown;
  try {
    root = JSON.parse(text) as unknown;
  } catch {
    return emptyProfile(week, 'bad-json', '档案文件不是合法 JSON，读不出课表');
  }
  if (!isObject(root)) {
    return emptyProfile(week, 'not-object', '档案文件顶层不是对象，读不出课表');
  }

  const warnings: string[] = [];
  const skipped: SkippedPlan[] = [];
  const timeIssues: TimeIssue[] = [];
  const plans: PlanSummary[] = [];
  const lessons: ParsedLesson[] = [];

  const timeLayoutsRaw = fieldOf(root, ROOT_TIME_LAYOUTS);
  const classPlansRaw = fieldOf(root, ROOT_CLASS_PLANS);
  const subjectsRaw = fieldOf(root, ROOT_SUBJECTS);

  const planEntries = entriesOf(classPlansRaw);
  const profileName = strOf(fieldOf(root, ROOT_NAME));

  if (planEntries.length === 0) {
    const res = emptyProfile(week, 'no-class-plans', '档案里没有任何课表（ClassPlans 为空），可能还没录课表');
    res.profileName = profileName;
    return res;
  }

  /* ---------- 科目表：id → 名字 ---------- */
  const subjectNameById = new Map<string, string>();
  for (const [id, value] of entriesOf(subjectsRaw)) {
    const s = objOf(value);
    subjectNameById.set(id, strOf(fieldOf(s, SUBJECT_NAME)) || strOf(fieldOf(s, SUBJECT_INITIAL)));
  }
  if (subjectNameById.size === 0) {
    warnings.push('档案里没有科目表（Subjects 缺失或为空），科目名会按 SubjectId 原样留空');
  }

  /* ---------- 时间表：id → Layouts ---------- */
  const layoutById = new Map<string, { items: unknown[]; name: string }>();
  for (const [id, value] of entriesOf(timeLayoutsRaw)) {
    const layout = objOf(value);
    layoutById.set(id, {
      items: arrOf(fieldOf(layout, LAYOUT_ITEMS)),
      name: strOf(fieldOf(layout, LAYOUT_NAME)),
    });
  }
  if (layoutById.size === 0) {
    warnings.push('档案里没有时间表（TimeLayouts 缺失或为空），所有课表都无法定位上课时间');
  }

  /* ---------- 课表群 ---------- */
  const selectedGroupRaw = normId(fieldOf(root, ROOT_SELECTED_GROUP));
  const selectedGroup = selectedGroupRaw || DEFAULT_GROUP_ID;
  if (!selectedGroupRaw) {
    warnings.push('档案没写当前课表群（SelectedClassPlanGroupId），按默认课表群处理');
  }
  const groupNames = new Map<string, string>();
  for (const [id, value] of entriesOf(fieldOf(root, ROOT_GROUPS))) {
    groupNames.set(id, strOf(fieldOf(objOf(value), ['Name', 'Title'])) || id);
  }

  /* ---------- 预定调课 / 临时课表（只读并如实报出，默认不应用到周课表） ---------- */
  const orderedMap = new Map<string, string>();
  for (const [key, value] of entriesOf(fieldOf(root, ROOT_ORDERED))) {
    /**
     * `OrderedSchedules` 的值有两种落盘形态，都认：
     * ① 对象 `{ ClassPlanId: "<guid>" }`（本程序早期按对象解析的形态）；
     * ② 裸 GUID 字符串（ClassIsland 把 `Dictionary<DateTime, Guid>` 直接序列化的形态）。
     * 只认①的话，线上真实档案里的「今天调课」会被读成「一条也没有」——
     * 那恰好是本需求（V1.12 课表实时重读）要修的缺陷本身。
     */
    const planId =
      typeof value === 'string'
        ? normId(value)
        : normId(fieldOf(objOf(value), ['ClassPlanId', 'PlanId', 'Id']));
    if (planId) orderedMap.set(key, planId);
  }
  const tempPlanId = normId(fieldOf(root, ROOT_TEMP_PLAN));
  const referenceKey = `${referenceDate.getFullYear()}-${String(referenceDate.getMonth() + 1).padStart(2, '0')}-${String(
    referenceDate.getDate(),
  ).padStart(2, '0')}`;
  let orderedTodayPlanId = '';
  for (const [key, planId] of orderedMap) {
    // OrderedSchedules 的键是 DateTime（序列化成 "2026-10-29T00:00:00"），取前 10 位比日期即可
    if (key.slice(0, 10) === referenceKey) {
      orderedTodayPlanId = planId;
      break;
    }
  }
  /**
   * 「今天被调课的那份课表」：OrderedSchedules 里键=今天的条目所指向的课表。
   *
   * 为什么它要特殊对待：ClassIsland 的「今天临时调课」是这样落盘的——
   * `ClassPlans` 里**多出一套 `IsOverlay: true` 的课表**，`OrderedSchedules` 里多出
   * 键=今天日期的条目指向它。也就是说，被指定的正是那份**临时层**课表。
   * 而常规解析会把 `IsOverlay` 的课表整份丢掉（它不进常规周课表），
   * 于是「今天调了课」在周课表里根本看不见——那正是 V1.12 要修的缺陷。
   *
   * 所以：开着 honorOrderedSchedules 时，**今天被点名的那份课表**要放行，
   * 并按「今天」的星期归位（OrderedSchedules 是按**日期**索引的，键就是日期）。
   */
  const honorToday = options.honorOrderedSchedules === true;
  const todayWeekday = referenceDate.getDay();
  if (orderedMap.size > 0) {
    warnings.push(
      `档案里有 ${orderedMap.size} 条「预定调课」（OrderedSchedules）` +
        (options.honorOrderedSchedules ? '，今天有调课的地方已按调课表处理' : '，导入的是常规周课表（调课只影响某一天）'),
    );
  }
  if (tempPlanId) {
    warnings.push('档案里设了「临时启用的课表」（TempClassPlanId），那是某一天的临时课表，不影响本周常规课表');
  }

  /* ---------- 逐份课表解析 ---------- */
  interface ActivePlan {
    id: string;
    name: string;
    weekday: number;
    weekCountDiv: number;
    weekCountDivTotal: number;
    weekPosition: number | null;
    groupId: string;
    rank: number;
    slots: SlotParse[];
    /** 每个上课时段对应的科目（与 slots 一一对应，已含空节信息） */
    subjects: Array<{ subject: SubjectKey | null; subjectName: string; changed: boolean } | null>;
    lessonCount: number;
  }
  const active: ActivePlan[] = [];

  for (const [planId, planValue] of planEntries) {
    const plan = objOf(planValue);
    const planName = strOf(fieldOf(plan, PLAN_NAME)) || planId;
    const isOverlay = boolOf(fieldOf(plan, PLAN_OVERLAY)) === true;
    const enabledFlag = boolOf(fieldOf(plan, PLAN_ENABLED));
    const isEnabled = enabledFlag !== false;

    /* ---- TimeRule ---- */
    const rule = objOf(fieldOf(plan, PLAN_RULE));
    const dayRaw = numOf(fieldOf(rule, RULE_DAY));
    let weekday: number | null =
      dayRaw !== null && Number.isFinite(dayRaw) ? Math.max(0, Math.min(6, Math.trunc(dayRaw))) : null;
    if (weekday === null) {
      const guessed = weekdayFromName(planName);
      if (guessed !== null) {
        weekday = guessed;
        warnings.push(`课表「${planName}」没有 TimeRule.WeekDay，按名字推断为${WEEKDAY_NAME[guessed]}`);
      }
    }
    const divRaw = numOf(fieldOf(rule, RULE_DIV));
    const totalRaw = numOf(fieldOf(rule, RULE_TOTAL));
    const weekCountDiv = divRaw !== null ? Math.trunc(divRaw) : 0;
    const weekCountDivTotal = totalRaw !== null ? Math.trunc(totalRaw) : 2;
    if (Object.keys(rule).length === 0) {
      warnings.push(`课表「${planName}」没有 TimeRule（轮换规则），按「每周都上」处理`);
    }

    /**
     * 「今天被点名的那份课表」：OrderedSchedules 里键=今天日期的条目所指向的课表。
     *
     * 三个要点：
     * ① 它的星期一律按**今天**算——OrderedSchedules 是按日期索引的（键就是日期），
     *    键=今天即「今天要上的就是这份」，哪怕它是从别的星期复制来的调课表。
     * ② 它是 `IsOverlay` 的**临时层**课表（ClassIsland 的「今天临时调课」就是这么落盘的），
     *    所以下面那道「临时层不进常规周课表」的闸门必须为它放行，否则调课在周课表里根本看不见。
     * ③ 它**不受单双周/多周轮换**约束：日期是显式指定的，比周次算术更具体。
     */
    const isOrderedToday = honorToday && orderedTodayPlanId !== '' && planId === orderedTodayPlanId;
    if (isOrderedToday) {
      weekday = todayWeekday;
    }

    /* ---- 时间表 ---- */
    const timeLayoutId = normId(fieldOf(plan, PLAN_LAYOUT));
    const layout = layoutById.get(timeLayoutId);
    const timeLayoutName = layout?.name ?? '';
    const classInfos = arrOf(fieldOf(plan, PLAN_CLASSES));

    /* ---- 组织摘要（无论是否采用都要有，UI 才能解释「为什么没用这份」） ---- */
    const weekdayForSummary = weekday;
    const makeSummary = (applied: boolean, skipReason: SkipReason | null): PlanSummary => ({
      id: planId,
      name: planName,
      weekday: weekdayForSummary,
      weekCountDiv,
      weekCountDivTotal,
      weekPosition: null,
      applied,
      skipReason,
      slotCount: layout ? layout.items.filter((i) => timeTypeOf(fieldOf(objOf(i), ITEM_TYPE)) === TIME_TYPE_CLASS).length : 0,
      classCount: classInfos.length,
      isOverlay,
      isEnabled,
      groupId: normId(fieldOf(plan, PLAN_GROUP)),
      timeLayoutId,
      timeLayoutName,
      label: `${weekday === null ? '星期未知' : WEEKDAY_NAME[weekday]} ${describeCycle(weekCountDiv, weekCountDivTotal)}`,
    });

    /* ---- 各种「不上」的前置判断，顺序与 LessonsService.CheckClassPlan 一致 ---- */
    if (isOverlay && !isOrderedToday) {
      plans.push(makeSummary(false, 'overlay'));
      skipped.push({
        planId,
        planName,
        weekday: weekday ?? -1,
        weekCountDiv,
        weekCountDivTotal,
        weekPosition: null,
        lessonCount: classInfos.length,
        reason: 'overlay',
        detail: '临时层课表（IsOverlay），不进常规周课表',
      });
      continue;
    }
    if (!isEnabled) {
      plans.push(makeSummary(false, 'disabled'));
      skipped.push({
        planId,
        planName,
        weekday: weekday ?? -1,
        weekCountDiv,
        weekCountDivTotal,
        weekPosition: null,
        lessonCount: classInfos.length,
        reason: 'disabled',
        detail: '这份课表在 ClassIsland 里被停用了（IsEnabled=false）',
      });
      continue;
    }
    if (weekday === null) {
      plans.push(makeSummary(false, 'no-weekday'));
      skipped.push({
        planId,
        planName,
        weekday: -1,
        weekCountDiv,
        weekCountDivTotal,
        weekPosition: null,
        lessonCount: classInfos.length,
        reason: 'no-weekday',
        detail: '课表没有星期信息（TimeRule.WeekDay 缺失），无法放进周课表',
      });
      continue;
    }

    const groupId = normId(fieldOf(plan, PLAN_GROUP));
    const groupAllowed = groupId === '' || groupId === selectedGroup || groupId === GLOBAL_GROUP_ID;
    if (!groupAllowed && !isOrderedToday) {
      plans.push(makeSummary(false, 'group'));
      skipped.push({
        planId,
        planName,
        weekday,
        weekCountDiv,
        weekCountDivTotal,
        weekPosition: null,
        lessonCount: classInfos.length,
        reason: 'group',
        detail: `这份课表属于课表群「${groupNames.get(groupId) ?? groupId}」，不是当前启用的课表群`,
      });
      continue;
    }

    /* ---- 周次判定（单 / 双 / 三 / 多周） ---- */
    /**
     * 「今天被点名的那份课表」跳过周次判定：它是按**日期**显式指定的，
     * 比「本周是第几周」的算术更具体。临时调课表常常是从「双周课表」复制来的，
     * 若还按周次筛一遍，奇数周就会把今天的调课筛掉——那正是要修的缺陷。
     */
    const verdict = isOrderedToday
      ? { active: true, position: null, reason: 'no-rotation' as const }
      : planActiveInWeek({ weekDay: weekday, weekCountDiv, weekCountDivTotal }, week);
    if (!verdict.active) {
      const summary = makeSummary(false, 'week');
      summary.weekPosition = verdict.position;
      plans.push(summary);
      skipped.push({
        planId,
        planName,
        weekday,
        weekCountDiv,
        weekCountDivTotal,
        weekPosition: verdict.position,
        lessonCount: classInfos.length,
        reason: 'week',
        detail:
          `${WEEKDAY_NAME[weekday]}的「${planName}」是${describeCycle(weekCountDiv, weekCountDivTotal)}的课表，` +
          `本周是第 ${week.index} 周（本周期内第 ${verdict.position}/${weekCountDivTotal} 周），所以本周不上`,
      });
      continue;
    }

    /* ---- 时间表缺失 ---- */
    if (!layout) {
      plans.push(makeSummary(false, 'no-time-layout'));
      skipped.push({
        planId,
        planName,
        weekday,
        weekCountDiv,
        weekCountDivTotal,
        weekPosition: verdict.position,
        lessonCount: classInfos.length,
        reason: 'no-time-layout',
        detail: timeLayoutId
          ? `这份课表引用的时间表（${timeLayoutId}）在档案里找不到`
          : '这份课表没有绑定时间表（TimeLayoutId 缺失）',
      });
      continue;
    }

    /* ---- 时段解析：Classes[n] ↔ Layouts 里第 n 个 TimeType==0 ---- */
    const slots: SlotParse[] = [];
    let slotOrdinal = 0;
    layout.items.forEach((item, layoutIndex) => {
      const type = timeTypeOf(fieldOf(objOf(item), ITEM_TYPE));
      if (type !== TIME_TYPE_CLASS) return;
      slotOrdinal += 1;
      const parsed = parseSlot(item, layoutIndex, slotOrdinal);
      if (parsed.issue) {
        timeIssues.push({ planId, planName, ...parsed.issue });
      }
      slots.push(parsed);
    });

    if (slots.length === 0) {
      plans.push(makeSummary(false, 'no-slots'));
      skipped.push({
        planId,
        planName,
        weekday,
        weekCountDiv,
        weekCountDivTotal,
        weekPosition: verdict.position,
        lessonCount: 0,
        reason: 'no-slots',
        detail: `这份课表用的时间表「${timeLayoutName || timeLayoutId}」里没有「上课」时段（TimeType=0）`,
      });
      continue;
    }

    /* ---- 科目解析：Classes[n] 对应第 n 个上课时段 ---- */
    const subjects = slots.map((slot) => {
      const entry = classInfos[slot.slotIndex - 1];
      if (entry === undefined) return null; // 时间表比科目多：这一节没排课
      if (typeof entry === 'string') {
        const name = strOf(entry);
        return { subject: subjectKeyOf(name), subjectName: name, changed: false };
      }
      const info = objOf(entry);
      if (boolOf(fieldOf(info, CLASS_ENABLED)) === false) return null; // 这一节被禁用
      const subjectId = normId(fieldOf(info, CLASS_SUBJECT));
      const directName = strOf(fieldOf(info, SUBJECT_NAME));
      const name = directName || subjectNameById.get(subjectId) || '';
      const changed = boolOf(fieldOf(info, CLASS_CHANGED)) === true;
      return { subject: subjectKeyOf(name), subjectName: name, changed };
    });

    const lessonCount = slots.filter((s) => s.ok && subjects[s.slotIndex - 1]).length;
    if (lessonCount === 0) {
      plans.push(makeSummary(false, 'no-slots'));
      skipped.push({
        planId,
        planName,
        weekday,
        weekCountDiv,
        weekCountDivTotal,
        weekPosition: verdict.position,
        lessonCount: 0,
        reason: 'no-slots',
        detail: '这份课表里没有一节有效的课（时段都解析失败或全部被禁用）',
      });
      continue;
    }

    const summary = makeSummary(true, null);
    summary.weekPosition = verdict.position;
    plans.push(summary);

    const rank = groupId === GLOBAL_GROUP_ID ? 1 : 2;
    active.push({
      id: planId,
      name: planName,
      weekday,
      weekCountDiv,
      weekCountDivTotal,
      weekPosition: verdict.position,
      groupId,
      rank,
      slots,
      subjects,
      lessonCount,
    });
  }

  /* ---------- 同一天只取一份课表（与 LessonsService 的 group 优先级一致） ---------- */
  const winners: ActivePlan[] = [];
  const byWeekday = new Map<number, ActivePlan[]>();
  for (const plan of active) {
    const list = byWeekday.get(plan.weekday) ?? [];
    list.push(plan);
    byWeekday.set(plan.weekday, list);
  }
  /** 「今天的课确实被调过了」——OrderedSchedules 里键=今天的那份课表真的顶替了常规课表 */
  let adjustedToday = false;
  for (const [weekday, list] of byWeekday) {
    // OrderedSchedules 指定了「今天」的课表时，优先用它（默认关闭，见 ParseOptions）
    if (options.honorOrderedSchedules && orderedTodayPlanId) {
      const ordered = list.find((p) => p.id === orderedTodayPlanId);
      if (ordered) {
        winners.push(ordered);
        adjustedToday = true;
        for (const other of list) {
          if (other === ordered) continue;
          const summary = plans.find((p) => p.id === other.id);
          if (summary) {
            summary.applied = false;
            summary.skipReason = 'ordered-override';
          }
          skipped.push({
            planId: other.id,
            planName: other.name,
            weekday,
            weekCountDiv: other.weekCountDiv,
            weekCountDivTotal: other.weekCountDivTotal,
            weekPosition: other.weekPosition,
            lessonCount: other.lessonCount,
            reason: 'ordered-override',
            detail: '今天这份课表被「预定调课」覆盖了，按调课表处理',
          });
        }
        continue;
      }
    }
    const sorted = [...list].sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      if (b.lessonCount !== a.lessonCount) return b.lessonCount - a.lessonCount;
      return a.id.localeCompare(b.id);
    });
    const winner = sorted[0];
    winners.push(winner);
    for (const other of sorted.slice(1)) {
      const summary = plans.find((p) => p.id === other.id);
      if (summary) {
        summary.applied = false;
        summary.skipReason = 'overlap';
      }
      skipped.push({
        planId: other.id,
        planName: other.name,
        weekday,
        weekCountDiv: other.weekCountDiv,
        weekCountDivTotal: other.weekCountDivTotal,
        weekPosition: other.weekPosition,
        lessonCount: other.lessonCount,
        reason: 'overlap',
        detail: `${WEEKDAY_NAME[weekday]}同时有「${winner.name}」这份更高优先级的课表，这份没被采用`,
      });
    }
  }

  /* ---------- 生成节次 ---------- */
  for (const plan of winners) {
    for (const slot of plan.slots) {
      if (!slot.ok) continue;
      const subjectInfo = plan.subjects[slot.slotIndex - 1];
      if (!subjectInfo) continue; // 这一节没排课（时间表比科目表长）
      lessons.push({
        weekday: plan.weekday,
        startMin: slot.startMin,
        endMin: slot.endMin,
        index: slot.slotIndex,
        subject: subjectInfo.subject,
        subjectName: subjectInfo.subjectName,
        planName: plan.name,
        planId: plan.id,
        weekCountDiv: plan.weekCountDiv,
        weekCountDivTotal: plan.weekCountDivTotal,
        weekPosition: plan.weekPosition,
        changed: subjectInfo.changed,
        crossesMidnight: slot.endMin > MINUTES_PER_DAY,
      });
    }
  }

  /* ---------- 去重 + 排序 ---------- */
  const seen = new Set<string>();
  const uniq: ParsedLesson[] = [];
  for (const l of lessons) {
    const key = `${l.weekday}|${l.startMin}|${l.endMin}|${l.subject ?? ''}|${l.subjectName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(l);
  }
  uniq.sort((a, b) => a.weekday - b.weekday || a.startMin - b.startMin || a.endMin - b.endMin);

  /* ---------- 诊断汇总 ---------- */
  for (const issue of timeIssues) {
    warnings.push(issue.detail);
  }
  const unknownRootKeys = Object.keys(root).filter((k) => !KNOWN_ROOT_KEYS.has(k.toLowerCase()));
  if (unknownRootKeys.length > 0) {
    warnings.push(`档案里有本程序不认识的字段：${unknownRootKeys.join('、')}（已忽略，不影响已解析内容）`);
  }

  const hasRotation = plans.some((p) => p.weekCountDiv > 0);
  const skippedByWeek = skipped.filter((s) => s.reason === 'week').length;
  const res: ParsedProfile = {
    ok: true,
    error: null,
    errorText: '',
    profileName,
    lessons: uniq,
    skipped,
    timeIssues,
    plans,
    warnings,
    unknownRootKeys,
    counts: {
      plans: plans.length,
      appliedPlans: winners.length,
      slots: plans.reduce((sum, p) => sum + p.slotCount, 0),
      lessons: uniq.length,
      skippedByWeek,
      skippedByOther: skipped.length - skippedByWeek,
      timeErrors: timeIssues.length,
    },
    week,
    hasRotation,
    orderedScheduleCount: orderedMap.size,
    tempPlanDetected: tempPlanId !== '',
    adjustedToday,
  };
  return res;
}

/** 顶层已知字段（小写）；不在其中的字段会作为「版本差异」提示出来 */
const KNOWN_ROOT_KEYS = new Set<string>([
  'name',
  'profilename',
  'timelayouts',
  'timelayout',
  'timetables',
  'timetable',
  'classplans',
  'classplan',
  'schedules',
  'schedule',
  'subjects',
  'subject',
  'courses',
  'classplangroups',
  'groups',
  'selectedclassplangroupid',
  'selectedclassplangroup',
  'currentclassplangroupid',
  'orderedschedules',
  'orderedschedule',
  'reservedschedules',
  'tempclassplanid',
  'temporaryclassplanid',
  'tempclassplansetuptime',
  'tempclassplangroupid',
  'tempclassplangroupexpiretime',
  'istempclassplangroupenabled',
  'tempclassplangrouptype',
  'isoverlayclassplanenabled',
  'overlayclassplanid',
  'editingSubjects'.toLowerCase(),
  'id',
]);

/**
 * 兼容入口：解析档案文本 → 本周要上的节次数组（v1.8.5 的旧签名，行为向后兼容）。
 * 没有周次上下文时按「第 1 周」降级（`makeWeekResolution` 会带上 `fallback` 标记）。
 */
export function parseProfileText(text: string, options: ParseOptions = {}): ParsedLesson[] {
  return parseProfileDetailed(text, options).lessons;
}

/**
 * 节次 → AiBAR `ScheduleLesson`；`index` 按「每个星期段内」重新从 1 编号，
 * 与 SchedulePanel 编辑器的 reindex 语义一致（导入后看到的顺序就是记录顺序）。
 */
export function toScheduleLessons(parsed: ParsedLesson[]): ScheduleLesson[] {
  const perDay = new Map<number, number>();
  return parsed.map((l) => {
    const seq = (perDay.get(l.weekday) ?? 0) + 1;
    perDay.set(l.weekday, seq);
    return {
      id: lessonId(l.weekday, l.startMin, l.subject),
      index: seq,
      start: toHHmm(l.startMin),
      // 跨零点的课：结束时间折算回 00:00-23:59（课表模型里只有 HH:mm）
      end: toHHmm(l.endMin),
      subject: l.subject,
      // 保留 ClassIsland 原始科目名：subject 为 null（体育/班会/通用技术等）时仍能显示真名
      subjectName: l.subjectName || '',
      // 档案里没有班级/课题概念：留空由老师补（编辑器里每节都能改）
      className: '',
      topic: '',
      weekday: l.weekday,
    };
  });
}
