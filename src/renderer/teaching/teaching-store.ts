/**
 * 教学域 store（V1.2）：教学面板状态 + 学生提问（本地聚类输入）+ 随堂测验 + 讲解卡片 + 板书大纲 + 提问热度。
 * 依赖面收敛在公开 API：window.aibar.*、ai/engine、ai/prompts，以及对既有 store 的**只读**访问。
 * 不改动 shared/types.ts，不改动 session-store / settings-store / Ball.tsx。
 *
 * 降级口径：模型不可用时（未配置 Key / 网络或鉴权失败），出题与板书大纲一律回落本地启发式实现，
 * 并在结果上标记 source='local'，由 UI 如实标注「本地版」。
 *
 * 随堂测验已下线（R02）：仅保留数据结构用于历史数据反序列化，UI 不再引用。
 * 覆盖面含 quiz-local.ts（见其文件头）。
 * 这里之所以不删字段：旧快照 / 旧会话里可能带着 quiz 载荷，删了会在反序列化处炸；
 * 而保留下来的 `generateQuiz` 等 action 也成了「没人调用的导出」，按 R02 口径一并保留，不做清理。
 */
import { create } from 'zustand';
import type { Session } from '../../shared/types';
import { AiError } from '../../shared/types';
import { useSettingsStore } from '../stores/settings-store';
import { useSessionStore } from '../stores/session-store';
import { createEngine, type EngineConfig } from '../ai/engine';
import { buildTeachingPrompt, parseQuizJson } from '../ai/prompts';
import { heatTracker } from './heat';
import { buildLectureCard, lectureCardToMarkdown } from './lecture-card';
import { buildOutline, outlineToMarkdown } from './outline';
import { generateLocalQuiz } from './quiz-local';
import { loadPersisted, schedulePersist } from './teaching-storage';
import { uid } from './uid';
import type {
  HeatRecord,
  HeatSignal,
  LectureCard,
  OutlineNode,
  PresentKind,
  QuizSet,
  StageSource,
  StudentQuestion,
  TeachingTab,
} from './types';

/** 难度选项（出题面板用） */
export const QUIZ_LEVELS = ['基础', '中等', '较难'] as const;

interface TeachingState {
  // —— 面板壳 ——
  open: boolean;
  tab: TeachingTab;
  /** 投屏展示态：null = 未投屏 */
  presenting: PresentKind | null;

  // —— 大屏 / 一体机 ——
  stageSource: StageSource;
  studentQuestions: StudentQuestion[];
  draftQuestion: string;

  // —— 随堂测验 ——
  quiz: QuizSet | null;
  quizLoading: boolean;
  quizError: string | null;
  quizMaterial: string;
  quizLevel: string;
  quizCount: number;

  // —— 讲解轨迹 ——
  cards: LectureCard[];
  activeCardId: string | null;
  /** 讲解卡片导出的错误信息（null = 无错误）；与 quizError / outlineError 同一套写法 */
  exportError: string | null;
  /** 最近一次「导出到会话」落盘的路径（null = 未导出过，或用户在保存对话框里取消了） */
  exportedPath: string | null;

  // —— 板书结构化 ——
  boardRaw: string;
  /**
   * 板书最近一次录入 / 变更的时间戳（ms）。
   * 「课堂纪要」要把板书也放进时间线，而 OutlineNode 本身不带时间；
   * 0 / 缺失表示老版本快照里没有这个时间，此时纪要会跳过板书，避免出现 1970 年的假时间。
   */
  boardAt: number;
  outline: OutlineNode[];
  outlineLoading: boolean;
  outlineError: string | null;

  // —— 提问热度 ——
  heat: HeatRecord[];
  signals: HeatSignal[];

  // —— actions：面板 ——
  openPanel: (tab?: TeachingTab) => void;
  closePanel: () => void;
  setTab: (tab: TeachingTab) => void;
  startPresent: (kind: PresentKind) => void;
  stopPresent: () => void;
  setStageSource: (s: StageSource) => void;

  // —— actions：学生提问 ——
  setDraftQuestion: (t: string) => void;
  addStudentQuestion: (text?: string) => void;
  removeStudentQuestion: (id: string) => void;
  clearStudentQuestions: () => void;

  // —— actions：随堂测验 ——
  setQuizMaterial: (t: string) => void;
  setQuizLevel: (l: string) => void;
  setQuizCount: (n: number) => void;
  generateQuiz: () => Promise<void>;
  recordResponse: (qid: string, index: number) => void;
  clearResponses: () => void;

  // —— actions：讲解卡片 ——
  syncFromSession: (session: Session | null) => void;
  selectCard: (id: string | null) => void;
  removeCard: (id: string) => void;
  exportCard: (id: string, mode: 'copy' | 'file' | 'session') => Promise<string | null>;

  // —— actions：板书大纲 ——
  setBoardRaw: (t: string) => void;
  generateOutline: () => Promise<void>;
  sendOutlineToComposer: () => void;

  // —— actions：热度 ——
  recordHeat: (text: string) => HeatSignal | null;
  dismissSignal: (key: string) => void;
  clearHeat: () => void;
}

/** 由设置镜像拼装引擎配置（缺设置时用安全默认值） */
function engineConfig(): EngineConfig {
  const s = useSettingsStore.getState().settings;
  return {
    baseUrl: s?.baseUrl?.trim() || 'https://api.openai.com/v1',
    apiKey: s?.apiKey?.trim() || '',
    model: s?.model?.trim() || 'gpt-4o-mini',
    temperature: typeof s?.temperature === 'number' ? s.temperature : 0.7,
    translateTargetLang: s?.translateTargetLang || '英文',
    polishStyle: s?.polishStyle || '简洁专业',
  };
}

/** 取会话里最近的一条助手回答（大屏展示 / 出题上下文用） */
function lastAssistantText(messages: Session['messages']): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role === 'assistant' && !m.streaming && (m.content ?? '').trim()) return m.content.trim();
  }
  return '';
}

/** 取会话里最近的一条用户提问（出题上下文用） */
function lastUserText(messages: Session['messages']): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    const text = (m.content ?? '').trim() || (m.quote?.text ?? '').trim();
    if (text) return text;
  }
  return '';
}

/** 出题上下文：优先老师手写材料，否则「最近提问 + 最近回答」拼接 */
function buildQuizContext(manual: string, messages: Session['messages']): string {
  const typed = manual.trim();
  if (typed) return typed;
  const q = lastUserText(messages);
  const a = lastAssistantText(messages);
  return [q ? `【最近的提问】${q}` : '', a ? `【最近的讲解】${a}` : ''].filter(Boolean).join('\n');
}

/** 球态提示复位延时（ms）：提示占用球态一段时间后自动回到 idle */
const BALL_HINT_MS = 6000;

let quizAbort: AbortController | null = null;
let outlineAbort: AbortController | null = null;
let hydrated = false;
let watching = false;
/** 上一次观察到的「会话 → 消息数」快照，用于发现新增消息 */
let lastCounts = new Map<string, number>();
let syncTimer = 0;
let syncing = false;

export const useTeachingStore = create<TeachingState>((set, get) => ({
  open: false,
  tab: 'bigscreen',
  presenting: null,

  stageSource: 'content',
  studentQuestions: [],
  draftQuestion: '',

  quiz: null,
  quizLoading: false,
  quizError: null,
  quizMaterial: '',
  quizLevel: QUIZ_LEVELS[1],
  quizCount: 3,

  cards: [],
  activeCardId: null,
  exportError: null,
  exportedPath: null,

  boardRaw: '',
  boardAt: 0,
  outline: [],
  outlineLoading: false,
  outlineError: null,

  heat: [],
  signals: [],

  // ============ 面板 ============

  openPanel(tab) {
    set({ open: true, tab: tab ?? get().tab });
  },

  closePanel() {
    set({ open: false, presenting: null });
  },

  setTab(tab) {
    set({ tab });
  },

  startPresent(kind) {
    set({ presenting: kind });
    // 一体机 / 投影场景：请求窗口进入全屏（浏览器标准 API，Electron 支持）。
    // 用户按 Esc 或点「退出」退出；失败时保持窗口内展示态，不影响使用。
    try {
      const el = document.documentElement;
      if (!document.fullscreenElement && typeof el.requestFullscreen === 'function') {
        void el.requestFullscreen().catch(() => undefined);
      }
    } catch {
      /* 全屏不可用：静默降级 */
    }
  },

  stopPresent() {
    set({ presenting: null });
    try {
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        void document.exitFullscreen().catch(() => undefined);
      }
    } catch {
      /* 忽略 */
    }
  },

  setStageSource(s) {
    set({ stageSource: s });
  },

  // ============ 学生提问 ============

  setDraftQuestion(t) {
    set({ draftQuestion: t });
  },

  /** 录入一条匿名提问；支持一次粘贴多行（按行拆分） */
  addStudentQuestion(text) {
    const raw = (text ?? get().draftQuestion).trim();
    if (!raw) return;
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const now = Date.now();
    const added: StudentQuestion[] = lines.map((l, i) => ({
      id: uid('q'),
      text: l.slice(0, 200),
      at: now + i,
    }));
    set({ studentQuestions: [...get().studentQuestions, ...added], draftQuestion: '' });
  },

  removeStudentQuestion(id) {
    set({ studentQuestions: get().studentQuestions.filter((q) => q.id !== id) });
  },

  clearStudentQuestions() {
    set({ studentQuestions: [] });
  },

  // ============ 随堂测验（已下线 R02：无 UI 入口，仅保留以兼容历史数据） ============

  setQuizMaterial(t) {
    set({ quizMaterial: t });
  },

  setQuizLevel(l) {
    set({ quizLevel: l });
  },

  setQuizCount(n) {
    set({ quizCount: Math.max(1, Math.min(5, Math.trunc(n) )) });
  },

  async generateQuiz() {
    const messages = useSessionStore.getState().messages;
    const material = buildQuizContext(get().quizMaterial, messages);
    if (!material) {
      set({ quizError: '还没有可出题的内容：先聊一段或手写材料', quizLoading: false });
      return;
    }
    const cfg = engineConfig();
    const count = Math.max(1, Math.min(5, get().quizCount));
    set({ quizLoading: true, quizError: null });
    quizAbort = new AbortController();
    try {
      if (!cfg.apiKey) throw new AiError('auth', '未配置 API Key，已改用本地出题');
      const { system, user } = buildTeachingPrompt('quiz-gen', {
        n: String(count),
        material: material.slice(0, 2000),
        level: get().quizLevel,
      });
      const engine = createEngine('api', cfg);
      const full = await engine.chat(
        { surface: 'window', messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ] },
        () => undefined,
        quizAbort.signal,
      );
      const parsed = parseQuizJson(full);
      if (!parsed.ok) throw new AiError('unknown', parsed.error);
      set({
        quiz: {
          id: uid('quiz'),
          source: 'ai',
          title: `随堂测验 · ${parsed.questions.length} 题`,
          questions: parsed.questions,
          createdAt: Date.now(),
          context: material.slice(0, 200),
          responses: {},
        },
        quizLoading: false,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // 任何失败都回落本地出题，界面上如实标注来源
      set({
        quiz: {
          id: uid('quiz'),
          source: 'local',
          title: `随堂测验 · ${count} 题（本地版）`,
          questions: generateLocalQuiz(material, count),
          createdAt: Date.now(),
          context: material.slice(0, 200),
          responses: {},
        },
        quizLoading: false,
        quizError: message,
      });
    } finally {
      quizAbort = null;
    }
  },

  recordResponse(qid, index) {
    const quiz = get().quiz;
    if (!quiz) return;
    set({ quiz: { ...quiz, responses: { ...quiz.responses, [qid]: index } } });
  },

  clearResponses() {
    const quiz = get().quiz;
    if (!quiz) return;
    set({ quiz: { ...quiz, responses: {} } });
  },

  // ============ 讲解卡片 ============

  /**
   * 由会话消息增量重建该会话的讲解卡片（幂等，可反复调用）。
   * 已存在卡片时保留原 id 与创建时间，只刷新环节内容与结论。
   */
  syncFromSession(session) {
    if (!session) return;
    const next = buildLectureCard({
      sessionId: session.id,
      title: session.title,
      messages: session.messages,
    });
    if (next.steps.length === 0) return;
    const cards = get().cards;
    const existing = cards.find((c) => c.sessionId === session.id);
    if (existing) {
      set({
        cards: cards.map((c) =>
          c.id === existing.id ? { ...next, id: existing.id, createdAt: existing.createdAt } : c,
        ),
      });
      return;
    }
    set({ cards: [next, ...cards], activeCardId: next.id });
  },

  selectCard(id) {
    set({ activeCardId: id });
  },

  removeCard(id) {
    const cards = get().cards.filter((c) => c.id !== id);
    set({
      cards,
      activeCardId: get().activeCardId === id ? (cards[0]?.id ?? null) : get().activeCardId,
    });
  },

  /**
   * 导出讲解卡片。
   * - copy：复制 Markdown 到剪贴板
   * - file：存成 .md 文件（Blob + a[download]，纯本地，不依赖服务端）
   * - session：把卡片作为一条消息并入当前会话，再复用主进程 exportSession 落盘（与会话导出同一条链路）
   *
   * 失败不外抛：主进程三条分支（md / pdf / docx）统一返回「落盘路径 / null（用户取消）」，
   * 这里若放任 rejection 逃出去就会变成 unhandled rejection（界面零反馈）。
   * 按本文件既有风格（quizError / outlineError）把错误写进 store state，由面板就地展示。
   */
  async exportCard(id, mode) {
    const card = get().cards.find((c) => c.id === id);
    if (!card) return null;
    const md = lectureCardToMarkdown(card);
    if (mode === 'session') {
      const sessionId = useSessionStore.getState().activeId;
      if (!sessionId) return null;
      try {
        await window.aibar.messages.append(sessionId, {
          role: 'assistant',
          content: md,
        });
        // 统一契约：返回落盘路径；用户在保存对话框取消时为 null（不是错误，无需提示）
        const filePath = await window.aibar.app.exportSession(sessionId, 'md');
        set({ exportError: null, exportedPath: filePath });
        return sessionId;
      } catch (err) {
        set({
          exportError: err instanceof Error ? err.message : '会话导出失败',
          exportedPath: null,
        });
        return null;
      }
    }
    if (mode === 'file') {
      downloadText(`${card.title || '讲解卡片'}.md`, md);
      return md;
    }
    await copyText(md);
    return md;
  },

  // ============ 板书结构化 ============

  setBoardRaw(t) {
    // 顺手记下录入时间：只有原始文本变更才算「板书更新」，generateOutline 只是同一份内容的
    // 再渲染，不刷新时间，否则时间线会随着点一次按钮就跳到「现在」。
    set({ boardRaw: t, boardAt: Date.now(), outline: buildOutline(t), outlineError: null });
  },

  /**
   * 生成结构化大纲：优先走模型（PROMPT_BOARD_OUTLINE），失败则沿用本地解析结果。
   * 本地解析是实时的（setBoardRaw 已跑过一次），因此失败不会导致界面空掉。
   */
  async generateOutline() {
    const raw = get().boardRaw.trim();
    if (!raw) {
      set({ outline: [], outlineError: '先粘贴或口述一段板书内容' });
      return;
    }
    const cfg = engineConfig();
    set({ outlineLoading: true, outlineError: null });
    outlineAbort = new AbortController();
    try {
      if (!cfg.apiKey) throw new AiError('auth', '未配置 API Key，已使用本地结构化');
      const { system, user } = buildTeachingPrompt('board-outline', { raw: raw.slice(0, 2000) });
      const engine = createEngine('api', cfg);
      const full = await engine.chat(
        { surface: 'window', messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ] },
        () => undefined,
        outlineAbort.signal,
      );
      const tree = buildOutline(full);
      if (tree.length === 0) throw new AiError('unknown', '模型未返回可解析的大纲，已使用本地结构化');
      set({ outline: tree, outlineLoading: false });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ outlineLoading: false, outlineError: message });
    } finally {
      outlineAbort = null;
    }
  },

  /** 把大纲文本送入输入坞（复用 session-store 的 setInput，不改动会话层文件） */
  sendOutlineToComposer() {
    const md = outlineToMarkdown(get().outline);
    if (!md) return;
    useSessionStore.getState().setInput(md);
  },

  // ============ 提问热度 ============

  /**
   * 记录一次提问并判定热度。达到阈值时经既有 IPC 通道（set-ball-status）通知球态。
   * 说明：Ball 当前只消费 state 不展示 message，文案由实况窗提示条承载；
   *       WindowCommand 的 state 类型不含 'pulse'，故此处用 busy 表示「有话要说」。
   */
  recordHeat(text) {
    const { signal } = heatTracker.record(text);
    set({ heat: heatTracker.getRecords() });
    if (!signal) return null;
    set({ signals: [signal, ...get().signals].slice(0, 5) });
    void window.aibar.window.command({ cmd: 'set-ball-status', state: 'busy', message: signal.message });
    window.setTimeout(() => {
      // 仅在真正空闲时复位，避免打断正在进行的生成状态
      if (useSessionStore.getState().streamingId === null) {
        void window.aibar.window.command({ cmd: 'set-ball-status', state: 'idle' });
      }
    }, BALL_HINT_MS);
    return signal;
  },

  dismissSignal(key) {
    set({ signals: get().signals.filter((s) => s.key !== key) });
  },

  clearHeat() {
    heatTracker.clear();
    set({ heat: [], signals: [] });
  },
}));

// ============ 持久化：状态变更 → 防抖落盘 ============

useTeachingStore.subscribe(() => {
  const s = useTeachingStore.getState();
  schedulePersist(() => ({
    studentQuestions: s.studentQuestions,
    cards: s.cards,
    boardRaw: s.boardRaw,
    boardAt: s.boardAt,
    outline: s.outline,
    heat: heatTracker.getRecords(),
  }));
});

/**
 * 初始化教学域：恢复本地快照 + 挂载会话监听（发现新增消息即刷新卡片与热度）。
 * 幂等：重复调用只会恢复一次、监听一次。
 * @returns 取消监听的函数（组件卸载时调用）
 */
export function initTeaching(): () => void {
  if (!hydrated) {
    hydrated = true;
    const data = loadPersisted();
    heatTracker.setRecords(data.heat);
    useTeachingStore.setState({
      studentQuestions: data.studentQuestions,
      cards: data.cards,
      boardRaw: data.boardRaw,
      boardAt: data.boardAt,
      outline: data.outline,
      heat: data.heat,
    });
    // 启动时先把当前会话的轨迹补录一遍
    const activeId = useSessionStore.getState().activeId;
    if (activeId) {
      void window.aibar.sessions.get(activeId).then((full) => {
        useTeachingStore.getState().syncFromSession(full);
      });
    }
  }

  if (watching) return () => undefined;
  watching = true;

  const off = window.aibar.sessions.onChange((list) => {
    const activeId = useSessionStore.getState().activeId;
    const counts = new Map(list.map((s) => [s.id, s.messageCount]));
    const prev = activeId ? lastCounts.get(activeId) : undefined;
    const next = activeId ? counts.get(activeId) : undefined;
    lastCounts = counts;
    // 首帧只建基线；只有消息数增加才做后续处理
    if (!activeId || prev === undefined || next === undefined || next <= prev) return;
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => {
      if (syncing) return;
      syncing = true;
      void window.aibar.sessions
        .get(activeId)
        .then((full) => {
          if (!full) return;
          const store = useTeachingStore.getState();
          store.syncFromSession(full);
          // 新消息若来自用户，则计入提问热度（同一上下文反复追问的判定依据）
          const lastUser = [...full.messages].reverse().find((m) => m.role === 'user');
          if (lastUser) {
            const text = (lastUser.content ?? '').trim() || (lastUser.quote?.text ?? '').trim();
            if (text) store.recordHeat(text);
          }
        })
        .finally(() => {
          syncing = false;
        });
    }, 350);
  });

  return () => {
    off();
    watching = false;
  };
}

// ============ 本地工具：下载 / 复制（讲解卡片导出用） ============

/** 以 Blob 触发下载；失败时静默（调用方已有返回值可供用户自行复制） */
function downloadText(filename: string, text: string): void {
  try {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch {
    /* noop */
  }
}

/** 复制到剪贴板；无权限时静默失败 */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* noop */
  }
}
