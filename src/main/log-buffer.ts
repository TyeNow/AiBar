/**
 * log-buffer.ts —— 内存环形日志缓冲（V1.9 R23 诊断包）。
 *
 * 为什么需要：
 * - 打包成 exe 之后，主进程 `console.*` 的输出**没有人看得见**（Windows 上没有终端）；
 *   用户报「点了没反应」时，我们手里只有 `aibar-error.log`——而它只记**未处理异常**，
 *   正常的流程日志（状态迁移、窗口位置、IPC 调用）一条都没有。
 * - 但也不能为此把每一条 console 都写盘：上课用的工具，磁盘 IO 和文件膨胀都不可接受。
 *
 * 做法：**只在内存里留最近 500 条**，导出诊断包时一次性落进 zip。
 * 进程退出即消失，不占磁盘、不需要清理策略。
 *
 * 约束：
 * - 不引入任何新依赖（只用 Node 内置能力）；
 * - 包装 console 时**必须原样调用原函数**：控制台行为一个字节都不能变
 *   （开发时不包装，日志照常打在终端；包装后仍然照常打在终端，只是多存一份）；
 * - 任何一步出错都吞掉：记不上日志绝不能反过来把业务代码搞崩。
 */

/** 环形缓冲容量：只留最近 500 条（诊断包里的上限） */
export const LOG_BUFFER_MAX = 500;

/** 单条日志最大字符数：防止一条巨大的 JSON 把 500 条预算吃光 */
const MAX_ENTRY_CHARS = 2000;

/** 一条日志 */
export interface LogEntry {
  /** 采集时刻（ISO） */
  at: string;
  /** 级别：log / info / warn / error / debug */
  level: string;
  /** 已拍平成一行文本 */
  text: string;
}

/** 环形缓冲本体（模块级单例：整个主进程共用一个） */
let entries: LogEntry[] = [];

/** 进程启动至今产生过多少条（超过容量后仍继续累加，用来判断「是不是被截断了」） */
let totalCount = 0;

/** 是否已经包装过 console（幂等标记） */
let installed = false;

/** 把任意参数拍平成一行文本 */
function stringifyArg(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  if (typeof value === 'undefined') return 'undefined';
  if (value === null) return 'null';
  try {
    const json = JSON.stringify(value);
    // 循环引用 / BigInt 会抛，兜底走 String()
    return typeof json === 'string' ? json : String(value);
  } catch {
    return String(value);
  }
}

/** 把一次 console 调用的参数拼成一行（多参数用空格分隔） */
function formatArgs(args: readonly unknown[]): string {
  const text = args.map(stringifyArg).join(' ');
  return text.length > MAX_ENTRY_CHARS ? `${text.slice(0, MAX_ENTRY_CHARS)}…（已截断）` : text;
}

/**
 * 记一条日志（供 console 包装与业务代码主动调用）。
 *
 * @param level 级别
 * @param args 原始参数（与 console.* 的入参一致）
 */
export function recordLog(level: string, args: readonly unknown[]): void {
  try {
    totalCount += 1;
    entries.push({ at: new Date().toISOString(), level, text: formatArgs(args) });
    // 超出容量就从头部丢，保持「最近 N 条」
    if (entries.length > LOG_BUFFER_MAX) entries = entries.slice(entries.length - LOG_BUFFER_MAX);
  } catch {
    /* 记不上就算了，绝不能因此抛错 */
  }
}

/** 缓冲统计：总量（含被挤掉的）与当前条数 */
export function logBufferStats(): { total: number; buffered: number } {
  return { total: totalCount, buffered: entries.length };
}

/**
 * 取最近 N 条日志，格式化成 `[时间] [级别] 内容` 的行数组。
 *
 * @param limit 取多少条（默认全部，上限就是缓冲容量）
 * @param filter 可选过滤（例如只看 `[active-mode]` 前缀的行）
 * @returns 行数组（时间升序，最后一条是最新的）
 */
export function recentLogLines(limit: number = LOG_BUFFER_MAX, filter?: (line: string) => boolean): string[] {
  const all = entries.map((e) => `[${e.at}] [${e.level}] ${e.text}`);
  const picked = filter ? all.filter((line) => filter(line)) : all;
  const n = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : LOG_BUFFER_MAX;
  return picked.slice(Math.max(0, picked.length - n));
}

/** 清空缓冲（单测用；生产代码不该调用） */
export function clearLogBuffer(): void {
  entries = [];
  totalCount = 0;
}

/** console 上会被包装的方法名 */
const PATCHED_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/**
 * 包装 console.*，把输出同时记进环形缓冲。
 *
 * 幂等：重复调用只生效一次（本模块在主进程被多处 import，不能包出套娃）。
 * 包装后**仍然调用原函数**——终端行为完全不变，只是多存一份。
 */
export function installConsoleCapture(): void {
  if (installed) return;
  installed = true;
  try {
    const target = console as unknown as Record<string, (...args: unknown[]) => void>;
    for (const method of PATCHED_METHODS) {
      const original = target[method];
      if (typeof original !== 'function') continue;
      target[method] = function patched(this: unknown, ...args: unknown[]): void {
        recordLog(method, args);
        // 用 apply 保留原来的 this 与全部参数：颜色、格式化占位符（%s/%d）都不受影响
        original.apply(this, args);
      };
    }
  } catch {
    /* 包装失败也不能影响启动：最多是诊断包里少一段日志 */
  }
}
