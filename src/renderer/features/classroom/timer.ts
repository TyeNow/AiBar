/**
 * 球当计时器（B3 行为契约）—— 状态机 + 定时器托管。
 *
 * 契约要点（docs/V1.8-设计-接口与实现.md §4.4 B3，已冻结）：
 * 1. 剩余时间 = **目标时刻 − 当前时刻**（`remainingMs`），不是累减；到 0 后 clamp 到 0，绝不出现负数；
 * 2. 所有终止路径都必须清 interval：`start`（先清旧）/ `pause` / `stop` / 自然到 0 / `dispose`；
 * 3. `disposeTimer` 幂等（连调 3 次不抛）。
 *
 * 纯函数边界：本文件所有 `xxxTimerState` 都是纯函数，**不读时钟**——时间一律显式入参 `nowTs`。
 * 只有 `defaultTimerHost.now()`（store 调用侧）会读 `Date.now()`。
 * interval 的持有与清理收敛在 `createTimerRunner` 里，唯一出口是 `stop()`（幂等）。
 */

/** interval 句柄（DOM 语义下是 number；Node 下是 Timeout 对象，故对外只用不透明句柄类型） */
export type TimerHandle = number;

/** 计时器宿主：把「读时钟 / 起定时器 / 清定时器」三个副作用集中到一处，便于注入替身 */
export interface TimerHost {
  setInterval: (cb: () => void, ms: number) => TimerHandle;
  clearInterval: (handle: TimerHandle | null) => void;
  now: () => number;
}

/** 计时器状态（doc §4.4 的 `timer` 形状 + 一个 `endTs`） */
export interface TimerState {
  running: boolean;
  /** 本轮总时长（秒） */
  totalSec: number;
  /** 剩余秒数（展示用，向上取整） */
  leftSec: number;
  /** 计时任务名，如「随堂练习」 */
  label: string;
  /**
   * 目标时刻（ms 时间戳）。**「剩余 = endTs − now」的唯一真源**：
   * 累减实现会因主线程卡顿/后台节流而漂移，目标时刻不会。暂停/停止时为 null。
   */
  endTs: number | null;
  /** 归零时刻（自然到 0 时写入），未结束为 null */
  endedAt: number | null;
}

/** 空计时器（也是 `stopTimer` 的落点） */
export const EMPTY_TIMER: TimerState = {
  running: false,
  totalSec: 0,
  leftSec: 0,
  label: '',
  endTs: null,
  endedAt: null,
};

/** tick 间隔（ms） */
export const TICK_MS = 1000;

/**
 * 剩余毫秒 = 目标时刻 − 当前时刻，**clamp 到 0**。
 * `remainingMs(1000, 5000)` → `0`（不是 -4000）。endTs 为 null（已暂停/未开始）→ 0。
 */
export function remainingMs(endTs: number | null, nowTs: number): number {
  if (endTs === null || !Number.isFinite(endTs) || !Number.isFinite(nowTs)) return 0;
  return Math.max(0, endTs - nowTs);
}

/** 毫秒 → 展示秒（向上取整：还剩 0.4s 显示 1s；正好 0 显示 0） */
export function toLeftSec(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.ceil(ms / 1000);
}

/** 归一化总秒数：非法值/小数一律向下取整并 clamp 到 ≥0 */
export function normalizeTotalSec(totalSec: number): number {
  if (!Number.isFinite(totalSec) || totalSec <= 0) return 0;
  return Math.floor(totalSec);
}

/** 开始一轮：以「现在 + 总时长」为目标时刻。totalSec ≤ 0 时直接判为已结束 */
export function startTimerState(totalSec: number, label: string, nowTs: number): TimerState {
  const total = normalizeTotalSec(totalSec);
  if (total <= 0) {
    return { running: false, totalSec: 0, leftSec: 0, label: label ?? '', endTs: null, endedAt: nowTs };
  }
  return {
    running: true,
    totalSec: total,
    leftSec: total,
    label: label ?? '',
    endTs: nowTs + total * 1000,
    endedAt: null,
  };
}

/**
 * 一次 tick：重算剩余。未运行或已结束返回**原对象**（调用方据此判断「状态没变」）。
 * 自然到 0 时：`running=false` + `endedAt=nowTs`（是否清 interval 由调用方在看到 `running=false` 时处理）。
 */
export function tickTimerState(state: TimerState, nowTs: number): TimerState {
  if (!state.running || state.endTs === null) return state;
  const ms = remainingMs(state.endTs, nowTs);
  if (ms <= 0) {
    return { ...state, running: false, leftSec: 0, endTs: null, endedAt: nowTs };
  }
  const leftSec = toLeftSec(ms);
  if (leftSec === state.leftSec) return state;
  return { ...state, leftSec };
}

/**
 * 暂停：把剩余时间**冻结**到 `leftSec`，并丢弃目标时刻（endTs=null）。
 * 调用方**必须**同时清 interval——只置 `running=false` 而 interval 还在跑就是 B3 明令禁止的泄漏。
 */
export function pauseTimerState(state: TimerState, nowTs: number): TimerState {
  if (!state.running || state.endTs === null) return state;
  const leftSec = toLeftSec(remainingMs(state.endTs, nowTs));
  return { ...state, running: false, leftSec, endTs: null };
}

/** 继续：以「现在 + 冻结的剩余」重建目标时刻。剩余为 0 时直接判为已结束 */
export function resumeTimerState(state: TimerState, nowTs: number): TimerState {
  if (state.running) return state;
  if (state.leftSec <= 0) {
    return { ...state, running: false, leftSec: 0, endTs: null, endedAt: nowTs };
  }
  return { ...state, running: true, endTs: nowTs + state.leftSec * 1000 };
}

/** 停止：归零并清空（含 label），保证「重新 start 不残留上一轮」 */
export function stopTimerState(): TimerState {
  return { ...EMPTY_TIMER };
}

/** 计时器已自然归零（供 UI 判断是否提示） */
export function isTimerEnded(state: TimerState): boolean {
  return !state.running && state.endedAt !== null;
}

/** 定时器运行器：interval 的唯一持有者；`stop()` 幂等，可重复调用 */
export interface TimerRunner {
  /** 起 interval（**先清旧的**再起新的，杜绝两个 tick 并存） */
  start: () => void;
  /** 清 interval（幂等：handle 为 null 时直接返回） */
  stop: () => void;
  /** 当前句柄（null = 没有在跑的定时器，QA 可直接断言） */
  handle: () => TimerHandle | null;
  /** 是否正在 tick */
  ticking: () => boolean;
}

/**
 * 创建定时器运行器。
 * @param getHost 取宿主（间接一层，使宿主可在运行期被替换，如单测注入假时钟）
 * @param onTick 每秒回调（回调内若判定已归零，应调用 `stop()`）
 */
export function createTimerRunner(getHost: () => TimerHost, onTick: () => void): TimerRunner {
  let handle: TimerHandle | null = null;

  const stop = (): void => {
    if (handle === null) return;
    const h = handle;
    handle = null; // 先置空再清：即使 clear 抛错也不会残留句柄
    getHost().clearInterval(h);
  };

  return {
    start(): void {
      stop(); // 「先清旧再起新」——startTimer 重复调用不得留下两个 tick
      handle = getHost().setInterval(onTick, TICK_MS);
    },
    stop,
    handle: () => handle,
    ticking: () => handle !== null,
  };
}

/** 默认宿主：真实时钟 + 真实 interval（生产路径） */
export const defaultTimerHost: TimerHost = {
  setInterval: (cb, ms) => globalThis.setInterval(cb, ms) as TimerHandle,
  clearInterval: (handle) => {
    if (handle !== null) globalThis.clearInterval(handle as unknown as number);
  },
  now: () => Date.now(),
};
