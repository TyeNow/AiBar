/**
 * StickyWindow.tsx（V1.3 桌面便签；V1.6 可拖动）：把任何回答钉到桌面当常驻小窗，讲评时贴在旁边照着讲。
 *
 * 窗口本身由主进程创建（frame:false + transparent + alwaysOnTop，setIgnoreMouseEvents 关，
 * 保证整块可点可拖）；这里只负责渲染内容与拖动。位置不记忆——每次「钉到桌面」都在
 * 当前鼠标附近开一张，讲完直接关。
 *
 * V1.6 拖动实现（与 Ball.tsx 的 startDrag 同一套手法，保证跟手、不抖动、松手不回弹）：
 * - 触发区＝头部标题栏 .sticky-head（正文要能选中/复制，故不接管整窗）；
 * - Pointer Events + setPointerCapture：指针移出窗口或松手在窗外也能稳定收到 up；
 * - 位移用 e.screenX/screenY 相对按下点计算，目标位置＝按下瞬间窗口左上角（window.screenX/Y）
 *   加上累计位移，即窗口左上角的目标屏幕坐标；
 * - 每帧只下发 window.aibar.window.command({ cmd: 'move-sticky', x, y })，由主进程移动窗口；
 *   渲染层不自行猜测窗口位置，避免与主进程 clamp 打架造成回弹；
 * - 3px 阈值：小于阈值的抖动不下发，点击关闭按钮等微动不会误拖；
 * - 关闭按钮 stopPropagation（pointerdown/mousedown/click），点按钮不启动拖动。
 */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { IPC } from '../../shared/types';
import { IconClose } from './Icons';
import './StickyWindow.css';

const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties;

/** 拖动阈值（px）：小于该位移视为点击/抖动，不下发 move-sticky */
const DRAG_THRESHOLD = 3;

export function StickyWindow(): JSX.Element | null {
  const [text, setText] = useState<string>('');
  /** 拖动中：给根容器加类，锁光标 + 禁止正文选中（避免拖动时把正文刷成蓝色） */
  const [dragging, setDragging] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const off = window.aibar.window.on(IPC.STICKY_SHOW, (p) => setText(p?.text ?? ''));
    return off;
  }, []);

  /**
   * 头部按下启动拖动：用 Pointer Events + setPointerCapture 接管指针，
   * 位移换算为窗口左上角目标屏幕坐标后经 move-sticky 上报主进程。
   */
  function startDrag(e: ReactPointerEvent<HTMLElement>): void {
    if (e.button !== 0) return; // 只响应左键
    const el = e.currentTarget;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* 部分环境下 pointerId 不可捕获，忽略即可（仍由指针事件驱动） */
    }
    // 按下瞬间的窗口左上角（屏幕坐标）作为基准：全程用它累加位移，不会因窗口被移动而漂移
    const baseX = window.screenX;
    const baseY = window.screenY;
    const startX = e.screenX;
    const startY = e.screenY;
    let moved = false;
    setDragging(true);

    const move = (ev: PointerEvent): void => {
      const dx = ev.screenX - startX;
      const dy = ev.screenY - startY;
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      moved = true;
      // 按帧高频调用：IPC 通道异常（如窗口销毁竞态）时静默忽略，下一帧继续上报，
      // 不弹任何错误提示打断拖动（与 LiveWindow.pushLiveSize 同一兜底风格）。
      void window.aibar.window.command({ cmd: 'move-sticky', x: baseX + dx, y: baseY + dy }).catch(() => undefined);
    };
    const finish = (): void => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', finish);
      el.removeEventListener('pointercancel', finish);
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      setDragging(false);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
  }

  if (!text) return null;

  return (
    <div
      className={`sticky-root${dragging ? ' sticky-dragging' : ''}`}
      ref={rootRef}
      style={noDrag}
    >
      <header className="sticky-head" style={noDrag} onPointerDown={startDrag} title="拖动此处移动便签">
        <span className="sticky-title">便签</span>
        <button
          className="sticky-x"
          title="关闭便签"
          style={noDrag}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            window.aibar.window.command({ cmd: 'close-sticky' });
          }}
        >
          <IconClose size={13} />
        </button>
      </header>
      <div className="sticky-body">{text}</div>
    </div>
  );
}
