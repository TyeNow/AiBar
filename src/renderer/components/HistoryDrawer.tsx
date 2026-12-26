/**
 * HistoryDrawer.tsx（F5）：历史会话抽屉。搜索 / 新建 / 置顶分组 / 删除（5s 撤销）
 * + 「最近删除」分区（本轮新增：删除可恢复，保留 30 天）。
 * 挂载于实况窗内，绝对定位从左侧滑入；点击遮罩或关闭按钮收起。
 *
 * 本轮的数据安全改动：
 * ① 删除不再是「一去不回」——主进程 removeSession 会**先把会话写进回收站**再删列表记录，
 *    所以这里删错了还有 30 天可捞；5s 撤销条照旧保留（它是更快的路径）。
 * ② 抽屉底部新增可折叠的「最近删除」：每行可「恢复」或「彻底删除」。
 * ③ 打开抽屉时读一次列表，主进程会顺带把超过 30 天的记录清掉。
 *
 * 界面文案（删除多久、还剩几天、确认语）全部来自 features/history/logic.ts 的纯函数，
 * 由 tests/ui-history-recycle.test.mjs 逐条钉死——这些字错一个都不报错，只会让人理解错。
 */
import { useEffect, useRef, useState } from 'react';
import type { SessionSummary, SessionExportFormat } from '../../shared/types';
import { useSessionStore } from '../stores/session-store';
import { IconSearch, IconNew, IconPin, IconTrash, IconUndo, IconClose, IconQuote, IconDownload } from './Icons';
import {
  isExpiringSoon,
  purgeConfirmText,
  purgedText,
  recycleEmptyText,
  recycleErrorText,
  recycleHintText,
  recycleRowMeta,
  recycleSectionTitle,
  recycleUnavailableText,
  restoredText,
  visibleRecycle,
} from '../features/history/logic';
import './HistoryDrawer.css';

/** @history 引用截取长度，超过则截断并补省略号，保证引用卡紧凑 */
const QUOTE_EXCERPT_MAX = 100;

/** 删除后撤销条的存活时间（与主进程 StoreService 的墓碑 5s 对齐） */
const UNDO_WINDOW_MS = 5000;

export function HistoryDrawer({ onClose }: { onClose: () => void }): JSX.Element {
  const list = useSessionStore((s) => s.list);
  const activeId = useSessionStore((s) => s.activeId);
  const selectSession = useSessionStore((s) => s.selectSession);
  const newSession = useSessionStore((s) => s.newSession);
  const removeSession = useSessionStore((s) => s.removeSession);
  const restoreSession = useSessionStore((s) => s.restoreSession);
  const togglePin = useSessionStore((s) => s.togglePin);
  const loadRecycle = useSessionStore((s) => s.loadRecycle);
  const restoreRecycled = useSessionStore((s) => s.restoreRecycled);
  const purgeRecycled = useSessionStore((s) => s.purgeRecycled);
  const recycle = useSessionStore((s) => s.recycle);
  const recycleStatus = useSessionStore((s) => s.recycleStatus);
  const recycleMessage = useSessionStore((s) => s.recycleMessage);
  const [q, setQ] = useState('');
  const [restorable, setRestorable] = useState<{ id: string; title: string } | null>(null);
  /** 「最近删除」默认收起：标题上带条数，需要时才展开，避免把会话列表挤没 */
  const [recycleOpen, setRecycleOpen] = useState(false);
  /**
   * 搜索结果：null 表示「未搜索，使用完整列表」。
   * 非空查询走 window.aibar.sessions.search（主进程全文检索），
   * 空查询回落到 store 中的完整 list，从而保留既有分组与顺序。
   */
  const [results, setResults] = useState<SessionSummary[] | null>(null);
  const latestQ = useRef('');

  // 打开抽屉时读一次「最近删除」（主进程顺带按 30 天保留期清理一次）
  useEffect(() => {
    void loadRecycle();
  }, [loadRecycle]);

  // 防抖 ~200ms，避免每次按键都打 IPC；用 latestQ 防御竞态（旧请求晚回）；
  // 用 alive 防御抽屉卸载后的 setState（timeout 已触发但 search 异步未回的情况）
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

  const filtered = results === null ? list : results;

  const pinned = filtered.filter((s) => s.pinned);
  const others = filtered.filter((s) => !s.pinned);

  /** 当前时刻：列表里的「几天前删除 / 还有几天清理」都按它算 */
  const now = Date.now();
  const recycleItems = visibleRecycle(recycle, now);

  /**
   * 删除：主进程会先落回收站再删列表记录。落盘失败时 `removeSession` 返回 false
   * 且已经用 toast 说明了原因（宁可本次删除失败，也不能出现「列表没了、回收站也没有」的中间态），
   * 这种情况下**不能**显示「已删除」的撤销条——那会骗用户以为删掉了。
   */
  async function onDelete(s: SessionSummary): Promise<void> {
    const ok = await removeSession(s.id);
    if (!ok) return;
    setRestorable({ id: s.id, title: s.title });
    window.setTimeout(() => {
      setRestorable((cur) => (cur && cur.id === s.id ? null : cur));
    }, UNDO_WINDOW_MS);
    // 回收站多了一条：刷新计数，让「最近删除（n）」立刻反映出来
    void loadRecycle();
  }
  function onUndo(): void {
    if (restorable) void restoreSession(restorable.id);
    setRestorable(null);
  }

  /** 从「最近删除」恢复：走既有 restore 通道（主进程已支持从回收站读回） */
  async function onRestoreRecycled(id: string, title: string): Promise<void> {
    try {
      await restoreRecycled(id);
      void window.aibar.app.toast({
        id: 'recycle-restore',
        kind: 'success',
        title: '已恢复',
        message: restoredText(title),
      });
    } catch (err) {
      void window.aibar.app.toast({
        id: 'recycle-restore-failed',
        kind: 'error',
        title: '恢复失败',
        message: err instanceof Error && err.message ? err.message : '这条会话已无法恢复',
      });
      // 恢复不了（文件被清掉/读不懂）就把界面上的死行去掉，别让用户反复点
      void loadRecycle();
    }
  }

  /** 彻底删除：二次确认后调主进程删文件；不可撤销 */
  async function onPurgeRecycled(id: string, title: string): Promise<void> {
    if (!window.confirm(purgeConfirmText(title))) return;
    try {
      await purgeRecycled(id);
      void window.aibar.app.toast({
        id: 'recycle-purge',
        kind: 'success',
        title: '已彻底删除',
        message: purgedText(title),
      });
    } catch (err) {
      void window.aibar.app.toast({
        id: 'recycle-purge-failed',
        kind: 'error',
        title: '彻底删除失败',
        message: err instanceof Error && err.message ? err.message : '未能删除这条回收站记录',
      });
    }
  }

  function fmt(ts: number): string {
    const d = new Date(ts);
    const today = new Date();
    if (d.toDateString() === today.toDateString()) {
      return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
  }
  function onSelect(id: string) {
    void selectSession(id);
    onClose();
  }

  /**
   * @history 注入：把历史会话作为引用卡送入 composer（共享契约 setQuote）。
   * 引用文本取会话首条用户消息，缺失则回退到标题；超长截断保证卡片紧凑。
   */
  async function onInject(s: SessionSummary) {
    const full = await window.aibar.sessions.get(s.id);
    const firstUser = full?.messages.find((m) => m.role === 'user');
    const raw = (firstUser?.content ?? '').trim() || s.title;
    const excerpt = raw.length > QUOTE_EXCERPT_MAX ? `${raw.slice(0, QUOTE_EXCERPT_MAX)}…` : raw;
    const text = `@历史会话《${s.title}》\n${excerpt}\n——`;
    useSessionStore.getState().setQuote({
      text,
      sourceApp: 'history',
      via: 'session',
    });
    onClose();
  }

  return (
    <div className="hist-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="hist-drawer">
        <div className="hist-head">
          <span className="hist-title">历史会话</span>
          <div className="hist-head-actions">
            <button className="tb-btn" title="新建会话" onClick={() => void newSession()}>
              <IconNew size={16} />
            </button>
            <button className="tb-btn" title="关闭" onClick={onClose}>
              <IconClose size={16} />
            </button>
          </div>
        </div>
        <div className="hist-search">
          <IconSearch size={14} />
          <input className="hist-search-input" placeholder="搜索会话" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="hist-list">
          {pinned.length > 0 && <div className="hist-group">置顶</div>}
          {pinned.map((s) => (
            <HistRow
              key={s.id}
              s={s}
              active={s.id === activeId}
              onSelect={() => onSelect(s.id)}
              onInject={() => void onInject(s)}
              onDelete={() => void onDelete(s)}
              onPin={() => void togglePin(s.id)}
              fmt={fmt}
            />
          ))}
          {others.length > 0 && <div className="hist-group">{pinned.length > 0 ? '其他' : '会话'}</div>}
          {others.map((s) => (
            <HistRow
              key={s.id}
              s={s}
              active={s.id === activeId}
              onSelect={() => onSelect(s.id)}
              onInject={() => void onInject(s)}
              onDelete={() => void onDelete(s)}
              onPin={() => void togglePin(s.id)}
              fmt={fmt}
            />
          ))}
          {filtered.length === 0 && <div className="hist-empty">没有匹配的会话</div>}
        </div>

        {/* 最近删除（本轮新增）：删掉的会话在这里留 30 天，可恢复、可彻底删除 */}
        <div className="hist-recycle">
          <button
            type="button"
            className="hist-recycle-head"
            onClick={() => setRecycleOpen((o) => !o)}
            aria-expanded={recycleOpen}
            title={recycleOpen ? '收起最近删除' : '展开最近删除'}
          >
            <span className={`hist-caret ${recycleOpen ? 'hist-caret-on' : ''}`} aria-hidden>
              ▸
            </span>
            <span className="hist-recycle-title">{recycleSectionTitle(recycleItems.length)}</span>
            {recycleItems.length > 0 && (
              <span className="hist-recycle-hint">{recycleHintText(recycleItems, now)}</span>
            )}
          </button>
          {recycleOpen && (
            <div className="hist-recycle-body">
              {recycleStatus === 'unavailable' && (
                <div className="hist-recycle-note">{recycleUnavailableText()}</div>
              )}
              {recycleStatus === 'error' && (
                <div className="hist-recycle-note hist-recycle-note-error">
                  {recycleMessage ?? recycleErrorText('')}
                </div>
              )}
              {(recycleStatus === 'ok' || recycleStatus === 'idle' || recycleStatus === 'loading') &&
                recycleItems.length === 0 && (
                  <div className="hist-recycle-note">
                    {recycleStatus === 'loading' ? '正在读取…' : recycleEmptyText()}
                  </div>
                )}
              {recycleItems.map((item) => (
                <div
                  key={item.id}
                  className={`hist-recycle-row ${isExpiringSoon(item, now) ? 'hist-recycle-row-soon' : ''}`}
                >
                  <div className="hist-row-main">
                    <div className="hist-row-title">{item.title}</div>
                    <div className="hist-row-meta">{recycleRowMeta(item, now)}</div>
                  </div>
                  <div className="hist-row-actions">
                    <button
                      className="row-btn"
                      title="恢复这条会话"
                      onClick={() => void onRestoreRecycled(item.id, item.title)}
                    >
                      <IconUndo size={14} />
                    </button>
                    <button
                      className="row-btn row-danger"
                      title="彻底删除（不可恢复）"
                      onClick={() => void onPurgeRecycled(item.id, item.title)}
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {restorable && (
          <div className="hist-undo">
            <span>已删除「{restorable.title}」</span>
            <button className="link" onClick={onUndo}>
              <IconUndo size={13} /> 撤销
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function HistRow({
  s,
  active,
  onSelect,
  onInject,
  onDelete,
  onPin,
  fmt,
}: {
  s: SessionSummary;
  active: boolean;
  onSelect: () => void;
  onInject: () => void;
  onDelete: () => void;
  onPin: () => void;
  fmt: (ts: number) => string;
}): JSX.Element {
  const [exportOpen, setExportOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // 点击导出菜单外任意处即收起
  useEffect(() => {
    if (!exportOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setExportOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [exportOpen]);

  async function onExport(fmt: SessionExportFormat) {
    setExportOpen(false);
    try {
      // 主进程三条分支（md / pdf / docx）统一返回落盘路径；用户取消时为 null。
      // 修复前 md 分支的真实返回值被类型层抹成 undefined，用户不知道文件存到哪了。
      const filePath = await window.aibar.app.exportSession(s.id, fmt);
      if (filePath) {
        void window.aibar.app.toast({
          id: 'export-session-history',
          kind: 'success',
          title: '已导出会话',
          message: filePath,
        });
      }
    } catch (err) {
      void window.aibar.app.toast({
        id: 'export-fail-history',
        kind: 'error',
        title: '导出失败',
        message: err instanceof Error ? err.message : '会话导出失败',
      });
    }
  }

  return (
    <div className={`hist-row ${active ? 'hist-row-active' : ''}`} onMouseDown={onSelect}>
      <div className="hist-row-main">
        <div className="hist-row-title">{s.title}</div>
        <div className="hist-row-meta">
          {fmt(s.updatedAt)} · {s.messageCount} 条
        </div>
      </div>
      <div className="hist-row-actions" onMouseDown={(e) => e.stopPropagation()}>
        <button
          className="row-btn"
          title="引用到输入框"
          onMouseDown={(e) => {
            e.stopPropagation();
            onInject();
          }}
        >
          <IconQuote size={14} />
        </button>
        <button
          className={`row-btn ${s.pinned ? 'row-on' : ''}`}
          title={s.pinned ? '取消置顶' : '置顶'}
          onMouseDown={(e) => {
            e.stopPropagation();
            onPin();
          }}
        >
          <IconPin size={14} />
        </button>
        <button
          className="row-btn row-danger"
          title="删除（可在「最近删除」里找回 30 天）"
          onMouseDown={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          <IconTrash size={14} />
        </button>
        <div style={{ position: 'relative' }} ref={menuRef} onMouseDown={(e) => e.stopPropagation()}>
          <button
            className="row-btn"
            title="导出会话"
            onMouseDown={(e) => {
              e.stopPropagation();
              setExportOpen((o) => !o);
            }}
          >
            <IconDownload size={14} />
          </button>
          {exportOpen && (
            <div
              style={{
                position: 'absolute',
                right: 0,
                top: '100%',
                marginTop: 6,
                minWidth: 124,
                background: '#fff',
                border: '1px solid rgba(0,0,0,.1)',
                borderRadius: 8,
                boxShadow: '0 6px 20px rgba(0,0,0,.15)',
                padding: 4,
                zIndex: 30,
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {(['md', 'pdf', 'docx'] as const).map((f) => (
                <button
                  key={f}
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    border: 'none',
                    background: 'transparent',
                    padding: '7px 10px',
                    borderRadius: 6,
                    cursor: 'pointer',
                    fontSize: 13,
                    color: '#222',
                    whiteSpace: 'nowrap',
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => void onExport(f)}
                >
                  {f === 'md' ? 'Markdown (.md)' : f === 'pdf' ? 'PDF (.pdf)' : 'Word (.docx)'}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
