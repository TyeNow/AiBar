/**
 * 球徽标文案派生（R04 根因 + R06 动态化）。
 *
 * ## 为什么单独抽出来（R04 的根因）
 *
 * `Ball.tsx:2008` 原来的徽标文案是**字面量**：
 *
 * ```tsx
 * {diagramGenerating ? '图解中…' : '图解'}
 * ```
 *
 * 只要主动模式开着、且 `canDiagram` 为真，球上就永远写「图解」——
 * 不管当前屏幕上是几何题、受力图、化学方程式还是纯文字 PPT。
 * 老师的感受是「它凭什么一直说图解」，而这句文案本身没有任何判断。
 *
 * 抽成纯函数的直接好处：它变成可单测的、可被 UI 多处复用的一份口径，
 * 而不是散在 JSX 里的三元表达式。
 *
 * ## 判定口径（R06 要求「识别到的内容类型 + 学科」共同决定）
 *
 * 现实约束：**「内容类型」目前拿不到**。`ActiveModeState` 里只有
 * `active / phase / subject / trigger / questionDetected`，没有「屏幕上是图形还是公式」这个信息。
 * 要真做需要视觉分类（R06 的理想形态），成本高且不稳。
 *
 * 所以本轮的口径是：**按学科倾向 + 检测状态推断**，并明确保留 `contentKind` 入参 ——
 * 将来视觉分类接上时，只需喂这个字段，不用改调用点。
 *
 * 兜底原则（R06 明确要求）：**判定不出时回落到「解析」，不回落到「图解」**。
 * 理由：误标「图解」会让老师以为这个功能只能画图，从而根本不去点它。
 */

import type { SubjectKey } from './types';

/** 徽标上能出现的文案（四个；不再有「待命」，见下方「点球即出图解」说明） */
export type BallBadge = '图解' | '模型' | '解析' | '识别中';

/**
 * 屏幕内容类型。**当前代码拿不到，恒为 null**；
 * 保留这个入参是为了将来接视觉分类时不必改函数签名与调用点。
 */
export type ScreenContentKind = 'geometry' | 'formula' | 'diagram' | 'text' | 'model-object' | null;

export interface BallBadgeInput {
  /** 主动模式是否激活（OFF 时不该有入口） */
  active: boolean;
  /** 是否正在生成（CAPTURING / ANALYZING） */
  busy: boolean;
  /** 是否已检测到题目 */
  questionDetected: boolean;
  /** 课表科目；无课表时为 null（兼容模式 / 检测触发） */
  subject: SubjectKey | null;
  /** 屏幕内容类型；当前恒 null，留作视觉分类接入点 */
  contentKind?: ScreenContentKind;
}

const SCIENCE: readonly SubjectKey[] = ['math', 'physics', 'chemistry', 'biology'];

/**
 * 视觉分类到位时的优先口径：内容类型**优先于**学科推断。
 * 例如数学课上出现「受力分析」类画面，仍应显示「模型」而不是「图解」。
 */
function byContentKind(kind: ScreenContentKind): BallBadge | null {
  switch (kind) {
    case 'geometry':
    case 'formula':
      return '图解';
    case 'diagram':
    case 'model-object':
      return '模型';
    case 'text':
      return '解析';
    default:
      return null;
  }
}

/** 没有视觉分类时，按学科倾向推断 */
function bySubject(subject: SubjectKey | null): BallBadge | null {
  if (!subject) return null;
  if (!SCIENCE.includes(subject)) return '解析'; // 文科：听声/文字解析，不画理科图
  // 数学偏图解（几何、函数图象）；物化生偏模型（受力、结构、过程）
  if (subject === 'math') return '图解';
  return '模型';
}

/**
 * 派生徽标文案。
 *
 * 优先级（从上到下，命中即返回）：
 * 1. 正在生成 → 「识别中」（此时用户在等，其他信息无意义）
 * 2. 主动模式没开 / 还没检测到题目 → 「图解」（中性文案）
 * 3. 视觉内容类型已知 → 按内容类型
 * 4. 知道学科 → 按学科倾向
 * 5. 兜底 → 「解析」
 *
 * 实机反馈：老师原话「主动模式不是在球上面搞一个【待命】然后老师点待命才出现图解，
 * 是点击整个球！」。现在**点整个球 = 主动模式 / 图解**（Ball.tsx 发 request-diagram），
 * 徽标只是「这个功能可用」的中性入口，不再是唯一入口，也不该写「待命」误导老师
 * 以为要先点它去「激活」。所以关闭 / 未检测到题目时统一显示中性的「图解」。
 */
export function ballBadgeLabel(input: BallBadgeInput): BallBadge {
  if (input.busy) return '识别中';
  if (!input.active) return '图解';
  if (!input.questionDetected) return '图解';
  return byContentKind(input.contentKind ?? null) ?? bySubject(input.subject) ?? '解析';
}
