/**
 * 渲染进程根：读 window.aibar.role → 挂载对应窗口根组件，并拉取本地镜像（设置 + 会话列表）。
 * 每类窗口独立渲染进程；store 更新后组件自动重渲染。
 */
import { StrictMode, Component, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';
import type { LessonConsentRequest, WindowRole } from '../shared/types';
import { useSettingsStore } from './stores/settings-store';
import { useSessionStore } from './stores/session-store';
import { useUiStore } from './stores/ui-store';
import { initTeaching } from './teaching/teaching-store';
import { Ball } from './components/Ball';
import { ScreenshotOverlay } from './components/ScreenshotOverlay';
import { MinibarWindow } from './components/MinibarWindow';
import { LiveWindow } from './components/LiveWindow';
import { StickyWindow } from './components/StickyWindow';
import { ToastWindow } from './components/ToastWindow';
import { BoardWindow } from './components/BoardWindow';
import { SummaryWindow } from './windows/SummaryWindow';
import { SettingsWindow } from './components/SettingsWindow';
import { CommandPalette } from './components/CommandPalette';
import { Onboarding } from './components/Onboarding';
import { LessonConsent } from './components/LessonConsent';
import { LabWindow } from './components/LabWindow';
import './styles/tokens.css';
import './styles.css';

const role: WindowRole = window.aibar?.role ?? 'ball';

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 16, fontSize: 12, color: 'var(--danger)' }}>
          界面出错了：{this.state.error.message}
        </div>
      );
    }
    return this.props.children;
  }
}

const ROOTS: Partial<Record<WindowRole, () => ReactNode>> = {
  ball: Ball,
  minibar: MinibarWindow,
  live: LiveWindow,
  overlay: ScreenshotOverlay,
  settings: SettingsWindow,
  sticky: StickyWindow,
  toast: ToastWindow,
  board: BoardWindow,
  consent: ConsentRoot,
  // N13：摘要浮窗（独立窗口，不参与会话/设置镜像加载，见 isConsentWindow 的同款判断）
  summary: SummaryWindow,
  /** Valpha-fix5：3D 可互动实验台（独立有边框窗口，自带完整交互，不挂引导/命令面板） */
  lab: LabWindow,
};

const Root = ROOTS[role] ?? Ball;

/**
 * 本节课许可协议窗的根（V1.10）。
 *
 * 只做三件事（视觉与文案 100% 由 LessonConsent.tsx 决定，本组件不碰）：
 * ① 接住主进程推来的提问（`consent.onShow`），首帧再主动拉一次 `consent.pending()`——
 *    许可窗是懒创建的第一个窗口，主进程那一次推送很可能早于本进程订阅（同一个时序坑
 *    在截图蒙层/命令面板上都踩过），只靠推送会让**第一次**弹窗静默不显示。
 * ② 把提问交给 `LessonConsent`；没有提问时传 null，组件自己返回空 fragment。
 * ③ 老师点按钮后，把 `accepted` 与 `{requestId, subject, lessonIndex, date}` 一起回传，
 *    然后**立刻本地清空 payload**：窗口随后被主进程 hide，留着旧 payload 只会让下一次
 *    显示时先闪一下上一节的文案。
 *
 * 「迟到的答复不能误激活下一节」的防线在主进程（`validateConsentDecision` 比对 requestId /
 * 科目 / 节次 / 日期），渲染层不重复判断——两处各判一次只会让两层判据分叉。
 */
function ConsentRoot(): JSX.Element {
  const [request, setRequest] = useState<LessonConsentRequest | null>(null);

  useEffect(() => {
    let alive: boolean = true;
    const off: () => void = window.aibar.consent.onShow((next: LessonConsentRequest) => {
      if (alive && next && typeof next.requestId === 'string') setRequest(next);
    });
    void window.aibar.consent
      .pending()
      .then((current: LessonConsentRequest | null) => {
        // 只补空：推送若已先到（更新的那一轮），不要被这次拉取的旧值盖掉
        if (alive && current && typeof current.requestId === 'string') setRequest((prev) => prev ?? current);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      off();
    };
  }, []);

  /**
   * 老师做出选择。
   *
   * @param accepted true = 确认使用 / false = 本节课不用
   */
  const onDecide = (accepted: boolean): void => {
    const current: LessonConsentRequest | null = request;
    if (!current) return;
    setRequest(null);
    void window.aibar.consent
      .decide({
        requestId: current.requestId,
        accepted,
        subject: current.subject,
        lessonIndex: current.lessonIndex,
        date: current.date,
      })
      .catch(() => undefined);
  };

  return <LessonConsent payload={request} onDecide={onDecide} />;
}

/** 许可窗只需要「提问 → 决定」这一条链路，不参与会话/设置/教学轨迹的加载 */
const isConsentWindow: boolean = role === 'consent';

/**
 * 轻量浮层窗口：不加载镜像、不挂命令面板、不挂引导。
 *
 * 摘要窗必须在这里，理由不是省 IPC，而是**引导闸门有副作用**：
 * `onboarded !== true` 时会 `show-live`。如果摘要窗也挂它，
 * 首次启动时只要弹一条摘要，就会把实况窗一起拉起来盖住课件。
 *
 * Valpha-fix5：实验台同理——它是「打开就要立刻能转能调」的独立工作窗口，
 * 首次启动时若被引导浮层压住，老师看到的就是一个点不动的 3D 画面；
 * 它也不需要会话 / 设置镜像（实验规格由主进程通过 lab.current() 下发）。
 */
const isLightweightWindow: boolean = role === 'consent' || role === 'summary' || role === 'lab';

/**
 * 引导闸门：首次启动（settings.onboarded 非真）或命令面板「查看引导」主动重开（ui-store.onboardingOpen）
 * 时渲染 Onboarding 浮层。settings 异步加载前 onboarded 为 undefined，同样视为「未引导」先渲染，
 * 加载完成后回落到真实值；点「开始使用/跳过」写入 onboarded=true 后自动消失。
 * 浮层宿主为实况窗（球窗仅 96×96 透明会裁切），故未引导时自动展开实况窗保证可见。
 */
function OnboardingGate(): JSX.Element {
  const onboarded = useSettingsStore((s) => s.settings?.onboarded ?? null);
  const open = useUiStore((s) => s.onboardingOpen);
  const show = open || onboarded !== true;

  // 首启自动展开实况窗（球窗虽常驻但仅 96×96 透明，无法承载引导浮层），保证引导可见；
  // 该副作用在所有窗口渲染进程内均触发，show-live 幂等，由常驻的球窗率先拉起实况窗
  useEffect(() => {
    if (onboarded !== true) {
      void window.aibar.window.command({ cmd: 'show-live' });
    }
  }, [onboarded]);

  // 浮层仅挂载于可承载的窗口（实况 / 设置）；球 / 迷你条 / 蒙层窗口尺寸过小或透明，
  // 若渲染全屏遮罩会被裁切甚至露出暗块，故不在此类窗口渲染
  if (!show || (role !== 'live' && role !== 'settings')) return <></>;
  return <Onboarding />;
}

// 拉取本地镜像（设置 + 会话列表）；store 更新后组件自动重渲染
// 许可窗不需要这些镜像（它只渲染一张固定的协议卡片），跳过可省掉一整套 IPC 往返
if (!isLightweightWindow) {
  void useSettingsStore.getState().load();
  void useSessionStore.getState().load();
  // V1.8.2（P1-5）：开机恢复教学轨迹 + 挂载会话增量同步（initTeaching 幂等，重复调用只恢复/监听一次）
  void initTeaching();
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <ErrorBoundary>
      <Root />
      {/* 命令面板全局挂载：宿主为实况窗（openCommandPalette 经 show-live 定向下发），
          球/迷你条窗口即便挂载也收不到定向事件，不会误开 */}
      {isLightweightWindow ? null : <CommandPalette />}
      {isLightweightWindow ? null : <OnboardingGate />}
    </ErrorBoundary>
  </StrictMode>,
);
