/**
 * active-action.ts —— N08 接线层：把**运行时真实状态**翻译成 action-router 的输入。
 *
 * ## 为什么单独一层
 *
 * `action-router.ts` 是纯函数，入参要求 `screenKind / confidence / hasRewriteTarget /
 * consent` 这些「屏幕内容识别结果」。而当前工程**没有视觉内容分类器**：
 * `DetectorService` 只提供「PPT 是否在放映 / 希沃白板 / 视频展台」和探针是否可用，
 * `ActiveModeService` 提供「上课相位 / 科目 / 触发源 / 是否检测到题目」。
 *
 * 上一轮的失败正是停在这里：路由写好了、12 组测试全绿，但没有任何生产代码调用它，
 * 因为「凑不齐入参」就干脆没接。这一层的职责就是：**不造假定入参**，
 * 只用拿得到的信号，把拿不到的部分诚实地标成低置信度，让路由走保守分支（先给摘要）。
 *
 * ## 诚实口径（写死在这里，防止后人又拍脑袋填 0.9）
 *
 * - 拿不到 `screenKind` → `unknown` + `confidence = 0`，路由必然返回 `summary`；
 * - `questionDetected` 只能说明「屏幕上有题」，不能说明是纯文字还是几何图，
 *   因此只能推到 `question-only`，且置信度封顶 0.75（不足 0.85 不会贸然出图解）；
 * - `hasRewriteTarget` 只有真正跑过 PPT 结构解析才知道，没跑过一律 `false`，
 *   绝不猜「大概有答案」——那会让路由输出 `rewrite-ppt`，动到老师的课件；
 * - `consent` 只在拿到明确的 `rewrite` 判定且档位非 off 时才放行改写。
 *
 * ## 可见性
 *
 * `buildActiveAction()` 返回的 `reasons` 是人话，调用方必须把它写进日志与诊断面板，
 * 让老师能回答「为什么这一下给的是摘要而不是图解」。
 */
import { routeAction, type RouteInput, type RouteResult, type ScreenKind, type RouteTrigger, type ConsentState } from './action-router';
import type { PptRewriteLevel, SubjectKey } from './types';

/** 把 IPC 层能拿到的状态摊平，避免这层反向依赖 electron / main 服务 */
export interface ActiveActionSeed {
  inClass: boolean;
  subject: SubjectKey | null;
  /** 主动模式检测到的触发源（'always' 视为无具体来源） */
  trigger: string | null;
  /** 视觉检测「屏幕上有题」；只用于推断 question-only，不冒充内容分类 */
  questionDetected: boolean;
  /** 本节课件档位；未配置按 off 处理 */
  rewriteLevel: PptRewriteLevel | null | undefined;
  /** 本节课授权判定；未取得按 none 处理 */
  consent: ConsentState | null | undefined;
  /** 是否真的跑过 PPT 结构解析并定位到答案块（没跑过必须传 false） */
  hasRewriteTarget: boolean;
  /**
   * 外部视觉分类器给出的内容类型与置信度。
   * 当前生产链路没有这个能力，缺省即「没有」；未来接上 OCR/视觉模型时从这里注入，
   * 不需要改路由与调用点。
   */
  screenKind?: ScreenKind;
  confidence?: number;
}

/** 检测源 → 路由触发源。认不出的按 PPT 放映兜底（最常见的课堂场景） */
function toRouteTrigger(trigger: string | null): RouteTrigger {
  switch (trigger) {
    case 'seewo-whiteboard':
      return 'seewo-courseware';
    case 'seewo-visualizer':
      return 'seewo-visualizer';
    case 'ppt':
    case 'always':
    default:
      return 'ppt-slideshow';
  }
}

/**
 * 由运行时状态构造 RouteInput。**纯函数**，可直接穷举单测。
 *
 * 置信度口径：
 * - 有外部分类器 → 用它给的 confidence（夹到 0..1）；
 * - 只有「检测到题目」→ 0.75（不足以自动出图解，但足以继续走图形类判断）；
 * - 什么都没有 → 0，配合 unknown 让路由落到最保守的摘要。
 */
export function toRouteInput(seed: ActiveActionSeed): RouteInput {
  const classified = typeof seed.screenKind === 'string' && seed.screenKind.length > 0;
  // hasRewriteTarget=true 只可能来自「真的跑过 PPT 结构解析并定位到答案块」。
  // 这是确定性的结构事实，不是视觉猜测，所以可以据此推 question-with-answer，
  // 并给满分置信度——否则路由会先命中 unknown → summary，把本该改写的场景吞掉。
  const structurallyKnown = seed.hasRewriteTarget === true;
  const screenKind: ScreenKind = classified
    ? (seed.screenKind as ScreenKind)
    : structurallyKnown
      ? 'question-with-answer'
      : seed.questionDetected
        ? 'question-only'
        : 'unknown';
  const confidence = classified
    ? Math.min(1, Math.max(0, Number.isFinite(seed.confidence) ? (seed.confidence as number) : 0))
    : structurallyKnown
      ? 0.95
      : seed.questionDetected
        ? 0.75
        : 0;
  return {
    screenKind,
    subject: seed.subject,
    trigger: toRouteTrigger(seed.trigger),
    // 没跑过结构解析就绝不声称有答案块：这是「不误改课件」的硬约束
    hasRewriteTarget: seed.hasRewriteTarget === true,
    // Valpha-fix7：档位是 0–5，缺省 0 = 不改（`?? 0` 而不是 `?? 'off'`）
    rewriteLevel: seed.rewriteLevel ?? 0,
    inClass: seed.inClass,
    consent: seed.consent ?? 'none',
    confidence,
  };
}

/** 构造输入并立即路由，返回动作 + 人话理由 */
export function buildActiveAction(seed: ActiveActionSeed): { input: RouteInput; result: RouteResult } {
  const input = toRouteInput(seed);
  return { input, result: routeAction(input) };
}
