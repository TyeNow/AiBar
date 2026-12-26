/**
 * ClassIslandClient（V1.5）：每 5s 轮询 ClassIsland 状态。
 * presence 通过 tasklist 查 'ClassIsland.exe'；phase / subject 依次按
 * 手动指定（settings.classIslandManualPhase）→ HTTP 桥接（settings.classIslandHttpUrl）解析。
 * 任何异常都回落到 {presence:true, phase:'disconnected', subject:null}，绝不 throw。
 * 状态变化时触发 on('change', cb)，主进程据此广播 CLASSISLAND_CHANGED 并驱动主动模式重算。
 */
import { execFile } from 'node:child_process';
import { net } from 'electron';
import type { ClassIslandPhase, ClassIslandStatus, Settings, SubjectKey } from '../shared/types';

const POLL_MS = 5000;
const EXEC_TIMEOUT_MS = 3000;
const HTTP_TIMEOUT_MS = 3000;

type ChangeCallback = (status: ClassIslandStatus) => void;
type SettingsReader = () => Settings;

const VALID_PHASES: readonly ClassIslandPhase[] = [
  'disconnected',
  'on-class',
  'breaking',
  'after-school',
];

const VALID_SUBJECTS: readonly SubjectKey[] = [
  'chinese',
  'math',
  'english',
  'physics',
  'chemistry',
  'biology',
  'politics',
  'history',
  'geography',
];

export class ClassIslandClient {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  /** 运行标记：stop() 之后在途轮询结果不再落地/广播 */
  private running = false;
  /** 轮询在途时来了 refresh 请求：记录待办，本轮结束后立即补一次，避免设置变更被延后一整轮 */
  private pendingRefresh = false;
  private status: ClassIslandStatus = { presence: false, phase: 'disconnected', subject: null };
  private readonly listeners = new Set<ChangeCallback>();

  constructor(private readonly readSettings: SettingsReader) {}

  /** 返回当前状态快照（拷贝） */
  getStatus(): ClassIslandStatus {
    return { ...this.status };
  }

  start(): void {
    if (this.timer) return;
    this.running = true;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    void this.tick();
  }

  stop(): void {
    this.running = false;
    this.pendingRefresh = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  /** 订阅状态变化，返回退订函数 */
  on(event: 'change', cb: ChangeCallback): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  /** 设置变更后强制立即重读一次（非阻塞；在途轮询则登记待办，本轮结束立刻补，不延后一整轮） */
  refresh(): void {
    if (this.busy) {
      this.pendingRefresh = true;
      return;
    }
    void this.tick();
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const next = await this.poll();
      // stop() 期间在途轮询：丢弃结果，不落地也不广播
      if (!this.running) return;
      if (!this.sameStatus(next)) {
        this.status = next;
        this.emit(this.getStatus()); // 广播快照拷贝
      }
    } catch {
      // 轮询失败：保留上次状态，绝不 throw
    } finally {
      this.busy = false;
      // 补做在途期间登记的 refresh（保证「同一输入 → 同一输出」，不受时序影响）
      if (this.pendingRefresh && this.running) {
        this.pendingRefresh = false;
        void this.tick();
      }
    }
  }

  private async poll(): Promise<ClassIslandStatus> {
    const presence = await this.isClassIslandRunning();
    const s = this.readSettings();
    // 手动科目取值非法（脏设置/旧配置）时回落到 null，绝不把非法值透传出去
    const manualSubject = this.normalizeSubject(
      s.classIslandManualSubject === 'auto' ? null : s.classIslandManualSubject,
    );
    if (!presence) {
      // ClassIsland 没在跑，但用户手动指定了状态源 → **尊重手动值**。
      // 原实现在这里把 phase / subject 整条丢掉（永远 disconnected），
      // 于是「没装 ClassIsland + 在设置里手动设了正在上数学」永远不触发主动模式，
      // 而 types.ts 对 classIslandManualSubject 的承诺正是
      // 「auto=自动检测；**未开状态源时用它让每科触发生效**」——承诺与实现不符。
      // presence 仍如实报 false（ClassIsland 确实没连上）；它只影响设置页状态点的显示，
      // 主动模式的门禁只看 phase === 'on-class' && subject != null。
      const manualPhase = s.classIslandManualPhase;
      if (manualPhase !== 'auto') {
        return { presence: false, phase: this.normalizePhase(manualPhase), subject: manualSubject };
      }
      return { presence: false, phase: 'disconnected', subject: manualSubject };
    }
    // 手动指定优先于 HTTP 桥接；手动 phase 同样做合法性兜底
    const manualPhase = s.classIslandManualPhase;
    if (manualPhase !== 'auto') {
      return { presence: true, phase: this.normalizePhase(manualPhase), subject: manualSubject };
    }
    const url = s.classIslandHttpUrl?.trim();
    if (url) {
      const st = await this.fetchStatus(url);
      return { ...st, subject: st.subject ?? manualSubject };
    }
    return { presence: true, phase: 'disconnected', subject: manualSubject };
  }

  /** 经 HTTP 桥接解析 JSON {phase?, subject?}；超时/非 2xx/非法 JSON 一律回落到 disconnected */
  private async fetchStatus(url: string): Promise<ClassIslandStatus> {
    // 只接受 http(s)，避免 file:// 等异常 scheme 被 net.fetch 以不可预期方式处理
    if (!/^https?:\/\//i.test(url)) {
      return { presence: true, phase: 'disconnected', subject: null };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
    try {
      const response = await net.fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) {
        return { presence: true, phase: 'disconnected', subject: null };
      }
      const raw = (await response.json()) as unknown;
      // 桥接返回了数组/字符串/null 等非对象 JSON：同样回落，不做隐式解析
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { presence: true, phase: 'disconnected', subject: null };
      }
      const json = raw as { phase?: unknown; subject?: unknown };
      return {
        presence: true,
        phase: this.normalizePhase(json.phase),
        subject: this.normalizeSubject(json.subject),
      };
    } catch {
      return { presence: true, phase: 'disconnected', subject: null };
    } finally {
      clearTimeout(timer);
    }
  }

  /** phase 映射到合法枚举，非法回 'disconnected' */
  private normalizePhase(value: unknown): ClassIslandPhase {
    return typeof value === 'string' && (VALID_PHASES as readonly string[]).includes(value)
      ? (value as ClassIslandPhase)
      : 'disconnected';
  }

  /** subject 映射到合法学科，非法回 null */
  private normalizeSubject(value: unknown): SubjectKey | null {
    return typeof value === 'string' && (VALID_SUBJECTS as readonly string[]).includes(value)
      ? (value as SubjectKey)
      : null;
  }

  /** 进程存在检测：命令失败/超时/非 Windows 一律视为「未运行」，绝不 throw */
  private isClassIslandRunning(): Promise<boolean> {
    if (process.platform !== 'win32') return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      execFile(
        'tasklist',
        ['/FO', 'CSV', '/NH'],
        { timeout: EXEC_TIMEOUT_MS, windowsHide: true },
        (err, stdout) => {
          if (err || typeof stdout !== 'string' || !stdout) {
            resolve(false);
            return;
          }
          const found = stdout
            .split(/\r?\n/)
            .some((line) => /^"CLASSISLAND\.EXE"/i.test(line.trim()));
          resolve(found);
        },
      );
    });
  }

  private sameStatus(next: ClassIslandStatus): boolean {
    return (
      next.presence === this.status.presence &&
      next.phase === this.status.phase &&
      next.subject === this.status.subject
    );
  }

  private emit(status: ClassIslandStatus): void {
    for (const cb of this.listeners) {
      try {
        cb(status);
      } catch (err) {
        console.error('[classisland] 状态回调异常', err);
      }
    }
  }
}
