/**
 * TeachingPanel.tsx（V1.2 教学场景 UI）：课堂护城河的界面层。
 * 只消费 src/renderer/teaching/* 的逻辑层与 store，不重复实现算法。
 *
 * 五个页签对应五项能力：
 * - bigscreen 大屏/一体机：学生匿名提问 → 本地聚类「N 个学生卡在同一概念」→ 一键投屏
 * - minutes   课堂纪要：本节课的板书提纲 / 板书原文 / 学生提问排成时间线，一键复制 Markdown
 * - cards     讲解轨迹回放：题目→步骤→追问→结论 的讲解卡片，可导出
 * - board     板书结构化：散乱讲法 → 结构化大纲（简易导图）
 * - heat      提问热度：同一上下文反复追问 → 「这里值得再讲 2 分钟」
 *
 * 随堂测验：已下线（R02），入口与渲染分支一并移除；quiz 的数据结构仍留在 store / types 里
 * 以兼容历史数据反序列化，本文件不再引用。
 *
 * 约束：样式全部走 token（TeachingPanel.css），禁止硬编码色值/字号/圆角/阴影/时长。
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTeachingStore } from './teaching-store';
import { clusterQuestions, clusterLabel } from './cluster';
import { flattenOutline } from './outline';
import {
  buildMinutes,
  minutesToMarkdown,
  MINUTES_SOURCE_LABEL,
  type MinutesEvent,
} from '../../shared/minutes';
import { subjectName } from '../features/schedule/logic';
import { currentLessonOf } from '../../shared/schedule-current';
import { useSessionStore } from '../stores/session-store';
import { IconClose } from '../components/Icons';
import './TeachingPanel.css';

const TABS: Array<{ key: 'bigscreen' | 'minutes' | 'cards' | 'board' | 'heat'; label: string }> = [
  { key: 'bigscreen', label: '大屏' },
  { key: 'minutes', label: '课堂纪要' },
  { key: 'cards', label: '讲解卡' },
  { key: 'board', label: '板书' },
  { key: 'heat', label: '热度' },
];

const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties;

export function TeachingPanel({ onClose }: { onClose?: () => void }): JSX.Element | null {
  const open = useTeachingStore((s) => s.open);
  const tab = useTeachingStore((s) => s.tab);
  const setTab = useTeachingStore((s) => s.setTab);
  const closePanel = useTeachingStore((s) => s.closePanel);
  const presenting = useTeachingStore((s) => s.presenting);
  const stopPresent = useTeachingStore((s) => s.stopPresent);
  const signals = useTeachingStore((s) => s.signals);

  // 热度信号条：最新一条（可关闭）
  const topSignal = signals.length > 0 ? signals[signals.length - 1] : null;

  if (presenting) return <PresentStage />;
  if (!open) {
    return topSignal ? (
      <div className="tp-heat-toast" style={noDrag}>
        <span className="tp-heat-toast-text">{topSignal.message}</span>
        <button className="tp-x" title="知道了" onClick={() => useTeachingStore.getState().dismissSignal(topSignal.key)}>
          <IconClose size={12} />
        </button>
      </div>
    ) : null;
  }

  return (
    <section className="tp-root" style={noDrag}>
      <header className="tp-head">
        <span className="tp-title">课堂</span>
        <nav className="tp-tabs">
          {TABS.map((t) => (
            <button
              key={t.key}
              className={`tp-tab ${tab === t.key ? 'tp-tab-on' : ''}`}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <button
          className="tp-x"
          title="关闭课堂面板"
          onClick={() => {
            closePanel();
            onClose?.(); // V1.3.1 同步清掉 ui-store 的 activePanel，避免互斥同步把它又拉回来
          }}
        >
          <IconClose size={14} />
        </button>
      </header>
      <div className="tp-body">
        {tab === 'bigscreen' && <BigScreen />}
        {tab === 'minutes' && <MinutesTab />}
        {tab === 'cards' && <CardsTab />}
        {tab === 'board' && <BoardTab />}
        {tab === 'heat' && <HeatTab />}
      </div>
    </section>
  );
}

// ============ 大屏 / 一体机 ============

function BigScreen(): JSX.Element {
  const questions = useTeachingStore((s) => s.studentQuestions);
  const draft = useTeachingStore((s) => s.draftQuestion);
  const setDraft = useTeachingStore((s) => s.setDraftQuestion);
  const add = useTeachingStore((s) => s.addStudentQuestion);
  const remove = useTeachingStore((s) => s.removeStudentQuestion);
  const clear = useTeachingStore((s) => s.clearStudentQuestions);
  const startPresent = useTeachingStore((s) => s.startPresent);

  // 聚类结果按簇大小降序——老师一眼看到「最多人卡住的点」
  const clusters = useMemo(() => clusterQuestions(questions).sort((a, b) => b.count - a.count), [questions]);

  return (
    <div className="tp-pane">
      <div className="tp-row">
        <input
          className="tp-input"
          placeholder="录入学生匿名提问（回车添加）"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <button className="tp-btn tp-btn-primary" onClick={() => add()}>添加</button>
      </div>

      <p className="tp-note">
        匿名提问仅在本机参与聚类，不做任何身份关联。
      </p>

      {clusters.length > 0 ? (
        <ul className="tp-clusters">
          {clusters.map((c) => (
            <li key={c.id} className="tp-cluster">
              <div className="tp-cluster-top">
                <span className="tp-cluster-count">{c.count}</span>
                <span className="tp-cluster-label">{clusterLabel(c)}</span>
              </div>
              <div className="tp-cluster-rep">{c.representative}</div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="tp-empty">{questions.length > 0 ? '暂无重复提问聚类。' : '还没有学生提问。'}</p>
      )}

      {questions.length > 0 && (
        <details className="tp-details">
          <summary>全部提问（{questions.length}）</summary>
          <ul className="tp-qlist">
            {questions.map((q) => (
              <li key={q.id} className="tp-q">
                <span className="tp-q-text">{q.text}</span>
                <button className="tp-mini" title="删除" onClick={() => remove(q.id)}>×</button>
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="tp-actions">
        <button className="tp-btn" disabled={questions.length === 0} onClick={() => startPresent('content')}>
          投屏展示
        </button>
        <button className="tp-btn tp-btn-ghost" disabled={questions.length === 0} onClick={clear}>
          清空提问
        </button>
      </div>
    </div>
  );
}

// ============ 课堂纪要 ============

/**
 * 当前正在上的那节课的学科名。
 * 教学域 store 里没有学科字段，而纪要每行都要标「学科」——从课表（ClassIsland）读当前节次即可，
 * 读不到（没装 / 课间 / 未启用）不是错误，回落空串由 buildMinutes 兜底成「课堂」。
 */
function useLessonSubject(): string {
  const [subject, setSubject] = useState('');
  useEffect(() => {
    let alive = true;
    try {
      void window.aibar.schedule
        .get()
        .then((s) => {
          if (!alive) return;
          /**
           * fix22：按 `states` 的 'current' 取当前节次，不用 `currentIndex - 1`。
           * `currentIndex` 是节次号（可跳号），按下标取会拿到别的节甚至上一节课，
           * 于是纪要里每行的学科标签会错 —— 导出交给学生就是错的。
           * 口径与主进程、设置页课表摘要完全一致（shared/schedule-current.ts）。
           */
          const lesson = currentLessonOf(s);
          if (lesson) setSubject(subjectName(lesson));
        })
        .catch(() => undefined);
    } catch {
      /* preload 未接线：保持「课堂」，面板照常可用 */
    }
    return () => {
      alive = false;
    };
  }, []);
  return subject;
}

/**
 * 课堂纪要：把本节课已发生的事件（板书提纲 / 板书原文 / 学生提问）排成一条时间线。
 * 只读 store 里已有的事件，不新开数据源、不调模型；合并与排序规则全在 shared/minutes.ts（有单测）。
 */
function MinutesTab(): JSX.Element {
  const outline = useTeachingStore((s) => s.outline);
  const boardRaw = useTeachingStore((s) => s.boardRaw);
  const boardAt = useTeachingStore((s) => s.boardAt);
  const studentQuestions = useTeachingStore((s) => s.studentQuestions);
  const subject = useLessonSubject();
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(0);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const events = useMemo<MinutesEvent[]>(() => {
    const list: MinutesEvent[] = [];
    // 板书大纲是板书原文的结构化产物，两者同源同时进时间线会出现两条重复记录，
    // 所以优先用结构化大纲（更好读），只有大纲为空时才回退到原文。
    // boardAt <= 0 表示老版本快照没存时间：宁可少一行，也不给老师看 1970 年的假时间。
    if (boardAt > 0 && outline.length > 0) {
      for (const { node } of flattenOutline(outline)) {
        list.push({ at: boardAt, subject, text: node.text, source: 'outline' });
      }
    } else if (boardAt > 0 && boardRaw.trim()) {
      list.push({ at: boardAt, subject, text: boardRaw, source: 'board' });
    }
    for (const q of studentQuestions) {
      list.push({ at: q.at, subject, text: q.text, source: 'question' });
    }
    return list;
  }, [boardAt, boardRaw, outline, studentQuestions, subject]);

  // -getTimezoneOffset() 就是「东为正」的分钟偏移，与 buildMinutes 的口径一致
  const entries = useMemo(
    () => buildMinutes(events, { tzOffsetMinutes: -new Date().getTimezoneOffset() }),
    [events],
  );

  async function handleCopy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(minutesToMarkdown(entries));
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* 剪贴板被禁用：静默失败，课堂里不能弹 alert 打断 */
    }
  }

  return (
    <div className="tp-pane">
      <div className="tp-min-head">
        <span className="tp-min-count">{entries.length > 0 ? `共 ${entries.length} 条` : '本节课'}</span>
        <div className="tp-min-tools">
          {copied && <span className="tp-min-copied">已复制</span>}
          <button className="tp-btn" disabled={entries.length === 0} onClick={() => void handleCopy()}>
            导出 Markdown
          </button>
        </div>
      </div>

      {entries.length === 0 ? (
        <p className="tp-empty">还没有课堂记录，开始上课后这里会自动生成</p>
      ) : (
        <ol className="tp-min-list">
          {entries.map((e, i) => (
            <li key={`${e.at}-${e.source}-${i}`} className="tp-min-item">
              <div className="tp-min-card">
                <div className="tp-min-top">
                  <span className="tp-min-time">{e.hhmm}</span>
                  <span className="tp-min-subject">{e.subject}</span>
                  <span className="tp-src">{MINUTES_SOURCE_LABEL[e.source]}</span>
                </div>
                <p className="tp-min-summary">{e.summary}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// ============ 讲解轨迹回放 ============

function CardsTab(): JSX.Element {
  const cards = useTeachingStore((s) => s.cards);
  const activeId = useTeachingStore((s) => s.activeCardId);
  const select = useTeachingStore((s) => s.selectCard);
  const remove = useTeachingStore((s) => s.removeCard);
  const exportCard = useTeachingStore((s) => s.exportCard);
  const sync = useTeachingStore((s) => s.syncFromSession);
  const exportError = useTeachingStore((s) => s.exportError);
  const exportedPath = useTeachingStore((s) => s.exportedPath);
  const sessionActiveId = useSessionStore((s) => s.activeId);
  const [syncing, setSyncing] = useState(false);
  const active = cards.find((c) => c.id === activeId) ?? cards[0] ?? null;

  /** 取当前活跃会话的完整 Session（含 messages），再交给教学 store 生成讲解卡片 */
  async function doSync(): Promise<void> {
    if (!sessionActiveId) return;
    setSyncing(true);
    try {
      const session = await window.aibar.sessions.get(sessionActiveId);
      sync(session);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="tp-pane">
      <div className="tp-actions">
        <button className="tp-btn tp-btn-primary" disabled={syncing || !sessionActiveId} onClick={() => void doSync()}>
          {syncing ? '同步中…' : '从当前会话同步'}
        </button>
      </div>

      {cards.length === 0 ? (
        <p className="tp-empty">还没有讲解卡片。讲完一题后点「从当前会话同步」即可生成。</p>
      ) : (
        <ul className="tp-cardlist">
          {cards.map((c) => (
            <li key={c.id} className={`tp-card ${active && c.id === active.id ? 'tp-card-on' : ''}`}>
              <button className="tp-card-btn" onClick={() => select(c.id)}>
                <span className="tp-card-title">{c.title || '未命名讲解'}</span>
                <span className="tp-card-meta">{c.steps.length} 个环节</span>
              </button>
              <button className="tp-mini" title="删除" onClick={() => remove(c.id)}>×</button>
            </li>
          ))}
        </ul>
      )}

      {active && (
        <div className="tp-cardview">
          {active.steps.map((s) => (
            <div key={s.id} className="tp-step">
              <span className={`tp-step-kind tp-k-${s.kind}`}>{STEP_LABEL[s.kind]}</span>
              <span className="tp-step-text">{s.text}</span>
            </div>
          ))}
          <div className="tp-actions">
            <button className="tp-btn" onClick={() => void exportCard(active.id, 'copy')}>复制</button>
            <button className="tp-btn" onClick={() => void exportCard(active.id, 'file')}>下载 md</button>
            <button className="tp-btn" onClick={() => void exportCard(active.id, 'session')}>导出到会话</button>
          </div>
          {exportError && <p className="tp-error">导出失败：{exportError}</p>}
          {exportedPath && (
            <p className="tp-note">已导出：{exportedPath.split(/[\\/]/).pop() ?? exportedPath}</p>
          )}
        </div>
      )}
    </div>
  );
}

const STEP_LABEL: Record<string, string> = {
  question: '题目',
  explanation: '讲解',
  followup: '追问',
  conclusion: '结论',
};

// ============ 板书结构化 ============

function BoardTab(): JSX.Element {
  const raw = useTeachingStore((s) => s.boardRaw);
  const setRaw = useTeachingStore((s) => s.setBoardRaw);
  const outline = useTeachingStore((s) => s.outline);
  const loading = useTeachingStore((s) => s.outlineLoading);
  const error = useTeachingStore((s) => s.outlineError);
  const generate = useTeachingStore((s) => s.generateOutline);
  const send = useTeachingStore((s) => s.sendOutlineToComposer);

  return (
    <div className="tp-pane">
      <textarea
        className="tp-textarea"
        placeholder="把老师散乱的口述 / 板书贴进来"
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
      />
      <div className="tp-actions">
        <button className="tp-btn tp-btn-primary" disabled={loading} onClick={() => void generate()}>
          {loading ? '结构化中…' : '生成板书大纲'}
        </button>
        <button className="tp-btn" disabled={outline.length === 0} onClick={send}>
          发送到输入框
        </button>
      </div>
      {error && <p className="tp-error">{error}</p>}
      {outline.length > 0 && (
        <div className="tp-outline">
          <OutlineTree nodes={outline} />
        </div>
      )}
    </div>
  );
}

function OutlineTree({ nodes }: { nodes: Array<{ id: string; text: string; level: number; keywords: string[]; children: unknown[] }> }): JSX.Element {
  return (
    <ul className="tp-out">
      {nodes.map((n) => (
        <li key={n.id} className="tp-out-node" style={{ marginLeft: n.level * 12 }}>
          <span className="tp-out-text">{n.text}</span>
          {n.keywords.length > 0 && <span className="tp-out-kws">{n.keywords.join(' / ')}</span>}
          {n.children.length > 0 && (
            <OutlineTree nodes={n.children as Array<{ id: string; text: string; level: number; keywords: string[]; children: unknown[] }>} />
          )}
        </li>
      ))}
    </ul>
  );
}

// ============ 提问热度 ============

function HeatTab(): JSX.Element {
  const heat = useTeachingStore((s) => s.heat);
  const signals = useTeachingStore((s) => s.signals);
  const dismiss = useTeachingStore((s) => s.dismissSignal);
  const clear = useTeachingStore((s) => s.clearHeat);
  const record = useTeachingStore((s) => s.recordHeat);
  const [text, setText] = useState('');

  return (
    <div className="tp-pane">
      <div className="tp-row">
        <input
          className="tp-input"
          placeholder="录入一次学生追问"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              record(text);
              setText('');
            }
          }}
        />
        <button className="tp-btn tp-btn-primary" onClick={() => { record(text); setText(''); }}>
          记录
        </button>
      </div>
      <p className="tp-note">同一上下文被反复追问时，会提示「这里值得再讲 2 分钟」。</p>

      {signals.length > 0 && (
        <ul className="tp-signals">
          {signals.map((s) => (
            <li key={s.key} className="tp-signal">
              <span className="tp-signal-text">{s.message}</span>
              <button className="tp-mini" title="关闭" onClick={() => dismiss(s.key)}>×</button>
            </li>
          ))}
        </ul>
      )}

      {heat.length === 0 ? (
        <p className="tp-empty">暂无热度记录。</p>
      ) : (
        <ul className="tp-heatlist">
          {heat.map((h) => (
            <li key={h.key} className="tp-heat">
              <span className="tp-heat-label">{h.label}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="tp-actions">
        <button className="tp-btn tp-btn-ghost" disabled={heat.length === 0} onClick={clear}>清空热度</button>
      </div>
    </div>
  );
}

// ============ 投屏展示态 ============

function PresentStage(): JSX.Element {
  const stopPresent = useTeachingStore((s) => s.stopPresent);
  const questions = useTeachingStore((s) => s.studentQuestions);

  return (
    <div className="tp-stage" style={noDrag}>
      <div className="tp-stage-top">
        {/* 随堂测验已下线（R02）：投屏只剩「学生提问」一种内容 */}
        <span className="tp-stage-badge">学生提问</span>
        <button className="tp-btn tp-btn-ghost" onClick={stopPresent}>退出投屏</button>
      </div>
      <div className="tp-stage-body">
        <h2 className="tp-stage-title">学生提问</h2>
        <ul className="tp-stage-list">
          {questions.map((q) => (
            <li key={q.id}>{q.text}</li>
          ))}
        </ul>
      </div>
      <p className="tp-stage-note">扫码作答需服务端；当前为本地版投屏。</p>
    </div>
  );
}
