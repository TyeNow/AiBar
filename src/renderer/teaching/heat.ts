/**
 * 提问热度：本地计数 + 滑动时间窗。
 * 同一上下文（关键词指纹）在窗口内被反复追问到阈值 → 生成 HeatSignal，
 * 由教学面板提示老师「这里值得再讲 2 分钟」，并经既有 IPC 通道下发球态（set-ball-status）。
 */
import { contextKey, normalizeText } from './keywords';
import type { HeatRecord, HeatSignal } from './types';

export interface HeatConfig {
  /** 时间窗长度（ms），默认 10 分钟 */
  windowMs: number;
  /** 触发阈值：窗口内同一上下文被追问次数（含首次），默认 3 */
  threshold: number;
  /** 同一指纹的重复提醒冷却（ms），默认 3 分钟 */
  cooldownMs: number;
  /** 提示文案中的建议时长（分钟） */
  suggestMinutes: number;
}

export const DEFAULT_HEAT_CONFIG: HeatConfig = {
  windowMs: 10 * 60 * 1000,
  threshold: 3,
  cooldownMs: 3 * 60 * 1000,
  suggestMinutes: 2,
};

/** 热度统计项（面板展示用） */
export interface HeatStat {
  key: string;
  label: string;
  count: number;
  lastAt: number;
  /** 是否已达到「值得再讲」阈值 */
  hot: boolean;
}

/**
 * 热度追踪器：纯内存（进程内）+ localStorage 由 teaching-store 负责持久化。
 * 所有方法幂等、无副作用外泄，便于单测与离线验收。
 */
export class HeatTracker {
  private records: HeatRecord[] = [];
  private lastSignalAt = new Map<string, number>();

  constructor(private cfg: HeatConfig = DEFAULT_HEAT_CONFIG) {}

  /** 读取全部记录（持久化 / 面板展示用） */
  getRecords(): HeatRecord[] {
    return [...this.records];
  }

  /** 覆盖记录（启动时从本地存储恢复） */
  setRecords(records: HeatRecord[]): void {
    this.records = [...records];
  }

  /** 清空记录 */
  clear(): void {
    this.records = [];
    this.lastSignalAt.clear();
  }

  /**
   * 记录一次提问，并判定是否触发热度信号。
   * @param text 提问原文（空文本直接忽略）
   * @param at 时间戳，默认当前时间
   */
  record(text: string, at: number = Date.now()): { record: HeatRecord | null; signal: HeatSignal | null } {
    const clean = normalizeText(text);
    if (!clean) return { record: null, signal: null };
    const key = contextKey(clean);
    const label = clean.length > 20 ? `${clean.slice(0, 20)}…` : clean;
    const record: HeatRecord = { key, label, at };
    this.records.push(record);
    this.prune(at);
    return { record, signal: this.evaluate(key, at) };
  }

  /** 判定某指纹是否达到阈值；受冷却时间约束，避免反复打扰 */
  evaluate(key: string, at: number = Date.now()): HeatSignal | null {
    const count = this.countInWindow(key, at);
    if (count < this.cfg.threshold) return null;
    const last = this.lastSignalAt.get(key) ?? 0;
    if (at - last < this.cfg.cooldownMs) return null;
    this.lastSignalAt.set(key, at);
    const label = this.records.find((r) => r.key === key)?.label ?? key;
    return {
      key,
      label,
      count,
      message: `这里值得再讲 ${this.cfg.suggestMinutes} 分钟：${label}（${count} 次追问）`,
      at,
    };
  }

  /** 窗口内某指纹的计数 */
  countInWindow(key: string, at: number = Date.now()): number {
    const from = at - this.cfg.windowMs;
    return this.records.filter((r) => r.key === key && r.at >= from).length;
  }

  /** 清理窗口外的过期记录 */
  prune(at: number = Date.now()): void {
    const from = at - this.cfg.windowMs;
    this.records = this.records.filter((r) => r.at >= from);
  }

  /** 面板用热度排行：窗口内按次数降序 */
  stats(at: number = Date.now()): HeatStat[] {
    this.prune(at);
    const map = new Map<string, HeatStat>();
    for (const r of this.records) {
      const cur = map.get(r.key);
      if (!cur) {
        map.set(r.key, {
          key: r.key,
          label: r.label,
          count: 1,
          lastAt: r.at,
          hot: false,
        });
      } else {
        cur.count += 1;
        cur.lastAt = Math.max(cur.lastAt, r.at);
      }
    }
    return [...map.values()]
      .map((s) => ({ ...s, hot: s.count >= this.cfg.threshold }))
      .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
  }

  /** 当前配置（只读） */
  getConfig(): HeatConfig {
    return { ...this.cfg };
  }
}

/** 全局单例：教学面板与球态信号共用同一份计数 */
export const heatTracker = new HeatTracker();
