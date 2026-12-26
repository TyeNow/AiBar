/**
 * ReadLaterPanel.tsx（V1.3 稍后处理堆）：上课来不及看的回答先丢进来，下课一起消化。
 * 复用 TeachingPanel 的 tp-* 样式类（同一套视觉语言），不另起一套 CSS。
 */
import { useSessionStore } from '../stores/session-store';
import { IconClose } from '../components/Icons';
import type { CSSProperties } from 'react';

const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties;

export function ReadLaterPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const items = useSessionStore((s) => s.readLater);
  const remove = useSessionStore((s) => s.removeReadLater);
  const clear = useSessionStore((s) => s.clearReadLater);
  const setInput = useSessionStore((s) => s.setInput);

  return (
    <section className="tp-root" style={noDrag}>
      <header className="tp-head">
        <span className="tp-title">待读堆</span>
        <span className="tp-note" style={{ flex: 1 }}>
          {items.length > 0 ? `${items.length} 条待消化` : '空'}
        </span>
        <button className="tp-x" title="关闭" onClick={onClose}>
          <IconClose size={14} />
        </button>
      </header>
      <div className="tp-body">
        <div className="tp-pane">
          {items.length === 0 ? (
            <p className="tp-empty">
              还没有待读内容。在 AI 回答的操作栏点「稍后读」，就能先存着，下课一起看。
            </p>
          ) : (
            <ul className="tp-qlist">
              {items.map((it) => (
                <li key={it.id} className="tp-q">
                  <button
                    className="tp-card-btn"
                    title="点此送回输入框接着问"
                    onClick={() => {
                      setInput(it.text ?? it.title);
                      onClose();
                    }}
                  >
                    <span className="tp-card-title">{it.title}</span>
                    {it.text && it.text !== it.title && <span className="tp-card-meta">{it.text.slice(0, 60)}</span>}
                  </button>
                  <button className="tp-mini" title="移除" onClick={() => remove(it.id)}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="tp-actions">
            <button className="tp-btn tp-btn-ghost" disabled={items.length === 0} onClick={clear}>
              全部清空
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
