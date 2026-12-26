/**
 * SummaryWindow.tsx —— N13 摘要浮窗（独立窗口，不是实况窗）。
 *
 * ## 它是什么
 *
 * 球旁边冒出来的一张小卡：**有内容才出现**，4 秒后自己收起，不抢焦点。
 * 用途是回答老师最关心的三个问题：改了什么、没改为什么、要不要看一眼明细。
 *
 * ## 为什么它自己不上报尺寸（而是用 ResizeObserver 上报高度）
 *
 * 摘要行数不固定（1–3 条 + 可选推荐 + 可选脚注）。主进程只能估算，
 * 估小了会裁字、估大了会留一大片空白——两种都很显眼。
 * 所以渲染层测出真实高度回报，主进程只负责按这个高度重排窗口。
 * 回报要**防抖**：内容变化会连续触发几次，每次都 setBounds 会让窗口抖。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SummaryPayload } from '../../shared/types';
import './SummaryWindow.css';

const AUTO_HIDE_FALLBACK = 4000;

export function SummaryWindow(): JSX.Element {
  const [payload, setPayload] = useState<SummaryPayload | null>(null);
  const [shown, setShown] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  /** 上报真实高度（防抖 60ms，避免连续 setBounds 抖动） */
  const reportHeight = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    const h = Math.ceil(el.getBoundingClientRect().height);
    if (h <= 0) return;
    const api = window.aibar?.summary;
    if (!api?.resize) return;
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      void api.resize(h);
    }, 60);
  }, []);

  // 订阅内容（主进程经 SUMMARY_SHOW 投递）
  useEffect(() => {
    const api = window.aibar?.summary;
    if (!api || typeof api.onShow !== 'function') return;
    const off = api.onShow((p: SummaryPayload) => {
      if (!p || !Array.isArray(p.lines) || p.lines.length === 0) return;
      setPayload(p);
      // 进场动画下一帧再打开，避免与窗口 show 同帧导致"闪一下"
      requestAnimationFrame(() => setShown(true));
    });
    return off;
  }, []);

  // 内容变化后重测高度
  useEffect(() => {
    if (!payload) return;
    const raf = requestAnimationFrame(reportHeight);
    return () => cancelAnimationFrame(raf);
  }, [payload, reportHeight]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => reportHeight());
    ro.observe(el);
    return () => ro.disconnect();
  }, [reportHeight]);

  // 清理计时器
  useEffect(
    () => () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    },
    [],
  );

  const act = useCallback((action: 'detail' | 'undo' | 'dismiss') => {
    setShown(false);
    const api = window.aibar?.summary;
    if (api?.action) void api.action(action);
  }, []);

  if (!payload) return <></>;

  const autoHide = typeof payload.autoHideMs === 'number' ? payload.autoHideMs : AUTO_HIDE_FALLBACK;
  const lines = payload.lines.slice(0, 3);

  return (
    <div
      className="sm-root"
      data-shown={shown ? 'true' : 'false'}
      ref={rootRef}
      role="status"
      aria-live="polite"
    >
      <div className="sm-head">
        <span className="sm-title">{payload.title}</span>
        <button
          type="button"
          className="sm-close"
          title={autoHide > 0 ? `知道了（${Math.round(autoHide / 1000)} 秒后自动收起）` : '知道了'}
          onClick={() => act('dismiss')}
        >
          ×
        </button>
      </div>

      <ul className="sm-lines">
        {lines.map((line, i) => (
          <li key={`${i}-${line.slice(0, 8)}`}>{line}</li>
        ))}
      </ul>

      {payload.recommendation ? <p className="sm-reco">{payload.recommendation}</p> : null}

      <div className="sm-actions">
        <button type="button" className="sm-btn sm-btn-ghost" onClick={() => act('detail')}>
          看明细
        </button>
        {payload.undoable ? (
          <button type="button" className="sm-btn sm-btn-ghost" onClick={() => act('undo')}>
            撤销这次
          </button>
        ) : null}
        <button type="button" className="sm-btn sm-btn-primary" onClick={() => act('dismiss')}>
          知道了
        </button>
      </div>

      <div className="sm-foot">
        {payload.footnote ? <span>{payload.footnote}</span> : null}
        <span className="sm-privacy">只在本机生成，不上传屏幕内容</span>
      </div>
    </div>
  );
}

export default SummaryWindow;
