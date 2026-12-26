/**
 * 通用分组（V1.8 T02 拆分：从 SettingsWindow.tsx 原样搬出，逻辑一字未改）。
 * 内容：开关项 + 运行优先级 + 手动备份/导入 + 自动备份配置。
 *
 * 本轮（数据安全三件套）：
 * ① 自动备份默认**开**（每小时、空闲才备份、保留 5 份）。这里只跟默认值对齐，
 *    老用户盘上已有的 autoBackup 由主进程 mergeSettings 逐字保留，不会被这条默认值改写。
 * ② 恢复**先预览再覆盖**：从本机自动备份里选一份 → 展开预览卡（备份时间 / 文件大小 /
 *    会话条数 / 提示词条数 / 便签条数 / 包含内容 / 来源 / 文件名）→ 点「确认恢复」才真正覆盖。
 *    数据全部来自既有通道 `aibar:backup:list`（BackupEntry 自带 size/ts/contents/summary），
 *    所以这一轮不需要新 IPC。
 * ③「导入备份」（文件对话框那条路）没法在选文件前预览，改成**导入前加一道确认**，
 *    把「会覆盖现在的全部数据、无法撤销」先说清。
 */
import { useState } from 'react';
import type { Settings } from '../../../shared/types';
import { matchProviderByBaseUrl } from '../../../shared/providers';
import { DescField, NumberField, Segmented, Toggle } from './controls';
import type { BackupStatusPayload, GroupProps } from './types';
import { formatDate } from './AboutGroup';
import { LAB_EXPERIMENTS } from '../../../shared/lab-spec';
import { deriveAiStatus } from '../../stores/ai-status-store';
import {
  backupPreviewFields,
  backupPreviewHeadline,
  backupSummaryLine,
  describeBackupContents,
  formatBackupTime,
  formatBytes,
  restoreConfirmText,
  type BackupEntryView,
} from '../../features/history/logic';
import './GeneralGroup.css';

/** 运行优先级三档说明（需求 7） */
const RUN_PRIORITY_OPTS: Array<{ value: Settings['runPriority']; label: string }> = [
  { value: 'low', label: '低' },
  { value: 'normal', label: '普通' },
  { value: 'high', label: '高' },
];

const RUN_PRIORITY_DESC: Record<Settings['runPriority'], string> = {
  low: '省电：把更多 CPU 让给前台程序，适合长时间挂着不用',
  normal: '均衡：系统默认调度，流畅与耗电兼顾',
  high: '流畅：悬浮球与回答更跟手，但略增耗电',
};

/** V1.6 备份面板状态机：idle → working → ok / cancel / error */
type BackupPhase = 'idle' | 'working' | 'ok' | 'cancel' | 'error';

/** 备份结果文案：主进程导出/导入成功回传文件路径，取消回传 null，异常则 reject */
function backupErrorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  const raw = String(err ?? '');
  return raw || '未知错误';
}

/** 本地时间 YYYY-MM-DD HH:MM（备份时间展示） */
function formatClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${formatDate(ts)} ${hh}:${mm}`;
}

/* —— 自动备份（需求 3）：默认值与合法区间与 main/backup-service.ts、store.ts 保持一致 —— */
const DEFAULT_BACKUP_INTERVAL_MIN = 60;
const DEFAULT_BACKUP_KEEP_COUNT = 5;
/** 自动备份默认开启（本轮产品口径；与 store.ts 的 DEFAULT_SETTINGS.autoBackup.enabled 对齐） */
const DEFAULT_BACKUP_ENABLED = true;
const MIN_BACKUP_INTERVAL_MIN = 5;
const MAX_BACKUP_INTERVAL_MIN = 1440;
const MIN_BACKUP_KEEP_COUNT = 1;
const MAX_BACKUP_KEEP_COUNT = 50;

/**
 * 读取自动备份配置：旧配置缺字段时回落与主进程一致的默认值。
 * `enabled` 缺字段才回落「开」；只要盘上写了 `enabled`（哪怕是 false），
 * 就以盘上的为准——默认值永远不许盖掉用户的选择。
 */
function autoBackupOf(s: Settings): Settings['autoBackup'] {
  const raw = (s.autoBackup ?? null) as Settings['autoBackup'] | null;
  const intervalRaw = raw ? Number(raw.intervalMin) : Number.NaN;
  const keepRaw = raw ? Number(raw.keepCount) : Number.NaN;
  const enabledRaw = raw ? raw.enabled : undefined;
  return {
    enabled: typeof enabledRaw === 'boolean' ? enabledRaw : DEFAULT_BACKUP_ENABLED,
    intervalMin: Number.isFinite(intervalRaw) ? intervalRaw : DEFAULT_BACKUP_INTERVAL_MIN,
    keepCount: Number.isFinite(keepRaw) ? keepRaw : DEFAULT_BACKUP_KEEP_COUNT,
  };
}

/** 自动备份状态文案（来自主进程 BACKUP_STATUS 广播） */
function autoBackupText(st: BackupStatusPayload): string {
  switch (st.phase) {
    case 'running':
      return '自动备份进行中…';
    case 'ok':
      return `自动备份已完成（${formatClock(st.ts)}）${st.path ? `：${st.path}` : ''}`;
    case 'error':
      return `自动备份失败：${st.message || '未知错误'}`;
    default:
      return '自动备份已开启，等待下一个周期';
  }
}

export function General({
  s,
  set,
  backupStatus,
  onNavigate,
}: GroupProps & { backupStatus: BackupStatusPayload | null }): JSX.Element {
  // V1.8.4：AI 连接状态直接由 settings.aiTested（落盘结论）派生，两个窗口与重启后同源
  const ai = deriveAiStatus(s);
  const aiProvider = matchProviderByBaseUrl(s.baseUrl);
  const [backupPhase, setBackupPhase] = useState<BackupPhase>('idle');
  const [backupMessage, setBackupMessage] = useState('');
  /** fix23：撤回社区贡献后的回显（不弹窗、不打断老师） */
  const [communityMsg, setCommunityMsg] = useState('');
  // 手动备份成功时间（本次会话内）；自动备份时间由主进程广播的 ts 提供，拿不到就显示「尚未备份」
  const [manualBackupAt, setManualBackupAt] = useState<number | null>(null);
  /** 可恢复备份清单：null = 还没点开过（不主动读盘），[] = 读到了但一份都没有 */
  const [backupList, setBackupList] = useState<BackupEntryView[] | null>(null);
  const [backupListError, setBackupListError] = useState<string | null>(null);
  /** 恢复前的预览对象（非 null 时展示预览卡，此时**还没有**动任何数据） */
  const [preview, setPreview] = useState<BackupEntryView | null>(null);
  /** 导入（文件对话框）前的二次确认 */
  const [confirmImport, setConfirmImport] = useState(false);

  const priority: Settings['runPriority'] = s.runPriority ?? 'normal';
  // 嵌套对象：读写都展开原对象，避免覆盖丢字段
  const ab = autoBackupOf(s);

  /** 读取本机自动备份清单（既有通道 aibar:backup:list，返回 BackupEntry 自带 size/ts/summary） */
  const loadBackupList = async (): Promise<void> => {
    setBackupListError(null);
    try {
      const entries: BackupEntryView[] = await window.aibar.backup.list();
      setBackupList(entries);
    } catch (err) {
      setBackupList([]);
      setBackupListError(backupErrorText(err));
    }
  };

  /** 手动立即备份：与原有导出一致（弹保存对话框 → 写盘），补齐进行中/成功/取消/失败四态反馈 */
  const runBackup = async (): Promise<void> => {
    setBackupPhase('working');
    setBackupMessage('正在导出备份…');
    try {
      const result = await window.aibar.app.exportBackup();
      if (!result) {
        setBackupPhase('cancel');
        setBackupMessage('已取消备份（未选择保存位置）');
        return;
      }
      setManualBackupAt(Date.now());
      setBackupPhase('ok');
      setBackupMessage(`备份已保存：${result}`);
    } catch (err) {
      setBackupPhase('error');
      setBackupMessage(`备份失败：${backupErrorText(err)}`);
    }
  };

  const runImport = async (): Promise<void> => {
    setConfirmImport(false);
    setBackupPhase('working');
    setBackupMessage('正在选择备份文件…');
    try {
      const result = await window.aibar.app.importBackup();
      if (!result) {
        setBackupPhase('cancel');
        setBackupMessage('已取消导入（未选择备份文件）');
        return;
      }
      setBackupPhase('ok');
      // V1.8.5：手动导出的备份不含模型 API Key（打码导出）。恢复后 Key 是空的，
      // 必须明确告诉用户「去重填」，否则用户看到设置里的 Key 空了会以为导入失败。
      setBackupMessage(
        result.secretsRedacted
          ? `已导入备份：${result.path}。出于安全，该备份不含模型 API Key，请到「模型与 API」重新填写。`
          : `已导入备份：${result.path}`,
      );
    } catch (err) {
      setBackupPhase('error');
      setBackupMessage(`导入失败：${backupErrorText(err)}`);
    }
  };

  /**
   * 确认恢复某一份备份。
   * 只有用户点了预览卡上的「确认恢复」才会走到这里——覆盖是唯一会主动抹掉
   * 当前数据的操作，必须先看见「这份里有什么」。
   */
  const runRestore = async (entry: BackupEntryView): Promise<void> => {
    setPreview(null);
    setBackupPhase('working');
    setBackupMessage(`正在恢复 ${formatBackupTime(entry.ts)} 的备份…`);
    try {
      const res: { ok: boolean; message: string } = await window.aibar.backup.restore(entry.file);
      setBackupPhase(res.ok ? 'ok' : 'error');
      setBackupMessage(res.ok ? res.message : `恢复失败：${res.message}`);
      // 恢复后备份清单不变（备份文件还在），但时间轴可能被主进程整理过，刷新一次更稳
      await loadBackupList();
      // 恢复会整体替换设置与会话：让「上次备份」的本地记录也回到中性态，避免显示过期信息
      setManualBackupAt(null);
    } catch (err) {
      setBackupPhase('error');
      setBackupMessage(`恢复失败：${backupErrorText(err)}`);
    }
  };

  const working = backupPhase === 'working';

  // 最近一次成功的备份时间：手动（本地记录）与自动（主进程广播 ts）取更晚的一个
  const autoOkAt = backupStatus && backupStatus.phase === 'ok' ? backupStatus.ts : null;
  const lastBackupAt: number | null = ((): number | null => {
    if (manualBackupAt && autoOkAt) return Math.max(manualBackupAt, autoOkAt);
    return manualBackupAt ?? autoOkAt;
  })();
  const lastBackupAuto = autoOkAt !== null && (manualBackupAt === null || autoOkAt >= manualBackupAt);

  // 自动备份进度/结果（只展示 auto=true 的广播；手动结果走上面的本地文案，避免重复）
  const autoStatus = backupStatus && backupStatus.auto === true ? backupStatus : null;

  return (
    <div className="settings-scroll">
      {/* V1.8.2 常驻 AI 连接状态：模型/API 配置此前埋在子页、可见性差，这里在首页一眼可见 */}
      <div className="ai-status-card" data-state={ai.state}>
        <div className="ai-status-head">
          <span className="ai-status-dot" aria-hidden />
          <span className="ai-status-title">AI 连接</span>
          <span className="ai-status-pill" data-state={ai.state}>{ai.label}</span>
        </div>
        <div className="ai-status-meta">
          <span className="ai-status-provider">{aiProvider ? aiProvider.name : '自定义'}</span>
          <span className="ai-status-sep">·</span>
          <span className="ai-status-model">{s.model ? s.model : '默认模型'}</span>
        </div>
        <p className="ai-status-detail">{ai.detail}</p>
        <button
          type="button"
          className="ai-status-go"
          onClick={() => onNavigate?.('model')}
        >
          配置 / 测试 →
        </button>
      </div>

      <Toggle label="开机自启动" desc="登录 Windows 后自动运行 AiBAR" checked={s.autoStart} onChange={(v) => void set({ autoStart: v })} />
      <Toggle label="关闭最小化到托盘" desc="关闭窗口时留在后台，从托盘恢复" checked={s.closeToTray} onChange={(v) => void set({ closeToTray: v })} />
      <Toggle label="退出时清空历史" desc="退出应用后删除全部会话记录（「最近删除」里的回收站副本也会一并清掉）" checked={s.clearHistoryOnQuit} onChange={(v) => void set({ clearHistoryOnQuit: v })} />
      <Toggle label="停靠为细线" desc="靠近屏幕边缘时收为细线" checked={s.dockToLine} onChange={(v) => void set({ dockToLine: v })} />
      <Toggle label="细线自动隐藏" desc="无操作时自动隐藏细线" checked={s.dockAutoHide} onChange={(v) => void set({ dockAutoHide: v })} />
      <Toggle label="始终显示悬浮球" desc="保持悬浮球常驻桌面（可用托盘菜单强制隐藏）" checked={s.ballAlwaysVisible} onChange={(v) => void set({ ballAlwaysVisible: v })} />
      {/* fix4：控制对象是实况窗（role='live'），不是悬浮球；老配置缺字段时视为开 */}
      <Toggle
        label="实况窗显示在任务栏"
        desc="控制的是实况窗，不是悬浮球；关掉后实况窗从任务栏隐藏，仍可用托盘/快捷键打开"
        checked={s.liveShowInTaskbar !== false}
        settingId="general.liveShowInTaskbar"
        onChange={(v) => void set({ liveShowInTaskbar: v })}
      />

      {/*
       * Valpha-fix6：点球默认「读屏 → 按题生成实验」。
       * 这是老师明确纠正过的口径：「不是选内置可视化实验，而是 ai 读取屏幕内容
       * 根据题目上的内容生成实验」。开关默认开，但保留关闭口——不然每节课都烧一次调用。
       */}
      <Toggle
        label="点球时按屏幕题目自动生成实验"
        desc="点整个悬浮球会先截屏读题，再按这道题生成 3D 实验；没填 API Key 或生成失败时自动回落到内置实验，不会白屏"
        checked={s.labAutoAi !== false}
        settingId="general.labAutoAi"
        onChange={(v) => void set({ labAutoAi: v })}
      />

      {/*
        fix23 · 隐私与社区。
        三条独立开关，边界写死在文案里：默认「社区优先开、上传关、匿名收集关」。
        老师最关心的是「我的题目会不会被传走」——所以上传开关默认关，
        并且明确写出不存题目原文 / 截图 / 账号；撤回按钮给一条可反悔的路。
      */}
      <div className="set-divider" />
      <div className="classisland-section">隐私与社区</div>
      <Toggle
        label="解题时优先从社区获得"
        desc="同一道题如果社区里已经有合格的实验，直接拿来用，不再调用模型（更快，也不花你的 token）。没命中才照常按题生成。"
        checked={s.communityFirst !== false}
        settingId="general.communityFirst"
        onChange={(v) => void set({ communityFirst: v })}
      />
      <Toggle
        label="同意上传题目样本"
        desc="默认关闭。开启后，只会把「结构合格」的实验按题目指纹（不可逆哈希）贡献到社区；不上传题目原文、不上传截图、不记录你的账号或学校。关掉后不再贡献。"
        checked={s.shareQuestionSamples === true}
        settingId="general.shareQuestionSamples"
        onChange={(v) => void set({ shareQuestionSamples: v })}
      />
      <Toggle
        label="匿名用户信息收集"
        desc="默认关闭。开启后只上报结构化计数（版本 / 系统 / 学科 / 事件类型）以及崩溃、实验生成失败的「原因分类」；服务端还有白名单再过滤一次。任何题目、截图、错误原文、堆栈、API Key、姓名都进不来。"
        checked={s.telemetryOptIn === true}
        settingId="general.telemetryOptIn"
        onChange={(v) => void set({ telemetryOptIn: v })}
      />
      <div className="set-row">
        <span className="set-label">我的社区贡献</span>
        <button
          type="button"
          className="link"
          data-setting-id="general.communityWithdraw"
          onClick={() => void (async () => {
            const bridge = window.aibar?.cloud;
            const n = bridge && typeof bridge.communityWithdraw === 'function'
              ? await bridge.communityWithdraw().catch(() => 0)
              : 0;
            setCommunityMsg(n > 0 ? `已撤回 ${n} 份贡献的样本` : '没有可撤回的样本（或当前未登录云端）');
          })()}
        >
          撤回我贡献的样本
        </button>
      </div>
      {communityMsg && <p className="set-hint">{communityMsg}</p>}

      {/*
        fix21 · 布局修正：
        此前这一行用的是 .set-field（flex + space-between），但里面塞了
        「标签 + 下拉 + 一整段说明」三个子元素 → flex 把它们挤在同一行，
        标签被压到换行（「内置兜底实/验」断成两截），说明文字也贴在下拉右边，
        读起来像两段拼贴。改成竖排卡片：标签一行、下拉一行、说明一段，
        与其它分组里的说明段落同节奏。
      */}
      <div className="set-field set-field-stack">
        <label className="set-label" htmlFor="lab-default-experiment">内置兜底实验</label>
        <select
          id="lab-default-experiment"
          data-setting-id="general.labDefaultExperiment"
          className="set-select"
          value={s.labDefaultExperiment ?? 'auto'}
          onChange={(e) => void set({ labDefaultExperiment: e.target.value })}
        >
          <option value="auto">按课表科目自动选</option>
          {LAB_EXPERIMENTS.map((e) => (
            <option key={e.id} value={e.id}>{`${e.subjectLabel} · ${e.title}`}</option>
          ))}
        </select>
        <p className="settings-note">
          点整个球时，AI 会读屏按题目生成实验；这个下拉决定「没配模型 / 生成失败 / 你关掉自动生成」时先显示哪个内置实验。
        </p>
      </div>
      <button
        type="button"
        className="ai-status-go"
        data-setting-id="general.openLab"
        onClick={() => void window.aibar.window.command({ cmd: 'open-lab' })}
      >
        打开 3D 可互动实验台 →
      </button>

      {/* 需求 7：软件运行优先级（立即生效 + 持久化） */}
      <div className="set-divider" />
      <DescField label="运行优先级" desc={RUN_PRIORITY_DESC[priority]}>
        <Segmented value={priority} options={RUN_PRIORITY_OPTS} onChange={(v) => void set({ runPriority: v })} />
      </DescField>
      <p className="settings-note">
        选省电、均衡还是流畅：点一下立刻生效，也会记住你的选择，不用重启。
      </p>
      <p className="settings-note">高优先级可让悬浮球与回答更跟手，但略增耗电；笔记本使用电池时建议选「低」或「普通」。</p>

      <div className="set-divider" />
      <div className="backup-panel">
        <div className="set-field">
          <span className="set-label">备份与恢复</span>
        </div>
        <div className="backup-actions">
          <button type="button" className="btn-primary" onClick={() => void runBackup()} disabled={working}>
            {working ? '处理中…' : '手动立即备份'}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setConfirmImport(true)}
            disabled={working || confirmImport}
          >
            导入备份
          </button>
        </div>

        {/* 导入（文件对话框）无法预览：至少要在覆盖前把话说清 */}
        {confirmImport && (
          <div className="backup-confirm" role="alertdialog" aria-label="导入前确认">
            <p className="backup-confirm-text">
              导入会用备份文件里的内容<strong>覆盖现在的全部数据</strong>（会话、提示词、设置、便签），且无法撤销。
              确定导入吗？
            </p>
            <div className="backup-actions">
              <button type="button" className="btn-primary" onClick={() => void runImport()} disabled={working}>
                确认导入
              </button>
              <button type="button" className="btn-secondary" onClick={() => setConfirmImport(false)} disabled={working}>
                取消
              </button>
            </div>
          </div>
        )}

        <div className="set-row backup-last">
          <span className="set-label">上次备份</span>
          <span className={`backup-time ${lastBackupAt ? '' : 'backup-time-empty'}`}>
            {lastBackupAt ? `${formatClock(lastBackupAt)}${lastBackupAuto ? '（自动）' : '（手动）'}` : '尚未备份'}
          </span>
        </div>
        {backupPhase !== 'idle' && (
          <p className={`settings-note backup-msg`} data-phase={backupPhase}>
            {backupMessage}
          </p>
        )}

        {/* 需求 3：自动备份（主进程 BackupService 定时落盘到 userData/backups，按 keepCount 保留） */}
        <div className="set-divider" />
        <Toggle
          label="启用自动备份"
          desc="默认开启：本机每小时空闲时自动备份一次，保留最近 5 份，不用自己动手"
          checked={ab.enabled}
          // V1.0.0-alpha：函数式补丁，从最新设置求值，避免与同组其它字段的写回互相回滚
          onChange={(v) => void set((prev) => ({ autoBackup: { ...autoBackupOf(prev), enabled: v } }))}
        />
        <NumberField
          label="备份间隔"
          suffix="分钟"
          value={ab.intervalMin}
          min={MIN_BACKUP_INTERVAL_MIN}
          max={MAX_BACKUP_INTERVAL_MIN}
          step={5}
          onChange={(v) => void set((prev) => ({ autoBackup: { ...autoBackupOf(prev), intervalMin: v } }))}
        />
        <NumberField
          label="保留份数"
          suffix="份"
          value={ab.keepCount}
          min={MIN_BACKUP_KEEP_COUNT}
          max={MAX_BACKUP_KEEP_COUNT}
          step={1}
          onChange={(v) => void set((prev) => ({ autoBackup: { ...autoBackupOf(prev), keepCount: v } }))}
        />
        {autoStatus && (
          <p className="settings-note backup-msg" data-phase={autoStatus.phase}>
            {autoBackupText(autoStatus)}
          </p>
        )}
        <p className="settings-note">
          默认就是开着的：开启后约 20 秒先备份一次，之后按你设的间隔自动备份（默认每 60 分钟、只保留最近 5 份），旧的自动删掉。间隔可选 {MIN_BACKUP_INTERVAL_MIN}–{MAX_BACKUP_INTERVAL_MIN} 分钟，最多留 {MIN_BACKUP_KEEP_COUNT}–{MAX_BACKUP_KEEP_COUNT} 份。改完立刻生效，不用重启。
        </p>
        <p className="settings-note">「手动立即备份」会把设置和对话存成一个文件，存到哪儿由你选；「导入备份」会用文件里的内容覆盖现在的全部数据，导入前想清楚。「上次备份」显示最近一次成功的时间（只算本次开机以来）。</p>
        {/* V1.8.5：手动导出会清空模型 API Key（文件会离开本机，Key 留着等于送人）；
            自动备份留在本机、不打码，恢复后 Key 直接可用。这两条差别要提前讲清楚。 */}
        <p className="settings-note">
          手动导出的备份<strong>不含模型 API Key</strong>（文件可能发给别人，所以先清空）：用它恢复后要回「模型与 API」重新填 Key。自动备份只留在你自己的电脑上、不清空，恢复后 Key 直接能用。
        </p>

        {/* 恢复历史备份：先预览，再覆盖（本轮新增） */}
        <div className="set-divider" />
        <div className="set-field">
          <span className="set-label">恢复历史备份</span>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void loadBackupList()}
            disabled={working}
          >
            {backupList === null ? '查看可恢复的备份' : '刷新列表'}
          </button>
        </div>
        <p className="settings-note">
          这些是本机自动备份。点「预览并恢复」会先列出这份备份里有什么（备份时间、文件大小、会话数、提示词数、便签数），<strong>确认后才会覆盖</strong>现在的数据。
        </p>
        {backupListError && (
          <p className="settings-note backup-msg" data-phase="error">
            读取备份列表失败：{backupListError}
          </p>
        )}
        {backupList !== null && backupList.length === 0 && !backupListError && (
          <p className="settings-note backup-msg" data-phase="cancel">
            还没有可恢复的备份。自动备份默认开启，用一会儿就会有了。
          </p>
        )}
        {backupList !== null && backupList.length > 0 && (
          <ul className="backup-restore-list">
            {backupList.map((entry) => (
              <li key={entry.file} className="backup-restore-row">
                <div className="backup-restore-main">
                  <span className="backup-restore-time">{formatBackupTime(entry.ts)}</span>
                  <span className="backup-restore-meta">
                    {formatBytes(entry.size)} · {describeBackupContents(entry)} · {backupSummaryLine(entry)}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setPreview(entry)}
                  disabled={working}
                >
                  预览并恢复
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* 恢复前预览卡：确认之前不动任何数据 */}
        {preview && (
          <div className="backup-preview" role="dialog" aria-label="恢复前预览">
            <p className="backup-preview-head">{backupPreviewHeadline(preview)}</p>
            <dl className="backup-preview-fields">
              {backupPreviewFields(preview).map((field) => (
                <div key={field.label} className="backup-preview-field">
                  <dt>{field.label}</dt>
                  <dd>{field.value}</dd>
                </div>
              ))}
            </dl>
            <p className="settings-note backup-preview-warn">{restoreConfirmText(preview)}</p>
            <div className="backup-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => void runRestore(preview)}
                disabled={working}
              >
                确认恢复（覆盖当前数据）
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setPreview(null)}
                disabled={working}
              >
                取消
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
