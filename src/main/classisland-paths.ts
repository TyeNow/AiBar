/**
 * ClassIsland 目录定位（主进程）——纯文件系统探测，不 import electron，可被 Node 直接 require 单测。
 *
 * 目标：老师不该被问「你的 ClassIsland 装在哪」。本文件负责把所有「真实安装形态」都试一遍，
 * 并且**每一条候选都带一句依据**（`basis`），这样报告里能逐条解释，UI 也能直接把依据展示出来。
 *
 * 依据来源（不是拍脑袋）：
 * - 官方旧版文档《应用数据备份》https://docs-v1.classisland.tech/app/backup.html：
 *   备份对象是 `Settings.json`、`Config/`、`Profiles/`（备份目录 `./Backups/`），
 *   → 说明 **Profiles/ 与 Settings.json 同级**，都在「应用数据根目录」下。
 * - 社区论坛实机经验（forum.smart-teach.cn，ClassIsland 2.1.0.1 讨论贴）原文：
 *   「找到应用数据根目录：通常是放着 Settings.json 的目录。安装版 Windows 常见位置为
 *    `%APPDATA%\ClassIsland\Data`；文件夹版则通常在程序目录的 `data` 文件夹。」
 *   → 这是「Data 子目录」与「程序目录下 data」两条候选的直接依据。
 * - 仓库源码 `CommonDirectories.AppRootFolderPath`（经 deepwiki 归档的源码索引）：
 *   应用根下有 `Settings.json`、`Profiles/`、`Plugins/`、`Backups/`，`Config/` 在 AppConfigPath。
 * - 官方网站功能页 classisland.tech：提供「文件夹版（便携）」，即随处解压运行 →
 *   便携版必须靠「程序目录 / 盘符根目录下名字含 ClassIsland 的文件夹」去发现，无法写死路径。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 应用数据根目录下的档案目录名（固定，不随版本变） */
export const PROFILES_DIR_NAME = 'Profiles';

/** 便携 / 安装版在程序目录下使用的数据目录名（大小写两种历史写法都出现过） */
const DATA_DIR_NAMES: readonly string[] = ['Data', 'data'];

/** ClassIsland 官方默认档案文件名 */
export const DEFAULT_PROFILE_NAME = 'Default.json';

/** 明确不是课表档案的文件名（同目录下可能出现） */
const NON_PROFILE_NAMES = new Set(['settings.json', 'credentials.json', 'pluginsindex.json']);

/** 一条自动探测候选 + 它的依据 */
export interface RootCandidate {
  /** 候选路径（可能是应用数据根，也可能是 Data 子目录，resolveProfilesDir 两种都认） */
  path: string;
  /** 为什么要把这个路径列进候选（人话，可直接展示） */
  basis: string;
}

/** 档案文件信息（用于「用哪个配置档」的选择依据） */
export interface ProfileFileInfo {
  /** 绝对路径 */
  file: string;
  /** 文件名 */
  name: string;
  /** 修改时间（毫秒） */
  mtimeMs: number;
  /** 字节数 */
  size: number;
}

/** 安全的目录列举：读不到就返回空数组，绝不抛异常 */
export function readDirSafe(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** 是否目录（不抛异常） */
export function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** 是否文件（不抛异常） */
export function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** 文件大小/时间（不抛异常，读不到返回 null） */
export function statSafe(p: string): fs.Stats | null {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

/**
 * 展开用户在输入框里可能直接粘贴的 Windows 环境变量写法。
 * 老师很常直接粘 `%APPDATA%\ClassIsland\Data`（占位提示里就是这么写的），
 * 不展开就会当字面路径判「不存在」，白白让人以为填错了。
 * 同时去掉首尾引号——资源管理器「复制为路径」会带双引号。
 */
export function expandPath(v: unknown): string {
  let s = typeof v === 'string' ? v.trim() : '';
  if (!s) return s;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  let expanded = false;
  s = s.replace(/%([^%]+)%/g, (whole, name: string) => {
    const env = process.env as Record<string, string | undefined>;
    const val = env[name] ?? env[name.toUpperCase()];
    if (typeof val === 'string' && val) {
      expanded = true;
      return val;
    }
    return whole;
  });
  /**
   * 老师粘进来的多半是 Windows 写法（`%APPDATA%\ClassIsland\Data`）。变量展开后
   * 残留的反斜杠在 win32 上本就是合法分隔符；但 ClassIsland 也支持 Linux/macOS
   * （见文件头），那边 `\` 只是普通文件名字符，会让「明明填对了却判不存在」。
   *
   * 只在**确实展开过变量**时归一化：未定义的 `%NOT_DEFINED%\x` 属于字面量，
   * 必须保持原样（测试钉死了这条），不能无条件替换。
   */
  if (expanded && process.platform !== 'win32' && s.includes('\\')) {
    s = s.replace(/\\/g, path.sep);
  }
  // 支持手填 ~/xxx 这种写法（跨平台调试时常见）
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) {
    const home = userHome();
    if (home) s = path.join(home, s.slice(1));
  }
  return s;
}

/** 用户主目录（无则空串） */
export function userHome(): string {
  const env = process.env as Record<string, string | undefined>;
  return env.USERPROFILE ?? env.HOME ?? '';
}

/** %APPDATA%（Roaming） */
export function roamingAppData(): string {
  const env = process.env as Record<string, string | undefined>;
  const home = userHome();
  return env.APPDATA ?? (home ? path.join(home, 'AppData', 'Roaming') : '');
}

/** %LOCALAPPDATA% */
export function localAppData(): string {
  const env = process.env as Record<string, string | undefined>;
  const home = userHome();
  return env.LOCALAPPDATA ?? (home ? path.join(home, 'AppData', 'Local') : '');
}

/** Program Files（64 位） */
export function programFiles(): string {
  const env = process.env as Record<string, string | undefined>;
  return env.ProgramFiles ?? 'C:\\Program Files';
}

/** Program Files (x86) */
export function programFilesX86(): string {
  const env = process.env as Record<string, string | undefined>;
  return env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
}

/** 值得扫描「便携版解压目录」的盘符根（Windows 才有意义） */
function driveRoots(): string[] {
  const env = process.env as Record<string, string | undefined>;
  const out: string[] = [];
  const push = (p: string): void => {
    if (p && !out.includes(p)) out.push(p);
  };
  const sys = env.SystemDrive;
  if (sys) push(`${sys.replace(/[\\/]+$/, '')}\\`);
  if (process.platform !== 'win32') return out;
  // 便携版最常被解压到 D:/E: 等数据盘根目录，探测 C..H（6 次 existsSync，代价可忽略）
  for (const letter of ['C', 'D', 'E', 'F', 'G', 'H']) {
    const root = `${letter}:\\`;
    if (isDir(root)) push(root);
  }
  return out;
}

/**
 * 自动探测候选列表 + 逐条依据（去重保序）。
 *
 * 顺序即优先级：越前面越常见，探测命中越早、越省时间。
 */
export function autoRootCandidatesDetailed(): RootCandidate[] {
  const out: RootCandidate[] = [];
  const seen = new Set<string>();
  /**
   * 去重键：Windows 大小写不敏感（`Data` 与 `data` 是同一个目录，靠 isDir 能命中），
   * 但 Linux/macOS 上大小写敏感——ClassIsland 也支持这两个平台，那边两种写法必须都保留。
   */
  const dedupeKey = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);
  const push = (p: string, basis: string): void => {
    const v = p.trim();
    if (!v) return;
    const key = dedupeKey(v);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ path: v, basis });
  };
  /** 一个根既试它自己，也试它的 Data / data 子目录（安装版与便携版各占一种） */
  const pushWithData = (root: string, basis: string): void => {
    if (!root) return;
    push(root, basis);
    push(path.join(root, DATA_DIR_NAMES[0]), `${basis}（应用数据放在 Data 子目录：${DATA_DIR_NAMES[0]}）`);
    push(path.join(root, DATA_DIR_NAMES[1]), `${basis}（应用数据放在 data 子目录：便携版写法）`);
  };

  const appData = roamingAppData();
  const local = localAppData();
  const pf = programFiles();
  const pf86 = programFilesX86();
  const home = userHome();

  // ① 官方安装版落点（社区实机核对：%APPDATA%\ClassIsland\Data 放 Settings.json 与 Profiles）
  if (appData) {
    pushWithData(
      path.join(appData, 'ClassIsland'),
      '%APPDATA%\\ClassIsland —— 安装版应用数据根（社区实机：Settings.json 所在目录）',
    );
  }
  // ② Local 分支：部分环境（漫游关闭 / 组策略重定向）会落在 Local
  if (local) {
    pushWithData(
      path.join(local, 'ClassIsland'),
      '%LOCALAPPDATA%\\ClassIsland —— 漫游被关闭或路径被重定向时的落点',
    );
  }
  // ③ 系统级安装（程序目录下带 data）
  for (const [root, label] of [
    [pf, '%ProgramFiles%'],
    [pf86, '%ProgramFiles(x86)%'],
  ] as Array<[string, string]>) {
    if (root) {
      pushWithData(
        path.join(root, 'ClassIsland'),
        `${label}\\ClassIsland —— 系统级安装 / 便携版解压到程序目录（数据在程序目录 data）`,
      );
      // Program Files 下名字带 ClassIsland 的兄弟目录（"ClassIsland 2.0" 这类带版本号的装法）
      for (const name of readDirSafe(root)) {
        if (!/classisland/i.test(name)) continue;
        pushWithData(path.join(root, name), `${label} 下名字含 ClassIsland 的目录 —— 带版本号的安装目录名`);
      }
    }
  }
  // ④ 用户级安装（VS Code 式 per-user 安装目录）
  const programs = local ? path.join(local, 'Programs') : '';
  if (programs) {
    pushWithData(path.join(programs, 'ClassIsland'), '%LOCALAPPDATA%\\Programs\\ClassIsland —— 用户级安装目录');
    for (const name of readDirSafe(programs)) {
      if (!/classisland/i.test(name)) continue;
      pushWithData(path.join(programs, name), '%LOCALAPPDATA%\\Programs 下名字含 ClassIsland 的目录');
    }
  }
  // ⑤ 便携版同目录：主目录 / 桌面 / 下载 / 文档 下名字含 ClassIsland 的文件夹
  const scanBases: Array<[string, string]> = [
    [home, '%USERPROFILE%'],
    [home ? path.join(home, 'Desktop') : '', '%USERPROFILE%\\Desktop'],
    [home ? path.join(home, 'Downloads') : '', '%USERPROFILE%\\Downloads'],
    [home ? path.join(home, 'Documents') : '', '%USERPROFILE%\\Documents'],
  ];
  for (const [base, label] of scanBases) {
    if (!base) continue;
    for (const name of readDirSafe(base)) {
      if (!/classisland/i.test(name)) continue;
      pushWithData(path.join(base, name), `${label} 下名字含 ClassIsland 的目录 —— 便携版解压常见落点`);
    }
  }
  // ⑥ 盘符根目录：便携版最常被解压到 D:\ClassIsland 这类位置
  for (const root of driveRoots()) {
    for (const name of readDirSafe(root)) {
      if (!/classisland/i.test(name)) continue;
      pushWithData(path.join(root, name), `${root} 下名字含 ClassIsland 的目录 —— 便携版解压到盘符根目录`);
    }
  }

  return out;
}

/**
 * 自动探测用的候选路径（去重保序）。等价于 `autoRootCandidatesDetailed().map(c => c.path)`，
 * 保留这个函数是为了不破坏已有调用方（ipc / 探测结果里的 candidates 字段）。
 */
export function autoRootCandidates(): string[] {
  return autoRootCandidatesDetailed().map((c) => c.path);
}

/**
 * 在 `parent` 下找一个名字（大小写不敏感）匹配的子目录，返回**磁盘上的真实名字**。
 *
 * 为什么要返回真实名字：Windows 文件系统大小写不敏感，`Data` 与 `data` 指向同一个目录，
 * 但把用户实际写的 `data` 报成 `Data` 会让人对着资源管理器找不到（也不利于日志排查）。
 * 找不到返回 null。
 */
function childDirName(parent: string, name: string): string | null {
  const entries = readDirSafe(parent);
  const exact = entries.find((e) => e === name);
  if (exact) return isDir(path.join(parent, exact)) ? exact : null;
  const insensitive = entries.find((e) => e.toLowerCase() === name.toLowerCase());
  if (insensitive) return isDir(path.join(parent, insensitive)) ? insensitive : null;
  return null;
}

/**
 * 把「用户可能给出的目录」解析成真正的 Profiles 目录。
 *
 * 认三种给法（覆盖真实布局）：
 * 1. 直接给 `Profiles` 本身
 * 2. 给应用数据根目录（下面直接有 `Profiles/`）
 * 3. 给安装目录 / `%APPDATA%\ClassIsland`（下面有 `Data\Profiles` 或 `data\Profiles`）
 * 都不是则返回 null。
 *
 * 返回的路径使用磁盘上的真实大小写（`data` 不会被报成 `Data`），便于用户按路径去核对。
 */
export function resolveProfilesDir(dir: unknown): string | null {
  let p = expandPath(dir);
  if (!p) return null;
  // 用户可能直接选中档案文件（Default.json），这里容错回退到它所在目录
  if (isFile(p) && p.toLowerCase().endsWith('.json')) {
    const parent = path.dirname(p);
    if (path.basename(parent).toLowerCase() === 'profiles') return parent;
    p = parent;
  }
  if (!isDir(p)) return null;

  const selfProfiles = childDirName(p, PROFILES_DIR_NAME);
  if (path.basename(p).toLowerCase() === 'profiles') return p;
  if (selfProfiles) return path.join(p, selfProfiles);
  for (const dataName of DATA_DIR_NAMES) {
    const dataDir = childDirName(p, dataName);
    if (!dataDir) continue;
    const base = path.join(p, dataDir);
    const nested = childDirName(base, PROFILES_DIR_NAME);
    if (nested) return path.join(base, nested);
  }
  return null;
}

/**
 * 列出 Profiles 目录下值得读的档案文件 + 元信息（按「修改时间最新优先」排序）。
 *
 * 为什么按修改时间而不是文件名：`Profiles/` 下可以有多个配置档（老师建了「高一(3)班」
 * 「高二(1)班」两份），**最近被保存过的那份才是当前在用的**；写死 `Default.json` 会读错。
 * 同修改时间时 `Default.json` 优先，再退化为文件名排序，保证结果稳定可复现。
 */
export function profileFilesDetailed(profilesDir: string): ProfileFileInfo[] {
  const names = readDirSafe(profilesDir).filter((n) => {
    if (!n.toLowerCase().endsWith('.json')) return false;
    if (n.startsWith('.')) return false;
    if (NON_PROFILE_NAMES.has(n.toLowerCase())) return false;
    return isFile(path.join(profilesDir, n));
  });
  const infos: ProfileFileInfo[] = [];
  for (const name of names) {
    const file = path.join(profilesDir, name);
    const stat = statSafe(file);
    if (!stat || !stat.isFile()) continue;
    infos.push({ file, name, mtimeMs: stat.mtimeMs, size: stat.size });
  }
  const defaultKey = DEFAULT_PROFILE_NAME.toLowerCase();
  infos.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    const aDefault = a.name.toLowerCase() === defaultKey ? 0 : 1;
    const bDefault = b.name.toLowerCase() === defaultKey ? 0 : 1;
    if (aDefault !== bDefault) return aDefault - bDefault;
    return a.name.localeCompare(b.name);
  });
  return infos;
}

/**
 * 列出 Profiles 目录下的档案文件（绝对路径），默认顺序 = 修改时间最新优先。
 *
 * @param profilesDir Profiles 目录
 * @param explicitName 显式指定的档案文件名（如 `高二(1)班.json`）；命中时排在第一位
 */
export function profileFiles(profilesDir: string, explicitName?: string): string[] {
  const infos = profileFilesDetailed(profilesDir);
  const wanted = typeof explicitName === 'string' ? explicitName.trim().toLowerCase() : '';
  const ordered = wanted
    ? [
        ...infos.filter((i) => i.name.toLowerCase() === wanted),
        ...infos.filter((i) => i.name.toLowerCase() !== wanted),
      ]
    : infos;
  return ordered.map((i) => i.file);
}

/** 一条候选的体检结果（供 UI 展示「我们找过哪些地方」） */
export interface CandidateProbe {
  path: string;
  basis: string;
  exists: boolean;
  /** 解析出的 Profiles 目录（不存在则为 null） */
  profilesDir: string | null;
  /** Profiles 下档案文件个数 */
  profileCount: number;
}

/** 体检一批候选目录（只读，不抛异常） */
export function probeCandidates(candidates: readonly RootCandidate[]): CandidateProbe[] {
  return candidates.map((c) => {
    const exists = isDir(c.path);
    const profilesDir = resolveProfilesDir(c.path);
    const profileCount = profilesDir ? profileFiles(profilesDir).length : 0;
    return { path: c.path, basis: c.basis, exists, profilesDir, profileCount };
  });
}
