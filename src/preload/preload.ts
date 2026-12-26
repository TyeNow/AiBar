/**
 * preload：contextBridge 暴露 window.aibar 白名单 API（§5.3 签名）。
 * 只做 invoke/send 转发，不暴露任何通用 ipcRenderer；不引入 node 内置模块。
 * 主进程侧 handler 按任务进度接线（T02 settings/sessions → T04 其余），
 * 未接线 channel 调用会 reject，属增量开发预期。
 */
import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC,
  type AiBarApi,
  type ApiConfig,
  type ApiTestResult,
  type ChatRequest,
  type Message,
  type Settings,
  type Session,
  type SessionSummary,
  type WindowRole,
  type SessionExportFormat,
  type ExportCard,
  type ModelInfo,
  type ImportBackupResult,
  type LessonConsentDecision,
  type LessonConsentRequest,
  type HideRuleProbeResult,
} from '../shared/types';

/** 当前窗口角色：来自 location.search ?role= */
const role = (new URLSearchParams(location.search).get('role') ?? 'ball') as WindowRole;

/** 订阅主进程事件，返回退订函数（白名单外的 channel 由类型系统拦截） */
function subscribe<K extends keyof import('../shared/types').AiBarEventMap>(
  channel: K,
  cb: (payload: import('../shared/types').AiBarEventMap[K]) => void,
): () => void {
  const handler = (_event: unknown, payload: unknown) => cb(payload as never);
  ipcRenderer.on(channel as string, handler);
  return () => {
    ipcRenderer.off(channel as string, handler);
  };
}

/**
 * V1.10：`AibarApi.schedule` 里的 `timeLayout` / `recognize` 两条已随截图识别能力下线，
 * 本文件不再暴露它们；但 `shared/types.ts` 的清理由别人并发收尾（这里不碰那个文件）。
 * 用 Omit 过渡：types.ts 清掉这两条声明后，这个 Omit 自动退化成恒等，本文件无需再改。
 * 除这两条以外，`api` 仍然逐字段对 `AiBarApi` 做完整校验（漏一个方法照样报错）。
 */
type ScheduleApi = Omit<AiBarApi['schedule'], 'recognize'>;

const api: Omit<AiBarApi, 'schedule'> & { schedule: ScheduleApi } = {
  role,

  settings: {
    get: () => ipcRenderer.invoke(IPC.SETTINGS_GET) as Promise<Settings>,
    set: (patch: Partial<Settings>) =>
      ipcRenderer.invoke(IPC.SETTINGS_SET, patch) as Promise<Settings>,
    onChange: (cb) => subscribe(IPC.SETTINGS_CHANGED, cb),
  },

  sessions: {
    list: () => ipcRenderer.invoke(IPC.SESSIONS_LIST) as Promise<SessionSummary[]>,
    search: (q: string) => ipcRenderer.invoke(IPC.SESSIONS_SEARCH, q) as Promise<SessionSummary[]>,
    get: (id: string) => ipcRenderer.invoke(IPC.SESSION_GET, id) as Promise<Session | null>,
    create: (title?: string) => ipcRenderer.invoke(IPC.SESSION_CREATE, title) as Promise<Session>,
    rename: (id: string, title: string) =>
      ipcRenderer.invoke(IPC.SESSION_RENAME, id, title) as Promise<Session>,
    remove: (id: string) => ipcRenderer.invoke(IPC.SESSION_REMOVE, id) as Promise<void>,
    restore: (id: string) => ipcRenderer.invoke(IPC.SESSION_RESTORE, id) as Promise<Session>,
    setActive: (id: string) => ipcRenderer.invoke(IPC.SESSION_SET_ACTIVE, id) as Promise<void>,
    /**
     * 导出为 Markdown（= exportSession(id, 'md')，同一通道、同一返回契约）。
     * 返回落盘路径；用户取消保存对话框时为 null。
     */
    exportMd: (id: string) =>
      ipcRenderer.invoke(IPC.SESSION_EXPORT, id, 'md') as Promise<string | null>,
    onChange: (cb) => subscribe(IPC.SESSIONS_CHANGED, cb),
  },

  messages: {
    append: (sessionId: string, message: Omit<Message, 'id' | 'createdAt'>) =>
      ipcRenderer.invoke(IPC.MESSAGE_APPEND, sessionId, message) as Promise<Message>,
    update: (sessionId: string, messageId: string, patch: Partial<Message>) =>
      ipcRenderer.invoke(IPC.MESSAGE_UPDATE, sessionId, messageId, patch) as Promise<void>,
  },

  attachments: {
    saveFile: (name: string, size: number, bytes: ArrayBuffer) =>
      ipcRenderer.invoke(IPC.ATTACHMENT_SAVE, name, size, bytes),
    dataUrl: (path: string) => ipcRenderer.invoke(IPC.ATTACHMENT_DATA_URL, path) as Promise<string>,
  },

  capture: {
    screenshot: (displayId: number, rect: import('../shared/types').Rect | null) =>
      ipcRenderer.invoke(IPC.CAPTURE_SCREENSHOT, displayId, rect),
  },

  app: {
    foregroundApp: () => ipcRenderer.invoke(IPC.APP_FOREGROUND_APP) as Promise<string>,
    quoteScreen: () => ipcRenderer.invoke(IPC.APP_QUOTE_SCREEN) as Promise<string | null>,
    exportBackup: () => ipcRenderer.invoke(IPC.APP_EXPORT_BACKUP) as Promise<string | null>,
    importBackup: () => ipcRenderer.invoke(IPC.APP_IMPORT_BACKUP) as Promise<ImportBackupResult | null>,
    /**
     * V1.8.5 一键导出诊断包（zip）：主进程弹保存框选路径 → 采集 → 打包落盘。
     * 返回落盘后的绝对路径；用户取消或导出失败时为 null（**不抛错**，避免渲染层 unhandled rejection）。
     */
    exportDiagnostics: () => ipcRenderer.invoke(IPC.APP_DIAGNOSTICS_EXPORT) as Promise<string | null>,
    /**
     * 导出会话为 Markdown / PDF / Word（主进程弹窗选路径并落盘）。
     * 返回落盘后的绝对路径；用户取消保存对话框时为 null。
     *
     * cards 为可选的讲解卡片：
     * - 只有 PDF / DOCX 分支会真正渲染「讲解卡片」分节（buildPdf / buildDocx 消费它）；
     * - MD 分支目前没有调用方传 cards——教学域（teaching-store）走的是「把卡片作为一条
     *   assistant 消息追加进会话再导出会话」这条路径，卡片的完整结构由
     *   renderer/teaching/lecture-card.ts 的 lectureCardToMarkdown 保证。
     */
    exportSession: (id: string, format: SessionExportFormat, cards?: ExportCard[]) =>
      ipcRenderer.invoke(IPC.SESSION_EXPORT, id, format, cards) as Promise<string | null>,
    quit: () => {
      void ipcRenderer.invoke(IPC.APP_QUIT);
    },
    minimizeToTray: () => {
      void ipcRenderer.invoke(IPC.APP_MINIMIZE_TO_TRAY);
    },
    /** V1.6 弹出应用菜单（与系统托盘菜单同源，供悬浮球右键调用） */
    showContextMenu: () => ipcRenderer.invoke(IPC.APP_CONTEXT_MENU) as Promise<void>,
    /** V1.6 订阅备份状态（进度/成功/异常提示） */
    onBackupStatus: (cb) => subscribe(IPC.BACKUP_STATUS, cb),
    /** V1.6 弹出一条通知（统一 Toast 浮层，任何窗口可调用，必定可见） */
    toast: (payload) => ipcRenderer.invoke(IPC.APP_TOAST, payload) as Promise<void>,
    /** N11：改写回执文件夹入口 */
    openReceiptLog: () => ipcRenderer.invoke(IPC.RECEIPT_LOG_OPEN) as Promise<string>,
  },

  /** N06：隐藏球规则「立即测试」——真读窗口快照，不是格式校验 */
  hideRules: {
    probe: () => ipcRenderer.invoke(IPC.HIDE_RULES_PROBE) as Promise<HideRuleProbeResult>,
  },

  ai: {
    testApi: (cfg: ApiConfig) => ipcRenderer.invoke(IPC.AI_TEST_API, cfg) as Promise<ApiTestResult>,
    listModels: (cfg: ApiConfig) => ipcRenderer.invoke(IPC.AI_LIST_MODELS, cfg) as Promise<ModelInfo[]>,
    chat: (cfg: ApiConfig, req: ChatRequest, requestId: string) =>
      ipcRenderer.invoke(IPC.AI_CHAT, cfg, req, requestId) as Promise<void>,
    abort: (requestId: string) => {
      void ipcRenderer.invoke(IPC.AI_CHAT_ABORT, requestId);
    },
    onChunk: (cb) => subscribe(IPC.AI_CHUNK, cb),
    onDone: (cb) => subscribe(IPC.AI_DONE, cb),
    onError: (cb) => subscribe(IPC.AI_ERROR, cb),
  },

  /** Vbeta 云端：账号密码登录 + 后台只读配置（令牌只在主进程，不进渲染层） */
  cloud: {
    login: (args: { username: string; password: string }) =>
      ipcRenderer.invoke(IPC.CLOUD_LOGIN, args) as Promise<
        import('../shared/types').CloudLoginResult
      >,
    register: (args: { username: string; password: string; displayName?: string }) =>
      ipcRenderer.invoke(IPC.CLOUD_REGISTER, args) as Promise<
        import('../shared/types').CloudLoginResult
      >,
    status: () => ipcRenderer.invoke(IPC.CLOUD_STATUS) as Promise<
      import('../shared/types').CloudAccountInfo
    >,
    config: () => ipcRenderer.invoke(IPC.CLOUD_CONFIG) as Promise<
      import('../shared/types').CloudRuntimeConfig | null
    >,
    /** fix19：只读用量快照，令牌在主进程，渲染层拿不到 JWT */
    usage: () => ipcRenderer.invoke(IPC.CLOUD_USAGE) as Promise<
      import('../shared/types').CloudUsage | null
    >,
    /** fix20：跨设备同步 / 选通遥测；令牌同样只在主进程 */
    sync: (action: 'push' | 'pull', payload?: unknown) =>
      ipcRenderer.invoke(IPC.CLOUD_SYNC, { action, payload }) as Promise<
        import('../shared/types').CloudSyncResult
      >,
    report: (payload: import('../shared/types').CloudReportPayload) =>
      ipcRenderer.invoke(IPC.CLOUD_REPORT, payload) as Promise<{ ok: boolean }>,
    /** fix23：撤回自己贡献过的社区样本（匿名 ID 只在主进程，渲染层拿不到） */
    communityWithdraw: () =>
      ipcRenderer.invoke(IPC.CLOUD_COMMUNITY_WITHDRAW) as Promise<number>,
    /** fix20 / B：云端场景库列表（只读摘要，令牌在主进程） */
    scenes: () => ipcRenderer.invoke(IPC.CLOUD_SCENES) as Promise<
      import('../shared/types').CloudSceneList
    >,
    /** fix21 / 校本知识库：我的资料列表（只读摘要，令牌在主进程） */
    knowledge: () => ipcRenderer.invoke(IPC.CLOUD_KNOWLEDGE) as Promise<
      import('../shared/types').CloudKnowledgeList
    >,
    /** fix21 / D：下载更新包（主进程下载并校验 sha256） */
    downloadUpdate: (manifest: import('../shared/types').UpdateManifest) =>
      ipcRenderer.invoke(IPC.UPDATE_DOWNLOAD, manifest) as Promise<
        { ok: boolean; path?: string; message: string }
      >,
    /** fix21 / D：订阅下载进度 */
    onUpdateProgress: (cb: (p: import('../shared/types').UpdateProgress) => void) =>
      subscribe(IPC.UPDATE_PROGRESS, cb),
    logout: () => ipcRenderer.invoke(IPC.CLOUD_LOGOUT) as Promise<void>,
  },

  classisland: {
    status: () => ipcRenderer.invoke(IPC.CLASSISLAND_STATUS) as Promise<
      import('../shared/types').ClassIslandStatus
    >,
    onChange: (cb) => subscribe(IPC.CLASSISLAND_CHANGED, cb),
    /** V1.8.4 探测本机已安装的 ClassIsland（留空自动探测；填了则校验并优先用那一处） */
    detect: (dirPath?: string) =>
      ipcRenderer.invoke(IPC.CLASSISLAND_DETECT, dirPath) as Promise<
        import('../shared/types').ClassIslandDetectResult
      >,
    /** V1.8.4 把探测到的 ClassIsland 课表导入为 AiBAR 课表 */
    importSchedule: (dirPath?: string) =>
      ipcRenderer.invoke(IPC.CLASSISLAND_IMPORT_SCHEDULE, dirPath) as Promise<
        import('../shared/types').ClassIslandImportResult
      >,
  },

  detection: {
    status: () => ipcRenderer.invoke(IPC.DETECTION_STATUS) as Promise<
      import('../shared/types').DetectionState
    >,
    onChange: (cb) => subscribe(IPC.DETECTION_CHANGED, cb),
  },

  activeMode: {
    status: () => ipcRenderer.invoke(IPC.ACTIVE_MODE_STATUS) as Promise<
      import('../shared/types').ActiveModeState
    >,
    onChange: (cb) => subscribe(IPC.ACTIVE_MODE_CHANGED, cb),
  },

  voice: {
    transcribe: (audioDataUrl: string) =>
      ipcRenderer.invoke(IPC.VOICE_TRANSCRIBE, audioDataUrl) as Promise<string>,
  },

  /**
   * V1.10 本节课许可协议（只在 `role === 'consent'` 的窗口里用）。
   *
   * - `onShow` 推来的每一次提问都带 `requestId`，回传时必须原样带回：
   *   主进程靠它把「上一节课的迟到答复」丢掉（见 src/main/lesson-consent.ts）。
   * - `pending` 是首帧兜底：窗口懒创建时，主进程那一次推送可能早于本渲染进程的订阅，
   *   主动拉一次「当前待答」保证第一次弹窗不会静默不显示。
   * - `decide` 的返回值是「主进程是否受理」：false = 迟到/已作废的答复被丢弃，
   *   渲染层不需要据此改 UI（窗口的收起由主进程完成），仅供排查。
   */
  consent: {
    decide: (decision: LessonConsentDecision) =>
      ipcRenderer.invoke(IPC.CONSENT_DECIDE, decision) as Promise<boolean>,
    pending: () => ipcRenderer.invoke(IPC.CONSENT_PENDING) as Promise<LessonConsentRequest | null>,
    onShow: (cb) => subscribe(IPC.CONSENT_SHOW, cb),
    /**
     * Valpha-fix7：清除当前所有弹窗记忆（设置页「课堂模式」按钮）。
     *
     * 返回一句人话（"已清除：…" / "清除失败：…"），设置页原样上屏。
     * 记忆有两份（闸门内存指纹 + 落盘的今天已问过），只有主进程碰得到，所以走 IPC。
     */
    clearMemory: () => ipcRenderer.invoke(IPC.CONSENT_CLEAR_MEMORY) as Promise<string>,
  },

  /**
   * V1.7 课表引擎：课前备课 / 课间复盘的时机判定（主动推送建议条已在 V1.8.4 收尾阶段移除）
   *
   * V1.10：这里曾经还有 `timeLayout`（读 ClassIsland 作息）与 `recognize`（课表截图识别）两条通道，
   * 都已删除——AiBAR 不再自建课表，课表一律从 ClassIsland 读。作息（TimeLayout）改由**主进程内部**
   * 直接调用 `extractTeachingTimePoints`（许可协议要用它算「距下课还有几分钟」），不再经过 IPC。
   */
  schedule: {
    get: () =>
      ipcRenderer.invoke(IPC.SCHEDULE_GET) as Promise<import('../shared/types').ScheduleState>,
    set: (enabled: boolean, lessons: import('../shared/types').ScheduleLesson[]) =>
      ipcRenderer.invoke(IPC.SCHEDULE_SET, enabled, lessons) as Promise<void>,
    timeLayout: (dirPath?: string) =>
      ipcRenderer.invoke(IPC.SCHEDULE_TIMELAYOUT, dirPath) as Promise<
        import('../shared/types').ScheduleTimeLayoutResult
      >,
    onChange: (cb) => subscribe(IPC.SCHEDULE_CHANGED, cb),
  },

  /**
   * V1.0.0-alpha：「最近删除」通道。
   * `recycle-client.ts` 用 `window.aibar.recycle` 取，未接线时会显示「暂不可用」并让
   * 「彻底删除」抛错 —— 那正是它此前的状态。
   */
  recycle: {
    list: () => ipcRenderer.invoke(IPC.RECYCLE_LIST),
    purge: (id: string) => ipcRenderer.invoke(IPC.RECYCLE_PURGE, id),
    purgeExpired: () => ipcRenderer.invoke(IPC.RECYCLE_PURGE_EXPIRED),
  },

  /** V1.7 大屏通知条：反向推到一体机 / 教室大屏 */
  board: {
    notify: (notice: Omit<import('../shared/types').BoardNotice, 'id' | 'ts'>) =>
      ipcRenderer.invoke(IPC.BOARD_NOTIFY, notice) as Promise<void>,
    hide: () => ipcRenderer.invoke(IPC.BOARD_HIDE) as Promise<void>,
    onShow: (cb) => subscribe(IPC.BOARD_SHOW, cb),
  },

  /**
   * N13 摘要浮窗（仅 summary 窗口使用）。
   *
   * 三个动作都只是"上报点击"，真正的后果（读备份还原 / 开实况窗看明细）由主进程执行——
   * 渲染层拿不到备份路径，也不该拿到。
   */
  summary: {
    onShow: (cb) => subscribe(IPC.SUMMARY_SHOW, cb),
    action: (action: 'detail' | 'undo' | 'dismiss') =>
      ipcRenderer.invoke(IPC.SUMMARY_ACTION, action) as Promise<void>,
    resize: (height: number) => ipcRenderer.invoke(IPC.SUMMARY_RESIZE, height) as Promise<void>,
    hide: () => ipcRenderer.invoke(IPC.SUMMARY_ACTION, 'dismiss') as Promise<void>,
  },

  /** V1.7 备份时间轴：历史版本清单 + 一键回滚 */
  backup: {
    list: () => ipcRenderer.invoke(IPC.BACKUP_LIST) as Promise<import('../shared/types').BackupEntry[]>,
    restore: (file: string) =>
      ipcRenderer.invoke(IPC.BACKUP_RESTORE, file) as Promise<{ ok: boolean; message: string }>,
  },

  /**
   * Valpha-fix5：3D 实验台。
   * 三条都是白名单 invoke / 订阅，不暴露任何通用 ipcRenderer；
   * `onSpec` 走与许可窗同款的首帧拉取 + 事件推送双保险。
   */
  lab: {
    current: () =>
      ipcRenderer.invoke(IPC.LAB_GET_SPEC) as Promise<import('../shared/types').LabSession | null>,
    onSpec: (cb) => subscribe(IPC.LAB_SPEC, cb),
    onStop: (cb) => subscribe(IPC.LAB_STOP, cb),
    requestAi: () =>
      ipcRenderer.invoke(IPC.LAB_AI_PICK) as Promise<{ ok: boolean; message: string }>,
    /** fix20 / B：把云库场景载入实验台（只传 id，正文由主进程去云端取） */
    openScene: (id: number) =>
      ipcRenderer.invoke(IPC.LAB_OPEN_SCENE, id) as Promise<{ ok: boolean; message: string }>,
  },

  window: {
    command: (cmd) =>
      ipcRenderer.invoke(IPC.WINDOW_COMMAND, cmd) as Promise<
        import('../shared/types').BallWinRect | void
      >,
    /**
     * V1.9.1 球窗点击穿透开关（`command({ cmd: 'set-click-through' })` 的具名快捷方式）。
     *
     * 为什么走同一条 WINDOW_COMMAND 通道而不是新开一个 invoke channel：
     * 穿透是「窗口命令」的一件事，复用同一通道意味着主进程侧仍然只有一个
     * handleWindowCommand 入口、一份命令白名单（WindowCommand 联合类型），
     * 不会因为多一个 channel 就多一处需要维护的注册与契约清单。
     *
     * 失败一律吞掉（`resolve` 语义）：穿透状态有主进程侧的兜底恢复，
     * 渲染层绝不能因为一次 IPC 失败就中断 mousemove 上的后续判定。
     */
    setClickThrough: (through: boolean, reason?: string) =>
      (ipcRenderer.invoke(IPC.WINDOW_COMMAND, {
        cmd: 'set-click-through',
        through,
        reason,
      } as import('../shared/types').WindowCommand) as Promise<void>).catch(() => undefined),
    on: subscribe,
  },
};

contextBridge.exposeInMainWorld('aibar', api);
