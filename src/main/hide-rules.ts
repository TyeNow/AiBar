/**
 * hide-rules.ts —— N06「什么时候把球收起来」。
 *
 * ## 用户要的两条独立规则
 *
 * 1. **上课时自动隐藏球**（`hideRules.duringClass`）
 * 2. **指定程序运行时隐藏球**（`hideRules.programs`，按 exe 名或窗口标题包含匹配）
 *
 * 两条互相独立，任一命中即隐藏；同时命中时按「先满足先隐藏」记录日志，
 * 这样用户报「球不回来」时，我们能立刻说清是哪条规则还挂着。
 *
 * ## 为什么匹配逻辑要抽成纯函数
 *
 * 隐藏规则直接决定「老师看得见看不见球」，写错的后果是球消失且找不回来。
 * 而它依赖的输入（窗口列表、上课状态）都是外部快照，不适合在真机上反复试；
 * 纯函数可以用几十组构造输入一次测完，包括最容易出错的边界：
 * 空字符串（会命中一切）、只写 `notepad` 不写 `.exe`、大小写、标题里含 `|`。
 */
import type { WindowInfo } from './window-probe';

export type HideRuleKind = 'during-class' | 'program';

export interface HideDecision {
  hide: boolean;
  /** 命中的规则；未命中为 null */
  rule: HideRuleKind | null;
  /** 人话说明（进日志，也用于设置页的「立即测试」） */
  detail: string;
}

/**
 * 单条程序规则是否命中某个窗口。
 *
 * 匹配口径（两个都试，任一命中即算）：
 * - **进程名**：忽略大小写；用户写 `notepad` 或 `notepad.exe` 都认。
 * - **窗口标题**：忽略大小写的包含匹配（用户可能只知道「游戏」两个字）。
 *
 * 为什么空串必须被拒绝：`''.includes` 恒真，会让球在**任何窗口存在时都隐藏**——
 * 这是最典型的「设置错一个字，功能彻底坏掉」。清理在 `sanitizeHidePrograms` 已做，
 * 这里再挡一次，因为调用方可能不经过那个函数。
 */
export function matchProgramRule(rule: string, win: WindowInfo): boolean {
  const needle = rule.trim().toLowerCase();
  if (!needle) return false;
  const proc = win.process.toLowerCase();
  if (!proc) {
    // 拿不到进程名（权限不足/系统进程）时，只用标题兜底
    return win.title.toLowerCase().includes(needle);
  }
  // 用户可能带 .exe 也可能不带，两种都试
  const procBare = proc.endsWith('.exe') ? proc.slice(0, -4) : proc;
  const needleBare = needle.endsWith('.exe') ? needle.slice(0, -4) : needle;
  if (proc === needle || procBare === needleBare) return true;
  if (win.title.toLowerCase().includes(needle)) return true;
  return false;
}

/**
 * 在窗口列表里找第一条命中的程序规则。
 *
 * 只看**可见**窗口：最小化到托盘的程序不该把球藏起来（老师看不见它，凭什么藏球）。
 * 同时排除本应用自己的进程（否则加了 `aibar` 会让球永久消失）。
 */
export function findProgramHit(
  programs: readonly string[],
  windows: readonly WindowInfo[],
  selfPids: ReadonlySet<number> = new Set(),
): { rule: string; window: WindowInfo } | null {
  for (const rule of programs) {
    for (const w of windows) {
      if (!w.visible) continue;
      if (selfPids.has(w.pid)) continue;
      if (matchProgramRule(rule, w)) return { rule, window: w };
    }
  }
  return null;
}

export interface EvaluateInput {
  /** 规则开关与名单 */
  duringClass: boolean;
  programs: readonly string[];
  /** 当前是否在上课（由课表/主动模式给） */
  inClass: boolean;
  /**
   * 窗口快照。
   * `null` = 拿不到（探针没跑 / 还没出帧），此时**程序规则不可判定**，
   * 不能当成"没有命中"——否则探针慢一帧球就会闪一下。
   */
  windows: readonly WindowInfo[] | null;
  selfPids?: ReadonlySet<number>;
}

/**
 * 汇总判断：现在该不该把球藏起来。
 *
 * 优先级：上课规则优先于程序规则（它更稳定、更可解释）；
 * 程序规则拿不到窗口快照时**保持上一次判断**由调用方负责，这里只返回「不可判定」。
 */
export function evaluateHideRules(input: EvaluateInput): HideDecision {
  if (input.duringClass && input.inClass) {
    return { hide: true, rule: 'during-class', detail: '正在上课，按「上课时自动隐藏」收起' };
  }
  if (input.programs.length > 0) {
    if (input.windows === null) {
      return { hide: false, rule: null, detail: '窗口检测暂不可用，程序规则本轮跳过' };
    }
    const hit = findProgramHit(input.programs, input.windows, input.selfPids);
    if (hit) {
      return {
        hide: true,
        rule: 'program',
        detail: `命中程序规则「${hit.rule}」（${hit.window.process} ${hit.window.title}）`,
      };
    }
  }
  return { hide: false, rule: null, detail: '未命中任何隐藏规则' };
}

/**
 * 隐藏规则的服务外壳（只在主进程用）。
 *
 * ## 为什么要 5 秒才恢复
 *
 * 用户关掉记事本的瞬间，窗口会先变不可见再销毁，中间可能有几百毫秒的空档；
 * 一命中消失就立刻显示球，会看到球"闪一下"。所以恢复要延迟 + 需要连续两次判定都未命中。
 *
 * ## 为什么只恢复"自己藏起来的"球
 *
 * 老师可能自己点了「隐藏」（N03）。如果隐藏规则结束后无条件 `showBall()`，
 * 等于替他做了决定——他明明想让球保持隐藏，却被一个后台规则又拉了出来。
 * 只有一个来源能恢复：`hiddenByRules === true`（是我们藏的）。
 */
export class HideRuleService {
  private timer: NodeJS.Timeout | null = null;
  private hiddenByRules = false;
  /** 连续多少次判定「不该隐藏」（用于 5s 恢复确认） */
  private clearStreak = 0;
  private lastDetail = '';

  /** 每秒最多一次，探针快照本身是 1.5s 一帧，再密也没新数据 */
  private static readonly POLL_MS = 1000;
  /** 恢复前需要连续几次「未命中」 */
  private static readonly CLEAR_SAMPLES = 5;

  constructor(
    private readonly deps: {
      readSettings(): { hideRules?: { duringClass: boolean; programs: string[] } } | null;
      inClass(): boolean;
      windows(): { windows: readonly WindowInfo[]; at: number } | null;
      hideBall(): void;
      showBall(): void;
      log?(message: string): void;
    },
  ) {}

  /** 设置变化时调用：重启轮询并按新规则立刻判一次 */
  refresh(): void {
    const s = this.deps.readSettings();
    const rules = s?.hideRules;
    const enabled = Boolean(rules && (rules.duringClass || (rules.programs?.length ?? 0) > 0));
    if (!enabled) {
      this.stop();
      this.releaseIfHidden('规则已关闭');
      return;
    }
    if (!this.timer) {
      this.timer = setInterval(() => this.tick(), HideRuleService.POLL_MS);
    }
    this.tick();
  }

  start(): void {
    this.refresh();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** 供设置页「立即测试」用：返回当前判定，不改球的状态 */
  probeNow(): HideDecision {
    const s = this.deps.readSettings();
    const rules = s?.hideRules ?? { duringClass: false, programs: [] };
    return evaluateHideRules({
      duringClass: rules.duringClass === true,
      programs: rules.programs ?? [],
      inClass: this.deps.inClass(),
      windows: this.deps.windows()?.windows ?? null,
    });
  }

  private tick(): void {
    const s = this.deps.readSettings();
    const rules = s?.hideRules;
    if (!rules || (!rules.duringClass && (rules.programs?.length ?? 0) === 0)) {
      this.stop();
      return;
    }
    const d = evaluateHideRules({
      duringClass: rules.duringClass === true,
      programs: rules.programs ?? [],
      inClass: this.deps.inClass(),
      windows: this.deps.windows()?.windows ?? null,
    });
    if (d.detail !== this.lastDetail) {
      this.lastDetail = d.detail;
      this.deps.log?.(`[hide-rules] ${d.detail}`);
    }
    if (d.hide) {
      this.clearStreak = 0;
      if (!this.hiddenByRules) {
        this.hiddenByRules = true;
        this.deps.hideBall();
        this.deps.log?.(`[hide-rules] 已隐藏球：${d.detail}`);
      }
      return;
    }
    // 不该隐藏：连续 CLEAR_SAMPLES 次才恢复，避免窗口销毁的瞬时空档造成闪烁
    if (!this.hiddenByRules) return;
    // 窗口快照不可用时不计数（那不代表"没命中"，代表"这一轮没数据"）
    if (d.detail.includes('暂不可用')) {
      this.clearStreak = 0;
      return;
    }
    this.clearStreak += 1;
    if (this.clearStreak >= HideRuleService.CLEAR_SAMPLES) {
      this.releaseIfHidden('规则已解除');
    }
  }

  private releaseIfHidden(reason: string): void {
    if (!this.hiddenByRules) return;
    this.hiddenByRules = false;
    this.clearStreak = 0;
    this.deps.showBall();
    this.deps.log?.(`[hide-rules] 已恢复球：${reason}`);
  }
}
