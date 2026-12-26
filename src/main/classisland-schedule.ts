/**
 * V1.8.6 ClassIsland 课表适配（主进程）——「把 ClassIsland 的 JSON 读全」。
 *
 * 为什么有这一版：老师不该被问「什么是 HTTP 桥接地址」，也不该被问「你是单周还是双周」。
 * ClassIsland 的档案里本来就写了单 / 双 / 三 / 多周轮换、课表群、临时层课表、预定调课，
 * AiBAR 要做的是**把它读全、读对、读得能解释**，而不是自己重新发明一套单双周。
 *
 * 分工（每个文件只干一件事，便于纯 Node 单测）：
 * - `classisland-week.ts`     周次语义：第几周、周期内位置、这份课表本周上不上
 * - `classisland-paths.ts`    目录定位：真实安装形态的候选路径 + 每条候选的依据
 * - `classisland-settings.ts` 读 `Settings.json`：`SingleWeekStartTime` / 轮换偏移 / 最大周期
 * - `classisland-parse.ts`    纯解析：档案文本 → 本周节次 + 被跳过的课 + 时间错误 + 摘要
 * - 本文件                     编排：定位目录 → 读设置 → 选档案 → 解析 → 人话回执
 *
 * 纪律：
 * - 所有导出函数**都不抛异常**：目录不存在 / JSON 坏了 / 结构对不上，一律给 false 或空数组，
 *   并把「为什么」写进返回值。
 * - 解析全是纯函数（`parseProfileText` 只吃字符串），单测可以直接塞假 JSON。
 */

import fs from 'node:fs';
import type { ClassIslandDetectResult, ScheduleLesson } from '../shared/types';
import {
  autoRootCandidates as autoRootCandidatesImpl,
  autoRootCandidatesDetailed,
  expandPath,
  isDir,
  probeCandidates,
  profileFiles as profileFilesImpl,
  profileFilesDetailed,
  resolveProfilesDir,
  statSafe,
  type CandidateProbe,
  type ProfileFileInfo,
  type RootCandidate,
} from './classisland-paths';
import { loadSettingsFor, type SettingsSnapshot } from './classisland-settings';
import {
  makeWeekResolution,
  type WeekResolution,
  type WeekSource,
} from './classisland-week';
import {
  parseProfileDetailed,
  toScheduleLessons,
  type ParsedProfile,
} from './classisland-parse';

/* ============================================================ */
/* 向后兼容的再导出（v1.8.5 起就有的符号，别处可能在用）              */
/* ============================================================ */

export {
  lessonId,
  parseProfileDetailed,
  parseProfileText,
  subjectKeyOf,
  toDayMinutes,
  toHHmm,
  toScheduleLessons,
  weekdayFromName,
} from './classisland-parse';
export type {
  ParsedLesson,
  ParsedProfile,
  PlanSummary,
  SkipReason,
  SkippedPlan,
  TimeIssue,
} from './classisland-parse';

/* ============================================================ */
/* 常量                                                         */
/* ============================================================ */

/** 单份档案最多读多少字节：防止误选一个巨大的无关文件把主进程拖住 */
const MAX_PROFILE_BYTES = 32 * 1024 * 1024;

/* ============================================================ */
/* 目录定位（薄封装，真正的实现在 classisland-paths.ts）             */
/* ============================================================ */

/**
 * 自动探测用的应用数据根目录候选列表（去重保序）。
 * 逐条依据见 `autoRootCandidatesDetailed()` 与 `classisland-paths.ts` 顶部注释。
 */
export function autoRootCandidates(): string[] {
  return autoRootCandidatesImpl();
}

/** 候选 + 依据（报告 / UI 用） */
export function rootCandidatesWithBasis(): RootCandidate[] {
  return autoRootCandidatesDetailed();
}

export { expandPath, profileFilesDetailed, resolveProfilesDir, probeCandidates };
export type { CandidateProbe, ProfileFileInfo, RootCandidate };

/**
 * 列出 Profiles 目录下值得读的档案文件。
 * 默认顺序 = **修改时间最新优先**（老师最近保存的那份才是在用的），
 * 同修改时间时 `Default.json` 优先，再退化为文件名排序，保证结果稳定。
 *
 * @param profilesDir Profiles 目录
 * @param explicitName 显式指定的档案文件名（命中时排第一）
 */
export function profileFiles(profilesDir: string, explicitName?: string): string[] {
  return profileFilesImpl(profilesDir, explicitName);
}

/* ============================================================ */
/* 读一整个目录：定位 → 设置 → 选档案 → 解析 → 人话                 */
/* ============================================================ */

/** 周次信息（给 UI 的扁平结构，避免 UI 直接依赖 week 模块的内部形态） */
export interface ClassIslandWeekInfo {
  /** 本周是第几周（1-based） */
  index: number;
  /** 单周开始时间（YYYY-MM-DD）；没读到为 null */
  start: string | null;
  /** 来源：settings / explicit / fallback */
  source: WeekSource;
  /** 人话：「本周是第 3 周（单周开始 2026-09-07）」 */
  text: string;
  /** `MultiWeekRotationMaxCycle` */
  maxCycle: number;
  /** 周期长度 → 本周位置（1-based），懒填充 */
  positions: Record<number, number>;
}

/** 一次「读一个目录」的完整结果（探测 / 导入 / 解释三处共用） */
export interface ClassIslandReading {
  /** 是否读到了可用的课表 */
  ok: boolean;
  /** 实际使用的目录（自动命中的根，或用户手填的目录） */
  dir: string;
  /** 解析出的 Profiles 目录 */
  profilesDir: string | null;
  /** 读到的 Settings.json 路径 */
  settingsPath: string | null;
  /** Settings 快照（没读到为 null） */
  settings: SettingsSnapshot | null;
  /** 实际采用的档案文件 */
  profileFile: string | null;
  /** 为什么用这份档案（人话） */
  profileChoice: string;
  /** Profiles 下的所有档案（含大小/修改时间，供 UI 让用户换一份） */
  profileFiles: ProfileFileInfo[];
  /** 周次解析结果 */
  week: WeekResolution;
  /** 完整解析结果（含 skipped / timeIssues / plans / warnings） */
  parse: ParsedProfile;
  /** 转成 AiBAR 课表的节次 */
  lessons: ScheduleLesson[];
  /** 人话回执（成功失败都有一句，直接展示） */
  reason: string;
}

/** 读取选项 */
export interface ReadingOptions {
  /** 显式指定档案文件名（如「高二(1)班.json」）；不给则按修改时间最新优先 */
  profileFile?: string;
  /** 显式指定「第几周」（1-based），优先于 Settings.json 里的单周开始时间 */
  weekIndex?: number;
  /** 算周次用的参考日期，默认今天 */
  now?: Date;
  /**
   * V1.12：是否把「今天临时调课」（`OrderedSchedules` 里键=今天日期的条目）应用进今天的课表。
   * 默认 false —— 导入一份周课表不该被某一天的调课污染（那正是老行为）。
   * 实时重读（schedule-live.ts）会显式打开它：那才是「今天真的调了课」的场景。
   */
  honorOrderedSchedules?: boolean;
}

/** 生成一个「读失败」的结果，字段齐全，UI 不用做 null 判断 */
function failedReading(dir: string, week: WeekResolution, reason: string): ClassIslandReading {
  return {
    ok: false,
    dir,
    profilesDir: null,
    settingsPath: null,
    settings: null,
    profileFile: null,
    profileChoice: '',
    profileFiles: [],
    week,
    parse: parseProfileDetailed('{}', { week }),
    lessons: [],
    reason,
  };
}

/** 周次信息摘要（给 UI） */
export function weekInfoOf(week: WeekResolution): ClassIslandWeekInfo {
  return {
    index: week.index,
    start: week.start,
    source: week.source,
    text: week.text,
    maxCycle: week.maxCycle,
    positions: week.positions,
  };
}

/** 把解析结果里的「跳过了多少节」压成一句人话（导入回执里用） */
function summarizeSkips(parse: ParsedProfile): string {
  const parts: string[] = [];
  if (parse.counts.skippedByWeek > 0) parts.push(`${parse.counts.skippedByWeek} 份课表因单双周/多周轮换本周不上`);
  const other = parse.counts.skippedByOther;
  if (other > 0) parts.push(`${other} 份课表因停用/课表群/重复等原因未采用`);
  if (parse.counts.timeErrors > 0) parts.push(`${parse.counts.timeErrors} 处时间读不出来`);
  return parts.length > 0 ? `（${parts.join('；')}）` : '';
}

/**
 * 读一个目录里的 ClassIsland 课表（核心入口）。
 *
 * 步骤与失败点都能解释：
 * 1. 目录不存在 → 「你填的目录不存在」
 * 2. 里面没有 `Profiles` / `Data\Profiles` / `data\Profiles` → 「没有 Profiles 文件夹」
 * 3. `Profiles` 里没有 `*.json` → 「还没录过课表」
 * 4. 有文件但都读不出课 → 保留「解析到了什么」，说明卡在哪一环
 *
 * @param dirInput 用户填的目录（留空则返回失败结果，由调用方决定要不要自动探测）
 */
export function readClassIsland(dirInput?: string, options: ReadingOptions = {}): ClassIslandReading {
  const dir = expandPath(dirInput);
  const referenceDate = options.now instanceof Date ? options.now : new Date();
  // 先给一个「什么都不知道」的周次，后面读到 Settings.json 再替换
  const fallbackWeek = makeWeekResolution({ date: referenceDate });
  if (!dir) return failedReading('', fallbackWeek, '没有给出 ClassIsland 目录。');
  if (!isDir(dir)) return failedReading(dir, fallbackWeek, `你填的目录不存在：${dir}`);

  const profilesDir = resolveProfilesDir(dir);
  if (!profilesDir) {
    return failedReading(
      dir,
      fallbackWeek,
      `这个目录里没有 ClassIsland 的「Profiles」文件夹，课表文件不在里面：${dir}`,
    );
  }

  /* ---------- 设置：单周开始时间 / 轮换偏移 / 最大周期 ---------- */
  const settings = loadSettingsFor(profilesDir, [dir]);
  const week = makeWeekResolution({
    date: referenceDate,
    start: settings.weekStart,
    offsets: settings.offsets,
    maxCycle: settings.maxCycle,
    explicitIndex: options.weekIndex ?? null,
  });

  /* ---------- 档案文件 ---------- */
  const infos = profileFilesDetailed(profilesDir);
  if (infos.length === 0) {
    return {
      ...failedReading(
        dir,
        week,
        '「Profiles」文件夹里没有课表文件（*.json）：ClassIsland 大概还没录过课表，请先到「档案设置」里建一份。',
      ),
      profilesDir,
      settingsPath: settings.path,
      settings,
    };
  }

  const wanted = typeof options.profileFile === 'string' ? options.profileFile.trim().toLowerCase() : '';
  const ordered = wanted
    ? [...infos.filter((i) => i.name.toLowerCase() === wanted), ...infos.filter((i) => i.name.toLowerCase() !== wanted)]
    : infos;

  /* ---------- 逐个档案解析，取第一份「真的读出了课」的 ---------- */
  let best: ParsedProfile | null = null;
  let bestFile: ProfileFileInfo | null = null;
  let bestChoice = '';
  let readable = 0;
  let firstParse: ParsedProfile | null = null;
  let firstFile: ProfileFileInfo | null = null;

  for (const info of ordered) {
    const stat = statSafe(info.file);
    if (!stat || !stat.isFile()) continue;
    if (stat.size > MAX_PROFILE_BYTES) {
      // 过大的文件不当档案读，但要说出来（否则「明明有文件却读不到」很莫名）
      continue;
    }
    let text = '';
    try {
      text = fs.readFileSync(info.file, 'utf8');
      readable += 1;
    } catch {
      continue; // 单份档案读不动就跳过：绝不因为一份坏文件整批失败
    }
    const parsed = parseProfileDetailed(text, { week, referenceDate, honorOrderedSchedules: options.honorOrderedSchedules });
    if (!firstParse) {
      firstParse = parsed;
      firstFile = info;
    }
    if (parsed.lessons.length > 0) {
      best = parsed;
      bestFile = info;
      bestChoice =
        (wanted && info.name.toLowerCase() === wanted ? '按你指定的档案' : '按修改时间最新（老师最近保存的那份）') +
        `：${info.name}（${parsed.lessons.length} 节）`;
      break;
    }
    bestChoice = '';
  }

  if (!best || !bestFile) {
    if (readable === 0) {
      return {
        ...failedReading(dir, week, '课表文件存在但读不出来，可能被占用或不具备读取权限。'),
        profilesDir,
        settingsPath: settings.path,
        settings,
        profileFiles: infos,
      };
    }
    // 有文件、能读，但一节课都没读出来：把「解析到了什么」原样带回，方便定位卡在哪
    const explain = firstParse ?? parseProfileDetailed('{}', { week });
    const reasons: string[] = [];
    if (explain.error === 'no-class-plans') reasons.push('档案里没有课表（ClassPlans 为空）');
    if (explain.counts.plans > 0 && explain.counts.lessons === 0) {
      reasons.push(`解析到 ${explain.counts.plans} 份课表，但本周一节都没排上`);
    }
    if (explain.counts.skippedByWeek > 0) reasons.push(`${explain.counts.skippedByWeek} 份课表本周轮换不上`);
    if (explain.counts.timeErrors > 0) reasons.push(`${explain.counts.timeErrors} 处时间读不出来`);
    const tail = reasons.length > 0 ? `（${reasons.join('；')}）` : '';
    return {
      ok: false,
      dir,
      profilesDir,
      settingsPath: settings.path,
      settings,
      profileFile: firstFile ? firstFile.file : null,
      profileChoice: firstFile ? `按修改时间最新：${firstFile.name}` : '',
      profileFiles: infos,
      week,
      parse: explain,
      lessons: [],
      reason: `档案找到了，但里面没有读到任何排课${tail}：请在 ClassIsland 的「档案设置」里录好课表再来。`,
    };
  }

  const lessons = toScheduleLessons(best.lessons);
  const skipText = summarizeSkips(best);
  const weekText = week.source === 'settings' ? `${week.text}，` : '';
  const rotationText = best.hasRotation ? `本课表含单双周/多周轮换，按${weekText || '本周'}只取了要上的部分` : '';

  return {
    ok: true,
    dir,
    profilesDir,
    settingsPath: settings.path,
    settings,
    profileFile: bestFile.file,
    profileChoice: bestChoice,
    profileFiles: infos,
    week,
    parse: best,
    lessons,
    reason:
      `从 ${bestFile.name} 读到 ${lessons.length} 节课` +
      (rotationText ? `（${rotationText}${skipText}）` : skipText) +
      '，可以直接导入。',
  };
}

/* ============================================================ */
/* 对外：读一个目录 → AiBAR 课表（v1.8.5 签名，向后兼容）             */
/* ============================================================ */

/**
 * 读取某目录（其下 Profiles/）里的 ClassIsland 档案，合成 AiBAR 课表。
 * 任何异常都被吃掉，最坏返回空数组。
 *
 * @param dir 可以是 ClassIsland 应用数据根目录，也可以直接是 Profiles 目录
 */
export function parseClassIslandSchedule(dir: string): ScheduleLesson[] {
  try {
    return readClassIsland(dir).lessons;
  } catch {
    return [];
  }
}

/* ============================================================ */
/* 对外：探测（自动候选 + 手填校验）                               */
/* ============================================================ */

function fail(dir: string, candidates: string[], reason: string): ClassIslandDetectResult {
  return { found: false, dir, feasible: false, reason, candidates, lessons: [] };
}

/**
 * 探测本机已安装的 ClassIsland，或校验用户手填的目录能不能用。
 *
 * 约定（与 UI 上的「留空则自动探测」一一对应）：
 * - `manualDir` 留空 → 逐个试候选目录，取第一个能读出课的
 * - `manualDir` 非空 → **只校验它**，不再偷偷回落到自动探测。
 *   填错就如实告诉用户错在哪，让「我明明装了却读不到」这件事可以自愈。
 *
 * 本函数不抛异常：所有失败都收进 `reason`（人话）。
 */
export function detectClassIsland(manualDir?: string): ClassIslandDetectResult {
  const manual = expandPath(manualDir);
  const auto = autoRootCandidates();
  const candidates = manual ? [manual, ...auto] : auto;

  if (manual) {
    const reading = readClassIsland(manual);
    if (!reading.ok || reading.lessons.length === 0) {
      return fail(manual, candidates, reading.reason || '这个目录里没有读到课表。');
    }
    return {
      found: true,
      dir: manual,
      feasible: true,
      reason: reading.reason,
      candidates,
      lessons: reading.lessons,
    };
  }

  // 自动探测：逐个候选目录试，取第一个真的能读出课的
  for (const root of auto) {
    if (!resolveProfilesDir(root)) continue;
    const reading = readClassIsland(root);
    if (!reading.ok || reading.lessons.length === 0) continue;
    return {
      found: true,
      dir: root,
      feasible: true,
      reason: `已自动在本机检测到 ClassIsland：${reading.reason}`,
      candidates,
      lessons: reading.lessons,
    };
  }

  return fail(
    '',
    candidates,
    '没在本机的常见位置找到 ClassIsland 的课表数据。如果确实装了，把它的安装目录填到下框里，会自动读取。',
  );
}

/* ============================================================ */
/* 对外：完整解释（给 UI 用：找过哪些地方、读到了什么、跳过了哪些）    */
/* ============================================================ */

/** 「解释一次解析」的完整结果 */
export interface ClassIslandExplain extends ClassIslandReading {
  /** 所有探测过的候选 + 体检结果（含逐条依据） */
  candidates: CandidateProbe[];
  /** 周次信息（扁平版） */
  weekInfo: ClassIslandWeekInfo;
}

/**
 * 解释「为什么读到 / 读不到」——UI 用它做「解析到了什么」面板。
 *
 * 与 `detectClassIsland` 的区别：这里不打一枪换一个地方，而是把候选体检结果、
 * 采用的档案、周次来源、被跳过的课表、时间错误全部摊开。
 */
export function explainClassIsland(manualDir?: string, options: ReadingOptions = {}): ClassIslandExplain {
  const manual = expandPath(manualDir);
  const detailed = autoRootCandidatesDetailed();
  const candidates = probeCandidates(detailed);

  if (manual) {
    const reading = readClassIsland(manual, options);
    return { ...reading, candidates, weekInfo: weekInfoOf(reading.week) };
  }

  // 自动：优先用「真的有课」的候选；都没有就用第一个「有 Profiles 和档案」的候选做解释
  let fallback: ClassIslandReading | null = null;
  for (const probe of candidates) {
    if (!probe.profilesDir) continue;
    const reading = readClassIsland(probe.path, options);
    if (reading.ok && reading.lessons.length > 0) {
      return { ...reading, candidates, weekInfo: weekInfoOf(reading.week) };
    }
    if (!fallback && reading.profilesDir) fallback = reading;
  }

  if (fallback) {
    return { ...fallback, candidates, weekInfo: weekInfoOf(fallback.week) };
  }

  const week = makeWeekResolution({ date: options.now ?? new Date() });
  const none: ClassIslandReading = {
    ...failedReading(
      '',
      week,
      '没在本机的常见位置找到 ClassIsland 的课表数据。如果确实装了，把它的安装目录填到下框里，会自动读取。',
    ),
    profileFiles: [],
  };
  return { ...none, candidates, weekInfo: weekInfoOf(week) };
}
