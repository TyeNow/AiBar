/**
 * 轻量分词 / 相似度工具：教学场景的「匿名提问本地聚类」与「提问热度指纹」共用。
 * 刻意不引入任何 NLP 依赖：中文按 2-gram 滑窗切分，英文按单词切分，统一小写后统计词频。
 */

/** 无区分度的虚词字：由它们组成的 2-gram 一律丢弃 */
const STOP_CHARS = new Set(
  [...'的了是在和与我你他她它们这那吗呢吧啊就很也都还要会能好再把又被让从到说做用不没个之与其对等地着过得嗯哦啦呀么怎样为什么如何请帮一下可以吗'],
);

/** 英文高频虚词（≥3 字母才计入，避免 a/is/to 之类噪音） */
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'what',
  'why', 'how', 'can', 'could', 'would', 'should', 'please', 'you', 'your', 'have',
  'has', 'not', 'but', 'its', 'into', 'about',
]);

const CJK_RUN = /[一-龥]+/g;
const WORD_RUN = /[a-z][a-z0-9_-]*/g;
/** 英文最短词长：避免 the/for 之外的短噪音 */
const MIN_ASCII = 3;

/** 归一化：折叠空白并去首尾空格（用于比较与展示切片） */
export function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 切词：中文取 2-gram（单字成词时保留），英文取整词。
 * 例：「微分方程怎么解」→ [微分, 分方, 方程, 怎么, 么解]
 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(CJK_RUN)) {
    const run = m[0];
    if (run.length === 1) {
      if (!STOP_CHARS.has(run)) out.push(run);
      continue;
    }
    for (let i = 0; i + 2 <= run.length; i += 1) {
      const gram = run.slice(i, i + 2);
      if (STOP_CHARS.has(gram[0]) && STOP_CHARS.has(gram[1])) continue;
      out.push(gram);
    }
  }
  for (const m of lower.matchAll(WORD_RUN)) {
    const w = m[0];
    if (w.length >= MIN_ASCII && !STOP_WORDS.has(w)) out.push(w);
  }
  return out;
}

/** 词频表（已剔除虚词） */
export function termFreq(text: string): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokenize(text)) {
    tf.set(t, (tf.get(t) ?? 0) + 1);
  }
  return tf;
}

/** 余弦相似度（基于词频向量），取值 0–1 */
export function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const v of a.values()) normA += v * v;
  for (const v of b.values()) normB += v * v;
  if (normA === 0 || normB === 0) return 0;
  for (const [k, v] of a) dot += v * (b.get(k) ?? 0);
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * 关键词抽取：按词频降序，同长度下长词优先；剔除互为子串的重叠词。
 * 用于「卡在同一个概念」的概念标签与热度指纹。
 */
export function topKeywords(text: string, n = 4): string[] {
  const tf = termFreq(text);
  const ranked = [...tf.entries()].sort((x, y) => y[1] - x[1] || y[0].length - x[0].length);
  const picked: string[] = [];
  for (const [k] of ranked) {
    if (picked.length >= n) break;
    if (picked.some((p) => p.includes(k) || k.includes(p))) continue;
    picked.push(k);
  }
  return picked;
}

/**
 * 上下文指纹：同一概念 / 同一页的提问会得到相同 key。
 * 无关键词时退回「归一化文本前 12 字」，保证纯数字/符号提问也有稳定 key。
 */
export function contextKey(text: string, n = 4): string {
  const clean = normalizeText(text);
  const keys = topKeywords(clean, n);
  return keys.length ? [...keys].sort().join('|') : clean.slice(0, 12);
}
