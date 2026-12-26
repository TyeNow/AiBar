/**
 * CommandPalette.tsx（新增 UI 面 → V1.2 快捷指令面板）：Spotlight 式命令面板浮层。
 * 监听主进程广播的 IPC.COMMAND_PALETTE（Alt+K / toggle-command-palette）切换开合；
 * 提供模糊检索的命令列表，键盘（↑↓/Enter/Esc）与鼠标均可操作；点击遮罩关闭。
 *
 * 唤起（两条链路并存）：
 * - 全局快捷键 settings.shortcuts.command（默认 Alt+K，设置 → 快捷键可录制）→ 主进程 openCommandPalette()
 * - 「/」热键：输入坞为空时按 / 由 Composer 转发 toggle-command-palette（/ 不写入输入框）；
 *   焦点不在输入控件时，本组件兜底监听 / 直接开合（仅实况窗，球窗 96×96 会裁切）
 *
 * 动作映射（与 WindowCommand / AiBarApi 契约一致）：
 * - 新建会话 → window.command({cmd:'new-session'})
 * - 打开历史 → show-live + ui-store.openHistory
 * - 课堂纪要 → show-live + ui-store.closePanel + teaching-store.openPanel('minutes')
 *     （Vbeta：实况窗「课堂」chip 删除后，教学面板改由命令面板直达）
 * - 打开设置 → window.command({cmd:'show-settings'})
 * - 切换主题 → settings.set({theme})（无 toggle-theme 命令，直接落盘）
 * - 更换模型 → 二级菜单：提供商 → 模型，落盘 baseUrl+model
 * - 引用屏幕 → window.aibar.app.quoteScreen()
 * - 导出/导入备份 → window.aibar.app.exportBackup()/importBackup()
 * - 查看引导 → show-live + ui-store.openOnboarding
 * - 出题 / 备课 / 翻译 / 总结 / 解释 / 润色 → AI 直达：指令文本自带明确意图，不经 P1 场景路由猜测；
 *     输入坞已有内容则包装后直接 send（翻译/总结/解释/润色复用 P3 快捷动作模板），
 *     为空则写入指令前缀并聚焦输入坞等待补充
 * - 导出会话 → window.aibar.app.exportSession(activeId, 'md')（无活跃会话时回落到历史抽屉）
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { IPC, type QuickAction } from '../../shared/types';
import { PROVIDER_PRESETS, findProviderPreset, sameOrigin } from '../../shared/providers';
import { useSessionStore } from '../stores/session-store';
import { useSettingsStore } from '../stores/settings-store';
import { useUiStore } from '../stores/ui-store';
import { useTeachingStore } from '../teaching/teaching-store';
/**
 * 命令清单、模糊检索与反馈话术已抽成纯函数（渲染层测试补强），
 * 组件只负责「怎么画」与真正的副作用调用。
 */
import {
  ROOT_COMMANDS,
  buildModelItems,
  buildProviderItems,
  exportBackupToast,
  exportSessionToast,
  filterCommands,
  importBackupToast,
  quoteScreenToast,
} from '../features/command-palette/logic';
import {
  IconNew,
  IconRecent,
  IconSettings,
  IconSearch,
  IconQuote,
  IconCopy,
  IconCheck,
  IconDownload,
} from './Icons';
import './CommandPalette.css';

interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  keywords: string[];
  icon?: ReactNode;
  /** 选中后是否保持面板打开（用于导航型命令，如进入二级菜单） */
  keepOpen?: boolean;
  /** 当前已选中的项（仅展示用） */
  current?: boolean;
  run: () => void;
}

// ============ AI 直达指令工具（不绕 P1 场景路由，指令文本自带明确意图） ============

/** 聚焦输入坞（实况窗 Composer 文本域）；下一帧执行，避免与面板卸载抢焦点 */
function focusComposer(): void {
  window.setTimeout(() => {
    const ta = document.querySelector<HTMLTextAreaElement>('.composer-input');
    if (!ta) return;
    ta.focus();
    const end = ta.value.length;
    ta.setSelectionRange(end, end);
  }, 0);
}

/**
 * AI 直达指令执行器：show-live 保证落地窗口可见后
 * - 输入坞已有内容 → 按 build 包装后直接发送（action 存在时叠加 P3 快捷动作模板）
 * - 输入坞为空 → 写入指令前缀并聚焦，用户补充后回车即发
 *
 * V1.11：命令面板是一个**独立的风格入口**（settings.answerStyle.command）。
 * 输入坞为空时发送是由 Composer 触发的（拿不到「来自命令面板」这个上下文），
 * 所以在 store 上挂一个待消费的 pendingEntry，让那一次回车也走命令面板那一套。
 */
function directAsk(build: (input: string) => string, action?: QuickAction): void {
  void window.aibar.window.command({ cmd: 'show-live' });
  const store = useSessionStore.getState();
  const input = store.input.trim();
  store.setPendingEntry('command');
  if (input) {
    const text = build(input);
    void store.send(action ? { text, action, entry: 'command' } : { text, entry: 'command' });
    return;
  }
  store.setInput(build(''));
  focusComposer();
}

/** 焦点元素是否为可输入控件 */
function isEditable(el: HTMLElement): boolean {
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/** 可输入控件当前文本（非输入控件返回空串） */
function editableValue(el: HTMLElement): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  return el.isContentEditable ? (el.textContent ?? '') : '';
}

type Mode = 'root' | 'model' | 'models';

export function CommandPalette(): JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [mode, setMode] = useState<Mode>('root');
  const [modelProvider, setModelProvider] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);
  /**
   * fix22：订阅当前模型。
   *
   * 旧实现只在 useMemo 里用 `useSettingsStore.getState().settings?.model` 取一次快照，
   * 而 useMemo 的依赖里没有 settings —— 于是面板开着的时候，外部（在设置页换了模型）
   * 改动的模型名不会反映到「当前模型 ✓」的标记上：勾选仍指着旧模型。
   * 老师据此又点一次旧模型，就等于把刚换好的设置又改回去。
   *
   * 改成订阅式：模型一变，列表立刻重算，勾选始终指向真值。
   */
  const currentModel = useSettingsStore((s) => s.settings?.model);

  // 订阅主进程广播的命令面板开关事件（每次事件翻转开合）
  useEffect(() => window.aibar.window.on(IPC.COMMAND_PALETTE, () => setOpen((o) => !o)), []);

  /**
   * 「/」兜底唤出：焦点不在输入控件（或输入控件为空）时按 / 直接开合。
   * Composer 已在输入坞为空时拦截并 preventDefault，此处靠 defaultPrevented 去重，避免重复触发；
   * 仅实况窗承载（球 / 迷你条窗口尺寸过小会裁切全屏浮层）。
   */
  useEffect(() => {
    if (open) return undefined;
    function onDocKeyDown(e: KeyboardEvent): void {
      if (e.defaultPrevented) return;
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.isComposing || e.keyCode === 229) return; // 输入法组字中不劫持
      if (window.aibar.role !== 'live') return;
      const el = document.activeElement as HTMLElement | null;
      if (el && isEditable(el) && editableValue(el).trim()) return;
      e.preventDefault();
      setOpen(true);
    }
    document.addEventListener('keydown', onDocKeyDown);
    return () => document.removeEventListener('keydown', onDocKeyDown);
  }, [open]);

  // 打开时重置状态并聚焦输入
  useEffect(() => {
    if (!open) return undefined;
    setQuery('');
    setMode('root');
    setModelProvider(null);
    setActive(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  // 根级命令（导航型 keepOpen 保持面板打开）
  // 清单本体（id / label / hint / keywords / 顺序）在 features/command-palette/logic.ts 里，
  // 这里只补上图标与执行体——文案与关键词只有一份，不会两处打架。
  const rootCommands = useMemo<PaletteCommand[]>(
    () => {
      const icons: Record<string, ReactNode> = {
        quiz: <IconNew size={16} />,
        lesson: <IconRecent size={16} />,
        translate: <IconQuote size={16} />,
        summarize: <IconCopy size={16} />,
        explain: <IconSearch size={16} />,
        polish: <IconCheck size={16} />,
        'export-session': <IconDownload size={16} />,
        'new-session': <IconNew size={16} />,
        history: <IconRecent size={16} />,
        'class-minutes': <IconRecent size={16} />,
        settings: <IconSettings size={16} />,
        theme: <IconSettings size={16} />,
        model: <IconQuote size={16} />,
        quote: <IconQuote size={16} />,
        export: <IconCopy size={16} />,
        import: <IconCopy size={16} />,
        onboarding: <IconRecent size={16} />,
      };
      const runners: Record<string, () => void> = {
        // —— AI 直达指令（自带明确指令文本，不绕场景引擎）——
        quiz: () =>
          directAsk((t) =>
            t
              ? `请围绕「${t}」出 10 道题（选择 / 填空 / 解答混合，难度递进），并附答案与简要解析。`
              : '请出题：',
          ),
        lesson: () =>
          directAsk((t) =>
            t
              ? `请为「${t}」设计一节课的备课方案：教学目标、重难点、教学流程（导入 / 讲授 / 练习 / 小结）、板书要点与课后作业。`
              : '请备课：',
          ),
        translate: () => {
          const lang = useSettingsStore.getState().settings?.translateTargetLang || '英文';
          directAsk((t) => (t ? t : `请翻译为${lang}：`), 'translate');
        },
        summarize: () =>
          directAsk((t) => (t ? t : '请总结：给出 3–5 条要点 + 一句话结论。'), 'summarize'),
        explain: () => directAsk((t) => (t ? t : '请解释：'), 'explain'),
        polish: () => directAsk((t) => (t ? t : '请润色：'), 'polish'),
        'export-session': () => {
          const id = useSessionStore.getState().activeId;
          if (!id) {
            // 无活跃会话：回落到历史抽屉让用户挑一条（那里可选 Markdown / PDF / Word）
            void window.aibar.window.command({ cmd: 'show-live' });
            useUiStore.getState().openHistory();
            return;
          }
          window.aibar.app.exportSession(id, 'md').catch((e: unknown) => {
            void window.aibar.app.toast(exportSessionToast(e));
          });
        },
        'new-session': () => {
          void window.aibar.window.command({ cmd: 'new-session' });
        },
        history: () => {
          void window.aibar.window.command({ cmd: 'show-live' });
          useUiStore.getState().openHistory();
        },
        settings: () => {
          void window.aibar.window.command({ cmd: 'show-settings' });
        },
        theme: () => {
          const s = useSettingsStore.getState().settings;
          if (!s) return;
          const next = s.theme === 'dark' ? 'light' : 'dark';
          // fix22：课堂只读模式下 set 会抛错（拦截后必须让调用方知道），这里吞掉避免 unhandled rejection
          void useSettingsStore.getState().set({ theme: next }).catch(() => undefined);
        },
        model: () => {
          setMode('model');
          setQuery('');
          setActive(0);
          inputRef.current?.focus();
        },
        quote: () => {
          // 原来这里 `void window.aibar.app.quoteScreen()` 把结果整个丢掉：
          // 截屏成功时附件由主进程广播 SHOT_READY 挂进 composer（已修），
          // 但失败时（受保护画面 / 没有屏幕源）用户就彻底没反馈——「点了没反应」。
          void (async () => {
            try {
              const path = await window.aibar.app.quoteScreen();
              const toast = quoteScreenToast({ ok: true, value: path });
              if (toast) await window.aibar.app.toast(toast);
            } catch (err) {
              const toast = quoteScreenToast({ ok: false, error: err });
              if (toast) await window.aibar.app.toast(toast);
            }
          })();
        },
        export: () => {
          // 导出结果原来也被丢掉：用户不知道存到哪了，失败时更是毫无提示。
          void (async () => {
            try {
              const path = await window.aibar.app.exportBackup();
              const toast = exportBackupToast({ ok: true, value: path });
              if (toast) await window.aibar.app.toast(toast);
            } catch (err) {
              const toast = exportBackupToast({ ok: false, error: err });
              if (toast) await window.aibar.app.toast(toast);
            }
          })();
        },
        import: () => {
          // 导入的是外部文件：选到非 AiBAR 的 JSON 时主进程会抛错，
          // 原来这里没有 catch → unhandled rejection，界面零反馈，用户以为导入成功了。
          void (async () => {
            try {
              const result = await window.aibar.app.importBackup();
              const toast = importBackupToast({ ok: true, value: result });
              if (toast) await window.aibar.app.toast(toast);
            } catch (err) {
              const toast = importBackupToast({ ok: false, error: err });
              if (toast) await window.aibar.app.toast(toast);
            }
          })();
        },
        'class-minutes': () => {
          // 教学面板与「待读堆 / 时间轴」共用 .tp-root，先收互斥浮层再开，避免两张叠在一起。
          useUiStore.getState().closePanel();
          void window.aibar.window.command({ cmd: 'show-live' });
          useTeachingStore.getState().openPanel('minutes');
        },
        onboarding: () => {
          void window.aibar.window.command({ cmd: 'show-live' });
          useUiStore.getState().openOnboarding();
        },
      };
      return ROOT_COMMANDS.map((c) => ({
        id: c.id,
        label: c.label,
        hint: c.hint,
        keywords: [...c.keywords],
        keepOpen: c.keepOpen,
        icon: icons[c.id],
        run: runners[c.id],
      }));
    },
    [],
  );

  // 按模式构建可选项列表（模糊过滤）
  const list = useMemo<PaletteCommand[]>(() => {
    if (mode === 'model') {
      return buildProviderItems(PROVIDER_PRESETS, query).map((it) => {
        const providerId = it.id.slice('provider-'.length);
        return {
          id: it.id,
          label: it.label,
          hint: it.hint,
          keywords: it.keywords,
          icon: <IconSettings size={16} />,
          keepOpen: it.keepOpen,
          run: () => {
            const preset = findProviderPreset(providerId);
            if (preset && preset.models.length > 0) {
              setModelProvider(preset.id);
              setMode('models');
              setQuery('');
              setActive(0);
              inputRef.current?.focus();
            } else {
              // 自定义/无预设模型：转设置页手动配置
              void window.aibar.window.command({ cmd: 'show-settings' });
              setOpen(false);
            }
          },
        };
      });
    }
    if (mode === 'models') {
      const prov = modelProvider ? findProviderPreset(modelProvider) : undefined;
      const models = prov?.models ?? [];
      const cur = currentModel;
      return buildModelItems(models, query, cur).map((it) => ({
        id: it.id,
        label: it.label,
        keywords: it.keywords,
        icon: it.current ? <IconCheck size={16} /> : <IconQuote size={16} />,
        current: it.current,
        run: () => {
          /**
           * fix22：换模型时若**换了服务商**（地址不同源），一并清空 API Key。
           * 否则旧服务商的 Key 会被发到新服务商的地址上（401 + Key 泄露）。
           * 同一服务商内部换模型（DeepSeek 的 deepseek-chat → deepseek-reasoner）不动 Key。
           */
          const st = useSettingsStore.getState();
          const cur = st.settings;
          const crossOrigin = Boolean(prov && cur && !sameOrigin(prov.baseUrl, cur.baseUrl));
          const patch = prov
            ? { baseUrl: prov.baseUrl, model: it.label, ...(crossOrigin ? { apiKey: '' } : {}) }
            : { model: it.label };
          // fix22：课堂只读拦截会抛错，这里吞掉避免 unhandled rejection
          void st.set(patch).catch(() => undefined);
          if (crossOrigin) {
            void window.aibar.app.toast({
              id: `cmd-model-key-cleared-${Date.now()}`,
              kind: 'info',
              title: '已切换服务商',
              message: 'API Key 已清空（两家服务商的 Key 不通用），请到设置里填写新服务商的 Key。',
              durationMs: 4000,
            });
          }
          setOpen(false);
        },
      }));
    }
    // 根级命令：按 label + 关键词做模糊过滤（检索口径与纯函数一致）
    return filterCommands(rootCommands, query);
  }, [query, mode, modelProvider, rootCommands, currentModel]);

  useEffect(() => {
    setActive(0);
  }, [query, mode, modelProvider]);

  useEffect(() => {
    itemRefs.current[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return <></>;

  function runCommand(cmd: PaletteCommand): void {
    cmd.run();
    if (!cmd.keepOpen) setOpen(false);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
    /**
     * V1.0.0-alpha 审查查出：原实现在**无结果**时 `list.length === 0`，
     * `Math.min(a+1, -1)` 会把 active 变成 -1 —— 高亮消失、按 Enter 什么都不发生
     * （既不执行也不关闭，连提示都没有）。老师会以为面板卡住了。
     */
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (list.length === 0) return;
      setActive((a) => Math.min(a + 1, list.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.length === 0) return;
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const c = list[active];
      // 无结果时 Enter 不该静默：什么都不做但至少别让人以为按坏了（保持面板开着，让人改查询）
      if (!c) return;
      if (c) runCommand(c);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (mode !== 'root') {
        setMode('root');
        setModelProvider(null);
        setQuery('');
        setActive(0);
        inputRef.current?.focus();
      } else {
        setOpen(false);
      }
    } else if (e.key === 'Backspace' && mode !== 'root' && query === '') {
      e.preventDefault();
      setMode('root');
      setModelProvider(null);
      setActive(0);
      inputRef.current?.focus();
    }
  }

  function backToRoot(): void {
    setMode('root');
    setModelProvider(null);
    setQuery('');
    setActive(0);
    inputRef.current?.focus();
  }

  return (
    <div className="cp-overlay" onMouseDown={() => setOpen(false)}>
      <div
        className="cp-panel"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
      >
        <div className="cp-input-row">
          <IconSearch size={16} />
          <input
            ref={inputRef}
            className="cp-input"
            placeholder="输入命令…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            aria-label="命令搜索"
          />
        </div>
        {mode !== 'root' && (
          <div className="cp-subhead">
            <button className="cp-back" onMouseDown={(e) => { e.preventDefault(); backToRoot(); }}>
              ← 返回
            </button>
            <span className="cp-subtitle">{mode === 'model' ? '选择提供商' : '选择模型'}</span>
          </div>
        )}
        <div className="cp-list" role="listbox">
          {list.length === 0 && <div className="cp-empty">无匹配命令</div>}
          {list.map((c, i) => (
            <div
              key={c.id}
              ref={(el) => { itemRefs.current[i] = el; }}
              role="option"
              aria-selected={i === active}
              className={`cp-item ${i === active ? 'cp-active' : ''} ${c.current ? 'cp-current' : ''}`}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                runCommand(c);
              }}
            >
              <span className="cp-item-icon">{c.icon}</span>
              <span className="cp-item-label">{c.label}</span>
              {c.hint && <span className="cp-item-hint">{c.hint}</span>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
