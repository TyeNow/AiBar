/**
 * PlaneStage.tsx —— Vbeta-fix1「2D 可互动平面实验」舞台。
 *
 * 与 3D 舞台彻底分开：这里没有 WebGL、没有 Three.js、没有透视相机。
 * 模型只给声明式数据，SVG 由 shared/lab-plane.ts 的纯函数本地生成，
 * 本组件只负责三件交互：
 *  ① **图上直接拖**（GeoGebra 式）：拖滑片 / 动点 / 液面 / 原子，实时改参数；
 *  ② 开关点击拨动；
 *  ③ 缩放 / 平移 / 复位（滚轮 + 拖空白处 + 双击）。
 *
 * 拖动手柄带 data-drag / data-param / data-track / data-path / data-circle，
 * 指针坐标换算到 960×600 viewBox 后由 dragValueFromPoint 投影成 0~1，
 * 再按该参数声明的 min/max/step 量化写回 —— 全程纯数值，无 eval、无 DOM 注入。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  renderPlaneSvg,
  planeEnv,
  dragValueFromPoint,
  planeFrameParams,
  type LabPlaneSpec,
  type PlaneDraggableSpec,
} from '../../shared/lab-plane';

const W = 960;
const H = 600;
const MIN_SCALE = 1;
const MAX_SCALE = 4;

interface ViewState { scale: number; tx: number; ty: number }
const FIT: ViewState = { scale: 1, tx: 0, ty: 0 };
const noDrag = { WebkitAppRegion: 'no-drag' } as React.CSSProperties;

export interface PlaneStageProps {
  plane: LabPlaneSpec;
  params: Readonly<Record<string, number>>;
  /** 仿真时间（秒），驱动动画 */
  t: number;
  /** 是否播放动画；false 时动画停在最后一帧的值 */
  playing: boolean;
  /** 老师正在拖图上对象时通知父级暂停自动动画，避免拖到一半被动画弹回去 */
  onDragActiveChange?: (active: boolean) => void;
  onParam: (key: string, value: number) => void;
}

export function PlaneStage(props: PlaneStageProps): JSX.Element {
  const { plane, params, t, playing, onParam, onDragActiveChange } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<ViewState>(FIT);
  const [hover, setHover] = useState<string | null>(null);
  const dragRef = useRef<{ d: PlaneDraggableSpec; pointerId: number } | null>(null);
  const panRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  /** 动画值只在「播放中且老师没在拖」时覆盖手动参数；与读数层共用 planeFrameParams */
  const effective = useMemo(
    () => planeFrameParams(plane, params, t, playing, dragging),
    [plane, params, t, playing, dragging],
  );
  const svg = useMemo(() => renderPlaneSvg(plane, effective, t), [plane, effective, t]);
  const env = useMemo(() => planeEnv(effective, t), [effective, t]);

  /** 屏幕坐标 → viewBox 坐标。
   *  getScreenCTM() 已经把 .plane-svg 的 CSS transform（缩放/平移）和
   *  preserveAspectRatio 造成的 letterbox 偏移都算进去了；用 getBoundingClientRect
   *  按宽高比反推会在「窗口不是 960:600」时系统性偏移，拖滑片对不上位置。 */
  const toViewBox = useCallback((clientX: number, clientY: number): [number, number] => {
    const el = hostRef.current?.querySelector('svg') as SVGSVGElement | null;
    const ctm = el?.getScreenCTM?.();
    if (ctm) {
      const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
      return [p.x, p.y];
    }
    const rect = el?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return [0, 0];
    return [
      ((clientX - rect.left) / rect.width) * W,
      ((clientY - rect.top) / rect.height) * H,
    ];
  }, []);

  const applyDrag = useCallback((d: PlaneDraggableSpec, clientX: number, clientY: number): void => {
    const [x, y] = toViewBox(clientX, clientY);
    const t01 = dragValueFromPoint(d, x, y, env);
    const p = plane.paramSpecs.find((s) => s.key === d.param);
    if (!p) return;
    const lo = Math.min(p.min, p.max), hi = Math.max(p.min, p.max);
    const raw = lo + t01 * (hi - lo);
    const step = p.step > 0 ? p.step : (hi - lo) / 100;
    const snapped = lo + Math.round((raw - lo) / step) * step;
    onParam(d.param, Math.min(hi, Math.max(lo, Number(snapped.toFixed(6)))));
  }, [toViewBox, env, plane, onParam]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const target = (e.target as Element | null)?.closest?.('[data-drag]') as Element | null;
    if (target) {
      const id = target.getAttribute('data-drag') ?? '';
      const d = plane.draggables.find((x) => x.id === id);
      if (!d) return;
      e.stopPropagation();
      if (d.kind === 'toggle' || d.kind === 'switch' || d.kind === 'connection') {
        const cur = params[d.param] ?? 0;
        const p = plane.paramSpecs.find((s) => s.key === d.param);
        const hi = p ? Math.max(p.min, p.max) : 1;
        const lo = p ? Math.min(p.min, p.max) : 0;
        onParam(d.param, cur > (lo + hi) / 2 ? lo : hi);
        return;
      }
      dragRef.current = { d, pointerId: e.pointerId };
      setDragging(true);
      onDragActiveChange?.(true);
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 忽略不可捕获 */ }
      applyDrag(d, e.clientX, e.clientY);
      return;
    }
    // 空白处 → 平移（1× 时没有余量，不启动）
    if (view.scale <= 1) return;
    panRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      applyDrag(drag.d, e.clientX, e.clientY);
      return;
    }
    const pan = panRef.current;
    if (pan && pan.pointerId === e.pointerId) {
      const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
      pan.x = e.clientX; pan.y = e.clientY;
      setView((v) => ({ ...v, tx: v.tx + dx, ty: v.ty + dy }));
      return;
    }
    const target = (e.target as Element | null)?.closest?.('[data-drag]') as Element | null;
    setHover(target?.getAttribute('data-drag') ?? null);
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
      setDragging(false);
      onDragActiveChange?.(false);
    }
    if (panRef.current?.pointerId === e.pointerId) panRef.current = null;
    try { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  /** 滚轮缩放：以指针为锚点，1× 时平移归零 */
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return undefined;
    const onWheel = (ev: WheelEvent): void => {
      if (!ev.deltaY) return;
      ev.preventDefault();
      const rect = el.getBoundingClientRect();
      const ax = ev.clientX - rect.left, ay = ev.clientY - rect.top;
      setView((v) => {
        const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * Math.exp(-ev.deltaY * 0.0012)));
        if (next <= MIN_SCALE) return FIT;
        const ratio = next / v.scale;
        return { scale: next, tx: ax - (ax - v.tx) * ratio, ty: ay - (ay - v.ty) * ratio };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const zoomText = view.scale > 1.01 ? `${Math.round(view.scale * 100)}%` : '适配';

  /**
   * Vbeta-fix5：底部提示语只承诺**画布上真有的操作**。
   * 旧版写死「拖动黄色手柄改位置 · 点击开关拨动」，可「电阻表满偏半偏」
   * 「孟德尔遗传图解」这类题 draggables 是空的，画布上根本没有手柄 ——
   * 老师真机截图就是被这句假提示带偏才去质疑元件是不是凭空多出来的。
   */
  const tipText = useMemo(() => {
    const clickKinds = new Set(['toggle', 'switch', 'connection']);
    const drags = plane.draggables ?? [];
    const hasHandle = drags.some((d) => !clickKinds.has(String(d.kind)));
    const hasSwitch = drags.some((d) => clickKinds.has(String(d.kind)));
    const ops: string[] = [];
    if (hasHandle) ops.push('拖动黄色手柄改位置');
    if (hasSwitch) ops.push('点击开关拨动');
    if (drags.length === 0) ops.push('下方参数区调数值');
    ops.push('滚轮缩放', '双击复位');
    return ops.join(' · ');
  }, [plane]);

  return (
    <div className="plane-stage" ref={hostRef} style={noDrag}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => setView(view.scale > 1.01 ? FIT : { scale: 2, tx: 0, ty: 0 })}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        className={`plane-svg${dragging ? ' is-dragging' : ''}${hover ? ' has-hover' : ''}`}
        style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})` }}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      <div className="plane-stage-bar" style={noDrag}>
        <span className="plane-zoom">{zoomText}</span>
        <button type="button" className="plane-mini-btn" onClick={() => setView(view.scale > 1.01 ? FIT : { scale: 2, tx: 0, ty: 0 })}>
          {view.scale > 1.01 ? '适配' : '放大'}
        </button>
        <span className="plane-tip">{tipText}</span>
      </div>
    </div>
  );
}
