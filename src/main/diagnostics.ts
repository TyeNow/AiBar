/**
 * diagnostics.ts —— 一键导出诊断包（V1.8.5）。
 *
 * 解决的痛点：老师/客服遇到问题时，排查前要来回问「什么系统、装了哪个版本、
 * 配置是什么、报什么错」。本模块把这些问题一次性打包成一个 zip，
 * 用户在设置页「关于」里点一个按钮，把这个 zip 发回来即可定位。
 *
 * 分层（刻意拆开，为了可测）：
 * - `diagnostics-report.ts`：纯函数（组装 + 脱敏），不碰 electron/fs/时钟，
 *   能在纯 Node 里直接单测；
 * - `zip.ts`：最小 ZIP 写入器（纯 Node，优先 jszip，缺依赖时用内置 zlib 实现）；
 * - 本文件：主进程侧，负责「从 store/系统采集 → 调纯函数组装 → 打包落盘」。
 *
 * 安全红线：诊断包是要**发给别人**的文件，绝不能带明文 API Key。
 * 两道防线都在 `diagnostics-report.ts` 里（结构化打码 + 明文全文兜底），
 * 单测直接断言导出的 JSON 里不出现任何 Key 明文。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DiagnosticsArchiveResult,
  DiagnosticsReport,
  SessionSummary,
  Settings,
  StickyNote,
} from '../shared/types';
import { appDisplayVersion } from './app-version';
import { errorLogPath } from './error-log';
import {
  NO_ERROR_LOG_TEXT,
  buildDiagnosticsReport,
  pickScheduleSnapshot,
} from './diagnostics-report';
import { buildZip, detectZipBackend } from './zip';

/**
 * 采集诊断信息所需的最小 store 能力（结构化类型，不绑死 StoreService 实现）。
 * 真实 StoreService 天然满足；单测里可以塞一个假 store。
 */
export interface DiagnosticsStore {
  /** 当前设置（含 API Key —— 会在组装报告时被打码） */
  getSettings(): Settings;
  /** 会话摘要列表（用于统计会话数与消息数） */
  listSessions(): SessionSummary[];
  /** 桌面便签列表（用于统计便签数） */
  listNotes(): StickyNote[];
}

/** 报告里用到的运行时信息 */
interface RuntimeInfo {
  electron: string;
  node: string;
  chrome: string;
  platform: string;
  arch: string;
  osRelease: string;
  cpuModel: string;
  cpuCount: number;
}

/**
 * 采集环境信息。
 *
 * 全部走「取不到就写未知」的策略：诊断包的价值在于「哪怕只有一半信息也有用」，
 * 任何一项采集失败都不该让整次导出失败。
 */
function collectRuntime(): RuntimeInfo {
  const cpus = os.cpus();
  return {
    electron: process.versions.electron ?? '未知',
    node: process.versions.node ?? '未知',
    chrome: process.versions.chrome ?? '未知',
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: cpus[0]?.model?.trim() ?? '未知',
    cpuCount: cpus.length,
  };
}

/**
 * 采集主进程内存占用（字节）。
 *
 * 用户报「卡」的时候，这几个数字能区分是内存泄漏还是别的毛病。
 */
function collectMemory(): { rss: number; heapTotal: number; heapUsed: number; external: number } {
  const usage = process.memoryUsage();
  return {
    rss: usage.rss,
    heapTotal: usage.heapTotal,
    heapUsed: usage.heapUsed,
    external: usage.external,
  };
}

/**
 * 读取错误日志内容。
 *
 * 三种结果：
 * - 文件不存在 → 「本次运行没有错误记录」（这是**正常情况**，不是异常）；
 * - 路径都拿不到（app.getPath 失败）→ 同上，另附一句说明；
 * - 读取失败（占用/权限）→ 同上，绝不把采集失败当成崩溃现场。
 */
async function collectErrorLog(): Promise<{ path: string; available: boolean; content: string }> {
  let logPath = '';
  try {
    logPath = errorLogPath();
  } catch {
    return { path: '', available: false, content: NO_ERROR_LOG_TEXT };
  }
  if (!logPath) {
    return { path: '', available: false, content: NO_ERROR_LOG_TEXT };
  }
  try {
    const content = await fs.promises.readFile(logPath, 'utf-8');
    return { path: logPath, available: true, content };
  } catch {
    // 文件不存在 = 本次运行没有错误记录；读不动（占用/权限）同理，都不是异常
    return { path: logPath, available: false, content: NO_ERROR_LOG_TEXT };
  }
}

/**
 * 采集数据规模统计（会话数 / 消息总数 / 便签数）。
 *
 * 每项单独 try/catch：读不到就写 null，**绝不让采集失败冒泡成导出失败**，
 * 也绝不用 0 冒充「读到了但确实是 0」——null 与 0 的含义完全不同。
 */
function collectStats(store: DiagnosticsStore): { sessions: number | null; messages: number | null; notes: number | null } {
  let sessions: number | null = null;
  let messages: number | null = null;
  try {
    const list = store.listSessions();
    sessions = list.length;
    let total = 0;
    for (const item of list) total += Number.isFinite(item.messageCount) ? item.messageCount : 0;
    messages = total;
  } catch {
    sessions = null;
    messages = null;
  }

  let notes: number | null = null;
  try {
    notes = store.listNotes().length;
  } catch {
    notes = null;
  }

  return { sessions, messages, notes };
}

/**
 * 采集前 PPT 检测快照的读取口（R13）。
 *
 * 只声明本文件真正用到的两件事，不 import DetectorService：
 * 这样单测可以塞一个 20 行的假实现，不用把整个探测器（含子进程探针）拖进来。
 */
export interface DetectionReporter {
  getDetection(): {
    ppt: boolean;
    seewoWhiteboard: boolean;
    seewoVisualizer: boolean;
    slideshow?: boolean;
    probeOk?: boolean;
  };
  /** 命中的放映窗口描述；没有则为 null。老实现没有这个方法，所以可选 */
  getLastSlideshow?(): string | null;
}

/**
 * 采集诊断信息（纯采集，**不写盘**）。
 *
 * 单独暴露这个函数有两个用处：
 * 1. 单测可以只验证「报告内容对不对」，不用真的生成 zip；
 * 2. 将来若要做「预览诊断包内容」，不用改写一遍逻辑。
 *
 * @param store 采集用的 store（真实 StoreService 或单测里的假实现）
 * @param detector PPT 检测器（可选；传了才会带上 R13 的判定路径）
 * @returns 可安全外发的诊断报告
 */
export async function collectDiagnostics(
  store: DiagnosticsStore,
  detector?: DetectionReporter,
): Promise<DiagnosticsReport> {
  let settings: unknown = {};
  try {
    settings = store.getSettings();
  } catch {
    settings = {};
  }

  const errorLog = await collectErrorLog();

  return buildDiagnosticsReport({
    appVersion: appDisplayVersion(),
    runtime: collectRuntime(),
    memory: collectMemory(),
    settings,
    stats: collectStats(store),
    schedule: pickScheduleSnapshot(settings),
    errorLog,
    detection: collectDetection(detector),
    collectedAt: new Date().toISOString(),
  });
}

/**
 * 把检测快照翻译成诊断字段（R13）。
 *
 * 全程 try/catch：诊断本身是「出问题时才用」的功能，它绝不能因为
 * 探测器正忙/探针崩了而整个导出失败——那会让老师在最需要证据的时候拿不到证据。
 */
function collectDetection(detector?: DetectionReporter): DiagnosticsReport['detection'] {
  if (!detector) return undefined;
  try {
    const d = detector.getDetection();
    return {
      ppt: d.ppt === true,
      seewoWhiteboard: d.seewoWhiteboard === true,
      seewoVisualizer: d.seewoVisualizer === true,
      slideshow: typeof d.slideshow === 'boolean' ? d.slideshow : null,
      probeOk: typeof d.probeOk === 'boolean' ? d.probeOk : null,
      slideshowWindow: detector.getLastSlideshow ? detector.getLastSlideshow() : null,
    };
  } catch {
    return undefined;
  }
}

/**
 * 归档内的说明文件（README.txt）。
 *
 * 老师/客服拿到 zip 后第一眼看到的就是它：里面有什么、**不含什么**，
 * 让用户敢直接发给别人。
 */
function buildReadme(report: DiagnosticsReport, backend: string): string {
  const lines = [
    'AiBAR 诊断包',
    '============',
    '',
    `生成时间：${report.collectedAt}`,
    `应用版本：${report.appVersion}`,
    `打包方式：${backend}`,
    '',
    '本包包含：',
    '- diagnostics.json  完整诊断报告（环境信息、内存、数据统计、配置快照、课表快照）',
    '- settings.json      脱敏后的配置快照',
    '- error-log.txt      本次运行的错误日志',
    '- schedule.json      最近一次课表快照（若有）',
    '',
    '本包不含以下内容：',
    '- 任何 API Key（语言模型 / 视觉模型 / 语音识别三处均已清空为空字符串）',
    '- 会话正文、聊天内容、附件与截图',
    '',
    '把整个 zip 原样发回给技术支持即可定位问题。',
  ];
  return lines.join('\n');
}

/**
 * 把报告拆成归档内的各个文件。
 *
 * @param report 诊断报告
 * @param backend 实际使用的 zip 实现（写进 README，说明打包方式）
 * @returns 待打包的文件列表
 */
function buildArchiveEntries(
  report: DiagnosticsReport,
  backend: string,
): { name: string; content: string }[] {
  const entries: { name: string; content: string }[] = [
    { name: 'README.txt', content: buildReadme(report, backend) },
    { name: 'diagnostics.json', content: JSON.stringify(report, null, 2) },
    { name: 'settings.json', content: JSON.stringify(report.settings, null, 2) },
    { name: 'error-log.txt', content: report.errorLog.content },
  ];
  if (report.schedule) {
    entries.push({ name: 'schedule.json', content: JSON.stringify(report.schedule, null, 2) });
  }
  return entries;
}

/**
 * 导出诊断包：采集 → 组装 → 打包 → 落盘。
 *
 * @param store 采集用的 store
 * @param targetPath 落盘的绝对路径（由 IPC 层的保存对话框给出）
 * @returns 落盘路径、字节数与文件个数
 */
export async function writeDiagnosticsArchive(
  store: DiagnosticsStore,
  targetPath: string,
  detector?: DetectionReporter,
): Promise<DiagnosticsArchiveResult> {
  const report = await collectDiagnostics(store, detector);
  const backend = detectZipBackend();
  const entries = buildArchiveEntries(report, backend);
  const { buffer } = await buildZip(entries, new Date(report.collectedAt), backend);

  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.promises.writeFile(targetPath, buffer);

  return { path: targetPath, bytes: buffer.length, fileCount: entries.length };
}
