/**
 * BackupService（V1.6 需求 3「自动备份」）：按 intervalMin 定时把全量数据落盘到
 * userData/backups/，完成后按 keepCount 只保留最近 N 份，并把状态广播给渲染层。
 *
 * 设计要点：
 * - 复用现有备份导出链路：写入内容一律取自 StoreService.exportAll()（与手动「导出备份」同一份数据），
 *   不另写一套导出逻辑；writeBackupFile 导出给 ipc.ts 的 APP_EXPORT_BACKUP 复用。
 * - 生命周期与 detector / classisland / video 一致：start / stop / sync，设置关闭即停定时器，
 *   before-quit 里 stop，杜绝定时器泄漏导致应用无法退出。
 * - 状态广播：running → ok/error（成功带 path，失败带可读中文原因）；手动备份同样广播（auto=false）。
 * - 失败重试：最多 1 次重试（共 2 次尝试），退避 2s；最终失败给出可读提示，不静默吞掉。
 * - 全程 try/catch：备份是增值功能，任何异常只记日志并广播 error，绝不让 AiBAR 起不来或崩溃。
 */
import { app, powerMonitor } from 'electron';
import { appDisplayVersion } from './app-version';
import fs from 'node:fs';
import path from 'node:path';
import { IPC, type BackupContentKey, type Settings } from '../shared/types';
import { buildBackupHeader } from './backup-meta';
import { redactBackupSecrets } from './backup-redact';
import type { StoreService } from './store';
import type { WindowManager } from './windows';

/** 备份文件名前缀（清理时只认这个前缀 + .json，绝不误删用户其它文件） */
const FILE_PREFIX = 'aibar-backup-';
/** 默认轮询间隔（分钟），与 store.ts DEFAULT_SETTINGS 保持一致 */
const DEFAULT_INTERVAL_MIN = 60;
/** 间隔合法范围：过密会持续 I/O，过长无意义 */
const MIN_INTERVAL_MIN = 5;
const MAX_INTERVAL_MIN = 1440;
/** 默认保留份数 */
const DEFAULT_KEEP_COUNT = 5;
/** 保留份数合法范围（至少留 1 份，否则备份等于没做） */
const MIN_KEEP_COUNT = 1;
const MAX_KEEP_COUNT = 50;
/** V1.7 总尝试次数 = 首次 + 2 次重试（失败要说清是第几次、为什么） */
const MAX_ATTEMPTS = 3;
/** 重试退避 */
const RETRY_DELAY_MS = 2000;
/** V1.7 空闲才备份：系统无操作的秒数门槛（5 分钟） */
const IDLE_REQUIRED_SEC = 300;
/** 未达空闲时的重试间隔：比正常间隔密，避免「一直忙就一直不备份」 */
const IDLE_RETRY_MS = 60_000;
/** 全部分类（分内容备份的默认值） */
const ALL_CONTENTS: BackupContentKey[] = ['sessions', 'prompts', 'settings', 'notes'];
/** 启动后首次自动备份的延迟（避免拖慢启动） */
const FIRST_RUN_DELAY_MS = 20_000;

/** 备份状态载荷（与 AiBarEventMap['aibar:backup:status'] 对齐） */
type BackupStatus = {
  phase: 'idle' | 'running' | 'ok' | 'error';
  message?: string;
  path?: string;
  ts: number;
  auto?: boolean;
};

/** 统一错误文案转可读字符串 */
function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * V1.7：把系统错误翻成人能看懂的原因。
 * 「备份失败」四个字没用——用户需要知道是磁盘满了、没权限，还是路径没了。
 *
 * V1.8 T05：加 export 只为让 `tests/backup-meta.test.mjs` 能直连它做中文文案断言，
 * 逻辑一行未动（写出 export 不等于允许展示侧复用它，见 backup-meta.ts 的说明）。
 */
export function classifyError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException)?.code ?? '';
  if (code === 'ENOSPC') return '磁盘空间不足，请清理后重试';
  if (code === 'EACCES' || code === 'EPERM') return '备份路径没有写入权限，请在设置里换一个位置';
  if (code === 'ENOENT') return '备份路径不存在或已被删除';
  if (code === 'EISDIR') return '备份路径被占用（是一个目录）';
  const msg = errMessage(err);
  return msg || '未知错误';
}

/**
 * 规范化内容分类：脏设置/旧配置一律回落全选。
 *
 * ⚠️ **这是「写入语境」的语义**：用户一项没勾（或存了脏值）时默认全备份，此时「空 = 全选」
 * 是对的——宁可多备，不能漏备。它绝不能被借用到「展示语境」（备份时间轴上读一份老文件）：
 * 那里读不出来 ≠ 全都有，V1.8 T05b 修的正是这个被抄错语境的默认值。
 * 展示侧请用 `backup-meta.ts` 的 `readBackupMetaFromText`（三态，永不回落全四项）。
 *
 * V1.8 T05：加 export 只为让单测把「null → 全四项 / [] → 全四项」这两个写入侧默认值钉住，
 * 逻辑一行未动。
 */
export function normalizeContents(value: unknown): BackupContentKey[] {
  if (!Array.isArray(value)) return [...ALL_CONTENTS];
  const picked = value.filter((v): v is BackupContentKey => ALL_CONTENTS.includes(v as BackupContentKey));
  return picked.length > 0 ? picked : [...ALL_CONTENTS];
}

/** 等待若干毫秒（重试退避 / 启动延迟用） */
function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 时间戳：2026-10-17-15-02-55（定宽，文件名字典序即时间序，便于挑最旧的那份删） */
function stamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/**
 * 把全量数据写入指定路径（手动「导出备份」与自动备份共用同一份导出逻辑）。
 * 目录不存在时自动创建；写入失败向上抛，由调用方统一转可读错误与广播。
 *
 * V1.8.5：**手动导出必须打码**。
 * 备份文件是要发给同事、传网盘、换机用的，文件一旦离开本机，
 * 明文写着的三处 API Key（语言模型 / 视觉 / 语音）就等于把用户额度送人。
 * 所以这里把 Key 清空（不是填 `sk-****` 占位串——那会让恢复后的应用拿着
 * 字面量去请求接口并报出莫名其妙的错），并在备份头里标记 `secretsRedacted: true`，
 * 让恢复方能明确告诉用户「这份备份不含 Key，请重新填写」。
 *
 * 自动备份（buildPayload / writeWithRetry）**保持明文**：它只落在
 * userData/backups/ 下、只有自己能看见，恢复后 Key 直接可用，不折腾用户。
 */
export async function writeBackupFile(filePath: string, store: StoreService): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  // V1.8.2（P1-8）：手动「导出备份」也与自动备份共用同一份 _aibarBackup 头（auto:false、
  // contents=全四项），让时间轴能诚实识别，不再因「无头」被 readBackupMetaFromText 判成读不懂。
  const data = redactBackupSecrets(JSON.parse(store.exportAll())) as Record<string, unknown>;
  data._aibarBackup = buildBackupHeader([...ALL_CONTENTS], false, appDisplayVersion(), Date.now(), true);
  await fs.promises.writeFile(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

export class BackupService {
  private timer: NodeJS.Timeout | null = null;
  private firstTimer: NodeJS.Timeout | null = null;
  private busy = false;
  /** V1.7 未达空闲时的重试定时器 */
  private idleRetry: NodeJS.Timeout | null = null;
  private intervalMin = DEFAULT_INTERVAL_MIN;
  private dir = '';

  constructor(
    private readonly store: StoreService,
    private readonly windows: WindowManager,
  ) {}

  /** 启动服务：按当前 settings 决定是否起定时器（未开启则只置为可用，不轮询） */
  start(): void {
    try {
      this.dir = path.join(app.getPath('userData'), 'backups');
    } catch (err) {
      console.warn('[backup] 备份目录不可用，自动备份不会启用', err);
      return;
    }
    this.applySchedule(this.store.getSettings());
  }

  /** 停止服务：清理全部定时器（before-quit / 设置关闭时调用） */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.firstTimer) {
      clearTimeout(this.firstTimer);
      this.firstTimer = null;
    }
    if (this.idleRetry) {
      clearTimeout(this.idleRetry);
      this.idleRetry = null;
    }
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  /** settings 变更后同步启停与间隔（间隔未变则不重建定时器） */
  sync(settings?: Settings): void {
    this.applySchedule(settings ?? this.store.getSettings());
  }

  /**
   * 执行一次自动备份：running → (ok | error)，失败重试 1 次，成功后按 keepCount 清理旧备份。
   * 永不抛异常，供定时器与未来手动入口安全调用。
   */
  async runAuto(): Promise<void> {
    if (this.busy) return; // 在途备份未完成则跳过本轮
    const settings = this.store.getSettings();

    /*
     * V1.7 空闲才备份：正在用电脑时绝不落盘打断工作流。
     * 用 powerMonitor 读系统级空闲时长（无需全局键鼠钩子，也不窥探用户输入内容），
     * 未达门槛就跳过本轮并安排 1 分钟后重试——「忙一会」不等于「永远不备份」。
     */
    if (settings.backupIdleOnly !== false && !this.isIdle()) {
      this.scheduleIdleRetry();
      return;
    }

    this.busy = true;
    const ts = Date.now();
    this.emit({ phase: 'running', ts, auto: true });
    try {
      const keep = this.normalizeKeepCount(settings.autoBackup?.keepCount);
      const contents = normalizeContents(settings.backupContent);
      const target = this.nextFilePath();
      await this.writeWithRetry(target, contents);
      this.emit({ phase: 'ok', path: target, ts: Date.now(), auto: true });
      // 清理旧备份失败不影响本次成功（下一轮会再试）
      await this.pruneOldBackups(keep).catch((err) =>
        console.warn('[backup] 清理旧备份失败（忽略）', errMessage(err)),
      );
    } catch (err) {
      const message = classifyError(err);
      console.error('[backup] 自动备份失败：', message);
      this.emit({ phase: 'error', message, ts: Date.now(), auto: true });
    } finally {
      this.busy = false;
    }
  }

  /** 系统空闲是否达到门槛（读不到时按「空闲」处理，避免永远不备份） */
  private isIdle(): boolean {
    try {
      return powerMonitor.getSystemIdleTime() >= IDLE_REQUIRED_SEC;
    } catch {
      return true;
    }
  }

  /** 未达空闲时安排一次较近的重试（幂等：已有待重试则不重复安排） */
  private scheduleIdleRetry(): void {
    if (this.idleRetry) return;
    this.idleRetry = setTimeout(() => {
      this.idleRetry = null;
      if (this.timer) void this.tick();
    }, IDLE_RETRY_MS);
  }

  /**
   * V1.7 分内容备份：只写勾选的类别。
   * 有人只想备份提示词（那是反复调出来的资产），没必要每次都扛上全部会话。
   * 顶部带 _aibarBackup 元信息，备份时间轴据此显示「这一份里有什么」。
   *
   * V1.8.5：这里**刻意保持明文**（settings 里含 API Key），与手动导出相反：
   * 自动备份只落在 userData/backups/ 下、只有自己能看见，恢复后 Key 直接可用。
   * 手动导出（writeBackupFile）才打码——那份文件会离开本机。
   */
  private buildPayload(contents: BackupContentKey[]): string {
    const all = JSON.parse(this.store.exportAll()) as {
      settings?: Settings & { promptTemplates?: unknown[] };
      sessions?: unknown[];
      appState?: { notes?: unknown[] };
    };
    const out: Record<string, unknown> = {
      _aibarBackup: buildBackupHeader(contents, true, appDisplayVersion(), Date.now()),
    };
    if (contents.includes('sessions')) out.sessions = all.sessions ?? [];
    if (contents.includes('prompts')) out.prompts = all.settings?.promptTemplates ?? [];
    if (contents.includes('settings')) out.settings = all.settings;
    if (contents.includes('notes')) out.notes = all.appState?.notes ?? [];
    return JSON.stringify(out, null, 2);
  }

  /** 定时器节拍 */
  private async tick(): Promise<void> {
    try {
      await this.runAuto();
    } catch {
      // runAuto 已内部兜底，这里再兜一层确保节拍永不抛到顶层
    }
  }

  /** 按 settings 应用调度：关闭 → 停；开启 → 按间隔起（间隔变化才重建定时器） */
  private applySchedule(s: Settings): void {
    const cfg = s.autoBackup;
    if (!cfg || cfg.enabled !== true) {
      this.stop();
      return;
    }
    if (!this.dir) return; // 目录不可用（app.getPath 失败）时静默跳过，不建定时器
    const min = this.normalizeInterval(cfg.intervalMin);
    if (this.timer && min === this.intervalMin) return;
    this.stop();
    this.intervalMin = min;
    this.timer = setInterval(() => void this.tick(), min * 60_000);
    // 启动后延迟跑一次：既让「开启自动备份」立刻有产物，又不拖慢启动
    if (!this.firstTimer) {
      this.firstTimer = setTimeout(() => {
        this.firstTimer = null;
        if (this.timer) void this.tick(); // 期间被 stop() 则不再跑
      }, FIRST_RUN_DELAY_MS);
    }
  }

  /** 间隔非法（NaN / 越界 / 非整数）时回落到默认值，保证行为确定 */
  private normalizeInterval(value: unknown): number {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) return DEFAULT_INTERVAL_MIN;
    const rounded = Math.round(n);
    return Math.min(Math.max(rounded, MIN_INTERVAL_MIN), MAX_INTERVAL_MIN);
  }

  /** 保留份数非法时回落到默认值，且至少保留 1 份 */
  private normalizeKeepCount(value: unknown): number {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) return DEFAULT_KEEP_COUNT;
    const rounded = Math.round(n);
    return Math.min(Math.max(rounded, MIN_KEEP_COUNT), MAX_KEEP_COUNT);
  }

  /** 本次备份落盘路径（时间戳命名，同秒重入也不会互相覆盖：加毫秒后缀） */
  private nextFilePath(): string {
    const d = new Date();
    const name = `${FILE_PREFIX}${stamp(d)}-${String(d.getMilliseconds()).padStart(3, '0')}.json`;
    return path.join(this.dir, name);
  }

  /** 带重试的落盘：最多 1 次重试（共 2 次尝试），最终失败抛出可读错误 */
  private async writeWithRetry(target: string, contents?: BackupContentKey[]): Promise<void> {
    const payload = contents ? this.buildPayload(contents) : this.store.exportAll();
    let lastError = '';
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(target, payload, 'utf-8');
        return;
      } catch (err) {
        lastError = classifyError(err);
        if (attempt >= MAX_ATTEMPTS) break;
        console.warn(`[backup] 第 ${attempt}/${MAX_ATTEMPTS} 次备份失败，准备重试：${lastError}`);
        await delay(RETRY_DELAY_MS);
      }
    }
    // 原因必须说清：连续 3 次失败后告诉用户是磁盘、权限还是路径的问题
    throw new Error(`备份失败（已重试 ${MAX_ATTEMPTS - 1} 次）：${lastError}`);
  }

  /**
   * 只保留最近 keep 份备份：按文件名字典序（= 时间序，定宽时间戳）升序，
   * 删掉更早的那些。仅处理本服务产出的 aibar-backup-*.json，绝不碰其它文件。
   */
  private async pruneOldBackups(keep: number): Promise<void> {
    if (!this.dir) return;
    const entries = await fs.promises.readdir(this.dir);
    const files = entries
      .filter((name) => name.startsWith(FILE_PREFIX) && name.endsWith('.json'))
      .sort(); // 升序：最早的在前
    const removable = files.slice(0, Math.max(0, files.length - keep));
    for (const name of removable) {
      await fs.promises.unlink(path.join(this.dir, name)).catch((err) => {
        console.warn(`[backup] 删除旧备份 ${name} 失败（忽略）`, errMessage(err));
      });
    }
  }

  /** 广播备份状态（广播本身出错也不影响备份流程） */
  private emit(status: BackupStatus): void {
    try {
      this.windows.broadcast(IPC.BACKUP_STATUS, status);
    } catch (err) {
      console.error('[backup] 状态广播失败', err);
    }
  }
}
