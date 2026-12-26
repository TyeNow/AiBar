/**
 * report.ts —— 结构化 diff 报告（Markdown 字符串）。
 *
 * 为什么要有报告：老师改完一份课件，最想知道的不是「成功」，而是
 * 「你动了我哪几句话」。没有逐条 diff 的自动改写是不可信任的——
 * 老师无法在几十页里自己找改动，最后只能整份回滚。
 *
 * 所以报告按「页码 · 形状 · 原文 → 改后 · 原因」逐行给全，并带合计数字，
 * 让老师在 5 秒内判断这份改写能不能用。
 */
import type { SubjectKey } from '../../shared/types';
import type { Change } from './apply';
import type { Issue } from './review';

/** 学科中文名：报告是给老师看的，不能出现 `math` 这种内部键 */
const SUBJECT_LABEL: Record<SubjectKey, string> = {
  chinese: '语文',
  math: '数学',
  english: '英语',
  physics: '物理',
  chemistry: '化学',
  biology: '生物',
  politics: '政治',
  history: '历史',
  geography: '地理',
};

/** 审查问题的中文标签 */
const ISSUE_LABEL: Record<Issue['kind'], string> = {
  'answer-residue': '答案残留',
  'knowledge-lost': '知识点丢失',
  'layout-risk': '版面风险',
};

/** 单行文本压缩：去掉换行、过长截断，保证 markdown 一行一条 */
function oneLine(text: string, max = 40): string {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 渲染 Markdown 报告。
 *
 * @param changes 改动清单
 * @param issues 审查问题清单
 * @param subject 学科（用于标题）
 */
export function renderReport(changes: Change[], issues: Issue[], subject: SubjectKey): string {
  const label = SUBJECT_LABEL[subject] ?? subject;
  const lines: string[] = [`# PPT 改写报告（${label}）`, ''];

  if (changes.length === 0) {
    lines.push('本次没有需要改写的段落。');
  } else {
    lines.push('## 改动明细');
    lines.push('');
    for (const c of changes) {
      lines.push(
        `- slide ${c.slide} · shape ${c.shapeId}「${c.shapeName}」· ${oneLine(c.before)} → ${oneLine(
          c.after,
        )} · ${c.reason}`,
      );
    }
  }

  if (issues.length > 0) {
    lines.push('');
    lines.push('## 审查问题');
    lines.push('');
    for (const i of issues) {
      lines.push(`- [${ISSUE_LABEL[i.kind]}] slide ${i.slide} · ${oneLine(i.detail, 80)}`);
    }
  }

  lines.push('');
  lines.push(`共改动 ${changes.length} 处，审查问题 ${issues.length} 条`);
  return lines.join('\n');
}
