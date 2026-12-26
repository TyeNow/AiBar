/**
 * review.ts —— 改写后的三重审查。
 *
 * 三道关的顺序是刻意排的，对应三种真实事故：
 * ① answer-residue：答案没删干净 → 改写毫无意义（老师最直接的投诉）；
 * ② knowledge-lost：删多了 → 学生看不到该看的结论，比不改更糟；
 * ③ layout-risk：文本变长/变空 → 版式崩坏，投影到教室大屏上一眼可见。
 *
 * 三道关都只看扫描结果，不看 xml 字节，所以它们与 apply 的实现解耦：
 * 即使以后换了改写算法，审查仍然有效。
 */
import { isAnswer, scoreParagraph } from './answer-detect';
import { effectiveThreshold, type RewritePlan } from './rewrite-plan';
import type { SlideScan } from './slide-scan';

/** 审查问题的类别 */
export type IssueKind = 'answer-residue' | 'knowledge-lost' | 'layout-risk';

/** 一条审查问题 */
export interface Issue {
  kind: IssueKind;
  /** 第几页（1 起；无法定位到具体页时为 0） */
  slide: number;
  detail: string;
}

/** 审查结论 */
export interface ReviewResult {
  pass: boolean;
  issues: Issue[];
}

/** 段落定位键：形状 id + 段落下标，足够稳定（apply 不会增删段落） */
function paraKey(shapeId: string, paraIndex: number): string {
  return `${shapeId}#${paraIndex}`;
}

/** 报告里展示超长文本时截断，避免一整页 ppt 把报告撑爆 */
function snippet(text: string, max = 30): string {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 审查改写结果。
 *
 * @param original 改写前的扫描结果
 * @param rewritten 改写后的扫描结果
 * @param plan 本次策略（阈值与字数上限都取自它，保证「计划」与「验收」同源）
 */
export function review(original: SlideScan[], rewritten: SlideScan[], plan: RewritePlan): ReviewResult {
  const issues: Issue[] = [];
  const byIndex = new Map<number, SlideScan>();
  for (const s of rewritten) byIndex.set(s.index, s);
  // 用生效阈值而不是固定 60：apply 的宽严由 plan 决定，验收必须同一把尺子
  const threshold = effectiveThreshold(plan);

  // ① 答案残留：改写后仍被判定为答案的段落，一律算失败
  for (const slide of rewritten) {
    for (const shape of slide.shapes) {
      for (const para of shape.paragraphs) {
        if (!para.text.trim()) continue;
        if (!isAnswer(para.text, threshold)) continue;
        const scored = scoreParagraph(para.text);
        issues.push({
          kind: 'answer-residue',
          slide: slide.index,
          detail: `形状「${shape.name}」仍有答案残留（${scored.score} 分）：${snippet(para.text)}`,
        });
      }
    }
  }

  // ② 知识丢失：改写前「不是答案」的非空段落，改写后必须还在且有内容
  for (const slide of original) {
    const target = byIndex.get(slide.index);
    if (!target) {
      issues.push({ kind: 'knowledge-lost', slide: slide.index, detail: `第 ${slide.index} 页在改写结果中缺失` });
      continue;
    }
    const targetKeys = new Set<string>();
    for (const shape of target.shapes) {
      for (const para of shape.paragraphs) {
        if (para.text.trim()) targetKeys.add(paraKey(shape.shapeId, para.paraIndex));
      }
    }
    for (const shape of slide.shapes) {
      for (const para of shape.paragraphs) {
        if (!para.text.trim()) continue;
        if (isAnswer(para.text, threshold)) continue;
        if (!targetKeys.has(paraKey(shape.shapeId, para.paraIndex))) {
          issues.push({
            kind: 'knowledge-lost',
            slide: slide.index,
            detail: `形状「${shape.name}」第 ${para.paraIndex + 1} 段知识点被删空：${snippet(para.text)}`,
          });
        }
      }
    }
  }

  // ③ 版面风险：文本过长，或原本有字被改成了空字符串
  for (const slide of rewritten) {
    for (const shape of slide.shapes) {
      for (const para of shape.paragraphs) {
        if (para.text.length > plan.maxCharsPerShape) {
          issues.push({
            kind: 'layout-risk',
            slide: slide.index,
            detail: `形状「${shape.name}」文本 ${para.text.length} 字，超过上限 ${plan.maxCharsPerShape}`,
          });
        }
      }
    }
  }
  for (const slide of original) {
    const target = byIndex.get(slide.index);
    if (!target) continue;
    const targetText = new Map<string, string>();
    for (const shape of target.shapes) {
      for (const para of shape.paragraphs) targetText.set(paraKey(shape.shapeId, para.paraIndex), para.text);
    }
    for (const shape of slide.shapes) {
      for (const para of shape.paragraphs) {
        if (!para.text.trim()) continue;
        const key = paraKey(shape.shapeId, para.paraIndex);
        if (!targetText.has(key)) continue; // 段落整体消失已由 knowledge-lost 覆盖
        if (!(targetText.get(key) as string).trim()) {
          issues.push({
            kind: 'layout-risk',
            slide: slide.index,
            detail: `形状「${shape.name}」第 ${para.paraIndex + 1} 段被改成空文本`,
          });
        }
      }
    }
  }

  return { pass: issues.length === 0, issues };
}
