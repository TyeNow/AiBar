/**
 * ConfirmModal（V1.8.7）：设置页内共用的最小模态弹窗。
 *
 * 为什么不用 window.confirm：
 * 需求要求「弹窗要挡住操作，老师必须看到」且要能放多行说明 + 分条下一步，
 * window.confirm 只能塞一行字符串，也带不上设置页的视觉口径。
 *
 * 纪律：
 * - 颜色 / 圆角 / 阴影 / 字号 / 时长全部引用 styles/tokens.css 的令牌，
 *   本组件不写任何字面色值（见 ConfirmModal.css）；
 * - 类名一律 cfm- 前缀，避免与已有组件样式互相影响；
 * - 只负责「怎么画」，是否要弹由 features/classisland/logic.ts 的纯函数决定。
 */
import { useEffect, useRef, type ReactNode } from 'react';
import './ConfirmModal.css';

export interface ConfirmModalProps {
  /** 是否显示；false 时组件返回 null，不挂载任何 DOM */
  open: boolean;
  /** 标题 */
  title: string;
  /** 正文（说明 + 下一步） */
  children?: ReactNode;
  /** 底部按钮文案，默认「知道了」 */
  confirmText?: string;
  /** 强调色：warn=提醒（默认，用于「没检测到」），danger=严重 */
  tone?: 'warn' | 'danger';
  /** 点按钮或按 Esc 时回调 */
  onClose: () => void;
}

/**
 * 最小模态：半透明遮罩 + 居中卡片 + 单按钮。
 *
 * 刻意**不支持点遮罩关闭**：这个弹窗的意义就是让老师看见「主动模式为什么没反应」，
 * 随手一点就关掉等于没弹。关闭只有两条路：按钮、Esc。
 */
export function ConfirmModal({
  open,
  title,
  children,
  confirmText = '知道了',
  tone = 'warn',
  onClose,
}: ConfirmModalProps): JSX.Element | null {
  const btnRef = useRef<HTMLButtonElement | null>(null);

  // 打开时把焦点送到按钮上（键盘用户按回车即可关闭），并挂 Esc 关闭。
  useEffect(() => {
    if (!open) return;
    btnRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="cfm-overlay" role="presentation">
      <div
        className="cfm-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cfm-modal-title"
        data-tone={tone}
      >
        <h2 className="cfm-title" id="cfm-modal-title">
          {title}
        </h2>
        <div className="cfm-body">{children}</div>
        <div className="cfm-foot">
          <button type="button" className="cfm-btn" ref={btnRef} onClick={onClose}>
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
