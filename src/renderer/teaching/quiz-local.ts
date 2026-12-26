/**
 * 随堂测验的本地降级出题：未配置 API Key 或模型调用失败时使用。
 * 口径：纯启发式——从材料里抽关键词与句读，拼成「概念识别 / 关系判断 / 反向排除」三类选择题，
 * 正确项位置按材料哈希轮换（不会总在 A）。产出结构与 PROMPT_QUIZ_GEN 的 JSON 契约一致，
 * 前端无需区分渲染；但 UI 必须标注「本地版」，不冒充模型出题。
 *
 * 已下线（R02）：仅保留数据结构用于历史数据反序列化，UI 不再引用。
 * 本文件现在没有任何调用方（teaching-store 的 generateQuiz 仍在，但那条链路已无 UI 入口），
 * 按 R02 口径保留而不删除：删了会让 store 的 quiz 分支编译不过，也失去「本地版」的参考实现。
 */
import type { QuizQuestion } from '../ai/prompts';
import { topKeywords } from './keywords';
import { splitSentences } from './outline';

/** 材料外干扰概念池（用于「哪一项未被提及」） */
const OUT_OF_SCOPE = [
  '实验器材的采购清单',
  '课后作业的提交方式',
  '期中考试的日程安排',
  '教室座位的排布规则',
  '教材的印刷批次',
  '校外研学的集合时间',
];

/** 稳定字符串哈希（用于正确项位置轮换，保证同一材料每次一致） */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/** 截断并补省略号 */
function clip(s: string, n: number): string {
  const t = s.trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** 把正确项搬到目标位置（其余保持原顺序），返回新选项与答案下标 */
function rotate(options: string[], correctIndex: number, target: number): { options: string[]; answer: number } {
  const opts = [...options];
  const correct = opts[correctIndex];
  opts.splice(correctIndex, 1);
  opts.splice(Math.min(target, opts.length), 0, correct);
  return { options: opts, answer: Math.min(target, opts.length) };
}

/**
 * 本地启发式生成选择题。
 * @param material 出题材料（当前会话上下文 / 老师手写内容）
 * @param n 题数，默认 3
 */
export function generateLocalQuiz(material: string, n = 3): QuizQuestion[] {
  const clean = (material ?? '').trim();
  if (!clean) return [];
  const kws = topKeywords(clean, 6);
  const sents = splitSentences(clean).map((s) => s.replace(/^[-*•·—]\s*/, '').trim());
  const seed = hash(clean);
  const pool: QuizQuestion[] = [];

  /** 找一句包含该关键词的话，作为选项文本来源 */
  const sentenceWith = (k: string): string => {
    const hit = sents.find((s) => s.includes(k));
    return hit ? clip(hit, 28) : `围绕「${k}」展开的讲解要点`;
  };

  if (kws.length >= 2) {
    // ① 概念识别
    const correct = sentenceWith(kws[0]);
    const base = [correct, `与「${kws[1]}」相反的另一种说法`, `材料中未展开的延伸背景`, `只在练习环节才涉及的步骤`];
    const r = rotate(base, 0, seed % 4);
    pool.push({
      stem: `关于材料中的「${kws[0]}」，下列说法正确的是？`,
      options: r.options,
      answer: r.answer,
      analysis: `材料原文线索：「${correct}」。其余选项要么偷换概念，要么材料未提及。`,
      point: `识别核心概念「${kws[0]}」`,
    });
    // ② 关系判断
    const correct2 = sentenceWith(kws[1]);
    const base2 = [correct2, sentenceWith(kws[2] ?? kws[0]), `与两者无关的课堂管理事项`, `需要课后另行补充的扩展阅读`];
    const r2 = rotate(base2, 0, (seed + 1) % 4);
    pool.push({
      stem: `下列哪一项与「${kws[0]}」「${kws[1]}」的关系最密切？`,
      options: r2.options,
      answer: r2.answer,
      analysis: `「${kws[0]}」与「${kws[1]}」在材料中同属一条讲解主线，对应线索：「${correct2}」。`,
      point: `把握要点之间的推进关系`,
    });
  }

  // ③ 反向排除（材料外概念）
  const decoy = OUT_OF_SCOPE[seed % OUT_OF_SCOPE.length];
  const mentioned = (kws.length ? kws : ['材料中的主要结论']).slice(0, 3);
  const base3 = [...mentioned, decoy];
  const r3 = rotate(base3, base3.length - 1, (seed + 2) % 4);
  pool.push({
    stem: `下列哪一项在本段材料中并未被提及？`,
    options: r3.options,
    answer: r3.answer,
    analysis: `材料只覆盖了 ${mentioned.join('、')} 等要点，${decoy} 属于课堂事务信息，材料未涉及。`,
    point: `区分「材料内」与「材料外」信息`,
  });

  const count = Math.max(1, Math.min(n, pool.length));
  return pool.slice(0, count);
}
