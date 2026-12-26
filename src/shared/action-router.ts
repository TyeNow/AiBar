/**
 * action-router.ts —— N08：**科目不再是动作的决定因素**。
 *
 * ## 为什么要有这个文件
 *
 * 旧实现的口径是「什么科目 → 什么动作」（物理就出模型、语文就改写 PPT），
 * 结果同一屏题换了个科目就跳到完全不同的动作，老师看到的是「这软件怎么忽左忽右」。
 * 现在的口径只有一条：**动作由屏幕上是什么内容（screenKind）+ 本节是否被授权决定**；
 * 科目最多在「同一内容有多种表达」时挑一种更合适的表达，绝不单独改变动作类别。
 *
 * ## 科目允许影响的两件事（写死在这里，防止后人又拿去当分支条件）
 *
 * 1. **表达偏好**：同一幅图，物理偏受力/实验（模型），数学偏几何（图解），
 *    化学偏分子结构、生物偏过程（模型），文史地偏结构图/时间轴（图解）。
 *    这只是在 `figure` 这一类里挑表达，**类不变**（永远是图形态动作）。
 * 2. **生成提示词里的术语表**（"让学生看受力分析" vs "让学生看函数图像"）——
 *    那属于下游提示词拼装，不在本文件的路由判断里。
 *
 * 因此：`screenKind === 'text'` 的物理题**永远**是摘要，不会因为"物理"变成模型；
 * 数学的 `question-with-answer` 在没开改写档位时也**永远**不是 `rewrite-ppt`。
 *
 * ## 纯函数
 *
 * 不读时钟、不读 IPC、不碰 store：入参全给齐，出参只有 `action/confidence/reasons`。
 * 这样才能在 Node 里穷举九科 × 六种内容形态 × 授权组合，把「跨类跳变」钉死在测试里。
 */
import type { PptRewriteLevel, SubjectKey } from './types';

/** 屏幕上这一屏是什么（视觉识别给的结果，路由只认这六类 + unknown） */
export type ScreenKind =
  | 'question-with-answer'
  | 'question-only'
  | 'figure'
  | 'text'
  | 'table'
  | 'experiment'
  | 'unknown';

/** 是被什么触发的（检测源，决定取图方式，而不是决定动作） */
export type RouteTrigger = 'ppt-slideshow' | 'seewo-courseware' | 'seewo-visualizer';

/** 本节的写入授权状态：none=没授权，readonly=只读（可看不可改），rewrite=允许改写 */
export type ConsentState = 'none' | 'readonly' | 'rewrite';

export type Action = 'rewrite-ppt' | 'diagram' | 'model' | 'summary' | 'none';

export interface RouteInput {
  screenKind: ScreenKind;
  /** 仅作表达偏好加权（见文件头），不单独决定动作 */
  subject?: SubjectKey | null;
  trigger: RouteTrigger;
  /** 屏幕上是否**定位到了可改写的目标块**（例如还没讲到的答案区） */
  hasRewriteTarget: boolean;
  rewriteLevel: PptRewriteLevel;
  inClass: boolean;
  consent: ConsentState;
  /** 视觉识别置信度 0..1 */
  confidence: number;
}

export interface RouteResult {
  action: Action;
  confidence: number;
  /** 人话理由（要能直接展示给老师看，不写内部枚举名） */
  reasons: string[];
}

/** 低于这个置信度一律先给摘要（宁可少做，不要乱改） */
export const LOW_CONFIDENCE = 0.6;

/** 触发源的人话名字（理由里用，避免把 'ppt-slideshow' 这种内部值甩给老师） */
const TRIGGER_TEXT: Record<RouteTrigger, string> = {
  'ppt-slideshow': 'PPT 放映',
  'seewo-courseware': '希沃课件',
  'seewo-visualizer': '视频展台',
};

/**
 * 档位的人话名字（Valpha-fix7：0–5 档）。
 *
 * 为什么要单独一张表而不是复用主进程的 `rewriteLevelLabel`：
 * `shared/**` 不该 import `main/**`（后者带 Electron 依赖），
 * 而路由是纯函数、要能被 Node 单测直接 require。两张表的一致性由
 * `tests/fix7-rewrite-tiers.test.mjs` 逐档比对钉住。
 */
const LEVEL_TEXT: Record<PptRewriteLevel, string> = {
  0: '不改',
  1: '1 档 · 极轻',
  2: '2 档 · 较轻',
  3: '3 档 · 标准',
  4: '4 档 · 较大',
  5: '5 档 · 最大',
};

/** 档位是否允许改写（0 = 不改，其余都允许） */
function levelAllowsRewrite(level: PptRewriteLevel | null | undefined): boolean {
  if (level === null || level === undefined) return false;
  return level > 0;
}

/**
 * 本科目对「图」的表达偏好。
 *
 * 注意语义：返回的是**图形态动作内部**的表达选择，不是动作类别本身。
 * 没有科目 / 未知科目时返回 `model`——与「figure → 模型」的默认口径一致。
 */
function figureExpression(subject: SubjectKey | null | undefined): {
  action: Extract<Action, 'diagram' | 'model'>;
  why: string;
} {
  switch (subject) {
    case 'math':
      return { action: 'diagram', why: '数学优先用几何/函数图像表达' };
    case 'physics':
      return { action: 'model', why: '物理优先用受力与实验模型表达' };
    case 'chemistry':
      return { action: 'model', why: '化学优先用分子与结构模型表达' };
    case 'biology':
      return { action: 'model', why: '生物优先用过程与结构模型表达' };
    case 'chinese':
    case 'english':
    case 'politics':
    case 'history':
    case 'geography':
      return { action: 'diagram', why: '这类科目优先用结构图/时间轴/地图表达' };
    default:
      return { action: 'model', why: '未指定科目，按通用模型演示' };
  }
}

/**
 * 路由主函数：**命中即返回**，顺序即优先级（改顺序等于改产品口径，测试会拦）。
 *
 * ① 不在上课时段 → 什么都不做
 * ② 内容不确定 / 置信度不足 → 先给摘要
 * ③ 有改写目标 + 档位非 off + 本节已授权 → 改写 PPT
 * ④ 图 / 实验 → 模型（图按科目挑表达，见 figureExpression）
 * ⑤ 只有题干没有答案 → 由内容特征（置信度 + 触发源）决定图解或模型
 * ⑥ 纯文字 / 表格 → 摘要
 * ⑦ 兜底 → 摘要
 */
export function routeAction(input: RouteInput): RouteResult {
  const confidence = Number.isFinite(input.confidence)
    ? Math.min(1, Math.max(0, input.confidence))
    : 0;
  const triggerText = TRIGGER_TEXT[input.trigger] ?? '未知来源';

  // ① 不在上课时段：主动模式本来就不该动，别用「内容是题」把这条压过去
  if (!input.inClass) {
    return {
      action: 'none',
      confidence,
      reasons: ['未在上课时段：主动模式只在上课中出手'],
    };
  }

  // ② 看不清就别猜：unknown 或置信度不足，一律先给摘要（摘要不改任何文件，代价最低）
  if (input.screenKind === 'unknown' || confidence < LOW_CONFIDENCE) {
    return {
      action: 'summary',
      confidence,
      reasons: [
        input.screenKind === 'unknown'
          ? '没认出这一屏是什么内容，先给摘要'
          : `识别置信度只有 ${confidence.toFixed(2)}，低于 ${LOW_CONFIDENCE}，先给摘要`,
      ],
    };
  }

  // ③ 改写：三个条件缺一不可——定位到目标块、档位不是「不改」、本节课已授权
  if (input.hasRewriteTarget && levelAllowsRewrite(input.rewriteLevel) && input.consent === 'rewrite') {
    return {
      action: 'rewrite-ppt',
      confidence,
      reasons: [
        '定位到可改写的答案块',
        `本节课件档位是「${LEVEL_TEXT[input.rewriteLevel as PptRewriteLevel]}」`,
        '本节课已授权改写（写盘前仍会逐次弹窗确认）',
      ],
    };
  }

  // ④ 图 / 实验：类别由内容决定；科目只在「图」这一档里挑表达（见文件头两条口径）
  if (input.screenKind === 'figure' || input.screenKind === 'experiment') {
    if (input.screenKind === 'experiment') {
      return {
        action: 'model',
        confidence,
        reasons: [`${triggerText} 上识别到实验演示，出可交互模型最贴切`],
      };
    }
    const expr = figureExpression(input.subject);
    return {
      action: expr.action,
      confidence,
      reasons: [`识别到图形内容（${triggerText}），${expr.why}`],
    };
  }

  // ⑤ 只有题干没有答案：看**内容特征**（置信度 + 触发源），不看科目
  if (input.screenKind === 'question-only') {
    if (input.trigger === 'seewo-visualizer') {
      return {
        action: 'model',
        confidence,
        reasons: [`${triggerText} 拍的是实物，只有题干时改做模型/实验演示更稳`],
      };
    }
    if (input.trigger === 'ppt-slideshow' && confidence >= 0.85) {
      return {
        action: 'diagram',
        confidence,
        reasons: [
          `只有题干没有答案，${triggerText} 可整屏取图`,
          `题干结构清晰（置信度 ${confidence.toFixed(2)}），出图解最省事`,
        ],
      };
    }
    return {
      action: 'model',
      confidence,
      reasons: [
        `只有题干没有答案，且识别置信度 ${confidence.toFixed(2)} 不足以画准图解`,
        '先出模型/演示，避免画错误导学生',
      ],
    };
  }

  // ⑥ 纯文字 / 表格：摘要足够，生成成本最低、也最不容易出错
  if (input.screenKind === 'text' || input.screenKind === 'table') {
    return {
      action: 'summary',
      confidence,
      reasons: [
        input.screenKind === 'table'
          ? '识别到表格，先给要点摘要（表格里的数据不适合直接改成图）'
          : '识别到成段文字，先给摘要',
      ],
    };
  }

  // ⑦ 兜底：题目已完整（有答案）但改写三条件没凑齐 —— 说清是哪一条没满足，落到摘要
  const blocked = !input.hasRewriteTarget
    ? '没定位到可改写的答案块'
    : !levelAllowsRewrite(input.rewriteLevel)
      ? '本节课件档位是「不改」'
      : input.consent !== 'rewrite'
        ? '本节没有改写授权'
        : '当前内容不适合改写';
  return {
    action: 'summary',
    confidence,
    reasons: [`${blocked}，先给摘要（图解与摘要不受档位影响）`],
  };
}
