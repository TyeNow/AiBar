/**
 * 「恢复默认」用的默认值镜像（R16）。
 *
 * 为什么不直接引用主进程的 `DEFAULT_SETTINGS`：
 * 渲染层拿不到主进程模块（contextIsolation + 只走 IPC），而为一个按钮新增
 * `settings:reset` IPC 会动到 preload / ipc / types 三处**别人负责的**文件。
 * 所以这里放一份**受测的**镜像：`tests/settings-defaults.test.mjs` 会把本文件与
 * `dist-electron/main/store.js` 的 DEFAULT_SETTINGS 逐键对比，任何一边改了默认值
 * 而另一边没跟上，测试立刻红——镜像不会静默漂移。
 *
 * 刻意**不重置**的键（写在这里，免得后人以为是漏了）：
 * - `version`            主进程每次写回覆盖，渲染层改了也会被盖掉；
 * - `onboarded`          重置它等于把老师重新拉回首次引导，不是「恢复默认设置」；
 * - `apiKey` / `baseUrl` / `model` / `visionApi` / `voiceRecognition`
 *                        这些是老师花钱配的账号凭据，一键抹掉属于数据破坏，
 *                        而不是「把界面恢复成出厂样子」；
 * - `promptTemplates` / `activeTemplateId` / `customSystemPrompt`
 *                        老师自己攒的提示词，同理。
 *
 * 换句话说：**恢复默认只恢复「行为参数」，不碰「用户资产」**。
 * 且它只写进 draft，老师点「应用 / 确定」才真正落盘，点「取消」一切照旧。
 */
import { DEFAULT_ANSWER_STYLE_MAP, type Settings } from '../../../shared/types';

/** 行为参数的默认值（与 main/store.ts 的 DEFAULT_SETTINGS 对齐；资产类字段不在其中） */
export const RESET_DEFAULTS: Partial<Settings> = {
  autoStart: true,
  closeToTray: true,
  clearHistoryOnQuit: false,
  selectionWatch: true,
  dockToLine: true,
  dockAutoHide: false,
  ballAlwaysVisible: true,
  shortcuts: { live: 'Alt+Space', screenshot: 'Alt+S', quickAsk: 'Alt+Q', command: 'Alt+K' },
  aiMode: 'mock',
  temperature: 0.7,
  translateTargetLang: '英文',
  polishStyle: '简洁专业',
  theme: 'system',
  palette: 'amber',
  accent: 'amber',
  pageTheme: 'default',
  contrast: 'normal',
  fontScale: 1,
  ballStyle: 'halo',
  ballMaterial: 'obsidian',
  ballSize: 96,
  ballOpacity: 1,
  ballBreathe: false,
  assistantName: 'AiBAR',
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
  /** 主科（R07）：默认空数组 = 不过滤，所有科目都参与 */
  mainSubjects: [],
  classIslandHttpUrl: '',
  classIslandManualPhase: 'auto',
  classIslandManualSubject: 'auto',
  // fix8：baseUrl / apiKey 独立（空 = 回落语言模型，老配置行为不变）
  imageGen: { enabled: false, model: 'gpt-image-1', size: '1024x1024', baseUrl: '', apiKey: '' },
  runPriority: 'normal',
  autoBackup: { enabled: true, intervalMin: 60, keepCount: 5 },
  backupContent: ['sessions', 'prompts', 'settings', 'notes'],
  backupIdleOnly: true,
  schedule: { enabled: false, lessons: [], prepLeadMin: 10 },
  scheduleSource: 'imported',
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
  /** V1.11 四个入口的回答风格：整组回到默认（顶层键，主进程对它是按入口合并） */
  answerStyle: { ...DEFAULT_ANSWER_STYLE_MAP },
};

/**
 * 生成「恢复默认」补丁：**只包含真的与默认值不同的键**。
 *
 * 为什么不返回全量默认值：
 * 全量补丁会把老师当前没动过的字段也写一遍（包括那些我们刻意不重置的资产字段
 * 之外的、由主进程补全的字段），既无必要，也让「改了 3 项」的脏计数变成「改了 40 项」。
 */
export function resetPatch(current: Settings): Partial<Settings> {
  const out: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(RESET_DEFAULTS)) {
    if (typeof def === 'undefined') continue;
    if (!sameAs(current[key as keyof Settings], def)) out[key] = def;
  }
  return out as Partial<Settings>;
}

/** 本地深比较（与 settings/diff.ts 的 sameValue 同口径；此处单独放一份避免 defaults 依赖 diff） */
function sameAs(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => sameAs(v, b[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  if (ak.length !== Object.keys(bo).length) return false;
  return ak.every((k) => k in bo && sameAs(ao[k], bo[k]));
}

/**
 * 「恢复默认」的二次确认文案（R16 要求二次确认）。
 *
 * 逐条写出会发生什么、以及**不会**发生什么——老师最怕的是点一下把 API Key 抹了。
 */
export const RESET_CONFIRM = {
  title: '恢复默认设置？',
  body: [
    '会把行为参数（主题、悬浮球、主动模式、课表开关、备份策略等）恢复成出厂默认。',
    '不会动你的 API Key、接口地址、提示词模板和课表内容。',
    '改动先进入草稿，还要点「应用」或「确定」才会保存；点「取消」可以整体丢弃。',
  ],
  confirmText: '恢复默认',
  cancelText: '算了',
} as const;
