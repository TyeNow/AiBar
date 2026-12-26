/**
 * 板书结构化：把老师的散乱口述 / 板书文本转成结构化大纲（要点层级 + 关键词）。
 * 两套入口，同一套解析器：
 *   ① buildOutline(raw) —— 本地启发式，不依赖模型，任何情况下都能出大纲（本地降级口径）
 *   ② 模型走 PROMPT_BOARD_OUTLINE（ai/prompts.ts）返回 Markdown 大纲后，同样用 buildOutline 解析成树
 * 解析结果渲染为简易导图（OutlineMindMap.tsx，纯 CSS/SVG 手绘，不引思维导图库）。
 */
import { topKeywords } from './keywords';
import { uid } from './uid';
import type { OutlineNode } from './types';

/** 行首结构：markdown 标题 / 顶层序号 / 子级序号 / 项目符号 / 纯缩进 */
interface ParsedLine {
  level: number;
  text: string;
}

const HEADING_RE = /^(#{1,6})\s+/;
const TOP_MARK_RE = /^(?:第[一二三四五六七八九十百\d]+[章节讲部分]|[一二三四五六七八九十]+\s*[、.．]|\d+\s*[.、)．]|[a-z]\s*[).])\s*/i;
const SUB_MARK_RE = /^(?:\(\s*[一二三四五六七八九十\d]+\s*\)|[①-⑳]|\d+\.\d+)\s*/;
const BULLET_RE = /^[-*•·—]\s*/;

/** 统计行首缩进层级：一个 tab 或每两个空格算一级，最多 3 级 */
function indentLevel(raw: string): { level: number; rest: string } {
  const m = /^[\t ]*/.exec(raw);
  const indent = m ? m[0] : '';
  const tabs = (indent.match(/\t/g) ?? []).length;
  const spaces = indent.replace(/\t/g, '').length;
  const level = Math.min(tabs + Math.floor(spaces / 2), 3);
  return { level, rest: raw.slice(indent.length) };
}

/**
 * 解析单行：识别层级标记并剥掉标记文本。
 * 层级约定：`#`/`##` → 0（主题），`###` → 1；顶层序号（一、 / 1. / 第N章）→ 缩进层级；
 * 子级序号（(1) / 1.1）→ 缩进层级 + 1；项目符号 → 缩进层级 + 1。
 */
export function parseLine(raw: string): ParsedLine {
  const { level: base, rest } = indentLevel(raw);
  const heading = HEADING_RE.exec(rest);
  if (heading) {
    const n = heading[1].length;
    return { level: n <= 2 ? 0 : n - 2, text: rest.slice(heading[0].length).trim() };
  }
  const top = TOP_MARK_RE.exec(rest);
  if (top) return { level: base, text: rest.slice(top[0].length).trim() };
  const sub = SUB_MARK_RE.exec(rest);
  if (sub) return { level: Math.min(base + 1, 3), text: rest.slice(sub[0].length).trim() };
  const bullet = BULLET_RE.exec(rest);
  if (bullet) return { level: Math.min(base + 1, 3), text: rest.slice(bullet[0].length).trim() };
  return { level: base, text: rest.trim() };
}

/** 按句读切分（保留常见中文/英文句末标点） */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？；;!?])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 把扁平层级行压成树（栈式：找最近的一个更浅层级作父节点） */
function toTree(rows: ParsedLine[]): OutlineNode[] {
  const clean = rows.filter((r) => r.text.length > 0);
  if (clean.length === 0) return [];
  // 归一化：把最浅层级抬到 0，避免出现「悬空根」
  const min = Math.min(...clean.map((r) => r.level));
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  for (const row of clean) {
    const level = row.level - min;
    const node: OutlineNode = {
      id: uid('node'),
      text: row.text,
      level,
      keywords: topKeywords(row.text, 3),
      children: [],
    };
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    if (stack.length === 0) roots.push(node);
    else stack[stack.length - 1].children.push(node);
    stack.push(node);
  }
  return roots;
}

/**
 * 由原始文本构建大纲。
 * - 多行：按缩进 / 序号 / 项目符号判定层级
 * - 单段长文本：按句读拆句，挂在一个合成主题节点下
 * @param raw 老师口述 / 板书原文
 * @param theme 合成主题名（仅单段场景使用）
 */
export function buildOutline(raw: string, theme = '课堂要点'): OutlineNode[] {
  const source = (raw ?? '').trim();
  if (!source) return [];
  const lines = source
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim().length > 0);

  if (lines.length <= 1 && source.length > 40) {
    const sents = splitSentences(source);
    if (sents.length > 1) {
      const root: OutlineNode = {
        id: uid('node'),
        text: theme,
        level: 0,
        keywords: topKeywords(theme, 2),
        children: [],
      };
      for (const s of sents) {
        root.children.push({
          id: uid('node'),
          text: s,
          level: 1,
          keywords: topKeywords(s, 3),
          children: [],
        });
      }
      return [root];
    }
  }

  return toTree(lines.map(parseLine));
}

/** 深度优先摊平为行（含深度与「是否该层最后一个」标记，供导图连线使用） */
export function flattenOutline(nodes: OutlineNode[]): Array<{ node: OutlineNode; last: boolean }> {
  const out: Array<{ node: OutlineNode; last: boolean }> = [];
  const walk = (list: OutlineNode[]): void => {
    list.forEach((n, i) => {
      out.push({ node: n, last: i === list.length - 1 });
      walk(n.children);
    });
  };
  walk(nodes);
  return out;
}

/** 大纲 → Markdown（用于送入输入坞 / 并入会话导出） */
export function outlineToMarkdown(nodes: OutlineNode[]): string {
  const lines: string[] = [];
  const walk = (list: OutlineNode[], depth: number): void => {
    for (const n of list) {
      lines.push(`${'  '.repeat(depth)}- ${n.text}`);
      walk(n.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return lines.join('\n');
}

/** 统计大纲节点总数（面板展示用） */
export function countOutline(nodes: OutlineNode[]): number {
  return nodes.reduce((sum, n) => sum + 1 + countOutline(n.children), 0);
}
