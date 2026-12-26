/**
 * StoreService：userData 下 JSON 原子持久化（§9 约定 7：2 空格缩进）。
 * 持有 settings / sessions / app-state 三类持久状态 + 附件二进制落盘
 * + 会话删除内存墓碑（5s 撤销）+ 会话回收站（30 天「最近删除」）。
 * 主进程是「系统真相源」，渲染进程经 IPC 拉取镜像、写回；本服务不依赖任何渲染层代码。
 */
import { app, dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactSensitiveText } from '../shared/redact';
import {
  DEFAULT_DEBUG_MODE,
  DEFAULT_HIDE_RULES,
  DEFAULT_PASSIVE_MODE,
  DEFAULT_PRECLASS_CONSENT,
  DEFAULT_PPT_REWRITE,
  DEFAULT_SUMMARY_POPOVER,
  migrateSubjectTriggers,
} from '../shared/settings-migrate';
import { capSessions, pruneEmptySessions, sessionKeyOf } from '../shared/session-hygiene';
import { hasRedactedSecrets } from './backup-redact';
import { appDisplayVersion } from './app-version';
import {
  RECYCLE_RETENTION_DAYS,
  RECYCLE_ROOT_DIR_NAME,
  RECYCLE_SESSIONS_DIR_NAME,
  buildRecycleRecord,
  isExpired,
  liveMetas,
  parseRecycleRecord,
  recycleFileName,
  sessionIdFromFileName,
  type RecycleSessionMeta,
} from './recycle-bin';
import type {
  Settings,
  CloudRuntimeConfig,
  Session,
  SessionSummary,
  Message,
  Attachment,
  AppState,
  StickyNote,
  BallPlacement,
  Rect,
  ExportCard,
  PaletteMode,
  RestoreOutcome,
  LessonConsentMemory,
  AnswerStyleMap,
} from '../shared/types';
import { DEFAULT_ANSWER_STYLE_MAP } from '../shared/types';
// V1.12 课表来源的合法值收敛（脏值 / 老配置缺这个键 → 一律 'imported'）
import { resolveScheduleSource } from '../shared/schedule-source';

/** 全量默认设置（六组映射 + 个性化/交互/主题定时；默认值即设计文档决策） */
export const DEFAULT_SETTINGS: Settings = {
  autoStart: true,
  closeToTray: true,
  clearHistoryOnQuit: false,
  selectionWatch: true,
  dockToLine: true,
  dockAutoHide: false,
  ballAlwaysVisible: true,
  // fix20：点球判据诊断带与遥测选通，默认都关（不打扰课堂、不上传任何东西）
  ballDiagStrip: false,
  telemetryOptIn: false,
  // fix4：实况窗默认进任务栏（与 fix3 windows.ts 的静态行为一致）
  liveShowInTaskbar: true,
  // Valpha-fix5：点球默认按课表科目自动选 3D 实验；老师可在「设置 → 通用」固定成某一个
  labDefaultExperiment: 'auto',
  // Valpha-fix6：点球默认读屏按题生成实验（没配 Key 时自动回落内置实验）
  labAutoAi: true,
  // Valpha-fix7：调试模式默认关（它放宽的是「课堂状态」这道安全门，默认不能开）
  debugMode: { enabled: false, includeWhiteboard: false },
  shortcuts: { live: 'Alt+Space', screenshot: 'Alt+S', quickAsk: 'Alt+Q', command: 'Alt+K' },
  aiMode: 'mock',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  temperature: 0.7,
  // V1.6.1：视觉模型默认全空 = 完全复用语言模型配置（旧用户升级后行为不变）
  visionApi: { baseUrl: '', apiKey: '', model: '' },
  // fix4：图解模型默认全空 = 回落视觉模型 / 主模型（旧用户升级后行为不变）
  diagramApi: { baseUrl: '', apiKey: '', model: '' },
  /**
   * 云端 AI 网关（Vbeta）：老师用账号密码登录（身份源可为 Halo），模型 / Key / 学科策略
   * 全部由网页后台集中配置，这里只存登录态与后台下发的**只读** config。
   * 终端不保存任何上游密钥，也不再由老师选模型。
   */
  cloud: {
    enabled: false,
    baseUrl: 'https://aibar.ty2c.com',
    token: '',
    loginName: '',
    displayName: '',
    tenantName: '',
    role: '',
    config: null as CloudRuntimeConfig | null,
  },
  // V1.8.4：从未跑过连接校验（设置首页卡片 / 实况窗状态点据此显示「待验证」）
  aiTested: null,
  translateTargetLang: '英文',
  polishStyle: '简洁专业',
  theme: 'system',
  // V1.8.1：主色唯一真源（外观「主题配色」），默认琥珀金
  palette: 'amber',
  // V1.8.1：accent 已废弃（仅作迁移输入），保留默认值让老配置读得懂、也让契约字段不缺项
  accent: 'amber',
  pageTheme: 'default',
  // V1.8.2 无障碍轴（默认值）：高对比度关、字号 100%
  contrast: 'normal',
  fontScale: 1,
  ballStyle: 'halo',
  ballMaterial: 'obsidian',
  ballSize: 96,
  ballOpacity: 1,
  ballBreathe: false,
  assistantName: 'AiBAR',
  customSystemPrompt: '',
  promptTemplates: [
    { id: 'tpl-pro', name: '专业顾问', text: '你是一位严谨专业的顾问，回答结构化、有依据、可执行。' },
    { id: 'tpl-casual', name: '口语朋友', text: '你是一位随和的聊天朋友，用自然口语交流，轻松不刻板。' },
    { id: 'tpl-zh', name: '中文润色官', text: '你是中文润色专家，只优化中文表达，保持原意，输出润色结果。' },
    { id: 'tpl-en', name: '英文陪练', text: 'You are an English speaking partner. Correct my English gently and explain. ' },
  ],
  activeTemplateId: null,
  /**
   * V1.11 回答风格：四个入口（实况窗 / 快问 / 截图 / 命令面板）各一套「长度 + 语气」。
   *
   * 默认值从 `shared/types` 的 `DEFAULT_ANSWER_STYLE_MAP` 拷一份（不在这里手写四遍，
   * 否则以后调默认风格要改两处、漏一处就分叉）。渲染层 `answerStyleOf()` 仍保留
   * 「字段缺失即回落」的分支——老用户盘上没有这一组时它才是真正生效的那条路。
   */
  answerStyle: { ...DEFAULT_ANSWER_STYLE_MAP },
  redactSensitive: false,
  classroomMode: false,
  classIslandCompat: false,
  activeMode: false,
  detectBoardEnabled: true,
  pptAuthorized: false,
  activeModeDisableDrag: true,
  activeSubjectModes: {
    chinese: 'off',
    math: 'off',
    english: 'off',
    physics: 'off',
    chemistry: 'off',
    biology: 'off',
    politics: 'off',
    history: 'off',
    geography: 'off',
  },
  /**
   * Valpha-fix2 N07：每科触发方式（多选）。默认全空 = 不自动触发。
   *
   * 这里刻意不预填「全部勾上」：默认不触发是安全默认（老师装完不会有球自己在动），
   * 但设置页里必须写明「现在不会自动触发」并给一键全选，否则用户又会说"没这个功能"。
   */
  activeSubjectTriggers: {},
  /** N05/N12：默认全 0 档（不改，不动老师课件）+ 高亮开（改了什么要看得见） */
  pptRewrite: {
    bySubject: {
      chinese: 0,
      math: 0,
      english: 0,
      physics: 0,
      chemistry: 0,
      biology: 0,
      politics: 0,
      history: 0,
      geography: 0,
    },
    highlight: true,
    /** fix3：默认不静默（逐次确认）、球隐藏时仍可改写（不受球状态限制） */
    silent: false,
    allowWhenBallHidden: true,
  },
  /** N06：两条隐藏规则默认都不启用（避免装完球消失吓到人） */
  hideRules: { duringClass: false, programs: [] },
  /** N13：摘要浮窗默认开、4s 自动收（用户明确要高优先级且不打扰） */
  summaryPopover: { enabled: true, autoHideMs: 4000 },
  /** N14：被动模式默认关（备用路径，按需开） */
  passiveMode: { enabled: false },
  /** N09：课前 120s 预授权默认开（用户明确要求）；fix7：拒绝后本节不再弹（历史口径） */
  preclassConsent: { enabled: true, leadSeconds: 120, askAgainNextLesson: false },
  classIslandHttpUrl: '',
  classIslandManualPhase: 'auto',
  classIslandManualSubject: 'auto',
  // fix4：老师原话「也没有在文科开启麦克风」。默认关意味着装完从不主动听声，
  // 与「文科上课自动转写」的产品口径相悖；改为默认开（老师仍可在设置里显式关掉）。
  voiceRecognition: { enabled: true, baseUrl: '', apiKey: '', model: 'whisper-1' },
  // fix8：baseUrl / apiKey 独立（空 = 回落语言模型，老配置行为不变）
  imageGen: { enabled: false, model: 'gpt-image-1', size: '1024x1024', baseUrl: '', apiKey: '' },
  runPriority: 'normal',
  /**
   * 自动备份默认**开**（本轮产品口径）：每小时、空闲才备份、保留 5 份。
   *
   * 注意这个默认值只对「settings.json 里根本没有 autoBackup 这个键」的配置生效。
   * 老用户盘上已经有了这一组（`mergeSettings` 逐字保留盘上的 enabled），
   * 所以升级不会把「我特意关掉了自动备份」的人重新打开——默认值永远打不过用户的选择。
   * 详见 mergeSettings 的注释与 tests/recycle-bin.test.mjs 的「默认值不覆盖老配置」用例。
   */
  autoBackup: { enabled: true, intervalMin: 60, keepCount: 5 },
  // V1.7 分内容备份：默认全选（会话 + 提示词 + 设置 + 便签）
  backupContent: ['sessions', 'prompts', 'settings', 'notes'],
  // V1.7 空闲才备份：无操作 5 分钟才落盘，绝不打断工作流
  backupIdleOnly: true,
  // V1.7 课表：默认关闭（教师按需录入），提前量 10 分钟
  schedule: { enabled: false, lessons: [], prepLeadMin: 10 },
  /**
   * V1.12 课表来源：算课表时信谁。
   * - `imported`（**默认**）：用上面 `schedule.lessons` 这份导入快照。
   * - `classisland`：每次重算都重读 ClassIsland 档案（改了课就跟上）。
   *
   * 默认值必须是 `imported`：老用户盘上的 settings.json 里**没有**这个键，
   * `mergeSettings` 会让新默认值补上，但绝不能因此改变老用户的行为。
   */
  scheduleSource: 'imported',
  // V1.7 课堂静默：上课时段球降为静音态
  quietInClass: true,
  ttsEnabled: false,
  voiceInputEnabled: false,
  ocrEnabled: false,
  quickActions: [
    { key: 'screenshot', visible: true, order: 0 },
    { key: 'quickAsk', visible: true, order: 1 },
    { key: 'recent', visible: true, order: 2 },
    { key: 'settings', visible: true, order: 3 },
  ],
  themeSchedule: { enabled: false, lightTime: '07:00', darkTime: '19:00' },
  version: '0.0.0', // 占位符：运行期被 appDisplayVersion() 覆盖（对外展示名，见 app-version.ts）
  onboarded: false,
};

const DEFAULT_APP_STATE: AppState = {
  activeSessionId: null,
  onboarded: false,
  ballPositions: {},
  liveBounds: {},
  notes: [],
  /**
   * V1.10 本节课许可协议：初始为空记录。
   * `date: ''` 与任何真实日期都不相等 → 第一次读取就自动「跨天清零」成当天，无需额外初始化。
   */
  lessonConsent: { date: '', asked: [], granted: [] },
};

/** 删除墓碑：保留快照与超时时间，5s 内可撤销 */
interface Tombstone {
  session: Session;
  expireAt: number;
}

/** 合法主题配色（与 shared/types 的 PaletteMode 同口径；用于拦掉脏数据） */
const PALETTE_MODES: readonly PaletteMode[] = ['amber', 'ink', 'obsidian'];

/** 把任意读到的值收敛成合法 PaletteMode；非法 / 缺省返回 null（由调用方决定回落策略） */
function normalizePalette(raw: unknown): PaletteMode | null {
  return PALETTE_MODES.includes(raw as PaletteMode) ? (raw as PaletteMode) : null;
}

/**
 * V1.8.1 主题配色解析（含旧配置迁移）。
 *
 * 背景：V1.8.0 及以前，「主色」轴存的是 `accent: 'amber' | 'ink'`，`palette` 只是渲染层
 * store 里的影子字段。V1.8.1 把主色收敛到 `palette` 后，老配置里**没有** `palette`，
 * 若直接取默认值，选过墨蓝的用户升级后会被悄悄改成琥珀金——外观回退是最难当场发现的
 * 一类回归，因此迁移必须显式做：
 *   ① 磁盘上已经有合法 `palette` → 一切以它为准（用户在新版本里选过的值，绝不覆盖）；
 *   ② 没有 `palette` 但旧 `accent === 'ink'` → 折成 `palette: 'ink'`（保住墨蓝观感）；
 *   ③ 兜底（全新安装 / 旧值本就是 amber / 脏数据）→ 默认配色。
 * 函数是**幂等**的：同一份老配置反复启动得到同一结果，不依赖迁移只跑一次。
 */
function resolvePalette(base: Settings, patch: Partial<Settings> | undefined): PaletteMode {
  const explicit = normalizePalette(patch?.palette);
  if (explicit !== null) return explicit;
  // 老配置迁移：只有 accent，没有 palette
  if (patch?.accent === 'ink') return 'ink';
  return base.palette;
}

/**
 * 合并持久化设置与默认值。
 * 纯浅合并会丢掉默认值里新增的嵌套字段（例：V1.6.1 给 voiceRecognition 加了 baseUrl / apiKey），
 * 导致升级后读取到 undefined；所以对已知的对象型设置再各做一层对象内合并。
 * V1.8.1：`palette` 是标量（浅合并即可覆盖），但必须走 `resolvePalette` 才能把旧 `accent` 迁过来。
 */
function mergeSettings(base: Settings, patch: Partial<Settings> | undefined): Settings {
  const merged = { ...base, ...(patch ?? {}) } as Settings;
  merged.palette = resolvePalette(base, patch);
  merged.visionApi = { ...base.visionApi, ...(patch?.visionApi ?? {}) };
  // fix4：老 settings.json 没有 diagramApi / liveShowInTaskbar，浅合并会让它们直接变 undefined；
  // 这里补对象内合并，标量则由 `...base` 的默认值兜住（老配置不会被强制改写）。
  merged.diagramApi = { ...base.diagramApi, ...(patch?.diagramApi ?? {}) };
  // Vbeta：云端配置。老配置（带 model / byok 的 Gitee 时代）会被收敛到新结构，
  // 且旧令牌一律作废——服务端身份根已从 users 换成 accounts，必须重新用账号密码登录。
  const cloudPatch = (patch?.cloud ?? {}) as Record<string, unknown>;
  const legacy = typeof cloudPatch.model === 'string' || typeof cloudPatch.byok === 'string'
    || typeof (base.cloud as unknown as Record<string, unknown>).byok === 'string';
  const str = (key: string, fallback: string): string =>
    typeof cloudPatch[key] === 'string' ? String(cloudPatch[key]) : fallback;
  merged.cloud = {
    enabled: typeof cloudPatch.enabled === 'boolean' ? cloudPatch.enabled : base.cloud.enabled,
    baseUrl: str('baseUrl', base.cloud.baseUrl),
    token: legacy ? '' : str('token', base.cloud.token),
    loginName: str('loginName', base.cloud.loginName),
    displayName: str('displayName', base.cloud.displayName),
    role: str('role', base.cloud.role),
    config:
      cloudPatch.config && typeof cloudPatch.config === 'object' && !Array.isArray(cloudPatch.config)
        ? (cloudPatch.config as CloudRuntimeConfig)
        : base.cloud.config,
  };
  // Valpha-fix5：老 settings.json 没有 labDefaultExperiment，浅合并对字符串其实够用，
  // 但仍挡一道「非字符串 / 空串」，避免备份恢复写进脏值让 localExperimentFor 拿到怪东西。
  if (typeof merged.labDefaultExperiment !== 'string' || merged.labDefaultExperiment.trim() === '') {
    merged.labDefaultExperiment = base.labDefaultExperiment;
  }
  // Valpha-fix6：老配置没有 labAutoAi，补默认 true；脏值（字符串 "false" 等）一律按默认处理
  if (typeof merged.labAutoAi !== 'boolean') {
    merged.labAutoAi = base.labAutoAi;
  }
  merged.voiceRecognition = { ...base.voiceRecognition, ...(patch?.voiceRecognition ?? {}) };
  merged.imageGen = { ...base.imageGen, ...(patch?.imageGen ?? {}) };
  /*
   * fix8：出图地址 / Key 必须逐字段收敛成字符串。
   *
   * 设置页会把整个 `imageGen` 对象写回（含 baseUrl / apiKey）。盘上手改过的
   * 脏值（null / 数字 / 空白）如果原样留着，`configFor('imagegen')` 里
   * `.trim()` 会直接抛 TypeError —— 表现是"点球就白屏"，而不是一句可读的提示。
   */
  for (const key of ['baseUrl', 'apiKey', 'model', 'size'] as const) {
    const v = (merged.imageGen as Record<string, unknown>)[key];
    (merged.imageGen as Record<string, unknown>)[key] = typeof v === 'string' ? v : '';
  }
  if (!merged.imageGen.model) merged.imageGen.model = base.imageGen.model;
  if (!merged.imageGen.size) merged.imageGen.size = base.imageGen.size;
  merged.autoBackup = { ...base.autoBackup, ...(patch?.autoBackup ?? {}) };
  // ↑ 这一行是「新默认值不覆盖老用户」的全部机关：盘上有 autoBackup.enabled 时，
  //   patch 里的 enabled 会盖掉 base（= 新默认值 true），用户关掉的就还是关着的。
  //   只有盘上整组缺失时才会读到新默认值——那正是「没有该字段」的情形。
  merged.schedule = { ...base.schedule, ...(patch?.schedule ?? {}) };
  // V1.12 课表来源：只认两个合法值，其余（含老配置里根本没这个键）一律按 'imported'。
  // 认不出来就当「用导入快照」——绝不因为一个脏值就把老用户切到实时模式。
  merged.scheduleSource = resolveScheduleSource(patch?.scheduleSource ?? base.scheduleSource);
  // V1.8.5 补齐此前漏掉的三组嵌套对象。漏掉的后果有两个，都很难自查：
  // ① 局部更新会把整组抹掉——只传 {schedule:{enabled:false}} 就连课表、提前量一起清空；
  // ② 恢复旧版本备份时，新版本新增的键会消失（shortcuts.command、activeSubjectModes.biology…）。
  // 数组（promptTemplates / quickActions / backupContent）保持整体替换语义，不在这里合并。
  merged.shortcuts = { ...base.shortcuts, ...(patch?.shortcuts ?? {}) };
  merged.themeSchedule = { ...base.themeSchedule, ...(patch?.themeSchedule ?? {}) };
  merged.activeSubjectModes = { ...base.activeSubjectModes, ...(patch?.activeSubjectModes ?? {}) };
  /**
   * Valpha-fix2：本轮新增的五组配置，走同一套「新默认值不覆盖老用户」逻辑。
   *
   * 触发方式（N07）例外——它是**单值→多选的结构变更**，必须按科目整体替换而不是浅合并，
   * 否则老值（字符串）与新值（数组）会同时躺在同一个键上。迁移在
   * `src/shared/settings-migrate.ts` 里做，这里只保证「没有就补默认」。
   */
  merged.activeSubjectTriggers = patch?.activeSubjectTriggers
    ? { ...(base.activeSubjectTriggers ?? migrateSubjectTriggers(base.activeSubjectModes, null).triggers), ...patch.activeSubjectTriggers }
    : (base.activeSubjectTriggers ?? migrateSubjectTriggers(base.activeSubjectModes, null).triggers);
  // 其余四组是纯新增的嵌套对象，缺省即默认、有值则整组以 patch 为准（再补一层组内默认）
  merged.pptRewrite = {
    ...DEFAULT_PPT_REWRITE,
    ...(base.pptRewrite ?? {}),
    ...(patch?.pptRewrite ?? {}),
    bySubject: {
      ...DEFAULT_PPT_REWRITE.bySubject,
      ...(base.pptRewrite?.bySubject ?? {}),
      ...(patch?.pptRewrite?.bySubject ?? {}),
    },
  };
  merged.hideRules = { ...DEFAULT_HIDE_RULES, ...(base.hideRules ?? {}), ...(patch?.hideRules ?? {}) };
  merged.summaryPopover = {
    ...DEFAULT_SUMMARY_POPOVER,
    ...(base.summaryPopover ?? {}),
    ...(patch?.summaryPopover ?? {}),
  };
  merged.passiveMode = { ...DEFAULT_PASSIVE_MODE, ...(base.passiveMode ?? {}), ...(patch?.passiveMode ?? {}) };
  merged.preclassConsent = {
    ...DEFAULT_PRECLASS_CONSENT,
    ...(base.preclassConsent ?? {}),
    ...(patch?.preclassConsent ?? {}),
  };
  // Valpha-fix7：调试模式（缺省关）。与非嵌套字段一样走「base 默认 → 盘上值 → patch」三层，
  // 并逐字段收敛成布尔：脏值（字符串 "true" / 数字 / null）一律回落到默认 false——
  // 这一位放宽的是一道安全门，认不准就必须是"关"，不能靠 `Boolean()` 把 "false" 判成开。
  merged.debugMode = {
    enabled:
      (patch?.debugMode ?? base.debugMode ?? DEFAULT_DEBUG_MODE).enabled === true,
    includeWhiteboard:
      (patch?.debugMode ?? base.debugMode ?? DEFAULT_DEBUG_MODE).includeWhiteboard === true,
  };
  // V1.11 回答风格：按**入口**逐组合并（不是整体替换）。
  // 四个入口各是一套独立配置，只改「截图」时把另外三个原样保留下来；
  // 渲染层写回时虽会带齐四个入口，但这条合并不依赖它——契约错一次就不该丢用户的设置。
  // `base.answerStyle` 在类型上是可选的（老配置没有这一组），所以先落到默认 map 再展开，
  // 否则展开出来的是四个「可能 undefined」的键，赋不回 `AnswerStyleMap`。
  const baseAnswerStyle: AnswerStyleMap = base.answerStyle ?? DEFAULT_ANSWER_STYLE_MAP;
  merged.answerStyle = { ...baseAnswerStyle, ...(patch?.answerStyle ?? {}) };
  /**
   * V1.0.0-alpha：落盘前的**脏值收敛**（发售前审查查出两类静默失效）。
   *
   * 1. `ballSize: NaN` → `JSON.stringify` 把 NaN 写成 `null` → 下次启动 `--ball-size: nullpx`
   *    是非法 CSS，球尺寸静默回落到浏览器默认；`apply()` 还会拿 null 去调 set-ball-size。
   * 2. `schedule.lessons` 不是数组（手改配置 / 坏备份 / 将来某个写入方漏了类型）→
   *    `schedule-service` 的 `lessons.filter` 抛 TypeError，被 tick 的 catch 吞掉，
   *    **课表引擎每 30s 静默抛一次错、状态永久冻结在旧快照，UI 一点提示都没有**。
   *
   * 这里只做「让值是合法的」，不做业务校验（业务校验各有各的落点）。
   * 认不出来的值一律回到 base 的旧值 —— 宁可保持原样，也不要写一个会让人肉排查半天的脏值。
   */
  merged.ballSize = finiteOr(merged.ballSize, base.ballSize, 48, 200);
  merged.fontScale = finiteOr(merged.fontScale, base.fontScale, 0.8, 2);
  if (!(typeof merged.schedule === 'object' && merged.schedule !== null)) {
    merged.schedule = base.schedule;
  }
  if (!Array.isArray(merged.schedule.lessons)) {
    merged.schedule = { ...merged.schedule, lessons: base.schedule?.lessons ?? [] };
  }
  return merged;
}

/**
 * 数值收敛：非有限数（NaN / Infinity / 字符串数字）或越界时回到 fallback 并夹进区间。
 * 与 `mergeSettings` 里的 normalizePalette 同一思路：脏值不该被写进磁盘。
 */
function finiteOr(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export class StoreService {
  private settingsFile = '';
  private sessionsFile = '';
  private appStateFile = '';
  private filesDir = '';
  /** 回收站会话目录：<userData>/recycle/sessions（init 时创建；失败时保持空串） */
  private recycleDir = '';
  private settings: Settings = { ...DEFAULT_SETTINGS };
  /**
   * 落盘队列：settings / sessions / app-state 三份文件**共用**一条。
   * 必须排队的原因：Windows 上两个 rename 指向同一个目标文件时，后一个会 EPERM/EBUSY；
   * 而 flushSessions / flushAppState 在十几处都是 `void ...`（不 await）并发触发，
   * 不排队就会随机丢掉一次写——错误还被吞掉，表现就是「会话莫名其妙少了几条」。
   */
  private writeQueue: Promise<void> = Promise.resolve();
  private sessions: Session[] = [];
  private appState: AppState = { ...DEFAULT_APP_STATE };
  private tombstones = new Map<string, Tombstone>();

  /** 启动时调用：依次读取三份 JSON，损坏则回落默认并重写 */
  async init(): Promise<void> {
    const userData = app.getPath('userData');
    this.settingsFile = path.join(userData, 'settings.json');
    this.sessionsFile = path.join(userData, 'sessions.json');
    this.appStateFile = path.join(userData, 'app-state.json');
    this.filesDir = path.join(userData, 'aibar-files');
    this.recycleDir = path.join(userData, RECYCLE_ROOT_DIR_NAME, RECYCLE_SESSIONS_DIR_NAME);
    await fs.promises.mkdir(this.filesDir, { recursive: true });
    // 回收站目录建不出来（磁盘满 / 权限）不该让应用起不来：此时把路径清空，
    // 后续删除会明确拒绝（而不是悄悄硬删），见 removeSession。
    try {
      await fs.promises.mkdir(this.recycleDir, { recursive: true });
    } catch (err) {
      console.error('[store] 回收站目录不可用，本次运行将拒绝删除会话（避免会话直接丢失）', err);
      this.recycleDir = '';
    }

    this.settings = await this.readJson<Settings>(this.settingsFile, DEFAULT_SETTINGS);
    this.sessions = await this.readJson<Session[]>(this.sessionsFile, []);
    this.appState = await this.readJson<AppState>(this.appStateFile, DEFAULT_APP_STATE);
    // 合并默认键，避免旧版本缺字段
    this.settings = { ...mergeSettings(DEFAULT_SETTINGS, this.settings), version: appDisplayVersion() };
    this.appState = { ...DEFAULT_APP_STATE, ...this.appState };
    /**
     * N15：启动时清一次会话垃圾。
     *
     * 顺序很重要：先清理空会话，再压上限。反过来的话，
     * 一批空会话会把真正有用的老会话挤出上限之外（按 updatedAt 排序时空会话反而最新）。
     */
    try {
      const prunedEmpty = this.pruneEmptySessions();
      const capped = this.capSessions();
      if (prunedEmpty > 0 || capped > 0) {
        console.warn(`[store] 会话治理：清理空会话 ${prunedEmpty} 条，超上限归档 ${capped} 条`);
      }
    } catch (err) {
      console.error('[store] 会话治理失败（忽略，不影响启动）', err);
    }
    // 保留期清理：启动时做一次。用户可能几周没开过这个应用，
    // 「打开抽屉时清理」在这种情况下永远不会触发，所以启动这一遍不能省。
    try {
      const purged = await this.purgeExpiredRecycled();
      if (purged.ids.length > 0) {
        console.warn(`[store] 已清理 ${purged.ids.length} 条超过 ${RECYCLE_RETENTION_DAYS} 天保留期的回收站记录`);
      }
    } catch (err) {
      console.error('[store] 回收站过期清理失败（忽略，下次启动再试）', err);
    }
  }

  /**
   * 读一份 JSON 配置。
   *
   * V1.8.5 起不再「读不出来就用默认值把原文件覆盖掉」。
   * 那个做法在 Windows 上格外危险：文件被 OneDrive / 杀软短暂占用（EBUSY / EACCES）时，
   * 一次读失败就会把用户的 API Key、课表、全部提示词**永久抹掉**，而且现场也没了——
   * 这正是「老师配好的模型 API 丢了」最难排查的那种成因。
   * 现在分三种情况：
   * ① 文件不存在（全新安装）→ 写一份默认值，正常；
   * ② 文件读不到（占用 / 权限）→ **原文件一个字节都不动**，本次用默认值跑；
   * ③ 内容不是合法 JSON（损坏）→ 先把坏现场留档成 .corrupt-<时间戳>，
   *    留档成功才用默认值重建原路径；留档失败就保持原样，绝不覆盖。
   */
  private async readJson<T>(file: string, fallback: T): Promise<T> {
    let raw: string;
    try {
      raw = await fs.promises.readFile(file, 'utf-8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        await this.writeJson(file, fallback);
        return fallback;
      }
      console.error(
        `[store] 读取 ${file} 失败（${code ?? 'EUNKNOWN'}）：已保留原文件，本次使用默认值`,
        err,
      );
      return fallback;
    }
    try {
      return JSON.parse(raw) as T;
    } catch (err) {
      const kept = await this.preserveCorrupt(file, raw);
      if (kept) await this.writeJson(file, fallback);
      console.error(
        `[store] ${file} 不是合法 JSON${kept ? `，坏内容已留档到 ${kept}` : '，留档失败（未覆盖原文件）'}；本次使用默认值`,
        err,
      );
      return fallback;
    }
  }

  /**
   * 损坏文件留档：优先改名（腾出原路径让新配置写进去），失败则复制一份内容。
   * 返回留档路径；都失败时返回 null——调用方据此决定**不**覆盖原文件。
   */
  private async preserveCorrupt(file: string, raw: string): Promise<string | null> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = `${file}.corrupt-${stamp}`;
    try {
      await fs.promises.rename(file, dest);
      return dest;
    } catch {
      try {
        await fs.promises.writeFile(dest, raw, 'utf-8');
        return dest;
      } catch (err) {
        console.error(`[store] 损坏文件留档失败：${dest}`, err);
        return null;
      }
    }
  }

  /**
   * 写一份 JSON：先写唯一临时名，再 rename 覆盖。
   * 临时名必须唯一——固定 `${file}.tmp` 时并发写会互相抢：先完成的那个把 tmp 搬走后，
   * 后一个 rename 必然 ENOENT，而调用方多是 `void this.flushXxx()`（不 await），
   * 错误被吞掉 → 静默丢数据。唯一 tmp 把「静默失败」降级为「后写覆盖先写」（符合全量覆盖语义）。
   */
  private async writeJson(file: string, data: unknown): Promise<void> {
    const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8');
      await fs.promises.rename(tmp, file);
    } catch (err) {
      await fs.promises.unlink(tmp).catch(() => undefined);
      throw err;
    }
  }

  // ============ 设置 ============

  getSettings(): Settings {
    return this.settings;
  }

  /** 把一次落盘挂到写队列尾部：按发起顺序依次写；某次失败不阻断后续任务 */
  private enqueueWrite(task: () => Promise<void>): Promise<void> {
    const run = this.writeQueue.catch(() => undefined).then(task);
    this.writeQueue = run;
    return run;
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    // 必须走 mergeSettings 而不是裸展开：裸展开是**顶层**浅合并，
    // 传 {schedule:{enabled:false}} 会把 schedule 整组替换掉，
    // 用户的课表和提前量当场蒸发（settings.json 里已经是一片空白）。
    // mergeSettings 对每个嵌套组再合并一层，且补齐了 shortcuts / themeSchedule / activeSubjectModes。
    const next = { ...mergeSettings(this.settings, patch), version: appDisplayVersion() };
    this.settings = next;
    await this.enqueueWrite(() => this.writeJson(this.settingsFile, next));
    return next;
  }

  // ============ 会话 ============

  listSessions(): SessionSummary[] {
    return this.sessions
      .map((s) => ({
        id: s.id,
        title: s.title,
        pinned: s.pinned,
        messageCount: s.messages.length,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      }))
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      });
  }

  getSession(id: string): Session | null {
    return this.sessions.find((s) => s.id === id) ?? null;
  }

  /** V1.7 便签落盘：让「备份便签」这一类有真实数据可备（此前便签只存在窗口里） */
  addNote(text: string): StickyNote {
    const note: StickyNote = { id: randomUUID(), text: text.slice(0, 20_000), ts: Date.now() };
    this.appState = { ...this.appState, notes: [note, ...(this.appState.notes ?? [])].slice(0, 200) };
    void this.flushAppState();
    return note;
  }

  /** V1.7 便签清单（备份面板展示条数、备份时取内容） */
  listNotes(): StickyNote[] {
    return this.appState.notes ?? [];
  }

  /**
   * N15：会话幂等键。同一自然日 + 同一课时只对应一个会话。
   *
   * 目前没有课时 id（课表与主动模式的会话绑定留到下一轮），所以统一落到 `adhoc`：
   * 一天的临时问答归一个会话。**这已经能消灭 90% 的"会话暴增"**——
   * 用户看到几十条空会话，绝大多数是 ensureActiveSession 被反复调用产生的同日临时会话。
   */
  private sessionKeyOf(now: Date = new Date()): string {
    return sessionKeyOf(now);
  }

  createSession(title?: string, key?: string): Session {
    const now = Date.now();
    const session: Session = {
      id: randomUUID(),
      title: title?.trim() || '新对话',
      pinned: false,
      messages: [],
      createdAt: now,
      updatedAt: now,
      ...(key ? { key } : {}),
    };
    this.sessions.unshift(session);
    this.appState.activeSessionId = session.id;
    void this.flushSessions();
    void this.flushAppState();
    return session;
  }

  /**
   * N15：按 key 幂等取会话，没有才建。
   *
   * 为什么不用「先 await 查询再建」：Node 单线程里同步的"查-建"本身是原子的，
   * 加 await 反而会把中间态让出去，两个并发调用都能查到空 → 各建一条。
   * 所以这里**全程同步**，任何调用方都不许在中间插入异步。
   */
  getOrCreateSession(key?: string): Session {
    const k = key ?? this.sessionKeyOf();
    const hit = this.sessions.find((s) => s.key === k);
    if (hit) return hit;
    return this.createSession(undefined, k);
  }

  /**
   * N15：清理空会话（0 条消息）。
   *
   * 策略：**保留最多 1 条空会话**（否则用户打开就是"没有任何会话"的空列表，
   * 还得自己点新建才能开始输入）。其余空会话直接丢弃。
   *
   * @returns 清掉的条数（用于日志）
   */
  pruneEmptySessions(): number {
    const before = this.sessions.length;
    const r = pruneEmptySessions(this.sessions, this.appState.activeSessionId ?? null);
    this.sessions = r.kept;
    /**
     * 注意：这里**不能**在清空后补一条空会话。
     *
     * 第一版写过 `if (this.sessions.length === 0) createSession()`，后果是
     * 「全新安装 / 空配置」的 store 在 init 阶段就凭空多出一条空会话——
     * 备份导出会多带一节没内容的课，用户看到的就是「我明明没聊过，历史里却有一条」。
     * 需要会话的地方（ensureActiveSession）本来就会按需创建，不需要在这里兜底。
     */
    const removed = before - this.sessions.length;
    if (removed > 0) void this.flushSessions();
    return Math.max(0, removed);
  }

  /**
   * N15：会话总数上限。超出时把**最旧的未置顶**会话移出列表（不删文件）。
   *
   * 为什么是移出列表而不是删盘：老师可能半年后要回看某节课，
   * 但他绝不会想要一个装了 2000 条会话的列表。
   */
  capSessions(limit = 200): number {
    const before = this.sessions.length;
    const r = capSessions(this.sessions, limit);
    this.sessions = r.kept;
    const removed = before - this.sessions.length;
    if (removed > 0) void this.flushSessions();
    return removed;
  }

  renameSession(id: string, title: string): Session {
    const s = this.requireSession(id);
    s.title = title.trim() || s.title;
    s.updatedAt = Date.now();
    void this.flushSessions();
    return s;
  }

  /**
   * 删除会话：**先落回收站，再从列表移除**，顺序不可颠倒。
   *
   * 两个刻意的取舍：
   * ① 写回收站用同步 IO（writeFileSync + renameSync）。
   *    `ipc.ts` 的 SESSION_REMOVE handler 不 await 返回值，一旦这里改成异步写盘，
   *    渲染层就有机会在「回收站文件还没落盘」时先看到列表里少了这条会话——
   *    此刻崩溃/断电，这条会话就真的没了，而用户以为自己只是删了一下。
   *    删除是低频操作，同步写几 KB 的代价远小于丢一条会话。
   * ② 落盘失败就**不删**（抛错给上层）。宁可这次删除失败、用户再点一次，
   *    也不能出现「列表里没了、回收站里也没有」的中间态。
   *
   * 墓碑（5s 撤销）照旧保留：它是内存里更快的撤销路径，与回收站不冲突。
   */
  removeSession(id: string): void {
    const idx = this.sessions.findIndex((s) => s.id === id);
    if (idx < 0) return;
    // ① 先落回收站（失败即抛，原会话原封不动）
    this.writeRecycleSync(this.sessions[idx]);
    // ② 再删原记录
    const [removed] = this.sessions.splice(idx, 1);
    this.tombstones.set(id, { session: removed, expireAt: Date.now() + 5000 });
    if (this.appState.activeSessionId === id) {
      this.appState.activeSessionId = this.sessions[0]?.id ?? null;
      void this.flushAppState();
    }
    void this.flushSessions();
  }

  /** 置顶 / 取消置顶 */
  togglePin(id: string): Session {
    const s = this.requireSession(id);
    s.pinned = !s.pinned;
    s.updatedAt = Date.now();
    void this.flushSessions();
    return s;
  }

  /**
   * 恢复会话。三条路径，优先级从快到慢：
   * ① 内存墓碑（5s 内撤销，最快，不碰磁盘）；
   * ② 会话本来就在（重复恢复）→ 原样返回；
   * ③ **回收站**（本轮新增）：从 <userData>/recycle/sessions/<id>.json 读回完整会话。
   *
   * ③ 让既有的 `aibar:session:restore` 通道直接支持「最近删除」里的恢复，
   * 不需要再开一条新 IPC 通道——恢复语义本来就是「把这个 id 的会话弄回来」。
   */
  restoreSession(id: string): Session {
    const tomb = this.tombstones.get(id);
    if (tomb) {
      this.tombstones.delete(id);
      const s = tomb.session;
      if (!this.sessions.find((x) => x.id === id)) this.sessions.unshift(s);
      // 墓碑恢复后要把回收站那份删掉，否则「最近删除」里会留一条点不进去的幽灵记录
      this.dropRecycleSync(id);
      void this.flushSessions();
      return s;
    }
    const existing = this.getSession(id);
    if (existing) return existing;
    const recycled = this.readRecycleSync(id);
    if (!recycled) throw new Error('该会话已无法恢复');
    this.sessions.unshift(recycled);
    this.dropRecycleSync(id);
    void this.flushSessions();
    return recycled;
  }

  setActiveSession(id: string): void {
    this.appState.activeSessionId = id;
    void this.flushAppState();
  }

  /**
   * 确保存在一个活跃会话；无则**按当日 key 幂等**取/建（N15）。
   *
   * 旧实现是无条件 `createSession()`：只要 activeId 失效就新建一条，
   * 而 activeId 失效在"会话被清理/被归档/列表还没加载完"时都会发生 ——
   * 窗口 focus、effect 重跑、IPC 重放各来一次，就是用户看到的"会话暴增"。
   */
  ensureActiveSession(): Session {
    const activeId = this.appState.activeSessionId;
    const existing = activeId ? this.getSession(activeId) : null;
    if (existing) return existing;
    return this.getOrCreateSession();
  }

  appendMessage(sessionId: string, msg: Omit<Message, 'id' | 'createdAt'>): Message {
    const s = this.requireSession(sessionId);
    const full: Message = { ...msg, id: randomUUID(), createdAt: Date.now() };
    s.messages.push(full);
    s.updatedAt = full.createdAt;
    if (s.title === '新对话' && msg.role === 'user' && msg.content.trim()) {
      s.title = msg.content.trim().slice(0, 12);
    }
    void this.flushSessions();
    return full;
  }

  updateMessage(sessionId: string, messageId: string, patch: Partial<Message>): void {
    const s = this.requireSession(sessionId);
    const m = s.messages.find((x) => x.id === messageId);
    if (!m) return;
    Object.assign(m, patch);
    s.updatedAt = Date.now();
    void this.flushSessions();
  }

  /** @param cards 可选讲解卡片：追加到会话消息之后（同样过脱敏） */
  async exportSessionMd(id: string, cards?: ExportCard[]): Promise<string | null> {
    const s = this.getSession(id);
    if (!s) return null;
    const redact = this.settings.redactSensitive ? StoreService.redactText : (x: string) => x;
    const lines: string[] = [`# ${s.title}`, '', `> 导出时间：${new Date().toLocaleString('zh-CN')}`, ''];
    for (const m of s.messages) {
      lines.push(m.role === 'user' ? '## 用户' : '## AiBAR');
      if (m.quote) lines.push(`> 引用：${redact(m.quote.text.slice(0, 200))}`);
      lines.push('', redact(m.content), '');
    }
    // 讲解卡片：与 PDF / DOCX 共用同一套环节标签（题目 / 讲解 / 追问 / 结论）
    if (cards && cards.length > 0) {
      lines.push('## 讲解卡片', '');
      for (const card of cards) {
        lines.push(`### 《${card.title}》`, '');
        for (const step of card.steps) {
          const label =
            step.kind === 'question'
              ? '题目'
              : step.kind === 'explanation'
                ? '讲解'
                : step.kind === 'followup'
                  ? '追问'
                  : '结论';
          const text = step.text.trim();
          if (text) lines.push(`- ${label}：${redact(text)}`);
        }
        if (card.conclusion.trim()) lines.push('', `结论：${redact(card.conclusion.trim())}`);
        lines.push('');
      }
    }
    const { filePath } = await dialog.showSaveDialog({
      title: '导出会话',
      defaultPath: `${s.title}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (!filePath) return null;
    await fs.promises.writeFile(filePath, lines.join('\n'), 'utf-8');
    return filePath;
  }

  /** 按设置对敏感内容脱敏（封装静态 redactText，便于 PDF / DOCX 等导出路径复用） */
  redact(text: string): string {
    return this.settings.redactSensitive ? StoreService.redactText(text) : text;
  }

  /** 敏感内容脱敏：遮蔽邮箱 / 手机号 / API Key / 身份证号片段 */
  static redactText(text: string): string {
    // V1.3：脱敏规则收敛到 shared/redact.ts，主进程导出与渲染层发送前共用同一套口径
    return redactSensitiveText(text);
  }

  /** F5 全文搜索：标题 + 消息正文（用户/助手）匹配，返回摘要列表 */
  searchSessions(q: string): SessionSummary[] {
    const t = q.trim().toLowerCase();
    if (!t) return this.listSessions();
    return this.sessions
      .filter((s) => {
        if (s.title.toLowerCase().includes(t)) return true;
        return s.messages.some((m) => m.content.toLowerCase().includes(t));
      })
      .map((s) => ({
        id: s.id,
        title: s.title,
        pinned: s.pinned,
        messageCount: s.messages.length,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      }))
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      });
  }

  /** 导出全量备份（设置 + 会话 + 应用态）为 JSON 字符串 */
  exportAll(): string {
    return JSON.stringify(
      { settings: this.settings, sessions: this.sessions, appState: this.appState },
      null,
      2,
    );
  }

  /** 导入全量备份：解析并整体覆盖三类状态，校验结构 */
  /**
   * 恢复（导入备份）前给当前状态留一份快照：<userData>/pre-restore-<时间戳>.json。
   * 快照失败**不**影响恢复本身——它是保险，不该反过来挡住用户操作。
   */
  private async snapshotBeforeRestore(): Promise<void> {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const dest = path.join(path.dirname(this.settingsFile), `pre-restore-${stamp}.json`);
      await fs.promises.writeFile(
        dest,
        JSON.stringify({ settings: this.settings, sessions: this.sessions, appState: this.appState }, null, 2),
        'utf-8',
      );
      console.warn(`[store] 恢复前已留存当前状态快照：${dest}`);
    } catch (err) {
      console.error('[store] 恢复前快照失败（不影响恢复本身）', err);
    }
  }

  /**
   * 导入全量备份：解析并整体覆盖三类状态，校验结构。
   *
   * V1.8.5：返回本次恢复的结论——**这份备份里的模型 API Key 是否已被打码**。
   * 手动「导出备份」的产物必然打码（文件会离开本机，Key 留在里面等于送人），
   * 恢复后设置里的 Key 是空的。调用方必须据此明确告知用户
   * 「请到「模型与 API」重新填写」，否则用户会以为导入失败了。
   */
  async importAll(json: string): Promise<RestoreOutcome> {
    const parsed = JSON.parse(json) as {
      settings?: Partial<Settings>;
      sessions?: Session[];
      appState?: Partial<AppState>;
      /** V1.7 分内容备份：仅含提示词 / 仅含便签的备份 */
      prompts?: Settings['promptTemplates'];
      notes?: AppState['notes'];
      /** V1.8.5：备份头（手动导出件里带 secretsRedacted: true） */
      _aibarBackup?: { secretsRedacted?: boolean };
    };
    // V1.8.5：先判这份备份有没有被打码，再落设置。
    // 判定只看备份头里明写的 secretsRedacted === true——读不到头 / 字段缺失一律 false，
    // 绝不凭空造 true（那会让用户对着本来好好的 Key 白重填一遍）。
    const secretsRedacted = hasRedactedSecrets(parsed);
    // V1.8.5：恢复是多步写盘（会话 → 便签 → 设置），中途失败会留下「内存已换、磁盘没换」
    // 的半恢复态，用户只能靠重启碰运气。先留一份快照，至少还能把原状态捞回来。
    await this.snapshotBeforeRestore();
    if (parsed.settings) {
      this.settings = { ...mergeSettings(DEFAULT_SETTINGS, parsed.settings), version: appDisplayVersion() };
    }
    if (Array.isArray(parsed.sessions)) {
      this.sessions = parsed.sessions;
    }
    if (parsed.appState) {
      this.appState = { ...DEFAULT_APP_STATE, ...parsed.appState };
    }
    // V1.7：分内容备份——只勾了「提示词」或「便签」的备份同样要能正确还原
    if (Array.isArray(parsed.prompts)) {
      this.settings = { ...this.settings, promptTemplates: parsed.prompts as Settings['promptTemplates'] };
    }
    if (Array.isArray(parsed.notes)) {
      this.appState = { ...this.appState, notes: parsed.notes as AppState['notes'] };
    }
    await this.flushSessions();
    await this.flushAppState();
    await this.enqueueWrite(() => this.writeJson(this.settingsFile, this.settings));
    // V1.8.5：把「这份备份不含 Key」告诉调用方，由它转达给用户。
    return { secretsRedacted };
  }

  private requireSession(id: string): Session {
    const s = this.getSession(id);
    if (!s) throw new Error(`会话不存在：${id}`);
    return s;
  }

  private async flushSessions(): Promise<void> {
    await this.enqueueWrite(() => this.writeJson(this.sessionsFile, this.sessions));
  }

  // ============ 会话回收站（「最近删除」，保留 30 天） ============

  /** 回收站里一条记录的文件路径；目录或 id 不可用时返回 null */
  private recycleFilePath(id: string): string | null {
    const name = recycleFileName(id);
    if (!name || !this.recycleDir) return null;
    return path.join(this.recycleDir, name);
  }

  /**
   * 把一条会话同步写进回收站（删除路径专用，见 removeSession 的注释）。
   * 先写唯一临时名再 rename：同一秒内重复删除同一条会话也不会写出半份 JSON。
   * 失败一律抛错——调用方（removeSession）据此中止删除。
   */
  private writeRecycleSync(session: Session): void {
    if (!this.recycleDir) {
      throw new Error('回收站不可用，已取消删除（否则这条会话会直接丢失）');
    }
    const file = this.recycleFilePath(session.id);
    if (!file) {
      throw new Error(`会话 id 不合法，已取消删除：${String(session.id)}`);
    }
    const record = buildRecycleRecord(session, Date.now());
    const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      fs.mkdirSync(this.recycleDir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf-8');
      fs.renameSync(tmp, file);
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // 临时文件残留不影响正确性（下次同名写入会覆盖），忽略
      }
      const code = (err as NodeJS.ErrnoException)?.code ?? 'EUNKNOWN';
      throw new Error(`无法写入回收站（${code}），已取消删除：${(err as Error)?.message ?? ''}`);
    }
  }

  /** 从回收站同步读回一条会话；不存在 / 读不懂 / 已过期都返回 null（过期顺手清掉） */
  private readRecycleSync(id: string): Session | null {
    const file = this.recycleFilePath(id);
    if (!file) return null;
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf-8');
    } catch {
      return null;
    }
    const record = parseRecycleRecord(raw);
    if (!record) return null;
    if (isExpired(record._aibarRecycle, Date.now())) {
      this.dropRecycleSync(id);
      return null;
    }
    return record.session;
  }

  /** 删掉回收站里的一条记录（恢复成功后清理，或用户点「彻底删除」） */
  private dropRecycleSync(id: string): void {
    const file = this.recycleFilePath(id);
    if (!file) return;
    try {
      fs.unlinkSync(file);
    } catch (err) {
      // ENOENT = 本来就没有，属于正常情况；其它错误只记日志（下次清理还会再试）
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') console.warn(`[store] 清理回收站记录失败：${file}`, err);
    }
  }

  /**
   * 回收站清单（未过期的记录，按删除时间倒序）。
   *
   * 供「最近删除」分区读取；主进程通道见报告里列出的 `aibar:recycle:list`。
   * 单份文件读不懂（损坏 / 外来文件）只跳过它，不影响其它记录——
   * 一条坏记录不能把整个「最近删除」变成空的。
   */
  async listRecycledSessions(): Promise<RecycleSessionMeta[]> {
    if (!this.recycleDir) return [];
    const now = Date.now();
    let names: string[];
    try {
      names = await fs.promises.readdir(this.recycleDir);
    } catch {
      return [];
    }
    const metas: RecycleSessionMeta[] = [];
    for (const name of names) {
      if (sessionIdFromFileName(name) === null) continue; // 只认我们自己产出的 <id>.json
      try {
        const raw = await fs.promises.readFile(path.join(this.recycleDir, name), 'utf-8');
        const record = parseRecycleRecord(raw);
        if (record) metas.push(record._aibarRecycle);
      } catch {
        // 单份读失败（被占用 / 读到一半被删）不影响整份清单
      }
    }
    return liveMetas(metas, now);
  }

  /** 彻底删除一条回收站记录（用户在「最近删除」里点「彻底删除」） */
  async purgeRecycledSession(id: string): Promise<boolean> {
    const file = this.recycleFilePath(id);
    if (!file) return false;
    try {
      await fs.promises.unlink(file);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') return false;
      throw err;
    }
  }

  /**
   * 清理超过保留期的记录。调用时机有两处：
   * ① `init()`（每次启动，覆盖「几周没打开过」的情况）；
   * ② 渲染层打开「最近删除」时（IPC 通道 `aibar:recycle:purge-expired`）。
   * `now` 可注入，纯粹为了单测能钉住「第 30 天整点」这条边界。
   */
  async purgeExpiredRecycled(now = Date.now()): Promise<{ removed: number; ids: string[] }> {
    if (!this.recycleDir) return { removed: 0, ids: [] };
    let names: string[];
    try {
      names = await fs.promises.readdir(this.recycleDir);
    } catch {
      return { removed: 0, ids: [] };
    }
    const ids: string[] = [];
    for (const name of names) {
      const id = sessionIdFromFileName(name);
      if (id === null) continue;
      let record: ReturnType<typeof parseRecycleRecord> = null;
      try {
        record = parseRecycleRecord(await fs.promises.readFile(path.join(this.recycleDir, name), 'utf-8'));
      } catch {
        continue; // 读不出来就先不动它：宁可多留一条，也不误删用户数据
      }
      if (!record) continue; // 读不懂的同样不动（不是我们写的文件，不替它做主删掉）
      if (!isExpired(record._aibarRecycle, now)) continue;
      try {
        await fs.promises.unlink(path.join(this.recycleDir, name));
        ids.push(id);
      } catch (err) {
        console.warn(`[store] 清理过期回收站记录失败：${name}`, err);
      }
    }
    return { removed: ids.length, ids };
  }

  /** 清空回收站（「退出时清空历史」用：隐私开关必须连回收站副本一起清掉） */
  private async purgeAllRecycled(): Promise<number> {
    if (!this.recycleDir) return 0;
    let names: string[];
    try {
      names = await fs.promises.readdir(this.recycleDir);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      if (sessionIdFromFileName(name) === null) continue;
      try {
        await fs.promises.unlink(path.join(this.recycleDir, name));
        removed += 1;
      } catch (err) {
        console.warn(`[store] 清空回收站失败：${name}`, err);
      }
    }
    return removed;
  }

  // ============ 附件 ============

  async saveAttachment(name: string, size: number, bytes: ArrayBuffer): Promise<Attachment> {
    if (size > 50 * 1024 * 1024) throw new Error('文件过大（>50MB），请改用其他方式');
    const id = randomUUID();
    const safe = name.replace(/[^\w.\-一-龥]/g, '_');
    const fileName = `${id}_${safe}`;
    const filePath = path.join(this.filesDir, fileName);
    await fs.promises.writeFile(filePath, Buffer.from(bytes));
    const ext = path.extname(name).toLowerCase();
    const kind = ext === '.pdf' ? 'pdf' : ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext.slice(1)) ? 'image' : 'file';
    const att: Attachment = {
      id,
      kind,
      name,
      path: filePath,
      size,
      sourceApp: '未知应用',
      createdAt: Date.now(),
    };
    return att;
  }

  /** 读取附件为 data URL（API 模式 image_url 用） */
  /**
   * 把附件读成 data URL（供多模态请求与缩略图用）。
   *
   * V1.0.0-alpha 安全审查查出：原实现**对渲染层传来的路径零校验** ——
   * 任意绝对路径都能被读成 data URL（`C://Windows//…` 照样返回），
   * 且大文件 base64 全量进内存可能把主进程撑爆。
   * 这条路径同时被「每轮上传历史图片」与图解面板调用，
   * 等于给渲染进程开了一个「读本机任意文件并编码带出」的公开能力。
   *
   * 现在加两道闸：**必须在附件目录内**、**不超过上限**。
   * 正常调用方传的都是 `saveAttachment` 返回的路径，不会撞到这两条。
   */
  async readFileDataUrl(filePath: string): Promise<string> {
    const MAX_DATA_URL_BYTES = 20 * 1024 * 1024;
    const resolved = path.resolve(String(filePath ?? ''));
    const root = path.resolve(this.filesDir);
    // 用「前缀 + 分隔符」比较，避免 `…/files-evil` 被认成 `…/files` 的子路径
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw new Error('只能读取 AiBAR 自己保存的附件');
    }
    const stat = await fs.promises.stat(resolved);
    if (!stat.isFile()) throw new Error('附件不存在或不是文件');
    if (stat.size > MAX_DATA_URL_BYTES) {
      throw new Error(`附件过大（${Math.round(stat.size / 1024 / 1024)}MB），无法读取`);
    }
    const buf = await fs.promises.readFile(resolved);
    const ext = path.extname(resolved).toLowerCase().slice(1) || 'png';
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    return `data:image/${mime};base64,${buf.toString('base64')}`;
  }

  // ============ 应用级状态 ============

  getAppState(): AppState {
    return this.appState;
  }

  async patchAppState(patch: Partial<AppState>): Promise<AppState> {
    this.appState = { ...this.appState, ...patch };
    await this.flushAppState();
    return this.appState;
  }

  /**
   * 读「本节课许可协议：今天哪几科已经问过」（V1.10）。
   *
   * 这里只做**结构兜底**（缺字段 / 脏值别炸），业务口径（跨天清零、只认九门主课、去重）
   * 全部在 `main/lesson-consent.ts` 的 `normalizeConsentMemory` 里——
   * 一份口径只写一处，否则 store 与闸门各有一套清洗规则，迟早会分叉。
   */
  getLessonConsent(): LessonConsentMemory {
    const raw = this.appState.lessonConsent as Partial<LessonConsentMemory> | undefined;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { date: '', asked: [], granted: [] };
    }
    return {
      date: typeof raw.date === 'string' ? raw.date : '',
      asked: Array.isArray(raw.asked) ? [...raw.asked] : [],
      granted: Array.isArray(raw.granted) ? [...raw.granted] : [],
    };
  }

  /**
   * 写回「今天哪几科已经问过」并落盘（V1.10）。
   *
   * 落盘是硬要求（口径 8）：老师课中重启 / 崩溃重启后，同一「日期 + 科目」不能再弹一次。
   * 读-改-写全部由调用方（闸门）一次性给出完整记录，这里不做增量合并——
   * 增量合并会掩盖「跨天清零」这件事，出现「记录里同时有昨天和今天」的脏态。
   */
  async saveLessonConsent(memory: LessonConsentMemory): Promise<void> {
    this.appState = {
      ...this.appState,
      lessonConsent: {
        date: memory.date,
        asked: [...memory.asked],
        granted: [...memory.granted],
      },
    };
    await this.flushAppState();
  }

  /** 记忆某屏球位置（E7 多屏独立记忆） */
  async saveBallPosition(displayId: number, placement: BallPlacement): Promise<void> {
    this.appState.ballPositions[displayId] = placement;
    await this.flushAppState();
  }

  async saveLiveBounds(displayId: number, bounds: Rect): Promise<void> {
    this.appState.liveBounds[displayId] = bounds;
    await this.flushAppState();
  }

  /** 退出前清理：clearHistoryOnQuit 时清空会话（连回收站副本一起清，否则隐私开关等于没开） */
  async onQuit(): Promise<void> {
    if (this.settings.clearHistoryOnQuit) {
      this.sessions = [];
      this.tombstones.clear();
      await this.flushSessions();
      try {
        const removed = await this.purgeAllRecycled();
        if (removed > 0) console.warn(`[store] 退出时清空历史：已同时清掉 ${removed} 条回收站记录`);
      } catch (err) {
        console.error('[store] 退出时清空回收站失败（不影响退出）', err);
      }
    }
  }

  private async flushAppState(): Promise<void> {
    await this.enqueueWrite(() => this.writeJson(this.appStateFile, this.appState));
  }
}
