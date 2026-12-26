/**
 * rewrite-plan.ts —— 按学科 / 学段决定「改多少」。
 *
 * 需求 R10 的原文是「每科 PPT 改动幅度要不一样」。这句话如果理解成
 * 「随便给每科一个不同数字」就没有意义，所以这里的建模是：
 *   - 理科（数学/物理/化学）：答案多为推导结论，挖空的收益最高，用 deep；
 *   - 生物/地理/历史/政治：概念与结论并重，用 medium；
 *   - 语文/英语：页面上的文字**本身就是教学内容**（原文、例句、范文），
 *     挖空会直接破坏语料，用 light，只处理最露骨的答案句。
 *
 * 阈值方向也要说清：threshold 越高越保守（越少句子被判为答案）。
 * 这是刻意的——文科宁可漏改，也不能把课文段落换成「请学生补充」。
 */
import type { PptRewriteLevel, SubjectKey } from '../../shared/types';

/** 改写幅度 */
export type RewriteLevel = 'light' | 'medium' | 'deep';

/** 一次改写任务的策略 */
export interface RewritePlan {
  level: RewriteLevel;
  /** answer-detect 的阈值（0–100，越高越保守） */
  threshold: number;
  /** 是否保留「非答案」的知识点段落（false 表示允许对推导步骤做留白） */
  keepKnowledgePoints: boolean;
  /** 单个形状的文本上限，超出即视为版面风险 */
  maxCharsPerShape: number;
}

/** 每科的基准策略：threshold 各不相同，保证「每科幅度不一样」是可观测的 */
const SUBJECT_BASE: Record<SubjectKey, { level: RewriteLevel; threshold: number; keepKnowledgePoints: boolean }> = {
  math: { level: 'deep', threshold: 55, keepKnowledgePoints: false },
  physics: { level: 'deep', threshold: 50, keepKnowledgePoints: false },
  chemistry: { level: 'deep', threshold: 58, keepKnowledgePoints: false },
  biology: { level: 'medium', threshold: 63, keepKnowledgePoints: false },
  geography: { level: 'medium', threshold: 68, keepKnowledgePoints: false },
  history: { level: 'medium', threshold: 66, keepKnowledgePoints: true },
  politics: { level: 'medium', threshold: 64, keepKnowledgePoints: true },
  chinese: { level: 'light', threshold: 78, keepKnowledgePoints: true },
  english: { level: 'light', threshold: 75, keepKnowledgePoints: true },
};

/**
 * 每档幅度对应的单形状文本上限（**学科基准**用；设置页 1–5 档的取值在 `SETTING_TIERS`）。
 *
 * 数值刻意给得宽松：真实课件一页讲稿常有五六百字，上限过小会把**本来就这样**的
 * 页面误报成「版面风险」，导致整份文件被判失败。改写只会把段落变短，
 * 所以这里的作用是「拦住在原始文件就已经超长的异常形状」，不是「卡字数」。
 */
const LEVEL_MAX_CHARS: Record<RewriteLevel, number> = {
  light: 900,
  medium: 800,
  deep: 700,
};

/** 降一档：deep → medium → light */
function downgrade(level: RewriteLevel): RewriteLevel {
  if (level === 'deep') return 'medium';
  if (level === 'medium') return 'light';
  return 'light';
}

/**
 * 设置页「1–5 档」对应的幅度（Valpha-fix7）。
 *
 * ## 档位与阈值的关系：这张表**不存阈值**，只存「这一档的脾气」
 *
 * 阈值是「基准 × 学科」算出来的结果，不能钉死在这张表里——钉死就成了固定绝对值，
 * 文科会被自己的数字弄成断层（详见 `tierThreshold` 的注释）。所以这里只定义：
 * 这一档叫什么、改什么、以及允不允许动知识点段落 / 单形状字数上限。
 *
 * ## 阈值轴怎么落点（`tierThreshold` 实现）
 *
 * 真实课件上阈值（0–100，越高越保守）的落点大致是：
 * - **85+**：只剩「答：」「所以 x＝3」这种带明确答案引导词的句子 —— 改完必然还是答案；
 * - **75–85**：明确的结论句、带单位的数值；
 * - **65–75**：含推导关键词（"由…得"、"联立"）的步骤句；
 * - **55–65**：普通讲解句（含知识点本身的陈述）；
 * - **≤55**：知识点陈述句也会被算进来。
 *
 * 五档把这条轴按「该科的常规阈值」折成两段：3 档 = 该科常规，1 档 = 88（轴顶），
 * 5 档 = 35（轴底），2 / 4 档各取一半。这样「档位 = 比常规轻多少 / 重多少」，
 * 且**任何学科任何年级的相邻两档都不相等**（倍率写法在文科上会撞 88 上限压成同一档）。
 *
 * `keepKnowledgePoints` **不在档位表里**：它是学科的教研口径（理科允许对推导步骤留白，
 * 语文/英语/历史/政治必须保留知识点与课文段落），不是老师的力度选择。档位只调阈值，
 * 不动这条 —— 否则「语文拉到 5 档就把课文挖成填空」这种事会被滑块做出来。
 *
 * `maxChars` 随档位**递减**：改得越狠，单形状越不该留长文；但它只拦「本来就已经超长」的
 * 异常形状，不是卡字数（改写只会让段落变短）。
 */
const SETTING_TIERS: Readonly<Record<1 | 2 | 3 | 4 | 5, {
  maxChars: number;
  /** 档位名（设置页与确认弹窗共用，避免两处文案分叉） */
  label: string;
  /** 一句话说明「这一档到底改什么」（设置页每档下面直接显示） */
  hint: string;
}>> = {
  1: {
    maxChars: 1000,
    label: '极轻',
    hint: '阈值抬到 88：只认「答：…」「所以 x＝3」这类带明确答案引导词的句子；推导与知识点一字不动。',
  },
  2: {
    maxChars: 900,
    label: '较轻',
    hint: '阈值取「最保守」与「该科常规」的中点：只挖写明的答案措辞（「答：3」→「答：___」），推导与知识点全保留。',
  },
  3: {
    maxChars: 800,
    label: '标准',
    hint: '就用该科的常规幅度（与升级前「大改」完全一致）：挖掉写明的答案结论，推导步骤与知识点段落保留。多数课适用。',
  },
  4: {
    maxChars: 720,
    label: '较大',
    hint: '阈值往激进推一半：答案与推导过程一起改成留白（只留思路提示），知识点段落仍逐句保留。',
  },
  5: {
    maxChars: 640,
    label: '最大',
    hint: '阈值降到 35：只要判定像答案就改，推导与结论都交给学生；仍不会动标题、页码与受保护形状。',
  },
};

/** 五档的名称与说明（设置页/弹窗共用；导出是为了让 UI 与引擎读同一份表） */
export const REWRITE_TIER_INFO: ReadonlyArray<{
  level: 0 | 1 | 2 | 3 | 4 | 5;
  label: string;
  hint: string;
}> = [
  { level: 0, label: '不改', hint: '课件一个字节都不动；图解与摘要照常可用。' },
  { level: 1, label: SETTING_TIERS[1].label, hint: SETTING_TIERS[1].hint },
  { level: 2, label: SETTING_TIERS[2].label, hint: SETTING_TIERS[2].hint },
  { level: 3, label: SETTING_TIERS[3].label, hint: SETTING_TIERS[3].hint },
  { level: 4, label: SETTING_TIERS[4].label, hint: SETTING_TIERS[4].hint },
  { level: 5, label: SETTING_TIERS[5].label, hint: SETTING_TIERS[5].hint },
];

/** 档位 → 名称（0 = 不改） */
export function rewriteLevelLabel(level: PptRewriteLevel | null | undefined): string {
  if (level === 0 || level === undefined || level === null) return '不改';
  const tier = SETTING_TIERS[level as 1 | 2 | 3 | 4 | 5];
  return tier ? `${level} 档 · ${tier.label}` : '不改';
}

/** 把任意入参收成 0–5（脏值 → 0 = 不改；这是安全侧） */
export function normalizeRewriteLevel(raw: unknown): PptRewriteLevel {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return 0;
  const i = Math.round(n);
  if (i <= 0) return 0;
  if (i >= 5) return 5;
  return i as PptRewriteLevel;
}

/** 阈值上限：88 以上在本引擎里等价于「不判任何句子」 */
const MAX_THRESHOLD = 88;
/** 阈值下限：35 以下会把所有正文都判成答案（等于清空页面），任何档位都不许越过 */
const MIN_THRESHOLD = 35;
/**
 * 轴心的上限。基准一旦超过 86，1 档（88）与 2 档会算出同一个阈值，
 * 五档会静默退化成四档——所以这里压一道，保证「相邻两档必不相等」。
 * 目前 9 科 × 1–12 年级的基准最高是小学语文 86，不会触发。
 */
const MAX_PIVOT = 86;

/**
 * 档位 → 阈值的落点（Valpha-fix7 定稿）。
 *
 * ## 为什么不是「固定绝对值」也不是「倍率」
 *
 * 学科之间的保守程度差得远：语文基准 78、数学 55、物理 50。两种直白写法各自被实测否掉：
 * - **固定绝对值**（1 档 88、5 档 45）：语文的「标准」档算出 66，比它自己的基准 78
 *   还激进 —— 滑块从 2 到 3 直接从「微调」跳到「挖课文」，中间没有过渡；
 * - **倍率**（基准 × 1.6 / 1.4 / 1.2 / 1.05 / 0.85）：理科还行，但理科基准低、
 *   文科基准高，语文 78 × 1.4 会撞上 88 上限 —— 实测「小学语文」的 1/2/3/4 档
 *   算出**同一个阈值 88**，老师拖了四格，AI 行为一个字都没变（假五档）。
 *
 * ## 现在这套：把阈值轴按「学科基准」折成两段
 *
 * ```
 * 88(1档) ── 中点(2档) ── 基准(3档) ── 中点(4档) ── 35(5档)
 * ```
 *
 * 档位只回答「在轴上往保守/激进走多远」，**与学科无关**；轴心由学科决定，
 * 所以「每科的常规幅度不一样」这条仍然成立，且任意学科任意年级的相邻两档都不相等。
 *
 * 3 档之所以**必须**等于学科基准：升级前的三档里「大改」就是完全用学科基准，
 * 定成 1.2 倍会让老配置 `major → 3` 在升级后悄悄变保守一格 —— 那是行为回归，不是迁移。
 *
 * @param base 学科 / 学段算出来的常规阈值（已含小学加成）
 * @param level 设置页档位（0–5；0 与脏值按「不改」处理，返回 100 = 不判任何句子）
 */
export function tierThreshold(base: number, level: PptRewriteLevel): number {
  const n = normalizeRewriteLevel(level);
  if (n === 0) return 100;
  const pivot = Math.min(MAX_PIVOT, Math.max(MIN_THRESHOLD, Math.round(base)));
  if (n === 3) return pivot;
  if (n < 3) return Math.round(pivot + ((MAX_THRESHOLD - pivot) * (3 - n)) / 2);
  return Math.round(pivot - ((pivot - MIN_THRESHOLD) * (n - 3)) / 2);
}

/**
 * 设置页档位对策略的定档（Valpha-fix7）。
 *
 * 旧实现（fix3）只认 `'minor'`：小改 → 封顶 light，大改 → 完全不动（用学科基准）。
 * 三档换成五档后，「大改不动」这条不再成立 —— 4 档与 5 档必须真的不一样，
 * 否则老师从 4 拖到 5 会看到完全一样的结果（上一轮被投诉过的同一类问题）。
 *
 * 口径：
 * - 档位 0（不改）→ 原样返回，由路由层拦截（这里不做静默降级）；
 * - 档位 1–5 → `阈值 = tierThreshold(基准, 档位)`，见上面那张轴的说明；
 * - `keepKnowledgePoints` **不随档位变**：它是学科口径（见 SETTING_TIERS 上方的说明）；
 * - `maxCharsPerShape` 取两者较大：轻档别拿字数上限去误报正常页面。
 *
 * 两条不变式（`tests/fix7-settings.test.mjs` 逐科逐年级验）：
 * 1. 阈值随档位**严格递减**（1 > 2 > 3 > 4 > 5，越往右越激进）；
 * 2. 9 科 × 6 个年级 × 相邻两档，**没有任何一对相等** —— 拖一格必须真的变一次。
 *
 * @param plan 学科 / 学段算出来的常规策略（`threshold` 已含小学加成）
 * @param settingLevel 设置页档位（0–5；脏值按 0 处理）
 */
export function capPlanBySetting(plan: RewritePlan, settingLevel?: PptRewriteLevel): RewritePlan {
  const level = normalizeRewriteLevel(settingLevel);
  if (level === 0) return plan;
  const tier = SETTING_TIERS[level as 1 | 2 | 3 | 4 | 5];
  if (!tier) return plan;
  /*
   * 3 档 = 学科基准，**一字不差**地返回原策略。
   * 这不是省事：升级前的「大改」就是完全用学科基准，若 3 档顺手把
   * `maxCharsPerShape` 也抬一点，老配置升上来就悄悄换了行为——迁移必须可验证地等价。
   */
  if (level === 3) return plan;
  const threshold = tierThreshold(plan.threshold, level);
  return {
    ...plan,
    // 回执/报告里显示的幅度跟着档位走，而不是永远写死学科基准
    level: threshold <= 55 ? 'deep' : threshold <= 70 ? 'medium' : 'light',
    threshold,
    maxCharsPerShape: Math.max(plan.maxCharsPerShape, tier.maxChars),
  };
}

/**
 * 生成改写策略。
 *
 * 两处按学段调整，都是为了贴合真实课堂而不是为了凑参数：
 * ① 小学（≤6 年级）整体降一档：低年级页面文字本来就少，挖空过多会让学生无从下手；
 * ② 单形状字数上限随年级放宽：高年级一页讲稿动辄三四百字，用过小的上限会把
 *    正常页面误报成「版面风险」。
 *
 * @param subject 学科
 * @param grade 年级（1–12；越界会被夹到合法区间）
 * @param slideCount 页数（当前不改变幅度，保留参数是为了以后按页数分摊注意力）
 * @param settingLevel 设置页档位（可选，见 capPlanBySetting）
 */
export function planFor(
  subject: SubjectKey,
  grade: number,
  slideCount: number,
  settingLevel?: PptRewriteLevel,
): RewritePlan {
  const base = SUBJECT_BASE[subject] ?? SUBJECT_BASE.math;
  const safeGrade = Number.isFinite(grade) ? Math.min(12, Math.max(1, Math.round(grade))) : 7;
  const safeSlides = Number.isFinite(slideCount) ? Math.max(0, Math.round(slideCount)) : 0;

  const level = safeGrade <= 6 ? downgrade(base.level) : base.level;
  // 年级越大，允许的单形状文本越长；页数多时再略微放宽，避免整份文件被版面风险刷屏
  const gradeBonus = safeGrade >= 10 ? 100 : safeGrade >= 7 ? 50 : 0;
  const slideBonus = safeSlides > 40 ? 50 : 0;
  const gradeThresholdBonus = safeGrade <= 6 ? 8 : 0;

  const plan: RewritePlan = {
    level,
    // 小学再抬 8 分（比学科基准更保守）：低年级把句子挖空，学生补不出来
    threshold: base.threshold + gradeThresholdBonus,
    keepKnowledgePoints: base.keepKnowledgePoints,
    maxCharsPerShape: LEVEL_MAX_CHARS[level] + gradeBonus + slideBonus,
  };
  return capPlanBySetting(plan, settingLevel);
}

/** 这些形状一律不许改：标题承载全课结构，页码是版式元素 */const PROTECTED_NAME_PATTERNS: RegExp[] = [
  /标题/,
  /TITLE/i,
  /slide\s*number/i,
  /页码/,
  /占位符/,
  /placeholder/i,
];

/**
 * 判断形状名是否受保护。
 *
 * 为什么放在这里而不是 apply 里内联：`review` 也需要知道「哪些形状本来就不该动」，
 * 否则会把标题里的答案残留算成改写失败，规则散落两处必然走偏。
 */
export function isProtectedShapeName(name: string): boolean {
  if (!name) return false;
  return PROTECTED_NAME_PATTERNS.some((re) => re.test(name));
}

/**
 * 改写后填入的文案：按幅度区分，避免所有科目改成同一句。
 *
 * Valpha-fix7 起档位是 1–5，但 `placeholderFor` 只收三档幅度（light/medium/deep），
 * 由 `capPlanBySetting` 把 1–5 折到这三档（见那里的 threshold → level 映射）：
 * 1–2 档 → light、3 档 → medium、4–5 档 → deep。
 * 学生看到的留白提示要跟"拿走多少"匹配：拿掉的越多，提示越明确。
 */
export function placeholderFor(level: RewriteLevel): string {
  switch (level) {
    case 'light':
      return '（此处请学生补充）';
    case 'medium':
      return '（请引导学生推导）';
    case 'deep':
    default:
      return '（留白：由学生完成）';
  }
}

/**
 * 实际生效的判定阈值。
 *
 * `keepKnowledgePoints=false`（理科）表示「知识点本身可以让学生重算」，
 * 因此把阈值下调 10 分，连「所以 x=3」这类弱提示句也一并处理；
 * 文科不下调，避免把课文/例句挖空。
 *
 * 单独导出而不是在 apply 里内联：review 必须用**同一个**阈值回判，
 * 否则会出现「apply 改了但 review 认为那是知识点被删」的假故障。
 */
export function effectiveThreshold(plan: RewritePlan): number {
  return plan.keepKnowledgePoints ? plan.threshold : Math.max(35, plan.threshold - 10);
}
