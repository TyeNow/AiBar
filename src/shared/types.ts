/**
 * AiBAR 三层唯一契约源：数据类型 + IPC channel 常量 + WindowCommand + 事件载荷映射 + preload API 签名。
 * main / preload / renderer 共用本文件；禁止在契约之外散落 channel 字面量（§9 约定 1）。
 * 依据：ARCHITECTURE.md §3 数据模型、§5 IPC 契约。
 */

// ============ 枚举与字面量类型 ============

/** 窗口角色：主进程按角色创建窗口，渲染层按角色挂载根组件 */
export type WindowRole =
  | 'ball'
  | 'minibar'
  | 'live'
  | 'overlay'
  | 'settings'
  | 'sticky'
  | 'toast'
  /** V1.7 大屏通知条：反向推到一体机 / 教室大屏（下节器材清单、临时调课提醒） */
  | 'board'
  /**
   * Valpha-fix2 N13 摘要浮窗（360 宽、贴球、4s 自动收、不抢焦点）。
   *
   * 为什么不复用 `live`：用户明确要求「重构，不是实况窗」。实况窗承担会话管理，
   * 生命周期是"打开就一直挂着"；摘要是"有内容才冒出来、几秒就消失"，
   * 两者的 store、IPC 通道、焦点策略完全相反，硬合并会让两边都变难改。
   */
  | 'summary'
  /**
   * V1.10 本节课许可协议窗（520×340、置顶抢焦点）。
   * 为什么单独开一个窗口而不是复用 toast/board：这个弹窗要「抢焦点 + 最高置顶 + 前 5 秒不可点」，
   * 与那些「尽量别打扰」的浮层是相反的产品意图，混在同一个窗口里两边都做不好。
   */
  | 'consent'
  /**
   * Valpha-fix5 3D 可互动实验台（1100×720、有边框、可缩放、占任务栏）。
   *
   * 为什么必须是独立窗口而不是球窗里的浮层：老师要的是「能转、能调参数、有实时读数的
   * 3D 实验」，球窗是 96×96 的置顶穿透透明窗，之前那个 420px SVG 浮层物理上装不下
   * 视角控制 + 参数滑块 + 数值读数，而且点击穿透逻辑会把拖拽当成穿透事件吞掉。
   * 独立窗口还让 WebGL 拿到正常尺寸的画布和不被节流的 rAF（见 windows.ts 的 lab 分支）。
   */
  | 'lab';

/**
 * 界面形态：驱动 P6 界面适配指令的选择。
 * V1.8.4：划词气泡整体下线（SelectionBubble + 监听 + bubble 窗口已删），`bubble` 形态一并移除。
 */
export type Surface = 'minibar' | 'window';

/** 附件类型：截图 / 拖入文件（E1） */
export type AttachmentKind = 'screenshot' | 'image' | 'pdf' | 'document' | 'file';

export type MessageRole = 'user' | 'assistant';

/** 会话导出格式：Markdown / PDF / Word */
export type SessionExportFormat = 'md' | 'pdf' | 'docx';

/**
 * 导出用讲解卡片 DTO：跨层传参的最小结构。
 * 不直接引用 renderer/teaching 的 LectureCard，避免教学域类型穿透进 shared 契约层；
 * 字段与 LectureCard 对齐（id / title / conclusion / steps / createdAt）。
 */
export interface ExportCard {
  id: string;
  title: string;
  /** 结论摘要（= 最后一条助手消息） */
  conclusion: string;
  steps: Array<{
    /** question=题目 / explanation=图解讲解 / followup=追问 / conclusion=结论 */
    kind: 'question' | 'explanation' | 'followup' | 'conclusion';
    text: string;
    at: number;
  }>;
  createdAt: number;
}

/** P3 快捷动作（chips 与划词气泡共用）。v1.1.1 扩展：润色/改写/扩写/纠错 */
export type QuickAction =
  | 'explain'
  | 'translate'
  | 'summarize'
  | 'polish'
  | 'rewrite'
  | 'expand'
  | 'correct'
  | 'ask';

/** AI 模式：mock = 本地模拟引擎；api = OpenAI 兼容真实接口 */
export type AiMode = 'mock' | 'api';

/** 引用来源途径 */
export type QuoteVia = 'drag' | 'selection' | 'session';

/** 停靠边 */
export type Edge = 'top' | 'bottom' | 'left' | 'right';

/**
 * 球的情绪态（v1.2「让球活过来」）：目标是不看字就知道「该不该信」。
 * - idle      静息
 * - listening 聆听：用户正在输入框打字，球做极轻呼吸（1.00→1.03）
 * - thinking  思考中：弧慢转（~2.4s/圈）、细而流动
 * - confident 笃定：弧饱满、饱和、厚实
 * - uncertain 拿不准：弧变虚（虚线 + 低透明）
 * - error     出错：彗点变灰
 */
export type BallMood = 'idle' | 'listening' | 'thinking' | 'confident' | 'uncertain' | 'error';

/** 球态广播状态：v1.2 起以情绪态为准；保留 busy/pulse 两个 legacy 值兼容旧调用点 */
export type BallStatusState = BallMood | 'busy' | 'pulse';

/** set-ball-status 命令可用状态（v1.2 扩为完整情绪态） */
export type BallCommandState = BallStatusState;

/** 拖拽落点意图（v1.2 第 5/6 项）：复用 QuickAction，另含 PDF 的全文总结 / 问某一页 */
export type DropIntent = QuickAction | 'summarizeAll' | 'askPage';

/** 素材包条目（v1.2 第 7 项）：一次投喂的一段文字或一张截图 / 一个文件 */
export interface MaterialItem {
  id: string;
  kind: 'text' | 'screenshot' | 'file';
  /** 列表与合并正文用的短标题（文字取片段，文件为文件名） */
  title: string;
  /** kind==='text' 时的原始文字 */
  text?: string;
  /** kind==='screenshot' | 'file' 时落盘的附件记录 */
  attachment?: Attachment;
  /** 该素材落点对应的意图（第 5/6 项） */
  intent: DropIntent;
  sourceApp?: string;
  createdAt: number;
}

export type ThemeMode = 'light' | 'dark' | 'system';
/** @deprecated V1.8.1 起主色轴由 `PaletteMode`（settings.palette）唯一承载；本类型仅为迁移旧配置保留 */
export type AccentMode = 'amber' | 'ink';
/**
 * 主题配色轴（V1.8.1 进契约）：与 `styles/tokens.css` 的 `[data-palette=…]` 令牌一一对应，
 * 是「主色 / 页面底色 / 球体 / 图表」的唯一真源。
 * - amber    琥珀金（默认）
 * - ink      墨蓝
 * - obsidian 曜石
 */
export type PaletteMode = 'amber' | 'ink' | 'obsidian';
export type BallStyle = 'halo' | 'porcelain' | 'squircle';
/** V1.3 球体材质：黑曜石（透光）/ 白瓷（哑光）/ 磨砂玻璃（半透） */
export type BallMaterial = 'obsidian' | 'porcelain' | 'frosted';
/** 页面主题（外观预设配色，data-page 驱动；default = 跟随 :root 令牌） */
export type PageTheme = 'default' | 'warm' | 'midnight' | 'azure';

/** 球悬停技能坞可配置项 key */
export type BallQuickKey = 'screenshot' | 'quickAsk' | 'recent' | 'settings';

/** 球悬停技能坞单项的用户配置（显隐 + 排序） */
export interface BallQuickAction {
  key: BallQuickKey;
  visible: boolean;
  order: number;
}

/** 自定义提示词模板（模板库 CRUD 单元） */
export interface PromptTemplate {
  id: string;
  name: string;
  text: string;
}

/* ============================================================ */
/* V1.11 回答风格：长度 / 语气两个维度 × 四个提问入口各一套          */
/* ============================================================ */

/**
 * 回答长度维度（三档）。
 *
 * 与「语气」正交：长度管「讲多少」，语气管「怎么讲」，老师可以分别调
 * （例如「长度=详细 + 语气=温柔鼓励」）。
 * - brief    简洁：先给结论，一两句话
 * - standard 标准：结论 + 2–3 条要点
 * - detailed 详细：原理 / 步骤 / 易错点都展开
 */
export type AnswerLength = 'brief' | 'standard' | 'detailed';

/**
 * 回答语气维度（三档）。
 * - neutral     中立：克制、就事论事
 * - encouraging 温柔鼓励：肯定在前、纠正靠后
 * - rigorous    专业严谨：术语准确、结论与依据分开
 */
export type AnswerTone = 'neutral' | 'encouraging' | 'rigorous';

/** 一套回答风格 = 长度 × 语气 */
export interface AnswerStyle {
  length: AnswerLength;
  tone: AnswerTone;
}

/**
 * 四个提问入口（各持一套风格，互不影响）。
 * - live       实况窗（悬浮球唤出的实时对话窗）
 * - quick      快问快答（迷你条）
 * - screenshot 截图提问（截图后带图问 AI）
 * - command    命令面板（Alt+K 直达指令）
 */
export type AnswerStyleEntry = 'live' | 'quick' | 'screenshot' | 'command';

/** 四个入口各一套风格（键齐全，缺失的入口按 `DEFAULT_ANSWER_STYLE` 回落） */
export type AnswerStyleMap = Record<AnswerStyleEntry, AnswerStyle>;

/**
 * 单入口的风格默认值：**简洁 + 中立**。
 *
 * 为什么是简洁：老师多是上课间隙扫一眼答案，先要结论。
 * 字段缺失（老用户盘上没有 `answerStyle`）时一律按这一套回落，绝不因缺字段报错。
 */
export const DEFAULT_ANSWER_STYLE: AnswerStyle = { length: 'brief', tone: 'neutral' };

/**
 * 四个入口的全量默认风格（`src/main/store.ts` 的 DEFAULT_SETTINGS 与渲染层回落共用一份）。
 * 逐入口展开而不是共用同一个对象引用：设置页写回时会造新对象，
 * 共享引用一旦被某处就地改过，四个入口会一起变——那正是「改一个入口、四个都跳」的根源。
 */
export const DEFAULT_ANSWER_STYLE_MAP: AnswerStyleMap = {
  live: { ...DEFAULT_ANSWER_STYLE },
  quick: { ...DEFAULT_ANSWER_STYLE },
  screenshot: { ...DEFAULT_ANSWER_STYLE },
  command: { ...DEFAULT_ANSWER_STYLE },
};

/**
 * 四个常用预设（产品口径）：本质是两个维度的常用组合，
 * 点一下即把该入口的「长度 + 语气」一起设过去；老师仍可再分别微调。
 */
export interface AnswerStylePreset {
  id: 'brief' | 'detailed' | 'encouraging' | 'rigorous';
  label: string;
  style: AnswerStyle;
}

export const ANSWER_STYLE_PRESETS: readonly AnswerStylePreset[] = [
  { id: 'brief', label: '简洁', style: { length: 'brief', tone: 'neutral' } },
  { id: 'detailed', label: '详细', style: { length: 'detailed', tone: 'neutral' } },
  { id: 'encouraging', label: '温柔鼓励', style: { length: 'standard', tone: 'encouraging' } },
  { id: 'rigorous', label: '专业严谨', style: { length: 'standard', tone: 'rigorous' } },
];

/**
 * 快捷键注册结果（决策 #49：冲突**不自动改**，只提示老师自己改）。
 *
 * 主进程在 `registerShortcuts()` 每次跑完（启动时一次 + 设置写回触发热绑后各一次）
 * 广播本事件。语义：
 * - `true`  = 注册成功，可用；
 * - `false` = 注册失败（被系统 / 其它软件占用，或加速键格式无效）；
 * - 字段缺失 / 整个事件没来 = **状态未知**，渲染层一律按「无冲突」处理，绝不假报警。
 */
export interface ShortcutsStatus {
  live: boolean;
  screenshot: boolean;
  quickAsk: boolean;
  command: boolean;
}

/** 浅深定时切换配置 */
export interface ThemeSchedule {
  enabled: boolean;
  /** 浅色生效时刻 HH:MM（本地时间） */
  lightTime: string;
  /** 深色生效时刻 HH:MM（本地时间） */
  darkTime: string;
}

// ============ classisland / 主动模式（V1.5） ============

/** 九大学科（classisland / 主动模式每科独立设置） */
export type SubjectKey =
  | 'chinese'
  | 'math'
  | 'english'
  | 'physics'
  | 'chemistry'
  | 'biology'
  | 'politics'
  | 'history'
  | 'geography';

/** 每科主动触发方式（五选项卡） */
export type ActiveTrigger = 'always' | 'seewo-whiteboard' | 'ppt' | 'seewo-visualizer' | 'off';

/**
 * Valpha-fix2 N09：课前预授权（上课前 120s 弹窗）的配置。
 *
 * 与「写入授权」是两件事：预授权只决定「本节课是否允许**尝试**改写」，
 * 真正写盘前仍然逐次弹结构化 diff。两者不要合并，否则会退化成「授权一次就永久同意」。
 */
export interface PreclassConsentSettings {
  /** 是否启用课前 120s 提醒（默认开，用户明确要求） */
  enabled: boolean;
  /** 提前量（秒）。默认 120；可在 60–300 之间夹取 */
  leadSeconds: number;
  /**
   * Valpha-fix7：老师点了「本节课不用」之后，**下一节课是否继续弹**。
   *
   * 默认 `false`，即维持历史口径「点拒绝 → 本节不再弹」（见 lesson-consent.ts 口径 5）。
   * 打开后：拒绝只对**当节**生效，下一节照常再问一次。
   *
   * 为什么默认保持 false：老师的拒绝是明确表达，默认尊重它；
   * 但确有老师希望「按节确认」（这节课不用不代表下一节也不用），所以做成显式开关。
   */
  askAgainNextLesson: boolean;
}

/**
 * Valpha-fix7：调试模式配置。
 *
 * 见 `Settings.debugMode` 的注释：这是「放宽课堂状态门」的显式开关，
 * 只为一个目的 —— 让「读到 PPT 就启动主动模式答疑」这条链在非上课时间也能跑通，
 * 便于验证图解实验。默认关，且界面上必须能被老师一眼看见。
 */
export interface DebugModeSettings {
  /** 是否启用调试模式（默认 false） */
  enabled: boolean;
  /**
   * 是否连「检测到 PPT」以外的检测源也一并放宽（白板 / 视频展台）。
   *
   * 默认 false：老师原话是「只要读到 PPT」，所以默认只放宽 PPT 这一路，
   * 白板 / 展台仍按各自科目配置走。需要连通测试时可打开。
   */
  includeWhiteboard: boolean;
}

/**
 * N05 / Valpha-fix7：每科课件改写幅度。
 *
 * ## 为什么从「不改 / 小改 / 大改」三档换成 1–5 档
 *
 * 三档的问题是两端都不够用：老师在 1–5 之间其实能分出「只改错别字」和
 * 「只把结论挖空」这种差别，而三档逼他在「小改（阈值 80，几乎不改）」和
 * 「大改（完全按学科基准，理科 deep）」之间二选一 —— 装上就说"调了没区别"。
 *
 * 现在的语义（**0 = 不改**，与 1–5 档并列，不是另一套开关）：
 *
 * | 档位 | 名称 | 改什么 | threshold | 知识点段 | 单形状字数上限 |
 * | --- | --- | --- | --- | --- | --- |
 * | 0 | 不改 | 一个字节都不动 | — | — | — |
 * | 1 | 极轻 | 只补错别字 / 标点 / 单位 | 88 | 保留 | 1000 |
 * | 2 | 较轻 | 答案块的措辞微调 | 78 | 保留 | 900 |
 * | 3 | 标准 | 挖空答案结论，讲解步骤保留 | 66 | 保留 | 800 |
 * | 4 | 较大 | 挖空答案 + 推导过程留白 | 56 | 可动 | 720 |
 * | 5 | 最大 | 按学科上限全开 | 45 | 可动 | 640 |
 *
 * 三条不变式（有测试钉着）：
 * 1. **单调**：档位越高，threshold 越小（越激进）、允许改的句子只多不少；
 * 2. **学科仍是上限**：文科（语文/英语）即使拉到 5 档，也不会把课文段落挖空 ——
 *    5 档只是"放到该学科允许的最大"，不是"无视学科"；
 * 3. **学段仍可再降一档**：小学（≤6 年级）取 `min(档位, 学科上限)` 后再降一档。
 */
export type PptRewriteLevel = 0 | 1 | 2 | 3 | 4 | 5;

export interface PptRewriteSettings {
  /** 九科各自的幅度（0=不改，1–5 由轻到重）。缺省全 0 —— 不动老师课件的安全默认 */
  bySubject: Record<SubjectKey, PptRewriteLevel>;
  /** N12：改写后给被改的 run 加深橙色高亮（默认开，让「改了什么」可见） */
  highlight: boolean;
  /**
   * fix3：静默改写。开 = 跳过「逐条确认」弹窗，直接备份→写入→回读→留回执。
   * 关闭（默认）= 保持逐次弹窗确认。安全默认，绝不悄悄改老师课件。
   * 可选字段：老配置对象里没有这一项时按 false 处理。
   */
  silent?: boolean;
  /**
   * fix3：球隐藏时仍允许改写。默认开 —— 改写走托盘/菜单命令，本来就不该依赖球可见。
   * 关掉后，球处于隐藏状态时改写会被明确拦下并提示（给需要「藏球就彻底别动」的老师）。
   */
  allowWhenBallHidden?: boolean;
}

/** N06：两条独立的隐藏球规则 */
export interface HideRulesSettings {
  /** 上课时段自动隐藏球（默认关，避免装完球消失吓到人） */
  duringClass: boolean;
  /** 这些程序运行/窗口标题命中时隐藏球（默认空列表） */
  programs: string[];
}

/**
 * N06：设置页「立即测试」的真实探针结果。
 *
 * 为什么要把诊断字段一起返回：只回一个 `hide: false`，老师分不清
 * 「规则没命中」和「窗口探针这一帧没数据」——后者**不能**当成没命中
 * （见 evaluateHideRules 的口径）。把 inClass / 窗口数 / 探针可用性一起摆出来，
 * 测试按钮才不会变成又一个「点了没反应」的假控件。
 */
export interface HideRuleProbeResult {
  hide: boolean;
  rule: 'during-class' | 'program' | null;
  /** 人话说明，直接上屏 */
  detail: string;
  /** 当前生效的程序规则条数 */
  programCount: number;
  /** 当前是否被判定为上课中 */
  inClass: boolean;
  /** 窗口快照是否可用；false 时程序规则不可判定 */
  windowsAvailable: boolean;
  /** 快照里的窗口数（含不可见窗口，仅用于诊断） */
  windowCount: number;
}

/** N13：摘要浮窗 */
export interface SummaryPopoverSettings {
  enabled: boolean;
  /** 自动收起时长（ms），夹取 2000–10000；0 = 常驻 */
  autoHideMs: number;
}

/** N14：被动模式（按球才动作的兜底路径） */
export interface PassiveModeSettings {
  enabled: boolean;
}

/** classisland 时间状态（disconnected=未检测到 classisland / 未连接） */
export type ClassIslandPhase = 'disconnected' | 'on-class' | 'breaking' | 'after-school';

/** classisland 完整状态：进程存在 + 时间状态 + 当前科目（每节课独立设置依赖 subject） */
export interface ClassIslandStatus {
  presence: boolean;
  phase: ClassIslandPhase;
  subject: SubjectKey | null;
}

/** 白板 / PPT / 视频展台 进程检测结果（主进程轮询） */
export interface DetectionState {
  /** PPT 是否**正在放映**（R13：进程在 + 有铺满显示器的放映窗口；探针不可用时回退为进程判定） */
  ppt: boolean;
  seewoWhiteboard: boolean;
  seewoVisualizer: boolean;
  /**
   * R13：窗口探针看到的「是否有放映窗口」。
   * `undefined` = 本次没探（没有放映类进程）或探针不可用，此时 `ppt` 回退为进程判定。
   */
  slideshow?: boolean;
  /** R13：窗口探针本身是否可用。`false` 说明已回退进程判定（诊断包里要看这一位） */
  probeOk?: boolean;
}

/** 主动模式运行时状态（主进程计算并广播） */
export interface ActiveModeState {
  active: boolean;
  phase: ClassIslandPhase;
  subject: SubjectKey | null;
  trigger: ActiveTrigger | null;
  reason: string;
  /** 理科：屏幕检测到题目，需突出「图解」强调动画 */
  questionDetected: boolean;
  /**
   * R12：主动模式状态机的当前相位。
   *
   * 与 `active` 的区别：`active` 回答「现在该不该起作用」（配置 + 课表 + 检测的推导结果），
   * 而 `machine.phase` 回答「这次交互走到哪一步了」（待命 / 就绪 / 截屏中 / 分析中 / 有结果 / 已关闭）。
   * 球面的动画、徽标上的「识别中」、以及老师点下去要不要被主动模式接管，都看这一位。
   *
   * 老版本主进程不广播它，所以是可选的；缺失时渲染层按"待命"处理。
   */
  machine?: {
    phase: import('./active-mode-machine').MachinePhase;
    trigger: import('./active-mode-machine').TriggerKind | null;
  };
}

/* ============================================================ */
/* V1.10 本节课许可协议（主动模式的前置告知）                      */
/* ============================================================ */

/**
 * 「今天哪几科已经问过」的持久记录（落盘在 app-state.json 的 `lessonConsent`）。
 *
 * 为什么要落盘而不是只记内存：老师会在课中重启 / 崩溃重启，若只在内存里，
 * 重启后同一节数学课会**再弹一次**——那是最容易被投诉的打扰（同一节课被问两遍）。
 * 粒度是「日期 + 科目」：`asked` 命中即当天不再问；`granted` 命中表示那一次老师点了「确认使用」，
 * 没进 `granted` 就说明点了「本节课不用」（本节不激活，但**不**写任何永久拒绝标志）。
 */
export interface LessonConsentMemory {
  /** 本地日期键 YYYY-MM-DD；与「今天」不一致即整份记录作废（跨天自动清零） */
  date: string;
  /** 该日期已弹过协议的主课（含尚未答复的那一次：先记后弹，进程被杀也不会重复问） */
  asked: SubjectKey[];
  /** 该日期点过「确认使用」的主课；`asked` 里有但这里没有 = 老师点了「本节课不用」 */
  granted: SubjectKey[];
}

/**
 * 主进程 → 许可协议窗的一次提问。
 * `requestId` 是这一轮提问的唯一标识：老师的答复必须原样带回，
 * 主进程据此把「上一节课的迟到答复」丢掉（见 src/main/lesson-consent.ts 的 validateConsentDecision）。
 */
export interface LessonConsentRequest {
  requestId: string;
  subject: SubjectKey;
  /** 学科中文名（弹窗上的 chip 用；主进程给，渲染层不自己查表） */
  subjectLabel: string;
  /** 第几节（1 起；取不到课表时为 0，弹窗据此不显示「第 N 节」） */
  lessonIndex: number;
  /** 触发当天的本地日期键 YYYY-MM-DD */
  date: string;
}

/**
 * 许可协议窗 → 主进程的答复。
 * 除了 accepted，还要把 `requestId` / `subject` / `lessonIndex` / `date` 一起带回：
 * 单靠 accepted 无法区分「这一节的答复」和「上一节迟到的答复」，而在课上迟到答复是会发生的
 * （老师点了按钮、IPC 恰好排在同一节课切换之后）。
 */
export interface LessonConsentDecision {
  requestId: string;
  accepted: boolean;
  /** 回带学科 key（与 request 同源；主进程比对不上即丢弃这条答复） */
  subject: string;
  lessonIndex: number;
  date: string;
}

/**
 * V1.8.4 ClassIsland 探测结果：自动探测本机已安装的 ClassIsland，
 * 或校验用户手填的目录是否可用，并直接解析出可导入的课表。
 */
export interface ClassIslandDetectResult {
  /** 是否找到了可用的 ClassIsland 数据 */
  found: boolean;
  /** 实际使用的目录（自动探测命中，或用户手填且校验通过） */
  dir: string;
  /** 目录可行性：能否读到课表数据 */
  feasible: boolean;
  /** 失败/成功原因（人话，直接展示给用户） */
  reason: string;
  /** 探测过的候选目录，便于用户理解与手动选择 */
  candidates: string[];
  /** 解析出的课表节次（找不到则为空数组） */
  lessons: ScheduleLesson[];
}

/**
 * V1.8.4 课表导入结果：把探测到的 ClassIsland 课表写进 AiBAR 课表后的回执。
 * `reason` 是人话，直接展示给用户（成功也一句，失败也一句）。
 */
export interface ClassIslandImportResult {
  ok: boolean;
  /** 实际写入的节次；失败为空数组 */
  lessons: ScheduleLesson[];
  reason: string;
}

/* ============================================================ */
/* V1.9 课表骨架（ClassIsland 作息当骨架）                          */
/* ============================================================ */

/**
 * ClassIsland `TimeLayout` 里的一个「上课」时间点（`TimeLayoutItem.TimeType == 0`）。
 *
 * 为什么只读时间点、不读整张课表：产品口径是「课表与时间的读取一律以 ClassIsland 为准，
 * AiBAR 不存第二份作息」。作息（几点上课、几节、每节多长）每学期只变一次，真正的差异
 * 只在科目——所以 AiBAR 借 ClassIsland 的时间点当骨架，按它展开出周一到周五的课表，
 * 自己不再维护一份作息参数，也就不会出现「AiBAR 的作息和 ClassIsland 对不上」。
 */
export interface ScheduleTimePoint {
  /** 开始 "HH:mm" */
  start: string;
  /** 结束 "HH:mm"（跨零点的夜课折回 "00:10" 这种当日写法） */
  end: string;
  /** 该时间点在 TimeLayout 里「上课」时段的序号（1 起，与 ClassIsland 的 Classes 下标一致） */
  index: number;
  /** 时间点上带的 DefaultClassId 解析出的科目；没带或认不出为 null（骨架留空，老师手填） */
  subject: SubjectKey | null;
  /** 认不出 SubjectKey 时保留的原始科目名（如「通用技术」）；没有为空串 */
  subjectName: string;
}

/**
 * `SCHEDULE_TIMELAYOUT` 的返回体：课表骨架的来源与时间点。
 *
 * `source` 只有两种，没有第三种：
 * - `'classisland'`：骨架来自 ClassIsland 的作息时间表（正常路径）；
 * - `'manual'`：没装 / 读不到 / 时间表里没有「上课」时段 → 让老师手填作息（回退路径）。
 * 绝不在这里编一套默认作息顶上去——那正是本版要删掉的东西。
 */
export interface ScheduleTimeLayoutResult {
  ok: boolean;
  source: 'classisland' | 'manual';
  /** 人话回执，成功失败都有一句，直接展示 */
  reason: string;
  /** ClassIsland 里的时间表名称；读不到为空串 */
  layoutName: string;
  points: ScheduleTimePoint[];
}

/**
 * 一条回收站记录的元信息。
 * 全部字段都落盘冗余保存一份：列表页只需要读它，不必为了显示「5 条消息」去解析整份会话。
 * （当前实现仍复用同一次读盘，但契约上列表只依赖 meta，将来换成索引文件不用改调用方。）
 */
export interface RecycleSessionMeta {
  /** 记录结构版本，见 RECYCLE_SCHEMA */
  schema: number;
  /** 会话 id（同时也是文件名主干） */
  id: string;
  /** 删除时的会话标题快照（会话本体以后可能被彻底删掉，标题要留住） */
  title: string;
  /** 删除时的消息条数（列表副信息） */
  messageCount: number;
  /** 会话最后一次被修改的时间（≠ 删除时间，用于「删除前的会话是什么时候的」） */
  sessionUpdatedAt: number;
  /** 进入回收站的时间，保留期从这里开始算 */
  deletedAt: number;
  /** 到期时间 = deletedAt + RECYCLE_RETENTION_MS，落盘冗余一份便于人工排查 */
  expiresAt: number;
}

/* ============================================================ */
/* V1.7 课表 / 主动推送 / 大屏通知                                */
/* ============================================================ */

/**
 * V1.12 课表来源：算「今天的课表」时**信谁**。
 *
 * - `imported`（默认）：用 `Settings.schedule.lessons` 里的导入快照 —— 老用户就是这个行为，
 *   升级后一行代码都不变。
 * - `classisland`：每次重算都重新读一遍 ClassIsland 档案 —— 老师在 ClassIsland 里改了课、
 *   当天临时调了课，AIBAR 跟着走（这正是 V1.12 要修的缺陷）。
 *
 * 字段缺失（老配置）一律按 `imported` 处理，绝不因为「升级了」就改变老用户的行为。
 */
export type ScheduleSource = 'imported' | 'classisland';

/** 课表里的一个节次（教师自录，或由 ClassIsland HTTP 桥接 / 课表包导入） */
export interface ScheduleLesson {
  id: string;
  /** 第几节（1 起） */
  index: number;
  /** 开始时间 "HH:mm"（24 小时制） */
  start: string;
  /** 结束时间 "HH:mm" */
  end: string;
  /** 科目；null 表示自习/空节 */
  subject: SubjectKey | null;
  /**
   * 原始科目名（从 ClassIsland 等外部来源导入时保留）。
   * 当 subject 为 null 但有这个名字时（如「通用技术」「班会」「体育」），
   * 渲染层优先显示这个名字，而不是一律当成「自习」——避免导入后科目名丢失。
   */
  subjectName?: string;
  /**
   * fix4：ClassIsland 官方 `TimeLayoutItem.TimeType`（0 上课 / 1 课间 / 2 分割线 / 3 行动）。
   * 有这个字段时，休息节按官方类型判定，不再靠 `subjectName` 关键词猜。
   * 老数据 / 手工课表没有该字段，判据自动回落，行为不变。
   */
  timeType?: number;
  /** fix4：官方 `TimeLayoutItem.BreakNameText`，非空即为课间节次 */
  breakName?: string;
  /** 班级，如「初二(3)班」 */
  className: string;
  /** 课题，如「浮力」 */
  topic: string;
  /** 星期：0=周日 … 6=周六；-1=每天都上 */
  weekday: number;
}

/** 单节课的状态：已讲 / 正在讲 / 待备（备课后）/ 未来 */
export type LessonState = 'done' | 'current' | 'next' | 'upcoming';

/** 今日课表的运行时快照（主进程按当前时间计算并广播） */
export interface ScheduleState {
  /** 课表开关（settings.schedule.enabled） */
  enabled: boolean;
  today: ScheduleLesson[];
  /** 每节课的当前状态，与 today 同序同长 */
  states: LessonState[];
  /** 当前正在讲的节次索引（1 起）；课间/无课为 0 */
  currentIndex: number;
  /** 下一节（当前无课时为接下来最近的一节） */
  next: ScheduleLesson | null;
  /** 距离下一节开始的分钟数；今天没有下一节为 null */
  minutesToNext: number | null;
  /** 由课表推导出的时间状态（on-class/breaking/after-school），未启用课表时为 disconnected */
  phase: ClassIslandPhase;
  /** 当前时间指示线在 [0,1] 区间的位置（按今日首末节起止跨度归一化），无课表时为 null */
  progress: number | null;
  /**
   * V1.12：本次「今天」的节次是从哪儿来的。
   * - `imported`：用 `Settings.schedule.lessons` 里的导入快照（老用户就是这个）。
   * - `classisland`：刚从 ClassIsland 档案重读（实时模式）。
   * 实时读取失败并回落到快照时，这里是 `imported`，同时 `liveError` 有一句人话原因。
   */
  source?: ScheduleSource;
  /** V1.12：今天的课表在 ClassIsland 里被临时调过（临时层课表 / 预定调课生效） */
  adjustedToday?: boolean;
  /** V1.12：课表含单双周/多周轮换（只有从 ClassIsland 读时才知道） */
  hasRotation?: boolean;
  /** V1.12：ClassIsland 里设了「临时启用的课表」（TempClassPlanId） */
  tempPlanDetected?: boolean;
  /** V1.12：实时重读失败、已回落到导入快照时的人话原因；null/未设 = 没有失败 */
  liveError?: string | null;
}

/** 大屏通知条（反向推给一体机 / 教室大屏） */
export interface BoardNotice {
  id: string;
  /** 标题，如「下节实验课器材清单」 */
  title: string;
  body: string;
  /** 语气：info 常规 / warn 提醒 / urgent 紧急调课 */
  tone: 'info' | 'warn' | 'urgent';
  /** 显示秒数（0=常驻直到手动关） */
  durationSec: number;
  ts: number;
}

/**
 * N13 摘要浮窗的内容。
 *
 * 用户要的是「一种安全手段：只在有修改内容时，从球那里弹出一个小窗口，展示推荐总结」。
 * 所以这个结构刻意只有**展示够用**的字段，不塞会话/上下文：
 * 它是一次性提示，不是对话界面。
 */
export interface SummaryPayload {
  /** 标题，如「本节课已改写 3 页 5 处」 */
  title: string;
  /** 摘要行，最多 3 条；**为空时整个浮窗不弹**（无内容不打扰） */
  lines: string[];
  /** 推荐总结（≤120 字），可空 */
  recommendation?: string;
  /** 脚注：时间 · 科目 · 「仅本地处理」 */
  footnote?: string;
  /** 是否显示「撤销这次」按钮（没有备份时不显示，避免点了没反应） */
  undoable?: boolean;
  /** 自动收起时长（ms）；0 = 常驻。缺省 4000，夹在 2000–10000 */
  autoHideMs?: number;
}

/* ============================================================ */
/* V1.8 课堂点名册（纪律三件套 T10/T11 实体）                     */
/* ============================================================ */

/** 一名学生 */
export interface Student {
  id: string;
  /** 姓名（唯一性不做强校验：真实班级会重名，靠 id 区分） */
  name: string;
  /** 学号/座号，可空 */
  no?: string;
}

/** 一个班的点名册 */
export interface ClassRoster {
  id: string;
  /** 班级名，如「初二(3)班」；与 ScheduleLesson.className 对齐，方便以后自动配对 */
  className: string;
  students: Student[];
  createdAt: number;
  updatedAt: number;
}

/** 备份内容分类（分内容备份） */
export type BackupContentKey = 'sessions' | 'prompts' | 'settings' | 'notes';

/** 一份已落盘的备份（供时间轴展示与一键回滚） */
export interface BackupEntry {
  /** 文件名（也是时间轴节点的标识） */
  file: string;
  /** 绝对路径 */
  path: string;
  /** 文件大小（字节） */
  size: number;
  /** 落盘时间戳 */
  ts: number;
  /** 该备份包含的内容分类 */
  contents: BackupContentKey[];
  /** 触发方式 */
  auto: boolean;
  /**
   * V1.8 T05b：元信息是否读得懂（JSON 合法且带 `_aibarBackup.contents` 声明）。
   * - `true`：这份备份自己说清了它装了什么，`contents` / `auto` 可信；`contents` 为空 = 声明为空。
   * - `false`：读不懂（文件损坏、非法 JSON、没有元信息头的老格式/外来文件）。**此时 contents
   *   恒为空数组，UI 不得渲染任何分类（不得显示「会话/提示词/设置/便签」），也不得显示
   *   自动/手动徽标**——老版本主进程就是不产出这个字段，渲染层按「缺失 = 不可读」处理。
   * 可选字段：向后兼容 v1.7 的主进程产物。
   */
  metaOk?: boolean;
  /** 会话条数等摘要（时间轴节点上显示的副信息） */
  summary?: { sessions?: number; prompts?: number; notes?: number };
}

/**
 * 恢复（导入备份）的结果：告诉调用方这份备份里有没有被打码的 Key。
 *
 * V1.8.5：手动「导出备份」的产物**必然**打码（三处 API Key 已清空），
 * 恢复后设置里的 Key 是空的 —— 调用方必须明确告知用户去「模型与 API」重新填写，
 * 否则用户会以为导入失败。`false` = 这份备份含明文 Key（自动备份 / 旧版本备份）。
 */
export interface RestoreOutcome {
  /** 该备份的模型 API Key 是否已被清空（手动导出件恒为 true） */
  secretsRedacted: boolean;
}

/**
 * 导入备份 IPC 的返回载荷（取消时为 null）。
 * `secretsRedacted` 透传自备份头，渲染层据此决定要不要补「请重新填写 Key」的提示。
 */
export interface ImportBackupResult extends RestoreOutcome {
  /** 备份文件的绝对路径 */
  path: string;
}

// ============ 诊断包（V1.8.5） ============

/**
 * 诊断报告里的运行环境信息。
 * 全部字段都是「取不到就写未知」的字符串/数字，不允许抛错——
 * 诊断包的价值在于「哪怕只有一半信息也有用」。
 */
export interface DiagnosticsRuntimeInfo {
  /** Electron 版本 */
  electron: string;
  /** Node 版本 */
  node: string;
  /** Chromium 版本 */
  chrome: string;
  /** 操作系统平台（如 win32） */
  platform: string;
  /** CPU 架构（如 x64） */
  arch: string;
  /** 操作系统版本 */
  osRelease: string;
  /** CPU 型号 */
  cpuModel: string;
  /** CPU 逻辑核心数 */
  cpuCount: number;
}

/** 诊断报告里的主进程内存占用（字节） */
export interface DiagnosticsMemoryInfo {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
}

/**
 * 诊断报告里的数据规模统计。
 * 读不到就是 null（**绝不用 0 冒充**）：null 与 0 的含义完全不同，
 * 0 是「确实没有」，null 是「读不到，不知道」。
 */
export interface DiagnosticsStats {
  /** 会话数 */
  sessions: number | null;
  /** 消息总数 */
  messages: number | null;
  /** 便签数 */
  notes: number | null;
}

/** 诊断报告里的课表快照 */
export interface DiagnosticsScheduleSnapshot {
  /** 课表总开关 */
  enabled: boolean;
  /** 课前准备提前量（分钟） */
  prepLeadMin: number;
  /** 节次列表 */
  lessons: ScheduleLesson[];
}

/** 诊断报告里的错误日志信息 */
export interface DiagnosticsErrorLogInfo {
  /** 错误日志文件路径（取不到时为空串） */
  path: string;
  /** 是否成功读到了日志内容 */
  available: boolean;
  /** 日志正文；没有记录时是一句说明而非报错 */
  content: string;
}

/**
 * 诊断报告（V1.8.5）。
 *
 * 这个结构最终会被写进 zip 交给用户发回给技术支持，因此：
 * - `settings` 是**已脱敏**的快照，三处 API Key 均为空字符串；
 * - 报告里任何字符串都不会出现 API Key 明文（脱敏有两道防线，见 diagnostics-report.ts）。
 */
export interface DiagnosticsReport {
  /** 采集时间（ISO 字符串） */
  collectedAt: string;
  /** 应用版本号 */
  appVersion: string;
  /** 运行环境信息 */
  runtime: DiagnosticsRuntimeInfo;
  /** 主进程内存占用（字节） */
  memory: DiagnosticsMemoryInfo;
  /** 脱敏后的配置快照 */
  settings: Record<string, unknown>;
  /** 数据规模统计 */
  stats: DiagnosticsStats;
  /** 最近一次课表快照；没有课表则为 null */
  schedule: DiagnosticsScheduleSnapshot | null;
  /** 错误日志 */
  errorLog: DiagnosticsErrorLogInfo;
  /**
   * R13：PPT 检测这次到底走的哪条判定路径。
   *
   * 为什么要进诊断包：老师反馈「不识别 PPT」时，光看 `ppt: false` 无法区分三种情况——
   * ① 进程真的不在；② 进程在但没有全屏放映窗口（R13 有意为之）；
   * ③ 窗口探针整体不可用（PowerShell 被策略禁掉）导致回退失败。
   * 三种情况要采取的动作完全不同，所以这三位必须随包带走。
   *
   * 可选：老版本产出的诊断包没有这个字段。
   */
  detection?: {
    ppt: boolean;
    seewoWhiteboard: boolean;
    seewoVisualizer: boolean;
    /** 探针看到的「有放映窗口」；null = 本次没探 */
    slideshow: boolean | null;
    /** 探针是否可用；false = 已回退进程判定 */
    probeOk: boolean | null;
    /** 命中的放映窗口描述（如 `POWERPNT.EXE#1234 screenClass`）；没命中为 null */
    slideshowWindow: string | null;
  };
}

/** 导出诊断包的结果（写盘成功后回传） */
export interface DiagnosticsArchiveResult {
  /** 落盘的绝对路径 */
  path: string;
  /** 归档字节数 */
  bytes: number;
  /** 归档内的文件个数 */
  fileCount: number;
}

// ============ 核心数据结构 ============

/** 附件：截图或拖入文件的持久化记录（二进制在 userData/aibar-files/） */
export interface Attachment {
  id: string;
  kind: AttachmentKind;
  name: string;
  path: string;
  size: number;
  width?: number;
  height?: number;
  sourceApp?: string;
  createdAt: number;
}

/** 引用卡快照：随消息持久化，保证历史回看时卡片不丢失 */
export interface QuoteRef {
  text: string;
  sourceApp: string;
  via: QuoteVia;
}

/** 消息：会话最小单元；streaming 期间 content 为增量累积值 */
export interface Message {
  id: string;
  role: MessageRole;
  content: string;
  streaming?: boolean;
  error?: string;
  quote?: QuoteRef;
  attachments?: Attachment[];
  action?: QuickAction;
  createdAt: number;
}

/**
 * 会话：实况窗的对话载体。
 *
 * 提问场景功能已下线，原 `lockedScene` 字段一并移除。**不做数据迁移**：
 * 旧会话 JSON 里多出来的 `lockedScene` / 消息上的 `scene` 在读取时被自然忽略，
 * 用户历史一条不删（类型是编译期的，运行期多余键不影响解析）。
 */
export interface Session {
  id: string;
  title: string;
  pinned: boolean;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
  /**
   * N15：会话幂等键，形如 `2026-11-03:adhoc` 或 `2026-11-03:lesson-<id>`。
   *
   * 为什么要它：用户报「未知原因产生大量新会话」。根因是创建点没有任何幂等判据——
   * 每次 ensureActiveSession / 窗口 focus / effect 重跑都会新建一条空会话，
   * 半小时能刷出几十条。有了 key 之后「同一节课只可能有一个会话」成为结构上的保证，
   * 而不是靠调用方自觉。
   *
   * 老会话没有这个字段（undefined），清理与迁移时按「无 key」处理，不强制补。
   */
  key?: string;
}

/** 会话摘要：历史抽屉列表用，避免全量消息加载 */
export interface SessionSummary {
  id: string;
  title: string;
  pinned: boolean;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

/** 设置：六组映射。默认值即设计文档决策。 */
export interface Settings {
  // —— 通用组 ——
  autoStart: boolean;
  closeToTray: boolean;
  clearHistoryOnQuit: boolean;
  selectionWatch: boolean;
  dockToLine: boolean;
  dockAutoHide: boolean;
  ballAlwaysVisible: boolean;
  /**
   * fix20 / F：点球判据诊断带。默认关闭 —— 它只在排查「为什么这次点球走实况窗」时打开，
   * 平时绝不占屏、不打扰课堂。开启后球窗右上角显示三个判据灯与落点结论。
   */
  ballDiagStrip?: boolean;
  /**
   * fix23 / 匿名用户信息收集：默认关闭。开启后只上报结构化计数
   * （版本 / 平台 / 学科 / 事件类型），服务端有白名单，任何题目原文、截图、
   * Key、姓名、学校都进不来。关掉时一个字节都不发。
   * 设置页的「匿名用户信息收集」开关就是这一项，不另设第二个字段（避免两处口径漂移）。
   */
  telemetryOptIn?: boolean;
  /**
   * fix23 / 同意上传题目样本：默认关闭。开启后才会把「结构合格」的场景
   * 按题目指纹（不可逆哈希）贡献到社区；不存题目原文、不存截图、不记账号。
   * 关掉或撤回后不再贡献。
   */
  shareQuestionSamples?: boolean;
  /** fix23 / 解题时优先从社区获得：默认开。命中就不调模型（0 token、0 等待）。 */
  communityFirst?: boolean;
  /** fix23：与账号无关的本地匿名 ID，用于贡献/撤回社区样本 */
  anonymousId?: string;
  /**
   * fix4：实况窗是否显示在任务栏。
   *
   * 上一轮把「显示在任务栏」误做在悬浮球上，老师原话：「不是球显示在任务栏，
   * 是实况窗设置要显示在任务栏！」——控制对象必须是 role='live' 的那个窗口。
   * 默认 true（与 fix3 的静态行为一致，升级不改变现状），关掉则 setSkipTaskbar(true)。
   */
  liveShowInTaskbar: boolean;
  /**
   * Valpha-fix5：点球默认打开的 3D 实验。
   * 'auto' = 按课表科目自动选；也可直接存 lab-spec.ts 里的实验 id（老师固定讲某一节时用）。
   * 老配置没有这个字段由 mergeSettings 补 'auto'，行为与「按科目自动」一致。
   */
  labDefaultExperiment: string;
  /**
   * Valpha-fix6：点球时是否自动「读屏 → 按题生成实验」。
   *
   * true（默认）= 点球就截屏读题并按题目生成；没配 Key / 生成失败时回落内置实验。
   * false = 点球只打开内置实验台，想按题生成要显式点顶部的「让 AI 读题生成实验」。
   * 默认开是因为老师明确要求「点整个球就是按题目出实验」，但保留开关避免
   * 每节课都消耗一次模型调用。
   */
  labAutoAi: boolean;
  // —— 快捷键组（D18 用户可自定义；command = 命令面板）——
  shortcuts: {
    live: string;
    screenshot: string;
    quickAsk: string;
    command: string;
  };
  // —— 模型与 API 组 ——
  aiMode: AiMode;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  /**
   * V1.6.1 视觉（图像识别）模型独立配置：截图/图片理解、图解文字、视频识别专用。
   * 三个字段各自独立回落——baseUrl / apiKey 留空则用语言模型那一套，model 留空则用语言模型名。
   * 于是「DeepSeek 做语言 + Qwen 做视觉」互不干扰，且旧配置无需迁移即可继续运行。
   */
  visionApi: { baseUrl: string; apiKey: string; model: string };
  /**
   * fix4：图解（SVG 演示）模型**独立**配置。
   *
   * 老师原话：「图解模型的 API key 呢？图解模型与上面的模型应该一样支持选择模型，填写 API key 什么的」。
   * 此前 `generateDiagramSvg` 走 `ai.complete` → 硬编码 `configFor('vision')`，图解只能借视觉模型的
   * 地址/Key/模型，设置页里连一个能填 Key 的框都没有（只写了「沿用上面的语言模型」）。
   *
   * 现在三项都独立，回落顺序：diagramApi → visionApi → 主模型（沿用 configFor 的同源 Key 纪律）。
   * 老配置没有这个字段 → mergeSettings 补空对象 → 行为与升级前完全一致。
   */
  diagramApi: { baseUrl: string; apiKey: string; model: string };
  /**
   * 云端 AI 网关（Vbeta）：老师用**账号密码**登录（身份源可为 Halo），
   * 模型 / Key / 学科策略一律由网页后台集中配置，桌面端只拿只读的 `config`。
   * 终端不接触任何 Key，也不再提供模型下拉与 BYOK 输入框。
   * 与本地直连上游二选一：本项开启且已登录时，点球「按题生成」优先走云端。
   */
  cloud: {
    enabled: boolean;
    baseUrl: string;
    token: string;
    loginName: string;
    displayName: string;
    tenantName?: string;
    role: string;
    config: CloudRuntimeConfig | null;
  };
  /**
   * V1.8.4：最近一次「测试连接」的结论（落盘 + 广播）。
   * 设置首页「AI 连接」卡片与实况窗侧栏状态点都读它，因此跨窗口一致、重启后仍有效；
   * 里面的 model / baseUrl 与当前配置不一致时视为**已失效**（换了模型或地址就得重测）。
   * null / undefined = 从未校验。
   */
  aiTested?: AiTestRecord | null;
  translateTargetLang: string;
  polishStyle: string;
  // —— 外观组 ——
  theme: ThemeMode;
  /**
   * V1.8.1 主题配色：外观主色的**唯一真源**（写入 documentElement.dataset.palette，
   * 由 tokens.css 的 `[data-palette=…]` 三套完整配色驱动）。
   * 与 `pageTheme`（只管底色色温）正交，与 `accent`（已废弃，仅作迁移输入）互不干扰。
   */
  palette: PaletteMode;
  /**
   * @deprecated V1.8.1：四条外观轴抢同一个 `--accent` 导致「主色」控件被 palette 盖成死控件，
   * 该控件已下线，主色统一由 `palette` 承载。字段**保留不删**——老配置要靠它做迁移
   * （`mergeSettings` 会把 `accent: 'ink'` 折成 `palette: 'ink'`），删掉会让选过墨蓝的人升级后变色。
   */
  accent: AccentMode;
  pageTheme: PageTheme;
  /** V1.8.2 无障碍轴：高对比度模式（'high' 时由 tokens.css 的 [data-contrast='high'] 强化文字与描边） */
  contrast: 'normal' | 'high';
  /** V1.8.2 无障碍轴：全局字号缩放系数（0.9–1.25），写入 --fs-scale → 全部 --fs-N 等比缩放 */
  fontScale: number;
  ballStyle: BallStyle;
  /** V1.3 球体材质（黑曜石 / 白瓷 / 磨砂玻璃） */
  ballMaterial: BallMaterial;
  // —— 球自定义组（v1.1.1）——
  ballSize: number;
  ballOpacity: number;
  ballBreathe: boolean;
  // —— 个性化组 ——
  assistantName: string;
  // —— 提示词组 ——
  customSystemPrompt: string;
  promptTemplates: PromptTemplate[];
  activeTemplateId: string | null;
  /**
   * V1.11 回答风格：**长度 × 语气**两个维度，四个提问入口各一套（互不影响）。
   *
   * 可选字段（而不是必填）是有意的：老用户盘上的 settings.json 根本没有这一组，
   * 必填会让「读盘 → 类型」这条链在类型层面撒谎。渲染层一律按 `DEFAULT_ANSWER_STYLE`
   * 逐入口回落——缺哪个入口就回落哪个入口，缺整组就四个全回落。
   *
   * 写回约定：走局部补丁 `{ answerStyle: <四个入口齐全的完整 map> }`，
   * **不要**整体覆盖 settings（`mergeSettings` 目前对这一组是整体替换，不是逐入口合并）。
   */
  answerStyle?: AnswerStyleMap;
  // —— 场景与交互组 ——
  redactSensitive: boolean;
  /** V1.3 课堂只读模式：开启后禁止改动设置（防上课误触），仅允许关闭本模式 */
  classroomMode: boolean;
  // —— classisland / 主动模式组（V1.5）——
  /** classisland 兼容模式：贴到灵动岛折叠显示 + 阻尼 */
  classIslandCompat: boolean;
  /** 主动模式总开关 */
  activeMode: boolean;
  /** 检测 PPT / 希沃白板 / 视频展台（关闭后主动模式可直接启用或始终不启用） */
  detectBoardEnabled: boolean;
  /** 教师已授权修改 PPT 答案（文科「修改未展示答案」的前置） */
  pptAuthorized: boolean;
  /** 主动模式下禁用日常拖动等交互 */
  activeModeDisableDrag: boolean;
  /** 九科 × 五选项卡 触发方式 */
  activeSubjectModes: Record<SubjectKey, ActiveTrigger>;
  /**
   * Valpha-fix2 N07：每科触发方式改为**多选**（可同时勾 PPT + 白板 + 展台）。
   *
   * 与 `activeSubjectModes` 的关系：
   * - `activeSubjectModes` 是**旧字段**，语义单值，老配置与老读点仍可用；
   * - 本字段是**新真源**，非空时优先生效（`[]` = 该科不自动触发，`undefined` = 回落旧字段）；
   * - 迁移函数 `migrateSubjectTriggers()` 在 `src/shared/settings-migrate.ts`，
   *   纯函数、幂等，老值 `'ppt'` → `['ppt']`、`'always'` → 全选、`'off'` → `[]`。
   */
  activeSubjectTriggers?: Partial<Record<SubjectKey, ActiveTrigger[]>>;
  /** N05 课件改动幅度（每科 off/minor/major）+ N12 高亮开关 */
  pptRewrite?: PptRewriteSettings;
  /** N06 隐藏球的两条独立规则 */
  hideRules?: HideRulesSettings;
  /** N13 摘要浮窗 */
  summaryPopover?: SummaryPopoverSettings;
  /** N14 被动模式 */
  passiveMode?: PassiveModeSettings;
  /** N09 课前预授权 */
  preclassConsent?: PreclassConsentSettings;
  /**
   * Valpha-fix7：**调试模式**（老师明确要求：「无视 ClassIsland 上课，只要读到 PPT 就启动主动模式答疑」）。
   *
   * ## 它解决什么问题
   *
   * 图解实验 / 主动模式答疑的整条链路要经过三道门：主动模式开关 → 课堂状态源（课表在不在上课）
   * → 检测源（有没有 PPT / 白板 / 展台）。调这道链路时，老师往往不在真上课时间，
   * 或者干脆没装 ClassIsland —— 于是功能"看起来是坏的"，其实只是门没开。
   * 打开调试模式后：**课堂状态门被旁路**，只剩「主动模式已开 + 检测到 PPT」两个条件。
   *
   * ## 它**不**做什么（很重要，别指望它绕过这些）
   *
   * - 不绕过「课前许可协议」：弹不弹仍按产品口径（只主课 + 必须开主动模式），一字未改；
   * - 不绕过 PPT 写盘前的逐次确认：改写仍要老师点确认（除非另开静默改写）；
   * - 不改变 `activeMode` 总开关：调试模式不是"强制开启"，它只在总开关已开时放宽课堂状态门。
   *
   * 因为它是"放宽一道安全门"，界面上必须显眼：设置里有一条常驻提示，
   * 主动模式原因文案也会带「调试模式」前缀，老师随时看得出现在是放宽状态。
   */
  debugMode?: DebugModeSettings;
  /**
   * R07 主科（老师真正教的科目，可多选）。
   *
   * 语义：**任一选中科目命中即触发**。课表算出来当前这节是什么课，
   * 只要它落在 `mainSubjects` 里，就按上面 `activeSubjectModes` 的配置参与主动模式；
   * 不在里面的科目（例如班会上放的体育、自习）一律不触发。
   *
   * 为什么是数组而不是单选：一个老师常带 2 个班两个科目（甚至跨年级带三科），
   * 单选逼他二选一，另一科就永远不触发——这是 V1 里真实发生过的「配了没反应」。
   *
   * 存储迁移（R07）：老配置里可能只有单值的 `mainSubject: string`（或干脆没有这个键），
   * 读取点**统一**走 `renderer/components/settings/subjects.ts` 的 `resolveMainSubjects()`，
   * 不要在各自的消费点再写一套兼容——两处兼容迟早分叉。
   *
   * 可选是有意的：老用户盘上没有这个键，读取时按「空数组 = 不过滤」回落（升级不改行为）。
   */
  mainSubjects?: SubjectKey[];
  /** ClassIsland 状态源：HTTP 桥接地址（留空则仅做进程存在检测） */
  classIslandHttpUrl: string;
  /** 手动指定 ClassIsland 上课/下课状态（auto=自动检测） */
  classIslandManualPhase: 'auto' | ClassIslandPhase;
  /** 手动指定当前科目（auto=自动检测；未开状态源时用它让每科触发生效） */
  classIslandManualSubject: 'auto' | SubjectKey;
  /**
   * V1.8.4 ClassIsland 安装/数据目录：留空则自动探测常见目录；
   * 用户手填后作为探测首选，并做可行性校验（能不能读到课表）。
   */
  classIslandDirPath?: string;
  /**
   * 语音识别（主动模式听声 / 语音输入）：V1.6.1 起接口地址与 Key 独立配置，
   * 可单独接一家转写服务（如 OpenAI Whisper / 硅基流动 SenseVoice）；留空则回落语言模型。
   */
  voiceRecognition: { enabled: boolean; baseUrl: string; apiKey: string; model: string };
  /**
   * 图解图像生成（文生图兜底）。
   *
   * Valpha-fix8：不再硬性沿用语言模型的地址与 Key。
   *
   * 上一版只存 `model`，出图请求直接走 `configFor('chat')` —— 老师的语言模型是
   * DeepSeek / Moonshot 时，把 `Qwen/Qwen-Image-Edit` 或 `gpt-image-1` 发到那家
   * 根本不存在的 `/images/generations` 上，结果是 404 或一路超时。老师在设置里
   * 看到的却是「图解图像模型：Qwen/Qwen-Image-Edit」，看起来完全正常。
   *
   * 现在 `baseUrl` / `apiKey` 是本块**独立**的（与视觉、语音、图解 SVG 同样的口径）：
   * 留空 → 逐字段回落主语言模型（老配置行为不变）；填了 → 就用这一套。
   * 跨服务商（百炼出图 + DeepSeek 聊天）必须单独填 Key —— 两家 Key 不通用，
   * 拿 DeepSeek 的 Key 去百炼只会换回一个误导性的 401。
   */
  imageGen: { enabled: boolean; model: string; size: string; baseUrl?: string; apiKey?: string };
  /** V1.6 运行优先级（进程调度优先级；low/normal/high，设置中可配并持久化） */
  runPriority: 'low' | 'normal' | 'high';
  /** V1.6 自动备份：定时自动导出备份，保留最近 keepCount 份 */
  autoBackup: { enabled: boolean; intervalMin: number; keepCount: number };
  /** V1.7 分内容备份：只备份勾选的类别（有人只想备份提示词） */
  backupContent: BackupContentKey[];
  /** V1.7 空闲才备份：检测到 5 分钟无键鼠操作才落盘，绝不打断工作流 */
  backupIdleOnly: boolean;
  /** V1.7 课表：教师自录课表，主动模式据此判断「下节是什么」 */
  schedule: { enabled: boolean; lessons: ScheduleLesson[]; prepLeadMin: number };
  /**
   * V1.12 课表来源：算课表时信谁。
   * - `imported`（**默认值**）：用上面 `schedule.lessons` 这份导入快照。
   * - `classisland`：每次重算都重新读 ClassIsland 档案，ClassIsland 改了课就跟着变。
   *
   * 可选字段是有意的：老用户盘上的 settings.json 根本没有这个键，
   * 读取时按 `imported` 回落（见 main/schedule-service.ts 的 resolveScheduleSource），
   * 升级**不会**改变任何老用户的行为。默认值见 main/store.ts 的 DEFAULT_SETTINGS。
   */
  scheduleSource?: ScheduleSource;
  /** V1.7 课堂静默：上课时段球自动降为静音态（不弹窗、不呼吸，仅手动唤出） */
  quietInClass: boolean;
  // —— 引导组（首次启动引导；默认 false，详见 main/store.ts DEFAULT_SETTINGS；渲染层读取驱动 Onboarding）——
  onboarded?: boolean;
  ttsEnabled: boolean;
  /**
   * @deprecated V1.8.1 起不再是「麦克风按钮开关」——语音输入已统一走 `voiceRecognition` 云端转写
   * （Electron 里 Web Speech 拿不到构造器，旧路径根本不可用），按钮始终可用、未配置时给明确提示。
   * 字段保留只为兼容已落盘的 settings.json，UI 已移除对应开关，不再有任何代码消费它。
   */
  voiceInputEnabled: boolean;
  ocrEnabled: boolean;
  quickActions: BallQuickAction[];
  // —— 主题定时组 ——
  themeSchedule: ThemeSchedule;
  // —— 关于组（只读常量，运行时填充）——
  version: string;
}

/** 应用级持久状态：主进程持有，跨窗口共享 */
export interface AppState {
  activeSessionId: string | null;
  onboarded: boolean;
  ballPositions: Record<string, BallPlacement>;
  liveBounds: Record<string, Rect>;
  /** V1.7 桌面便签：此前便签只活在窗口里、关掉就没了，备份「便签」这一类因此无从谈起 */
  notes: StickyNote[];
  /**
   * V1.10 本节课许可协议「今天哪几科已问过」。
   * 落在 app-state 而不是 settings：它是运行时事实（今天问过没有），不是用户偏好；
   * 放 settings 会污染「用户配置」，也会被「恢复设置」类操作意外改写。
   */
  lessonConsent: LessonConsentMemory;
}

/** V1.7 一条桌面便签 */
export interface StickyNote {
  id: string;
  text: string;
  ts: number;
}

/** 球的位置记录；edge 存在表示处于停靠态 */
export interface BallPlacement {
  x: number;
  y: number;
  edge?: Edge;
}

/** 通用矩形（屏坐标） */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ============ AI 相关 ============

/** 多模态消息内容片段（OpenAI 兼容）：纯文本，或图片 URL（data URL） */
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

/** 引擎统一请求 */
export interface ChatRequest {
  surface: Surface;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string | ContentPart[] }>;
  signal?: AbortSignal;
}

export interface ApiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
}

export type ApiTestStatus = 'ok' | 'auth' | 'network' | 'notFound' | 'unknown';

export interface ApiTestResult {
  status: ApiTestStatus;
  message?: string;
}

/**
 * V1.8.4：一次「测试连接」的结论记录（落盘在 settings.aiTested）。
 *
 * 之前这个结论只存在渲染进程的内存 store 里，于是：设置窗测得通过、实况窗仍显示「AI 待验证」
 * （两个窗口是两个渲染进程，各一份内存），退出重进后又回到未校验。落盘后三处同源：
 * `model` / `baseUrl` 记录**校验当时**用的组合——用户一改配置就不匹配，自动失效要求重测。
 */
export interface AiTestRecord {
  status: ApiTestStatus;
  /** 校验时使用的模型名 */
  model: string;
  /** 校验时使用的接口地址 */
  baseUrl: string;
  /** 结论时间戳（Date.now()） */
  at: number;
}

/**
 * V1.8.4：模型能力维度。用户要求下拉「按功能过滤」而不是把 model 列表照抄一遍：
 * - chat     → 语言模型（对话/翻译/润色）
 * - vision   → 视觉模型（截图提问、图片理解，要求能吃图像输入）
 * - imagegen → 图解出图模型（要求能吐图像输出）
 */
export type ModelCapability = 'chat' | 'vision' | 'imagegen';

/**
 * GET /models 的单条模型条目（保留能力线索）。
 *
 * 为什么不再只回 id：用户反馈「语言模型下拉里混进了 Tongyi-MAI/Z-Image-Turbo 这类出图模型」，
 * 要按功能过滤就必须拿到能力信息。凡接口自带能力/模态字段的（实测 DeepSeek 会返回
 * `input_modalities` / `output_modalities` / `api_capabilities`）都原样透传到渲染层，
 * 由 `renderer/ai/model-capabilities.ts` 判定；接口不提供时（实测硅基流动只回
 * id/object/created/owned_by）那里另有名字兜底。
 */
export interface ModelInfo {
  id: string;
  /** 输入模态（接口提供才填）：如 ['text','image'] —— 含 image 即可用于视觉模型 */
  inputModalities?: string[];
  /** 输出模态（接口提供才填）：含 image 即具备出图能力 */
  outputModalities?: string[];
  /** 用途类型（部分厂商用 type / model_type 表示，如 'text-to-image'） */
  type?: string;
  /** 能力标签（部分厂商用 capabilities / tags 数组） */
  capabilities?: string[];
  /** 厂商标记（owned_by） */
  ownedBy?: string;
}

export type AiStreamErrorCode = 'network' | 'auth' | 'abort' | 'unknown';

/** 引擎统一错误 */
export class AiError extends Error {
  constructor(
    public code: AiStreamErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

// ============ IPC channel 常量（§5.1/5.2） ============

export const IPC = {
  // —— 渲染 → 主（invoke，见下方 INVOKE_CHANNELS 汇总数组）——
  SETTINGS_GET: 'aibar:settings:get',
  SETTINGS_SET: 'aibar:settings:set',
  SESSIONS_LIST: 'aibar:sessions:list',
  SESSION_GET: 'aibar:session:get',
  SESSION_CREATE: 'aibar:session:create',
  SESSION_RENAME: 'aibar:session:rename',
  SESSION_REMOVE: 'aibar:session:remove',
  SESSION_RESTORE: 'aibar:session:restore',
  SESSION_SET_ACTIVE: 'aibar:session:set-active',
  SESSION_EXPORT: 'aibar:session:export',
  SESSIONS_SEARCH: 'aibar:sessions:search',
  MESSAGE_APPEND: 'aibar:message:append',
  MESSAGE_UPDATE: 'aibar:message:update',
  ATTACHMENT_SAVE: 'aibar:attachment:save',
  ATTACHMENT_DATA_URL: 'aibar:attachment:data-url',
  CAPTURE_SCREENSHOT: 'aibar:capture:screenshot',
  APP_FOREGROUND_APP: 'aibar:app:foreground-app',
  APP_QUOTE_SCREEN: 'aibar:app:quote-screen',
  APP_QUIT: 'aibar:app:quit',
  APP_MINIMIZE_TO_TRAY: 'aibar:app:minimize-to-tray',
  APP_EXPORT_BACKUP: 'aibar:app:export-backup',
  APP_IMPORT_BACKUP: 'aibar:app:import-backup',
  /** V1.8.5 一键导出诊断包：设置页「关于」→ 导出诊断包（zip），返回落盘路径；用户取消为 null */
  APP_DIAGNOSTICS_EXPORT: 'aibar:app:diagnostics-export',
  WINDOW_COMMAND: 'aibar:window:command',
  AI_TEST_API: 'aibar:ai:test-api',
  AI_LIST_MODELS: 'aibar:ai:list-models',
  // —— Vbeta 云端：账号密码登录 + 后台只读配置 ——
  CLOUD_LOGIN: 'aibar:cloud:login',
  CLOUD_REGISTER: 'aibar:cloud:register',
  CLOUD_CONFIG: 'aibar:cloud:config',
  CLOUD_STATUS: 'aibar:cloud:status',
  CLOUD_LOGOUT: 'aibar:cloud:logout',
  /** fix19：只读用量看板（平台不设额度，只把消耗摊开给老师看） */
  CLOUD_USAGE: 'aibar:cloud:usage',
  /** fix20：跨设备同步（上传 / 恢复设置与课表；密钥字段由服务端剔除） */
  CLOUD_SYNC: 'aibar:cloud:sync',
  /** fix20：选通的轻量遥测（只发结构化指标，绝不带 Key / 题目原文） */
  CLOUD_REPORT: 'aibar:cloud:report',
  /**
   * fix20 / B：场景云库列表（我的 + 共享）。
   * 只读；场景正文由主进程拉，渲染层拿不到令牌。
   */
  CLOUD_SCENES: 'aibar:cloud:scenes',
  /** fix23：撤回自己贡献过的社区样本（凭本地匿名 ID，不需要账号身份） */
  CLOUD_COMMUNITY_WITHDRAW: 'aibar:cloud:community-withdraw',
  /**
   * fix20 / B：把云库里的一个场景载入实验台。
   * 渲染层只传场景 id，主进程去云端取正文、校验、再组装 LabSession 下发。
   */
  LAB_OPEN_SCENE: 'aibar:lab:open-scene',
  /**
   * fix21 / D：下载更新包（主进程下载 + 校验 sha256，渲染层只发指令、收进度）。
   */
  UPDATE_DOWNLOAD: 'aibar:update:download',
  /** fix21 / 校本知识库：我的资料列表（只读摘要） */
  CLOUD_KNOWLEDGE: 'aibar:cloud:knowledge',
  /** fix21 / D：主 → 渲染，更新下载进度 */
  UPDATE_PROGRESS: 'aibar:update:progress',
  /** fix20：点球判据实时诊断带（主进程 → 球窗口，默认关闭） */
  BALL_DIAG: 'aibar:ball:diag',
  AI_CHAT: 'aibar:ai:chat',
  AI_CHAT_ABORT: 'aibar:ai:chat-abort',
  // —— V1.5 classisland / 主动模式（invoke）——
  CLASSISLAND_STATUS: 'aibar:classisland:status',
  /** V1.8.4 探测本机已安装的 ClassIsland（自动探测 + 手填目录校验），返回可导入的课表 */
  CLASSISLAND_DETECT: 'aibar:classisland:detect',
  /** V1.8.4 把探测到的 ClassIsland 课表导入为 AiBAR 课表 */
  CLASSISLAND_IMPORT_SCHEDULE: 'aibar:classisland:import-schedule',
  DETECTION_STATUS: 'aibar:detection:status',
  ACTIVE_MODE_STATUS: 'aibar:active-mode:status',
  VOICE_TRANSCRIBE: 'aibar:voice:transcribe',
  // —— V1.6 右键菜单 ——
  /** 弹出应用菜单（与系统托盘菜单同源同构，保证右键=托盘） */
  APP_CONTEXT_MENU: 'aibar:app:context-menu',
  /** V1.6 统一通知：渲染层任意窗口调用，主进程投递到常驻 Toast 浮层窗 */
  APP_TOAST: 'aibar:app:toast',
  // —— V1.7（invoke）：课表 / 大屏通知 / 备份（与下方 INVOKE_CHANNELS 汇总一致）——
  SCHEDULE_GET: 'aibar:schedule:get',
  SCHEDULE_SET: 'aibar:schedule:set',
  /** V1.9 读取 ClassIsland 的 TimeLayout（作息时间表）当课表骨架；读不到 source='manual' */
  SCHEDULE_TIMELAYOUT: 'aibar:schedule:time-layout',
  /** 反向推一条通知到一体机大屏 */
  BOARD_NOTIFY: 'aibar:board:notify',
  BOARD_HIDE: 'aibar:board:hide',
  /** 已落盘备份清单（时间轴用） */
  BACKUP_LIST: 'aibar:backup:list',
  /** 一键回滚到某个备份版本 */
  BACKUP_RESTORE: 'aibar:backup:restore',

  /*
   * V1.0.0-alpha：「最近删除」的通道。
   *
   * 这三个方法（`store.listRecycledSessions` / `purgeRecycledSession` / `purgeExpiredRecycled`）
   * 与渲染层的 `recycle-client.ts` / `HistoryDrawer` 早就写完了，唯独主进程通道一直没接 ——
   * 于是老师打开历史抽屉的「最近删除」，看到的是
   * 「需要主进程通道（aibar:recycle:list）才能读取，当前版本尚未接线」这种内部术语，
   * 而「彻底删除」按钮点了必定抛错。
   * 现在把通道补齐，功能闭环。
   */
  RECYCLE_LIST: 'aibar:recycle:list',
  RECYCLE_PURGE: 'aibar:recycle:purge',
  RECYCLE_PURGE_EXPIRED: 'aibar:recycle:purge-expired',
  // —— V1.10 本节课许可协议（invoke）——
  /**
   * 许可窗拉「当前待答的那一次提问」。
   *
   * 为什么除了推送还要留一个拉取口：许可窗是**懒创建**的，第一次弹窗时窗口刚建、
   * 渲染层还没订阅上 `CONSENT_SHOW`，那一次推送必定丢（与命令面板/截图蒙层同一个时序坑）。
   * 推送 + 首帧拉一次，两条路都能把提问送到；只留推送则第一次弹窗会静默不显示。
   */
  CONSENT_PENDING: 'aibar:consent:pending',
  /** 许可窗回传老师的选择（带 requestId，主进程校验后才落账） */
  CONSENT_DECIDE: 'aibar:consent:decide',
  /**
   * N06：设置页「立即测试」→ 主进程现读窗口快照，报出这一刻是否命中隐藏规则。
   * 上一轮 `HideRuleService.probeNow()` 写好了却没有任何调用方，UI 只能做
   * 输入格式的表面校验。补上这条 invoke，测试按钮才报得出真实命中。
   */
  HIDE_RULES_PROBE: 'aibar:hide-rules:probe',
  /** N11：设置页「课件」→ 打开改写回执文件夹（目录不存在时先建出来） */
  RECEIPT_LOG_OPEN: 'aibar:receipt:open-log',
  /**
   * Valpha-fix7：设置页「课堂模式」→ **清除当前所有弹窗记忆**。
   *
   * 清掉四类：本节已拒绝 / 迟到进入的节次指纹、排队中的提问、以及落盘的
   * 「今天问过哪几科」。清完立刻补判一次，让「本来不弹」的课马上能弹。
   * 返回一句人话（清了几项），设置页直接上屏，不做假成功。
   */
  CONSENT_CLEAR_MEMORY: 'aibar:consent:clear-memory',
  // —— Valpha-fix5 3D 实验台（两条 invoke + 一条事件）——
  /**
   * 实验台窗口首帧主动拉「当前该演示哪个实验」。
   * 与 CONSENT_PENDING 同款：窗口是懒创建的，主进程第一次推送大概率早于渲染层订阅，
   * 只靠推送会白屏。推送 + 首帧拉一次 + did-finish-load 补发，三条路互补。
   */
  LAB_GET_SPEC: 'aibar:lab:get-spec',
  /** 实验台上的「让 AI 按屏幕选题」按钮：老师主动触发一次，不自动烧 API 额度 */
  LAB_AI_PICK: 'aibar:lab:ai-pick',
  /** 主 → 实验台：切实验 / 覆盖参数（本地确定性实验或 AI 选题结果） */
  LAB_SPEC: 'aibar:lab:spec',
  /**
   * Valpha-fix16：主 → 实验台「叉掉题解并停止」。
   *
   * 老师点 × 时主进程先取消在途的按题生成，再广播这一条：渲染层停播放 / 停 rAF /
   * 停动画，随后窗口才被收起。下一次重新打开实验台由新的 LAB_SPEC 恢复播放。
   */
  LAB_STOP: 'aibar:lab:stop',
  // —— 主 → 渲染（事件，见下方 EVENT_CHANNELS 汇总数组）——
  SETTINGS_CHANGED: 'aibar:settings:changed',
  /** V1.8.5 设置窗深链：主进程把要跳转的分组推给设置窗（见 WindowCommand 的 show-settings.group） */
  SETTINGS_NAVIGATE: 'aibar:settings:navigate',
  SESSIONS_CHANGED: 'aibar:sessions:changed',
  SHOT_READY: 'aibar:shot:ready',
  COMPOSER_QUOTE: 'aibar:composer:quote',
  MINIBAR_ASK: 'aibar:minibar:ask',
  // V1.8.4：BUBBLE_SHOW / BUBBLE_HIDE 随划词气泡整体下线一并删除
  OVERLAY_BEGIN: 'aibar:overlay:begin',
  OVERLAY_END: 'aibar:overlay:end',
  BALL_STATUS: 'aibar:ball:status',
  DOCK_CHANGED: 'aibar:dock:changed',
  /** v1.2 打字同步呼吸：实况窗把「用户正在打字」广播给球窗（球做极轻缩放，像在听着） */
  BALL_TYPING: 'aibar:ball:typing',
  /**
   * V1.9 球窗点击穿透状态（主 → 渲染，球窗唯一消费方）。
   *
   * 主进程是穿透状态的**唯一权威**：每次状态真正改变（含「重置为穿透」这类兜底路径）
   * 都广播一次，渲染层据此把本地镜像校正成真值。
   * 为什么需要这条事件：渲染层要按 DOM 命中结果反复下发 set-click-through，必须有一个
   * 「主进程实际处于什么状态」的回流，否则本地镜像一旦与主进程不一致（窗口 hide/show、
   * 显示器变化、贴边/解除贴边都由主进程强制重置），渲染层会以为自己已经发过就不再发，
   * 从而永久卡在「不可交互」——那正是本需求要杜绝的失败态。
   */
  BALL_CLICK_THROUGH: 'aibar:ball:click-through',
  /** V1.3 桌面便签：把一段回答推给便签窗渲染 */
  STICKY_SHOW: 'aibar:sticky:show',
  COMMAND_PALETTE: 'aibar:command-palette:toggle',
  AI_CHUNK: 'aibar:ai:chunk',
  AI_DONE: 'aibar:ai:done',
  AI_ERROR: 'aibar:ai:error',
  // —— V1.5 classisland / 主动模式（主→渲染事件）——
  CLASSISLAND_CHANGED: 'aibar:classisland:changed',
  DETECTION_CHANGED: 'aibar:detection:changed',
  ACTIVE_MODE_CHANGED: 'aibar:active-mode:changed',
  DIAGRAM_READY: 'aibar:diagram:ready',
  /** V1.6 备份状态（主→渲染）：手动/自动备份的进度与异常提示 */
  BACKUP_STATUS: 'aibar:backup:status',
  /** V1.6 统一通知（主→Toast 浮层窗）：单条 toast 投递 */
  TOAST_SHOW: 'aibar:toast:show',
  /** —— V1.7 主 → 渲染事件 —— */
  /** 课表状态变化（含当前节次 / 距离下一节） */
  SCHEDULE_CHANGED: 'aibar:schedule:changed',
  /** 往大屏通知条推一条内容 */
  BOARD_SHOW: 'aibar:board:show',
  /** N13 摘要浮窗：主 → 渲染，推一条摘要内容（唯一消费方是 summary 窗口） */
  SUMMARY_SHOW: 'aibar:summary:show',
  /** N13 摘要浮窗：渲染 → 主，老师点了哪个动作（detail / undo / dismiss） */
  SUMMARY_ACTION: 'aibar:summary:action',
  /** N13 摘要浮窗：渲染 → 主，上报内容真实高度（主进程据此重排窗口） */
  SUMMARY_RESIZE: 'aibar:summary:resize',
  /** V1.10 本节课许可协议：主进程把「这一节要确认」的提问推给许可窗 */
  CONSENT_SHOW: 'aibar:consent:show',
  /**
   * V1.11 快捷键注册结果（主 → 渲染，决策 #49）。
   * 载荷形状见 `ShortcutsStatus`：true = 注册成功；false = 冲突 / 格式无效。
   * 冲突时**不自动改键**，由设置页把那一项标红并提示老师自己换一个组合。
   */
  SHORTCUTS_STATUS: 'aibar:shortcuts:status',
} as const;

/** 全部 invoke channel（供主进程批量注册与自检） */
export const INVOKE_CHANNELS = [
  IPC.SETTINGS_GET,
  IPC.SETTINGS_SET,
  IPC.SESSIONS_LIST,
  IPC.SESSION_GET,
  IPC.SESSION_CREATE,
  IPC.SESSION_RENAME,
  IPC.SESSION_REMOVE,
  IPC.SESSION_RESTORE,
  IPC.SESSION_SET_ACTIVE,
  IPC.SESSION_EXPORT,
  IPC.SESSIONS_SEARCH,
  IPC.MESSAGE_APPEND,
  IPC.MESSAGE_UPDATE,
  IPC.ATTACHMENT_SAVE,
  IPC.ATTACHMENT_DATA_URL,
  IPC.CAPTURE_SCREENSHOT,
  IPC.APP_FOREGROUND_APP,
  IPC.APP_QUOTE_SCREEN,
  IPC.APP_QUIT,
  IPC.APP_MINIMIZE_TO_TRAY,
  IPC.APP_EXPORT_BACKUP,
  IPC.APP_IMPORT_BACKUP,
  IPC.APP_DIAGNOSTICS_EXPORT,
  IPC.WINDOW_COMMAND,
  IPC.AI_TEST_API,
  IPC.AI_LIST_MODELS,
  IPC.AI_CHAT,
  IPC.AI_CHAT_ABORT,
  IPC.CLOUD_LOGIN,
  IPC.CLOUD_REGISTER,
  IPC.CLOUD_CONFIG,
  IPC.CLOUD_STATUS,
  IPC.CLOUD_LOGOUT,
  IPC.CLOUD_USAGE,
  IPC.CLOUD_SYNC,
  IPC.CLOUD_REPORT,
  IPC.CLOUD_COMMUNITY_WITHDRAW,
  IPC.CLOUD_SCENES,
  IPC.LAB_OPEN_SCENE,
  IPC.UPDATE_DOWNLOAD,
  IPC.CLOUD_KNOWLEDGE,
  IPC.CLASSISLAND_STATUS,
  // V1.8.4 课表探测 / 导入：这两个通道此前漏登记在清单里。
  // 主进程是逐个 ipcMain.handle 手写注册的，所以运行时没受影响；
  // 但这份清单自称是「唯一契约源」，一旦有人照注释改成批量注册，这两个会静默消失，
  // ClassIsland 探测/导入立刻变成「点了没反应」。补上以免清单与实现脱节。
  IPC.CLASSISLAND_DETECT,
  IPC.CLASSISLAND_IMPORT_SCHEDULE,
  IPC.DETECTION_STATUS,
  IPC.ACTIVE_MODE_STATUS,
  IPC.VOICE_TRANSCRIBE,
  IPC.APP_CONTEXT_MENU,
  IPC.APP_TOAST,
  // —— V1.7 ——
  IPC.SCHEDULE_GET,
  IPC.SCHEDULE_SET,
  IPC.BOARD_NOTIFY,
  IPC.BOARD_HIDE,
  IPC.BACKUP_LIST,
  IPC.BACKUP_RESTORE,
  // —— V1.10 本节课许可协议（漏登记等于静默失踪）——
  IPC.CONSENT_PENDING,
  IPC.CONSENT_DECIDE,
  // —— Valpha-fix7 清除弹窗记忆（漏登记等于静默失踪）——
  IPC.CONSENT_CLEAR_MEMORY,
  // —— N06 隐藏规则「立即测试」（漏登记等于静默失踪）——
  IPC.HIDE_RULES_PROBE,
  // —— N11 改写回执文件夹入口 ——
  IPC.RECEIPT_LOG_OPEN,
  // —— Valpha-fix5 3D 实验台 ——
  IPC.LAB_GET_SPEC,
  IPC.LAB_AI_PICK,
] as const;

/** 全部事件 channel（主→渲染） */
export const EVENT_CHANNELS = [
  IPC.SETTINGS_CHANGED,
  IPC.UPDATE_PROGRESS,
  IPC.SETTINGS_NAVIGATE,
  IPC.SESSIONS_CHANGED,
  IPC.SHOT_READY,
  IPC.COMPOSER_QUOTE,
  IPC.MINIBAR_ASK,
  IPC.OVERLAY_BEGIN,
  IPC.OVERLAY_END,
  IPC.BALL_STATUS,
  IPC.BALL_DIAG,
  IPC.DOCK_CHANGED,
  IPC.BALL_TYPING,
  IPC.BALL_CLICK_THROUGH,
  IPC.STICKY_SHOW,
  IPC.COMMAND_PALETTE,
  IPC.AI_CHUNK,
  IPC.AI_DONE,
  IPC.AI_ERROR,
  IPC.CLASSISLAND_CHANGED,
  IPC.DETECTION_CHANGED,
  IPC.ACTIVE_MODE_CHANGED,
  IPC.DIAGRAM_READY,
  IPC.BACKUP_STATUS,
  IPC.TOAST_SHOW,
  // —— V1.7 课表 / 大屏通知 ——
  IPC.SCHEDULE_CHANGED,
  IPC.BOARD_SHOW,
  // —— V1.10 本节课许可协议 ——
  IPC.CONSENT_SHOW,
  // —— V1.11 快捷键注册结果（漏登记等于渲染层永远收不到，冲突提示永远不亮）——
  IPC.SHORTCUTS_STATUS,
  // —— Valpha-fix5 3D 实验台（漏登记等于窗口拿不到实验，白屏）——
  IPC.LAB_SPEC,
  IPC.LAB_STOP,
] as const;

// ============ WindowCommand 联合类型（§5.4） ============

/**
 * V1.8.4 球窗实际矩形（DIP）。主进程执行 move-ball / ball-hover 后回传给渲染层，
 * 渲染层据此计算「球在窗口内的偏移」，而不是拿可能过期的 window.screenX 反推。
 */
export interface BallWinRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * V1.0.0-alpha：球的真实位置（DIP）。
   *
   * 有了它，渲染层不必再自己算「窗口矩形 → 球位」的偏移（winDy）——
   * 那个偏移依赖「当前是细线态还是大窗」以及「坞朝上还是朝下」，
   * 一旦某处状态滞后就会错 80px，表现为「拖球时球往下跑、越拖越偏」。
   * 主进程是唯一知道真实几何的地方，直接给答案。
   */
  ballX?: number;
  ballY?: number;
  /** 坞朝向（同上，由主进程判定） */
  side?: 'above' | 'below';
}

/**
 * V1.9 球窗点击穿透状态（主进程权威值，广播给渲染层做镜像校正）。
 *
 * - through=true  → 球窗穿透：鼠标事件落到下面的桌面/其它应用，桌面图标与浏览器标签可点；
 * - through=false → 球窗可交互：球体 / 展开的坞 / 细线 12px 热区 / 图解面板可点可拖。
 *
 * reason 只用于排查（谁改的这一状态），不参与任何逻辑判断。
 */
export interface BallClickThroughState {
  through: boolean;
  /** 触发这次状态变化的来源（create / show / hide / dock / undock / drag / mousemove / …） */
  reason: string;
}

export type WindowCommand =
  | { cmd: 'show-live' }
  | { cmd: 'close-live' }
  /** V1.6 便签窗拖动（便签此前无法拖动） */
  | { cmd: 'move-sticky'; x: number; y: number }
  /** V1.6 实况窗拖动缩放（右下角 grip 下发，单位 DIP） */
  | { cmd: 'resize-live'; width: number; height: number }
  | { cmd: 'toggle-always-on-top' }
  | { cmd: 'open-live-with-quote'; quote: QuoteRef }
  | { cmd: 'show-minibar'; near?: { x: number; y: number } }
  | { cmd: 'minibar-with-quote'; quote: QuoteRef }
  | { cmd: 'hide-minibar' }
  | { cmd: 'expand-minibar' }
  /**
   * 打开设置窗。V1.8.5 起支持**深链到某个分组**：
   * 例如报错条上的「去填写」按钮 → { cmd: 'show-settings', group: 'model' }，
   * 直接把老师送到「模型与 API」，而不是丢在「通用」让他自己翻 11 个分组。
   * group 用宽松字符串：合法值由渲染层按自己的分组键校验，非法值一律回落到「通用」。
   */
  | { cmd: 'show-settings'; group?: string }
  | { cmd: 'close-settings' }
  | { cmd: 'start-screenshot' }
  | { cmd: 'cancel-screenshot' }
  | { cmd: 'new-session' }
  | { cmd: 'toggle-pin'; id: string }
  | { cmd: 'quick-ask'; action: QuickAction; text: string; quote: QuoteRef }
  | { cmd: 'dock-ball'; edge: Edge; placement: BallPlacement }
  /** restoreAt：Vbeta-fix13「按下即脱离」专用——直接给出球应落到的屏幕位置（左上角），
   *  主进程不再按「细线左上角 + LINE_LENGTH/2」反推，消除收边拖回的双写跳变。
   *  不传时保持旧语义（细线单击恢复：placement 是细线窗口位置）。 */
  | { cmd: 'undock-ball'; placement: BallPlacement; restoreAt?: BallPlacement }
  | { cmd: 'move-ball'; x: number; y: number }
  | { cmd: 'ball-moved'; placement: BallPlacement }
  | { cmd: 'ball-hover'; hovered: boolean }
  /** v1.2 打字同步呼吸：typing=true 时球做极轻缩放；停止输入约 800ms 后传 false 收回 */
  | { cmd: 'ball-typing'; typing: boolean }
  | { cmd: 'dock-preview'; hovered: boolean; edge?: Edge }
  | { cmd: 'resize-minibar'; height: number }
  | { cmd: 'set-ball-status'; state: BallCommandState; message?: string }
  | { cmd: 'set-ball-size'; size: number }
  | { cmd: 'restart' }
  | { cmd: 'show-ball' }
  /** V1.3 桌面便签：把一段回答钉成常驻小窗 */
  | { cmd: 'show-sticky'; text: string }
  | { cmd: 'close-sticky' }
  /** V1.3 打开配套壁纸目录 */
  | { cmd: 'open-wallpapers' }
  | { cmd: 'hide-ball' }
  /** V1.6 隐藏 Toast 浮层窗（列表清空后由渲染层下发，避免透明窗常驻拦截点击） */
  | { cmd: 'hide-toast' }
  /** V1.6 Toast 浮层窗：渲染层按内容高度回报，主进程把透明窗裁剪到刚好包住列表，避免空白区拦截点击 */
  | { cmd: 'resize-toast'; height: number }
  /** V1.7 大屏通知条：渲染层按内容高度回报，主进程裁剪窗体 */
  | { cmd: 'resize-board'; height: number }
  | { cmd: 'toggle-command-palette' }
  | { cmd: 'quit' }
  | { cmd: 'minimize-to-tray' }
  /** V1.5 主动模式：教师点击球 → 截屏并针对屏幕题目生成图解 */
  | { cmd: 'request-diagram' }
  /**
   * Valpha-fix5：打开 3D 可互动实验台（托盘菜单 / 设置页入口 / 球面徽标）。
   * 与 request-diagram 走同一个 handler：显式入口和菜单是同一件事，不许出现两套行为。
   */
  | { cmd: 'open-lab' }
  /**
   * Vbeta-fix4：**只打开内置实验台，不触发按题生成**。
   *
   * 老师点球后按题生成失败 / 主动取消时，屏幕上必须留一个能立即验证、
   * 能拖参数、能看动画的落点；但再走一次生成只会再失败一次。这个命令
   * 给「生成未成功」小窗上的按钮用，也让老师随时能不依赖网络/Key 验收 UI。
   */
  | { cmd: 'open-lab-local' }
  /**
   * Valpha-fix11：**点球**（语义命令，只表达「老师点了球」这个意图）。
   *
   * 渲染层不决定弹哪个窗口 —— 它手里的 activeMode 是订阅副本，刚挂载时可能还没回来。
   * 由主进程按实时状态分流：主动模式开 → 实验台（按题生成）；关 → 实况窗。
   * 判定见 shared/ball-action.ts 的 `ballTapTarget()`。
   */
  | { cmd: 'ball-tap' }
  /**
   * Valpha-fix16：**叉掉题解并停止**（不只是收起边栏）。
   *
   * 主进程收到后：① `cancelLabGeneration()` 中止在途的按题生成、让这一代的所有
   * 结果推送失效；② `windows.closeLab()` 广播 LAB_STOP 停播放并收起窗口。
   *
   * 边栏无边框，没有系统关闭键，收尾只能由渲染层的 × 发起；
   * 直接 `window.close()` 也能走通，但那条路绕过了 WindowManager 的 `closed` 记账，
   * 窗口被销毁后 `this.lab` 仍指向一个已销毁对象，下一次 `ensureLab` 会撞上
   * `isDestroyed()` 分支——两条收尾路径必须只有一条。
   */
  | { cmd: 'close-lab' }
  /**
   * R18：选一份 .pptx，本地把「含答案的段落」改成引导提示。
   *
   * 刻意不做成自动的：改写会动老师的原始课件，必须由老师主动发起，
   * 而且写入前还有一道逐次授权弹窗（见 `handleRewritePpt`）。
   */
  | { cmd: 'rewrite-ppt' }
  /** V1.5 文科主动模式：识别到同学高见后（已授权）修改教师 PPT 未展示答案 */
  | { cmd: 'modify-ppt-answer'; insight: string }
  /**
   * V1.9 球窗点击穿透开关（渲染层按 DOM 命中结果下发；球窗是唯一发起方）。
   *
   * - through=true：`setIgnoreMouseEvents(true, { forward: true })` —— 默认态。
   *   球窗是固定大窗（max(280,ballSize) × ballSize+80），球只占 96×96，
   *   剩下那圈透明区域若不穿透，就会吞掉老师对桌面图标 / 浏览器标签的点击。
   * - through=false：只在「指针真的落在球体 / 展开的坞 / 细线 12px 热区 / 图解面板」
   *   这类 DOM 命中成立时下发，拖拽期间（startDrag → pointerup）强制为 false。
   *
   * reason 仅用于排查日志，主进程不据此做判断。
   */
  | { cmd: 'set-click-through'; through: boolean; reason?: string };

// ============ 事件载荷映射（preload on() 白名单） ============

/** V1.6 统一通知（Toast）：所有窗口都可触发，由独立常驻浮层窗统一呈现，保证必定可见 */
export type ToastKind = 'success' | 'info' | 'warn' | 'error';
export type ToastPayload = {
  id: string;
  kind: ToastKind;
  title?: string;
  message: string;
  /** 自动消失毫秒数；不传默认按 kind 取 4000（error 6000）；传 0 表示常驻直到点击/手动关 */
  durationMs?: number;
  /** 可选操作按钮：点击后主进程执行该 WindowCommand（序列化安全，不跨 IPC 传函数） */
  action?: { label: string; cmd: WindowCommand };
};

/**
 * Valpha-fix5：3D 实验台的会话状态（主进程持有，窗口首帧拉取 + 事件推送）。
 *
 * 放在契约层而不是 lab-spec.ts：main / preload / renderer 都要用它，
 * 契约表引用自己的类型才是「单一真源」。lab-spec.ts 会从这里 re-export。
 */
export interface LabSession {
  version: 1;
  /** 实验 id：内置实验时是本地清单 id；生成场景时是兜底的默认 id（渲染层会忽略它） */
  experiment: string;
  params: Readonly<Record<string, number>>;
  /** local = 内置确定性实验；ai = 模型按屏幕题目生成场景并覆盖 */
  source: 'local' | 'ai';
  note: string;
  subject: SubjectKey | null;
  ts: number;
  /**
   * Valpha-fix6：AI 按题生成的声明式场景。
   *
   * 存在时渲染层不再走内置实验，而是用 `generated-scene` 把 objects / motion / readouts
   * 解释成 Three.js 场景并逐帧求值。放这里而不是靠 `experiment` 猜，是为了让
   * 「内置兜底」与「按题生成」在同一条 IPC 契约上传输，preload 不用加通道。
   *
   * 类型用 `unknown` 而非 `LabSceneSpec`：契约层不依赖 lab-scene（避免 types ↔ lab-scene
   * 互相 import），渲染层收到后会用 `validateLabSceneSpec` 再校验一次才使用。
   */
  scene?: unknown;
  /**
   * Valpha-fix14：移除 fix13 的 `overrides` 题文覆盖字段。
   *
   * 那个字段服务于「模型选内置实验 → 只换标题/题文」的模板主路径；老师已明确驳回
   * 「你所谓让 AI 生成的实验都是一样的？！」。现在按题生成一律走 `scene`（模型实时 DSL），
   * 标题/题文直接写在 scene 里，不存在「实验是内置模板、文案另贴一层」的两层结构。
   */
}

export interface AiBarEventMap {
  'aibar:settings:changed': Settings;
  /** fix21 / D：更新下载进度 */
  'aibar:update:progress': UpdateProgress;
  /** V1.8.5 设置窗深链：要跳转的分组键（渲染层按自己的分组键校验，非法回落「通用」） */
  'aibar:settings:navigate': { group: string };
  'aibar:sessions:changed': SessionSummary[];
  'aibar:shot:ready': Attachment;
  'aibar:composer:quote': QuoteRef;
  'aibar:minibar:ask': { action: QuickAction; text: string; quote: QuoteRef };
  'aibar:overlay:begin': { displayId: number; bounds: Rect };
  'aibar:overlay:end': void;
  'aibar:ball:status': { state: BallStatusState; message?: string };
  /** fix20 / F：点球判据诊断带（默认关闭，主进程只在开关开启时广播） */
  'aibar:ball:diag': BallDiagPayload;
  /**
   * V1.8.7 球几何变化广播：停靠态 + 窗口矩形 + **球所在屏的真实工作区**。
   *
   * 为什么必须下发 workArea：渲染层要用「球当前所在那块屏」的工作区来判定吸附，
   * 而它自己只能拿到 `window.screen.avail*`（**主屏**口径）——多屏下副屏的坐标
   * 与主屏坐标系不一致，渲染层据此判定必然出错（球拖到副屏边缘却吸不住）。
   * 主进程是唯一能拿到 `screen.getDisplayNearestPoint(...).workArea` 的地方，
   * 所以由它下发真值，渲染层不再猜。
   */
  'aibar:dock:changed': {
    edge: Edge | null;
    bounds?: { x: number; y: number; w: number; h: number };
    /** 球所在显示器的真实工作区（屏幕坐标）；缺省表示渲染层应退回主屏口径 */
    workArea?: { x: number; y: number; width: number; height: number };
    /**
     * V1.0.0-alpha 实机反馈：坞的朝向由**主进程直接下发**。
     *
     * 渲染层原来靠 `ballPosRef.y - bounds.y >= DOCK_H/2` 推断朝向 ——
     * 两个坐标相减的差值在两个坐标系不一致时（例如刚从细线态转成大窗）会完全错，
     * 朝向判反 → 球位换算偏移 DOCK_H(80) → 表现是「拖球时球不受控制地往下跑」，
     * 而且误差会一轮轮累积（越拖越偏）。
     * 几何真源只在主进程，渲染层不该猜。
     */
    side?: 'above' | 'below';
    /** 球的真实位置（DIP）。有了它渲染层不必再用 winDy 换算窗口矩形 → 球位 */
    ball?: { x: number; y: number };
  };
  /** v1.2 打字同步呼吸 */
  'aibar:ball:typing': { typing: boolean };
  /** V1.9 球窗点击穿透状态（主进程权威值，渲染层据此校正本地镜像） */
  'aibar:ball:click-through': BallClickThroughState;
  /** V1.3 桌面便签内容 */
  'aibar:sticky:show': { text: string };
  'aibar:command-palette:toggle': void;
  'aibar:ai:chunk': { requestId: string; text: string };
  'aibar:ai:done': { requestId: string };
  'aibar:ai:error': { requestId: string; code: AiStreamErrorCode; message: string };
  'aibar:classisland:changed': ClassIslandStatus;
  'aibar:detection:changed': DetectionState;
  'aibar:active-mode:changed': ActiveModeState;
  /** Valpha-fix5：主进程把「这次演示哪个 3D 实验 / 什么参数」推给实验台窗口 */
  'aibar:lab:spec': LabSession;
  /** Valpha-fix16：老师叉掉题解 → 停播放 / 停动画 / 停生成等待态（无载荷） */
  'aibar:lab:stop': void;
  'aibar:diagram:ready': {
    subject: SubjectKey;
    text: string;
    imagePath?: string;
    /**
     * N08：这一下为什么给图解/摘要（人话），由 active-action 路由产出。
     * 渲染层可显示「为什么这样做」；老版本不发这个字段，消费方必须判空。
     */
    routeAction?: string;
    routeReasons?: string[];
  };
  /** V1.6 备份状态：phase idle=空闲 running=进行中 ok=成功 error=失败 */
  'aibar:backup:status': {
    phase: 'idle' | 'running' | 'ok' | 'error';
    message?: string;
    path?: string;
    ts: number;
    auto?: boolean;
  };
  /** V1.6 统一通知：单条 toast 投递（主→Toast 浮层窗） */
  'aibar:toast:show': ToastPayload;
  /** V1.7 课表状态（今日课表 + 当前/下一节 + 各节状态） */
  'aibar:schedule:changed': ScheduleState;
  /** V1.7 大屏通知条内容 */
  'aibar:board:show': BoardNotice;
  /** N13 摘要浮窗内容 */
  'aibar:summary:show': SummaryPayload;
  /** V1.10 本节课许可协议：一次待确认的提问（许可窗唯一消费方） */
  'aibar:consent:show': LessonConsentRequest;
  /** V1.11 快捷键注册结果：false 的那一项由设置页标红提示老师自己改（true / 缺失 = 不报警） */
  'aibar:shortcuts:status': ShortcutsStatus;
}

// ============ preload API 签名（§5.3） ============

/** 渲染层唯一入口：window.aibar（contextIsolation 下安全暴露） */
/**
 * 云端模型目录条目（只读展示用）。
 * Vbeta：密钥一律由网页后台集中托管，终端不再有「自带 Key」这回事——
 * 旧 requiresKey / BYOK 字段已彻底移除。
 */
export interface CloudModel {
  /** 用户勾选时的模型键（网页目录里的 key）；平台兜底模型没有这个字段 */
  key?: string;
  name: string;
  modality: string;
  /** 上游模型 id 由服务端预置，终端只做展示；可能不下发 */
  model?: string;
  provider?: string;
  mock?: boolean;
  hosted?: boolean;
  /** 该模型是否已就绪（用户自己的 Key 已配好） */
  ready?: boolean;
}

/** 网页后台下发的只读运行配置。**绝不含任何 API Key / 上游地址。** */
export interface CloudRuntimeConfig {
  version: number;
  /** 内部概念，界面一律不展示；仅为兼容老配置保留 */
  authMode?: string;
  tenant?: { id: number; name: string; plan: string };
  user: { id: number; loginName: string | null; displayName: string | null };
  models: CloudModel[];
  defaultSceneModel: string;
  subjectPolicies?: Record<string, string>;
  subjects?: Array<{ key: string; label: string; promptProfile: string; structures: string }>;
  features: { allowTeacherModelPick: boolean; consoleUrl: string };
  quota: unknown;
  /** 还没配 Key 的服务商（设置页提示用） */
  pendingProviders?: string[];
}

/** 账号密码登录结果（令牌留在主进程，不进渲染层明文） */
export interface CloudLoginResult {
  ok: boolean;
  user?: { id: number; tenantId: number; loginName: string; displayName: string; role: string };
  message?: string;
}

/** 当前云端登录态（设置页展示用，不含令牌） */
export interface CloudAccountInfo {
  loggedIn: boolean;
  loginName: string;
  displayName: string;
  /** 兼容老配置保留，界面不展示 */
  tenantName?: string;
  role: string;
  authMode?: string;
  config: CloudRuntimeConfig | null;
}

/** 用量聚合的一段：tokens / 金额（人民币元）/ 调用次数。 */
export interface CloudUsageAggregate {
  tokens: number;
  cost: number;
  calls: number;
}

/**
 * fix20 / F：点球判据实时快照。
 * 三个布尔与最终落点都来自主进程同一份运行时状态，由 ballTapTarget() 单一真源推导，
 * 绝不另算一套 —— 否则诊断带显示的会跟真实点球行为对不上。
 */
export interface BallDiagPayload {
  slideshow: boolean;
  inClass: boolean;
  /** 探测是否成功；undefined 归一成 null，表示「这次没探」 */
  probeOk: boolean | null;
  programDetected: boolean;
  activeModeOn: boolean;
  debugMode: boolean;
  target: 'lab' | 'live';
  at: number;
}

/** fix20 / G：跨设备同步结果 */
export interface CloudSyncResult {
  ok: boolean;
  revision: number;
  updatedAt: string | null;
  payload?: unknown;
  message?: string;
}

/** fix20 / E：遥测上报（键白名单由服务端再校验一次） */
export interface CloudReportPayload {
  kind?: string;
  metrics: Record<string, number | boolean>;
}

/**
 * fix21 / 校本知识库：一条资料的摘要（不含正文）。
 * 正文只在生成那一刻被召回进提示词，平时界面只显示标题、学科与被召回次数。
 */
export interface CloudKnowledgeItem {
  id: number;
  title: string;
  subject: string | null;
  excerpt?: string | null;
  tags?: string | null;
  visibility: 'private' | 'shared';
  useCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

/** fix21 / 校本知识库列表 */
export interface CloudKnowledgeList {
  ok: boolean;
  items: CloudKnowledgeItem[];
  stats?: { mine: number; shared: number; used: number };
  message?: string;
}

/**
 * fix21 / D：更新清单（服务端 /api/update/check 的 latest 字段）。
 * downloadUrl / sha256 都有值时才可能真的下载。
 */
export interface UpdateManifest {
  version: string;
  notes?: string;
  releasedAt?: string;
  channel?: string;
  /** 主用下载地址（绝对 URL，或相对云端网关的 / 开头路径） */
  downloadUrl?: string;
  /**
   * fix23：**新客户端优先读这个**有序源列表（Gitee → GitHub → 自有网站）。
   * 为什么不直接改 downloadUrl：已经装出去的 fix21/fix22 客户端只认 downloadUrl，
   * 不认识 mirrors/sources；把 downloadUrl 换成还没传包的 Gitee 链接，那些客户端
   * 会**完全下不了更新**。于是 downloadUrl 保留为「旧客户端可用的本站地址」，
   * 新客户端改用 sources（含 Gitee 主源），两边都不被打破。
   */
  sources?: string[];
  /**
   * fix23：备用下载源，按数组顺序回退。
   * 约定顺序：Gitee（主源）→ GitHub（备用 1）→ 自有网站（兜底）。
   * 自有网站只放最后，避免 96MB 安装包吃掉项目服务器的公网出网流量。
   * **换源不放松校验**：任何源的字节都必须匹配 sha256（见 main/updater.ts）。
   */
  mirrors?: string[];
  sha256?: string;
  size?: number;
  url?: string;
}

/** fix21 / D：更新下载进度（主进程 → 渲染层） */
export interface UpdateProgress {
  state: 'idle' | 'downloading' | 'verifying' | 'done' | 'error';
  received: number;
  total: number;
  percent: number;
  path?: string;
  message?: string;
  error?: string;
  /** fix23：当前下载源（Gitee / GitHub / 域名），多源回退时 UI 会显示「正在换源」 */
  source?: string;
  /** fix23：第几个源（从 1 开始） */
  sourceIndex?: number;
  /** fix23：源总数 */
  sourceCount?: number;
}

/**
 * fix20 / B：云端场景库的一条摘要。
 *
 * **不包含场景正文** —— 正文（objects / motion / readouts）只在真正载入时由主进程
 * 按 id 去云端取，渲染层平时拿到的只有标题、学科、一句话简介与标签。
 */
export interface CloudSceneItem {
  id: number;
  title: string;
  subject: string | null;
  subjectLabel?: string | null;
  brief: string | null;
  tags: string[];
  visibility: 'private' | 'shared';
  reviewStatus?: string;
  source?: string;
  useCount?: number;
  mine?: boolean;
  createdAt?: string;
}

/** fix20 / B：拉到的场景列表（我的 + 共享） */
export interface CloudSceneList {
  ok: boolean;
  items: CloudSceneItem[];
  message?: string;
}

/**
 * fix19：云端用量看板（GET /api/me/usage 的只读快照）。
 *
 * 产品口径：**平台不给用户设额度**，只把消耗摊开给老师看。
 * `limit.tokens === null` 表示不限量；老师自己设了上限也默认「只提醒」，
 * 桌面端只负责展示，不做任何拦截、不缓存、不写进设置与备份。
 */
export interface CloudUsage {
  ok: boolean;
  currency: string;
  today: CloudUsageAggregate & {
    date?: string;
    used: number;
    /** 0 = 不限量；字段名保留只为兼容旧调用方，界面不展示 */
    quota: number;
    limit: number;
    unlimited: boolean;
    action: 'warn' | 'block' | string;
    remaining: number | null;
    percent: number | null;
  };
  month: CloudUsageAggregate;
  total: CloudUsageAggregate & { since?: string | null };
  /** 用户自设的每日上限；null = 不限量 */
  limit: { tokens: number | null; action: 'warn' | 'block' | string };
  days?: Array<{ date: string; tokens: number; cost: number; calls: number }>;
  models?: Array<{ model: string; provider?: string | null; tokens: number; cost: number; calls: number }>;
  tasks?: Array<{ task: string; tokens: number; calls: number }>;
  /** fix20 / C：同题缓存命中统计（少烧了多少 token） */
  cache?: { hits: number; savedTokens: number };
  /** fix20 / H：自有密钥健康度，服务端已脱敏 */
  keyHealth?: Array<{
    provider: string; status: string; statusText: string; message: string; failCount: number;
  }>;
  /** fix20 / D：服务端最新版本，供「检查更新」展示 */
  latestVersion?: string | null;
  /**
   * fix21 / D：完整的更新清单（下载地址 + 校验值）。
   * 渲染层拿不到也不该拿 URL —— 下载由主进程执行，这里只是给界面显示用的元数据。
   */
  latest?: UpdateManifest | null;
}

export interface AiBarApi {
  readonly role: WindowRole;

  readonly settings: {
    get(): Promise<Settings>;
    set(patch: Partial<Settings>): Promise<Settings>;
    onChange(cb: (s: Settings) => void): () => void;
  };

  readonly sessions: {
    list(): Promise<SessionSummary[]>;
    search(q: string): Promise<SessionSummary[]>;
    get(id: string): Promise<Session | null>;
    create(title?: string): Promise<Session>;
    rename(id: string, title: string): Promise<Session>;
    remove(id: string): Promise<void>;
    restore(id: string): Promise<Session>;
    setActive(id: string): Promise<void>;
    exportMd(id: string): Promise<string | null>;
    onChange(cb: (list: SessionSummary[]) => void): () => void;
  };

  readonly messages: {
    append(sessionId: string, message: Omit<Message, 'id' | 'createdAt'>): Promise<Message>;
    update(sessionId: string, messageId: string, patch: Partial<Message>): Promise<void>;
  };

  readonly attachments: {
    saveFile(name: string, size: number, bytes: ArrayBuffer): Promise<Attachment>;
    dataUrl(path: string): Promise<string>;
  };

  readonly capture: {
    screenshot(displayId: number, rect: Rect | null): Promise<Attachment>;
  };

  readonly app: {
    foregroundApp(): Promise<string>;
    quoteScreen(): Promise<string | null>;
    quit(): void;
    minimizeToTray(): void;
    /** 返回保存/导入的文件路径；用户取消时为 null */
    exportBackup(): Promise<string | null>;
    /**
     * 导入备份：返回文件路径 + 这份备份是否已被打码（不含模型 API Key）。
     * 用户取消时为 null。`secretsRedacted=true` 时渲染层必须提示用户
     * 「请到「模型与 API」重新填写 Key」——否则用户会以为导入失败。
     */
    importBackup(): Promise<ImportBackupResult | null>;
    /**
     * V1.8.5 一键导出诊断包：主进程弹保存对话框选路径 → 采集环境/配置/错误日志 →
     * 打成一个 zip 落盘，返回该文件的绝对路径。
     *
     * - 用户取消保存对话框时返回 null；
     * - 导出失败时**返回 null 而不是抛错**（渲染层不能收到 unhandled rejection）。
     *
     * 包内**不含任何 API Key**（三处模型 Key 均已脱敏为空字符串），用户可以直接发给别人。
     */
    exportDiagnostics(): Promise<string | null>;
    /**
     * 导出会话为 Markdown / PDF / Word（主进程弹窗选路径并落盘）。
     * 返回落盘后的绝对路径；用户取消保存对话框时为 null。
     *
     * cards 为可选的讲解卡片：
     * - 只有 PDF / DOCX 分支会真正渲染「讲解卡片」分节；
     * - MD 分支目前没有调用方传 cards——教学域走的是「把卡片作为一条 assistant 消息
     *   追加进会话再导出会话」的路径，完整结构由 lectureCardToMarkdown 保证。
     */
    exportSession(id: string, format: SessionExportFormat, cards?: ExportCard[]): Promise<string | null>;
    /** V1.6 弹出应用菜单（与系统托盘菜单同源同构，供悬浮球右键调用） */
    showContextMenu(): Promise<void>;
    /** V1.6 订阅备份状态（进度/成功/异常提示） */
    onBackupStatus(cb: (payload: AiBarEventMap['aibar:backup:status']) => void): () => void;
    /** V1.6 弹出一条通知（统一 Toast 浮层，任何窗口可调用，必定可见） */
    toast(payload: ToastPayload): Promise<void>;
    /** N11：打开「文档/AiBAR/rewrite-log」并返回其绝对路径 */
    openReceiptLog(): Promise<string>;
  };

  /** N06：隐藏球规则探针（设置页「立即测试」用，只读判定，不改球的状态） */
  readonly hideRules: {
    probe(): Promise<HideRuleProbeResult>;
  };

  readonly ai: {
    testApi(cfg: ApiConfig): Promise<ApiTestResult>;
    /** V1.8.4：返回带能力线索的模型条目（供按 chat / vision / imagegen 过滤） */
    listModels(cfg: ApiConfig): Promise<ModelInfo[]>;
    chat(cfg: ApiConfig, req: ChatRequest, requestId: string): Promise<void>;
    abort(requestId: string): void;
    onChunk(cb: (payload: AiBarEventMap['aibar:ai:chunk']) => void): () => void;
    onDone(cb: (payload: AiBarEventMap['aibar:ai:done']) => void): () => void;
    onError(cb: (payload: AiBarEventMap['aibar:ai:error']) => void): () => void;
  };

  /** Vbeta 云端：账号密码登录 + 后台只读配置（令牌存主进程，不进渲染层） */
  readonly cloud: {
    /** 用账号密码登录（身份源由服务端决定：本地 / Halo） */
    login(args: { username: string; password: string }): Promise<CloudLoginResult>;
    /** 注册并登录：账号 + 密码（+ 可选姓名），云端立刻开一个独立空间 */
    register(args: { username: string; password: string; displayName?: string }): Promise<CloudLoginResult>;
    /** 当前登录态与后台下发的只读配置 */
    status(): Promise<CloudAccountInfo>;
    /** 重新拉取后台配置（管理员改了模型/学科策略后点「刷新」） */
    config(): Promise<CloudRuntimeConfig | null>;
    /** fix19：只读用量快照（今日 / 本月 / 累计 tokens 与金额）；未登录返回 null */
    usage(): Promise<CloudUsage | null>;
    /** fix20 / G：跨设备同步。push 上传设置与课表，pull 取回云端那份 */
    sync(action: 'push' | 'pull', payload?: unknown): Promise<CloudSyncResult>;
    /** fix20 / E：选通的轻量遥测，只发结构化指标 */
    report(payload: CloudReportPayload): Promise<{ ok: boolean }>;
    /** fix23：撤回自己贡献过的社区样本，返回删除条数 */
    communityWithdraw(): Promise<number>;
    /** fix20 / B：拉云端场景库列表（我的 + 共享），只读摘要 */
    scenes(): Promise<CloudSceneList>;
    /**
     * fix21 / 校本知识库：拉我的资料列表（只读摘要）。
     * 上传与编辑在网页后台做（那边有完整的编辑体验），桌面端只用来确认「资料在、会被召回」。
     */
    knowledge(): Promise<CloudKnowledgeList>;
    /**
     * fix21 / D：下载更新包。主进程下载到「下载/AiBAR-更新」并校验 sha256，
     * 完成后**不自动安装**，只提示老师自己双击。
     */
    downloadUpdate(manifest: UpdateManifest): Promise<{ ok: boolean; path?: string; message: string }>;
    /** fix21 / D：订阅下载进度 */
    onUpdateProgress(cb: (p: UpdateProgress) => void): () => void;
    /** 清除本地令牌并退出 */
    logout(): Promise<void>;
  };

  readonly classisland: {
    status(): Promise<ClassIslandStatus>;
    onChange(cb: (s: ClassIslandStatus) => void): () => void;
    /** V1.8.4 探测本机已安装的 ClassIsland；传 dir 则校验那一处，留空自动探测 */
    detect(dirPath?: string): Promise<ClassIslandDetectResult>;
    /** V1.8.4 把探测到的课表写进 AiBAR 课表（成功会自动启用课表） */
    importSchedule(dirPath?: string): Promise<ClassIslandImportResult>;
  };

  /** V1.7 课表：今日课表快照 + 增删改 */
  readonly schedule: {
    get(): Promise<ScheduleState>;
    set(enabled: boolean, lessons: ScheduleLesson[]): Promise<void>;
    onChange(cb: (s: ScheduleState) => void): () => void;
    /**
     * V1.9 读 ClassIsland 的作息（TimeLayout）当课表骨架。
     * `{ ok:false, source:'manual' }` 表示读不到，调用方应退回「老师手填作息」，
     * **不要**自己编一套默认作息——那份默认作息正是本版删掉的东西。
     */
    timeLayout(dirPath?: string): Promise<ScheduleTimeLayoutResult>;
  };

  /** V1.7 大屏通知条：反向推到一体机 / 教室大屏 */
  readonly board: {
    notify(notice: Omit<BoardNotice, 'id' | 'ts'>): Promise<void>;
    hide(): Promise<void>;
    onShow(cb: (n: BoardNotice) => void): () => void;
  };

  /**
   * N13 摘要浮窗（仅 summary 窗口使用）。
   *
   * 动作只有三个，且都由**主进程**决定后果（撤销要读备份、看明细要开实况窗）：
   * 渲染层只会上报"老师点了哪个"，不自己执行任何破坏性操作。
   */
  readonly summary: {
    onShow(cb: (p: SummaryPayload) => void): () => void;
    action(action: 'detail' | 'undo' | 'dismiss'): Promise<void>;
    resize(height: number): Promise<void>;
    hide(): Promise<void>;
  };

  /**
   * V1.0.0-alpha：「最近删除」（会话回收站）。
   *
   * store / 渲染层 / 历史抽屉 UI 早就齐了，只差主进程通道没接，
   * 于是老师看到「当前版本尚未接线」这句内部术语、且「彻底删除」必抛错。
   */
  readonly recycle: {
    list(): Promise<RecycleSessionMeta[]>;
    purge(id: string): Promise<boolean>;
    purgeExpired(): Promise<{ removed: number; ids: string[] }>;
  };

  /** V1.7 备份时间轴：列出历史版本并可一键回滚 */
  readonly backup: {
    list(): Promise<BackupEntry[]>;
    restore(file: string): Promise<{ ok: boolean; message: string }>;
  };

  readonly detection: {
    status(): Promise<DetectionState>;
    onChange(cb: (s: DetectionState) => void): () => void;
  };

  readonly activeMode: {
    status(): Promise<ActiveModeState>;
    onChange(cb: (s: ActiveModeState) => void): () => void;
  };

  readonly voice: {
    transcribe(audioDataUrl: string): Promise<string>;
  };

  /**
   * V1.10 本节课许可协议（只有 `role === 'consent'` 的窗口会用）。
   *
   * 三件事：订阅主进程的提问、首帧拉一次「当前待答」（兜住懒创建窗口的订阅时序）、回传决定。
   */
  readonly consent: {
    /**
     * 回传老师的选择。
     * 返回 `true` = 主进程受理了这次答复；`false` = 被判定为迟到/已作废的答复（已丢弃）。
     * 渲染层不需要据此做任何 UI，仅供排查；窗口的收起由主进程完成。
     */
    decide(decision: LessonConsentDecision): Promise<boolean>;
    /** 拉「当前待答的提问」；没有则 null（窗口隐藏期间、已回答后都是 null） */
    pending(): Promise<LessonConsentRequest | null>;
    onShow(cb: (request: LessonConsentRequest) => void): () => void;
    /**
     * Valpha-fix7：清除当前所有弹窗记忆（设置页「课堂模式」按钮）。
     *
     * 返回一句人话（"已清除：…" / "清除失败：…"），设置页原样上屏。
     * 不返回结构化对象是有意的：这个按钮的产物就是"告诉老师清掉了什么"，
     * 多一层 DTO 只会让设置页再翻译一次，容易翻译走样。
     */
    clearMemory(): Promise<string>;
  };

  /** Valpha-fix5：3D 可互动实验台窗口专用 API（其余窗口不调用） */
  readonly lab: {
    /** 首帧拉当前会话；主进程一定有一个本地确定性实验，正常不会返回 null */
    current(): Promise<LabSession | null>;
    /** 订阅切实验 / 参数覆盖；返回退订函数 */
    onSpec(cb: (session: LabSession) => void): () => void;
    /** 老师点「让 AI 按屏幕选题」：主进程截屏 + 模型选题，完成后通过 onSpec 推结果 */
    requestAi(): Promise<{ ok: boolean; message: string }>;
    /**
     * fix20 / B：把云库里的一个场景载入实验台。
     * 渲染层只传 id；主进程取正文、校验、组装 LabSession 后打开窗口。
     */
    openScene(id: number): Promise<{ ok: boolean; message: string }>;
    /**
     * Valpha-fix16：订阅「叉掉题解并停止」。收到后停播放 / 停动画 / 停生成等待态；
     * 主进程随后收起窗口。返回退订函数。
     */
    onStop(cb: () => void): () => void;
  };

  readonly window: {
    /**
     * V1.8.4：返回「这条命令实际把球窗放到了哪」。
     * 背景：悬停展开坞时球窗会被放大并可能被夹取到工作区内，此时球在窗口里的偏移
     * 必须由主进程回传的真实窗口矩形推导——渲染层用 window.screenX 反推是过期值
     * （窗口 resize 后同帧读到的仍是旧原点），会把球画偏甚至画到窗外（表现为「球消失」）。
     */
    command(cmd: WindowCommand): Promise<BallWinRect | void>;
    /**
     * V1.9 球窗点击穿透开关（`command({ cmd: 'set-click-through' })` 的具名快捷方式）。
     *
     * 语义：through=true 穿透（默认，桌面可点）；through=false 可交互。
     * 为什么单独给一个具名方法：穿透是高频、语义极强的调用（mousemove 驱动），
     * 写成一整条 WindowCommand 字面量会让调用点在评审时难以一眼看出「这是穿透」。
     * 内部仍走同一条 WINDOW_COMMAND 通道，不新增 IPC 协议面。
     */
    setClickThrough(through: boolean, reason?: string): Promise<void>;
    on<K extends keyof AiBarEventMap>(channel: K, cb: (payload: AiBarEventMap[K]) => void): () => void;
  };
}

declare global {
  interface Window {
    aibar: AiBarApi;
  }
}
