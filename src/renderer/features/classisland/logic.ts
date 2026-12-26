/**
 * ClassIsland（classisland）设置分组的纯逻辑（渲染层测试补强）。
 *
 * 覆盖三处最容易悄悄坏掉的判断：
 * ① 连接状态文案：没连上 ClassIsland、但用户手动指定了状态时要说清楚是哪来的
 *    （否则「未连接」下面却触发了主动模式，用户会以为出 bug）；
 * ② 主动模式状态卡：运行中 / 待命 / 未开启 / 读取中 四态与对应的人话说明；
 * ③ 课表导入：探测卡的状态徽标、覆盖保护（整体替换前先问一句）、导入回执文案。
 *
 * 纪律：本文件只 import 类型，不碰 window / store / DOM。
 */
import type {
  ActiveModeState,
  ClassIslandDetectResult,
  ClassIslandImportResult,
  ClassIslandPhase,
  ClassIslandStatus,
  ScheduleLesson,
} from '../../../shared/types';
/**
 * V1.8.7：探测结论的判定口径在 shared 层，主进程与渲染层共用同一份
 * （避免「主进程说没事、渲染层在弹窗」的口径撕裂）。
 */
import { classifyClassIslandDetect } from '../../../shared/active-mode-detect';
import type { ActiveModeDetectOutcome } from '../../../shared/active-mode-detect';

/** classisland 相位的人话标签 */
export const PHASE_LABEL: Record<ClassIslandPhase, string> = {
  disconnected: '未连接',
  'on-class': '上课',
  breaking: '课间',
  'after-school': '放学',
};

/** 相位 → 人话标签 */
export function phaseLabel(phase: ClassIslandPhase): string {
  return PHASE_LABEL[phase];
}

/**
 * 连接状态那一行的文案。
 *
 * - 连上了 → 「已连接 · 上课」/「已连接 · 课间」/「已连接 · 放学」；
 * - 没连上但用户手动指定了相位 → 「未连接 · 手动：上课」（说清楚是哪来的）；
 * - 没连上且相位也是 disconnected → 「未连接」；
 * - 还没读到状态（null） → 「…」。
 */
export function classIslandStatusText(status: ClassIslandStatus | null): string {
  if (!status) return '…';
  if (status.presence) return `已连接 · ${phaseLabel(status.phase)}`;
  if (status.phase !== 'disconnected') return `未连接 · 手动：${phaseLabel(status.phase)}`;
  return '未连接';
}

/** 主动模式状态卡的四种状态 */
export type ActiveModeCardState = 'on' | 'standby' | 'off' | 'loading';

/** 主动模式状态卡：态点状态 + 徽标 + 一句话说明 */
export interface ActiveModeCard {
  state: ActiveModeCardState;
  pill: string;
  detail: string;
}

/**
 * 主动模式状态卡。
 *
 * - 没读到状态 → 「读取中」；
 * - 主进程说正在主动介入 → 「运行中」，说明用主进程给的原因；
 * - 没在介入但开关是开的 → 「待命」（等上课状态或触发条件满足）；
 * - 开关也是关的 → 「未开启」。
 */
export function activeModeCard(
  status: ActiveModeState | null,
  activeModeEnabled: boolean,
): ActiveModeCard {
  const state: ActiveModeCardState = !status
    ? 'loading'
    : status.active
      ? 'on'
      : activeModeEnabled
        ? 'standby'
        : 'off';
  const pill =
    state === 'on' ? '运行中' : state === 'standby' ? '待命' : state === 'off' ? '未开启' : '读取中';
  const detail =
    state === 'on'
      ? status?.reason || '正在主动介入'
      : state === 'standby'
        ? status?.reason || '已待命：等上课状态或触发条件满足后自动介入'
        : state === 'off'
          ? '未开启：打开下方「主动模式」开关后才会介入'
          : '正在读取运行状态…';
  return { state, pill, detail };
}

/** 探测卡的视图状态机（与组件里的 DetectView 一一对应） */
export type DetectView =
  | { phase: 'loading' }
  | { phase: 'done'; r: ClassIslandDetectResult }
  | { phase: 'error'; msg: string };

/** 探测卡的视觉状态 */
export type DetectCardState = 'loading' | 'ok' | 'warn' | 'off';

/** 探测卡结论：状态 + 徽标文案 + 探测结果（未完成时为 null） */
export interface DetectCardSummary {
  state: DetectCardState;
  pill: string;
  /** 探测结果本身（只有 done 阶段有） */
  result: ClassIslandDetectResult | null;
  /** 是否读到了可用的课表 */
  usable: boolean;
  /** 是否找到了 ClassIsland */
  found: boolean;
}

/**
 * 探测卡状态：
 * - 还在读 → 「检测中」；
 * - 读到了课表 → 「已找到」；
 * - 找到了但读不出课表 → 「读不出课表」；
 * - 什么都没找到（含探测报错） → 「未找到」。
 */
export function detectCardSummary(view: DetectView): DetectCardSummary {
  const r = view.phase === 'done' ? view.r : null;
  const found = !!r?.found;
  const usable = !!r?.feasible && (r?.lessons.length ?? 0) > 0;
  const state: DetectCardState =
    view.phase === 'loading' ? 'loading' : usable ? 'ok' : found ? 'warn' : 'off';
  const pill =
    state === 'loading' ? '检测中' : state === 'ok' ? '已找到' : state === 'warn' ? '读不出课表' : '未找到';
  return { state, pill, result: r, usable, found };
}

/**
 * 导入前是否需要先问一句。
 *
 * 导入是「整体替换 schedule.lessons」语义——老师若已经手录过课表，
 * 直接点导入会把手录内容静默冲掉，所以先确认。
 * 判定用 lesson id 集合比对：同一份 ClassIsland 数据重复导入时 id 完全一致，
 * 此时不必打扰老师。
 */
export function needsImportConfirm(currentIds: string[], incomingIds: string[]): boolean {
  const identical =
    currentIds.length === incomingIds.length && currentIds.every((id) => incomingIds.includes(id));
  return currentIds.length > 0 && !identical;
}

/**
 * 导入成功的回执文案。
 *
 * 周末 / 节假日导入后今日通常无课，明确告诉老师课表已就位，免得他以为没导进来。
 * weekday：0=周日 … 6=周六（与 ScheduleLesson.weekday 约定一致）。
 */
export function importReceiptText(res: ClassIslandImportResult, weekday: number): string {
  const total = res.lessons.length;
  const todayCount = res.lessons.filter((l) => l.weekday === -1 || l.weekday === weekday).length;
  return todayCount > 0
    ? `已导入 ${total} 节，今日有 ${todayCount} 节，下面「今日课表」已刷新。`
    : `今日无课，课表已导入 ${total} 节。`;
}

/** 导入失败时的回执文案（主进程给的人话原因优先） */
export function importFailureText(reason: string): string {
  return reason || '导入失败';
}

/** 当前课表里已经录了几节（用于导入确认提示里的数字） */
export function lessonIds(lessons: ScheduleLesson[]): string[] {
  return lessons.map((l) => l.id);
}

/* ============================================================ */
/* 开启主动模式前的 ClassIsland 探测（V1.8.7 产品裁决）            */
/* ============================================================ */

/**
 * 探测口径收敛在 shared/active-mode-detect.ts：主进程 `probeForEnable()`
 * 与这里用的是同一份判定，不会出现「主进程说没事、渲染层在弹窗」。
 */
export { classifyClassIslandDetect, probeFailureOutcome } from '../../../shared/active-mode-detect';
export type {
  ActiveModeDetectOutcome,
  ActiveModeDetectVerdict,
} from '../../../shared/active-mode-detect';

/**
 * 把 IPC 探测结果翻译成「这一次开主动模式行不行」。
 *
 * 渲染层触发探测走的是**既有通道** `CLASSISLAND_DETECT`
 * （`window.aibar.classisland.detect()`，preload 已暴露，主进程内部执行
 * `detectClassIsland()`），所以不需要新增 IPC 通道、也不动 shared/types.ts。
 */
export function activeModeDetectOutcome(
  r: ClassIslandDetectResult | null | undefined,
): ActiveModeDetectOutcome {
  return classifyClassIslandDetect(r);
}

/**
 * 开主动模式时是否要弹提示。
 *
 * 刻意做成**无记忆**的纯函数：产品裁决是「每次开都弹，不做只弹一次的记忆」——
 * 老师可能上一节课没装、这一节装好了，也可能反过来；
 * 每次开都如实告诉一次当前探测结论，比记着「弹过了」更符合老师的心智。
 * 因此这里不看任何历史状态，只看本次探测结论。
 */
export function shouldNotifyOnEnable(outcome: ActiveModeDetectOutcome): boolean {
  return !outcome.ok;
}

/** 探测失败弹窗的全部文案（渲染层唯一文案来源，便于单测） */
export interface ActiveModeDetectNotice {
  /** 标题 */
  title: string;
  /** ① 探测结论（没检测到 / 检测到了但读不到数据，两种情况文案分开） */
  lead: string;
  /** 探测侧给的具体原因（如「没在常见位置找到课表数据」），可为空 */
  reason: string;
  /** ② 为什么这件事重要 */
  why: string;
  /** ③ 下一步怎么办 */
  steps: string[];
  /** 关闭按钮文案 */
  confirmText: string;
  /** 视觉强调：'warn'=没检测到，'danger'=读不到数据（更值得警惕） */
  tone: 'warn' | 'danger';
}

/** 探测失败弹窗的文案（按结论形态分开） */
export function activeModeDetectNotice(outcome: ActiveModeDetectOutcome): ActiveModeDetectNotice {
  if (outcome.foundButUnusable) {
    return {
      title: '读不到 ClassIsland 的数据',
      lead: '本机找到了 ClassIsland，但 AiBAR 读不到它的课表数据。',
      reason: outcome.reason,
      why: '主动模式的课表与科目状态依赖 ClassIsland；没有 ClassIsland 时，仍可按希沃白板、PPT 或视频展台检测独立触发。',
      steps: [
        '打开 ClassIsland，在设置里确认「课表 / 数据导出」是开着的',
        '把 ClassIsland 更新到较新的版本（太老的版本不导出数据）',
        '装在非常规目录的话：在下面「ClassIsland 目录」里直接指过去，会自动读取',
      ],
      confirmText: '知道了',
      tone: 'danger',
    };
  }

  return {
    title: '没有检测到 ClassIsland',
    lead: 'AiBAR 在本机的常见位置没有找到 ClassIsland。',
    reason: outcome.reason,
    why: '主动模式的课表与科目状态依赖 ClassIsland；没有 ClassIsland 时，仍可按希沃白板、PPT 或视频展台检测独立触发。',
    steps: [
      '去装一个 ClassIsland，装好后回到这里重新打开这个开关',
      '已经装了的话：先把 ClassIsland 打开，让它跑起来',
      '装在非常规目录的话：在下面「ClassIsland 目录」里直接指过去，会自动读取',
    ],
    confirmText: '知道了',
    tone: 'warn',
  };
}

