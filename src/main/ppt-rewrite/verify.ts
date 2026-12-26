/**
 * verify.ts —— 写回之后的 round-trip 校验。
 *
 * 为什么要单独一层：apply 只在字符串层面改文本，真正落地要经过
 * 「重新打包成 zip → 落盘 → 老师用 PowerPoint 打开」。
 * 中间任何一步出错（条目漏写、编码错、zip 结构坏），在内存里的 xml 上都是看不出来的。
 * 所以这里拿**最终字节**重新解一遍，站在 PowerPoint 的视角自检。
 *
 * 这一层不 throw：调用方是主进程的写文件流程，校验异常本身就是要报告的结论。
 */
import { isAnswer } from './answer-detect';
import type { Issue } from './review';
import { readZip } from './zip-read';
import { scanSlides, type SlideScan } from './slide-scan';

/**
 * 回读时的答案判定阈值。
 *
 * 这里刻意用 85（比任何学科的策略阈值都严）：本层只负责确认「最露骨的答案」
 * 确实没被写进最终文件。逐句宽严已由 review 按学科阈值判定过，
 * 若这里也用低阈值，语文这类保守学科的正常保留句会被误报成残留。
 */
const RESIDUE_THRESHOLD = 85;

/** round-trip 结论 */
export interface VerifyResult {
  ok: boolean;
  issues: Issue[];
}

/**
 * 用最终 zip 字节回读，比对页数 / 形状数 / 答案残留。
 *
 * 结构类问题统一记为 layout-risk：对调用方来说它们的处置方式一样——
 * 不要写回原文件，保留原 pptx。
 *
 * @param before 改写前的扫描结果
 * @param zipBuf 重新打包后的 zip 字节
 */
export function verifyRoundTrip(before: SlideScan[], zipBuf: Buffer): VerifyResult {
  const issues: Issue[] = [];
  let after: SlideScan[];
  try {
    const files = readZip(zipBuf);
    after = scanSlides(files);
  } catch (err) {
    return {
      ok: false,
      issues: [{ kind: 'layout-risk', slide: 0, detail: `重新读取改写结果失败：${describeError(err)}` }],
    };
  }

  if (after.length !== before.length) {
    issues.push({
      kind: 'layout-risk',
      slide: 0,
      detail: `页数不一致：改写前 ${before.length} 页，改写后 ${after.length} 页`,
    });
  }

  const afterByIndex = new Map<number, SlideScan>();
  for (const s of after) afterByIndex.set(s.index, s);

  for (const slide of before) {
    const target = afterByIndex.get(slide.index);
    if (!target) {
      issues.push({ kind: 'layout-risk', slide: slide.index, detail: `第 ${slide.index} 页在改写结果中丢失` });
      continue;
    }
    if (target.shapes.length !== slide.shapes.length) {
      issues.push({
        kind: 'layout-risk',
        slide: slide.index,
        detail: `第 ${slide.index} 页形状数不一致：改写前 ${slide.shapes.length}，改写后 ${target.shapes.length}`,
      });
    }
  }

  for (const slide of after) {
    for (const shape of slide.shapes) {
      for (const para of shape.paragraphs) {
        if (!para.text.trim()) continue;
        if (!isAnswer(para.text, RESIDUE_THRESHOLD)) continue;
        issues.push({
          kind: 'answer-residue',
          slide: slide.index,
          detail: `回读后发现答案残留（形状「${shape.name}」）：${para.text.slice(0, 30)}`,
        });
      }
    }
  }

  return { ok: issues.length === 0, issues };
}

/** 把未知异常压成一句可读的话（不把堆栈塞进报告） */
function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
