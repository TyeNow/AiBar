/**
 * LiveWindow.tsx（T05/S3 → V1.6 主界面改版）：实况窗根。
 *
 * V1.6 改动（本轮）：
 * 1) 左侧收纳型侧边栏（`.live-side`）：品牌区 + 新建 + 搜索 + 会话列表 + 常用配置开关 + 设置入口，
 *    支持宽态 / 窄轨（rail）两档折叠，窄窗自动收窄；会话增删改 / 搜索沿用 session-store 与既有能力（组合而非重写）。
 * 2) 右下角缩放热区（`.live-grip`）：Pointer Events + setPointerCapture 拖动调节窗口大小，
 *    带最小 / 最大约束，尺寸经 `resize-live` 命令下发主进程（契约见 shared/types.ts 的 WindowCommand）并本地镜像持久化。
 * 3) DPI / 分辨率适配：全部用 flex + CSS 变量排版，宽度阈值驱动侧边栏折叠，无 100vh 依赖。
 * 4) 深浅色：颜色一律取 styles.css 令牌（--surface / --text-* / --hairline / --accent …），不硬编码色值。
 *
 * 备注：标题栏仍为拖拽区（按钮 no-drag）；置顶按钮切换 always-on-top；聚焦时刷新活跃会话（跨窗同步）。
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import type { SessionSummary, WindowCommand } from '../../shared/types';
import { useSessionStore } from '../stores/session-store';
import { useSettingsStore } from '../stores/settings-store';
import { useUiStore } from '../stores/ui-store';
import { deriveAiStatus } from '../stores/ai-status-store';
import { MessageList } from './MessageList';
import { Composer } from './Composer';
import { HistoryDrawer } from './HistoryDrawer';
import { ReadLaterPanel } from './ReadLaterPanel';
import { TimelinePanel } from './TimelinePanel';
import { TeachingPanel } from '../teaching/TeachingPanel';
import { useTeachingStore } from '../teaching/teaching-store';
import { IconNew, IconPin, IconSettings, IconClose, IconSearch, IconTrash, IconUndo } from './Icons';
import { Brand } from './Brand';
import {
  CLASS_ACTION_COLLAPSE_MS,
  CLASS_ACTION_COMMAND,
  LIVE_EXPAND_WIDTH,
  clampScrollTop,
  resolveLiveLayout,
  shouldCollapseOnClassAction,
  type LiveClassAction,
} from './live-layout';
import './LiveWindow.css';

/* ============================================================ */
/* V1.6 布局常量（单位：CSS px = DIP，随系统 DPI / 缩放自动换算）    */
/* ============================================================ */

/**
 * R03：自动折叠为窄轨的宽度阈值改成 `live-layout.ts` 里的 LIVE_EXPAND_WIDTH（520）。
 *
 * 为什么不再用原来的 620：620 是「侧栏 224px + 主区 396px」还不算挤的经验值，
 * 但它与「单列 / 双栏」这件事没有关系——窗口 560px 时双栏完全放得下（主区 336px），
 * 旧阈值却已经把它折成窄轨，老师会以为「拉宽了没反应」。520 是需求给定的口径。
 */
const AUTO_COLLAPSE_WIDTH = LIVE_EXPAND_WIDTH;
/** 强制收窄阈值：窗口过窄时用户手动展开的侧栏改走浮层，不挤扁主区 */
const FORCE_RAIL_WIDTH = 480;
/** 缩放最小尺寸（低于此值界面不可用） */
const MIN_W = 380;
const MIN_H = 480;
/** 缩放最大尺寸封顶（再大也不超过所在屏可用工作区的 90%） */
const MAX_W_CAP = 1080;
const MAX_H_CAP = 1440;
/** 尺寸变更下发节流间隔（ms）：兼顾跟手与 IPC 频率 */
const PUSH_INTERVAL_MS = 60;
/** 本地镜像键（渲染层记忆上次尺寸；真正的持久化由主进程 liveBounds 完成） */
const SIZE_KEY = 'aibar.live.size.v1';
const COLLAPSED_KEY = 'aibar.live.side.collapsed.v1';

/* ============================================================ */
/* 尺寸工具                                                      */
/* ============================================================ */

/** 读取可用工作区（跨屏取主屏；缺失时回落 1920×1080） */
function workArea(): { width: number; height: number } {
  const scr: Screen = window.screen;
  const width = typeof scr?.availWidth === 'number' && scr.availWidth > 0 ? scr.availWidth : 1920;
  const height = typeof scr?.availHeight === 'number' && scr.availHeight > 0 ? scr.availHeight : 1080;
  return { width, height };
}

/** 把任意尺寸夹到 [最小, 屏幕可用区] 区间内 */
function clampSize(width: number, height: number): { width: number; height: number } {
  const area = workArea();
  const maxW = Math.max(MIN_W, Math.min(MAX_W_CAP, Math.round(area.width * 0.9)));
  const maxH = Math.max(MIN_H, Math.min(MAX_H_CAP, Math.round(area.height * 0.9)));
  return {
    width: Math.round(Math.min(Math.max(width, MIN_W), maxW)),
    height: Math.round(Math.min(Math.max(height, MIN_H), maxH)),
  };
}

/**
 * 下发窗口尺寸。
 * 契约说明：`resize-live` 尚未进入 shared/types.ts 的 WindowCommand 联合（该文件由主理人冻结），
 * 故此处以向前兼容的方式下发——主进程未实现时命中 switch default（仅打日志，无副作用），
 * V1.0.0-alpha 收尾：`resize-live` 早已进了 `WindowCommand` 联合类型（types.ts 的
 * `| { cmd: 'resize-live'; width: number; height: number }`），这里原来的
 * `as unknown as WindowCommand` 强转是多余的 —— 它把编译期检查吞掉了：
 * 将来谁把 'resize-live' 拼错成 'resize_live'，有强转就查不出来。
 */
function pushLiveSize(width: number, height: number): void {
  void window.aibar.window.command({ cmd: 'resize-live', width, height }).catch(() => undefined);
}

/** 读本地尺寸镜像（损坏 / 越界则回落 null） */
function readStoredSize(): { width: number; height: number } | null {
  try {
    const raw = window.localStorage.getItem(SIZE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { width?: number; height?: number };
    if (typeof v.width !== 'number' || typeof v.height !== 'number') return null;
    if (!Number.isFinite(v.width) || !Number.isFinite(v.height)) return null;
    return clampSize(v.width, v.height);
  } catch {
    return null;
  }
}

function writeStoredSize(width: number, height: number): void {
  try {
    window.localStorage.setItem(SIZE_KEY, JSON.stringify({ width, height }));
  } catch {
    /* 隐私模式 / 配额异常：忽略，不影响功能 */
  }
}

/** 读侧边栏折叠偏好：null = 未设置（跟随窗口宽度自动决定） */
function readStoredCollapsed(): boolean | null {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_KEY);
    if (raw === '1') return true;
    if (raw === '0') return false;
    return null;
  } catch {
    return null;
  }
}

function writeStoredCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    /* 同上，忽略 */
  }
}

/**
 * R03：用 `ResizeObserver` 观察**根节点盒子**，而不是 `window.resize` 轮询。
 *
 * 为什么必须换掉：
 * ① `window.resize` 在拖动窗口边框时是「先重排、后回调」，慢一帧，观感就是
 *    「拉宽了还是单列，松手才跳一下」；
 * ② `window.resize` 只在**窗口**变化时触发，页面内部布局变化（侧栏折叠、
 *    缩放热区改尺寸）它一概不知；
 * ③ 轮询（setInterval 读 innerWidth）纯属浪费，且同样慢一帧。
 *
 * 回调里读 `contentRect`（而不是再读一次 innerWidth）——它就是这次变化触发的那个尺寸，
 * 不会因为读的时刻不同而与实际布局错位半帧。
 */
function useElementBox(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [box, setBox] = useState<{ width: number; height: number }>(() => ({
    width: window.innerWidth || 420,
    height: window.innerHeight || 640,
  }));
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = (w: number, h: number): void => {
      const width = Math.round(w);
      const height = Math.round(h);
      setBox((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    apply(el.clientWidth, el.clientHeight);
    if (typeof ResizeObserver === 'undefined') {
      // 极老内核兜底：至少不要因为缺少 API 崩溃（观察器是优化，不是功能前提）
      const onResize = (): void => apply(el.clientWidth, el.clientHeight);
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const rect = entry.contentRect;
      apply(rect.width, rect.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return box;
}

/** 会话搜索：非空查询走主进程全文检索（200ms 防抖 + 竞态守卫），空查询回落 store 完整列表 */
function useSessionSearch(): {
  q: string;
  setQ: (v: string) => void;
  results: SessionSummary[] | null;
} {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<SessionSummary[] | null>(null);
  const latestQ = useRef('');

  useEffect(() => {
    let alive = true;
    const t = q.trim();
    latestQ.current = t;
    if (!t) {
      setResults(null);
      return;
    }
    const h = window.setTimeout(async () => {
      try {
        const r = await window.aibar.sessions.search(t);
        if (alive && latestQ.current === t) setResults(r);
      } catch {
        if (alive && latestQ.current === t) setResults([]);
      }
    }, 200);
    return () => {
      alive = false;
      window.clearTimeout(h);
    };
  }, [q]);

  return { q, setQ, results };
}

/** 会话时间：今天显示时刻，更早显示月-日（与历史抽屉保持一致的信息密度） */
function fmtTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (Number.isNaN(d.getTime())) return '';
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

/* ============================================================ */
/* 实况窗根                                                      */
/* ============================================================ */

export function LiveWindow(): JSX.Element {
  const messages = useSessionStore((s) => s.messages);
  const newSession = useSessionStore((s) => s.newSession);
  const assistantName = useSettingsStore((s) => s.settings?.assistantName || 'AiBAR');
  // 历史抽屉开关提升到 ui-store：命令面板「打开历史」经 openHistory() 触发，此处仅消费
  const historyOpen = useUiStore((s) => s.historyOpen);
  const closeHistory = useUiStore((s) => s.closeHistory);
  /**
   * V1.0.0-alpha 审查查出的问题：初值原先是 `false`，而主进程建窗时是
   * `alwaysOnTop: true`（windows.ts 实窗创建处）—— 于是窗口**本来就是置顶**，
   * 图标却显示「未置顶」；点一下才真的取消置顶，图标反而变成「已置顶」。
   * 每次启动都错，且没有任何主进程事件回传真实状态。
   *
   * 初值对齐建窗默认值。切换时以主进程实际状态为准（见 togglePin）。
   */
  const [pinned, setPinned] = useState(true);
  /**
   * V1.3.1 浮层面板统一互斥：课堂 / 待读堆 / 提问时间轴三者几何完全相同（.tp-root 绝对定位），
   * 以前各自持有 state，会同时渲染多个叠在一起。现统一收敛到 ui-store 的 activePanel。
   */
  const activePanel = useUiStore((s) => s.activePanel);
  const togglePanel = useUiStore((s) => s.togglePanel);
  const closePanel = useUiStore((s) => s.closePanel);
  const readLaterCount = useSessionStore((s) => s.readLater.length);

  // —— V1.6 侧边栏折叠：用户偏好优先，其次按「单列 / 双栏」自动决定 ——
  // V1.6.1 修正：原来还有一条「窗口 < 480px 时强制收窄」，导致默认 420px 窗口下
  // 「展开侧边栏」按钮点了毫无反应——强制逻辑盖过了用户操作。现在用户点展开就一定展开，
  // 窗口太窄时改为浮层形式盖在主区之上（overlay），而不是挤扁主区或假装生效。
  //
  // R03：尺寸来源改为 ResizeObserver 观察根节点；判据抽到 live-layout.ts（可单测）。
  const rootRef = useRef<HTMLDivElement | null>(null);
  const box = useElementBox(rootRef);
  const layout = resolveLiveLayout(box);
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(() => readStoredCollapsed());
  /** 双栏才是「展开态」：窄窗（单列）时无论用户偏好如何都先收成窄轨，窗口够宽再按偏好展开 */
  const collapsed = userCollapsed ?? !layout.split;
  /** 展开后窗口仍然很窄：侧栏以浮层覆盖主区（配遮罩，点遮罩收起） */
  const overlay = !collapsed && box.width < FORCE_RAIL_WIDTH;

  const toggleSidebar = useCallback(() => {
    const next = !collapsed;
    setUserCollapsed(next);
    writeStoredCollapsed(next);
  }, [collapsed]);

  /** 收起（供遮罩点击 / ESC / 选中会话后使用）：只在展开且为浮层态时有意义 */
  const collapseSidebar = useCallback(() => {
    setUserCollapsed(true);
    writeStoredCollapsed(true);
  }, []);

  // 浮层态下 ESC 收起侧栏（遮罩点击之外再给一条键盘退路）
  useEffect(() => {
    if (!overlay) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') collapseSidebar();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [overlay, collapseSidebar]);

  /* —— R03：切栏位不丢滚动位置 ——
   * 侧栏从窄轨展开 / 收回时，`.live-side-scroll` 的高度会变，浏览器会把 scrollTop
   * 夹到新的上限；若正好赶上 React 重排子树，它可能直接被重置成 0（老师滚到一半的
   * 会话列表被打回顶部）。这里在布局切换前记下位置，切换后按 clampScrollTop 还原。 */
  const sideScrollRef = useRef<HTMLDivElement>(null);
  const savedSideScrollRef = useRef<number>(0);
  const prevSplitRef = useRef<boolean>(layout.split);
  useEffect(() => {
    const el = sideScrollRef.current;
    if (prevSplitRef.current === layout.split) {
      if (el) savedSideScrollRef.current = el.scrollTop;
      return;
    }
    prevSplitRef.current = layout.split;
    const saved = savedSideScrollRef.current;
    const raf = window.requestAnimationFrame(() => {
      const node = sideScrollRef.current;
      if (!node) return;
      node.scrollTop = clampScrollTop(saved, node.scrollHeight, node.clientHeight);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [layout.split]);

  /**
   * R03：课堂类按钮（上课 / 下课 / 课堂面板入口）点完把实况窗收起来。
   *
   * 为什么是「收起」而不是「关闭」：老师开始上课时不该有一张半屏的窗口挡在课件上，
   * 但 AI 要一直在——收起后回到球态 / 迷你态，`close-live` 只是 hide，不销毁窗口，
   * 再展开时栏位与滚动位置都还是刚才那份（状态全在 store / ref 里）。
   *
   * 180ms 是「让老师看见自己点中了」与「别挡着上课」之间的折中：
   * 立刻收会让人怀疑是不是点错了，超过 200ms 又会在投屏上明显拖一下。
   */
  const runClassAction = useCallback((action: LiveClassAction): void => {
    if (!shouldCollapseOnClassAction(action)) return;
    window.setTimeout(() => {
      void window.aibar.window.command(CLASS_ACTION_COMMAND);
    }, CLASS_ACTION_COLLAPSE_MS);
  }, []);

  /**
   * 给「上课 / 下课」这类按钮留的通用入口：
   * 它们住在别的组件里（TeachingPanel / SchedulePanel），不该为了收个窗去 import LiveWindow 的私有函数。
   * 谁调用，谁 dispatch 一个 `aibar:live:class-action` 事件即可；合法值见 live-layout.ts 的 LiveClassAction。
   */
  useEffect(() => {
    const onAction = (e: Event): void => {
      const detail = (e as CustomEvent<{ action?: LiveClassAction }>).detail;
      if (detail?.action) runClassAction(detail.action);
    };
    window.addEventListener('aibar:live:class-action', onAction as EventListener);
    return () => window.removeEventListener('aibar:live:class-action', onAction as EventListener);
  }, [runClassAction]);

  // —— V1.6 缩放热区状态 ——
  const [resizing, setResizing] = useState(false);
  const [sizeHint, setSizeHint] = useState<{ width: number; height: number } | null>(null);
  const dragRef = useRef<{ id: number; x: number; y: number; w: number; h: number } | null>(null);
  const lastSizeRef = useRef<{ width: number; height: number }>({ width: 420, height: 640 });
  const lastPushRef = useRef(0);

  // 跨窗同步：迷你条 / 气泡在别处发送后，实况窗获得焦点时刷新活跃会话
  useEffect(() => {
    const reload = () => void useSessionStore.getState().reloadActive();
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, []);

  /**
   * V1.3.1 课堂面板与另两个浮层面板互斥：TeachingPanel 自带 store，
   * 这里把它与 activePanel 同步——切到别的面板时自动收起课堂，反之亦然。
   */
  useEffect(() => {
    const want = activePanel === 'teaching';
    const st = useTeachingStore.getState();
    if (want && !st.open) st.openPanel();
    if (!want && st.open) st.closePanel();
  }, [activePanel]);

  // 启动恢复上次尺寸（仅当与当前窗口尺寸不一致时才下发，避免无谓 IPC）
  useEffect(() => {
    const saved = readStoredSize();
    if (!saved) return;
    lastSizeRef.current = saved;
    if (Math.abs(saved.width - window.innerWidth) < 2 && Math.abs(saved.height - window.innerHeight) < 2) return;
    setSizeHint(saved);
    pushLiveSize(saved.width, saved.height);
  }, []);

  // 尺寸提示浮标：拖动结束后淡出
  useEffect(() => {
    if (resizing) return;
    if (!sizeHint) return;
    const h = window.setTimeout(() => setSizeHint(null), 900);
    return () => window.clearTimeout(h);
  }, [resizing, sizeHint]);

  const onGripDown = useCallback((e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    dragRef.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      w: window.innerWidth,
      h: window.innerHeight,
    };
    lastSizeRef.current = clampSize(window.innerWidth, window.innerHeight);
    lastPushRef.current = 0;
    setSizeHint(lastSizeRef.current);
    setResizing(true);
  }, []);

  const onGripMove = useCallback((e: ReactPointerEvent<HTMLDivElement>): void => {
    const st = dragRef.current;
    if (!st || st.id !== e.pointerId) return;
    const size = clampSize(st.w + (e.clientX - st.x), st.h + (e.clientY - st.y));
    lastSizeRef.current = size;
    setSizeHint(size);
    const now = Date.now();
    if (now - lastPushRef.current >= PUSH_INTERVAL_MS) {
      lastPushRef.current = now;
      pushLiveSize(size.width, size.height);
    }
  }, []);

  const onGripUp = useCallback((e: ReactPointerEvent<HTMLDivElement>): void => {
    const st = dragRef.current;
    if (!st || st.id !== e.pointerId) return;
    dragRef.current = null;
    setResizing(false);
    const el = e.currentTarget;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    const size = lastSizeRef.current;
    writeStoredSize(size.width, size.height);
    pushLiveSize(size.width, size.height);
  }, []);

  return (
    <div
      ref={rootRef}
      className="live-root live-shell"
      data-collapsed={collapsed}
      data-overlay={overlay}
      data-resizing={resizing}
      /* R03：单列 / 双栏两态由 data-layout 驱动（CSS 只换列模板，不重排整棵树） */
      data-layout={layout.split ? 'split' : 'single'}
      data-tall={layout.tall ? 'true' : 'false'}
      style={{ '--live-cols': layout.columns } as CSSProperties}
    >
      <LiveSidebar
        collapsed={collapsed}
        overlay={overlay}
        pinned={pinned}
        scrollRef={sideScrollRef}
        onClassAction={runClassAction}
        onToggleCollapse={toggleSidebar}
        onCollapse={collapseSidebar}
        onTogglePin={() => {
          window.aibar.window.command({ cmd: 'toggle-always-on-top' });
          setPinned((p) => !p);
        }}
      />

      {/* 浮层态遮罩：窄窗展开时侧栏盖在主区之上，点遮罩 / ESC 收起 */}
      {overlay && (
        <div
          className="live-scrim"
          style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
          onClick={collapseSidebar}
          aria-hidden
        />
      )}

      <div className="live-main">
        <div className="live-titlebar" style={{ WebkitAppRegion: 'drag' } as CSSProperties}>
          <div className="live-title-left">
            <span className="live-assistant">{assistantName}</span>
          </div>
          <div className="live-title-actions">
            <button
              className={`tb-btn ${pinned ? 'tb-on' : ''}`}
              title={pinned ? '取消置顶' : '置顶窗口'}
              style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
              onClick={() => {
                window.aibar.window.command({ cmd: 'toggle-always-on-top' });
                setPinned((p) => !p);
              }}
            >
              <IconPin size={16} />
            </button>
            {/*
              V1.6.1 修正：这里原本还有一个「历史会话」时钟按钮，与侧边栏（以及后来加到窄轨上的
              历史入口）三个地方做同一件事，用户一眼看出重复。侧边栏现在能真正展开，历史就是它本身，
              标题栏不再重复放入口；命令面板（Alt+K）仍可直接打开历史抽屉，那是键盘通路不是按钮。
            */}
            <button
              className="tb-btn"
              title="收起"
              style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
              onClick={() => window.aibar.window.command({ cmd: 'close-live' })}
            >
              <IconClose size={16} />
            </button>
          </div>
        </div>

        {/* V1.3 置顶呼吸边：窗口置顶时贴边一道极淡呼吸光 */}
        {pinned && <div className="live-pin-edge" aria-hidden />}

        {messages.length === 0 ? (
          <EmptyState />
        ) : (
          <div className="live-body">
            <MessageList />
          </div>
        )}

        <Composer />

        {historyOpen && <HistoryDrawer onClose={closeHistory} />}
        {activePanel === 'timeline' && <TimelinePanel onClose={closePanel} />}
        {activePanel === 'readLater' && <ReadLaterPanel onClose={closePanel} />}

        <TeachingPanel onClose={closePanel} />
      </div>

      {/* V1.6 右下角缩放热区：拖动调节窗口大小（no-drag，独占指针） */}
      <div
        className="live-grip"
        title="拖动调整窗口大小"
        aria-label="拖动调整窗口大小"
        style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
        onPointerDown={onGripDown}
        onPointerMove={onGripMove}
        onPointerUp={onGripUp}
        onPointerCancel={onGripUp}
        onDoubleClick={() => {
          const reset = clampSize(420, 640);
          lastSizeRef.current = reset;
          setSizeHint(reset);
          writeStoredSize(reset.width, reset.height);
          pushLiveSize(reset.width, reset.height);
        }}
      />
      {sizeHint && (
        <div className="live-size-badge" aria-hidden>
          {sizeHint.width} × {sizeHint.height}
        </div>
      )}
    </div>
  );
}

/* ============================================================ */
/* V1.6 侧边栏                                                   */
/* ============================================================ */

function LiveSidebar({
  collapsed,
  overlay,
  pinned,
  scrollRef,
  onClassAction,
  onToggleCollapse,
  onCollapse,
  onTogglePin,
}: {
  collapsed: boolean;
  /** 展开但窗口过窄 → 浮层态：选中会话 / 新建后自动收起，避免挡住对话 */
  overlay: boolean;
  pinned: boolean;
  /** R03：会话列表滚动容器（父组件在切栏位前后要读/写它的 scrollTop）
   *  注：必须是 RefObject<HTMLDivElement>，不能写成 RefObject<HTMLDivElement | null>——
   *  React 18 的 DOM ref 属性期望 LegacyRef<HTMLDivElement>，RefObject 对 T 是协变的，
   *  写成 `| null` 会让整个 RefObject 变宽从而不被接受（TS2322）。
   *  `.current` 本身仍然是 `HTMLDivElement | null`，判空逻辑不受影响。 */
  scrollRef: RefObject<HTMLDivElement>;
  /** R03：课堂类动作（打开课堂面板）——点完实况窗会在 180ms 后收起 */
  onClassAction: (action: LiveClassAction) => void;
  onToggleCollapse: () => void;
  onCollapse: () => void;
  onTogglePin: () => void;
}): JSX.Element {
  const list = useSessionStore((s) => s.list);
  const activeId = useSessionStore((s) => s.activeId);
  const selectSession = useSessionStore((s) => s.selectSession);
  const removeSession = useSessionStore((s) => s.removeSession);
  const restoreSession = useSessionStore((s) => s.restoreSession);
  const togglePin = useSessionStore((s) => s.togglePin);
  const newSession = useSessionStore((s) => s.newSession);

  const settings = useSettingsStore((s) => s.settings);
  const setSettings = useSettingsStore((s) => s.set);
  // V1.8.4 常驻 AI 连接状态点：直接由 settings.aiTested（落盘结论）派生，与设置首页天然同源
  const ai = settings ? deriveAiStatus(settings) : null;
  const activePanel = useUiStore((s) => s.activePanel);
  const togglePanel = useUiStore((s) => s.togglePanel);
  const readLaterCount = useSessionStore((s) => s.readLater.length);

  const { q, setQ, results } = useSessionSearch();
  const [restorable, setRestorable] = useState<{ id: string; title: string } | null>(null);

  const filtered = results === null ? list : results;
  const pinnedSessions = filtered.filter((s) => s.pinned);
  const otherSessions = filtered.filter((s) => !s.pinned);
  // 课堂只读模式：除「关闭只读」外一切设置改动都会被 store 拦截，此处提前置灰避免误触
  const locked = settings?.classroomMode === true;
  const isDark = document.documentElement.dataset.theme === 'dark';

  function onDelete(s: SessionSummary): void {
    void removeSession(s.id);
    setRestorable({ id: s.id, title: s.title });
    window.setTimeout(() => {
      setRestorable((cur) => (cur && cur.id === s.id ? null : cur));
    }, 5000);
  }

  function onUndo(): void {
    if (!restorable) return;
    void restoreSession(restorable.id);
    setRestorable(null);
  }

  return (
    <aside className="live-side" aria-label="侧边栏">
      {/* 顶部品牌区：同时作为窗口拖拽区（内部按钮 no-drag） */}
      <div className="live-side-head" style={{ WebkitAppRegion: 'drag' } as CSSProperties}>
        <span className="live-side-brand">
          <Brand variant="icon" />
        </span>
        <span className="live-side-name">{settings?.assistantName || 'AiBAR'}</span>
        {/*
          V1.6.1 修正：折叠箭头在任何窗口宽度下都必须真的能展开（此前窄窗时点了没反应）。
          它是侧栏唯一的开合入口，所以收起态也不再额外堆「搜索 / 历史」按钮——
          展开后的侧栏本身就是历史（搜索 / 置顶 / 删除 / 新建都在里面），不再搞两套入口。
        */}
        <button
          className="live-side-fold"
          title={collapsed ? '展开侧边栏（历史会话）' : '收起侧边栏'}
          aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
          data-collapsed={collapsed}
          onClick={onToggleCollapse}
        >
          <FoldIcon />
        </button>
      </div>

      {/* 新建会话：主行动，宽态显示文字；窄轨仅图标（title 保证可发现性） */}
      <button
        className="live-side-new"
        title="开启新对话"
        aria-label="开启新对话"
        onClick={() => {
          void newSession();
          // 浮层态下建完新对话就收起，否则侧栏一直盖着刚建的空会话
          if (overlay) onCollapse();
        }}
      >
        <IconNew size={15} />
        <span className="live-side-new-label">新对话</span>
      </button>

      {collapsed ? (
        /* 收起态：只留品牌 + 展开箭头 + 新对话三个动作，其余全部收纳到展开后的侧栏里 */
        null
      ) : (
        <div className="live-search">
          <IconSearch size={14} />
          <input
            className="live-search-input"
            placeholder="搜索会话"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      )}

      <div className="live-side-scroll" ref={scrollRef}>
        {pinnedSessions.length > 0 && <div className="live-side-group">置顶</div>}
        {pinnedSessions.map((s) => (
          <SideRow
            key={s.id}
            s={s}
            active={s.id === activeId}
            collapsed={collapsed}
            onSelect={() => {
              void selectSession(s.id);
              // 浮层态下选中会话即收起，别让侧栏一直盖着刚打开的对话
              if (overlay) onCollapse();
            }}
            onPin={() => void togglePin(s.id)}
            onDelete={() => onDelete(s)}
          />
        ))}
        {otherSessions.length > 0 && (
          <div className="live-side-group">{pinnedSessions.length > 0 ? '最近' : '会话'}</div>
        )}
        {otherSessions.map((s) => (
          <SideRow
            key={s.id}
            s={s}
            active={s.id === activeId}
            collapsed={collapsed}
            onSelect={() => {
              void selectSession(s.id);
              // 浮层态下选中会话即收起，别让侧栏一直盖着刚打开的对话
              if (overlay) onCollapse();
            }}
            onPin={() => void togglePin(s.id)}
            onDelete={() => onDelete(s)}
          />
        ))}
        {filtered.length === 0 && !collapsed && <div className="live-side-empty">没有匹配的会话</div>}
      </div>

      {/* 底部收纳区：面板入口 + 常用配置开关 + 设置入口 */}
      <div className="live-side-foot">
        <div className="live-side-panels">
          <button
            className="live-chip"
            data-on={activePanel === 'timeline'}
            title="提问时间轴"
            onClick={() => togglePanel('timeline')}
          >
            轨迹
          </button>
          <button
            className="live-chip"
            data-on={activePanel === 'readLater'}
            title="稍后处理堆（待读）"
            onClick={() => togglePanel('readLater')}
          >
            待读{readLaterCount > 0 ? ` ${readLaterCount}` : ''}
          </button>
          {/* R03：课堂面板入口属于「课堂类按钮」——点完把实况窗收起来，
              老师在课上要的是球和课件，不是一张盖住半屏的对话窗。 */}
          <button
            className="live-chip"
            data-on={activePanel === 'teaching'}
            data-live-class-action="open-teaching"
            title="课堂（教学面板）· 打开后窗口会先收起"
            onClick={() => {
              // 先收侧栏（含持久化），再触发 180ms 后收整窗：收侧栏必须在收窗之前发生，
              // 否则窗口一 hide，这次折叠就看不见了。
              onCollapse();
              togglePanel('teaching');
              onClassAction('open-teaching');
            }}
          >
            课堂
          </button>
        </div>

        <button
          className="live-sw"
          data-on={pinned}
          aria-label="窗口置顶"
          aria-pressed={pinned}
          title={pinned ? '取消置顶窗口' : '置顶窗口'}
          onClick={onTogglePin}
        >
          <span className="live-sw-ico">
            <IconPin size={14} />
          </span>
          <span className="live-sw-label">窗口置顶</span>
          <span className="live-sw-track" aria-hidden>
            <span className="live-sw-dot" />
          </span>
        </button>

        {/* V1.8.4 任务 D：划词监听开关已随整个划词气泡下线（用户要求「删掉选中字时蹦出来的菜单」）。
            Settings.selectionWatch 字段保留在契约里不删，避免牵连旧配置与类型。 */}

        <button
          className="live-sw"
          data-on={isDark}
          aria-label="深色模式"
          aria-pressed={isDark}
          disabled={locked}
          title={locked ? '课堂只读模式已开启，暂不可改设置' : '在浅色 / 深色之间切换'}
          onClick={() => void setSettings({ theme: isDark ? 'light' : 'dark' })}
        >
          <span className="live-sw-ico">
            <span className="live-sw-moon" aria-hidden />
          </span>
          <span className="live-sw-label">深色模式</span>
          <span className="live-sw-track" aria-hidden>
            <span className="live-sw-dot" />
          </span>
        </button>

        {/* V1.8.2 常驻 AI 连接状态点：桌面常驻位置一眼可知 AI 是否就绪；点击打开设置 */}
        {ai && (
          <button
            className="live-ai"
            data-state={ai.state}
            aria-label={`AI 连接：${ai.label} · ${ai.detail}`}
            title={`AI 连接：${ai.label} · ${ai.detail}`}
            onClick={() => window.aibar.window.command({ cmd: 'show-settings' })}
          >
            <span className="live-ai-dot" aria-hidden />
            <span className="live-ai-label">AI {ai.label}</span>
          </button>
        )}

        {/* 设置入口：收纳进侧边栏的主入口（打开独立设置窗） */}
        <button
          className="live-side-settings"
          title="设置"
          onClick={() => {
            onCollapse();
            window.aibar.window.command({ cmd: 'show-settings' });
          }}
        >
          <IconSettings size={15} />
          <span className="live-side-settings-label">设置</span>
        </button>

        {restorable && (
          <div className="live-side-undo">
            <span className="live-side-undo-text">已删除「{restorable.title}」</span>
            <button className="live-side-undo-btn" onClick={onUndo}>
              <IconUndo size={13} /> 撤销
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}

function SideRow({
  s,
  active,
  collapsed,
  onSelect,
  onPin,
  onDelete,
}: {
  s: SessionSummary;
  active: boolean;
  collapsed: boolean;
  onSelect: () => void;
  onPin: () => void;
  onDelete: () => void;
}): JSX.Element {
  const initial = (s.title || '会话').trim().slice(0, 1);
  return (
    <div
      className="live-row"
      data-active={active}
      role="button"
      tabIndex={0}
      title={collapsed ? s.title : undefined}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      <span className="live-row-ico" aria-hidden>
        {initial}
      </span>
      <span className="live-row-main">
        <span className="live-row-title">{s.title}</span>
        <span className="live-row-meta">
          {fmtTime(s.updatedAt)} · {s.messageCount} 条
        </span>
      </span>
      <span className="live-row-act">
        <button
          className={`live-row-btn ${s.pinned ? 'live-row-on' : ''}`}
          title={s.pinned ? '取消置顶' : '置顶'}
          onClick={(e) => {
            e.stopPropagation();
            onPin();
          }}
        >
          <IconPin size={13} />
        </button>
        <button
          className="live-row-btn live-row-danger"
          title="删除会话"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          <IconTrash size={13} />
        </button>
      </span>
    </div>
  );
}

/** 折叠箭头（1.5px 线性，与 Icons.tsx 同风格；本文件内私有，避免改动共享图标库） */
function FoldIcon(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M14 6l-6 6 6 6" />
    </svg>
  );
}

/* ============================================================ */
/* 空状态                                                        */
/* ============================================================ */

function EmptyState(): JSX.Element {
  return (
    <div className="live-empty">
      {/* V1.3 空状态小插画：星空下一束光 */}
      <EmptyScene />
      <div className="empty-title">AiBAR 实况窗</div>
      {/* V1.8.4：划词气泡整体下线后，这里不再承诺「选中文字」——说到做不到比不说更糟 */}
      <div className="empty-sub">直接输入就行，也可以截图、或把文件拖进来</div>
      {/* V1.8.2 空态打磨：补一条「能力引导」，既消除空旷感，也教用户怎么开始 */}
      <div className="empty-guide">
        <div className="empty-guide-item"><span className="empty-guide-dot" aria-hidden />截图即问 · 自动识图理解</div>
        <div className="empty-guide-item"><span className="empty-guide-dot" aria-hidden />随时唤起 · Alt + 空格 呼出悬浮球</div>
      </div>
      {/* V1.8.6：提问场景下线，原先的 8 个起手式按钮（解释/翻译/总结/润色/改写/扩写/纠错/追问）已整体移除 */}
    </div>
  );
}

/** V1.3 空状态小插画：星空下一束光（纯 CSS，无外部资源） */
function EmptyScene(): JSX.Element {
  const stars = [
    { x: 14, y: 12, d: 0 },
    { x: 34, y: 26, d: 600 },
    { x: 52, y: 8, d: 1200 },
    { x: 70, y: 20, d: 300 },
    { x: 88, y: 30, d: 900 },
    { x: 24, y: 38, d: 1500 },
    { x: 96, y: 12, d: 1800 },
    { x: 44, y: 44, d: 2100 },
  ];
  return (
    <div className="empty-scene" aria-hidden>
      {stars.map((s, i) => (
        <span
          key={i}
          className="empty-scene-star"
          style={{ left: `${s.x}%`, top: `${s.y}%`, animationDelay: `${s.d}ms` }}
        />
      ))}
      <span className="empty-scene-beam" />
      {/* V1.8.2+ 空态插画主体：漂浮于光束顶端的发光球（呼应悬浮球品牌意象），给单薄插画一个视觉锚点 */}
      <span className="empty-scene-core" />
      <span className="empty-scene-hill" />
    </div>
  );
}
