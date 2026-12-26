/**
 * 快捷键分组（V1.8 T02 拆分：从 SettingsWindow.tsx 原样搬出，逻辑一字未改）。
 * 录制态由 ShortcutRecorder 内部维护，本组件只负责四条快捷键的读写。
 *
 * 决策 #49（UI 部分）：注册失败的快捷键要标红 + 给一句人话提示，**由老师自己改成别的组合**
 * （产品口径：冲突不自动改，保持老师熟悉的那套 Alt 组合；改不改、改成什么，交给老师决定）。
 *
 * V1.11：这里接上了真实数据 —— 订阅主进程广播的 `IPC.SHORTCUTS_STATUS`
 * （载荷形状见 `shared/types.ts` 的 `ShortcutsStatus`，主进程每次重绑快捷键后广播一次）。
 * 判据收紧成「**只有明确 false 才算冲突**」：事件没来 / 字段缺失 / 值为 true 一律不标红，
 * 于是「主进程还没广播」和「真的冲突」这两种情况不会被混为一谈，不会假报警。
 */
import { Fragment, useEffect, useState } from 'react';
import { IPC, type Settings, type ShortcutsStatus } from '../../../shared/types';
import { ShortcutRecorder } from './controls';
import type { GroupProps } from './types';

type ShortcutKey = 'live' | 'screenshot' | 'quickAsk' | 'command';

/** 四条快捷键的注册结果快照；键不存在 = 状态未知（按无冲突处理） */
type RegisterState = Partial<Record<ShortcutKey, boolean>>;

/**
 * 冲突提示文案（说人话，不写技术黑话）。
 * 「占用」这两个字老师看得懂，「accelerator 注册失败」看不懂。
 */
const CONFLICT_HINT =
  '这个组合键没生效——多半是已经被系统或其它软件占用了。请点右边重新录一个（比如换成 Ctrl 开头），录完立刻生效。';

export function Shortcuts({ s, set }: GroupProps): JSX.Element {
  /**
   * 注册结果（真实数据）。
   * 初始为空对象 = 状态未知 = 不标红；收到广播后按里面的 false 标红。
   */
  const [registerState, setRegisterState] = useState<RegisterState>({});

  useEffect(() => {
    // 与主进程广播同构的订阅（返回退订函数，卸载即解绑，不会泄漏监听）
    return window.aibar.window.on(IPC.SHORTCUTS_STATUS, (p: ShortcutsStatus) => {
      // 脏包兜底：拿到的不是对象就当没收到，绝不因为一条坏数据把四行全标红
      if (!p || typeof p !== 'object') return;
      setRegisterState({
        live: p.live,
        screenshot: p.screenshot,
        quickAsk: p.quickAsk,
        command: p.command,
      });
    });
  }, []);

  const defs: Array<{ key: ShortcutKey; label: string }> = [
    { key: 'live', label: '打开实况窗' },
    { key: 'screenshot', label: '截图提问' },
    { key: 'quickAsk', label: '快问快答' },
    { key: 'command', label: '命令面板' },
  ];
  const record = (key: ShortcutKey) => (val: string): void => {
    const next = { ...s.shortcuts };
    next[key] = val;
    void set({ shortcuts: next });
  };
  return (
    <div className="settings-scroll">
      <p className="settings-note">点右边的按钮，再按下你想用的组合键，就录好了；清空成「未设置」＝这个快捷键不启用。录完立刻生效，不用重启。</p>
      {defs.map((d) => {
        // 决策 #49：只有明确 false 才标红 + 追加一句人话提示；其余情况 DOM 与改动前完全一致
        const failed = registerState[d.key] === false;
        return (
          <Fragment key={d.key}>
            <div className={failed ? 'set-row set-row-shortcut set-row-conflict' : 'set-row set-row-shortcut'}>
              <span className={failed ? 'set-label set-label-conflict' : 'set-label'}>{d.label}</span>
              <ShortcutRecorder value={s.shortcuts[d.key]} onRecord={record(d.key)} />
            </div>
            {failed && (
              <p className="settings-note set-conflict-hint">{CONFLICT_HINT}</p>
            )}
          </Fragment>
        );
      })}
      <div className="cmd-palette-hint">
        <span className="set-label">命令面板</span>
        <span className="cmd-palette-text">
          按 <span className="kbd">{s.shortcuts.command || 'Alt+K'}</span> 打开命令面板，直接搜功能或设置项，不用一层层点。
        </span>
      </div>
    </div>
  );
}
