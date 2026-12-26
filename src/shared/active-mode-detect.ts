/**
 * 开启主动模式前的 ClassIsland 探测结论（V1.8.7）。
 *
 * 为什么单独成文件：
 * 主进程（`src/main/active-mode.ts` 的 `probeForEnable()`）与渲染层
 * （`src/renderer/features/classisland/logic.ts`）要对**同一份**
 * `ClassIslandDetectResult` 下同一个结论。口径写两份，迟早会出现
 * 「主进程认为没事、渲染层却在弹窗」的撕裂，所以收敛到这一处。
 *
 * 口径（产品裁决，逐条对应）：
 * - 拿到可用数据（found + feasible + 至少一节课） → ok，静默启用，不弹任何东西；
 * - 完全没检测到 → not-found，弹窗；
 * - 检测到了但拿不到数据（没开导出 / 版本太老 / 配置文件读不到） →
 *   found-but-unusable，**按失败处理**，一样弹窗（文案与 not-found 分开）。
 *
 * 纪律：纯函数，只 import 类型；不碰 electron / DOM / fs，可在纯 Node 下单测。
 */
import type { ClassIslandDetectResult } from './types';

/** 探测结论的三种形态 */
export type ActiveModeDetectVerdict =
  /** 拿到了可用数据 → 正常启用，静默 */
  | 'ok'
  /** 完全没检测到 → 弹窗 */
  | 'not-found'
  /** 检测到了但读不到数据 → 也算失败，弹窗（文案与 not-found 分开） */
  | 'found-but-unusable';

/** 一次探测的结论（也是「打开主动模式」这个动作的返回对象） */
export interface ActiveModeDetectOutcome {
  /** 探测通过：可以正常启用主动模式 */
  ok: boolean;
  /** 结论形态 */
  verdict: ActiveModeDetectVerdict;
  /** 找到了 ClassIsland，但读不到可用数据（此时 ok 必为 false） */
  foundButUnusable: boolean;
  /** 人话原因：探测侧给的优先，缺失时给兜底文案 */
  reason: string;
}

/** 兜底文案（探测侧没给 reason 时用；两种失败态分开，对应产品要求①） */
export const ACTIVE_MODE_DETECT_FALLBACK_REASON: Record<
  Exclude<ActiveModeDetectVerdict, 'ok'>,
  string
> = {
  'not-found': '没有在本机检测到 ClassIsland。',
  'found-but-unusable':
    '检测到了 ClassIsland，但读不到它的课表数据——可能是课表导出没开、版本太老，或者配置文件读不到。',
};

/**
 * 取人话原因：探测侧给的优先，缺失 / 非字符串 / 空白时回落到兜底文案。
 */
function normalizeReason(
  raw: unknown,
  verdict: Exclude<ActiveModeDetectVerdict, 'ok'>,
): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text || ACTIVE_MODE_DETECT_FALLBACK_REASON[verdict];
}

/**
 * 把探测结果翻译成「能不能启用主动模式」的结论。
 *
 * 判定顺序即口径，不要调换：
 * 1. 先看有没有**可用数据**——`found && feasible && 至少一节课` 才算过；
 * 2. 过不了但 `found === true` → 找到进程 / 目录却读不出数据，按失败算；
 * 3. 其余（含 null / 脏数据 / 探测抛错） → 没检测到。
 *
 * 入参容错：null / undefined / 字段缺失一律按「没检测到」处理——
 * 探测链路自身出问题时，最坏退化成「如实告诉老师没检测到」，
 * 而不是假装一切正常让老师对着一个不会反应的开关发呆。
 */
export function classifyClassIslandDetect(
  r: ClassIslandDetectResult | null | undefined,
): ActiveModeDetectOutcome {
  if (!r || typeof r !== 'object') {
    return {
      ok: false,
      verdict: 'not-found',
      foundButUnusable: false,
      reason: ACTIVE_MODE_DETECT_FALLBACK_REASON['not-found'],
    };
  }

  const lessons = Array.isArray(r.lessons) ? r.lessons : [];
  const usable = r.found === true && r.feasible === true && lessons.length > 0;

  if (usable) {
    const text = typeof r.reason === 'string' ? r.reason.trim() : '';
    return {
      ok: true,
      verdict: 'ok',
      foundButUnusable: false,
      reason: text || '已检测到 ClassIsland，主动模式已启用。',
    };
  }

  if (r.found === true) {
    return {
      ok: false,
      verdict: 'found-but-unusable',
      foundButUnusable: true,
      reason: normalizeReason(r.reason, 'found-but-unusable'),
    };
  }

  return {
    ok: false,
    verdict: 'not-found',
    foundButUnusable: false,
    reason: normalizeReason(r.reason, 'not-found'),
  };
}

/**
 * 探测链路自身抛异常时的结论。
 *
 * 与「没检测到」分开只是为了日志可追；对老师而言结论一致：探测没走通 → 弹窗。
 */
export function probeFailureOutcome(err: unknown): ActiveModeDetectOutcome {
  const msg = err instanceof Error ? err.message : String(err ?? '未知错误');
  return {
    ok: false,
    verdict: 'not-found',
    foundButUnusable: false,
    reason: `探测 ClassIsland 时出错：${msg}`,
  };
}
