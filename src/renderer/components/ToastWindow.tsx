/**
 * ToastWindow.tsx（V1.6 统一通知浮层）：所有后台任务的状态/错误/成功反馈唯一出口。
 *
 * 为什么是独立常驻窗：球窗仅 96×96 透明会被裁切，实况/设置窗又不一定开着——
 * 此前视频识别报错、备份失败、各类导出/听声静默失败「明明发生了却用户看不到」，根因就是缺这个层。
 *
 * 职责：
 * - 订阅 TOAST_SHOW（任意窗口调用 window.aibar.app.toast 经主进程广播而来）渲染单条通知；
 * - 订阅 BACKUP_STATUS，把此前「无消费者」的静默事件转成可见通知；
 * - 按内容高度回报主进程 resize-toast，让透明窗刚好包住列表、不拦截点击；列表清空则 hide-toast。
 *
 * 纪律：颜色/圆角/阴影/字号全部引用 styles.css 的 token，不硬编码。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { IPC, type ToastPayload } from '../../shared/types';
import './ToastWindow.css';

const KIND_ICON: Record<ToastPayload['kind'], string> = {
  success: '✓',
  info: 'i',
  warn: '!',
  error: '✕',
};

/** 各类型默认自动消失毫秒数；传 0 表示常驻直到手动关 */
const DEFAULT_DURATION: Record<ToastPayload['kind'], number> = {
  success: 4000,
  info: 4000,
  warn: 5000,
  error: 6000,
};

/** 同屏最多保留条数，超出丢弃最旧，避免浮层越堆越高 */
const MAX_TOASTS = 5;

function uid(): string {
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

type BackupStatus = {
  phase: 'idle' | 'running' | 'ok' | 'error';
  message?: string;
  path?: string;
  ts: number;
  auto?: boolean;
};

export function ToastWindow(): JSX.Element {
  const [toasts, setToasts] = useState<ToastPayload[]>([]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const timers = useRef<Map<string, number>>(new Map());

  const dismiss = (id: string): void => {
    const handle = timers.current.get(id);
    if (handle) {
      clearTimeout(handle);
      timers.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const addToast = (p: ToastPayload): void => {
    const payload: ToastPayload = { ...p, id: p.id || uid() };
    /**
     * Vbeta-fix4：同 id 覆盖前必须先撤掉旧条的定时器。
     * 否则「带倒计时的条」被换成「常驻条」后，旧定时器到点仍会 dismiss 同一个 id，
     * 把新的常驻条（生成中 / 已取消）悄悄删掉 —— 表现就是「窗口都消失了」。
     */
    const old = timers.current.get(payload.id);
    if (old) {
      clearTimeout(old);
      timers.current.delete(payload.id);
    }
    setToasts((prev) => {
      // 同 id 去重（同一事件重复广播不会叠出两条）
      const filtered = prev.filter((t) => t.id !== payload.id);
      return [...filtered, payload].slice(-MAX_TOASTS);
    });
    const dur = payload.durationMs ?? DEFAULT_DURATION[payload.kind];
    if (dur && dur > 0) {
      const handle = window.setTimeout(() => dismiss(payload.id), dur);
      timers.current.set(payload.id, handle);
    }
  };

  // 统一通知投递（主进程经 TOAST_SHOW 广播到全部窗口，本窗是唯一消费者）
  useEffect(() => {
    const off = window.aibar.window.on(IPC.TOAST_SHOW, (p: ToastPayload) => {
      if (!p || !p.message) return;
      addToast(p);
    });
    return off;
  }, []);

  /**
   * 备份状态：手动成功给确认；任何失败必现；自动成功静默（后台定时备份不打扰用户）。
   * 之前备份状态只在「设置窗开着」时才有反馈，现在任何窗口下失败都看得见。
   */
  useEffect(() => {
    const off = window.aibar.app.onBackupStatus((p: BackupStatus) => {
      if (p.phase === 'error') {
        addToast({ id: `bk-${p.ts}`, kind: 'error', title: '备份失败', message: p.message ?? '未知错误' });
      } else if (p.phase === 'ok' && !p.auto) {
        addToast({
          id: `bk-${p.ts}`,
          kind: 'success',
          title: '备份成功',
          message: p.path ? `已保存：${p.path}` : '已保存备份',
        });
      }
    });
    return off;
  }, []);

  // 内容高度变化时回报主进程，把透明窗裁剪到刚好包住列表，避免空白区拦截点击；清空则隐藏窗
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const h = el.scrollHeight;
    void window.aibar.window.command({ cmd: 'resize-toast', height: h });
    if (toasts.length === 0) {
      void window.aibar.window.command({ cmd: 'hide-toast' });
    }
  }, [toasts]);

  return (
    <div className="toast-layer">
      <div className="toast-list" ref={listRef}>
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>
            <span className="toast-icon">{KIND_ICON[t.kind]}</span>
            <div className="toast-body">
              {t.title ? <div className="toast-title">{t.title}</div> : null}
              <div className="toast-msg">{t.message}</div>
              {t.action ? (
                <button
                  className="toast-action"
                  onClick={() => {
                    void window.aibar.window.command(t.action!.cmd);
                    dismiss(t.id);
                  }}
                >
                  {t.action.label}
                </button>
              ) : null}
            </div>
            <button className="toast-close" title="关闭" onClick={() => dismiss(t.id)}>
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
