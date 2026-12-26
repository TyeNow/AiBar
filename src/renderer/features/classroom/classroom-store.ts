/**
 * 课堂纪律三件套 store（V1.8 T11 逻辑层）。
 *
 * - 点名册（B1）：`setActiveRoster` 必须清 `calledIds`；`saveRoster` **不动** `calledIds`。
 * - 计时器（B3）：剩余 = 目标时刻 − 当前时刻；**所有终止路径都清 interval**；`disposeTimer` 幂等。
 * - 抢答（B2）：只在 running 时收人；同名只算第一次；stop 保留成绩。
 *
 * 纪律：本文件是唯一读时钟（`host.now()`）/ 起 interval 的地方；`pick-random.ts` / `timer.ts` / `drill.ts`
 * 全部是纯函数，时间显式入参。落盘的只有点名册（经 IPC），纪律运行时状态**不落盘**（只在内存）。
 *
 * 两个注入口（生产不需要调用，供单测与后续契约接线使用）：
 * - `setRosterGateway()`：点名册持久化通道；缺省自动取 `window.aibar.roster`（取不到就是「只读内存态」，不抛）。
 * - `setTimerHost()`：时钟 / interval 宿主；缺省真实时钟。
 */
import { create } from 'zustand';
import type { ClassRoster, Student } from './types';
import type { DrillState } from './drill';
import {
  EMPTY_DRILL,
  buzzState,
  resetDrillState,
  startDrillState,
  stopDrillState,
} from './drill';
import { candidateStudents, pickRandomStudent } from './pick-random';
import {
  EMPTY_TIMER,
  createTimerRunner,
  defaultTimerHost,
  isTimerEnded,
  pauseTimerState,
  resumeTimerState,
  startTimerState,
  stopTimerState,
  tickTimerState,
  type TimerHandle,
  type TimerHost,
  type TimerRunner,
  type TimerState,
} from './timer';

/** 点名册持久化通道（T10 的 `window.aibar.roster` 形状） */
export interface RosterGateway {
  list: () => Promise<ClassRoster[]>;
  save: (roster: ClassRoster) => Promise<ClassRoster>;
  remove: (id: string) => Promise<void>;
  onChange?: (cb: (rosters: ClassRoster[]) => void) => (() => void) | void;
}

/** `window.aibar` 的最小切片（不 import shared/types，避免与 T10 契约改动冲突） */
interface MinimalAibar {
  roster?: RosterGateway;
  app?: { toast?: (payload: Record<string, unknown>) => void };
}

function aibar(): MinimalAibar {
  return (globalThis as unknown as { aibar?: MinimalAibar }).aibar ?? {};
}

/** 默认网关：能取到 `window.aibar.roster` 就用，取不到返回 null（纯内存态，读写都不落盘也不抛） */
function windowRosterGateway(): RosterGateway | null {
  return aibar().roster ?? null;
}

/** 1000 以内够用的本地 id（不引入新依赖；crypto 不可用时退化） */
let idSeq = 0;
export function newId(prefix: string): string {
  idSeq += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${idSeq.toString(36)}_${rand}`;
}

export interface ClassroomState {
  // —— 点名册 ——
  rosters: ClassRoster[];
  activeRosterId: string | null;
  /** 本轮已点到的学生 id（换班或 resetCalled 清空） */
  calledIds: string[];
  /** 最近一次点到的学生（UI 高亮用；本轮清空时置 null） */
  lastPicked: Student | null;
  loadRosters: () => Promise<void>;
  setActiveRoster: (id: string | null) => void;
  saveRoster: (roster: ClassRoster) => Promise<void>;
  removeRoster: (id: string) => Promise<void>;
  pickRandom: (opts?: { excludeCalled?: boolean }) => Student | null;
  resetCalled: () => void;

  // —— 计时器（本课） ——
  timer: TimerState;
  startTimer: (totalSec: number, label?: string) => void;
  pauseTimer: () => void;
  resumeTimer: () => void;
  stopTimer: () => void;
  disposeTimer: () => void;

  // —— 抢答计时（单机） ——
  drill: DrillState;
  startDrill: () => void;
  buzz: (name?: string) => void;
  stopDrill: () => void;
  resetDrill: () => void;
}

// ============ 模块级单例（计时器只有一份，与 store 实例同生命周期） ============

let rosterGateway: RosterGateway | null = null;
let gatewayResolved = false;
let unsubscribeRoster: (() => void) | null = null;

const hostRef: { current: TimerHost } = { current: defaultTimerHost };
let runner: TimerRunner | null = null;

function ensureRunner(): TimerRunner {
  if (!runner) runner = createTimerRunner(() => hostRef.current, onTimerTick);
  return runner;
}

function nowMs(): number {
  return hostRef.current.now();
}

/** 计时结束提示（面板可能不可见，课堂上看不见就白计时了） */
function notifyTimerEnd(state: TimerState): void {
  const toast = aibar().app?.toast;
  if (!toast) return;
  const title = state.label ? `计时结束：${state.label}` : '计时结束';
  toast({
    id: 'timer-end',
    kind: 'info',
    title,
    message: `本轮 ${state.totalSec} 秒已到`,
  });
}

/** 每秒 tick：重算剩余；归零时**清 interval** 并提示一次 */
function onTimerTick(): void {
  const cur = useClassroomStore.getState().timer;
  const next = tickTimerState(cur, nowMs());
  if (next === cur) return;
  useClassroomStore.setState({ timer: next });
  if (!next.running) {
    ensureRunner().stop(); // 自然到 0 也必须清 interval（B3）
    if (isTimerEnded(next)) notifyTimerEnd(next);
  }
}

/** 注入点名册通道（传 null 恢复默认：自动取 window.aibar.roster） */
export function setRosterGateway(gateway: RosterGateway | null): void {
  rosterGateway = gateway;
  gatewayResolved = gateway !== null;
  if (unsubscribeRoster) {
    unsubscribeRoster();
    unsubscribeRoster = null;
  }
}

/** 注入时钟 / interval 宿主（传 null 恢复默认真实时钟） */
export function setTimerHost(host: TimerHost | null): void {
  hostRef.current = host ?? defaultTimerHost;
}

/** 当前 interval 句柄（null = 没有在跑的定时器）—— QA 取证用 */
export function timerHandle(): TimerHandle | null {
  return runner ? runner.handle() : null;
}

function currentGateway(): RosterGateway | null {
  if (!gatewayResolved) {
    gatewayResolved = true;
    rosterGateway = windowRosterGateway();
  }
  return rosterGateway;
}

function activeRosterOf(state: ClassroomState): ClassRoster | null {
  if (!state.activeRosterId) return null;
  return state.rosters.find((r) => r.id === state.activeRosterId) ?? null;
}

export const useClassroomStore = create<ClassroomState>((set, get) => ({
  // —— 点名册 ——
  rosters: [],
  activeRosterId: null,
  calledIds: [],
  lastPicked: null,

  async loadRosters() {
    const gw = currentGateway();
    if (!gw) return; // 通道未就位：保持内存态，不抛
    const rosters = await gw.list();
    set({ rosters: Array.isArray(rosters) ? rosters : [] });
    if (gw.onChange && !unsubscribeRoster) {
      const off = gw.onChange((next) => {
        set({ rosters: Array.isArray(next) ? next : [] });
      });
      unsubscribeRoster = typeof off === 'function' ? off : null;
    }
  },

  setActiveRoster(id) {
    // B1：换班必须清「本轮已点」——否则会点出别班的学生，或新名单里有人永远点不到
    set({ activeRosterId: id, calledIds: [], lastPicked: null });
  },

  async saveRoster(roster) {
    const gw = currentGateway();
    if (gw) {
      const saved = await gw.save(roster);
      const rosters = get().rosters.some((r) => r.id === saved.id)
        ? get().rosters.map((r) => (r.id === saved.id ? saved : r))
        : [...get().rosters, saved];
      set({ rosters }); // 只刷新名单；**绝不动 calledIds**（改个错别字不该清掉本轮记录）
      return;
    }
    const rosters = get().rosters.some((r) => r.id === roster.id)
      ? get().rosters.map((r) => (r.id === roster.id ? roster : r))
      : [...get().rosters, roster];
    set({ rosters });
  },

  async removeRoster(id) {
    const gw = currentGateway();
    if (gw) await gw.remove(id);
    const rosters = get().rosters.filter((r) => r.id !== id);
    const wasActive = get().activeRosterId === id;
    set({
      rosters,
      activeRosterId: wasActive ? null : get().activeRosterId,
      calledIds: wasActive ? [] : get().calledIds, // 当前班被删 → 本轮记录一并作废
    });
  },

  pickRandom(opts) {
    const state = get();
    const roster = activeRosterOf(state);
    const students = roster ? roster.students : [];
    const picked = pickRandomStudent(students, state.calledIds, {
      excludeCalled: opts?.excludeCalled ?? true,
    });
    if (!picked) return null; // 本轮点完 / 名单为空：返回 null，由 UI 提示重开一轮
    set({ calledIds: [...state.calledIds, picked.id], lastPicked: picked });
    return picked;
  },

  resetCalled() {
    set({ calledIds: [], lastPicked: null });
  },

  // —— 计时器（本课） ——
  timer: { ...EMPTY_TIMER },

  startTimer(totalSec, label) {
    ensureRunner().start(); // 先清旧再起新：重复 start 不得留下两个 tick
    set({ timer: startTimerState(totalSec, label ?? '', nowMs()) });
  },

  pauseTimer() {
    const next = pauseTimerState(get().timer, nowMs());
    set({ timer: next });
    // B3：暂停**必须**清 interval —— 只置 running=false 而 interval 还在跑就是后台空转耗电
    runner?.stop();
  },

  resumeTimer() {
    const next = resumeTimerState(get().timer, nowMs());
    set({ timer: next });
    if (next.running) ensureRunner().start();
    else runner?.stop();
  },

  stopTimer() {
    runner?.stop(); // 停止 = 归零 + 清理
    set({ timer: stopTimerState() });
  },

  disposeTimer() {
    // 幂等：runner.stop() 对 handle=null 直接返回；pauseTimerState 对非运行态返回原对象。
    // 语义上「关面板」= 暂停并收定时器：保留 leftSec/label，重开面板可继续。
    const paused = pauseTimerState(get().timer, nowMs());
    if (paused !== get().timer) set({ timer: paused });
    runner?.stop();
  },

  // —— 抢答计时（单机） ——
  drill: { ...EMPTY_DRILL },

  startDrill() {
    const next = startDrillState(get().drill, nowMs());
    if (next === get().drill) return; // 已在跑：幂等，不重置 startedAt
    set({ drill: next });
  },

  buzz(name) {
    const next = buzzState(get().drill, name, nowMs(), newId('bz'));
    if (next === get().drill) return; // running=false 或同名重复：忽略
    set({ drill: next });
  },

  stopDrill() {
    const next = stopDrillState(get().drill);
    if (next === get().drill) return;
    set({ drill: next }); // results 与 startedAt 保留（要给学生看成绩）
  },

  resetDrill() {
    set({ drill: resetDrillState() });
  },
}));

/** 当前班的剩余候选人数（UI 显示「还剩 N 人」） */
export function remainingCandidates(state: ClassroomState): number {
  const roster = activeRosterOf(state);
  if (!roster) return 0;
  return candidateStudents(roster.students, state.calledIds, true).length;
}
