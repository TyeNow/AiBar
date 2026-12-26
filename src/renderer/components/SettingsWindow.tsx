/**
 * SettingsWindow.tsx（D16，480×560）：设置窗。分组：通用 / 快捷键 / 模型与API / 外观 / 个性化 / 悬浮球 / 提示词 / 备份 / 关于。
 * V1.8 T02：本文件只保留「壳」——标题栏 + 左侧导航（含搜索）+ 右侧分组分叉；
 * 分组组件已整段搬到 components/settings/ 下，props 签名一字未改，此处仅负责挂载。
 * 决策 #48：「统计」分组已下线；决策 #56：接在「关于」页的用量小字也一并删除。
 *
 * R16（本轮）把「改一下就落盘」换成 **draft / committed 双状态**：
 * - `draft`：表单里正在改的那份（各分组拿到的 `s` 与 `set` 都指向它）；
 * - `committed`：已经落盘的那份（= settings-store 里的真值）。
 * 点「应用 / 确定」才把**真正变化的键**通过一次 `settings.set(patch)` 提交，
 * 点「取消 / Esc」整体丢弃，点「恢复默认」把行为参数回到出厂值（同样先进草稿，二次确认）。
 *
 * 为什么只提交变化的键：整表覆盖会把**别的窗口/主进程并发改过的字段**用一份更旧的
 * 快照冲掉（老师会看到「我改的设置自己变回去了」）。差分实现在 settings/diff.ts，纯函数可测。
 *
 * 为什么草稿要监听 store 广播：实况窗侧栏的「深色模式」「窗口置顶」也写同一份设置。
 * 没有本地改动时 draft 跟随 store 前推（外部改动立刻可见）；有本地改动时保留草稿，
 * 绝不用广播把老师正在敲的字冲掉。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { IPC, type Settings } from '../../shared/types';
import { useSettingsStore } from '../stores/settings-store';
import { BackupPanel } from './BackupPanel';
import { IconClose } from './Icons';
import { General } from './settings/GeneralGroup';
import { Shortcuts } from './settings/ShortcutsGroup';
import { Model } from './settings/ModelGroup';
import { Appearance } from './settings/AppearanceGroup';
import { Personal } from './settings/PersonalGroup';
import { ClassIslandGroup } from './settings/ClassIslandGroup';
import { BallGroup } from './settings/BallGroup';
import { Prompts } from './settings/PromptsGroup';
import { CoursewareGroup } from './settings/CoursewareGroup';
import { About } from './settings/AboutGroup';
import {
  NAV_SECTIONS,
  isSectionPinned,
  normalizeGroup,
  type BackupStatusPayload,
  type Group,
  type NavSection,
} from './settings/types';
import { applyPatch, diffPatch, isDirty, submitErrorText, unsavedPromptText } from './settings/diff';
import { RESET_CONFIRM, resetPatch } from './settings/defaults';
import { SETTINGS_REGISTRY } from './settings/registry';
import { GroupIntro } from './settings/SettingHelp';
import './SettingsWindow.css';

/**
 * V1.7：分组顺序按使用频率排——老师最常用的是通用、模型与 API、提示词，
 * 其次课堂模式与备份；快捷键/个性化/悬浮球往后放，关于垫底。
 * keywords 供顶部搜索框命中（搜「api」也能跳到模型与 API）。
 * 决策 #48：「统计」分组已删除；其 keywords（用量/次数）曾挂在「关于」上，决策 #56 一并下架。
 */
const SECTIONS: NavSection[] = NAV_SECTIONS;

/** 确认浮层要问的事：切页 / 关窗 / 恢复默认（三种都用同一个两按钮卡片画） */
type ConfirmKind =
  | { kind: 'nav'; target: Group }
  | { kind: 'close' }
  | { kind: 'reset' }
  | null;

export function SettingsWindow(): JSX.Element {
  /** committed：settings-store 里的真值（主进程落盘的那份） */
  const settings = useSettingsStore((s) => s.settings);
  const commitSettings = useSettingsStore((s) => s.set);
  // V1.8.5 深链：主进程创建设置窗时会把目标分组写进 URL（?group=model）。
  // 这是「第一次打开就落在指定分组」的唯一确定性办法——事件广播来不及订阅会被丢掉。
  // 非法值由 normalizeGroup 回落到「通用」，不会白屏。
  const [group, setGroup] = useState<Group>(() =>
    normalizeGroup(new URLSearchParams(window.location.search).get('group') ?? ''),
  );
  const [backupStatus, setBackupStatus] = useState<BackupStatusPayload | null>(null);
  /** V1.7 设置项搜索：项目一多就必须能搜，这里按分组标题 + 关键词过滤导航 */
  const [query, setQuery] = useState('');
  /**
   * V1.8.5 分区折叠：只记「用户手动展开过的分区标题」（标题在 NAV_SECTIONS 内唯一）。
   * 默认空数组＝除「常用」外全部收起，首次进设置只看到最重要的三项。
   */
  const [expandedSections, setExpandedSections] = useState<string[]>([]);

  /** R16 表单草稿；null 表示还没从 store 同步过（首帧） */
  const [draft, setDraft] = useState<Settings | null>(null);
  /** 上一次同步进 draft 的 committed 快照：用来判断「草稿是否被本地改过」 */
  const lastCommittedRef = useRef<Settings | null>(null);
  /** 应用进行中（防连点：两次提交会把同一份补丁发两遍） */
  const [applying, setApplying] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmKind>(null);

  /* —— 草稿同步：无本地改动 → 跟随 store；有本地改动 → 保留，绝不覆盖 —— */
  useEffect(() => {
    if (!settings) return;
    const last = lastCommittedRef.current;
    lastCommittedRef.current = settings;
    setDraft((prev) => {
      if (!prev) return settings;
      // 上一次基线还在、且草稿相对它有改动 → 老师正在改，广播不许覆盖
      if (last && isDirty(last, prev)) return prev;
      return settings;
    });
  }, [settings]);

  const filteredSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SECTIONS;
    /* 第一轮：只按分组名 / 关键词 / 页头说明匹配（口径窄，结果精确） */
    const narrow = SECTIONS.map((sec) => ({
      ...sec,
      items: sec.items.filter(
        (it) =>
          it.label.toLowerCase().includes(q) ||
          (it.keywords ?? []).some((k) => k.toLowerCase().includes(q)) ||
          (it.summary ?? '').toLowerCase().includes(q),
      ),
    })).filter((sec) => sec.items.length > 0);
    if (narrow.length > 0) return narrow;

    /*
     * 第二轮兜底：搜「100% 精确」「指纹」「Gitee」这类只出现在某个设置项说明里的词。
     * 描述源在 registry，不另维护一份搜索词表。
     * 分两轮是为了不让「api」被一堆「不上传 API Key」的说明炸成一屏分组——
     * 有明确命中的分组时，就只给这些分组。
     */
    return SECTIONS.map((sec) => ({
      ...sec,
      items: sec.items.filter((it) =>
        SETTINGS_REGISTRY.some(
          (d) =>
            d.group === it.key &&
            (d.label.toLowerCase().includes(q) ||
              d.description.toLowerCase().includes(q) ||
              d.id.toLowerCase().includes(q)),
        ),
      ),
    })).filter((sec) => sec.items.length > 0);
  }, [query]);

  /* Vbeta：给当前分组里所有还没写说明的设置行补齐描述（挂载点在 GroupIntro，描述源在 registry） */

  // 订阅备份状态广播（自动备份进度/结果；手动备份由主进程同步广播 auto=false）
  // 订阅挂在常驻的设置窗根节点上，切分组不会丢掉最后一条状态
  useEffect(() => {
    const off = window.aibar.app.onBackupStatus((payload) => {
      setBackupStatus(payload);
    });
    return () => {
      off();
    };
  }, []);

  // V1.8.5 深链订阅：主进程收到 { cmd: 'show-settings', group } 后把目标分组推过来
  // （报错条的「去填写」等入口靠它一步跳到「模型与 API」，而不是丢在「通用」让老师自己翻 11 项）。
  // 分组键来自主进程的宽松字符串，所以必须过 normalizeGroup：非法值回落「通用」，永远点不出白屏。
  useEffect(() => {
    const off = window.aibar.window.on(IPC.SETTINGS_NAVIGATE, ({ group: next }) => {
      setGroup(normalizeGroup(next));
    });
    return () => {
      off();
    };
  }, []);

  /** 展开/收起某个分区（折叠状态不持久化：下次进设置仍从「常用三项」开始） */
  const toggleSection = (title: string): void => {
    setExpandedSections((prev) =>
      prev.includes(title) ? prev.filter((t) => t !== title) : [...prev, title],
    );
  };

  const searching = query.trim().length > 0;

  /**
   * R16 提交：只发变化的键。
   *
   * 返回 true = 已落盘（或本来就没有改动），false = 失败（草稿原样留着，老师可重试）。
   * 失败**必须**给原因：静默丢弃一次保存，比报错更坏——老师以为已经保存了。
   */
  const applyDraft = useCallback(async (): Promise<boolean> => {
    const base = useSettingsStore.getState().settings;
    if (!base || !draft) return true;
    const patch = diffPatch(base, draft);
    if (!patch) {
      void window.aibar.app.toast({
        id: `settings-apply-noop-${Date.now()}`,
        kind: 'info',
        message: '没有需要保存的改动',
        durationMs: 2000,
      });
      return true;
    }
    setApplying(true);
    try {
      await commitSettings(patch);
      const next = useSettingsStore.getState().settings;
      if (next) {
        lastCommittedRef.current = next;
        setDraft(next);
      }
      const changed = Object.keys(patch).length;
      void window.aibar.app.toast({
        id: `settings-apply-ok-${Date.now()}`,
        kind: 'success',
        title: '设置已保存',
        message: `本次提交 ${changed} 项改动`,
        durationMs: 2500,
      });
      return true;
    } catch (err) {
      void window.aibar.app.toast({
        id: `settings-apply-fail-${Date.now()}`,
        kind: 'error',
        title: '设置没保存成功',
        message: `原因：${submitErrorText(err)}。改动还在草稿里，可以重试。`,
        durationMs: 6000,
      });
      return false;
    } finally {
      setApplying(false);
    }
  }, [commitSettings, draft]);

  /** 关窗（真正的 hide；主进程负责把窗口藏起来） */
  const closeWindow = useCallback((): void => {
    void window.aibar.window.command({ cmd: 'close-settings' });
  }, []);

  /** R16「取消」：丢弃未保存改动并关闭 */
  const discardAndClose = useCallback((): void => {
    const base = useSettingsStore.getState().settings;
    if (base) {
      lastCommittedRef.current = base;
      setDraft(base);
    }
    closeWindow();
  }, [closeWindow]);

  /** R16「确定」：保存并关闭；保存失败就**别关**（否则改动会随窗口一起消失） */
  const okAndClose = useCallback(async (): Promise<void> => {
    if (await applyDraft()) closeWindow();
  }, [applyDraft, closeWindow]);

  /** 点标题栏 X：有未保存改动先问一句 */
  const requestClose = useCallback((): void => {
    const base = useSettingsStore.getState().settings;
    if (base && draft && isDirty(base, draft)) setConfirm({ kind: 'close' });
    else closeWindow();
  }, [draft, closeWindow]);

  /** 切分组：有未保存改动先问一句（不带提示就丢改动＝老师的活白干） */
  const requestGroup = useCallback(
    (next: Group): void => {
      if (next === group) return;
      const base = useSettingsStore.getState().settings;
      if (base && draft && isDirty(base, draft)) setConfirm({ kind: 'nav', target: next });
      else setGroup(next);
    },
    [draft, group],
  );

  /** 确认浮层里的「放弃改动」：回滚草稿，再执行被拦下的动作 */
  const dropDraftAndContinue = useCallback((): void => {
    const base = useSettingsStore.getState().settings;
    if (base) {
      lastCommittedRef.current = base;
      setDraft(base);
    }
    if (confirm?.kind === 'nav') setGroup(confirm.target);
    if (confirm?.kind === 'close') closeWindow();
    setConfirm(null);
  }, [confirm, closeWindow]);

  /**
   * 恢复默认：二次确认 → 把「与默认值不同」的键写进草稿。
   *
   * 只进草稿、不直接落盘：老师点错了还能「取消」整体回滚。
   * 不重置 API Key / 提示词等资产字段（见 settings/defaults.ts 的说明）。
   */
  const doResetDefaults = useCallback((): void => {
    const cur = useSettingsStore.getState().settings;
    const base = draft ?? cur;
    if (!base) return;
    setDraft(applyPatch(base, resetPatch(base)));
    setConfirm(null);
    void window.aibar.app.toast({
      id: `settings-reset-${Date.now()}`,
      kind: 'info',
      message: '已恢复默认（还没保存）——点「应用」或「确定」生效，点「取消」可整体丢弃',
      durationMs: 4000,
    });
  }, [draft]);

  /* —— R16 键盘：Ctrl+Enter 应用、Esc 取消 —— */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // 确认浮层开着时，键盘归浮层（Esc 由它自己处理），避免一次 Esc 同时关两层
      if (confirm) return;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void applyDraft();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        discardAndClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [applyDraft, discardAndClose, confirm]);

  if (!settings || !draft) {
    return <div className="settings-empty">加载中…</div>;
  }

  const pendingKeys = diffPatch(settings, draft);
  const dirtyCount = pendingKeys ? Object.keys(pendingKeys).length : 0;
  const dirty = dirtyCount > 0;

  /**
   * 分组拿到的 `set` 只改草稿（同步生效、不落盘）。
   *
   * 保留 `Promise<void>` 签名是为了让 9 个分组组件一行都不用改：
   * 它们全都是 `void set({...})`，谁也不必知道后面是「立刻落盘」还是「先进草稿」。
   */
  const setDraftPatch = (p: Partial<Settings> | ((prev: Settings) => Partial<Settings>)): Promise<void> => {
    setDraft((cur) => (cur ? applyPatch(cur, p) : cur));
    return Promise.resolve();
  };

  return (
    <div className="settings-root">
      <div className="settings-titlebar" style={{ WebkitAppRegion: 'drag' } as CSSProperties}>
        <span className="settings-title">
          设置
          {dirty && (
            <span className="settings-dirty-dot" title={`${dirtyCount} 项改动还没保存`} aria-hidden />
          )}
        </span>
        <button
          className="tb-btn"
          title={dirty ? '关闭（有未保存改动）' : '关闭'}
          style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
          onClick={requestClose}
        >
          <IconClose size={16} />
        </button>
      </div>
      <div className="settings-body">
        <nav className="settings-nav">
          {/* 顶部搜索：直接过滤分组，命中为空时给出「没找到」而不是空白 */}
          <div className="settings-search">
            <input
              className="text-input settings-search-input"
              placeholder="搜索设置…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="搜索设置"
            />
          </div>
          {filteredSections.length === 0 && (
            <p className="settings-note settings-search-empty">没有匹配的分组</p>
          )}
          {filteredSections.map((sec) => {
            /*
             * V1.8.5 折叠三态（顺序即优先级）：
             * ① 「常用」/「课堂」常显——fix7 把「课件」挪进了「课堂」，
             *    这两个分区若还折叠，「课件」就退化成要点两下才看得到（N05 修过的缺陷）；
             * ② 搜索中一律展开——命中项显示在收起的分区里等于「搜了也看不见」，
             *    所以搜索时干脆不提供折叠（标题也退回纯文本），结果一览无余；
             * ③ 当前高亮项所在分区不许收起——否则用户在导航里看不到自己正在哪一页，
             *    深链（如「去填写」→ 模型与 API）跳进来时更是必须立刻可见。
             */
            const collapsible =
              !isSectionPinned(sec.title) &&
              !searching &&
              !sec.items.some((it) => it.key === group);
            const open = !collapsible || expandedSections.includes(sec.title);
            return (
              <div className="nav-section" key={sec.title}>
                {collapsible ? (
                  <button
                    type="button"
                    className="nav-section-title nav-section-toggle"
                    aria-expanded={open}
                    onClick={() => toggleSection(sec.title)}
                  >
                    <span className="nav-caret" aria-hidden="true">
                      ▸
                    </span>
                    <span className="nav-section-name">{sec.title}</span>
                  </button>
                ) : (
                  /* 常显分区（「常用」/搜索中/当前项所在分区）：保留指示符位置但不画箭头，
                     让所有分区标题的文字左边缘对齐 */
                  <div className="nav-section-title">
                    <span className="nav-caret" aria-hidden="true" />
                    <span className="nav-section-name">{sec.title}</span>
                  </div>
                )}
                {open &&
                  sec.items.map((n) => (
                    <button
                      key={n.key}
                      className={`nav-item ${group === n.key ? 'nav-active' : ''}`}
                      onClick={() => requestGroup(n.key)}
                    >
                      {n.label}
                    </button>
                  ))}
              </div>
            );
          })}
        </nav>
        <div className="settings-content">
          <GroupIntro group={group} />
          {group === 'general' && (
            <General s={draft} set={setDraftPatch} backupStatus={backupStatus} onNavigate={requestGroup} />
          )}
          {group === 'shortcuts' && <Shortcuts s={draft} set={setDraftPatch} />}
          {/* N05：课件改动幅度。分组内容不折叠、不条件渲染——默认配置下必须直接可见 */}
          {group === 'courseware' && <CoursewareGroup s={draft} set={setDraftPatch} />}
          {group === 'model' && <Model s={draft} set={setDraftPatch} />}
          {group === 'appearance' && <Appearance s={draft} set={setDraftPatch} />}
          {group === 'personal' && <Personal s={draft} set={setDraftPatch} />}
          {group === 'classisland' && <ClassIslandGroup s={draft} set={setDraftPatch} />}
          {group === 'ball' && <BallGroup s={draft} set={setDraftPatch} />}
          {group === 'prompts' && <Prompts s={draft} set={setDraftPatch} />}
          {group === 'backup' && <BackupPanel s={draft} set={setDraftPatch} backupStatus={backupStatus} />}
          {group === 'about' && <About s={draft} />}
        </div>
      </div>

      {/*
        R16 底部固定操作条：应用 / 确定 / 取消 / 恢复默认。
        顺序按「破坏性从左到右递减」排：恢复默认最左、离确定最远，误点的代价最小。
      */}
      <div className="settings-actionbar" role="toolbar" aria-label="设置操作">
        <button type="button" className="set-btn set-btn-ghost" onClick={() => setConfirm({ kind: 'reset' })}>
          恢复默认
        </button>
        <span className="set-actionbar-spacer" />
        {dirty && (
          <span className="set-actionbar-dirty" aria-live="polite">
            {dirtyCount} 项未保存
          </span>
        )}
        <button type="button" className="set-btn" onClick={discardAndClose}>
          取消
        </button>
        <button
          type="button"
          className="set-btn"
          disabled={applying}
          title="保存并生效，窗口不关（Ctrl+Enter）"
          onClick={() => void applyDraft()}
        >
          {applying ? '应用中…' : '应用'}
        </button>
        <button
          type="button"
          className="set-btn set-btn-primary"
          disabled={applying}
          title="保存并关闭窗口"
          onClick={() => void okAndClose()}
        >
          确定
        </button>
      </div>

      {/* 二次确认（切页 / 关窗 / 恢复默认共用一张两按钮卡片） */}
      <SettingsConfirm
        open={confirm !== null}
        title={confirm?.kind === 'reset' ? RESET_CONFIRM.title : '有未保存的改动'}
        lines={
          confirm?.kind === 'reset'
            ? [...RESET_CONFIRM.body]
            : [unsavedPromptText(dirtyCount, confirm?.kind === 'nav' ? 'switch' : 'close')]
        }
        confirmText={
          confirm?.kind === 'reset'
            ? RESET_CONFIRM.confirmText
            : confirm?.kind === 'nav'
              ? '放弃改动并切换'
              : '放弃改动并关闭'
        }
        cancelText={confirm?.kind === 'reset' ? RESET_CONFIRM.cancelText : '留在本页'}
        tone={confirm?.kind === 'reset' ? 'danger' : 'warn'}
        onConfirm={() => {
          if (confirm?.kind === 'reset') doResetDefaults();
          else dropDraftAndContinue();
        }}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}

/* ============================================================ */
/* R16 二次确认卡片                                              */
/* ============================================================ */

/**
 * 两按钮确认卡（遮罩 + 居中）。
 *
 * 为什么不用 components/ConfirmModal：那个组件只有一个按钮（「知道了」），
 * 而恢复默认必须能「算了」；给它加 cancel 会改动别人维护的共享组件，
 * 也会波及它现有的 4 个调用点。这里自带一份，只在本窗口生效。
 */
function SettingsConfirm({
  open,
  title,
  lines,
  confirmText,
  cancelText,
  tone,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  lines: string[];
  confirmText: string;
  cancelText: string;
  tone: 'warn' | 'danger';
  onConfirm: () => void;
  onCancel: () => void;
}): JSX.Element | null {
  const okRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onCancel]);

  if (!open) return null;
  return (
    <div className="set-confirm-mask" role="presentation">
      <div className="set-confirm-card" role="dialog" aria-modal="true" aria-label={title} data-tone={tone}>
        <div className="set-confirm-title">{title}</div>
        <div className="set-confirm-body">
          {lines.map((t) => (
            <p key={t}>{t}</p>
          ))}
        </div>
        <div className="set-confirm-actions">
          <button type="button" className="set-btn" onClick={onCancel}>
            {cancelText}
          </button>
          <button
            type="button"
            ref={okRef}
            className={`set-btn ${tone === 'danger' ? 'set-btn-danger' : 'set-btn-primary'}`}
            onClick={onConfirm}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
