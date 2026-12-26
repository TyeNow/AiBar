/**
 * BackupPanel.tsx（V1.7 自动备份）
 *
 * 立场：备份不是黑盒。「能回滚」才是备份的意义——所以这里做一条看得见的时间轴，
 * 每个节点能点开、能看到这一份里装了什么、能一键回到那个版本。
 * 另外两件教师在乎的事：空闲才备份（绝不打断工作流）、分内容勾选（有人只想备份提示词）。
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { BackupContentKey, BackupEntry, Settings } from '../../shared/types';
import './BackupPanel.css';

const CONTENT_OPTIONS: Array<{ key: BackupContentKey; label: string; hint: string }> = [
  { key: 'sessions', label: '会话', hint: '全部对话与引用' },
  { key: 'prompts', label: '提示词', hint: '反复调出来的资产' },
  { key: 'settings', label: '设置', hint: '模型、外观、快捷键' },
  { key: 'notes', label: '便签', hint: '钉在桌面上的那些' },
];

const CONTENT_LABEL: Record<BackupContentKey, string> = {
  sessions: '会话',
  prompts: '提示词',
  settings: '设置',
  notes: '便签',
};

function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtFullTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 元信息读不懂 / 声明为空时的中性灰 chip。
 * 一律灰色、绝不用红：这是「这份文件没说自己装了什么」，不是「这份备份坏了」——
 * 两者处置完全不同（前者以文件内容为准，后者才需要告警）。
 * 样式走令牌而非新 CSS 类：本轮不改动任何 css 文件（tokens 组正在并行改样式层）。
 */
const MUTED_CHIP: CSSProperties = {
  display: 'inline-block',
  padding: '2px 8px',
  borderRadius: 'var(--r-chip)',
  border: '1px solid var(--hairline-strong)',
  background: 'var(--surface-2)',
  color: 'var(--text-3)',
  fontSize: '11px',
  lineHeight: '1.4',
  whiteSpace: 'normal',
};

/**
 * 这份备份的元信息是否可信（V1.8 T05b）。
 * 老版本主进程不产出 metaOk，缺失按**不可读**处理——宁可少说，绝不能替它说它有。
 */
function isMetaOk(entry: BackupEntry): boolean {
  return entry.metaOk === true;
}

function fmtSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function BackupPanel({
  s,
  set,
  backupStatus,
}: {
  s: Settings;
  /**
   * R16：设置页改成 draft / committed 双状态后，面板里的两个开关也走草稿
   * （与其它分组同一套语义：点了先改草稿，点「应用」才落盘，点「取消」整体丢弃）。
   * 以前这里直接 `window.aibar.settings.set(...)`，会绕开草稿——老师点了「取消」
   * 却发现备份内容已经被改掉，那种"取消不取消"的错觉比不做取消还糟。
   */
  set: (p: Partial<Settings>) => Promise<void>;
  backupStatus: {
    phase: 'idle' | 'running' | 'ok' | 'error';
    message?: string;
    path?: string;
    ts: number;
    auto?: boolean;
  } | null;
}): JSX.Element {
  const [entries, setEntries] = useState<BackupEntry[]>([]);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [contents, setContents] = useState<BackupContentKey[]>(
    Array.isArray(s.backupContent) && s.backupContent.length > 0
      ? s.backupContent
      : ['sessions', 'prompts', 'settings', 'notes'],
  );
  const [idleOnly, setIdleOnly] = useState(s.backupIdleOnly !== false);

  const load = useCallback(async () => {
    try {
      setEntries(await window.aibar.backup.list());
    } catch {
      setEntries([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 自动备份成功/失败后刷新时间轴（订阅挂在面板上，切走再回来也是最新的）
  useEffect(() => {
    const off = window.aibar.app.onBackupStatus(() => {
      void load();
    });
    return () => off();
  }, [load]);

  const openEntry = useMemo(
    () => entries.find((e) => e.file === openFile) ?? null,
    [entries, openFile],
  );

  const toggleContent = async (key: BackupContentKey): Promise<void> => {
    const next = contents.includes(key)
      ? contents.filter((c) => c !== key)
      : [...contents, key];
    // 至少留一类，否则备份等于没做
    if (next.length === 0) return;
    setContents(next);
    await set({ backupContent: next });
  };

  const runNow = async (): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      // 手动备份走既有导出链路（主进程弹窗选路径）；这里只负责触发与反馈
      const path = await window.aibar.app.exportBackup();
      setMessage(
        path
          ? { tone: 'ok', text: `已备份：${path.split(/[\\/]/).pop() ?? path}` }
          : { tone: 'ok', text: '已取消备份' },
      );
      await load();
    } catch (err) {
      setMessage({ tone: 'error', text: `备份失败：${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  const restore = async (file: string): Promise<void> => {
    // 回滚会整体覆盖当前数据：必须二次确认，误触代价太高
    const ok = window.confirm(
      `确定要回滚到这份备份吗？\n\n${fmtFullTime(openEntry?.ts ?? Date.now())}\n\n当前会话、提示词与设置会被这份备份覆盖。`,
    );
    if (!ok) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await window.aibar.backup.restore(file);
      setMessage({ tone: res.ok ? 'ok' : 'error', text: res.message });
      setOpenFile(null);
    } catch (err) {
      setMessage({ tone: 'error', text: `回滚失败：${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="backup-panel">
      {/* —— 分内容备份：有人只想备份提示词 —— */}
      <div className="backup-block">
        <div className="backup-block-title">备份哪些内容</div>
        <div className="backup-contents">
          {CONTENT_OPTIONS.map((o) => (
            <label key={o.key} className="backup-content-item">
              <input
                type="checkbox"
                checked={contents.includes(o.key)}
                onChange={() => void toggleContent(o.key)}
              />
              <span className="backup-content-text">
                <span className="backup-content-label">{o.label}</span>
                <span className="backup-content-hint">{o.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </div>

      {/* —— 空闲才备份 —— */}
      <label className="backup-switch">
        <span className="backup-switch-text">
          <span className="set-label">空闲时才备份</span>
          <span className="set-desc">检测到 5 分钟无操作才落盘，绝不打断工作流；忙的时候会自动延后重试</span>
        </span>
        <button
          type="button"
          className={`switch ${idleOnly ? 'switch-on' : ''}`}
          role="switch"
          aria-checked={idleOnly}
          onClick={() => {
            const next = !idleOnly;
            setIdleOnly(next);
            void set({ backupIdleOnly: next });
          }}
        >
          <span className="switch-knob" />
        </button>
      </label>

      {/* —— 时间轴（Time Machine 风格） —— */}
      <div className="backup-block">
        <div className="backup-block-head">
          <span className="backup-block-title">备份时间轴</span>
          <button type="button" className="link" disabled={busy} onClick={() => void runNow()}>
            立即备份
          </button>
        </div>

        {entries.length === 0 ? (
          <p className="settings-note">
            还没有备份。开启自动备份后，电脑空闲 5 分钟就会自动落盘，节点会出现在这条时间轴上。
          </p>
        ) : (
          <div className="backup-timeline">
            <div className="backup-track" aria-hidden />
            {entries.map((e, i) => (
              <button
                key={e.file}
                className={`backup-node ${openFile === e.file ? 'backup-node-open' : ''}`}
                style={{ left: `${entries.length > 1 ? (i / (entries.length - 1)) * 100 : 50}%` }}
                title={`${fmtFullTime(e.ts)} · ${fmtSize(e.size)}`}
                onClick={() => setOpenFile(openFile === e.file ? null : e.file)}
              >
                <span className="backup-node-dot" data-latest={i === 0} />
                <span className="backup-node-time">{fmtTime(e.ts)}</span>
              </button>
            ))}
          </div>
        )}

        {openEntry && (
          <div className="backup-detail">
            <div className="backup-detail-row">
              <span>时间</span>
              <span>{fmtFullTime(openEntry.ts)}</span>
            </div>
            <div className="backup-detail-row">
              <span>大小</span>
              <span>{fmtSize(openEntry.size)}</span>
            </div>
            {/* —— 内容 / 来源：元信息读不懂时只说「读不懂」，一个分类都不许显示 ——
                修复前：读不出元信息的备份会显示「会话 · 提示词 · 设置 · 便签」，和真正的
                全量备份长得一模一样，用户会以为回滚能救回会话。修复后这条路径消失了。 */}
            <div className="backup-detail-row">
              <span>内容</span>
              <span>
                {!isMetaOk(openEntry) ? (
                  <span style={MUTED_CHIP}>元信息不可读，回滚以文件内容为准</span>
                ) : openEntry.contents.length === 0 ? (
                  <span style={MUTED_CHIP}>空备份</span>
                ) : (
                  openEntry.contents.map((c) => CONTENT_LABEL[c]).join(' · ')
                )}
              </span>
            </div>
            {/* 自动 / 手动徽标同样依赖元信息：读不懂时不显示，而不是猜一个 */}
            {isMetaOk(openEntry) && (
              <div className="backup-detail-row">
                <span>来源</span>
                <span>{openEntry.auto ? '自动备份' : '手动备份'}</span>
              </div>
            )}
            {openEntry.summary && (
              <div className="backup-detail-row">
                <span>条数</span>
                <span>
                  {[
                    openEntry.summary.sessions != null ? `${openEntry.summary.sessions} 个会话` : '',
                    openEntry.summary.prompts != null ? `${openEntry.summary.prompts} 条提示词` : '',
                    openEntry.summary.notes != null ? `${openEntry.summary.notes} 张便签` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </span>
              </div>
            )}
            <div className="backup-detail-actions">
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => window.aibar.app.toast({
                  id: `open-backup-${Date.now()}`,
                  kind: 'info',
                  message: openEntry.path,
                })}
              >
                复制路径
              </button>
              <button
                type="button"
                className="link backup-rollback"
                disabled={busy}
                onClick={() => void restore(openEntry.file)}
              >
                回滚到这个版本
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 自动备份的结果（含明确原因）：失败不能只写「备份失败」四个字 */}
      {backupStatus && backupStatus.phase === 'running' && (
        <p className="settings-note" role="status">
          正在备份…
        </p>
      )}
      {backupStatus && backupStatus.phase === 'error' && (
        <p className="backup-msg-error" role="alert">
          备份失败：{backupStatus.message || '未知错误'}
        </p>
      )}
      {backupStatus && backupStatus.phase === 'ok' && !message && (
        <p className="backup-msg-ok" role="status">
          最近一次备份成功
        </p>
      )}

      {message && (
        <p className={message.tone === 'ok' ? 'backup-msg-ok' : 'backup-msg-error'} role="status">
          {message.text}
        </p>
      )}
    </div>
  );
}
