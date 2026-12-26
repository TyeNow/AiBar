/**
 * 课堂纪要（R02）：把本节课已经发生的事件压成一条时间线。
 *
 * 为什么落在 shared 而不是 renderer/teaching：这里是**纯函数**，不碰 React / DOM / IPC，
 * 渲染层 import 它来画界面，Node 里的单测也能直接 require 编译产物（tests/minutes.test.mjs），
 * 于是「排序 / 合并 / 截断」这些最容易悄悄错的规则有了回归网。
 *
 * 为什么时间格式化要接 `tzOffsetMinutes`：`Date#getHours()` 取的是本机时区，
 * 同一份输入在不同机器上会得到不同结果（CI 常跑 UTC，老师机器在东八区），
 * 断言就变成「看运气」。所以默认 0（UTC）保证函数是纯的，界面侧再显式传入本地偏移。
 */

/** 纪要事件来源：板书提纲 / 板书原文 / 学生提问（只用 store 里已有的事件，不新开数据源） */
export type MinutesSource = 'outline' | 'board' | 'question';

/** 进时间线之前的原始事件（由 store 里的事件摊平得到） */
export interface MinutesEvent {
  /** 毫秒时间戳；非有限值的脏数据会被丢弃，避免时间线出现 1970 年 */
  at: number;
  /** 学科；空/纯空白时兜底为「课堂」（纪要不能因为缺学科就少一行） */
  subject?: string;
  /** 摘要正文；空/纯空白时兜底为「（无摘要）」 */
  text: string;
  source: MinutesSource;
}

/** 时间线上的一条（合并后的结果） */
export interface MinutesEntry {
  /** 该组里最早一条事件的时间戳，升序排列的依据 */
  at: number;
  /** 格式化后的 HH:mm */
  hhmm: string;
  subject: string;
  summary: string;
  source: MinutesSource;
}

export interface BuildMinutesOptions {
  /** 最多保留多少条，默认 200；超出时**保留最近的**（尾部），因为课堂上老师关心刚发生的 */
  limit?: number;
  /** 时区偏移（分钟，东为正）；默认 0 = UTC */
  tzOffsetMinutes?: number;
}

/** 默认上限：一节课 200 条足够，且能防止脏数据把面板撑爆 */
export const MINUTES_DEFAULT_LIMIT = 200;
/** 合并后最多保留几段摘要，超出用「…」收口 */
export const MINUTES_MAX_SEGMENTS = 3;
/** 摘要空白的兜底文案 */
export const MINUTES_EMPTY_SUMMARY = '（无摘要）';
/** 缺学科时的兜底文案 */
export const MINUTES_FALLBACK_SUBJECT = '课堂';

/** 来源的中文名（界面与 Markdown 导出共用，避免两处文案漂移） */
export const MINUTES_SOURCE_LABEL: Record<MinutesSource, string> = {
  outline: '提纲',
  board: '板书',
  question: '提问',
};

/** 时间戳 → 指定时区下的 HH:mm */
export function formatHhmm(at: number, tzOffsetMinutes = 0): string {
  // 直接加偏移后用 UTC 取值：等价于「把时钟拨到目标时区」，不依赖本机 TZ
  const d = new Date(at + tzOffsetMinutes * 60_000);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** 归一化上限：非法值回默认，负数归零（0 表示一条都不要） */
function normalizeLimit(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return MINUTES_DEFAULT_LIMIT;
  return Math.max(0, Math.trunc(limit));
}

/**
 * 事件 → 课堂纪要。
 *
 * 规则（每条都有单测）：
 * ① 按 `at` 升序；同一毫秒的重叠事件保持入参顺序（sort 稳定）；
 * ② **同一分钟内、同一来源、且在排序后相邻**的事件合并成一条，摘要用「；」连接，
 *    最多 3 段，超出加「…」——一节课的板书往往在同一分钟进来一堆要点，不合并会刷屏；
 * ③ 摘要为空/纯空白 → 「（无摘要）」；
 * ④ `limit` 默认 200，超出保留最近的（尾部）。
 */
export function buildMinutes(events: MinutesEvent[], opts?: BuildMinutesOptions): MinutesEntry[] {
  const limit = normalizeLimit(opts?.limit);
  const tzRaw = opts?.tzOffsetMinutes;
  const tz = typeof tzRaw === 'number' && Number.isFinite(tzRaw) ? tzRaw : 0;

  const ordered = events
    .filter((e) => Number.isFinite(e.at))
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.at - b.e.at || a.i - b.i)
    .map((x) => x.e);

  interface Group {
    at: number;
    minute: number;
    source: MinutesSource;
    subject: string;
    texts: string[];
  }

  const groups: Group[] = [];
  let cur: Group | null = null;

  for (const ev of ordered) {
    const minute = Math.floor((ev.at + tz * 60_000) / 60_000);
    const text = (ev.text ?? '').trim();
    const subject = (ev.subject ?? '').trim();
    const joinable = cur !== null && cur.minute === minute && cur.source === ev.source;
    if (!joinable) {
      cur = { at: ev.at, minute, source: ev.source, subject: subject || MINUTES_FALLBACK_SUBJECT, texts: [] };
      groups.push(cur);
    } else if (subject && cur && cur.subject === MINUTES_FALLBACK_SUBJECT) {
      // 组内第一条没带学科、后面带了：补上，别整条都显示「课堂」
      cur.subject = subject;
    }
    if (text) cur?.texts.push(text);
  }

  const merged: MinutesEntry[] = groups.map((g) => ({
    at: g.at,
    hhmm: formatHhmm(g.at, tz),
    subject: g.subject,
    summary:
      g.texts.length === 0
        ? MINUTES_EMPTY_SUMMARY
        : g.texts.slice(0, MINUTES_MAX_SEGMENTS).join('；') + (g.texts.length > MINUTES_MAX_SEGMENTS ? '…' : ''),
    source: g.source,
  }));

  return merged.slice(Math.max(0, merged.length - limit));
}

/** 单元格转义：摘要里可能有 `|` 或换行，直接拼会把表格列冲乱 */
function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/**
 * 纪要 → Markdown（「导出 Markdown」按钮用）。
 * 空表也要给出可读文案，而不是一个只有表头的空表格。
 */
export function minutesToMarkdown(entries: MinutesEntry[]): string {
  const head = ['# 课堂纪要', ''];
  if (entries.length === 0) return [...head, '> 还没有课堂记录。'].join('\n');
  const rows = entries.map(
    (e) => `| ${e.hhmm} | ${escapeCell(e.subject)} | ${MINUTES_SOURCE_LABEL[e.source]} | ${escapeCell(e.summary)} |`,
  );
  return [...head, '| 时间 | 学科 | 来源 | 摘要 |', '| --- | --- | --- | --- |', ...rows, ''].join('\n');
}
