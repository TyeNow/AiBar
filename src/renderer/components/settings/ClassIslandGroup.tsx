/**
 * 课堂模式分组（V1.8 T02 拆分：从 SettingsWindow.tsx 原样搬出）。
 * 内容：主动模式开关、每节课触发方式、ClassIsland 课表自动导入、今日课表。
 *
 * V1.8.4 变更（用户原话驱动，逐条对应）：
 * - 删除「视频识别 / 视频理解」整块：「老师都是用图片讲题的」。
 *   相关类型字段与全部接线已在 V1.8.5 彻底移除（含 Settings.videoRecognition、VideoService、IPC 通道）。
 * - 删除「图解图像模型 / 图像尺寸 / 启用图解生成图像」三个控件：
 *   图解要「跟随模型设置」，这三个控件已挪到「模型与 API」分组，此处不再出现。
 *   字段 `Settings.imageGen` 保留。
 * - 删除「ClassIsland 状态源地址 / 上课状态 / 当前科目」三个手填控件：
 *   老师对此的原话是「这是什么东西？！请自行检测！」。
 *   改为 `CiDetectCard`——AiBAR 自己在本机探测已安装的 ClassIsland 并读课表；
 *   探测不到才露出一个目录框让老师指路，并由后端校验该目录是否真的可用。
 * - 删除课表里的「课前提前多久提醒」（见 SchedulePanel）。字段 `prepLeadMin` 保留。
 *
 * V1.8.6（决策 #21 / #22）：
 * - #22「课前备课提前量」：该设置项在 V1.8.4 已从 UI 下线（本文件与 SchedulePanel 里都已无此控件，
 *   SchedulePanel 里遗留的 `LEAD_DEFAULT` 常量本轮一并删除）。字段 `schedule.prepLeadMin` 继续保留：
 *   主进程 ipc.ts 写回时仍读它，diagnostics 报告也仍导出它，删字段会丢老配置。
 * - #21 新增开关「上课时让悬浮球安静」：绑的是**既有**字段 `settings.quietInClass`（默认 true）。
 *   该字段早已被 Ball.tsx 消费，且判定完全是 `ScheduleService.compute()` 输出的 phase：
 *   Ball.tsx 里 `phase === 'on-class'` → 静音。所以这里只补一个开关，不在渲染层另算时间。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ActiveModeState,
  ActiveTrigger,
  ClassIslandStatus,
  ScheduleSource,
  SubjectKey,
} from '../../../shared/types';
import { Segmented, Toggle } from './controls';
import type { GroupProps } from './types';
import { SchedulePanel } from '../SchedulePanel';
import './ClassIslandGroup.css';
/**
 * 状态文案与判断口径已抽成纯函数（渲染层测试补强），
 * 组件只负责「怎么画」。
 */
import {
  activeModeCard,
  detectCardSummary,
  importFailureText,
  importReceiptText,
} from '../../features/classisland/logic';
import type { DetectView } from '../../features/classisland/logic';
import {
  CLASSISLAND_SCHEDULE_SOURCE,
  DEFAULT_SCHEDULE_SOURCE,
  resolveScheduleSource,
} from '../../../shared/schedule-source';
/**
 * R07：主科（多选）的**唯一读取点**。
 * 设置页只负责「画多选」，迁移与匹配规则全在这个模块里，
 * 免得将来主进程判定与 UI 各写一套兼容，最后两边说法不一致。
 */
import {
  mainSubjectNotice,
  resolveMainSubjects,
  toggleSubject,
} from '../../features/classisland/subjects';
/**
 * N07：每科触发方式的**唯一读取点**与清洗口。
 *
 * - `resolveSubjectTriggers`：新字段（多选）优先，缺失时回落旧字段（单选）。
 *   设置页不许自己读 `activeSubjectModes`——两处兼容迟早分叉，老师会看到
 *   「这里勾了两个、主进程只认一个」这种最难受的错位。
 * - `sanitizeTriggers`：写回前把非法值（always / off / 脏字符串）剔掉，只留三个检测源。
 * - `DETECT_TRIGGERS`：三个检测源的稳定顺序，与迁移函数同源。
 */
import {
  DETECT_TRIGGERS,
  resolveSubjectTriggers,
  sanitizeTriggers,
} from '../../../shared/settings-migrate';

/**
 * 本地文案映射（不动 logic.ts，也不新增状态变量）：
 * 上方这行状态来自 `classisland.status()`（tasklist 轮询进程存在性），讲的是
 * 「ClassIsland 程序有没有在跑」，不是「课表连没连上」。刻意用「未检测到 / 正在运行」，
 * 与下方 CiDetectCard 的「课表档案」分开口径，免得两处像同一个「连接状态」却给出相反结论。
 */
function ciProgramWord(status: ClassIslandStatus | null): string {
  return status?.presence ? '正在运行' : '未检测到';
}

const SUBJECTS: Array<{ key: SubjectKey; label: string; triggerId: string }> = [
  { key: 'chinese', label: '语文', triggerId: 'activeSubjectTriggers.chinese' },
  { key: 'math', label: '数学', triggerId: 'activeSubjectTriggers.math' },
  { key: 'english', label: '英语', triggerId: 'activeSubjectTriggers.english' },
  { key: 'physics', label: '物理', triggerId: 'activeSubjectTriggers.physics' },
  { key: 'chemistry', label: '化学', triggerId: 'activeSubjectTriggers.chemistry' },
  { key: 'biology', label: '生物', triggerId: 'activeSubjectTriggers.biology' },
  { key: 'politics', label: '政治', triggerId: 'activeSubjectTriggers.politics' },
  { key: 'history', label: '历史', triggerId: 'activeSubjectTriggers.history' },
  { key: 'geography', label: '地理', triggerId: 'activeSubjectTriggers.geography' },
];

/**
 * N07：三种**检测源**（多选里的可勾项）。
 *
 * 为什么多选里没有「始终开启 / 关闭」：
 * - 「始终开启」在新语义里等于三个检测源全勾，勾三个就已经表达完了；
 * - 「关闭」等于一个都不勾，页面上会给橙字「不会自动触发」。
 * 多选里再塞这两个单值语义，会让「全勾 + 关闭」这种自相矛盾的组合变成可保存状态。
 * 顺序与迁移函数的 DETECT_TRIGGERS 保持一致（快照/日志对比时不会来回跳）。
 */
const DETECT_OPTS: Array<{ value: ActiveTrigger; label: string }> = [
  { value: 'ppt', label: 'PPT 放映' },
  { value: 'seewo-whiteboard', label: '希沃白板' },
  { value: 'seewo-visualizer', label: '视频展台' },
];

/**
 * V1.12「课表来源」的两个选项。
 *
 * - `classisland`（从 ClassIsland 自动读取）：每次算课表都**重新读一遍档案**。
 *   老师在 ClassIsland 里改了课、当天临时调了课，AIBAR 跟着走。
 * - `imported`（用已导入的课表）：用「一键导入」时存下的那份快照（老用户就是这个行为）。
 */
const SCHEDULE_SOURCE_OPTS: Array<{ value: ScheduleSource; label: string }> = [
  { value: CLASSISLAND_SCHEDULE_SOURCE, label: '从 ClassIsland 自动读取' },
  { value: DEFAULT_SCHEDULE_SOURCE, label: '用已导入的课表' },
];

/**
 * V1.8.4 ClassIsland 课表自动导入卡。
 *
 * 行为契约（按用户原话校准：「提供占位符，用户输入后自动读取」）：
 * 1. 挂载即自动扫一遍本机（老师的机器上装了 ClassIsland 的话，到这里就结束了，一个字都不用填）。
 * 2. 目录输入框**始终可见**，带占位提示（写清常见位置），随时可以覆盖成自己的目录。
 * 3. **输入即自动读取**：停止输入 700ms 自动去读；按回车立刻读。不需要点任何按钮。
 * 4. 读到课表 → 「可读 N 节」+「导入课表」；读不出 / 没找到 → 说清原因（人话）。
 * 5. 导入成功后主进程广播 SETTINGS_CHANGED，下方「今日课表」自动刷新，此处只回一句回执。
 *
 * V1.12 新增「课表来源」：
 * - 「从 ClassIsland 自动读取」：**每次算课表都重新读一遍档案**，ClassIsland 改了课就跟上。
 *   前提是**必须先填好目录**（便携版没有 HTTP 桥接，只能读本地文件），没填就不让选。
 * - 「用已导入的课表」：用导入时存下的快照，行为与从前一字不差。
 */
function CiDetectCard({
  savedDir,
  onAdopt,
  source,
  onSourceChange,
}: {
  savedDir: string;
  onAdopt: (dir: string) => void;
  /** 当前的课表来源（老配置没有这个字段 → 回落 'imported'） */
  source: ScheduleSource;
  onSourceChange: (next: ScheduleSource) => void;
}): JSX.Element {
  const [view, setView] = useState<DetectView>({ phase: 'loading' });
  const [dir, setDir] = useState<string>(savedDir);
  const [busy, setBusy] = useState<boolean>(false);
  const [receipt, setReceipt] = useState<string>('');
  /** V1.12：选了「自动读取」但还没填目录时的提示（人话，直接展示） */
  const [sourceHint, setSourceHint] = useState<string>('');
  // 挂载即探测一次；用 ref 防止 onAdopt 引用变化把探测变成死循环。
  const autoRan = useRef<boolean>(false);
  const adoptRef = useRef(onAdopt);
  adoptRef.current = onAdopt;
  /** 最近一次真正发出去的探测目录，避免同一目录被反复重扫 */
  const probedRef = useRef<string | null>(null);

  const probe = useCallback(async (want: string): Promise<void> => {
    const key = want.trim();
    probedRef.current = key;
    setBusy(true);
    setReceipt('');
    setView({ phase: 'loading' });
    try {
      const r = await window.aibar.classisland.detect(key ? key : undefined);
      // 期间用户又改过目录就不覆盖结果（以最新一次为准）
      if (probedRef.current !== key) return;
      setView({ phase: 'done', r });
      // 探测命中就把路径记进设置，下次启动直接走这一处
      if (r.found && r.dir) adoptRef.current(r.dir);
    } catch (err) {
      if (probedRef.current !== key) return;
      setView({ phase: 'error', msg: err instanceof Error ? err.message : String(err) });
    } finally {
      if (probedRef.current === key) setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (autoRan.current) return;
    autoRan.current = true;
    void probe(savedDir);
  }, [probe, savedDir]);

  /**
   * 输入即读（V1.8.4）：停手 700ms 自动探测当前目录。
   * 敲到一半时不去读——只认「停下来」和「回车」两个时机，避免每敲一个字就扫一次盘。
   */
  useEffect(() => {
    const key = dir.trim();
    if (!autoRan.current) return; // 首帧交给上面那次探测
    if (key === probedRef.current) return; // 和已探测过的一致，不必重扫
    const t = setTimeout(() => {
      void probe(key);
    }, 700);
    return () => clearTimeout(t);
  }, [dir, probe]);

  const doImport = async (): Promise<void> => {
    setBusy(true);
    setReceipt('');
    try {
      /**
       * V2.0：导入**不再弹覆盖确认**。
       * AiBAR 已经不做课表了（改课表请去 ClassIsland），`schedule.lessons` 里
       * 不可能存在「老师手录的课」——覆盖保护防的那种损失在产品上已经不存在，
       * 再问一句只是白打扰老师。
       */
      const res = await window.aibar.classisland.importSchedule(dir.trim() ? dir.trim() : undefined);
      if (res.ok) {
        // 导入成功：把导入到的课表按「今天星期几」滤一遍，区分「今天有课 / 今日无课」。
        // 周末 / 节假日导入后今日通常无课，明确告诉老师课表已就位，免得他以为没导进来。
        const wd = new Date().getDay(); // 0=周日 … 6=周六，与 ScheduleLesson.weekday 约定一致
        setReceipt(importReceiptText(res, wd));
      } else {
        setReceipt(importFailureText(res.reason));
      }
    } catch (err) {
      setReceipt(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const summary = detectCardSummary(view);
  const state = summary.state;
  const pill = summary.pill;
  // 本地映射（不动 logic.ts）：探测卡讲的是「课表档案能不能读」，不是程序连没连上。
  // 「已找到」改成「课表档案：已找到」，与上方「ClassIsland 程序」分开口径。
  const pillText = pill === '已找到' ? '课表档案：已找到' : pill;
  const r = summary.result;
  const usable = summary.usable;

  /**
   * V1.12：切课表来源。
   *
   * 选「从 ClassIsland 自动读取」的前提是**目录已经填好**：
   * 便携版没有 HTTP 桥接（ClassIsland 本机不提供 HTTP 接口），只能读本地文件，
   * 所以没填目录就切过去 = 什么也读不到。宁可当场说清，也不让老师以为功能坏了。
   */
  const changeSource = (next: ScheduleSource): void => {
    if (next === CLASSISLAND_SCHEDULE_SOURCE && !dir.trim()) {
      setSourceHint('请先在上面填好 ClassIsland 目录（便携版填解压目录或它下面的 data 文件夹），才能自动读取。');
      return;
    }
    setSourceHint('');
    onSourceChange(next);
  };

  return (
    <div className="ci-card" data-state={state}>
      <div className="ci-card-head">
        <span className="ci-card-dot" aria-hidden />
        <span className="ci-card-title">本机 ClassIsland</span>
        <span className="ci-card-pill">{pillText}</span>
      </div>

      {view.phase === 'loading' ? <p className="ci-card-detail">正在读取 ClassIsland 课表…</p> : null}

      {view.phase === 'error' ? <p className="ci-card-detail">检测没走通：{view.msg}</p> : null}

      {r && usable ? (
        <>
          <p className="ci-card-detail">
            读到 <b>{r.lessons.length}</b> 节课，可以直接导进来当「今日课表」。
          </p>
          <p className="ci-card-dir" title={r.dir}>
            {r.dir}
          </p>
          <div className="ci-card-row">
            <button type="button" className="ci-card-btn" disabled={busy} onClick={() => void doImport()}>
              {busy ? '导入中…' : '导入课表'}
            </button>
          </div>
        </>
      ) : null}

      {r && !usable ? (
        <p className="ci-card-detail">{r.reason || '没在本机读到 ClassIsland 的课表。'}</p>
      ) : null}

      {r && !usable && r.candidates.length > 0 ? (
        <p className="ci-card-hint">
          已自动查过 {r.candidates.length} 处：{r.candidates.slice(0, 3).join('、')}
          {r.candidates.length > 3 ? ' 等' : ''}
        </p>
      ) : null}

      {/*
        目录框始终可见（用户要求）：填了就会自动读，不用点按钮。
        占位提示直接写出常见位置，省得老师去猜路径。

        V1.12 改占位提示：原来只写 `C:\Program Files\ClassIsland`（**安装版**路径），
        对 Windows 上只有 zip 便携版的老师来说是误导——他们根本没有这个目录。
        现在把便携版的两种填法（解压目录本身 / 解压目录下的 data 文件夹）都举出来。
      */}
      <label className="ci-card-field">
        <span className="ci-card-field-label">ClassIsland 目录（留空＝自动找）</span>
        <input
          className="ci-card-input"
          value={dir}
          spellCheck={false}
          placeholder="例：D:\ClassIsland（便携版解压目录）或 D:\ClassIsland\data（填完自动读取）"
          onChange={(e) => setDir(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void probe(dir);
          }}
        />
      </label>
      <p className="ci-card-hint">
        {busy
          ? '正在读取…'
          : '填完就会自动读。安装版在 %APPDATA%\\ClassIsland\\Data；便携版（Windows 只有 zip 解压版）填解压目录本身（如 D:\\ClassIsland）或它下面的 data 文件夹（如 D:\\ClassIsland\\data）。路径不能含中文。'}
      </p>

      {receipt ? <p className="ci-card-receipt">{receipt}</p> : null}

      {/*
        V1.12「课表来源」：算课表时信谁。
        - 「从 ClassIsland 自动读取」：每次算课表都重读一遍档案 → ClassIsland 改了课/临时调课，这里立刻跟上。
        - 「用已导入的课表」：用导入时存下的快照（老用户的行为，一字不变）。
      */}
      <div className="ci-src">
        <span className="ci-src-label">课表来源</span>
        <Segmented value={source} options={SCHEDULE_SOURCE_OPTS} onChange={changeSource} />
        <p className="ci-src-hint">
          {source === CLASSISLAND_SCHEDULE_SOURCE
            ? '每次算课表都会重新读一遍 ClassIsland 档案：老师改了课、当天临时调课，这里会跟着变。读不到时自动用回已导入的课表。'
            : '用「导入课表」时存下的那份课表。ClassIsland 之后改了课，这里不会跟着变。'}
        </p>
        {sourceHint ? <p className="ci-src-warn">{sourceHint}</p> : null}
      </div>
    </div>
  );
}

export function ClassIslandGroup({ s, set }: GroupProps): JSX.Element {
  const [ciStatus, setCiStatus] = useState<ClassIslandStatus | null>(null);
  const [activeStatus, setActiveStatus] = useState<ActiveModeState | null>(null);
  /** V1.8.7：开主动模式前的探测进行中 */
  const [probing, setProbing] = useState<boolean>(false);
  /** 连点保护：一次探测没回来之前不再发第二次（与 CiDetectCard 同款写法） */
  const probingRef = useRef<boolean>(false);
  /**
   * Valpha-fix7：「清除当前所有弹窗记忆」的即时反馈。
   *
   * 为什么要有：这是个**破坏性但不可撤销**的动作（清完这一节课会重新弹窗）。
   * 不做二次确认，但必须把"清掉了什么"原样上屏 —— 静默成功等于老师不知道点没点上。
   */
  const [clearingMemory, setClearingMemory] = useState<boolean>(false);
  const [memoryResult, setMemoryResult] = useState<string>('');
  const clearConsentMemory = async (): Promise<void> => {
    setClearingMemory(true);
    setMemoryResult('');
    try {
      const text = await window.aibar.consent.clearMemory();
      setMemoryResult(text);
    } catch (err) {
      setMemoryResult(`清除失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClearingMemory(false);
    }
  };
  /** Valpha-fix7：调试模式开关状态（主进程按 `=== true` 判定，这里同口径） */
  const debugModeOn = s.debugMode?.enabled === true;
  const debugIncludeBoard = s.debugMode?.includeWhiteboard === true;
  /** Valpha-fix7：拒绝后下一节课是否继续弹（缺省 false = 历史口径） */
  const askAgainNextLesson = s.preclassConsent?.askAgainNextLesson === true;

  // 只读状态：首次拉取 + 订阅主进程广播。
  // （`window.aibar.classisland` 已在 preload 里暴露并与 ipc handler 对齐，
  //   这里的 catch 只兜「主进程暂时不可用」这一种情况，不代表功能没接线。）
  useEffect(() => {
    let alive = true;
    const stop: Array<() => void> = [];
    const load = async (): Promise<void> => {
      try {
        const v = await window.aibar.classisland.status();
        if (alive) setCiStatus(v);
      } catch {
        /* 静默 */
      }
      try {
        const v = await window.aibar.activeMode.status();
        if (alive) setActiveStatus(v);
      } catch {
        /* 静默 */
      }
    };
    void load();
    try {
      stop.push(window.aibar.classisland.onChange((v) => { if (alive) setCiStatus(v); }));
    } catch {
      /* 静默 */
    }
    try {
      stop.push(window.aibar.activeMode.onChange((v) => { if (alive) setActiveStatus(v); }));
    } catch {
      /* 静默 */
    }
    return () => {
      alive = false;
      for (const off of stop) {
        try {
          off();
        } catch {
          /* 静默 */
        }
      }
    };
  }, []);

  /**
   * N07：写回某科的触发方式（数组）。
   *
   * 函数式补丁：九科连点时都基于最新草稿求值，不会互相覆盖。
   * 只写 `activeSubjectTriggers`，**不动**旧字段 `activeSubjectModes`——
   * 旧字段留给未升级的读点，新读点一律走 resolveSubjectTriggers。
   */
  const writeSubjectTriggers = (key: SubjectKey, next: unknown): void => {
    void set((prev) => ({
      activeSubjectTriggers: {
        ...(prev.activeSubjectTriggers ?? {}),
        [key]: sanitizeTriggers(next),
      },
    }));
  };

  /** 勾/取消一个检测源（三源复选） */
  const toggleTrigger = (key: SubjectKey, src: ActiveTrigger, on: boolean): void => {
    const cur = resolveSubjectTriggers(s, key);
    writeSubjectTriggers(key, on ? [...cur, src] : cur.filter((t) => t !== src));
  };

  /**
   * 「全选三源」：九科 × 三次勾选 = 27 次点击，不提供批量就别怪老师不配。
   * 语义是「任一检测源出现都触发」，写在按钮的说明里。
   */
  const selectAllTriggers = (): void => {
    const all: Partial<Record<SubjectKey, ActiveTrigger[]>> = {};
    for (const subj of SUBJECTS) all[subj.key] = [...DETECT_TRIGGERS];
    void set((prev) => ({ activeSubjectTriggers: { ...(prev.activeSubjectTriggers ?? {}), ...all } }));
  };

  /**
   * 开启时刷新可选的 ClassIsland 数据源；探测失败也照常开启。
   * 课表可读性由下方探测卡展示，不再用阻断模态把 ClassIsland 当作唯一前置。
   * 程序检测与本节课许可仍由主进程统一判定，组件不自行推导激活状态。
   */
  const onActiveModeChange = useCallback(
    (v: boolean): void => {
      // 关：直接关，不必探测（关掉不会产生「开了却没反应」的困惑）
      if (!v) {
        void set({ activeMode: false });
        return;
      }
      if (probingRef.current) return;
      probingRef.current = true;
      setProbing(true);
      void (async () => {
        try {
          // ClassIsland 只是课表/科目触发的可选状态源；检测型触发无需依赖它。
          await window.aibar.classisland.detect();
        } catch {
          // 探测失败不阻止开启：没有 ClassIsland 时检测型触发仍可独立工作。
        }
        probingRef.current = false;
        setProbing(false);
        void set({ activeMode: true });
        // ClassIsland 只影响课表/科目模式；独立检测型触发无需安装它。故不因探测失败弹阻断性提示。
      })();
    },
    [set],
  );

  /** 主动模式状态卡：态点 + 徽标 + 一句话原因 */
  const activeCard = activeModeCard(activeStatus, s.activeMode);

  /**
   * R07：主科清单与说明。
   * `resolveMainSubjects` 统一处理「老配置只有单值 mainSubject」「数组里混脏值」
   * 「压根没这个键」三种历史形态，组件不再各写一套兼容。
   */
  const mainSubjects = resolveMainSubjects(s);
  const notice = mainSubjectNotice(mainSubjects);

  return (
    <div className="settings-scroll">
      {/*
        V1.8.3 主动模式状态卡：与「AI 连接」同规格——态点 + 徽章 + 一句话原因，
        让老师一眼看懂「现在是不是在替我盯着」。四态：运行中 / 待命 / 未开启 / 读取中。
      */}
      <div className="active-status-card" data-state={activeCard.state}>
        <div className="active-status-head">
          <span className="active-status-dot" aria-hidden />
          <span className="active-status-title">主动模式</span>
          <span className="active-status-pill">{activeCard.pill}</span>
        </div>
        <div className="active-status-meta">
          <span className="active-status-ci-label">ClassIsland 程序：</span>
          <span className={`status-dot ${ciStatus?.presence ? 'on' : 'off'}`} />
          <span>{ciProgramWord(ciStatus)}</span>
        </div>
        <p className="active-status-detail">{activeCard.detail}</p>
        <p className="active-status-detail">
          便携版检测不到进程属正常，课表仍可正常使用；课表能否读取以下方「课表档案」为准。
        </p>
      </div>

      <Toggle
        label="主动模式"
        desc="可按 ClassIsland 课表与每科设置触发，也可在没有 ClassIsland 时按检测到的希沃白板、PPT 或视频展台触发"
        checked={s.activeMode}
        onChange={onActiveModeChange}
      />
      {/*
        fix3（用户：「请在设置中加上『取消课前提醒』选项」）：
        字段 preclassConsent.enabled 类型和主进程读取逻辑早就有，但设置页一直没有这个控件，
        老师想关也关不掉，默认恒开。这里把开关露出来：关掉即取消课前 2 分钟协议弹窗。
      */}
      <Toggle
        label="课前 2 分钟提醒（可取消）"
        desc="上课前弹出「本节课是否允许 AiBAR 介入」的许可协议。关掉即取消课前提醒，此后不再弹。触发条件三项缺一不可：主动模式已开启、课表已导入、下一节是九门主科之一。没弹时可在托盘「主动模式诊断」最下方看课前协议自查，逐项显示卡在哪。"
        checked={s.preclassConsent?.enabled !== false}
        settingId="preclassConsent.enabled"
        onChange={(v) =>
          void set((prev) => ({
            preclassConsent: {
              enabled: v,
              leadSeconds: prev.preclassConsent?.leadSeconds ?? 120,
              // Valpha-fix7：拒绝后下一节是否继续弹（缺省 false = 历史口径）
              askAgainNextLesson: prev.preclassConsent?.askAgainNextLesson === true,
            },
          }))
        }
      />
      {/* V1.8.7：探测期间给一句即时反馈，免得老师以为点了没反应 */}
      {probing ? <p className="am-probe-hint">正在检查可用的课堂状态源…</p> : null}

      {/* —— Valpha-fix7：课前弹窗的两条记忆口径 —— */}
      <div className="classisland-section">课前弹窗记忆</div>
      <p className="settings-note">
        老师点了「本节课不用」之后要不要再问，以及怎么把已经记下的答复一次性清空。
        这两项只影响<b>问不问</b>，不改变「只有主课会弹、且必须打开主动模式」这条口径。
      </p>
      <Toggle
        label="点拒绝后，下一节课继续弹"
        desc="默认关：本节课点了「不用」之后，本节课不再打扰你。打开后：拒绝只对当节生效，下一节上课前会照常再问一次（同一科当天第二节也会问）。注意这只让「拒绝」可撤销，不会让「迟到进入」的那一节重新弹。"
        checked={askAgainNextLesson}
        settingId="preclassConsent.askAgainNextLesson"
        onChange={(v) =>
          void set((prev) => ({
            preclassConsent: {
              enabled: prev.preclassConsent?.enabled !== false,
              leadSeconds: prev.preclassConsent?.leadSeconds ?? 120,
              // Valpha-fix7：必须显式带上（PreclassConsentSettings 是必填字段）
              askAgainNextLesson: v,
            },
          }))
        }
      />
      <div className="set-field" data-setting-id="preclassConsent.clearMemory">
        <span className="set-label">清除当前所有弹窗记忆</span>
        <button
          type="button"
          className="set-btn"
          onClick={() => void clearConsentMemory()}
          disabled={clearingMemory}
        >
          {clearingMemory ? '正在清除…' : '立即清除'}
        </button>
      </div>
      <p className="settings-note">
        一次清掉四类记录：本节已点「不用」、迟到进入、排队中的提问、以及落盘的「今天问过哪几科」。
        清完立刻重新判定一次，下一节课会重新弹。正在你眼前等答复的那一轮不会被关掉。
      </p>
      {/* 结果单独一行上屏：拼在说明段落末尾时，字号颜色完全相同，老师扫一眼看不见自己点没点上 */}
      {memoryResult ? (
        <p
          className={`settings-note am-clear-result ${memoryResult.startsWith('清除失败') ? 'is-bad' : 'is-ok'}`}
          role="status"
          aria-live="polite"
        >
          {memoryResult}
        </p>
      ) : null}

      {/* —— Valpha-fix7：调试模式 —— */}
      <div className="classisland-section">调试模式</div>
      <p className="settings-note">
        <b>只为验证图解实验这条链能不能跑通</b>：打开后不再看课表（不管是课间、放学，还是根本没装
        ClassIsland），只要检测到 PPT 放映就启动主动模式答疑。
      </p>
      <Toggle
        label="调试模式：无视 ClassIsland 课表，读到 PPT 就启动主动模式"
        desc="它只放宽「课程状态」这一道门。不豁免：主动模式总开关（必须开）、课前许可协议（仍按只主课的口径弹）、PPT 写盘前的逐次确认。用完请关掉，否则非上课时间也会按上课处理。"
        checked={debugModeOn}
        settingId="debugMode.enabled"
        onChange={(v) =>
          void set((prev) => ({
            debugMode: {
              enabled: v,
              includeWhiteboard: prev.debugMode?.includeWhiteboard === true,
            },
          }))
        }
      />
      {debugModeOn ? (
        <>
          <Toggle
            label="连同希沃白板 / 视频展台一起放宽"
            desc="默认只认 PPT（老师原话是「只要读到 PPT」）。打开后希沃白板与视频展台也会在非上课时间触发主动模式。"
            checked={debugIncludeBoard}
            settingId="debugMode.includeWhiteboard"
            onChange={(v) =>
              void set((prev) => ({
                debugMode: { enabled: prev.debugMode?.enabled === true, includeWhiteboard: v },
              }))
            }
          />
          <p className="settings-note am-debug-warn" data-setting-id="debugMode.notice">
            ⚠ 调试模式已开启。当前不依赖课表：只要 PPT 在放映，主动模式就会工作。
            验证完成后请回到这里关掉，否则非上课时间打开课件也会触发。
          </p>
        </>
      ) : null}

      <Toggle
        label="classisland 兼容模式"
        desc="贴到 ClassIsland 灵动岛旁边时自动收起，拖动时带一点回弹，不容易滑飞"
        checked={s.classIslandCompat}
        onChange={(v) => void set({ classIslandCompat: v })}
      />
      <Toggle
        label="检测 PPT / 希沃白板 / 视频展台"
        desc="开启后，没有 ClassIsland 也可按程序检测触发；关闭后仅在有效课堂状态下按每科设置启用，不再独立检测触发"
        checked={s.detectBoardEnabled}
        onChange={(v) => void set({ detectBoardEnabled: v })}
      />
      <Toggle
        label="已授权修改教师 PPT"
        desc="文科课上认出学生讲得好时，允许 AI 直接改 PPT 里还没讲到的答案"
        checked={s.pptAuthorized}
        onChange={(v) => void set({ pptAuthorized: v })}
      />
      <Toggle
        label="主动模式禁用拖动"
        desc="主动模式开启时禁用悬浮球日常拖动"
        checked={s.activeModeDisableDrag}
        onChange={(v) => void set({ activeModeDisableDrag: v })}
      />
      {/*
        V1.8.6 决策 #21：上课时段球自动静下来。
        绑的是既有字段 settings.quietInClass（默认 true）——Ball.tsx 已经按
        「ScheduleService.compute() 的 phase === 'on-class'」判静音，这里只把开关露出来，
        不在渲染层重新算一遍时间（两处口径一定会分裂）。
        `!== false` 与 Ball.tsx 的读法逐字一致：字段缺失（老配置）视为开。
      */}
      <Toggle
        label="上课时让悬浮球安静"
        desc="课表判定在上课中时，球收起呼吸与弹窗，只保留手动唤出；下课自动恢复。需要先开启上面的「课表」并录好节次。"
        checked={s.quietInClass !== false}
        onChange={(v) => void set({ quietInClass: v })}
      />

      <div className="set-divider" />

      {/*
        R07：主科（多选）。
        老师的现实：一个人常带两三个科目（甚至跨年级），原来的单选逼他二选一，
        另一科永远不触发 —— 这正是「配了没反应」最常见的来源。
        「任一命中即触发」这条规则必须写在设置项说明里（不写就等于让老师自己猜）。
      */}
      <div className="classisland-section">主科（可多选）</div>
      <div className="subject-picker" role="group" aria-label="主科（可多选）">
        {SUBJECTS.map((subj) => {
          const on = mainSubjects.includes(subj.key);
          return (
            <button
              type="button"
              key={subj.key}
              className={`subject-chip ${on ? 'subject-chip-on' : ''}`}
              aria-pressed={on}
              onClick={() => void set({ mainSubjects: toggleSubject(mainSubjects, subj.key) })}
            >
              {subj.label}
            </button>
          );
        })}
      </div>
      <p className={`subject-notice subject-notice-${notice.tone}`} data-tone={notice.tone}>
        {notice.text}
      </p>

      {/*
        N07：每科触发方式**多选**（PPT 放映 / 希沃白板 / 视频展台）。
        老师的现实：一节课常常「先放课件、再切展台拍作业」，单选逼他二选一，
        另一路永远不触发 —— 这正是「配了没反应」的另一个来源。
      */}
      <div className="classisland-section">每节课触发方式（可多选）</div>
      <div className="trigger-bulk">
        <p className="trigger-bulk-text">
          勾上几种，这几种检测源任一出现都算触发；一个都不勾＝这科不自动触发。
        </p>
        <button type="button" className="set-btn trigger-bulk-btn" onClick={selectAllTriggers}>
          全选三源（应用到所有科目）
        </button>
      </div>
      <div className="subject-list" role="group" aria-label="每节课触发方式（可多选）">
        {SUBJECTS.map((subj) => {
          const picked = resolveSubjectTriggers(s, subj.key);
          return (
            <div
              className="subject-row trigger-row"
              key={subj.key}
              data-setting-id={subj.triggerId}
              data-empty={picked.length === 0}
            >
              <div className="trigger-head">
                <span className="subject-label">{subj.label}</span>
                {/* 三源全不选 = 这科永远不会被自动触发，必须当场说，不能等老师以为坏了 */}
                {picked.length === 0 ? (
                  <span className="trigger-empty" role="status">
                    不会自动触发
                  </span>
                ) : null}
              </div>
              <div className="trigger-checks">
                {DETECT_OPTS.map((opt) => {
                  const on = picked.includes(opt.value);
                  return (
                    <label className={`trigger-check ${on ? 'trigger-check-on' : ''}`} key={opt.value}>
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(e) => toggleTrigger(subj.key, opt.value, e.target.checked)}
                      />
                      <span>{opt.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="set-divider" />

      {/*
        V1.8.4：不再让老师手填「状态源地址 / 上课状态 / 当前科目」——
        老师看到那三个框的原话是「这是什么东西？！请自行检测！」。
        现在改为：AiBAR 自己在本机找已安装的 ClassIsland 并读课表；
        找不到才露出一个目录框让老师指路（用户：「留空让用户填地址并检查可行性也可以」）。
      */}
      {/*
        卡片自带标题，这里不再套一层「ClassIsland 课表」小节标题，避免同一件事说两遍。
      */}
      <CiDetectCard
        savedDir={s.classIslandDirPath ?? ''}
        onAdopt={(dir) => void set({ classIslandDirPath: dir })}
        source={resolveScheduleSource(s.scheduleSource)}
        onSourceChange={(next) => void set({ scheduleSource: next })}
      />

      {/*
        V1.7 今日课表时间轴：老师的掌控感来源。
        课表是主动模式的地基——AiBAR 要知道「下节是什么」才谈得上前置准备。
      */}
      {/* 课表本体由 SchedulePanel 自己带标题，这里不再重复一级小标题，避免「今日课表」出现两次 */}
      <div className="set-divider" />
      <SchedulePanel />

    </div>
  );
}
