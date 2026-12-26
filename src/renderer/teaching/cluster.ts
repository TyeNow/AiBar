/**
 * 学生匿名提问的本地聚类：把意思相近的提问并成一簇，产出「N 个学生都卡在同一个概念」。
 * 算法：贪心单遍（O(n·k)），与既有簇代表比较词频余弦相似度，≥ 阈值并入、否则新建簇。
 * 阈值 0.34 为中文短句经验值：关键词重合 1–2 个即可成簇，又不至于把无关问题并到一起。
 */
import { cosine, normalizeText, termFreq, topKeywords } from './keywords';
import type { QuestionCluster, StudentQuestion } from './types';

/** 默认相似度阈值 */
export const DEFAULT_CLUSTER_THRESHOLD = 0.34;

/** 内部簇：额外保存代表提问的词频向量，避免重复计算 */
interface WorkingCluster extends QuestionCluster {
  tf: Map<string, number>;
}

/**
 * 把提问列表聚成簇。
 * @param items 匿名提问（可来自老师录入 / 后续扫码，均无身份信息）
 * @param threshold 相似度阈值，越高越严格
 * @returns 簇列表，按「簇内条数降序 → 最近提问时间降序」排列（最卡的排最前）
 */
export function clusterQuestions(items: StudentQuestion[], threshold = DEFAULT_CLUSTER_THRESHOLD): QuestionCluster[] {
  const clusters: WorkingCluster[] = [];
  const sorted = [...items].sort((a, b) => a.at - b.at);

  for (const item of sorted) {
    const tf = termFreq(normalizeText(item.text));
    let best: WorkingCluster | null = null;
    let bestScore = 0;
    for (const c of clusters) {
      const score = cosine(tf, c.tf);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (best && bestScore >= threshold) {
      best.members.push(item);
      best.count = best.members.length;
      best.lastAt = Math.max(best.lastAt, item.at);
    } else {
      clusters.push({
        id: `cluster-${clusters.length + 1}`,
        representative: item.text,
        count: 1,
        members: [item],
        keywords: topKeywords(item.text, 3),
        lastAt: item.at,
        tf,
      });
    }
  }

  return clusters
    .map(({ tf, ...rest }) => rest)
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
}

/**
 * 生成簇的可读标题：优先用关键词拼成「概念」，无关键词时直接用代表提问原文。
 * 例：keywords=['微分','方程'] → 「微分 · 方程」
 */
export function clusterLabel(c: QuestionCluster): string {
  if (c.keywords.length) return c.keywords.join(' · ');
  const t = normalizeText(c.representative);
  return t.length > 16 ? `${t.slice(0, 16)}…` : t;
}
