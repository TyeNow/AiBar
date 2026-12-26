/**
 * ClassIsland `Settings.json` 里的「周次」相关设置读取（主进程）。
 *
 * 为什么需要它：课表档案（Profiles/*.json）只写「第几周上」，**不写「现在是第几周」**。
 * 当前周由 `Settings.SingleWeekStartTime`（单周开始时间）决定，而它在应用数据根目录的
 * `Settings.json` 里（与 `Profiles/` 同级，见官方旧版文档《应用数据备份》列出的备份清单）。
 *
 * 依据（ClassIsland 仓库 commit 3fc7dc8c，`ClassIsland/Models/Settings.cs`）：
 * - `SingleWeekStartTime: DateTime`       默认「本周周日」：`DateTime.Today.AddDays(-(int)DateTime.Today.DayOfWeek)`
 * - `MultiWeekRotationOffset: int[]`      按「周期长度」索引，默认 `[-1, -1, 0, 0, 0]`
 * - `MultiWeekRotationMaxCycle: int`      旧版默认 4，官网称最高支持 9 周轮换
 *
 * 解析一律容错：文件不存在 / 不是 JSON / 字段类型不对，都只影响「当前周是否可知」，
 * 绝不抛异常、绝不因此拒绝导入课表。
 */

import fs from 'node:fs';
import path from 'node:path';
import { readDirSafe, statSafe } from './classisland-paths';
import { DEFAULT_MAX_CYCLE, HARD_MAX_CYCLE, parseDateValue } from './classisland-week';

/** Settings.json 的文件名（大小写两种写法都认，Linux 上大小写敏感） */
const SETTINGS_NAMES: readonly string[] = ['Settings.json', 'settings.json'];

/** 单读一个 Settings.json 的结果 */
export interface SettingsSnapshot {
  /** 实际读取的文件路径；没读到为 null */
  path: string | null;
  /** `SingleWeekStartTime`（本地日期，只保留年月日） */
  weekStart: Date | null;
  /** 周期长度 → 偏移（`MultiWeekRotationOffset`） */
  offsets: Record<number, number>;
  /** `MultiWeekRotationMaxCycle` */
  maxCycle: number;
  /** 解析过程中的降级说明（人话） */
  warnings: string[];
  /** Settings.json 顶层字段名（诊断用，便于发现版本差异） */
  keys: string[];
}

/** 空快照（读不到任何东西时的确定返回值） */
export function emptySettingsSnapshot(warnings: readonly string[] = []): SettingsSnapshot {
  return {
    path: null,
    weekStart: null,
    offsets: {},
    maxCycle: DEFAULT_MAX_CYCLE,
    warnings: [...warnings],
    keys: [],
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 大小写不敏感取字段（ClassIsland 不同版本的序列化命名策略偶尔会变） */
function fieldOf(obj: Record<string, unknown>, names: readonly string[]): unknown {
  const wanted = names.map((n) => n.toLowerCase());
  for (const [k, v] of Object.entries(obj)) {
    if (wanted.includes(k.toLowerCase())) return v;
  }
  return undefined;
}

/**
 * `MultiWeekRotationOffset` 可能是数组（`[-1,-1,0,0,0]`，下标 = 周期长度），
 * 也可能是对象（`{"2":0,"3":0}`）。两种都收，非法项直接丢。
 */
export function parseOffsets(v: unknown): Record<number, number> {
  const out: Record<number, number> = {};
  const put = (key: unknown, value: unknown): void => {
    const len = Math.trunc(Number(key));
    const off = Math.trunc(Number(value));
    if (!Number.isFinite(len) || len < 2 || len > HARD_MAX_CYCLE) return;
    if (!Number.isFinite(off)) return;
    out[len] = off;
  };
  if (Array.isArray(v)) {
    v.forEach((value, index) => put(index, value));
    return out;
  }
  if (isObject(v)) {
    for (const [k, value] of Object.entries(v)) put(k, value);
  }
  return out;
}

/**
 * 解析 Settings.json 文本（纯函数，便于单测直接塞字符串）。
 *
 * @param text 文件内容
 * @param filePath 仅用于回填 `path` 字段，不参与解析
 */
export function parseSettingsText(text: string, filePath: string | null = null): SettingsSnapshot {
  const warnings: string[] = [];
  let root: unknown;
  try {
    root = JSON.parse(text) as unknown;
  } catch {
    return emptySettingsSnapshot(['Settings.json 不是合法 JSON，当前周无法确定']);
  }
  if (!isObject(root)) {
    return emptySettingsSnapshot(['Settings.json 顶层不是对象，当前周无法确定']);
  }

  const keys = Object.keys(root);
  const startRaw = fieldOf(root, ['SingleWeekStartTime', 'WeekStartTime', 'SingleWeekStart']);
  const weekStart = parseDateValue(startRaw);
  if (startRaw !== undefined && !weekStart) {
    warnings.push('Settings.json 里的 SingleWeekStartTime 解析不出来，当前周按第 1 周处理');
  }

  const maxRaw = Math.trunc(Number(fieldOf(root, ['MultiWeekRotationMaxCycle', 'WeekRotationMaxCycle'])));
  let maxCycle = DEFAULT_MAX_CYCLE;
  if (Number.isFinite(maxRaw) && maxRaw >= 2) {
    maxCycle = Math.min(HARD_MAX_CYCLE, maxRaw);
    if (maxRaw > HARD_MAX_CYCLE) {
      warnings.push(`Settings.json 的 MultiWeekRotationMaxCycle=${maxRaw} 超出已知上限，按 ${HARD_MAX_CYCLE} 处理`);
    }
  }

  const offsets = parseOffsets(fieldOf(root, ['MultiWeekRotationOffset', 'WeekRotationOffset']));

  return { path: filePath, weekStart, offsets, maxCycle, warnings, keys };
}

/** 读一个 Settings.json 文件（读不到返回空快照，不抛异常） */
export function readSettingsFile(file: string): SettingsSnapshot {
  const stat = statSafe(file);
  if (!stat || !stat.isFile()) {
    return emptySettingsSnapshot([`读不到 ${path.basename(file)}`]);
  }
  // Settings.json 正常只有几 KB；超过 4MB 必然不是我们要的那份
  if (stat.size > 4 * 1024 * 1024) {
    return emptySettingsSnapshot([`${path.basename(file)} 过大（${stat.size} 字节），跳过`]);
  }
  try {
    return parseSettingsText(fs.readFileSync(file, 'utf8'), file);
  } catch {
    return emptySettingsSnapshot([`${path.basename(file)} 读取失败`]);
  }
}

/** 在某个目录里找 Settings.json（大小写两种写法都试） */
function pickSettingsIn(dir: string): string | null {
  if (!dir) return null;
  const names = new Set(readDirSafe(dir));
  for (const want of SETTINGS_NAMES) {
    if (names.has(want)) return path.join(dir, want);
  }
  // 极端情况：文件名大小写混写（Settings.JSON）
  for (const name of names) {
    if (name.toLowerCase() === 'settings.json') return path.join(dir, name);
  }
  return null;
}

/**
 * 在 Profiles 目录附近找 Settings.json。
 *
 * 搜索顺序（都存在的话取第一个）：
 * 1. Profiles 的同级目录（官方布局：`<AppRoot>/Settings.json` + `<AppRoot>/Profiles/`）
 * 2. 上一级（用户可能把 `Profiles` 放深了一层，如 `<安装目录>/data/Profiles`）
 * 3. 调用方额外给的根目录（自动探测命中的根）
 */
export function findSettingsFile(profilesDir: string, extraRoots: readonly string[] = []): string | null {
  const dirs: string[] = [];
  const push = (p: string): void => {
    if (p && !dirs.includes(p)) dirs.push(p);
  };
  push(path.dirname(profilesDir));
  push(path.dirname(path.dirname(profilesDir)));
  for (const root of extraRoots) push(root);
  for (const dir of dirs) {
    const hit = pickSettingsIn(dir);
    if (hit) return hit;
  }
  return null;
}

/**
 * 从「Profiles 目录 + 额外根」读出周次设置快照（最高优先级的一次性入口）。
 * 读不到就给空快照 + 警告，不抛异常。
 */
export function loadSettingsFor(profilesDir: string, extraRoots: readonly string[] = []): SettingsSnapshot {
  const file = findSettingsFile(profilesDir, extraRoots);
  if (!file) {
    return emptySettingsSnapshot(['没找到 ClassIsland 的 Settings.json，当前周无法确定']);
  }
  return readSettingsFile(file);
}
