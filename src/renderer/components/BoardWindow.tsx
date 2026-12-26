/**
 * BoardWindow.tsx（V1.7 大屏通知条）：AiBAR 反向把通知推到教室一体机 / 大屏。
 *
 * 为什么是独立浮层窗：教师端的提醒如果只出现在自己的悬浮球上，学生看不见；
 * 大屏上要的是「一眼扫到」——下节实验课器材清单、临时调课提醒这类信息，
 * 必须落到教室那块屏上，且不遮挡白板正文（贴在屏幕偏下，由主进程定位）。
 *
 * 职责（写法对齐 ToastWindow.tsx 这一现成浮层范式）：
 * - 订阅 window.aibar.board.onShow，渲染单条通知；新通知直接替换旧的（大屏上多条堆叠看不清）；
 * - useLayoutEffect 把内容实际高度经 resize-board 回报主进程裁剪窗体；内容清空回报 0（主进程恢复鼠标穿透）；
 * - durationSec > 0 到期自动消失（消失时回报 0）；durationSec === 0 常驻到收到下一条或用户点关闭。
 *
 * 纪律：颜色 / 圆角 / 阴影 / 动效时长一律引用 styles.css 的 token，不硬编码。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BoardNotice } from '../../shared/types';
import './BoardWindow.css';

/** 三种语气的角标文案：让后排学生不看正文也能判断轻重 */
const TONE_LABEL: Record<BoardNotice['tone'], string> = {
  info: '通知',
  warn: '提醒',
  urgent: '紧急',
};

/**
 * 从 CSS 令牌读取动效时长（毫秒），用于「退场动画播完再卸载」的定时器。
 * 读不到（非浏览器环境 / 令牌缺失）时按 --dur-2 的既定值兜底。
 */
function tokenMs(name: string, fallbackMs: number): number {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return fallbackMs;
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const asMs = /^([\d.]+)ms$/.exec(raw);
  if (asMs) return Number(asMs[1]);
  const asSec = /^([\d.]+)s$/.exec(raw);
  if (asSec) return Number(asSec[1]) * 1000;
  return fallbackMs;
}

/** 高度回报（含清空时的 0）；API 缺失时静默跳过，保证组件可独立渲染 */
function reportHeight(height: number): void {
  const api = window.aibar?.window;
  if (!api || typeof api.command !== 'function') return;
  void api.command({ cmd: 'resize-board', height });
}

export function BoardWindow(): JSX.Element {
  const [notice, setNotice] = useState<BoardNotice | null>(null);
  /** 退场动画进行中：先播动画再卸载，避免「啪」地消失 */
  const [leaving, setLeaving] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const autoTimer = useRef<number | null>(null);
  const exitTimer = useRef<number | null>(null);

  const stopAuto = useCallback((): void => {
    if (autoTimer.current !== null) {
      window.clearTimeout(autoTimer.current);
      autoTimer.current = null;
    }
  }, []);

  /** 关闭：停掉自动消失计时 → 播退场动画 → 动画结束才真正清空（清空后由 layout effect 回报 0） */
  const dismiss = useCallback((): void => {
    stopAuto();
    if (exitTimer.current !== null) return;
    setLeaving(true);
    const wait = tokenMs('--dur-2', 180);
    exitTimer.current = window.setTimeout(() => {
      exitTimer.current = null;
      setNotice(null);
      setLeaving(false);
    }, wait);
  }, [stopAuto]);

  // 订阅大屏通知（主进程经 BOARD_SHOW 投递）；同一时刻只保留最新一条
  useEffect(() => {
    const api = window.aibar?.board;
    if (!api || typeof api.onShow !== 'function') return;
    const off = api.onShow((n: BoardNotice) => {
      if (!n) return;
      if (!n.title && !n.body) return;
      // 上一条正在退场时，直接取消退场、换成新通知（大屏上「换内容」不该先空一拍）
      if (exitTimer.current !== null) {
        window.clearTimeout(exitTimer.current);
        exitTimer.current = null;
      }
      stopAuto();
      setLeaving(false);
      setNotice(n);
    });
    return off;
  }, [stopAuto]);

  // 自动消失：durationSec > 0 生效；0 表示常驻（等下一条通知或用户点关闭）
  useEffect(() => {
    if (!notice || leaving) return;
    const sec = notice.durationSec;
    if (!sec || sec <= 0) return;
    autoTimer.current = window.setTimeout(() => {
      autoTimer.current = null;
      dismiss();
    }, sec * 1000);
    return () => {
      if (autoTimer.current !== null) {
        window.clearTimeout(autoTimer.current);
        autoTimer.current = null;
      }
    };
  }, [notice, leaving, dismiss]);

  // 内容高度回报：无内容 → 0（主进程据此恢复鼠标穿透）；有内容 → 实际高度（含内边距）
  useLayoutEffect(() => {
    if (!notice) {
      reportHeight(0);
      return;
    }
    const el = boxRef.current;
    reportHeight(el ? el.scrollHeight : 0);
  }, [notice, leaving]);

  // 卸载时清理计时器，避免定时器泄漏到已销毁的窗口
  useEffect(
    () => () => {
      if (autoTimer.current !== null) window.clearTimeout(autoTimer.current);
      if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
    },
    [],
  );

  return (
    <div className="board-layer">
      <div className="board-box" ref={boxRef}>
        {notice ? (
          <div
            key={notice.id}
            className={`board-card board-${notice.tone}${leaving ? ' board-leave' : ''}`}
          >
            <span className="board-badge">{TONE_LABEL[notice.tone]}</span>
            <div className="board-main">
              {notice.title ? <div className="board-title">{notice.title}</div> : null}
              {notice.body ? <div className="board-body">{notice.body}</div> : null}
            </div>
            <button className="board-close" title="关闭" onClick={dismiss}>
              ×
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default BoardWindow;
