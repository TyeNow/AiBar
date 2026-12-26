/**
 * receipt.ts —— 改写回执（N11 前半）。
 *
 * 老师的原话是「不清楚是否改了 PPT」。报告（report.ts）是**给人看的过程明细**，
 * 回执是**可留档、可对照、可回滚的一句话凭证**：
 *   - 一句话摘要（弹窗/toast 用）：已改写 3 页 5 处；
 *   - 源文件与输出文件的 sha256：老师以后拿原始备份对比时，能确认「这份是那次改的」；
 *   - 逐条改动 + 跳过原因：回答「为什么第 7 页没动」。
 *
 * 这里只做数据组装，不碰 fs / 不碰网络：字节由调用方给进来，哈希在这里算，
 * 这样同一个函数在 IPC、测试、离线脚本里行为完全一致。
 *
 * 2026-11 补充：`level` 用的是对外话术（minor/major/off）而不是内部的
 * light/medium/deep —— 回执是给老师看的，不该出现内部枚举。
 */
import { createHash } from 'node:crypto';

/** 回执里的单条改动 */
export interface ReceiptChange {
  slide: number;
  shapeId: string;
  shapeName: string;
  before: string;
  after: string;
  /** 是否在页面上加了深橙高亮 */
  highlight: boolean;
  /** 原本就带高亮时的原色值 */
  originalHighlight?: string;
}

/** 回执里的单条跳过 */
export interface ReceiptSkipped {
  slide: number;
  shapeId: string;
  reason: 'no-answer-shape' | 'image-text' | 'smartart' | 'chart' | 'unsupported';
}

/** 一次改写的回执 */
export interface RewriteReceipt {
  /** 源文件路径（调用方填） */
  file: string;
  /** 原字节 sha256 */
  sourceHash: string;
  /** 输出字节 sha256 */
  outputHash: string;
  pages: number;
  changes: ReceiptChange[];
  skipped: ReceiptSkipped[];
  /**
   * 改写幅度。
   *
   * Valpha-fix7（0–5 档）：新回执写 `number`（0 = 不改，1–5 档）；
   * 旧回执里是 `'minor' | 'major' | 'off'`。**类型保留旧三档是为了让历史回执仍可读**
   * （`rewrite-log` 里的旧 md 要被重新解析时不能因为类型不认就当成坏文件）。
   * 展示统一走 `describeReceiptLevel()`，两边都能翻成人话。
   */
  level: RewriteReceiptLevel;
  /** ISO 时间 */
  at: string;
}

/** buildReceipt 的入参（字段尽量与实际调用点对齐，避免再包一层 DTO） */
export interface ReceiptInput {
  file: string;
  /** 原始字节 */
  source: Buffer | Uint8Array | string;
  /** 改写后的字节 */
  output: Buffer | Uint8Array | string;
  pages: number;
  changes: readonly {
    slide: number;
    shapeId: string;
    shapeName: string;
    before: string;
    after: string;
    highlight?: boolean;
    originalHighlight?: string;
  }[];
  skipped?: readonly { slide: number; shapeId: string; reason: ReceiptSkipped['reason'] }[];
  level: RewriteReceipt['level'];
  /** 指定时间（测试用）；默认 now */
  at?: string | Date;
}

/** 改写幅度：新回执是 0–5 数字，旧回执是三档字符串（都要能读） */
export type RewriteReceiptLevel = 0 | 1 | 2 | 3 | 4 | 5 | 'minor' | 'major' | 'off';

/**
 * 档位 → 人话（新旧两种取值都认）。
 *
 * Valpha-fix7 换档位体系后，`rewrite-log` 里会同时存在旧回执（`minor`/`major`/`off`）
 * 与新回执（数字）。读旧回执时不能因为"不是数字"就当成坏文件——那会让历史记录失效。
 */
export function describeReceiptLevel(level: RewriteReceiptLevel | undefined): string {
  if (level === 'off') return '不改';
  if (level === 'minor') return '小改（旧三档）';
  if (level === 'major') return '大改（旧三档）';
  if (typeof level === 'number') {
    if (level === 0) return '不改';
    return `${level} 档`;
  }
  return '未标注';
}

/** 统一成 Buffer（字符串按 utf8，和写回文件时的编码一致） */function toBuffer(v: Buffer | Uint8Array | string): Buffer {
  if (typeof v === 'string') return Buffer.from(v, 'utf8');
  return Buffer.isBuffer(v) ? v : Buffer.from(v);
}

/** sha256 十六进制 */
function sha256(v: Buffer | Uint8Array | string): string {
  return createHash('sha256').update(toBuffer(v)).digest('hex');
}

/** 一张回执涉及多少页（按 slide 去重） */
function distinctSlides(items: readonly { slide: number }[]): number {
  const set = new Set<number>();
  for (const it of items) set.add(it.slide);
  return set.size;
}

/** 时间统一成 ISO：传 Date 用 toISOString，传字符串先试着解析 */
function toIso(at: string | Date | undefined): string {
  if (!at) return new Date().toISOString();
  if (at instanceof Date) return at.toISOString();
  const parsed = new Date(at);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

/**
 * 组装回执。
 *
 * @example
 * const r = buildReceipt({
 *   file, source: buf, output: result.outBuf, pages: result.pages,
 *   changes: result.changes, skipped: result.skipped, level: 'major',
 * });
 * windows.showSticky(summarizeReceipt(r));
 */
export function buildReceipt(input: ReceiptInput): RewriteReceipt {
  const changes: ReceiptChange[] = input.changes.map((c) => {
    const item: ReceiptChange = {
      slide: c.slide,
      shapeId: c.shapeId,
      shapeName: c.shapeName,
      before: c.before,
      after: c.after,
      highlight: c.highlight === true,
    };
    if (c.originalHighlight) item.originalHighlight = c.originalHighlight;
    return item;
  });

  const skipped: ReceiptSkipped[] = (input.skipped ?? []).map((s) => ({
    slide: s.slide,
    shapeId: s.shapeId,
    reason: s.reason,
  }));

  return {
    file: input.file,
    sourceHash: sha256(input.source),
    outputHash: sha256(input.output),
    pages: Number.isFinite(input.pages) ? Math.max(0, Math.round(input.pages)) : 0,
    changes,
    skipped,
    level: input.level,
    at: toIso(input.at),
  };
}

/**
 * 一句话回执（toast / 弹窗标题用）。
 *
 * 三种形态必须互斥且都能落到「老师听得懂」的结论上：
 *   ① 有改动     → 已改写 3 页 5 处
 *   ② 没改动但有跳过 → 未改动，跳过 2 页（未定位到答案块）
 *   ③ 什么都没有   → 未发现可改写内容（这份课件的文字可能是图片）
 *
 * 为什么第 ③ 种要把「文字可能是图片」说出来：截图型课件（希沃导出、扫描件）
 * 在我们这里必然 0 改动，如果只回一句「未改动」，老师会以为工具坏了。
 */
export function summarizeReceipt(r: RewriteReceipt): string {
  if (r.changes.length > 0) {
    return `已改写 ${distinctSlides(r.changes)} 页 ${r.changes.length} 处`;
  }
  if (r.skipped.length > 0) {
    return `未改动，跳过 ${distinctSlides(r.skipped)} 页（未定位到答案块）`;
  }
  return '未发现可改写内容（这份课件的文字可能是图片）';
}

/** 跳过原因的中文说法 */
const SKIP_LABEL: Record<ReceiptSkipped['reason'], string> = {
  'no-answer-shape': '本页没定位到答案块',
  'image-text': '文字在图里（图片形状）',
  smartart: 'SmartArt 图形，暂不支持',
  chart: '图表，暂不支持',
  unsupported: '结构不受支持',
};

/** 单行压缩：回执是 markdown，一行一条 */
function oneLine(text: string, max = 48): string {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 回执的 Markdown 版（给「本次改写详情」面板 / 导出存档用）。
 *
 * 刻意保留完整 sha256：老师日后想确认「这份 pptx 是不是那次改的」，
 * 只有哈希能给出确定答案。
 */
export function receiptToMarkdown(r: RewriteReceipt): string {
  const lines: string[] = ['# 改写回执', ''];
  lines.push(`- 文件：${r.file || '（未提供）'}`);
  lines.push(`- 时间：${r.at}`);
  lines.push(`- 页数：${r.pages}`);
  lines.push(`- 改动幅度：${describeReceiptLevel(r.level)}`);
  lines.push(`- 结论：${summarizeReceipt(r)}`);
  lines.push(`- 原文件指纹：${r.sourceHash}`);
  lines.push(`- 改写后指纹：${r.outputHash}`);

  if (r.changes.length > 0) {
    lines.push('');
    lines.push('## 改动明细');
    lines.push('');
    for (const c of r.changes) {
      const mark = c.highlight ? '（已加深橙高亮）' : '';
      lines.push(`- 第 ${c.slide} 页「${c.shapeName || c.shapeId}」：${oneLine(c.before)} → ${oneLine(c.after)}${mark}`);
    }
  }

  if (r.skipped.length > 0) {
    lines.push('');
    lines.push('## 未改动的地方');
    lines.push('');
    for (const s of r.skipped) {
      const who = s.shapeId ? `「${s.shapeId}」` : '';
      lines.push(`- 第 ${s.slide} 页${who}：${SKIP_LABEL[s.reason] ?? s.reason}`);
    }
  }

  return lines.join('\n');
}
