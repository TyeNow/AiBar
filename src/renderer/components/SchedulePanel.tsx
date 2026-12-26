/**
 * SchedulePanel.tsx（V2.0 课表）：设置页里的课表区块，**纯只读**。
 *
 * 产品口径（重大变更）：**AiBAR 完全不做课表**。
 * 老师改课表只会去改 ClassIsland（第三方软件），AiBAR 只负责**从 ClassIsland 读课表**。
 * 所以这个面板里没有任何编辑入口——没有「添加一节」、没有逐行编辑、没有删除按钮、
 * 没有「周模板一键铺开」、也没有「截图识别课表」。课表内容的唯一真相在 ClassIsland 里。
 *
 * 面板现在只有四块：
 * ① **今日课表时间轴**（「掌控感」的来源）：一条横轴，每个节次一个节点，宽度按该节时长
 *    占全天跨度的比例分配；已讲 / 正在讲 / 待备 / 未来四种状态各有视觉；轴上有一条当前
 *    时间指示线（按 progress 定位）。顶部一行人话摘要：「现在第 3 节 · 物理」
 *    「下节 10:05 化学（还有 12 分钟）」。
 * ② **「未检测到 ClassIsland」引导态**：读不到数据时不再显示一片空白，而是说清
 *    「AiBAR 自己不存课表，课表来自 ClassIsland」+ 老师下一步该做什么。
 * ③ **作息来源行**（只读）：这次显示的是 ClassIsland 的哪一份作息；读不到就写清原因。
 * ④ **「启用课表」开关**：它只控制「用不用课表」，不是编辑课表内容，所以保留。
 *
 * 兜底：get() 失败 / onChange 不来 / settings 未加载 / preload 是旧版，组件照常渲染
 * （显示引导文案而不是空白）。
 * 纪律：颜色 / 圆角 / 阴影 / 动效时长一律引用 styles.css 的 token；类名统一 sched- 前缀。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  LessonState,
  ScheduleLesson,
  ScheduleState,
  ScheduleTimeLayoutResult,
} from '../../shared/types';
import { useSettingsStore } from '../stores/settings-store';
/**
 * 面板里承载业务判断的部分已抽成纯函数（渲染层测试补强）。
 * 组件只负责「怎么画」，判断口径全部由 features/schedule/logic.ts 说了算。
 */
import {
  EMPTY_STATE_TEXT,
  MISSING_CLASSISLAND_TEXT,
  MISSING_CLASSISLAND_TITLE,
  STATE_LABEL,
  buildAxisItems,
  buildNowPhase,
  buildSummary,
  emptyStateKind,
  headNote,
  lessonTip,
  liveNoticeText,
  missingClassIslandKind,
  nodeText,
  progressPercent,
  sourceBadgeText,
  subjectName,
  weekdayLabel,
} from '../features/schedule/logic';
import type { AxisItem, MissingClassIslandKind } from '../features/schedule/logic';
import './SchedulePanel.css';

/** 拿不到课表快照时的空态，保证时间轴不会因为 undefined 崩掉 */
const EMPTY_SCHEDULE: ScheduleState = {
  enabled: false,
  today: [],
  states: [],
  currentIndex: 0,
  next: null,
  minutesToNext: null,
  phase: 'disconnected',
  progress: null,
};

/**
 * 读不到 ClassIsland 作息时的结果：`ok:false` + 一句人话原因。
 *
 * 注意：**不再有「手填作息」回退**。旧版读不到就让老师自己填一份作息——那是替老师
 * 编一份假真相（老师在 ClassIsland 里明明配的是另一套），V2.0 起读不到就是读不到，
 * 面板直接进「未检测到 ClassIsland」引导态。
 */
function unreadLayout(reason: string): ScheduleTimeLayoutResult {
  return { ok: false, source: 'manual', reason, layoutName: '', points: [] };
}

/**
 * 空态 / 无课态占位：内联 SVG 日历（无课），不用任何图片资源。
 * 安静地占住面板，避免一片空白。
 */
function EmptyState({
  glyph,
  title,
  sub,
}: {
  glyph: 'calendar' | 'check';
  title: string;
  sub: string;
}): JSX.Element {
  return (
    <div className="sched-empty">
      <svg className="sched-empty-glyph" viewBox="0 0 24 24" aria-hidden>
        <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
        <line x1="3.5" y1="9.5" x2="20.5" y2="9.5" />
        <line x1="8" y1="3" x2="8" y2="6.5" />
        <line x1="16" y1="3" x2="16" y2="6.5" />
        {glyph === 'check' ? <path d="M8 14.5l3 3 5-6" /> : null}
      </svg>
      <div className="sched-empty-body">
        <span className="sched-empty-title">{title}</span>
        <span className="sched-empty-sub">{sub}</span>
      </div>
    </div>
  );
}

/**
 * 「未检测到 ClassIsland」引导态。
 *
 * 这里是「AiBAR 不做课表」这句话最重要的落点：读不到课表时，老师看到的不是一片空白、
 * 也不是一个「自己录一节吧」的按钮，而是一句说清真相 + 下一步的话。
 */
function MissingClassIsland({ kind }: { kind: MissingClassIslandKind }): JSX.Element {
  return (
    <div className="sched-missing" role="note">
      <svg className="sched-missing-glyph" viewBox="0 0 24 24" aria-hidden>
        <circle cx="12" cy="12" r="8.5" />
        <line x1="12" y1="7.5" x2="12" y2="12.6" />
        <line x1="12" y1="16.2" x2="12" y2="16.2" />
      </svg>
      <div className="sched-missing-body">
        <span className="sched-missing-title">{MISSING_CLASSISLAND_TITLE}</span>
        <span className="sched-missing-sub">{MISSING_CLASSISLAND_TEXT[kind]}</span>
      </div>
    </div>
  );
}

function SchedulePanel(): JSX.Element {
  const settings = useSettingsStore((s) => s.settings);

  /** 主进程算好的今日课表快照（时间轴数据源，只读） */
  const [schedule, setSchedule] = useState<ScheduleState>(EMPTY_SCHEDULE);
  /** settings 里的完整课表：不是编辑源，只是「启用课表」开关写回时要原样带回去 */
  const [lessons, setLessons] = useState<ScheduleLesson[]>([]);
  const [enabled, setEnabled] = useState(false);
  /** 被点开的节次，用于展示完整信息；null 表示收起 */
  const [activeId, setActiveId] = useState<string | null>(null);
  /** 上次读到的 lessons 快照，用来忽略「自己写出去又广播回来」的回流 */
  const lastSeen = useRef<string>('');
  /** 主进程读回的 ClassIsland 作息（只读）；`ok:false` 表示没读到 */
  const [layout, setLayout] = useState<ScheduleTimeLayoutResult | null>(null);
  /** 正在读作息（按钮文案用，避免连点） */
  const [layoutBusy, setLayoutBusy] = useState(false);

  // 首次拉取课表快照；失败（主进程未就绪等）时保持空态，由引导文案兜底
  useEffect(() => {
    const api = window.aibar?.schedule;
    if (!api || typeof api.get !== 'function') return;
    let alive = true;
    api
      .get()
      .then((s) => {
        if (alive && s) setSchedule(s);
      })
      .catch(() => {
        /* 拿不到快照就保持空态：组件照常渲染，不弹错、不白屏 */
      });
    return () => {
      alive = false;
    };
  }, []);

  // 订阅课表状态变化（当前节次 / 距离下一节 / 各节状态都由主进程算好推来）
  useEffect(() => {
    const api = window.aibar?.schedule;
    if (!api || typeof api.onChange !== 'function') return;
    return api.onChange((s: ScheduleState) => {
      if (s) setSchedule(s);
    });
  }, []);

  // settings 里的课表回流（首次加载 / 别处改动）
  useEffect(() => {
    const sch = settings?.schedule;
    if (!sch) return;
    const incoming = JSON.stringify(sch.lessons ?? []);
    if (incoming === lastSeen.current) return;
    setLessons(sch.lessons ?? []);
    lastSeen.current = incoming;
  }, [settings]);

  // 启用状态跟随 settings（外部改动要能看到）
  useEffect(() => {
    const sch = settings?.schedule;
    if (!sch) return;
    setEnabled(Boolean(sch.enabled));
  }, [settings?.schedule?.enabled]);

  /**
   * 「启用课表」开关：只翻转开关，课节原样带回去。
   *
   * 这是面板里**唯一**的写操作，而且它写的是开关不是课表内容——
   * 改课表内容请去 ClassIsland，AiBAR 不提供这个入口。
   */
  const toggleEnabled = useCallback(
    (next: boolean): void => {
      setEnabled(next);
      const api = window.aibar?.schedule;
      if (!api || typeof api.set !== 'function') return;
      void api.set(next, lessons).catch(() => {
        /* 落盘失败不打断交互：下一次改动会再写一次，界面保持可用 */
      });
    },
    [lessons],
  );

  /**
   * 读 ClassIsland 的作息（TimeLayout）。
   *
   * 它是「ClassIsland 在不在线」的唯一探针：读到了 → 面板正常展示 + 显示作息名；
   * 读不到 → `unreadLayout(reason)`，面板进「未检测到 ClassIsland」引导态。
   */
  const loadLayout = useCallback((): void => {
    const api = window.aibar?.schedule;
    if (!api || typeof api.timeLayout !== 'function') {
      setLayout(unreadLayout('这一版的课表通道还没接上（旧 preload），请更新 AiBAR 后重试。'));
      return;
    }
    setLayoutBusy(true);
    void api
      .timeLayout()
      .then((res) => {
        if (!res || typeof res !== 'object') {
          setLayout(unreadLayout('读取 ClassIsland 作息没有返回结果：请确认 ClassIsland 已安装并打开。'));
          return;
        }
        setLayout(res);
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        setLayout(unreadLayout(`读取 ClassIsland 作息失败：${msg}。请确认 ClassIsland 已安装并打开。`));
      })
      .finally(() => setLayoutBusy(false));
  }, []);

  // 挂载即读一次：正常路径下老师打开设置页就已经看到「作息来自 ClassIsland」
  useEffect(() => {
    loadLayout();
  }, [loadLayout]);

  // 时间轴的节点布局：宽度按该节时长占全天跨度的比例分配
  const axis = useMemo<AxisItem[]>(() => buildAxisItems(schedule), [schedule]);

  /** 顶部摘要：现在第几节 + 下节什么时候（人话） */
  const summary = useMemo(() => buildSummary(schedule), [schedule]);

  /** V1.12：「今天被调课了」/「实时读取失败」的提示（空串 = 不显示） */
  const liveNotice = useMemo(() => liveNoticeText(schedule), [schedule]);

  /** 顶栏 now/next 预览条的相位（驱动态点颜色，仅用既有 token） */
  const nowPhase = buildNowPhase(enabled, schedule.phase);

  const today = schedule.today ?? [];
  const activeLesson = activeId ? today.find((l) => l.id === activeId) ?? null : null;
  const activeState: LessonState = activeLesson
    ? schedule.states?.[today.findIndex((l) => l.id === activeId)] ?? 'upcoming'
    : 'upcoming';
  const progressPct = progressPercent(schedule.progress);

  /**
   * 「未检测到 ClassIsland」判定（口径在 logic.ts，有单测）。
   * `null` = 读到了数据，正常走只读展示。
   */
  const missingKind = missingClassIslandKind(enabled, today.length, layout ? layout.ok : null);

  /**
   * 空态 / 无课态：只在「读到了 ClassIsland 但今天没课」时出现（周末 / 节假日）。
   * 「今天没课」和「未检测到 ClassIsland」必须分开：
   * 前者是真的没课（不用管），后者是没读到数据（要去装 / 打开 ClassIsland）。
   */
  let emptyNode: JSX.Element | null = null;
  const emptyKind = emptyStateKind(enabled, today.length);
  if (emptyKind) {
    emptyNode = <EmptyState glyph="calendar" {...EMPTY_STATE_TEXT[emptyKind]} />;
  }

  /** 作息来源那一行（只读）：这次显示的是 ClassIsland 的哪一份作息 */
  const srcName = layout
    ? layout.ok
      ? `作息来自 ClassIsland「${layout.layoutName || '未命名时间表'}」`
      : '没读到 ClassIsland 的作息'
    : '正在读取 ClassIsland 作息…';
  const srcMeta = layout
    ? layout.ok
      ? `每天 ${layout.points.length} 节 · 课表只读，改课表请去 ClassIsland`
      : layout.reason || '请确认 ClassIsland 已安装并打开。'
    : 'AiBAR 只从 ClassIsland 读课表，读不到就不显示课表。';

  return (
    <section className="sched-root">
      <header className="sched-head">
        <span className="sched-title">今日课表</span>
        <span className="sched-note">{headNote(enabled, today.length)}</span>
        {/*
          V1.12：课表来源徽标 + 「今天被调课 / 实时读取失败」的提示。
          让老师知道屏幕上这份课表是从哪儿来的（ClassIsland 实时读，还是导入的快照）。
        */}
        <span className="sched-source" data-source={schedule.source ?? 'imported'}>
          {sourceBadgeText(schedule.source)}
        </span>
      </header>

      {liveNotice ? <p className="sched-notice">{liveNotice}</p> : null}

      {missingKind ? (
        <MissingClassIsland kind={missingKind} />
      ) : (
        <>
          {/* 顶栏 now/next 预览条：态点 + 现在第几节 + 下节何时，一眼可读。
              没话说的时候（今天一节都没有）整条不渲染——留一条只有状态点的空条纯属视觉噪音。 */}
          {summary.currentText || summary.nextText ? (
            <div className="sched-nowbar" data-phase={nowPhase}>
              <span className="sched-nowbar-dot" aria-hidden />
              <span className="sched-nowbar-main">{summary.currentText}</span>
              {summary.nextText ? (
                <>
                  <span className="sched-nowbar-sep" aria-hidden>
                    ·
                  </span>
                  <span className="sched-nowbar-next">{summary.nextText}</span>
                </>
              ) : null}
            </div>
          ) : null}

          {emptyNode ? (
            emptyNode
          ) : (
            <div className="sched-timeline">
              <div className="sched-axis-wrap">
                <div className="sched-axis">
                  {axis.map((it) => (
                    <button
                      key={it.lesson.id}
                      type="button"
                      className={`sched-node sched-${it.state}${
                        activeId === it.lesson.id ? ' sched-node-active' : ''
                      }`}
                      style={{ flexGrow: it.minutes, flexBasis: 0 }}
                      title={lessonTip(it.lesson, it.state)}
                      onClick={() =>
                        setActiveId((prev) => (prev === it.lesson.id ? null : it.lesson.id))
                      }
                    >
                      <span className="sched-node-text">{nodeText(it.lesson, it.pct)}</span>
                      {it.state === 'next' ? <span className="sched-node-tag">即将</span> : null}
                    </button>
                  ))}
                  {progressPct != null ? (
                    <div className="sched-now" style={{ left: `${progressPct}%` }} />
                  ) : null}
                </div>
                <div className="sched-axis-meta">
                  <span>{today.length > 0 ? today[0].start : ''}</span>
                  <span>{today.length > 0 ? today[today.length - 1].end : ''}</span>
                </div>
              </div>

              {activeLesson ? (
                <div className="sched-detail">
                  <span className="sched-detail-title">
                    第 {activeLesson.index} 节 · {subjectName(activeLesson)}
                  </span>
                  <span className="sched-detail-meta">
                    {activeLesson.start}–{activeLesson.end}
                    {activeLesson.className ? ` · ${activeLesson.className}` : ''}
                    {activeLesson.topic ? ` · 《${activeLesson.topic}》` : ''}
                    {` · ${weekdayLabel(activeLesson.weekday)} · ${STATE_LABEL[activeState]}`}
                  </span>
                </div>
              ) : null}

              <div className="sched-legend">
                <span className="sched-legend-item">
                  <i className="sched-swatch sched-done" />
                  已讲
                </span>
                <span className="sched-legend-item">
                  <i className="sched-swatch sched-current" />
                  正在讲
                </span>
                <span className="sched-legend-item">
                  <i className="sched-swatch sched-next" />
                  待备
                </span>
                <span className="sched-legend-item">
                  <i className="sched-swatch sched-upcoming" />
                  未上
                </span>
              </div>
            </div>
          )}
        </>
      )}

      <div className="sched-foot">
        <div className="sched-field">
          <span className="sched-field-label">启用课表</span>
          <button
            type="button"
            className={`switch${enabled ? ' switch-on' : ''}`}
            aria-pressed={enabled}
            onClick={() => toggleEnabled(!enabled)}
          >
            <span className="switch-knob" />
          </button>
        </div>

        {/* 作息来源（只读）：讲清这次显示的是 ClassIsland 的哪一份作息。
            读不到就写清原因——「没读到」不能是静默的空面板。 */}
        <div className="sched-src">
          <span className="sched-src-name">{srcName}</span>
          <span className="sched-src-meta">{srcMeta}</span>
          <button
            type="button"
            className="sched-add sched-add-ghost"
            disabled={layoutBusy}
            onClick={loadLayout}
          >
            {layoutBusy ? '读取中…' : '重新读取'}
          </button>
        </div>
      </div>
      {/* 注：这里**没有**任何课表编辑入口。AiBAR 不存课表，改课表请去 ClassIsland。 */}
    </section>
  );
}

export default SchedulePanel;
export { SchedulePanel };
