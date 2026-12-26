/**
 * 跨组件 UI 状态：历史会话抽屉开关 + 引导主动重开开关。
 * 命令面板与实况窗同属一个渲染进程（live），经本 store 解耦「打开历史」「重看引导」的触发与呈现，
 * 避免命令面板直接耦合实况窗内部 state；引导首次启动由 Settings.onboarded=false 驱动，无需本开关。
 */
import { create } from 'zustand';

interface UiState {
  /** 历史会话抽屉是否展开（实况窗内） */
  historyOpen: boolean;
  /** 引导是否处于「被命令面板主动重开」状态（首次启动由 onboarded=false 驱动，无需此开关） */
  onboardingOpen: boolean;
  /** 当前正在朗读的 AI 消息 id；TTS 复用唯一语音通道，同一时刻仅一条消息显示「停止」 */
  speakingMessageId: string | null;
  /**
   * V1.3.1 当前展开的浮层面板（互斥）。
   * 课堂 / 待读堆 / 提问时间轴三者几何完全相同（.tp-root 绝对定位），
   * 若不互斥会同时渲染多个并叠在一起——故统一收敛到单一 activePanel。
   */
  activePanel: 'none' | 'readLater' | 'timeline' | 'teaching';
  openHistory: () => void;
  closeHistory: () => void;
  openOnboarding: () => void;
  closeOnboarding: () => void;
  /** 设置/清除正在朗读的消息 id（null 表示无消息在朗读） */
  setSpeakingMessageId: (id: string | null) => void;
  /** 切换浮层面板：再点一次同一面板＝收起 */
  togglePanel: (p: 'readLater' | 'timeline' | 'teaching') => void;
  closePanel: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  historyOpen: false,
  onboardingOpen: false,
  speakingMessageId: null,
  activePanel: 'none',
  // 打开历史时一并收起浮层面板：历史抽屉与 .tp-root 几何重叠，避免叠窗
  openHistory: () => set({ historyOpen: true, activePanel: 'none' }),
  closeHistory: () => set({ historyOpen: false }),
  openOnboarding: () => set({ onboardingOpen: true }),
  closeOnboarding: () => set({ onboardingOpen: false }),
  setSpeakingMessageId: (id) => set({ speakingMessageId: id }),
  togglePanel: (p) => set((s) => ({ activePanel: s.activePanel === p ? 'none' : p, historyOpen: false })),
  closePanel: () => set({ activePanel: 'none' }),
}));
