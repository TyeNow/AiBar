/**
 * 会话 / 消息镜像 store（T02/T05）：列表、活跃会话、流式累积状态、composer 暂存（引用卡/附件/输入）。
 * 负责 F1/F2/F3 的对话编排：确保活跃会话 → 追加用户消息 → 调引擎流式 → 落盘助手消息 → 球态广播。
 * 引擎放渲染层（团队决策），通过 window.aibar 走 IPC 持久化。
 */
import { create } from 'zustand';
import type {
  Session,
  SessionSummary,
  Message,
  Attachment,
  BallMood,
  DropIntent,
  MaterialItem,
  QuoteRef,
  QuickAction,
  ContentPart,
  AnswerStyleEntry,
} from '../../shared/types';
import { IPC } from '../../shared/types';
import { createEngine, type EngineConfig } from '../ai/engine';
import { P3_TEMPLATE, answerStyleOf, buildAnswerStyleDirective } from '../ai/prompts';
import { useSettingsStore } from './settings-store';
import { redactSensitiveText } from '../../shared/redact';
import { loadRecycleEntries, purgeRecycleEntry } from '../features/history/recycle-client';
import type { RecycleItem } from '../features/history/logic';

/** 「最近删除」列表的读取状态：ok 之外的状态都要在界面上如实说清，不能装成「空列表」 */
export type RecycleStatus = 'idle' | 'loading' | 'ok' | 'unavailable' | 'error';

interface SessionState {
  list: SessionSummary[];
  activeId: string | null;
  messages: Message[];
  streamingId: string | null;
  input: string;
  quote: QuoteRef | null;
  attachments: Attachment[];
  error: string | null;
  /**
   * 这条错误是不是「还没填模型密钥」这类**配置阻塞**（V1.8.5）。
   * 是的话错误条要给一个「去填写」按钮直接跳到「模型与 API」——
   * 老师不该在 11 个设置分组里自己找哪儿能填密钥。
   */
  errorNeedsConfig: boolean;
  sendToken: number;

  /**
   * V1.11 待消费的风格入口（命令面板专用）。
   *
   * 命令面板在输入坞为空时只写入指令前缀、由老师在实况窗里回车发出——
   * 那时 `send()` 是 Composer 调的，拿不到「这条其实来自命令面板」这个上下文。
   * 于是先在这里挂一个待消费的入口，`send()` 取用后立刻清空（一次性，不污染下一次发送）。
   */
  pendingEntry: AnswerStyleEntry | null;
  setPendingEntry: (entry: AnswerStyleEntry | null) => void;

  /** 球当前情绪态（v1.2）：由 AI 流式层置位并经 window:command 广播到球窗 */
  mood: BallMood;
  /** 素材包（v1.2 第 7 项）：连续投喂的待处理素材，最后一次一起问 */
  materialPackage: MaterialItem[];
  /** 未答队列计数（v1.2 第 8 项）：连续追问尚未取得回答的条数 */
  unansweredCount: number;
  /** V1.3 稍后处理堆：上课来不及看，先丢进来，下课一起消化 */
  readLater: Array<MaterialItem & { at: number }>;
  addReadLater: (m: MaterialItem) => void;
  removeReadLater: (id: string) => void;
  clearReadLater: () => void;

  load: () => Promise<void>;
  selectSession: (id: string) => Promise<void>;
  newSession: () => Promise<void>;
  removeSession: (id: string) => Promise<boolean>;
  restoreSession: (id: string) => Promise<void>;
  renameSession: (id: string, title: string) => Promise<void>;
  togglePin: (id: string) => Promise<void>;
  reloadActive: () => Promise<void>;
  exportMd: (id: string) => Promise<void>;

  /** 会话回收站（「最近删除」）：列表 / 状态 / 读取 / 恢复 / 彻底删除 */
  recycle: RecycleItem[];
  recycleStatus: RecycleStatus;
  /** 读取失败时的可读原因（recycleStatus === 'error' 时有值） */
  recycleMessage: string | null;
  loadRecycle: () => Promise<void>;
  restoreRecycled: (id: string) => Promise<void>;
  purgeRecycled: (id: string) => Promise<void>;

  setInput: (t: string) => void;
  setQuote: (q: QuoteRef | null) => void;
  addAttachment: (a: Attachment) => void;
  /** 移除输入坞暂存附件（v1.0.5：附件 chip 关闭叉号；仅取消暂存，不影响已落盘文件与其它逻辑） */
  removeAttachment: (id: string) => void;
  clearComposer: () => void;
  /** 清除错误提示（Composer 错误条关闭按钮） */
  clearError: () => void;

  /** 置位球情绪态并广播（v1.2 第 1 项） */
  setMood: (m: BallMood) => void;
  /** 素材包：新增一条待处理素材 */
  addMaterial: (m: MaterialItem) => void;
  /** 素材包：移除一条 */
  removeMaterial: (id: string) => void;
  /** 素材包：清空 */
  clearMaterials: () => void;
  /** 素材包：「一起问」——合并成一条消息正文后发送并清空 */
  askMaterialPackage: () => Promise<void>;
  /** 甩一甩清空（v1.2 第 4 项）：新建会话＝干净的新一轮，历史保留、其它逻辑不受影响 */
  clearCurrentSession: () => Promise<void>;

  /**
   * 发送一条提问。
   * `entry` 显式指定风格入口（命令面板会传 'command'）；不传则按当前上下文推断
   * （见 `resolveStyleEntry`）。四个入口各有一套「长度 × 语气」，互不影响。
   */
  send: (opts?: { action?: QuickAction; text?: string; entry?: AnswerStyleEntry }) => Promise<void>;
  stop: () => void;
  retryLast: () => Promise<void>;

  /** 内部：把一个 assistant 消息的流式内容写回本地状态 */
  _patchMessage: (id: string, patch: Partial<Message>) => void;
}

let abortCtrl: AbortController | null = null;

/** 打字同步呼吸节流（v1.2 第 2 项）：最小广播间隔 / 停手多久回到静息 */
const TYPING_THROTTLE_MS = 120;
const TYPING_IDLE_MS = 700;
let typingEmitAt = 0;
let typingIdleTimer: ReturnType<typeof setTimeout> | null = null;

/** 「拿不准」的措辞特征（中英双语）：命中即判为 uncertain，弧变虚 */
const UNCERTAIN_HINTS = [
  '不确定', '不明确', '不清楚', '无法确认', '无法确定', '可能是', '也许是', '大概是',
  'not sure', "i'm not sure", 'i am not sure', 'might be', 'may be', 'probably', 'unclear', 'cannot confirm',
];

/** 判定一段回答是否「拿不准」——命中任一含糊措辞即为 true */
export function looksUncertain(text: string): boolean {
  const t = text.toLowerCase();
  return UNCERTAIN_HINTS.some((h) => t.includes(h));
}

/**
 * 组装引擎配置（V1.6.1：语言 / 视觉两类模型分离）。
 * vision=true 时走「视觉（图像识别）模型」配置，逐字段回落语言模型——
 * 于是「DeepSeek 做语言 + Qwen 做视觉」可以并存，且未配置视觉模型时行为与旧版完全一致。
 */
function buildConfig(vision = false): EngineConfig {
  const s = useSettingsStore.getState().settings!;
  if (vision) {
    const v = s.visionApi ?? { baseUrl: '', apiKey: '', model: '' };
    return {
      baseUrl: v.baseUrl.trim() || s.baseUrl,
      apiKey: v.apiKey.trim() || s.apiKey,
      model: v.model.trim() || s.model,
      temperature: s.temperature,
      translateTargetLang: s.translateTargetLang,
      polishStyle: s.polishStyle,
    };
  }
  return {
    baseUrl: s.baseUrl,
    apiKey: s.apiKey,
    model: s.model,
    temperature: s.temperature,
    translateTargetLang: s.translateTargetLang,
    polishStyle: s.polishStyle,
  };
}

/** 请求历史里是否含图片片段 —— 决定本轮走视觉模型还是语言模型 */
function historyHasImage(history: Array<{ content: string | ContentPart[] }>): boolean {
  return history.some(
    (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'),
  );
}

/**
 * 判定这次发送走**哪个入口**的风格（四个入口各一套，互不影响）。
 *
 * 判定顺序（显式 > 截图 > 迷你条 > 实况窗）：
 * ① 调用方显式给了 `entry` —— 命令面板的直达指令就是这条；
 * ② 引用卡来自截图（`quote.sourceApp === 'screenshot'`）——截图蒙层「读字」预填的那张卡；
 * ③ 输入坞里挂了截图附件 ——「截图后问 AI」的另一条路径（截图直接进输入坞）；
 * ④ 当前窗口是迷你条（快问快答）；
 * ⑤ 其余一律按实况窗。
 *
 * 为什么要在这一层判而不是让四个入口各传一遍：命令面板、截图蒙层与实况窗
 * 最终都汇到 `send()` 这一条链路（命令面板的直达指令也是在实况窗里发出的），
 * 在这里判一次，四个入口就都接上了，不会出现「某个入口漏传 → 静默用错风格」。
 */
function resolveStyleEntry(
  explicit: AnswerStyleEntry | undefined,
  quote: QuoteRef | null,
  attachments: Attachment[],
): AnswerStyleEntry {
  if (explicit) return explicit;
  if (quote?.sourceApp === 'screenshot') return 'screenshot';
  if (attachments.some((a) => a.kind === 'screenshot')) return 'screenshot';
  if (window.aibar.role === 'minibar') return 'quick';
  return 'live';
}

/**
 * 生成本次请求的「回答风格」约束消息（system 级）。
 *
 * 主进程会在我们的 messages 前面再拼一条内置系统提示词（见 main/ai-service.ts 的
 * `buildSystemPrompt`），所以这里用 system 消息是**追加**而不是替换——
 * 内置人格基底照旧生效，风格约束叠在后面，两者不冲突。
 * 风格约束里明确写了「篇幅与本条冲突时以本条为准」，
 * 于是「实况窗默认 ≤300 字」这类形态约束不会把老师选的「详细」压回去。
 */
function buildStyleMessage(entry: AnswerStyleEntry): { role: 'system'; content: string } {
  const settings = useSettingsStore.getState().settings;
  const style = answerStyleOf(settings, entry);
  return { role: 'system', content: buildAnswerStyleDirective(entry, style) };
}

/**
 * 将一条消息转换为发送给模型的 content：无图片附件时为纯文本；
 * 带截图/图片时转为多模态 content 数组（文本 + image_url[data URL]），
 * 让模型真正识别附件。data URL 经 window.aibar.attachments.dataUrl 现成管线读回。
 */
async function messageContent(m: Message): Promise<string | ContentPart[]> {
  const imgs = (m.attachments ?? []).filter((a) => a.kind === 'screenshot' || a.kind === 'image');
  // 仅引用、无正文时，把引用内容作为发给模型的正文（气泡仍单独渲染引用卡，不重复）
  let text = !m.content || !m.content.trim() ? m.quote?.text ?? m.content : m.content;
  // V1.3 发送前本地脱敏（E10 隐私红线）：开启后，学生姓名 / 身份证号 / 手机号等在
  // **离开本机之前**就被打码。注意只打码发给模型的内容，本地消息与导出仍保留原文。
  if (useSettingsStore.getState().settings?.redactSensitive) text = redactSensitiveText(text);
  if (imgs.length === 0) return text;
  const urls = await Promise.all(imgs.map((a) => window.aibar.attachments.dataUrl(a.path)));
  return [
    { type: 'text', text },
    ...urls
      .filter((u): u is string => typeof u === 'string')
      .map((u) => ({ type: 'image_url' as const, image_url: { url: u } })),
  ];
}

export const useSessionStore = create<SessionState>((set, get) => ({
  list: [],
  activeId: null,
  messages: [],
  streamingId: null,
  input: '',
  quote: null,
  attachments: [],
  error: null,
  errorNeedsConfig: false,
  sendToken: 0,
  pendingEntry: null,

  mood: 'idle',
  materialPackage: [],
  unansweredCount: 0,
  readLater: [],
  recycle: [],
  recycleStatus: 'idle',
  recycleMessage: null,

  setPendingEntry(entry) {
    set({ pendingEntry: entry });
  },

  async load() {
    const list = await window.aibar.sessions.list();
    set({ list });
    const activeId = useSettingsStore.getState().settings ? get().activeId : null;
    void activeId;
    if (list.length) {
      const first = list[0];
      set({ activeId: first.id });
      const full = await window.aibar.sessions.get(first.id);
      if (full) set({ messages: full.messages });
    }
    window.aibar.sessions.onChange((next) => set({ list: next }));
    // 划词引用注入
    window.aibar.window.on(IPC.COMPOSER_QUOTE, (q) => set({ quote: q }));
    // 划词动作分发（F3）：引用 + 自动发送
    window.aibar.window.on(IPC.MINIBAR_ASK, (p) => {
      set({ quote: p.quote, input: p.text, sendToken: get().sendToken + 1 });
    });
    // 截图完成送入附件区（F2-4）
    window.aibar.window.on(IPC.SHOT_READY, (att) => get().addAttachment(att));
  },

  async selectSession(id) {
    /**
     * V1.0.0-alpha 审查查出：切换会话时既不中止在途流、也不清 streamingId。
     *
     * 后果三条（都会发生）：
     * 1. 旧会话的流继续跑 → **继续烧 token**，而老师已经离开那一轮了；
     * 2. 新会话里 `send()` 被 `if (streamingId) return` 吞掉 → 回车没反应；
     * 3. 旧流结束时的 catch 会 `_patchMessage(assistant.id, …)` 把错误写进**新会话**。
     *
     * 修：进入即中止并清干净，让新会话回到可用状态。
     */
    abortCtrl?.abort();
    abortCtrl = null;
    if (get().streamingId) set({ streamingId: null });
    /**
     * V1.0.0-alpha 实机反馈（真 bug）：**球的 error 态不会自己恢复**。
     *
     * 老师遇到一次 API 失败（Key 没配好）后，球就永久挂着红色感叹号 ——
     * 换会话 / 删会话 / 恢复会话都不消，只有「甩一甩」能清
     * （那条路径里恰好有一句 setMood('idle')）。观感是「这软件坏了，一直报错」。
     *
     * 口径：**切到别的会话就是换了个上下文**，上一轮的失败与这一轮无关，必须复位。
     */
    get().setMood('idle');
    const full = await window.aibar.sessions.get(id);
    if (!full) return;
    await window.aibar.sessions.setActive(id);
    set({ activeId: id, messages: full.messages, quote: null, attachments: [], error: null, errorNeedsConfig: false });
  },

  async newSession() {
    // V1.0.0-alpha：新会话也要中止在途流，否则新窗一样会被 `streamingId` 卡成哑巴
    abortCtrl?.abort();
    abortCtrl = null;
    if (get().streamingId) set({ streamingId: null });
    // 新会话 = 全新开始：上一轮的 error 态不该跟过来（否则球一直是红的）
    get().setMood('idle');
    const s = await window.aibar.sessions.create();
    set({ activeId: s.id, messages: [], quote: null, attachments: [], error: null, errorNeedsConfig: false });
  },

  /**
   * 删除会话。主进程会**先把它写进回收站**再删列表记录，写不进去时整次删除会被拒绝
   * （宁可这次没删成，也不能出现「列表没了、回收站也没有」）。
   *
   * 返回 `true` = 真的删掉了；`false` = 没删成，原因已用 toast 说明过。
   * 用返回值而不是抛错：删除按钮在 LiveWindow 与历史抽屉两处都会调，
   * 抛错会变成未处理的 Promise rejection（那是最容易被忽略的一类报错）。
   */
  async removeSession(id) {
    try {
      await window.aibar.sessions.remove(id);
      // 删掉一个会话后，上一轮的 error 态与错误条都没有理由继续留着
      get().setMood('idle');
      set({ error: null, errorNeedsConfig: false });
    } catch (err) {
      void window.aibar.app.toast({
        id: 'session-delete-failed',
        kind: 'error',
        title: '删除失败',
        message:
          err instanceof Error && err.message
            ? err.message
            : '无法把会话放进回收站，已取消删除',
      });
      return false;
    }
    if (get().activeId === id) set({ activeId: null, messages: [] });
    return true;
  },

  async restoreSession(id) {
    /**
     * V1.0.0-alpha 审查查出：这条路径**没有 try/catch**，而同文件的 `removeSession`
     * 有完整的「失败就 toast」。回收站文件过期（超 30 天被清理）或损坏后，
     * 老师点「恢复」→ IPC reject → 渲染层没有全局 unhandledrejection 兜底
     * → **界面上什么都不会发生**（只有 DevTools 里能看到）。
     *
     * 现在与删除对称：失败就把原因说出来，并把这一条从「最近删除」列表里摘掉
     * （它已经恢复不了了，留着只会让人再点一次）。
     */
    try {
      const s = await window.aibar.sessions.restore(id);
      get().setMood('idle');
      set({ list: await window.aibar.sessions.list(), activeId: s.id, error: null, errorNeedsConfig: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '无法恢复这条会话';
      void window.aibar.app.toast({
        id: 'session-restore-failed',
        kind: 'error',
        title: '恢复会话失败',
        message: `${msg}\n这条会话可能已超过 30 天保留期被清理。`,
      });
    }
  },

  /**
   * 读取「最近删除」。
   * 打开抽屉时调一次：主进程会顺带按保留期清一次盘（30 天），再返回未过期的记录。
   * 通道未接线 / 读取失败都如实落到 recycleStatus，界面上不伪装成「空」。
   */
  async loadRecycle() {
    set({ recycleStatus: 'loading' });
    const res = await loadRecycleEntries(Date.now());
    if (res.status === 'ok') {
      set({ recycle: res.entries, recycleStatus: 'ok', recycleMessage: null });
      return;
    }
    if (res.status === 'unavailable') {
      set({ recycle: [], recycleStatus: 'unavailable', recycleMessage: null });
      return;
    }
    set({ recycle: [], recycleStatus: 'error', recycleMessage: res.message });
  },

  /**
   * 从「最近删除」恢复一条会话。
   * 走既有的 `aibar:session:restore` 通道：主进程 restoreSession 在墓碑之外
   * 会回落到回收站读回完整会话（不需要新通道）。
   */
  async restoreRecycled(id) {
    /** 同 restoreSession：失败必须说出来，不能「点了没反应」 */
    try {
      const s = await window.aibar.sessions.restore(id);
      get().setMood('idle');
      const full = await window.aibar.sessions.get(s.id);
      set({
        list: await window.aibar.sessions.list(),
        activeId: s.id,
        messages: full ? full.messages : [],
        recycle: get().recycle.filter((e) => e.id !== id),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '无法恢复这条会话';
      void window.aibar.app.toast({
        id: 'recycle-restore-failed',
        kind: 'error',
        title: '恢复失败',
        message: `${msg}\n它可能已超过 30 天保留期被清理。重新打开「最近删除」会刷新列表。`,
      });
    }
  },

  /** 彻底删除一条回收站记录（不可撤销；通道未接线时抛错，由调用方如实提示） */
  async purgeRecycled(id) {
    await purgeRecycleEntry(id);
    set({ recycle: get().recycle.filter((e) => e.id !== id) });
  },

  async renameSession(id, title) {
    await window.aibar.sessions.rename(id, title);
  },

  async togglePin(id) {
    await window.aibar.window.command({ cmd: 'toggle-pin', id });
  },

  async reloadActive() {
    const id = get().activeId;
    if (!id) return;
    const full = await window.aibar.sessions.get(id);
    if (full) set({ messages: full.messages });
  },

  async exportMd(id) {
    await window.aibar.sessions.exportMd(id);
  },

  /**
   * 打字同步呼吸（v1.2）由 Composer 走专用通道广播：{ cmd:'ball-typing', typing }，
   * 球窗收到后挂 .aibar-typing-breathe 做极轻缩放。
   * 这里不再复写一套 set-ball-status 广播，避免双发 IPC 与状态互相打架。
   */
  setInput(t) {
    set({ input: t });
  },

  setMood(m) {
    set({ mood: m });
    window.aibar.window.command({ cmd: 'set-ball-status', state: m });
  },

  addMaterial(m) {
    set({ materialPackage: [...get().materialPackage, m] });
  },

  /** V1.3 稍后处理堆 */
  addReadLater(m) {
    set({ readLater: [...get().readLater, { ...m, at: Date.now() }] });
  },
  removeReadLater(id) {
    set({ readLater: get().readLater.filter((x) => x.id !== id) });
  },
  clearReadLater() {
    set({ readLater: [] });
  },

  removeMaterial(id) {
    set({ materialPackage: get().materialPackage.filter((m) => m.id !== id) });
  },

  clearMaterials() {
    set({ materialPackage: [], unansweredCount: 0 });
  },

  /** 「一起问」：把素材包合并成一条消息正文（已暂存附件照常随消息发出），发送后清空素材包 */
  async askMaterialPackage() {
    const pkg = get().materialPackage;
    if (pkg.length === 0) return;
    const lines = pkg.map((m, i) => {
      const label = m.kind === 'text' ? '文字' : m.kind === 'screenshot' ? '截图' : '文件';
      return `${i + 1}. [${label}] ${m.title}`;
    });
    const text = `请综合以下 ${pkg.length} 份素材一起回答：\n${lines.join('\n')}`;
    get().clearMaterials();
    await get().send({ text });
  },

  /** 甩一甩清空：新建会话＝干净的新一轮（历史保留，不破坏其它逻辑） */
  async clearCurrentSession() {
    // newSession 内部已复位 mood，这里不再重复
    await get().newSession();
  },

  setQuote(q) {
    set({ quote: q });
  },

  addAttachment(a) {
    set({ attachments: [...get().attachments, a] });
  },

  removeAttachment(id) {
    set({ attachments: get().attachments.filter((a) => a.id !== id) });
  },

  clearComposer() {
    set({ input: '', quote: null, attachments: [], error: null, errorNeedsConfig: false });
  },

  clearError() {
    if (get().error !== null) set({ error: null, errorNeedsConfig: false });
  },

  async send(opts) {
    const text = (opts?.text ?? get().input).trim();
    if (!text && get().attachments.length === 0 && !get().quote) return;
    if (get().streamingId) return; // 防止并发

    const settings = useSettingsStore.getState().settings!;
    // v1.0.3：仅保留真实 API；未配置 Key 时不建会话、不追加消息，
    // 错误经 store error + 球态广播暴露（Ball 错误徽标为既有渲染路径）。
    if (!settings.apiKey.trim()) {
      // 老师第一次提问最可能撞上的就是这一条，文案必须是人话：
      // 不说「API」（对他是个陌生词），而是说清「缺什么、点了能去哪儿填」。
      const msg = '还不能用：需要先填模型密钥（API Key）';
      set({ error: msg, errorNeedsConfig: true });
      window.aibar.window.command({ cmd: 'set-ball-status', state: 'error', message: msg });
      return;
    }
    let activeId = get().activeId;
    if (!activeId) {
      const s = await window.aibar.sessions.create();
      activeId = s.id;
      set({ activeId: s.id });
    }
    /**
     * V1.11：把输入坞快照先留一份。下面那条 set() 会清空 quote / attachments，
     * 而「这次是不是截图提问」必须看清空**之前**的状态——否则入口永远判成实况窗，
     * 截图那一套风格就成了死设置。
     */
    const sentQuote = get().quote;
    const sentAttachments = get().attachments;
    // 用户消息：可见文本为原输入；动作模板仅注入请求，不污染展示
    const userMsg = await window.aibar.messages.append(activeId, {
      role: 'user',
      content: text,
      action: opts?.action,
      quote: sentQuote ?? undefined,
      attachments: sentAttachments,
    });

    const assistant = await window.aibar.messages.append(activeId, {
      role: 'assistant',
      content: '',
      streaming: true,
    });

    // 本地即时呈现
    set({
      messages: [...get().messages, userMsg, assistant],
      streamingId: assistant.id,
      input: '',
      quote: null,
      attachments: [],
      error: null,
      unansweredCount: get().unansweredCount + 1,
    });
    /**
     * V1.0.0-alpha 审查查出的**阻塞缺陷**：`streamingId` 在这里就置位，
     * 而原来的 `try` 要到「组装完请求历史之后」才开始 ——
     * 中间那段 `await Promise.all(baseMessages.map(... messageContent))` 在 try 之外。
     *
     * 后果：附件文件被删 / 读不到时 `dataUrl` reject → send() 直接抛出去 →
     * **`finally` 不执行 → streamingId 永久残留** → 之后任何一次发送都在
     * `if (get().streamingId) return` 处静默返回：回车毫无反应、无报错，
     * 连「停止」也救不回（此时 abortCtrl 还是 null）。只能重启应用。
     *
     * 修法：把置位之后的**整段逻辑**罩进 try/finally —— 无论中间哪一步抛，
     * streamingId 一定会被清掉。宁可这次失败，也不能让窗口从此变哑。
     */
    try {
    // v1.2 第 1 项：流式开始 → 思考中（弧慢转、细而流动）
    get().setMood('thinking');

    // 组装请求历史：将附带图片（截图/图片）转为多模态内容，确保 AI 真正「看见」附件
    const baseMessages = get().messages.filter((m) => m.id !== assistant.id);
    const history = await Promise.all(
      baseMessages.map(async (m) => ({ role: m.role, content: await messageContent(m) })),
    );
    const lastUser = history[history.length - 1];
    if (opts?.action && lastUser) {
      const tpl = P3_TEMPLATE[opts.action]({ lang: settings.translateTargetLang, style: settings.polishStyle });
      if (typeof lastUser.content === 'string') {
        lastUser.content = `${tpl}\n\n${lastUser.content}`;
      } else {
        lastUser.content = [
          { type: 'text', text: `${tpl}\n\n${(lastUser.content.find((p) => p.type === 'text')?.text) ?? ''}` },
          ...lastUser.content.filter((p) => p.type !== 'text'),
        ];
      }
    }

    /**
     * V1.11 回答风格：判定入口 → 取出该入口的「长度 × 语气」→ 拼成一条 system 约束
     * 放在历史最前面。主进程随后会在它之前再拼一条内置系统提示词，两者叠加不冲突。
     */
    const styleEntry = resolveStyleEntry(opts?.entry ?? get().pendingEntry ?? undefined, sentQuote, sentAttachments);
    // 待消费入口是一次性的：取用过就清掉，下一次发送回到「按上下文推断」
    if (get().pendingEntry !== null) set({ pendingEntry: null });
    const requestMessages: Array<{
      role: 'system' | 'user' | 'assistant';
      content: string | ContentPart[];
    }> = [buildStyleMessage(styleEntry), ...history];

    // v1.0.3：运行态固定真实 API 引擎（mock 引擎代码保留，仅供离线验收）
    // V1.6.1：本轮含图片 → 用视觉模型；纯文字 → 语言模型
    const engine = createEngine('api', buildConfig(historyHasImage(requestMessages)));
    abortCtrl = new AbortController();
    let acc = '';
    try {
      acc = await engine.chat(
        { surface: window.aibar.role === 'minibar' ? 'minibar' : 'window', messages: requestMessages },
        (chunk) => {
          acc += chunk;
          get()._patchMessage(assistant.id, { content: acc });
        },
        abortCtrl.signal,
      );
      await window.aibar.messages.update(activeId, assistant.id, { content: acc, streaming: false });
      get()._patchMessage(assistant.id, { content: acc, streaming: false });
      // v1.2 第 1/3 项：流式结束 → 自信/拿不准（并触发完成粒子与落墨）
      set({ unansweredCount: 0 });
      get().setMood(looksUncertain(acc) ? 'uncertain' : 'confident');
    } catch (e) {
      const err = e as Error & { code?: string };
      /**
       * V1.0.0-alpha 审查查出：老师主动点「停止」时引擎会 reject 一个 `abort` 错误，
       * 这条被当普通失败处理 —— 气泡挂上「已取消 · 重试」、球置 error 态。
       * **主动操作却报红**，看起来像出故障。
       * 主动停止应当是干净的收尾：保留已生成的内容，状态回正常，不设错误。
       */
      if (err?.code === 'abort' || /已取消/.test(err?.message ?? '')) {
        await window.aibar.messages.update(activeId, assistant.id, { content: acc, streaming: false });
        get()._patchMessage(assistant.id, { content: acc, streaming: false });
        set({ error: null, unansweredCount: 0 });
        get().setMood('confident');
        return;
      }
      const msg = err.message || '出错了，请重试';
      await window.aibar.messages.update(activeId, assistant.id, { content: acc, streaming: false, error: msg });
      get()._patchMessage(assistant.id, { content: acc, streaming: false, error: msg });
      set({ error: msg, errorNeedsConfig: false, unansweredCount: 0 });
      get().setMood('error');
    } finally {
      set({ streamingId: null });
      abortCtrl = null;
    }
    } catch (outer) {
      /**
       * 外层兜底：置位之后、真正开始流式之前那一段（组装历史 / 读附件）抛出来的错。
       * 原实现让它裸奔到 unhandled rejection —— 界面上什么都不显示，老师只看到「回车没反应」。
       */
      const msg = (outer as Error)?.message || '发送失败，请重试';
      await window.aibar.messages
        .update(activeId, assistant.id, { content: '', streaming: false, error: msg })
        .catch(() => undefined);
      get()._patchMessage(assistant.id, { content: '', streaming: false, error: msg });
      set({ error: msg, errorNeedsConfig: false });
      get().setMood('error');
    } finally {
      // 双保险：无论走哪条路径，streamingId 都必须清掉（否则整窗变哑）
      if (get().streamingId === assistant.id) set({ streamingId: null });
      abortCtrl = null;
    }
  },

  stop() {
    abortCtrl?.abort();
  },

  async retryLast() {
    const msgs = get().messages;
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    /**
     * V1.0.0-alpha 审查查出：原实现只重发 `content`，把 `quote` / `attachments` 全丢了。
     * 后果：截图提问失败后点「重新生成」，这一轮退化成纯文字 →
     * 模型回一句「我看不到图片」，老师以为重试坏了。
     * 现在把上一轮引用与附件一并还原，重试才是真的「重发上一轮」。
     */
    set({
      messages: msgs.filter((m) => !(m.streaming ?? false)),
      quote: lastUser.quote ?? null,
      attachments: lastUser.attachments ?? [],
    });
    await get().send({ text: lastUser.content, action: lastUser.action ?? undefined });
  },

  _patchMessage(id, patch) {
    set({ messages: get().messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  },
}));
