/**
 * 教学域本地持久化：localStorage 薄封装。
 * Electron 渲染进程一般可用 localStorage；个别环境（禁用存储 / 隐私模式）会抛异常，
 * 这里统一 try/catch 静默降级为「纯内存」——教学功能照常可用，只是重启后不保留。
 * 仅持久化可序列化切片：学生提问、讲解卡片、板书原文与大纲（含板书时间 boardAt）、热度计数。
 */
import type { HeatRecord, LectureCard, OutlineNode, StudentQuestion } from './types';

const KEY = 'aibar:teaching:v1';

/** 落盘内容（UI 瞬态如面板开关、加载中不存） */
export interface PersistedTeaching {
  studentQuestions: StudentQuestion[];
  cards: LectureCard[];
  boardRaw: string;
  /** 板书最近变更时间；课堂纪要的时间线要用它排序（老快照没有这个字段，读回 0 表示「不知道」） */
  boardAt: number;
  outline: OutlineNode[];
  heat: HeatRecord[];
}

const EMPTY: PersistedTeaching = {
  studentQuestions: [],
  cards: [],
  boardRaw: '',
  boardAt: 0,
  outline: [],
  heat: [],
};

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** 读取本地快照；无数据或解析失败返回空快照 */
export function loadPersisted(): PersistedTeaching {
  const s = storage();
  if (!s) return { ...EMPTY };
  try {
    const raw = s.getItem(KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<PersistedTeaching>;
    return {
      studentQuestions: Array.isArray(parsed.studentQuestions) ? parsed.studentQuestions : [],
      cards: Array.isArray(parsed.cards) ? parsed.cards : [],
      boardRaw: typeof parsed.boardRaw === 'string' ? parsed.boardRaw : '',
      // 老快照没有 boardAt：读回 0，由课堂纪要自行决定「没有时间就不进时间线」
      boardAt: typeof parsed.boardAt === 'number' && Number.isFinite(parsed.boardAt) ? parsed.boardAt : 0,
      outline: Array.isArray(parsed.outline) ? parsed.outline : [],
      heat: Array.isArray(parsed.heat) ? parsed.heat : [],
    };
  } catch {
    return { ...EMPTY };
  }
}

/** 立即写入本地快照（写入失败不影响调用方） */
export function persistNow(data: PersistedTeaching): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(KEY, JSON.stringify(data));
  } catch {
    /* 存储不可用：静默降级 */
  }
}

let timer = 0;

/**
 * 防抖写入：卡片 / 提问 / 大纲频繁变更时合并落盘。
 * @param getData 取当前待持久化切片（延迟到真正写入时才求值）
 * @param delayMs 防抖窗口，默认 300ms
 */
export function schedulePersist(getData: () => PersistedTeaching, delayMs = 300): void {
  if (typeof window === 'undefined') return;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    persistNow(getData());
  }, delayMs);
}
