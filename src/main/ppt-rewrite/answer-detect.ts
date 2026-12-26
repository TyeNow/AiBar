/**
 * answer-detect.ts —— 判断一段话是不是「答案」。
 *
 * 为什么用打分而不是布尔规则：教学中一句话是不是答案，边界很模糊。
 * 「解得 x=3」几乎确定是答案；「一元二次方程的一般形式是 ax²+bx+c=0」
 * 虽然含等号却只是知识点。硬布尔规则必然在某一侧误判，
 * 而误判的两个后果都不小：
 *   - 误判成答案 → 把知识点挖空，学生看不到公式（知识丢失）；
 *   - 漏判 → 答案留在页面上，改写白做。
 * 所以这里给每个特征一个权重，让上层用阈值调节「宁缺勿滥 / 宁滥勿缺」，
 * 并把命中的特征原样带出来——报告里要能向老师解释「为什么改这一句」。
 */

/** 单个特征的命中记录 */
export interface ScoreHit {
  points: number;
  reason: string;
}

/** 段落打分结果 */
export interface ParagraphScore {
  /** 0–100，越高越像答案 */
  score: number;
  reasons: string[];
}

/** 显式答案措辞：出现即基本可以确定 */
const EXPLICIT_ANSWER = /(答案是|答案为|正确答案|故选|应选|答[:：]|\banswers?\s*[:：]|\bcorrect answer\b)/i;
/** 答案框标记（很多课件用【答案】引出） */
const ANSWER_BRACKET = /【\s*答案\s*】/;
/** 求解动词：只出现在「已经算完」的语境里 */
const SOLVED_LEAD = /(解得|求得|算得|解出)/;
/** 因果/结论连接词：单独出现不足以判定，但要计分 */
const CAUSAL = /(所以|因此|故|由此可得|由此可见|于是)/;
/** 强结论措辞 */
const CONCLUSION = /(综上所述|综上|结论是|结果为|答案如下)/;
/** 独立选项字母开头（A．/B./C、） */
const OPTION_LEAD = /^\s*[（(]?\s*[ABCD]\s*[．.、)）]/;
/** 等号后接数字：`=0`、`= 3` */
const EQUALS_NUMBER = /=\s*[-+]?\d/;
/** 独立赋值：x=3 / y = -2（要求变量前是边界，避免 ax²+bx+c=0 里的 `c=0` 误伤） */
const ASSIGNMENT = /(?:^|[\s，,；;。：:（(])[A-Za-z]\s*=\s*[-+]?\d/;
/** 整段就是一个赋值式（`x=3`）：短，但语义上 100% 是答案，必须单独提权 */
const ASSIGNMENT_ONLY = /^\s*[A-Za-z][A-Za-z0-9₀-₉]*\s*=\s*[-+]?\d+(?:\.\d+)?\s*$/;
/** 数字与数学符号 */
const MATH_SYMBOLS = /[0-9=+\-*/×÷<>≤≥≠√^()（）[\]{}]/g;

/** 把命中项收集成结果，统一封顶 100 */
function finalize(hits: ScoreHit[]): ParagraphScore {
  const total = hits.reduce((sum, h) => sum + h.points, 0);
  return {
    score: Math.max(0, Math.min(100, total)),
    reasons: hits.map((h) => h.reason),
  };
}

/**
 * 给一段文本打「答案分」。
 *
 * 权重设计（阈值默认 60）：
 *   - 显式答案措辞 75 → 一句话就能定案；
 *   - 【答案】标记 80；
 *   - 「解得」45 + 独立赋值 40 = 85 → 覆盖「解得 x=3」这类最高频形态；
 *   - 只有等号/公式（≤35）不足以过线，保护知识点段落。
 */
export function scoreParagraph(text: string): ParagraphScore {
  const s = text.trim();
  if (!s) return { score: 0, reasons: [] };

  const hits: ScoreHit[] = [];

  if (ANSWER_BRACKET.test(s)) hits.push({ points: 80, reason: '含【答案】标记' });
  if (EXPLICIT_ANSWER.test(s)) hits.push({ points: 75, reason: '含显式答案措辞' });
  if (CONCLUSION.test(s)) hits.push({ points: 30, reason: '含结论措辞' });
  if (SOLVED_LEAD.test(s)) hits.push({ points: 45, reason: '含「解得/求得」等求解完成措辞' });
  if (OPTION_LEAD.test(s)) hits.push({ points: 30, reason: '以选项字母开头' });

  const hasEquals = EQUALS_NUMBER.test(s);
  if (CAUSAL.test(s) && hasEquals) {
    hits.push({ points: 25, reason: '因果连接词后跟等式' });
  }
  if (hasEquals) hits.push({ points: 20, reason: '等号后接数字' });
  if (ASSIGNMENT.test(s)) hits.push({ points: 40, reason: '含变量赋值（形如 x=3）' });
  if (ASSIGNMENT_ONLY.test(s)) hits.push({ points: 60, reason: '整段只有一个赋值式' });

  // 符号占比只作为辅助证据：整段都是算式时它很有用，但单独一条不足以定性
  const compact = s.replace(/\s/g, '');
  const symbolCount = (compact.match(MATH_SYMBOLS) ?? []).length;
  if (compact.length >= 6 && symbolCount / compact.length > 0.35) {
    hits.push({ points: 15, reason: '数字/符号占比偏高' });
  }

  return finalize(hits);
}

/**
 * 是否判定为答案。
 * @param text 段落文本
 * @param threshold 阈值，越高越保守（默认 60，实测在「解得 x=3」与「一般形式 ax²+bx+c=0」之间有稳定间隔）
 */
export function isAnswer(text: string, threshold = 60): boolean {
  return scoreParagraph(text).score >= threshold;
}
