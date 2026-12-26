/**
 * ClassIsland 周次（单 / 双 / 三 / 多周轮换）计算——主进程纯函数，不碰文件系统、不 import electron。
 *
 * 为什么单独一个文件：AiBAR 不自己发明单双周，而是照 ClassIsland 的语义把它的 JSON 读全。
 * 「这节课本周上不上」这件事在 ClassIsland 里是有唯一权威答案的，本文件就是把那段
 * 判定逻辑等价地搬到 TS 里，便于单测直接钉死。
 *
 * 依据（逐条，均来自 ClassIsland 仓库 commit 3fc7dc8c 的真实源码，不是猜测）：
 *
 * 1. `ClassIsland.Shared/Models/Profile/TimeRule.cs`
 *    - `WeekDay: int`            —— .NET `DayOfWeek` 语义：0=周日 … 6=周六（与 AiBAR weekday 同构）
 *    - `WeekCountDiv: int`       —— 注释原文：「0 - 不轮换；n - 第 n 周」
 *    - `WeekCountDivTotal: int`  —— 注释原文：「2 - 双周轮换；n - n周轮换」，字段默认值 = 2
 *    这三个字段就是「周次类型 + 周次序号 + 轮换总周数」的唯一来源。
 *
 * 2. `ClassIsland/Services/LessonsService.cs` → `CheckClassPlan(plan, time)` 与 `GetCyclePositionsByDate`
 *    ```csharp
 *    if (plan.TimeRule.WeekCountDiv == 0) return true;              // 不轮换 → 每周都上
 *    var rotation = GetCyclePositionsByDate(time);                  // 1-based 位置表，下标 = 周期长度
 *    return plan.TimeRule.WeekCountDiv == rotation[plan.TimeRule.WeekCountDivTotal];
 *    ```
 *    ```csharp
 *    var totalElapsedWeeks = (int)Math.Floor((referenceTime.Value.Date - Settings.SingleWeekStartTime.Date).TotalDays / 7);
 *    for (int cycleLength = 2; cycleLength <= Settings.MultiWeekRotationMaxCycle; cycleLength++) {
 *        int cycleOffset = Settings.MultiWeekRotationOffset.GetValueOrDefault(cycleLength);
 *        int positionInCycle = (totalElapsedWeeks + cycleOffset) % cycleLength;
 *        if (positionInCycle < 0) positionInCycle += cycleLength;   // C# 负数取模仍为负
 *        cyclePositions.Add(positionInCycle + 1);                   // 1-based
 *    }
 *    ```
 *    本文件的 `cyclePosition()` 与上面这段逐字等价（含负数取模补齐）。
 *
 * 3. `ClassIsland/Models/Settings.cs`
 *    - `SingleWeekStartTime: DateTime`      默认「本周周日」（`DateTime.Today.AddDays(-(int)DayOfWeek)`）
 *    - `MultiWeekRotationOffset: int[]`     按「周期长度」索引，默认 `[-1, -1, 0, 0, 0]`（2/3/4 周偏移都是 0）
 *    - `MultiWeekRotationMaxCycle: int`     旧版默认 4；官网功能页称最高支持 9 周轮换
 *    注意：单周开始时间在 **Settings.json**（应用数据根目录），不在课表档案里。
 *
 * 4. `ClassIsland/Controls/ScheduleDataGrid/ScheduleDataGridColHeaderControl.axaml.cs`
 *    `UpdateSuggestedWeekDiv()` 给出同一语义的另一种写法，并可交叉验证：
 *    `weekIndex = ceil((本周周日 - SingleWeekStartTime).TotalDays / 7)`，`WeekCountDiv = weekIndex % Total`（0 → Total）。
 *    当 `SingleWeekStartTime` 对齐周界（周一或周日）时，该写法与 `cyclePosition()` 结果完全一致。
 *
 * 5. 官方产品页（classisland.tech）：「ClassIsland 支持为课表设置多周（最高 9 周）轮换启用规则」
 *    —— 三周轮换不是特例，就是 `WeekCountDivTotal = 3` 的普通情形。
 */

/** 一天毫秒数 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** 一周天数 */
const DAYS_PER_WEEK = 7;

/** ClassIsland `Settings.MultiWeekRotationMaxCycle` 的默认值（旧版） */
export const DEFAULT_MAX_CYCLE = 4;

/** 官网声明的最高轮换周数（超过这个值的总周数一定是脏数据） */
export const HARD_MAX_CYCLE = 9;

/** 星期中文名，下标 = .NET DayOfWeek */
export const WEEKDAY_LABEL: readonly string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/**
 * 周次信息的来源，决定 UI 该怎么措辞：
 * - `settings`：从 ClassIsland 的 Settings.json 读出 `SingleWeekStartTime`，最可信
 * - `explicit`：调用方（UI / 单测）显式指定了第几周
 * - `fallback`：没读到 Settings.json，按第 1 周处理（会带警告，绝不静默假装知道）
 */
export type WeekSource = 'settings' | 'explicit' | 'fallback';

/** 一份课表的轮换规则（对应 TimeRule 三个字段） */
export interface WeekRule {
  /** .NET DayOfWeek：0=周日 … 6=周六 */
  weekDay: number;
  /** 0=不轮换；n=第 n 周 */
  weekCountDiv: number;
  /** 多周轮换总周数，默认 2 */
  weekCountDivTotal: number;
}

/** 本周的周次解析结果（所有「上不上」判断都基于它） */
export interface WeekResolution {
  /** 相对单周开始时间的第几周，1-based */
  index: number;
  /** 单周开始时间（YYYY-MM-DD）；没读到 Settings.json 时为 null */
  start: string | null;
  /** 来源，见 {@link WeekSource} */
  source: WeekSource;
  /** `Settings.MultiWeekRotationMaxCycle` */
  maxCycle: number;
  /** 周期长度 → 偏移（`Settings.MultiWeekRotationOffset`，默认 0） */
  offsets: Record<number, number>;
  /** 用于算周次的日期（YYYY-MM-DD） */
  date: string;
  /** 人话描述，直接可展示 */
  text: string;
  /** 已经算过的「周期长度 → 本周位置(1-based)」，随用随填，便于 UI 显示「本周是第 2/3 周」 */
  positions: Record<number, number>;
}

/** 单份课表的周次判定结果 */
export interface WeekVerdict {
  /** 本周是否上这份课表 */
  active: boolean;
  /** 本周在该课表周期里的位置（1-based）；不轮换时为 null */
  position: number | null;
  /** 判定依据，供 UI / 报告解释 */
  reason: 'no-rotation' | 'matched' | 'other-week' | 'invalid-total';
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * 把一个「日期值」收窄成本地日期（丢掉时间部分）。
 *
 * 认这几种真实落盘形态：
 * - `"2026-09-07T00:00:00"` / `"2026-09-07"` / `"2026/9/7 0:00:00"`（System.Text.Json 与 .NET 常见写法）
 * - `Date` 实例（调用方直接传）
 * - 数字：毫秒时间戳；小于 1e11 时按「秒」时间戳处理
 * 解析不出来返回 null（**绝不抛异常**）。
 */
export function parseDateValue(v: unknown): Date | null {
  if (v instanceof Date) {
    if (!Number.isFinite(v.getTime())) return null;
    return new Date(v.getFullYear(), v.getMonth(), v.getDate());
  }
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = Math.abs(v) < 1e11 ? v * 1000 : v;
    const d = new Date(ms);
    if (!Number.isFinite(d.getTime())) return null;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  const raw = typeof v === 'string' ? v.trim() : '';
  if (!raw) return null;
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(raw);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const out = new Date(year, month - 1, day);
    // 反查校验：2 月 31 日、13 月这类脏值会被 Date 自动进位，必须拒掉
    if (out.getFullYear() !== year || out.getMonth() !== month - 1 || out.getDate() !== day) return null;
    return out;
  }
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return null;
  const d = new Date(parsed);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** 本地日期 → "YYYY-MM-DD" */
export function formatLocalDate(d: Date): string {
  const y = String(d.getFullYear()).padStart(4, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 本地日期 → 连续天序号。
 * 用 UTC 的 Y/M/D 重建再取毫秒，避免夏令时（DST）那天 23h/25h 导致 floor 少算一天。
 */
function dayNumber(d: Date): number {
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
}

/**
 * 从 `start` 到 `date` 之间过去了多少个整周（可为负）。
 * 与 ClassIsland `GetCyclePositionsByDate` 的 `Math.Floor((date - start).TotalDays / 7)` 等价。
 */
export function weeksElapsed(date: Date, start: Date): number {
  return Math.floor((dayNumber(date) - dayNumber(start)) / DAYS_PER_WEEK);
}

/** 1-based 第几周（相对单周开始时间） */
export function weekIndexOf(date: Date, start: Date): number {
  return weeksElapsed(date, start) + 1;
}

/**
 * 本周在某个周期里的位置（1-based）。
 *
 * 与 `LessonsService.GetCyclePositionsByDate()` 逐字等价：
 * `(elapsedWeeks + offset) % len`，负数补齐，再 +1。
 * 这里用 `index - 1` 代替 elapsedWeeks，所以 offset 语义完全一致。
 *
 * 三周轮换 = `cyclePosition(index, 3)` → 1 / 2 / 3 循环；双周 = `cyclePosition(index, 2)` → 1 / 2。
 */
export function cyclePosition(weekIndex: number, total: number, offset = 0): number {
  const len = Math.trunc(Number(total));
  if (!Number.isFinite(len) || len < 1) return 1;
  const idx = Number.isFinite(Number(weekIndex)) ? Math.trunc(Number(weekIndex)) : 1;
  const off = Number.isFinite(Number(offset)) ? Math.trunc(Number(offset)) : 0;
  const raw = (idx - 1 + off) % len;
  return ((raw % len) + len) % len + 1;
}

/** 取某个周期长度的偏移（缺省 0，与 `MultiWeekRotationOffset` 默认 `[-1,-1,0,0,0]` 对 2/3/4 周的取值一致） */
export function offsetFor(offsets: Record<number, number> | undefined, total: number): number {
  if (!offsets) return 0;
  const v = offsets[total];
  return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0;
}

/** 记录（并缓存）某个周期长度在本周的位置 */
export function positionFor(week: WeekResolution, total: number): number {
  const len = Math.trunc(Number(total));
  const key = Number.isFinite(len) && len > 0 ? len : 1;
  const cached = week.positions[key];
  if (typeof cached === 'number') return cached;
  const pos = cyclePosition(week.index, key, offsetFor(week.offsets, key));
  week.positions[key] = pos;
  return pos;
}

/** 轮换规则的文字描述：「单周」「双周」「第 2/3 周」「每周」 */
export function describeCycle(weekCountDiv: number, weekCountDivTotal: number): string {
  const div = Math.trunc(Number(weekCountDiv));
  const total = Math.trunc(Number(weekCountDivTotal));
  if (!Number.isFinite(div) || div <= 0) return '每周';
  if (total === 2) return div === 1 ? '单周' : '双周';
  return `第 ${div}/${Number.isFinite(total) && total > 0 ? total : '?'} 周`;
}

/**
 * 判断「这份课表本周上不上」。
 *
 * 规则（与 `LessonsService.CheckClassPlan` 一致）：
 * - `weekCountDiv === 0` → 不轮换，每周都上
 * - `weekCountDiv === positionFor(week, weekCountDivTotal)` → 本周轮到它
 * - 总周数非法（<=0）→ 视作不轮换，并给出 `invalid-total`（降级而不是整份丢掉）
 */
export function planActiveInWeek(rule: WeekRule, week: WeekResolution): WeekVerdict {
  const div = Math.trunc(Number(rule.weekCountDiv));
  const total = Math.trunc(Number(rule.weekCountDivTotal));
  if (!Number.isFinite(div) || div <= 0) {
    return { active: true, position: null, reason: 'no-rotation' };
  }
  if (!Number.isFinite(total) || total <= 1) {
    // 只有「第 1 周」有意义：total 非法时把 div>0 当作每周生效更安全（宁可多导入也别整份丢掉）
    return { active: true, position: 1, reason: 'invalid-total' };
  }
  const position = positionFor(week, total);
  const active = div === position;
  return { active, position, reason: active ? 'matched' : 'other-week' };
}

/** 构造周次解析结果的入参 */
export interface MakeWeekOptions {
  /** 用于算周次的日期，默认今天 */
  date?: Date;
  /** 单周开始时间（`Settings.SingleWeekStartTime`），没读到就传 null */
  start?: Date | null;
  /** 显式指定的「第几周」，优先于 start（1-based） */
  explicitIndex?: number | null;
  /** `Settings.MultiWeekRotationOffset` */
  offsets?: Record<number, number>;
  /** `Settings.MultiWeekRotationMaxCycle` */
  maxCycle?: number;
}

/**
 * 生成本周的周次解析结果。
 *
 * 三档来源，绝不含糊：
 * 1. 显式给了第几周 → `explicit`
 * 2. 读到了单周开始时间 → `settings`
 * 3. 都没有 → 按第 1 周处理，`fallback`（`text` 里会写清楚，UI 可提示老师）
 */
export function makeWeekResolution(opts: MakeWeekOptions = {}): WeekResolution {
  const date = opts.date instanceof Date && Number.isFinite(opts.date.getTime()) ? opts.date : new Date();
  const start = opts.start instanceof Date && Number.isFinite(opts.start.getTime()) ? opts.start : null;
  const explicit =
    typeof opts.explicitIndex === 'number' && Number.isFinite(opts.explicitIndex) && opts.explicitIndex > 0
      ? Math.trunc(opts.explicitIndex)
      : null;
  const maxCycleRaw = Math.trunc(Number(opts.maxCycle ?? DEFAULT_MAX_CYCLE));
  const maxCycle =
    Number.isFinite(maxCycleRaw) && maxCycleRaw >= 2 && maxCycleRaw <= HARD_MAX_CYCLE
      ? maxCycleRaw
      : DEFAULT_MAX_CYCLE;
  const offsets: Record<number, number> = {};
  if (opts.offsets) {
    for (const [k, v] of Object.entries(opts.offsets)) {
      const num = Number(k);
      // 只用 2..HARD_MAX_CYCLE 的周期长度（ClassIsland 最高支持 9 周轮换），其余视为脏数据
      if (!Number.isFinite(num) || num < 2 || num > HARD_MAX_CYCLE) continue;
      if (typeof v === 'number' && Number.isFinite(v)) offsets[num] = Math.trunc(v);
    }
  }

  let index: number;
  let source: WeekSource;
  if (explicit !== null) {
    index = explicit;
    source = 'explicit';
  } else if (start) {
    const computed = weekIndexOf(date, start);
    index = computed > 0 ? computed : 1;
    source = 'settings';
  } else {
    index = 1;
    source = 'fallback';
  }

  const startText = start ? formatLocalDate(start) : null;
  const dateText = formatLocalDate(date);
  const text =
    source === 'settings'
      ? `本周是第 ${index} 周（单周开始 ${startText}）`
      : source === 'explicit'
        ? `本周按第 ${index} 周处理（由调用方指定）`
        : '本周按第 1 周处理（没找到 ClassIsland 的单周开始时间）';

  return {
    index,
    start: startText,
    source,
    maxCycle,
    offsets,
    date: dateText,
    text,
    positions: {},
  };
}

/** 给某一天用的「第几周」（供查 OrderedSchedules 等按日期的场景复用） */
export function weekIndexOn(date: Date, week: WeekResolution): number {
  const start = parseDateValue(week.start);
  if (!start) return week.index;
  const computed = weekIndexOf(date, start);
  return computed > 0 ? computed : 1;
}
