/**
 * window-probe.ts —— R13：把「PPT 开着」改成「PPT 正在放映」。
 *
 * ## 为什么要做这件事
 *
 * 旧检测（`detector.ts`）只看进程名：只要 `POWERPNT.EXE` 活着就算「在放 PPT」。
 * 老师上午备课时把课件打开放在后台，球就一直挂在「图解」状态；真正放映时反而
 * 因为窗口层级问题被压住。**进程存在 ≠ 正在放映**，这两件事必须拆开。
 *
 * 放映的硬特征只有一个：**有一张铺满某块显示器的可见顶层窗口**。
 * 所以这里枚举所有顶层窗口 + 所有显示器，做几何匹配。
 *
 * ## 为什么用 PowerShell 而不是原生模块
 *
 * 仓库约束是「不引入需要 node-gyp 编译的依赖」。窗口枚举只能靠 Win32 API，
 * 走 PowerShell + 内联 C#（Add-Type）是唯一不需要编译期的路径。
 * 代价是每次调用要起一个 powershell 进程（约 200–500ms），
 * 因此**调用方必须门控**：只在 tasklist 已经看到放映类进程时才探（见 `detector.ts`）。
 *
 * ## DPI 的坑（重要，别踩第二遍）
 *
 * `GetWindowRect` 返回的坐标是否物理像素，取决于**调用进程**的 DPI 感知级别。
 * 不声明感知时，Windows 会按系统 DPI 做虚拟化，125% 下 1920 宽的窗口会报成 1536，
 * 于是「铺满显示器」判定直接失败。
 *
 * 对策：在枚举前调用 `SetProcessDPIAware()`（v1，系统级感知）。
 * 这只对**主显示器同一缩放比例**的场景完全准确；多显示器混合缩放时，
 * 副屏仍可能被虚拟化，所以几何匹配留了 2% 容差，并由调用方保留进程级兜底。
 *
 * ## 纯函数 / 副作用的分界
 *
 * `parseProbeDump` / `isFullscreenOnAnyMonitor` / `findSlideshow` 全是纯函数，
 * 可以脱离 Windows 单测（`tests/window-probe.test.mjs`）；
 * 只有 `probeWindows` 会真正 spawn 进程。
 */
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 屏幕矩形（Win32 约定：right/bottom 是开区间） */
export interface WindowRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface WindowInfo extends WindowRect {
  /** 窗口句柄（十进制字符串，仅为诊断可读，不参与逻辑） */
  handle: string;
  pid: number;
  /** 进程镜像名，**大写**（与 detector 的名单同一口径） */
  process: string;
  /** 窗口类名，如 `screenClass` */
  className: string;
  /** 窗口标题（N06 隐藏规则要用「标题包含」匹配；取不到时为空串） */
  title: string;
  /** 是否是当前前台窗口 */
  foreground: boolean;
  visible: boolean;
}

export interface MonitorInfo extends WindowRect {
  primary: boolean;
}

export interface ProbeResult {
  /** 探针本身是否成功（进程起得来、脚本能跑、输出能解析） */
  ok: boolean;
  windows: WindowInfo[];
  monitors: MonitorInfo[];
  error?: string;
}

/**
 * 已知的放映窗口类名（小写比较）。
 *
 * 几何匹配是主判据，这份名单只是**加分项**：某些放映窗口因为 DPI 虚拟化或
 * 边框差异，几何上差几个像素会被漏判，类名能把它捞回来。
 * 名单刻意保守——只放高置信度的，宁可漏，不可错。
 */
const SLIDESHOW_CLASSES: ReadonlySet<string> = new Set([
  'screenclass', // PowerPoint 全屏放映窗口（最典型）
  'pptviewclass', // 旧版 PowerPoint Viewer
  'wpspresentationclass', // WPS 演示放映
]);

/**
 * Valpha-fix14：放映窗口**标题**判据。
 *
 * 老师现场截图里 WPS 放映窗口标题是：
 *   `WPS Presentation Slide Show - [第三章 2 磁感应强度 磁通量.pptx]`
 * 这类标题是最不依赖 DPI / 类名 / 显示器几何的硬信号，比 `findSlideshow()` 的
 * 几何匹配稳得多。中文版还可能写「幻灯片放映」「正在演示」。
 *
 * 注意它的定位：**只做诊断增强**。detector 的 `ppt` 已改为「放映类进程在即 true」，
 * 标题匹配用于把 `slideshow` 诊断字段填准，不参与门控裁决（不否决进程信号）。
 */
const SLIDESHOW_TITLE_RE = /slide\s*show|幻灯片放映|正在放映|演示文稿\s*[-–—]|powerpoint\s*slide\s*show|presentation\s*slide\s*show|放映中|全屏放映/i;

export function titleLooksLikeSlideshow(w: WindowInfo): boolean {
  return w.visible && SLIDESHOW_TITLE_RE.test(w.title ?? '');
}

/**
 * 系统外壳的全屏窗口黑名单。
 *
 * 真机实测发现：`TextInputHost.exe` 的 `Windows.UI.Core.CoreWindow` 报出来的矩形
 * 正好是 0,0–1920,1080，几何上完全「铺满显示器」，但它是输入法候选框宿主，
 * 不是任何人在放映。同类还有桌面 Progman、任务栏 Shell_TrayWnd。
 *
 * 生产路径上 `processNames` 白名单已经能挡掉它们，但诊断 / 将来放宽名单时
 * 必须有一道独立的兜底，否则「没放映也判成放映」会让球在桌面上乱动。
 */
const SHELL_CLASSES: ReadonlySet<string> = new Set([
  'progman',
  'shell_traywnd',
  'windows.ui.core.corewindow',
  'applicationframeewindow',
  'multitaskingviewframe',
  'workerw',
]);

/** 默认容许的几何误差比例（相对显示器短边），另加 8px 绝对下限 */
const TOL_RATIO = 0.02;
const TOL_FLOOR_PX = 8;

function num(raw: string | undefined): number {
  if (raw === undefined) return NaN;
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * 解析 PowerShell 探针的 stdout。
 *
 * 格式（`|` 分隔，一行一条，坏行直接跳过——探针输出被截断时不能让整个检测崩掉）：
 * ```
 * W|handle|pid|className|left|top|right|bottom|foreground|visible|process
 * M|left|top|right|bottom|primary
 * ```
 */
export function parseProbeDump(stdout: string): { windows: WindowInfo[]; monitors: MonitorInfo[] } {
  const windows: WindowInfo[] = [];
  const monitors: MonitorInfo[] = [];
  if (typeof stdout !== 'string' || !stdout) return { windows, monitors };

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const f = line.split('|');
    if (f[0] === 'W') {
      // 字段少于 11 说明这行被截断/格式不对，丢弃而不是猜
      if (f.length < 11) continue;
      const pid = num(f[2]);
      const left = num(f[4]);
      const top = num(f[5]);
      const right = num(f[6]);
      const bottom = num(f[7]);
      if (!Number.isFinite(pid) || Number.isNaN(left) || Number.isNaN(top)) continue;
      if (Number.isNaN(right) || Number.isNaN(bottom)) continue;
      if (right <= left || bottom <= top) continue; // 退化矩形（最小化窗口）无意义
      windows.push({
        handle: f[1] ?? '',
        pid,
        className: f[3] ?? '',
        left,
        top,
        right,
        bottom,
        foreground: f[8] === '1',
        visible: f[9] === '1',
        // 进程名统一大写，与 detector 的 PPT_NAMES 同一口径
        process: (f[10] ?? '').toUpperCase(),
        // N06：标题可能含 `|`，所以它是**最后一个字段**，用 slice 拼回去而不是直接取 f[11]
        title: f.length > 11 ? f.slice(11).join('|') : '',
      });
    } else if (f[0] === 'M') {
      if (f.length < 6) continue;
      const left = num(f[1]);
      const top = num(f[2]);
      const right = num(f[3]);
      const bottom = num(f[4]);
      if ([left, top, right, bottom].some((v) => Number.isNaN(v))) continue;
      if (right <= left || bottom <= top) continue;
      monitors.push({ left, top, right, bottom, primary: f[5] === '1' });
    }
  }
  return { windows, monitors };
}

/** 容差：短边的 2%，但不小于 8px（100% 缩放下 1920×1080 屏 → 21px） */
function tolerance(m: MonitorInfo): number {
  const shortSide = Math.min(m.right - m.left, m.bottom - m.top);
  return Math.max(TOL_FLOOR_PX, Math.round(shortSide * TOL_RATIO));
}

/**
 * 判断窗口是否「铺满某一块显示器」，命中则返回那块显示器。
 *
 * 为什么按显示器而不是按虚拟桌面整体比：双屏时虚拟桌面宽度是 3840，
 * 一块屏上的全屏窗口只占一半，按整体算会漏判。
 */
export function isFullscreenOnAnyMonitor(
  w: WindowInfo,
  monitors: readonly MonitorInfo[],
): MonitorInfo | null {
  if (!w.visible) return null;
  if (w.right <= w.left || w.bottom <= w.top) return null;
  for (const m of monitors) {
    const tol = tolerance(m);
    if (
      Math.abs(w.left - m.left) <= tol &&
      Math.abs(w.top - m.top) <= tol &&
      Math.abs(w.right - m.right) <= tol &&
      Math.abs(w.bottom - m.bottom) <= tol
    ) {
      return m;
    }
  }
  return null;
}

export interface FindSlideshowOptions {
  /** 允许的放映进程（大写）。空集合 = 不做进程过滤（只用于诊断） */
  processNames?: ReadonlySet<string>;
  /** 本应用自己的 pid，必须排除（AiBAR 的实况窗在极端情况下也可能铺满） */
  selfPids?: ReadonlySet<number>;
}

/**
 * 从窗口列表里找出「正在放映」的那个窗口。
 *
 * 优先级：
 * 1. 类名在 `SLIDESHOW_CLASSES` 里 + 可见 → 直接认（几何可能被 DPI 弄脏）
 * 2. 几何上铺满某块显示器 + 进程在名单里 → 认
 * 3. 其余（含「最大化但没全屏」的编辑窗口）→ 不认
 *
 * 注意：**最大化 ≠ 全屏**。PPT 编辑窗口最大化后仍留标题栏与功能区，
 * 矩形比显示器小一截，自然会落到第 3 条。这正是 R13 想要的区分。
 */
export function findSlideshow(
  windows: readonly WindowInfo[],
  monitors: readonly MonitorInfo[],
  opts: FindSlideshowOptions = {},
): WindowInfo | null {
  const { processNames, selfPids } = opts;
  const candidates = windows.filter((w) => {
    if (!w.visible) return false;
    if (selfPids?.has(w.pid)) return false;
    // 外壳窗口（输入法宿主、桌面、任务栏）无论几何多像都不是放映
    if (SHELL_CLASSES.has(w.className.toLowerCase())) return false;
    // 大小写不敏感：解析层已经统一大写，但这里再兜一次——
    // 直接构造 WindowInfo 的调用方（诊断、探针脚本、将来的其它数据源）不该被大小写绊倒
    if (processNames && processNames.size > 0 && !processNames.has(w.process.toUpperCase())) return false;
    return true;
  });

  for (const w of candidates) {
    if (SLIDESHOW_CLASSES.has(w.className.toLowerCase()) && isFullscreenOnAnyMonitor(w, monitors)) {
      return w;
    }
  }
  for (const w of candidates) {
    if (isFullscreenOnAnyMonitor(w, monitors)) return w;
  }
  return null;
}

/** 探针脚本在临时目录里的固定文件名（同进程内只写一次） */
const SCRIPT_NAME = 'aibar-window-probe.ps1';

/**
 * PowerShell 脚本正文（常驻循环版）。
 *
 * ## 为什么是常驻而不是每次 spawn
 *
 * 一次性的 PowerShell 调用实测要 **2–5 秒**（进程启动 + 程序集加载 + 枚举），
 * 而检测是每 3 秒一轮——每次都 spawn 等于让 CPU 一直跑在 100% 边缘，
 * 老师放 PPT 动画必然掉帧。
 *
 * 所以脚本自己是一个 `while` 循环：**启动一次**把 C# 编译好，之后每 2 秒
 * 只做一次枚举并把整帧推给 stdout。Node 侧按 `#END#` 切帧，永远只读最新一帧，
 * 检测循环本身变成纯内存读取。
 *
 * Vbeta-fix14：帧间隔由 1.5s 放宽到 2s。教学一体机上开着 EasiNote、多个 Electron
 * 应用与 500+ 幽灵设备，单次全量 EnumWindows 并不便宜；消费端 detector 才 3s 轮询、
 * 帧过期阈值 12s，2s 一帧仍有 6 帧余量，识别时效无损，单进程 CPU 约降 25%。
 *
 * 帧格式：若干 `W|…` / `M|…` 行 + 一行 `#END#` 作为分隔。
 *
 * ## 为什么把窗口枚举的回调放进 C#
 *
 * 在 PowerShell 里用 `[Delegate]::CreateDelegate` 拼 EnumWindows 回调很脆
 * （参数封送容易出错、GC 可能提前回收委托）。放进 C# 是一次编译、处处可用。
 */
const PS_SCRIPT = `param([switch]$Once)
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$code = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class AibarWinProbe
{
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    private delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    private delegate bool MonitorEnumProc(IntPtr hMon, IntPtr hdc, ref RECT rc, IntPtr data);

    [StructLayout(LayoutKind.Sequential)]
    public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc cb, IntPtr data);
    [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr hMon, ref MONITORINFO mi);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int n);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();

    public static string ProcessName(uint pid)
    {
        try { return Process.GetProcessById((int)pid).ProcessName; }
        catch { return ""; }
    }

    public static string Dump()
    {
        // Declare DPI awareness BEFORE reading any coordinates, otherwise the
        // rectangles we get back are virtualized DIPs and the 125% case never matches.
        SetProcessDPIAware();
        IntPtr fg = GetForegroundWindow();
        List<string> rows = new List<string>();
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            RECT r;
            if (!GetWindowRect(h, out r)) return true;
            StringBuilder sb = new StringBuilder(256);
            GetClassName(h, sb, 256);
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            StringBuilder title = new StringBuilder(512);
            GetWindowText(h, title, 512);
            rows.Add(string.Join("|", new string[] {
                "W",
                h.ToInt64().ToString(),
                pid.ToString(),
                sb.ToString(),
                r.Left.ToString(),
                r.Top.ToString(),
                r.Right.ToString(),
                r.Bottom.ToString(),
                (h == fg ? "1" : "0"),
                (IsWindowVisible(h) ? "1" : "0"),
                ProcessName(pid),
                // Title must be the LAST field: it may contain '|' (sanitized to '/').
                title.ToString().Replace("|", "/")
            }));
            return true;
        }, IntPtr.Zero);
        // Monitors come from EnumDisplayMonitors rather than System.Windows.Forms.Screen:
        // loading the WinForms assembly alone costs ~1s per probe, which is what made
        // every sample take 2s+ before this was measured.
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr hMon, IntPtr hdc, ref RECT rc, IntPtr d)
        {
            MONITORINFO mi = new MONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
            if (GetMonitorInfo(hMon, ref mi))
            {
                rows.Add("M|" + mi.rcMonitor.Left + "|" + mi.rcMonitor.Top + "|" + mi.rcMonitor.Right + "|" + mi.rcMonitor.Bottom + "|" + (((mi.dwFlags & 1) != 0) ? "1" : "0"));
            }
            else
            {
                rows.Add("M|" + rc.Left + "|" + rc.Top + "|" + rc.Right + "|" + rc.Bottom + "|0");
            }
            return true;
        }, IntPtr.Zero);
        return string.Join("\\n", rows.ToArray());
    }
}
'@
# NOTE: this script must stay pure ASCII. Windows PowerShell 5.1 reads .ps1 files as
# ANSI (GBK on zh-CN) unless they carry a UTF-8 BOM; a Chinese comment written as
# UTF-8-without-BOM gets mis-decoded and its trailing byte swallows the line break,
# which silently turns the NEXT line into part of the comment. That bug cost us a
# whole debugging round: $cacheDir ended up null and Join-Path threw.
# Say "why" in the TypeScript doc comment above, not in here.
#
# Compile cache: Add-Type runs csc every time (~1.5s). Doing that every 3s during a
# lesson spikes the CPU enough to drop frames in PPT animations, so compile once to
# a dll and LoadFrom afterwards. Bump the version suffix whenever $code changes,
# otherwise a stale type gets loaded and new fields silently read as empty.
$cacheDir = Join-Path $env:TEMP 'aibar-probe'
if (-not $env:TEMP) { $cacheDir = Join-Path $PWD 'aibar-probe' }
$dll = Join-Path $cacheDir 'AibarWinProbe-v3.dll'
$loaded = $false
if (Test-Path $dll) {
    try {
        [void][System.Reflection.Assembly]::LoadFrom($dll)
        $loaded = $true
    } catch {
        $loaded = $false
    }
}
if (-not $loaded) {
    New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
    Add-Type -TypeDefinition $code -OutputAssembly $dll -OutputType Library
    [void][System.Reflection.Assembly]::LoadFrom($dll)
}
# Emit the whole dump in ONE Write-Output call, then a frame terminator.
# Writing 120 lines one by one costs ~0.8s of pipeline formatting overhead per frame.
while ($true) {
    try {
        Write-Output ([AibarWinProbe]::Dump())
    } catch {
        Write-Output ("E|" + $_.Exception.Message)
    }
    Write-Output '#END#'
    [Console]::Out.Flush()
    # -Once：诊断/单测用的一次性模式（出一帧就退出）。
    # 不加这个开关时脚本是常驻的，用 execFile 直接跑会一直挂着直到超时被杀，
    # 表现是 ok=false 且 stderr 为空（进程被 SIGKILL，没机会写错误）。
    if ($Once) { break }
    Start-Sleep -Milliseconds 2000
}
`;

let scriptPath: string | null = null;

/** 把脚本落到临时目录（只写一次；文件被清掉会重写） */
function ensureScript(): string {
  const dir = path.join(os.tmpdir(), 'aibar-probe');
  const target = path.join(dir, SCRIPT_NAME);
  if (scriptPath === target && existsSync(target)) return target;
  mkdirSync(dir, { recursive: true });
  // 写 BOM：即便将来有人往脚本里加了中文，PowerShell 5.1 也会按 UTF-8 读而不是 GBK。
  // 纯 ASCII 时 BOM 无副作用，等于给这个坑上双保险。
  writeFileSync(target, `\uFEFF${PS_SCRIPT}`, 'utf8');
  scriptPath = target;
  return target;
}

/**
 * 探针超时。
 *
 * 第一次运行要 `Add-Type` 现场编译 C# 并落成 dll（实测 2.5–3.5s），加上
 * PowerShell 冷启动，4s 曾经直接把首次探针打断——表现是 `ok=false` 且 stderr 为空
 * （进程被 SIGKILL，还没来得及写错误）。8s 给足首次编译的余量；
 * 之后命中 dll 缓存时单次约 0.6s，远在阈值内。
 */
const PROBE_TIMEOUT_MS = 8000;

function runPowerShell(exe: string, args: string[]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile(exe, args, { timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        // 把 stderr 带出去：探针失败时诊断包要能看到 PowerShell 到底报了哪一句，
        // 否则线上只看到 "Command failed"，等于没有信息
        const detail = typeof stderr === 'string' ? stderr.trim().slice(0, 600) : '';
        const e = err instanceof Error ? err : new Error(String(err));
        reject(new Error(detail ? `${e.message} :: ${detail}` : e.message));
        return;
      }
      resolve(typeof stdout === 'string' ? stdout : '');
    });
  });
}

/**
 * 真正去枚举一次窗口与显示器。
 *
 * **绝不 throw**：探针失败（PowerShell 被策略禁用、没有 powershell.exe、
 * 超时、输出乱码）统一返回 `{ok:false}`，调用方据此回退到进程级判定。
 * 这是整个 R13 的安全阀——检测精度可以让步，但「主动模式突然完全不触发」不行。
 */
export async function probeWindows(): Promise<ProbeResult> {
  if (process.platform !== 'win32') {
    return { ok: false, windows: [], monitors: [], error: 'non-win32' };
  }
  let script: string;
  try {
    script = ensureScript();
  } catch (err) {
    return { ok: false, windows: [], monitors: [], error: `write-script: ${String(err)}` };
  }
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Once'];
  let stdout = '';
  try {
    stdout = await runPowerShell('powershell', args);
  } catch (first) {
    // 少数机器只有 PowerShell 7（pwsh）；再失败才算探针不可用
    try {
      stdout = await runPowerShell('pwsh', args);
    } catch {
      return { ok: false, windows: [], monitors: [], error: `spawn: ${String(first)}` };
    }
  }
  const { windows, monitors } = parseProbeDump(stdout);
  // 显示器列表为空说明脚本在中途挂了（EnumWindows 之前就抛），不能当成"没有放映"
  if (monitors.length === 0) {
    return { ok: false, windows, monitors, error: 'no-monitor' };
  }
  return { ok: true, windows, monitors };
}

// ============================================================================
// 常驻探针：一帧一帧推，检测循环零成本读取
// ============================================================================

/** 帧结束标记（与 PS_SCRIPT 里的 `#END#` 必须一致） */
const FRAME_END = '#END#';

/**
 * 从累积缓冲区里切出所有完整帧，返回剩余的不完整部分。
 *
 * 抽成纯函数的原因：stdout 是流式的，一帧可能被管道切成两半，
 * 也可能一次到达两三帧。切帧写错的表现是「偶尔一帧解析不出窗口」——
 * 也就是球偶尔不响应，这种问题在真机上极难复现，必须用单测钉死。
 */
export function takeFrames(buffer: string): { frames: string[]; rest: string } {
  const frames: string[] = [];
  let rest = buffer;
  for (;;) {
    const idx = rest.indexOf(FRAME_END);
    if (idx < 0) break;
    frames.push(rest.slice(0, idx));
    rest = rest.slice(idx + FRAME_END.length);
    // 帧标记后面通常跟一个换行，吃掉它免得下一帧开头多一行空白
    if (rest.startsWith('\r\n')) rest = rest.slice(2);
    else if (rest.startsWith('\n')) rest = rest.slice(1);
  }
  return { frames, rest };
}

export interface ProbeSnapshot {
  windows: WindowInfo[];
  monitors: MonitorInfo[];
  /** 这一帧到达的本机时间戳（ms） */
  at: number;
}

/** 帧超过这个年龄就视为过期：脚本卡死时不能让检测一直读旧数据 */
const SNAPSHOT_STALE_MS = 12_000;
/** 进程异常退出后多久重启 */
const RESTART_DELAY_MS = 3000;
/** 连续这么多次「刚起来就死」就放弃，避免无限重启拖慢整机 */
const MAX_RESTARTS = 4;

/**
 * 常驻窗口探针。
 *
 * 生命周期由 `DetectorService` 管：**只有 tasklist 里出现放映类进程时才启动**，
 * 进程消失就停。这样老师整天不开 PPT 的时候，本机一个多余的 PowerShell 都不会有。
 */
export class WindowProbeService {
  private child: ChildProcess | null = null;
  private buffer = '';
  private snapshot: ProbeSnapshot | null = null;
  private stopped = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private restarts = 0;
  private lastError: string | null = null;
  private gaveUp = false;

  /**
   * 逻辑运行态：正在跑 **或** 正在等待重启都算「在跑」。
   *
   * Vbeta-fix14（性能根治）：旧实现只看 `this.child`，进程崩溃后 child 被清空、
   * 但 restartTimer 已排队 3s 后重启。DetectorService.tick() 每 3s 调一次 start()，
   * 在这 3s 空窗里看到 isRunning()==false 就再 spawn 一个，于是
   * 「restartTimer 补一个 + tick 补一个」两条路径同时活着，越积越多——
   * 这正是诊断报告里「杀1补2、杀2补3、每个各吃1.3核」的机制。
   * 把重启等待期纳入运行态后，tick 在空窗期不会再重复拉起，从根本上杜绝孤儿进程。
   */
  isRunning(): boolean {
    return this.child !== null || this.restartTimer !== null;
  }

  /** 探针已经彻底放弃（连续崩溃 / 平台不支持）——调用方据此决定是否回退 */
  hasGivenUp(): boolean {
    return this.gaveUp;
  }

  getError(): string | null {
    return this.lastError;
  }

  /** 最近一帧；超过 SNAPSHOT_STALE_MS 视为不可用 */
  latest(): ProbeSnapshot | null {
    if (!this.snapshot) return null;
    if (Date.now() - this.snapshot.at > SNAPSHOT_STALE_MS) return null;
    return this.snapshot;
  }

  start(): void {
    // 幂等：已有子进程，或正在等重启 → 都不再拉起新的。
    // 「正在等重启」也算运行态，见 isRunning() 的 fix14 说明：
    // 漏掉这一条会让 tick() 在崩溃空窗期重复 spawn，制造孤儿 PowerShell。
    if (this.child || this.restartTimer) return;
    if (process.platform !== 'win32') {
      this.gaveUp = true;
      this.lastError = 'non-win32';
      return;
    }
    this.stopped = false;
    this.gaveUp = false;
    this.restarts = 0;
    this.lastError = null;
    this.spawn();
  }

  stop(): void {
    this.stopped = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    this.child = null;
    this.buffer = '';
    if (child) {
      try {
        child.kill();
      } catch {
        // 进程可能已经自己退了，忽略
      }
    }
  }

  private spawn(): void {
    let script: string;
    try {
      script = ensureScript();
    } catch (err) {
      this.gaveUp = true;
      this.lastError = `write-script: ${String(err)}`;
      return;
    }
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script];
    let child: ChildProcess;
    try {
      child = spawn('powershell', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      this.gaveUp = true;
      this.lastError = `spawn: ${String(err)}`;
      return;
    }
    this.child = child;
    const startedAt = Date.now();

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.onData(chunk));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      const t = chunk.trim();
      if (t) this.lastError = t.slice(0, 600);
    });

    child.on('error', (err) => {
      this.lastError = String(err);
    });

    child.on('exit', () => {
      if (this.child === child) this.child = null;
      this.buffer = '';
      if (this.stopped) return;
      // 稳定跑过 10s 就不计入「连续崩溃」，否则一次正常退出会污染计数器
      if (Date.now() - startedAt > 10_000) this.restarts = 0;
      this.restarts += 1;
      if (this.restarts > MAX_RESTARTS) {
        this.gaveUp = true;
        this.lastError = this.lastError ?? 'probe-exited-repeatedly';
        return;
      }
      // 防重复：若已有别的重启路径（例如外部 start）抢先拉起了 child，
      // 就不再补第二个，否则同一 service 会同时挂多个 PowerShell。
      if (this.restartTimer) clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        // 到期瞬间再确认一次：期间可能已 stop()，或被 start() 拉起了新 child
        if (this.stopped || this.child) return;
        this.spawn();
      }, RESTART_DELAY_MS);
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    // 防御：脚本若疯狂输出，别让缓冲区无限长（保留尾部一兆，够几帧）
    if (this.buffer.length > 4 * 1024 * 1024) this.buffer = this.buffer.slice(-1024 * 1024);
    const { frames, rest } = takeFrames(this.buffer);
    this.buffer = rest;
    for (const frame of frames) {
      const { windows, monitors } = parseProbeDump(frame);
      if (monitors.length === 0) {
        // 这一帧没有显示器信息 = 脚本这一轮抛了（EnumWindows 之前就挂），
        // 不覆盖上一帧好数据，只记错误
        const errLine = frame.split(/\r?\n/).find((l) => l.startsWith('E|'));
        if (errLine) this.lastError = errLine.slice(2).trim();
        continue;
      }
      this.snapshot = { windows, monitors, at: Date.now() };
    }
  }
}
