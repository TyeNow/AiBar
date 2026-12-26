/**
 * ScreenshotOverlay.tsx（T04/M3）：框选蒙层根。监听 overlay:begin 显示；
 * 十字光标 + 拖拽框选（1px 琥珀边 + 8% 琥珀底 + 实时尺寸）+ 工具条［整屏］［读字］［取消］［提问］；
 * Esc 取消；<8px 误触取消（F2 边界）。每屏各有一个全屏蒙层窗。
 * M6 新增：读字开关（仅 settings.ocrEnabled 时显示）；开启后截图预填「请识别图中文字」并带入实况窗 composer。
 * V1.8 T06：该能力走视觉模型识图、本机没有 OCR 引擎，故面向用户的措辞一律用「读字 / 模型识图」，
 * 不再写「OCR」以免误导用户以为图片不会离开本机。
 */
import { useEffect, useRef, useState } from 'react';
import type { Rect } from '../../shared/types';
import { IPC } from '../../shared/types';
import { useSettingsStore } from '../stores/settings-store';
import { IconScreenshot, IconClose } from './Icons';
import './ScreenshotOverlay.css';

/**
 * 弹一条统一 toast（主进程浮层窗渲染，任何窗口都必定可见）。
 * 与 Composer 里的同名辅助同一套路 —— 截图失败必须让老师看得见原因，
 * 而不是「点了没反应」。
 */
function toast(kind: 'info' | 'warn' | 'error', title: string, message: string): void {
  void window.aibar.app.toast({
    id: `shot-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind,
    title,
    message,
  });
}

/** 截图预填文案：把这句作为引用卡带入实况窗，由视觉模型完成读字（与 V1.7 口径一致，未改行为） */
const PREFILL_PROMPT = '请识别图中文字';

export function ScreenshotOverlay(): JSX.Element {
  const [bounds, setBounds] = useState<Rect | null>(null);
  const [sel, setSel] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [ocrOn, setOcrOn] = useState(true);
  /** V1.3 点「提问」时选区「咔嚓」收缩进球里 */
  const [snap, setSnap] = useState(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const displayIdRef = useRef<number>(0);
  const ocrEnabled = useSettingsStore((s) => s.settings?.ocrEnabled ?? false);

  useEffect(() => {
    const off1 = window.aibar.window.on(IPC.OVERLAY_BEGIN, (p) => {
      setBounds(p.bounds);
      displayIdRef.current = p.displayId;
    });
    const off2 = window.aibar.window.on(IPC.OVERLAY_END, () => {
      setBounds(null);
      setSel(null);
      startRef.current = null;
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') window.aibar.window.command({ cmd: 'cancel-screenshot' });
    };
    window.addEventListener('keydown', onKey);
    return () => {
      off1();
      off2();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  if (!bounds) return <div style={{ display: 'none' }} />;

  const toScreenX = (c: number) => window.screenX + c;
  const toScreenY = (c: number) => window.screenY + c;

  function onMouseDown(e: React.MouseEvent) {
    startRef.current = { x: toScreenX(e.clientX), y: toScreenY(e.clientY) };
    setSel(null);
  }
  function onMouseMove(e: React.MouseEvent) {
    const st = startRef.current;
    if (!st) return;
    const cx = toScreenX(e.clientX);
    const cy = toScreenY(e.clientY);
    setSel({ x: Math.min(st.x, cx), y: Math.min(st.y, cy), w: Math.abs(cx - st.x), h: Math.abs(cy - st.y) });
  }
  function onMouseUp() {
    startRef.current = null;
    if (sel && (sel.w < 8 || sel.h < 8)) setSel(null); // 误触取消
  }

  /** 读字预填：仅 UI + 复用既有 open-live-with-quote（把提示作为引用卡带入实况窗 composer）。
   *  截图附件已由 SHOT_READY 流程自动挂入 composer；读字由视觉模型完成（本机无 OCR 引擎），
   *  故仅做最佳努力、绝不崩溃。 */
  function prefillReadText() {
    try {
      window.aibar.window.command({
        cmd: 'open-live-with-quote',
        quote: { text: PREFILL_PROMPT, sourceApp: 'screenshot', via: 'selection' },
      });
    } catch {
      /* 预填不可用：仅截图，不预填 */
    }
  }

  async function ask() {
    if (!sel) return;
    const rect: Rect = { x: sel.x, y: sel.y, width: sel.w, height: sel.h };
    // V1.3：先播「咔嚓收缩」再截图，让选区像被球吞进去
    setSnap(true);
    await new Promise((r) => setTimeout(r, 260));
    try {
      await window.aibar.capture.screenshot(displayIdRef.current, rect);
      if (ocrEnabled && ocrOn) prefillReadText();
    } catch (err) {
      /**
       * V1.0.0-alpha 审查查出的**阻塞缺陷**：这里原来是空 catch，注释写「蒙层已收起，无需处理」——
       * 但主进程只在 capture **成功**后才 cancelScreenshot，失败时蒙层根本没关。
       *
       * 于是「截图失败」的实际表现是：点「提问」什么都不发生、蒙层留在屏上、零提示，
       * 只能按 Esc 退出。配上纯色启发式误判（白底 PPT 页被判「受保护」），
       * 老师会以为这个功能坏了。
       *
       * 现在：把真实原因说出来，并主动收掉蒙层（不留一个死界面）。
       */
      toast('error', '截图失败', err instanceof Error ? err.message : '无法截取这块屏幕，请重试');
      window.aibar.window.command({ cmd: 'cancel-screenshot' });
    }
  }
  async function whole() {
    try {
      await window.aibar.capture.screenshot(displayIdRef.current, null);
      if (ocrEnabled && ocrOn) prefillReadText();
    } catch (err) {
      toast('error', '截图失败', err instanceof Error ? err.message : '无法截取这块屏幕，请重试');
      window.aibar.window.command({ cmd: 'cancel-screenshot' });
    }
  }
  function cancel() {
    window.aibar.window.command({ cmd: 'cancel-screenshot' });
  }

  return (
    <div
      className="ss-overlay"
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
      onContextMenu={(e) => e.preventDefault()}
      style={{ cursor: 'crosshair' }}
    >
      {sel && (
        <div
          className={`ss-region ${snap ? 'ss-snap' : ''}`}
          style={{ left: sel.x - bounds.x, top: sel.y - bounds.y, width: sel.w, height: sel.h }}
        >
          {/* V1.3 框选是活的：内部极淡扫描线 */}
          <span className="ss-scanline" aria-hidden />
          <span className="ss-size">{Math.round(sel.w)} × {Math.round(sel.h)}</span>
        </div>
      )}
      {sel && sel.w >= 8 && sel.h >= 8 && (
        <div
          className="ss-toolbar"
          style={{ left: sel.x - bounds.x + 8, top: sel.y - bounds.y + sel.h + 8 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button className="ss-btn" onClick={whole}>
            <IconScreenshot size={14} /> 整屏
          </button>
          {ocrEnabled && (
            <button
              className={`ss-btn ${ocrOn ? 'ss-on' : ''}`}
              title="开启后，截图会预填「请识别图中文字」，由配置的视觉模型读图（不是本机离线识别）"
              onClick={() => setOcrOn((v) => !v)}
            >
              读字
            </button>
          )}
          <button className="ss-btn" onClick={cancel}>
            <IconClose size={14} /> 取消
          </button>
          <button className="ss-btn ss-primary" onClick={ask}>
            提问
          </button>
        </div>
      )}
      <div className="ss-hint">拖拽框选区域，或点「整屏」；Esc 取消</div>
    </div>
  );
}
