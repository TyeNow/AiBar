/**
 * TimelinePanel.tsx（V1.3 提问时间轴）：把历史会话可视化成一条线，
 * 一眼看到自己这周在钻研什么——成就感即留存。
 *
 * 只读 session-store 的 list（SessionSummary），不改任何数据。
 */
import { useMemo, type CSSProperties } from 'react';
import { useSessionStore } from '../stores/session-store';
import { IconClose } from '../components/Icons';

const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties;

interface DayBucket {
  key: string;
  label: string;
  count: number;
  titles: string[];
}

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dayLabel(key: string): string {
  const today = dayKey(Date.now());
  const y = dayKey(Date.now() - 86_400_000);
  if (key === today) return '今天';
  if (key === y) return '昨天';
  const [, m, d] = key.split('-');
  return `${Number(m)}/${Number(d)}`;
}

export function TimelinePanel({ onClose }: { onClose: () => void }): JSX.Element {
  const list = useSessionStore((s) => s.list);

  /** 最近 14 天按天聚合：当天会话数 + 代表标题 */
  const days = useMemo<DayBucket[]>(() => {
    const map = new Map<string, DayBucket>();
    for (const s of list) {
      const k = dayKey(s.updatedAt);
      const b = map.get(k) ?? { key: k, label: dayLabel(k), count: 0, titles: [] };
      b.count += 1;
      if (b.titles.length < 3 && s.title) b.titles.push(s.title);
      map.set(k, b);
    }
    // 补全最近 14 天的空白天，让轴线连续（空档也是信息）
    const out: DayBucket[] = [];
    for (let i = 13; i >= 0; i--) {
      const k = dayKey(Date.now() - i * 86_400_000);
      out.push(map.get(k) ?? { key: k, label: dayLabel(k), count: 0, titles: [] });
    }
    return out;
  }, [list]);

  const max = Math.max(1, ...days.map((d) => d.count));
  const total = list.length;
  const weekCount = list.filter((s) => s.updatedAt >= Date.now() - 7 * 86_400_000).length;

  return (
    <section className="tp-root" style={noDrag}>
      <header className="tp-head">
        <span className="tp-title">提问时间轴</span>
        <span className="tp-note" style={{ flex: 1 }}>
          共 {total} 个会话 · 近 7 天 {weekCount} 个
        </span>
        <button className="tp-x" title="关闭" onClick={onClose}>
          <IconClose size={14} />
        </button>
      </header>
      <div className="tp-body">
        <div className="tp-pane">
          <p className="tp-note">最近 14 天的钻研轨迹。柱子越高，那天问得越多。</p>

          <div className="tl-chart">
            {days.map((d) => (
              <div key={d.key} className="tl-col" title={`${d.label}：${d.count} 个会话`}>
                <div className="tl-bar-wrap">
                  <div
                    className={`tl-bar ${d.count > 0 ? 'tl-bar-on' : ''}`}
                    style={{ height: `${Math.max(3, (d.count / max) * 100)}%` }}
                  />
                </div>
                <span className="tl-day">{d.label}</span>
              </div>
            ))}
          </div>

          <div className="tl-recent">
            <div className="tl-recent-title">最近在钻研</div>
            {list.length === 0 ? (
              <p className="tp-empty">还没有会话记录。</p>
            ) : (
              <ul className="tp-qlist">
                {[...list]
                  .sort((a, b) => b.updatedAt - a.updatedAt)
                  .slice(0, 8)
                  .map((s) => (
                    <li key={s.id} className="tp-q">
                      <span className="tp-q-text">{s.title || '未命名会话'}</span>
                      <span className="tp-card-meta">{s.messageCount} 条</span>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
