/**
 * 主动模式状态机（R12）。
 *
 * ## 为什么要有这个文件
 *
 * 用户对主动模式的评价是「**一点也没做**」。核实后发现他说得对：
 * `ActiveModeState` 当时只有 `{active, phase, subject, trigger, reason, questionDetected}` ——
 * 那只是「现在是不是在上课 + 检测到什么」，**没有**「检测到之后球该干什么、
 * 点了之后进哪个阶段、老师关掉之后怎么恢复」这一整套流程。
 *
 * 本文件就是那套流程：**九个状态 + 十四个事件 + 七条不变量**。
 *
 * ## 设计约束（三条，都是为了让它能被单测钉死）
 *
 * 1. **纯函数**：`reduce(state, event)` 零副作用、零 IO、不读时钟（时间从事件里来）。
 * 2. **只产 effect，不做动作**：要截屏就返回 `{type:'capture'}`，由调用方去截。
 *    这样状态机可以在 `node --test` 里跑，不需要 electron。
 * 3. **不合法的事件不报错，只忽略**：返回原状态 + `ignored: true`。
 *    因为真实世界里事件乱序是常态（切页、断网、用户连点），崩掉比忽略更糟。
 */

/** 触发源：检测到什么类型的内容 */
export type TriggerKind =
  | 'ppt-slideshow'
  | 'seewo-courseware'
  | 'seewo-visualizer'
  | 'undefined-screen';

/** 九个状态 */
export type MachinePhase =
  | 'OFF'
  | 'ARMED'
  | 'IN_CLASS'
  | 'READY'
  | 'CAPTURING'
  | 'ANALYZING'
  | 'RESULT'
  | 'DISMISSED'
  | 'ERROR';

/** 生成出来的产物（这里是形状描述，不含业务数据） */
export interface MachineArtifact {
  /** 产物类型：模型/动画/结构化提纲 */
  kind: 'diagram' | 'model' | 'animation' | 'outline';
  /** 来源锚点，便于教师回看「这是哪一屏、几点」 */
  sourceAt: number;
}

export type MachineEvent =
  | { type: 'modeEnabled'; inClass: boolean }
  | { type: 'modeDisabled' }
  | { type: 'lessonStart' }
  | { type: 'lessonEnd' }
  | { type: 'triggerDetected'; kind: TriggerKind }
  | { type: 'triggerLost'; at: number }
  | { type: 'tick'; at: number }
  | { type: 'teacherTap' }
  | { type: 'captureDone'; imagePath: string }
  | { type: 'captureFail'; reason: string }
  | { type: 'analysisDone'; artifact: MachineArtifact }
  | { type: 'analysisFail'; reason: string }
  | { type: 'teacherDismiss' }
  | { type: 'teacherFollowUp'; text: string }
  | { type: 'settingsChanged' };

export type MachineEffect =
  | { type: 'capture' }
  | { type: 'analyze'; followUp?: string }
  | { type: 'log'; level: 'info' | 'warn'; message: string }
  | { type: 'stopVoice' }
  | { type: 'clearBadge' }
  | { type: 'announceReady'; kind: TriggerKind };

export interface MachineState {
  phase: MachinePhase;
  /** 当前检测到的触发源 */
  trigger: TriggerKind | null;
  /**
   * `triggerLost` 之后的宽限截止时刻。
   * 为什么要宽限：老师切一页 PPT 的瞬间，放映窗口可能短暂失焦，
   * 立刻回落会让球的提示动画闪烁。3s 是「足够跨过一次切页、又不会显得迟钝」的值。
   */
  lostDeadline: number | null;
  /** 本节点是否已被老师关闭（关闭后本节点不再自动提示，换题可重新进 READY） */
  dismissedThisTrigger: boolean;
  lastArtifact: MachineArtifact | null;
  lastError: string | null;
}

export interface ReduceResult {
  next: MachineState;
  effects: MachineEffect[];
  /** 事件被忽略（状态不允许）时为 true。用于断言「不该发生的事没发生」 */
  ignored: boolean;
}

/** triggerLost 的宽限期（毫秒） */
export const TRIGGER_LOST_GRACE_MS = 3000;

export const INITIAL_STATE: MachineState = {
  phase: 'OFF',
  trigger: null,
  lostDeadline: null,
  dismissedThisTrigger: false,
  lastArtifact: null,
  lastError: null,
};

/** 这些阶段下老师点球应该走「普通球逻辑」，不该被主动模式劫持 */
const PASSIVE_PHASES: readonly MachinePhase[] = ['OFF', 'ARMED', 'IN_CLASS', 'DISMISSED'];

function ok(next: MachineState, effects: MachineEffect[] = []): ReduceResult {
  return { next, effects, ignored: false };
}

function ignore(state: MachineState, reason: string): ReduceResult {
  return {
    next: state,
    effects: [{ type: 'log', level: 'warn', message: `忽略事件：${reason}` }],
    ignored: true,
  };
}

/**
 * 状态机主函数。
 *
 * `at` 只从事件里取（`triggerLost` / `tick` 自带），不读 `Date.now()` ——
 * 保证同样的输入永远得到同样的输出，单测不用 mock 时钟。
 */
export function reduce(state: MachineState, event: MachineEvent): ReduceResult {
  switch (event.type) {
    /* ---------- 开关 ---------- */
    case 'modeEnabled':
      if (state.phase !== 'OFF') return ignore(state, '主动模式已经开着');
      return ok({
        ...INITIAL_STATE,
        phase: event.inClass ? 'IN_CLASS' : 'ARMED',
      });

    case 'modeDisabled':
      // 任意状态都能关
      return ok({ ...INITIAL_STATE, phase: 'OFF' }, [
        { type: 'clearBadge' },
        { type: 'stopVoice' },
        { type: 'log', level: 'info', message: '主动模式已关闭' },
      ]);

    /* ---------- 课堂边界 ---------- */
    case 'lessonStart':
      if (state.phase === 'OFF') return ignore(state, '主动模式没开');
      return ok(
        { ...state, phase: 'IN_CLASS', dismissedThisTrigger: false, lostDeadline: null },
        [{ type: 'log', level: 'info', message: '上课开始' }],
      );

    case 'lessonEnd':
      if (state.phase === 'OFF') return ignore(state, '主动模式没开');
      return ok(
        {
          ...state,
          phase: 'ARMED',
          trigger: null,
          lostDeadline: null,
          dismissedThisTrigger: false,
          lastError: null,
        },
        [
          { type: 'stopVoice' },
          { type: 'clearBadge' },
          { type: 'log', level: 'info', message: '下课：停识别与语音' },
        ],
      );

    /* ---------- 检测 ---------- */
    case 'triggerDetected': {
      if (state.phase === 'OFF' || state.phase === 'ARMED') {
        // 不变量 1：非上课时段不进 READY（即便检测到放映）
        return ignore(state, '不在上课时段，不进入就绪态');
      }
      if (state.phase === 'DISMISSED') {
        // 本节点被关过：只有「换了一个触发源」才重新提示？
        // 按规格：换页/换题可重新进 READY。这里用「同 kind 不重复提示、换了 kind 就提示」
        // 作为最小可用判据；真正的「换题」需要内容比对，属于后续增强。
        if (state.trigger === event.kind) return ignore(state, '本节点已关闭，同一触发源不重复提示');
        return ok(
          {
            ...state,
            phase: 'READY',
            trigger: event.kind,
            dismissedThisTrigger: false,
            lostDeadline: null,
          },
          [{ type: 'announceReady', kind: event.kind }],
        );
      }
      if (state.phase === 'IN_CLASS' || state.phase === 'READY') {
        return ok(
          { ...state, phase: 'READY', trigger: event.kind, lostDeadline: null },
          state.phase === 'IN_CLASS' ? [{ type: 'announceReady', kind: event.kind }] : [],
        );
      }
      // CAPTURING/ANALYZING/RESULT/ERROR 期间的新检测不打断当前流程
      return ignore(state, `当前阶段 ${state.phase} 不处理新的检测`);
    }

    case 'triggerLost': {
      if (state.phase !== 'READY') return ignore(state, '不在就绪态，无需处理丢失');
      // 进入宽限期，真正回落交给 tick
      return ok({ ...state, lostDeadline: event.at + TRIGGER_LOST_GRACE_MS });
    }

    case 'tick': {
      if (state.phase !== 'READY' || state.lostDeadline === null) return ok(state);
      if (event.at < state.lostDeadline) return ok(state); // 还在宽限内
      return ok(
        { ...state, phase: 'IN_CLASS', trigger: null, lostDeadline: null },
        [{ type: 'log', level: 'info', message: '放映结束超过宽限期，回到上课待命' }],
      );
    }

    /* ---------- 教师操作 ---------- */
    case 'teacherTap':
      // 不变量 3：点击才截屏。只有 READY 能进 CAPTURING
      if (state.phase !== 'READY') {
        return ignore(state, `阶段 ${state.phase} 不允许截屏（只有 READY 可以）`);
      }
      return ok({ ...state, phase: 'CAPTURING', lostDeadline: null }, [
        { type: 'capture' },
        { type: 'log', level: 'info', message: '教师点击，开始截屏' },
      ]);

    case 'captureDone':
      if (state.phase !== 'CAPTURING') return ignore(state, '不在截屏阶段');
      return ok({ ...state, phase: 'ANALYZING', lastError: null }, [{ type: 'analyze' }]);

    case 'captureFail':
      if (state.phase !== 'CAPTURING') return ignore(state, '不在截屏阶段');
      // 不变量 7：失败回到可用状态，不卡在转圈
      return ok(
        { ...state, phase: 'ERROR', lastError: `截屏失败：${event.reason}` },
        [{ type: 'log', level: 'warn', message: `截屏失败：${event.reason}` }],
      );

    case 'analysisDone':
      if (state.phase !== 'ANALYZING') return ignore(state, '不在分析阶段');
      return ok(
        { ...state, phase: 'RESULT', lastArtifact: event.artifact, lastError: null },
        [{ type: 'log', level: 'info', message: '产物已生成' }],
      );

    case 'analysisFail':
      if (state.phase !== 'ANALYZING') return ignore(state, '不在分析阶段');
      return ok(
        { ...state, phase: 'ERROR', lastError: `生成失败：${event.reason}` },
        [{ type: 'log', level: 'warn', message: `生成失败：${event.reason}` }],
      );

    case 'teacherDismiss':
      if (state.phase !== 'RESULT' && state.phase !== 'READY') {
        return ignore(state, `阶段 ${state.phase} 无需关闭`);
      }
      // 不变量 5：关闭后本节点不再骚扰
      return ok(
        { ...state, phase: 'DISMISSED', dismissedThisTrigger: true, lostDeadline: null },
        [
          { type: 'clearBadge' },
          { type: 'log', level: 'info', message: '教师关闭了本次提示' },
        ],
      );

    case 'teacherFollowUp':
      if (state.phase !== 'RESULT') return ignore(state, '只有出结果后才能追问');
      return ok({ ...state, phase: 'ANALYZING' }, [
        { type: 'analyze', followUp: event.text },
      ]);

    case 'settingsChanged':
      // 不变量 13：设置变化只影响 canListen 与布局，不改业务状态
      return ok(state);

    default:
      return ignore(state, '未知事件');
  }
}

/** 老师此刻点球，是否该走主动模式（而不是普通球逻辑） */
export function activeModeConsumesTap(state: MachineState): boolean {
  return !PASSIVE_PHASES.includes(state.phase);
}

/* ============================================================ */
/* R20/R21：语音与识别的门控                                     */
/* ============================================================ */

export interface ListenGateInput {
  /** 是否兼容模式（无 ClassIsland / 课表不可用时的降级形态） */
  compatMode: boolean;
  /** 是否在上课时段 */
  inClass: boolean;
  /** 用户是否显式开启了语音 */
  userEnabled: boolean;
}

/**
 * R20 的三条件：**兼容模式 + 上课时段 + 用户显式开启**，缺一即不采集。
 *
 * 为什么语音只在兼容模式：完整模式下有课表与检测，语音是冗余的（还占麦克风）；
 * 兼容模式没有课表，听声是唯一能知道「讲到哪」的手段。
 */
export function canListenVoice(input: ListenGateInput): boolean {
  return input.compatMode && input.inClass && input.userEnabled;
}

/**
 * R21：兼容模式下「识别」也只在上课时段启用；
 * 完整模式有课表，识别可以常开（它本来就跟着检测走）。
 */
export function canRunRecognition(input: Omit<ListenGateInput, 'userEnabled'>): boolean {
  if (!input.compatMode) return true;
  return input.inClass;
}

/* ============================================================ */
/* 答案护栏（不变量 4）                                          */
/* ============================================================ */

/**
 * 命中这些模式就判定为「给出了答案」。
 *
 * ## 为什么「= 数值」不能裸拦（这条被单测抓过）
 *
 * 第一版写的是 `/(?:^|[^=])=\s*-?\d+/`，结果把
 * **「由勾股定理得 AB = 5」** 也拦了 —— 那是**过程性赋值**（导出已知量），
 * 不是结论。而 R12 明确要求「好例保留、坏例拦截」，误拦等于把有用的步骤也藏了。
 *
 * 所以这里只拦两类：
 * - 「结论性引导词 + 等号」：解得/所以/因此/故/则
 * - 「**句首**单个变量 = 数值」：`x = 3` 独立成句算结论，
 *   而 `AB = 5`（变量前还有字母）不算 —— 用 `(?:^|[。；！？\n])` 卡句首边界。
 */
const ANSWER_PATTERNS: readonly RegExp[] = [
  /答案是|正确答案|故选|应选|所以选/,
  /(?:^|[^A-Za-z])选\s*[ABCD]\b/i,
  /(?:解得|所以|因此|故|则)[^。；\n]{0,12}=/,
  /最终结果|结论是/,
  // 句首的单变量赋值：x = 3 / y=-1
  /(?:^|[。；！？\n])\s*[a-zA-Z]\s*=\s*-?\d/,
];

/**
 * 过滤产物文本里的答案。
 *
 * R12 不变量 4：产物只能是「动态模型 / 分解动画 / 分步可视化」，
 * 不能出现最终数值答案、选项字母、结论句。
 *
 * 注意这里**不是**在猜模型会不会给答案 —— 是在模型已经给了的情况下**拦下来**。
 * 所以只要命中就整段替换成提示语，而不是「删掉那半句」（删半句容易留下残缺结论）。
 */
export function filterAnswer(text: string): { text: string; blocked: boolean } {
  const raw = typeof text === 'string' ? text : '';
  if (!raw.trim()) return { text: raw, blocked: false };
  for (const re of ANSWER_PATTERNS) {
    if (re.test(raw)) {
      return { text: '这一段包含结论性内容，已隐藏。可以看图中的关键步骤，或换个问法。', blocked: true };
    }
  }
  return { text: raw, blocked: false };
}
