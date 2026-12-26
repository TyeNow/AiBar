/**
 * ActiveModeService（V1.5）：根据「settings + classisland 状态 + 进程检测」重算主动模式运行时状态。
 * 任何输入变化（classisland change / detection change / settings 刷新）都触发 recompute；
 * 变化时触发 on('change', cb)，主进程据此广播 ACTIVE_MODE_CHANGED。
 */
import type {
  ActiveModeState,
  ActiveTrigger,
  ClassIslandDetectResult,
  ClassIslandPhase,
  DetectionState,
  Settings,
  SubjectKey,
} from '../shared/types';
import { classifyClassIslandDetect, probeFailureOutcome } from '../shared/active-mode-detect';
import type { ActiveModeDetectOutcome } from '../shared/active-mode-detect';
// N07：每科触发方式的唯一读取口（新字段 activeSubjectTriggers 优先，回落旧 activeSubjectModes）
import { resolveSubjectTriggers } from '../shared/settings-migrate';
import type { DiagDetectedSource } from '../shared/active-mode-diag';
import {
  INITIAL_STATE,
  canListenVoice,
  canRunRecognition,
  reduce,
} from '../shared/active-mode-machine';
import type {
  MachineEffect,
  MachineEvent,
  MachineState,
  TriggerKind,
} from '../shared/active-mode-machine';
import type { ClassIslandClient } from './classisland';
import type { DetectorService } from './detector';

export type { ActiveModeDetectOutcome, ActiveModeDetectVerdict } from '../shared/active-mode-detect';
export { classifyClassIslandDetect } from '../shared/active-mode-detect';

type ChangeCallback = (state: ActiveModeState) => void;
type SettingsReader = () => Settings;
/** 状态机产出的副作用广播（截屏、分析、语音、徽标由接线方执行） */
type EffectCallback = (effect: MachineEffect) => void;

/**
 * V1.10 「本节课许可」结论（由 lesson-consent 闸门提供）。
 *
 * 为什么把它做成一枚**外挂读值器**而不是让 ActiveModeService 直接 import 闸门：
 * 本服务的输入一直只有「settings + classisland + detection」三份快照（纯函数式推导），
 * 加一个可摘的读值器意味着：默认 null 时行为与旧版逐字一致（老测试/老行为零回归），
 * 而接线方（ipc 层）负责把闸门挂上来。
 */
export type LessonConsentVerdict = 'granted' | 'denied';
/** 读值器：返回 'denied' 表示本节被否决；'granted' / null 都不改变原有判定 */
export type LessonConsentReader = (subject: SubjectKey | null) => LessonConsentVerdict | null;

/**
 * V1.8.7 ClassIsland 探测钩子：无参调用，返回**一次**探测结果（允许异步）。
 *
 * 为什么用钩子而不是直接 import `detectClassIsland`：
 * 本服务的输入一直只有「settings + classisland + detection」三份快照（纯推导），
 * 而探测要真的读文件系统。直接 import 会让每次 `ActiveModeService` 的单测
 * 都变成磁盘集成测试；挂一个可摘的钩子后，默认 null 时行为与旧版逐字一致。
 * 接线方（ipc 层）负责把 `detectClassIsland` 挂上来。
 */
export type ClassIslandProbe = () => ClassIslandDetectResult | Promise<ClassIslandDetectResult>;

/**
 * V1.12 课表兜底读值器：从**课表**推出「现在是什么科目 / 在不在上课」。
 *
 * 为什么需要它（这是便携版的最后一环）：
 * ClassIsland 的**实时**状态（当前科目、是否在上课）原本只能经 `classisland.getStatus()` 拿到，
 * 而那条路要求 ClassIsland 进程在跑 **且** 有 HTTP 桥接 —— 但 Windows 上只有 zip 便携版，
 * ClassIsland 本机**不提供 HTTP 接口**（第三方集成走的是命名管道 IPC，Electron 用不了）。
 * 于是便携版用户能读到课表档案，却永远拿不到「当前科目」。
 *
 * 而课表服务（ScheduleService）已经能从档案实时算出今天第几节课、什么科目 ——
 * 临时调课、多周轮换都算得对（见 schedule-live.ts）。所以这里把它作为兜底：
 * **ClassIsland 进程连不上时，用课表推导的结果**。
 *
 * 形态与另两个钩子一致：默认 null 时行为与旧版逐字一致（老测试零回归），由接线方挂上。
 */
export type ScheduleFallbackReader = () => { phase: ClassIslandPhase; subject: SubjectKey | null } | null;

/**
 * N10 自检面板的主进程侧快照（`buildDiag(DiagInput, now)` 的输入里由本服务提供的那部分）。
 *
 * 字段含义与 `shared/active-mode-diag.ts` 的 `DiagInput` 一一对应，
 * 所以接线方可以直接 `{ ...seed, consent, nextLessonAt }` 拼出完整入参。
 */
export interface ActiveModeDiagSeed {
  activeModeOn: boolean;
  classIslandOk: boolean;
  inClass: boolean;
  compatMode: boolean;
  subject: SubjectKey | null;
  triggers: ActiveTrigger[];
  detectedSource: DiagDetectedSource;
  slideshow: boolean;
  probeOk: boolean | undefined;
  voiceOk: boolean;
}

/**
 * 三种「检测型」触发源的**报告优先级**（N07 多选后需要定一个稳定的报谁）。
 *
 * 顺序与 `currentTriggerKind` 一致（白板 > PPT > 展台）：两处如果各排一套，
 * 会出现「状态机说是白板、文案说是 PPT」的自相矛盾。
 */
const DETECT_ORDER: readonly ActiveTrigger[] = ['seewo-whiteboard', 'ppt', 'seewo-visualizer'];

/** 检测源的展示名（红灯文案里要能说出「你勾了什么 / 现在检测到什么」） */
const TRIGGER_LABELS: Record<ActiveTrigger, string> = {
  always: '上课即触发',
  'seewo-whiteboard': '希沃白板',
  ppt: 'PPT',
  'seewo-visualizer': '希沃视频展台',
  off: '关闭',
};

/**
 * 一节课当前科目的触发方式**选择集**（N07 多选）。
 *
 * 为什么不是一个裸数组：`[]` 有两种完全不同的成因，文案必须区分——
 * - 从没配置过（老配置里这一科是空的 / 脏值）→ 「未配置触发方式」；
 * - 老师明确一个都没勾（`activeSubjectTriggers[subject] = []`）→ 「未选择触发方式」。
 * 前者是缺数据，后者是老师的决定，混成一句话会让人以为设置没保存。
 */
interface TriggerSelection {
  /** 这一科的触发方式配置过没有 */
  configured: boolean;
  /** 旧字段显式写 'off'（老师的明确关闭，独立于「没勾」） */
  off: boolean;
  /** 勾选项（可能含 `always` 兼容项）；空数组 = 不自动触发 */
  list: ActiveTrigger[];
}

const EMPTY_SELECTION: TriggerSelection = { configured: false, off: false, list: [] };

/** 把勾选列表翻成中文（保持 DETECT_ORDER 顺序，文案稳定） */
function triggerLabelsOf(list: readonly ActiveTrigger[]): string {
  return DETECT_ORDER.filter((t) => list.includes(t))
    .map((t) => TRIGGER_LABELS[t])
    .join('、');
}

/** 检测快照 → 自检面板的检测源口径（优先级同 DETECT_ORDER） */
function detectedSourceOf(det: DetectionState): DiagDetectedSource {
  if (det.seewoWhiteboard === true) return 'seewo-courseware';
  if (det.ppt === true) return 'ppt-slideshow';
  if (det.seewoVisualizer === true) return 'seewo-visualizer';
  return null;
}

/**
 * 从 ClassIsland 实时状态里取科目（仅当它真的可用时）。
 *
 * 与 V1.12 课表兜底配套：`getStatus()` 返回 disconnected 时它没有科目可言
 * （之前写成 `cs.subject ?? null` 是同义，但这里把「不可用 ⇒ 无科目」这层含义写明）。
 */
function classIslandFallbackSubject(
  cs: { phase: ClassIslandPhase; subject: SubjectKey | null },
  phase: ClassIslandPhase,
): SubjectKey | null {
  if (phase === 'disconnected') return null;
  return cs.subject ?? null;
}

export class ActiveModeService {
  private state: ActiveModeState = {
    active: false,
    phase: 'disconnected',
    subject: null,
    trigger: null,
    reason: '未开启主动模式',
    questionDetected: false,
  };
  private readonly listeners = new Set<ChangeCallback>();
  /** 上游订阅的退订函数（dispose 用） */
  private readonly unsubscribes: Array<() => void> = [];
  /** V1.10 本节课许可读值器；null = 未接线（行为与旧版一致） */
  private readLessonConsent: LessonConsentReader | null = null;
  /** V1.8.7 ClassIsland 探测钩子；null = 未接线 */
  private probeClassIsland: ClassIslandProbe | null = null;
  /** V1.12 课表兜底读值器；null = 未接线（便携版兜底路径） */
  private readScheduleFallback: ScheduleFallbackReader | null = null;
  /**
   * R12：主动模式状态机。
   *
   * 它回答的是「这次交互走到哪一步」，而 `this.state.active` 回答「现在该不该起作用」。
   * 两者是正交的：一节课里 `active` 可能一直为 true，而机器在 READY → CAPTURING →
   * ANALYZING → RESULT → DISMISSED 之间来回走好几轮。
   *
   * 机器只产 effect 不做 IO（D03），IO 由 `on('effect')` 的订阅方决定怎么执行。
   */
  private machine: MachineState = { ...INITIAL_STATE };
  /** 上一轮重算时的「功能开关 / 上课态」，用于把推导结果翻译成状态机事件 */
  private prevModeOn = false;
  private prevInClass = false;
  private readonly effectListeners = new Set<EffectCallback>();
  /** 重算过程中抑制中间广播（把一次重算里的多个事件合并成一次 emit） */
  private suppressEmit = false;

  constructor(
    private readonly readSettings: SettingsReader,
    private readonly classisland: ClassIslandClient,
    private readonly detector: DetectorService,
  ) {
    // 任何输入变化都重算（classisland / detector 的 change 事件）
    this.unsubscribes.push(
      this.classisland.on('change', () => this.recompute()),
      this.detector.on('change', () => this.recompute()),
    );
  }

  /** 返回当前状态快照（拷贝） */
  getState(): ActiveModeState {
    return { ...this.state };
  }

  /** 订阅状态变化，返回退订函数 */
  on(event: 'change', cb: ChangeCallback): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  /**
   * 订阅状态机副作用（R12）。
   *
   * 状态机本身只产 effect、不做 IO（D03），因为 IO 一做就没法单测。
   * 真正要截屏 / 调模型 / 停语音的地方（ipc 层）在这里挂上来。
   */
  onEffect(cb: EffectCallback): () => void {
    this.effectListeners.add(cb);
    return () => {
      this.effectListeners.delete(cb);
    };
  }

  /** 当前状态机快照（拷贝） */
  getMachine(): MachineState {
    return { ...this.machine };
  }

  /**
   * 投递一个状态机事件。
   *
   * 外部（ipc 层）用它上报「老师点了球」「截屏完了」「分析失败」这类**外部事实**；
   * 「模式开没开」「检测到什么」这些由 `recompute()` 自己翻译，不用外部喂。
   *
   * 事件被忽略时不抛错，只走一条 warn 日志（机器里有 ignore 分支就是为了这个）。
   */
  dispatch(event: MachineEvent): void {
    try {
      const { next, effects, ignored } = reduce(this.machine, event);
      this.machine = next;
      this.emitEffects(effects);
      if (ignored) return;
      this.publishMachine();
    } catch (err) {
      console.error('[active-mode] 状态机事件处理失败', event.type, err);
    }
  }

  /** 把机器相位并入对外状态并广播（相位没变就不广播，避免渲染层抖） */
  private publishMachine(): void {
    const phase = this.machine.phase;
    const trigger = this.machine.trigger;
    const cur = this.state.machine;
    if (cur && cur.phase === phase && cur.trigger === trigger) return;
    this.state = { ...this.state, machine: { phase, trigger } };
    // 重算过程中间态不单独广播，等 recompute 末尾合并成一次
    if (this.suppressEmit) return;
    this.emit(this.getState());
  }

  private emitEffects(effects: readonly MachineEffect[]): void {
    for (const e of effects) {
      // 日志类副作用本服务自己消化，其余交给订阅方（截屏/分析/语音/徽标）
      if (e.type === 'log') {
        if (e.level === 'warn') console.warn('[active-mode:machine]', e.message);
        else console.info('[active-mode:machine]', e.message);
        continue;
      }
      for (const cb of this.effectListeners) {
        try {
          cb(e);
        } catch (err) {
          console.error('[active-mode] 副作用处理异常', e.type, err);
        }
      }
    }
  }

  /**
   * 把「每轮重算算出来的结果」翻译成状态机事件。
   *
   * ## 三个信号必须分开（这里踩过一次坑）
   *
   * 第一版把「`active` 翻了」直接映射成 `modeEnabled` / `modeDisabled`，
   * 结果**下课也被当成关功能**：老师上到一半下课，相位从 READY 直接掉到 OFF，
   * 下一节课再也不会自动就绪（OFF 只能由 modeEnabled 唤醒）。
   *
   * 现在按语义拆成三条独立的边：
   * - `settings.activeMode` 翻转 → modeEnabled / modeDisabled（这是"功能开关"）
   * - 上课/下课翻转 → lessonStart / lessonEnd（这是"课堂边界"）
   * - 检测源出现/消失 → triggerDetected / triggerLost（这是"有没有东西可讲"）
   *
   * `active` 只用来决定"要不要报检测"：没被激活时即便检测到放映也不该提示，
   * 否则老师明明关了触发方式，球还在闪。
   */
  private syncMachine(modeOn: boolean, inClass: boolean, active: boolean, det: DetectionState): void {
    if (modeOn !== this.prevModeOn) {
      this.dispatch(modeOn ? { type: 'modeEnabled', inClass } : { type: 'modeDisabled' });
      this.prevModeOn = modeOn;
      // 刚开启时 inClass 已经在 modeEnabled 里带进去了，别紧接着再发一次 lessonStart
      this.prevInClass = modeOn ? inClass : false;
    } else if (modeOn && inClass !== this.prevInClass) {
      this.dispatch(inClass ? { type: 'lessonStart' } : { type: 'lessonEnd' });
      this.prevInClass = inClass;
    }
    if (!modeOn || !active) return;

    const kind = this.currentTriggerKind(det);
    if (kind) {
      if (this.machine.trigger !== kind) this.dispatch({ type: 'triggerDetected', kind });
    } else if (this.machine.trigger) {
      this.dispatch({ type: 'triggerLost', at: Date.now() });
    }
  }

  /** 检测结果 → 状态机的触发源种类（与 ActiveTrigger 是两个不同的枚举，显式映射） */
  private currentTriggerKind(det: DetectionState): TriggerKind | null {
    if (det.seewoWhiteboard) return 'seewo-courseware';
    if (det.ppt) return 'ppt-slideshow';
    if (det.seewoVisualizer) return 'seewo-visualizer';
    return null;
  }

  /**
   * 语音是否可以听（R20 接线）。
   *
   * 三个条件必须同时成立：兼容模式 + 在上课时段 + 老师显式开启。
   *
   * 「在不在上课」的口径分两条路，因为兼容模式下没有课表：
   * - 有课表 → 看 `phase === 'on-class'`；
   * - 兼容模式 → 课表缺席，"在上课"只能由主动模式是否被检测触发来代表
   *   （检测到放映/白板就意味着老师正在讲）。
   */
  canListenNow(userEnabled: boolean): boolean {
    const compat = this.state.phase === 'disconnected';
    return canListenVoice({
      compatMode: compat,
      inClass: compat ? this.state.active : this.state.phase === 'on-class',
      userEnabled,
    });
  }

  /** 屏幕识别是否可以跑（R21 兼容模式门控，口径同 canListenNow） */
  canRecognizeNow(): boolean {
    const compat = this.state.phase === 'disconnected';
    return canRunRecognition({
      compatMode: compat,
      inClass: compat ? this.state.active : this.state.phase === 'on-class',
    });
  }

  /**
   * N10 自检面板的「主进程侧」快照。
   *
   * 只导出**本服务自己算得出来的那几列**；许可结论（consent）、下一节课时间（nextLessonAt）
   * 属于别的服务（lesson-consent / schedule），由接线方补齐后一起喂给 `buildDiag`。
   * 这样面板的每一行都能追溯到唯一真源，不会出现「面板说的和实际判定用的不是同一份数据」。
   *
   * @param userVoiceEnabled 老师是否在设置里开了语音（`settings.voiceInputEnabled`），默认按关处理
   */
  getDiagSeed(userVoiceEnabled = false): ActiveModeDiagSeed {
    try {
      const s = this.readSettings();
      const det = this.detector.getDetection();
      const phase = this.state.phase;
      const compat = phase === 'disconnected';
      const subject = this.state.subject;
      return {
        activeModeOn: s.activeMode === true,
        classIslandOk: !compat,
        inClass: phase === 'on-class',
        compatMode: compat,
        subject,
        triggers: subject ? this.resolveSelection(s, subject).list : [],
        detectedSource: detectedSourceOf(det),
        slideshow: det.slideshow === true,
        probeOk: det.probeOk,
        voiceOk: this.canListenNow(userVoiceEnabled),
      };
    } catch (err) {
      // 诊断面板本身不许炸：读不到就全给「不正常」，面板会逐行说明该去查什么
      console.error('[active-mode] 采集自检快照失败', err);
      return {
        activeModeOn: false,
        classIslandOk: false,
        inClass: false,
        compatMode: true,
        subject: null,
        triggers: [],
        detectedSource: null,
        slideshow: false,
        probeOk: undefined,
        voiceOk: false,
      };
    }
  }

  /**
   * 停止服务：解绑 classisland / detector 订阅（幂等，可重复调用）。
   * 与 detector / classisland / video / backup 的生命周期命名保持一致，
   * 主进程既可调用 stop() 也可调用 dispose()。
   */
  stop(): void {
    for (const un of this.unsubscribes) {
      try {
        un();
      } catch {
        // 退订失败不影响退出流程
      }
    }
    this.unsubscribes.length = 0;
  }

  /** 彻底释放：先 stop()（解绑上游订阅），再清空本地监听列表（before-quit 调用） */
  dispose(): void {
    this.stop();
    this.listeners.clear();
    this.effectListeners.clear();
  }

  /** 标记「屏幕检测到题目」（理科图解强调动画用）；仅真正变化时才广播，避免渲染层抖动 */
  markQuestionDetected(value: boolean): void {
    if (this.state.questionDetected === value) return;
    this.state = { ...this.state, questionDetected: value };
    this.emit(this.getState());
  }

  /** settings 变更后由主进程调用：重读 settings 并重算（classisland/detection 用各自最新快照） */
  refresh(): void {
    this.recompute();
  }

  /**
   * 挂上「本节课许可」读值器（V1.10）。
   *
   * 语义：老师确认过本节 → 照常判定；问过但没确认（点了「本节课不用」或还没答）→ 本节不启用。
   * 挂/摘都会立刻重算一次，避免「设置里刚打开主动模式」这类场景要等下一次轮询才生效。
   *
   * @param reader 读值器；传 null 表示摘掉（恢复旧行为）
   */
  setLessonConsentReader(reader: LessonConsentReader | null): void {
    this.readLessonConsent = reader;
    this.recompute();
  }

  /**
   * 挂上 ClassIsland 探测钩子（V1.8.7）。
   *
   * 与 `setLessonConsentReader` 同一套路：本服务不 import 探测实现，
   * 由接线方注入。传 null 表示摘掉。
   */
  setClassIslandProbe(probe: ClassIslandProbe | null): void {
    this.probeClassIsland = probe;
  }

  /**
   * 挂上课表兜底读值器（V1.12）。
   *
   * 与上面两个钩子同一套路：接线方注入，本服务不 import 课表实现
   * （否则每次重算都要读盘，单测会变成磁盘集成测试）。
   * 传 null 表示摘掉 —— 摘掉后行为与旧版逐字一致。
   */
  setScheduleFallback(reader: ScheduleFallbackReader | null): void {
    this.readScheduleFallback = reader;
    this.recompute();
  }

  /**
   * 开启主动模式前的探测（V1.8.7）。
   *
   * 返回「这一次探测到底行不行」的结果对象——**探测失败绝不静默**，
   * 由调用方（ipc / 渲染层）拿 `ok` 决定要不要提示老师：
   * - `ok: true` → 正常启用，静默，不弹任何东西；
   * - `ok: false, foundButUnusable: true` → 找到 ClassIsland 但读不到数据，弹窗（文案 A）；
   * - `ok: false, foundButUnusable: false` → 完全没检测到，弹窗（文案 B）。
   *
   * 未接线 / 探测抛错都按 `ok: false` 处理：宁可如实说「没检测到」，
   * 也不让老师对着一个开了却毫无反应的开关发呆。
   */
  async probeForEnable(): Promise<ActiveModeDetectOutcome> {
    if (!this.probeClassIsland) {
      return {
        ok: false,
        verdict: 'not-found',
        foundButUnusable: false,
        reason: '主进程还没有接上 ClassIsland 探测，无法确认现在能不能用。',
      };
    }
    try {
      return classifyClassIslandDetect(await this.probeClassIsland());
    } catch (err) {
      return probeFailureOutcome(err);
    }
  }

  /**
   * 重算主动模式状态。全程 try/catch：读取 settings 或上游快照若抛错，
   * 只记录日志并保持现有状态，绝不把异常抛到主进程顶层。
   * 纯函数式推导（settings + classisland + detection 三者决定输出），同一输入必得同一输出。
   */
  private recompute(): void {
    try {
      const s = this.readSettings();
      const cs = this.classisland.getStatus();
      const det = this.detector.getDetection();

      const phase: ClassIslandPhase = this.normalizePhase(cs.phase);
      /**
       * V1.12 课表兜底：ClassIsland 进程连不上（phase === 'disconnected'）时，
       * 用**课表推导**的相位与科目顶上。
       *
       * 为什么必须有这一步：Windows 上只有 zip 便携版，ClassIsland 不提供本机 HTTP 接口，
       * 所以便携版用户的 `getStatus()` 永远是 disconnected —— 拿不到「当前科目」，
       * 主动模式的按科目触发就永远不成立。而课表服务已经能从档案实时算出这些
       * （临时调课、多周轮换都算得对）。
       *
       * 优先级：ClassIsland 实时状态 > 课表推导 > 无。
       * 课表推导也不可用（没填目录 / 没课 / 读失败）时，一切照旧（走检测型触发）。
       */
      let effectivePhase: ClassIslandPhase = phase;
      let effectiveSubject: SubjectKey | null = classIslandFallbackSubject(cs, phase);
      if (phase === 'disconnected' && this.readScheduleFallback) {
        let fallback: { phase: ClassIslandPhase; subject: SubjectKey | null } | null = null;
        try {
          fallback = this.readScheduleFallback();
        } catch (err) {
          // 课表兜底读值器抛错：只记录，不冒泡（兜底路径失败不该把主动模式打死）
          console.warn('[active-mode] 课表兜底读取失败，按无课表处理', err);
          fallback = null;
        }
        /**
         * 只有「正在上课」**且知道是什么课**才算有效课堂状态源。
         *
         * 两个条件缺一不可：
         * 1. `phase === 'on-class'` —— 课间（breaking）/ 放学（after-school）**不是**
         *    「有效的课堂状态」。它们只是「课表告诉我们现在没在上课」，不能代表
         *    「老师此刻不开这个软件」。若把课间当成有效状态源，`classIslandAvailable`
         *    会为 true，检测型触发（希沃白板 / PPT / 展台）就被挤掉 ——
         *    便携版老师（ClassIsland 进程永远 disconnected）课间时主动模式完全不可用，
         *    刚在 V1.8.6 修好的「ClassIsland 缺席时靠检测触发」被重新打破。
         * 2. `subject` 非空 —— 「在上课但不知道上什么」（自习 / 空节 / 科目认不出）
         *    不足以支撑按科目触发。
         *
         * 任一不满足 → 退回检测型触发（与 ClassIsland 完全缺席时同一条路）。
         */
        if (fallback && fallback.phase === 'on-class' && fallback.subject) {
          effectivePhase = 'on-class';
          effectiveSubject = fallback.subject;
        }
      }
      // 只有有效状态源才施加课表约束；仅检测到进程但未读到状态不应挡住检测触发。
      const classIslandAvailable: boolean = effectivePhase !== 'disconnected';
      const subject: SubjectKey | null = classIslandAvailable ? effectiveSubject : null;
      /**
       * Valpha-fix7：**调试模式**（老师原话：「无视 ClassIsland 上课，只要读到 PPT 就启动主动模式答疑」）。
       *
       * ## 旁路的是哪一道门，不旁路哪些
       *
       * 正常链路要过三道门：`activeMode` 总开关 → **课堂状态（在不在上课 + 知不知道科目）**
       * → 检测源（勾了哪几个 + 检测到没有）。调试模式只掀掉中间那一道：
       * 无论课表说什么（课间 / 放学 / 完全没装 ClassIsland），只要
       * ① 主动模式已开、② 检测到 PPT（可选连同白板/展台），就判定为可用。
       *
       * **不**掀的：`activeMode` 总开关（调试模式不是"强制开启"）、本节课许可协议
       * （`consent !== 'denied'` 原样生效）、以及写盘前的逐次确认 —— 那三道都是"动老师东西"的闸，
       * 调试模式是给"验证功能能不能跑"用的，不是给"跳过授权"用的。
       *
       * ## 为什么科目置 null 而不是编一个
       *
       * 调试模式下主持有"没有课表也要能跑"的诉求。按科目触发设置需要科目，
       * 此时没有科目可查 —— 编一个（比如默认数学）会让老师在设置里配的语文档位
       * 被悄悄套用到投影上的任意一页，那是假数据。所以这里如实给 null，
       * 由 `buildReason` 的调试分支把"正在按调试模式运行"讲清楚。
       */
      const debugOn = s.debugMode?.enabled === true;
      const debugIncludeBoard = s.debugMode?.includeWhiteboard === true;
      /** 调试模式下"检测到了可讲的东西"：默认只认 PPT（老师原话），白板/展台需显式勾选 */
      const debugHit: ActiveTrigger | null = debugOn
        ? det.ppt === true
          ? 'ppt'
          : debugIncludeBoard && det.seewoWhiteboard === true
            ? 'seewo-whiteboard'
            : debugIncludeBoard && det.seewoVisualizer === true
              ? 'seewo-visualizer'
              : null
        : null;
      /**
       * N07：每科触发方式**多选** —— 任一命中即触发。
       *
       * 两条路的口径没变（有课表按科目配置，没课表按检测源）：
       * - 有课表 → 看这一科勾了哪几个检测源，任一被检测到就成立；
       * - 没课表 → 沿用「看到什么就是什么」的通用检测（无科目可查）。
       * - 调试模式 → 只要上一行 `debugHit` 有值就算成立，不看课表、不看科目配置。
       */
      const selection: TriggerSelection = classIslandAvailable
        ? this.resolveSelection(s, subject)
        : EMPTY_SELECTION;
      const matched = classIslandAvailable
        ? this.matchSelection(selection, det, s.detectBoardEnabled === true)
        : { trigger: this.detectedTrigger(det, s.detectBoardEnabled === true), resolved: false };
      const trigger: ActiveTrigger | null = debugHit ?? matched.trigger;
      const resolved: boolean = debugHit != null
        ? true
        : classIslandAvailable
          ? matched.resolved
          : matched.trigger != null;
      // V1.10：本节课许可。'denied' = 问过但老师没确认（含还没答）→ 本节一律不启用。
      // 读值器抛错时按 null（= 不干预）处理：许可链路出问题不该把主动模式整体打死。
      // fix7：调试模式**不**豁免这一位 —— 它是"动老师东西"的闸，不是"课堂状态"的闸。
      const consent: LessonConsentVerdict | null = this.readConsentVerdict(subject);
      /**
       * 调试模式下的 `active`：只剩「总开关 + 检测到 PPT + 没被本节许可否决」三条。
       * 非调试模式：与 fix6 逐字一致（课表在不在上课、科目有没有、触发是否成立）。
       */
      const baseActive = classIslandAvailable
        ? effectivePhase === 'on-class' && subject != null
        : true;
      const active =
        s.activeMode === true &&
        (debugOn ? debugHit != null : baseActive) &&
        (debugOn ? true : resolved) &&
        consent !== 'denied';
      const reason = this.buildReason(
        s,
        classIslandAvailable,
        effectivePhase,
        subject,
        selection,
        trigger,
        resolved,
        consent,
        debugOn,
        debugHit,
      );

      /**
       * R12：先把「推导结果」翻译成状态机事件，再一次性广播。
       *
       * 为什么要抑制中间广播：一次重算里可能连续发生 modeEnabled + lessonStart +
       * triggerDetected 三个事件，逐个广播会让球在一帧里闪三次相位。
       * 这里只让 effect 立刻生效（effect 不是广播），状态合并到最后那一次 emit。
       */
      /**
       * Valpha-fix7：调试模式下的 `inClass` 必须按**已在课堂内**传给状态机。
       *
       * 状态机的 READY 相位要求 `inClass === true`（见 active-mode-machine 的
       * `canRunRecognition` / READY 进入条件）。调试模式的意义正是"课表说不在上课也要能跑"，
       * 若这里仍传 `effectivePhase === 'on-class'`（课间时是 false），
       * 主动模式 `active` 会是 true，但球面相位停在 OFF —— 老师看到的是
       * "原因文案说已启用、球却一动不动"，那是最典型的假绿灯。
       */
      const inClass = debugHit != null ? true : classIslandAvailable ? effectivePhase === 'on-class' : true;
      this.suppressEmit = true;
      try {
        this.syncMachine(s.activeMode === true, inClass, active, det);
      } finally {
        this.suppressEmit = false;
      }

      const next: ActiveModeState = {
        active,
        phase: effectivePhase,
        subject,
        trigger,
        reason,
        questionDetected: this.state.questionDetected,
        machine: { phase: this.machine.phase, trigger: this.machine.trigger },
      };
      // 仅在真正变化时广播（避免无谓广播导致渲染层抖动）
      if (this.changed(next)) {
        this.state = next;
        this.emit(this.getState());
      }
    } catch (err) {
      console.error('[active-mode] 重算失败，保持当前状态', err);
    }
  }

  /** phase 取值兜底（脏快照 → disconnected） */
  private normalizePhase(value: unknown): ClassIslandPhase {
    return value === 'on-class' || value === 'breaking' || value === 'after-school'
      ? value
      : 'disconnected';
  }

  /**
   * 读本节课许可结论（V1.10）。
   * 未接线 / 读值器抛错 → null（不干预）。许可链路是「额外的一道门」，它坏了最坏退化成旧行为，
   * 但绝不能反过来把主动模式打死——那是本功能上线前没人要求过的失败态。
   */
  private readConsentVerdict(subject: SubjectKey | null): LessonConsentVerdict | null {
    if (!this.readLessonConsent) return null;
    try {
      return this.readLessonConsent(subject);
    } catch (err) {
      console.error('[active-mode] 读取本节课许可结论失败（按未干预处理）', err);
      return null;
    }
  }

  /**
   * 取当前科目的**触发方式选择集**（N07）。
   *
   * 读取口径交给共享契约 `resolveSubjectTriggers`（新字段优先 / 回落旧字段），
   * 唯一补充是「配置过没有」与旧 `always` 的保真：
   * - `resolveSubjectTriggers` 把旧 `'always'` 展开成三个检测源，那会让
   *   「只要上课就触发」退化成「必须检测到放映/白板才触发」——老师什么都没改却突然不触发了。
   *   所以旧 `'always'` 仍然按 `['always']` 原样保留（不要求检测）；
   * - 旧 `'off'` 单独记一位：它的文案是「触发为关闭」，与「一个都没勾」不是一回事。
   */
  private resolveSelection(s: Settings, subject: SubjectKey | null): TriggerSelection {
    if (!subject) return EMPTY_SELECTION;
    const newMap = s.activeSubjectTriggers;
    const hasNew =
      !!newMap && typeof newMap === 'object' && Object.prototype.hasOwnProperty.call(newMap, subject);
    // 列表清洗（去非法值 / 去重 / 稳定顺序）由共享契约负责，这里只做上面的语义补充
    const list: ActiveTrigger[] = resolveSubjectTriggers(s, subject);
    if (hasNew) return { configured: true, off: false, list };

    const legacyMap = s.activeSubjectModes;
    const legacyRaw: unknown =
      legacyMap && typeof legacyMap === 'object'
        ? (legacyMap as unknown as Record<string, unknown>)[subject]
        : undefined;
    if (legacyRaw === 'always') return { configured: true, off: false, list: ['always'] };
    if (legacyRaw === 'off') return { configured: true, off: true, list: [] };
    if (legacyRaw === 'ppt' || legacyRaw === 'seewo-whiteboard' || legacyRaw === 'seewo-visualizer') {
      return { configured: true, off: false, list };
    }
    // 没这一科 / 脏值：按「未配置」处理（绝不让 undefined 参与判定）
    return EMPTY_SELECTION;
  }

  /** 某个检测源此刻是否成立 */
  private detectHit(trigger: ActiveTrigger, det: DetectionState): boolean {
    if (trigger === 'seewo-whiteboard') return det.seewoWhiteboard === true;
    if (trigger === 'ppt') return det.ppt === true;
    if (trigger === 'seewo-visualizer') return det.seewoVisualizer === true;
    return false;
  }

  /**
   * 多选命中的判定（N07 核心）：**任一勾选项被检测到即触发**。
   *
   * 几个边角：
   * - 空选择集 → 不触发（老师一个都没勾，就该静静待着）；
   * - 含 `always`（旧语义）→ 直接成立，不看检测；
   * - 检测总开关关掉 → 勾了检测源也直接成立（沿用旧口径：老师关掉检测就是不希望软件盯桌面程序）；
   * - 多源同时命中 → 报 `DETECT_ORDER` 里的第一个，保证同一场景文案恒定。
   */
  private matchSelection(
    selection: TriggerSelection,
    det: DetectionState,
    detectBoardEnabled: boolean,
  ): { trigger: ActiveTrigger | null; resolved: boolean } {
    if (selection.list.length === 0) return { trigger: null, resolved: false };
    if (selection.list.includes('always')) return { trigger: 'always', resolved: true };
    const picked = DETECT_ORDER.filter((t) => selection.list.includes(t));
    if (picked.length === 0) return { trigger: null, resolved: false };
    if (!detectBoardEnabled) return { trigger: picked[0], resolved: true };
    const hit = picked.find((t) => this.detectHit(t, det));
    return hit ? { trigger: hit, resolved: true } : { trigger: picked[0], resolved: false };
  }

  /** ClassIsland 不可用时按检测到的程序选择通用触发源（优先白板、PPT、展台）。 */
  private detectedTrigger(det: DetectionState, detectBoardEnabled: boolean): ActiveTrigger | null {
    if (!detectBoardEnabled) return null;
    if (det.seewoWhiteboard) return 'seewo-whiteboard';
    if (det.ppt) return 'ppt';
    if (det.seewoVisualizer) return 'seewo-visualizer';
    return null;
  }

  /** 中文可读原因（按判定优先级，先给「为什么没启用」，启用时给正向提示） */
  private buildReason(
    s: Settings,
    classIslandAvailable: boolean,
    phase: ClassIslandPhase,
    subject: SubjectKey | null,
    selection: TriggerSelection,
    trigger: ActiveTrigger | null,
    resolved: boolean,
    consent: LessonConsentVerdict | null = null,
    debugOn = false,
    debugHit: ActiveTrigger | null = null,
  ): string {
    if (!s.activeMode) return '未开启主动模式';
    /**
     * Valpha-fix7：调试模式的分支要排在最前面。
     *
     * 为什么：这个模式的全部意义就是"不看课表"，而下面每一条判定（不在上课 / 未识别科目 /
     * 未配置触发方式）都建立在课表之上 —— 先报它们，老师会以为自己配错了，
     * 其实他开的就是"不看课表"的档。所以调试模式下必须**先说清楚现在是什么状态**：
     * 是"已按调试模式启用"，还是"调试模式开着，但还没读到 PPT"。
     *
     * 仍然先让「总开关没开」和「本节许可被拒」这两条优先（上面/下面各一条）：
     * 这两件事比调试模式更本质 —— 总开关关了什么都不该发生。
     */
    if (debugOn) {
      if (consent === 'denied') return '今天这个科目已选择不使用，本节不启用主动模式（调试模式不豁免此项）';
      if (debugHit == null) {
        return s.detectBoardEnabled !== true
          ? '调试模式：程序检测已关闭，读不到 PPT → 请打开「检测 PPT / 希沃白板 / 视频展台」'
          : '调试模式待命：还没读到 PPT 放映窗口（打开课件全屏放映即触发）';
      }
      const srcText =
        debugHit === 'ppt' ? 'PPT' : debugHit === 'seewo-whiteboard' ? '希沃白板' : '希沃视频展台';
      return `调试模式：已检测到${srcText}，不看课表直接启用主动模式`;
    }
    if (classIslandAvailable) {
      if (phase !== 'on-class') return '不在上课状态';
      if (subject == null) return '未识别到当前科目';
      /**
       * N07：科目侧的触发配置有三种「不触发」，文案必须分开说（否则老师不知道该去改哪里）：
       * - 没配置过 → 去设置里选一个；
       * - 显式关闭 / 一个都没勾 → 老师自己的决定，说成「未配置」会让人以为设置丢了。
       */
      if (!selection.configured) return '当前科目未配置触发方式';
      if (selection.off) return '当前科目触发为「关闭」';
      if (selection.list.length === 0) return '当前科目未选择触发方式';
    } else {
      if (!s.detectBoardEnabled) return '课堂状态源不可用，且程序检测已关闭，主动模式待命';
      if (trigger == null) return '课堂状态源不可用，等待检测到希沃白板、PPT 或视频展台';
    }
    // V1.10 许可闸门的 reason 排位（顺序本身是口径）：
    // - 排在「触发方式为关闭」之后：那是老师的明确配置，说明它比「本节没确认」更本质；
    // - 排在「检测类触发是否满足」之前：本节没确认是**待办**（老师要去点一下），
    //   而「未检测到 PPT，等待中」会让人以为再等等就好——把待办说成等待是错的。
    if (consent === 'denied') {
      /**
       * V1.0.0-alpha 审查查出：原文案是「本节课未确认使用，本节不启用主动模式」，
       * 但许可结论的粒度是**日期 + 科目**（`consentVerdict` 不含节次），
       * 拒绝后当天该科目所有后续节次都不会再弹、也不会启用 ——
       * 老师读到的「本节」与实际的「今天这一科」不符，会以为下一节还能用。
       * 改成如实描述影响范围。
       */
      return '今天这个科目已选择不使用，本节不启用主动模式';
    }
    if (!resolved) return this.waitingReason(selection, trigger);
    // active === true
    if (trigger === 'always') return '主动模式已启用';
    /**
     * V1.0.0-alpha 审查查出：检测开关关掉时，`matchSelection` 一律返回成立（不做检测），
     * 但这里仍无条件写「检测到 X」—— 实际没有任何检测发生，属于**对老师撒谎**
     * （他关掉检测就是为了不让软件盯着桌面程序，结果文案说它盯着了）。
     */
    if (!s.detectBoardEnabled) return '主动模式已启用（程序检测已关闭，按科目设置直接启用）';
    if (trigger === 'seewo-whiteboard') return '检测到希沃白板，主动模式已启用';
    if (trigger === 'ppt') return '检测到 PPT 打开，主动模式已启用';
    if (trigger === 'seewo-visualizer') return '检测到希沃视频展台，主动模式已启用';
    return '主动模式已启用';
  }

  /**
   * 「勾了但没检测到」的等待文案（N07 多选）。
   *
   * 单选时逐字沿用老文案（老用户/老测试的口径不变）；多选时把**勾了哪几个**说出来——
   * 否则老师只会看到「未检测到 PPT，等待中」，却不知道自己还勾了白板、也看不出该开哪个。
   */
  private waitingReason(selection: TriggerSelection, trigger: ActiveTrigger | null): string {
    const picked = DETECT_ORDER.filter((t) => selection.list.includes(t));
    if (picked.length <= 1) {
      const only = trigger ?? picked[0] ?? null;
      if (only === 'seewo-whiteboard') return '未检测到希沃白板，等待中';
      if (only === 'ppt') return '未检测到 PPT，等待中';
      return '未检测到希沃视频展台，等待中';
    }
    return `未检测到选中的检测源（${triggerLabelsOf(selection.list)}），等待中`;
  }

  private changed(next: ActiveModeState): boolean {
    const cur = this.state.machine;
    const nxt = next.machine;
    const machineChanged = !cur || !nxt ? cur !== nxt : cur.phase !== nxt.phase || cur.trigger !== nxt.trigger;
    return (
      next.active !== this.state.active ||
      next.phase !== this.state.phase ||
      next.subject !== this.state.subject ||
      next.trigger !== this.state.trigger ||
      next.reason !== this.state.reason ||
      next.questionDetected !== this.state.questionDetected ||
      machineChanged
    );
  }

  private emit(state: ActiveModeState): void {
    for (const cb of this.listeners) {
      try {
        cb(state);
      } catch (err) {
        console.error('[active-mode] 状态回调异常', err);
      }
    }
  }
}
