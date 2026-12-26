/**
 * 设置页通用控件（V1.8 T02 拆分：从 SettingsWindow.tsx「—— 控件 ——」与「快捷键录制器」两段原样搬出）。
 * 所有组件签名、类名与交互行为一字未改；被多个分组共用，故留在共享文件而非随某个分组搬走。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { settingByLabel, uniqueSettingIdByLabel } from './registry';

/**
 * Vbeta：描述与 id 都只从 registry 读，控件不再各自手抄一份说明。
 * - 调用方显式传了 `desc` / `settingId` 时以调用方为准（有些行文案更具体）；
 * - 否则按可见 label 反查登记项自动补齐；
 * - label 一条对不上就原样留空，绝不硬塞一句不相关的说明。
 */
function autoDesc(label: string, desc?: string): string {
  return desc ?? settingByLabel(label)?.description ?? '';
}

function autoId(label: string, settingId?: string): string | undefined {
  return settingId ?? uniqueSettingIdByLabel(label);
}

/* —— 控件 —— */

function Toggle({
  label,
  desc,
  checked,
  onChange,
  settingId,
}: {
  label: string;
  desc?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  /**
   * 可选：设置项稳定 id（与 settings/registry.ts 对应）。
   * 只作为 `data-setting-id` 挂到行上，供 `scripts/audit-visibility.cjs`
   * 判断「这一项到底有没有真的画出来」；不参与样式与逻辑。
   */
  settingId?: string;
}): JSX.Element {
  const text = autoDesc(label, desc);
  return (
    <label className="set-toggle" data-setting-id={autoId(label, settingId)}>
      <div className="set-toggle-text">
        <div className="set-label">{label}</div>
        {text && <div className="set-desc">{text}</div>}
      </div>
      <button
        type="button"
        className={`switch ${checked ? 'switch-on' : ''}`}
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
      >
        <span className="switch-knob" />
      </button>
    </label>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  settingId,
}: {
  value: T;
  options: Array<{ value: T; label: string; swatch?: string }>;
  onChange: (v: T) => void;
  /** Vbeta：所属设置项的可见标题，用于自动挂 data-setting-id（通常外层 DescField 已经带了） */
  label?: string;
  settingId?: string;
}): JSX.Element {
  return (
    <div className="segmented" data-setting-id={label ? autoId(label, settingId) : settingId}>
      {options.map((o) => (
        <button
          key={o.value}
          className={`seg-item ${value === o.value ? 'seg-active' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.swatch ? <span className="seg-swatch" style={{ background: o.swatch }} aria-hidden /> : null}
          {o.label}
        </button>
      ))}
    </div>
  );
}

function TextField({
  label,
  value,
  onChange,
  password,
  placeholder,
  settingId,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  password?: boolean;
  placeholder?: string;
  settingId?: string;
}): JSX.Element {
  return (
    <div className="set-field" data-setting-id={autoId(label, settingId)}>
      <span className="set-label">{label}</span>
      <input
        className="text-input"
        type={password ? 'password' : 'text'}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/**
 * 把整数钳制到 [min, max]：非有限数（NaN / Infinity）回落 fallback，避免出现 0 或负数落盘。
 */
function clampInt(raw: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(raw)) return Math.min(Math.max(fallback, min), max);
  const rounded = Math.round(raw);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

/**
 * 整数字段：输入过程中只接受合法区间内的值（避免边打字边被钳制打断），
 * 失焦时统一钳制到 [min, max]，空值/非法值回落到当前值。
 */
function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  suffix,
  onChange,
  settingId,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onChange: (v: number) => void;
  settingId?: string;
}): JSX.Element {
  const [draft, setDraft] = useState(String(value));

  // 外部值变化（切换分组 / 主进程广播）时同步草稿
  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  /** 失焦提交：钳制区间并回填合法草稿 */
  const commit = (raw: string): void => {
    const parsed = Number.parseInt(raw, 10);
    const next = clampInt(parsed, min, max, value);
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <div className="set-field" data-setting-id={autoId(label, settingId)}>
      <span className="set-label">
        {label}
        {suffix ? <span className="set-field-suffix">{suffix}</span> : null}
      </span>
      <input
        className="text-input num-input"
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          const parsed = Number.parseInt(raw, 10);
          // 仅在完全落在区间内时即时写回，避免输入 "1" 途中被钳成 min
          if (raw !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max) {
            if (parsed !== value) onChange(parsed);
          }
        }}
        onBlur={(e) => commit(e.target.value)}
      />
    </div>
  );
}

/** 带说明文字的字段行：左侧标题 + 说明，右侧放控件（窄窗下控件不溢出） */
function DescField({
  label,
  desc,
  children,
  settingId,
}: {
  label: string;
  desc?: string;
  children: ReactNode;
  settingId?: string;
}): JSX.Element {
  const text = autoDesc(label, desc);
  return (
    <div className="set-field set-field-desc" data-setting-id={autoId(label, settingId)}>
      <span className="set-field-text">
        <span className="set-label">{label}</span>
        {text ? <span className="set-desc">{text}</span> : null}
      </span>
      <span className="set-field-control">{children}</span>
    </div>
  );
}

/** 下拉字段（v1.0.3 提供商 / 模型选择）：样式与 text-input 对齐 */
function SelectField({
  label,
  value,
  options,
  onChange,
  settingId,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
  settingId?: string;
}): JSX.Element {
  return (
    <div className="set-field" data-setting-id={autoId(label, settingId)}>
      <span className="set-label">{label}</span>
      <select
        className="text-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </div>
  );
}

function SliderField({
  label,
  value,
  min,
  max,
  step,
  onChange,
  settingId,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  settingId?: string;
}): JSX.Element {
  return (
    <div className="set-field" data-setting-id={autoId(label, settingId)}>
      <span className="set-label">
        {label}（{value}）
      </span>
      <input
        className="slider"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

/* —— 快捷键录制器 —— */

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'OS']);

/** 把一次 keydown 转成 Electron accelerator 字符串，例如 Control+Alt+S */
/**
 * 键盘事件 → Electron accelerator。
 *
 * V1.0.0-alpha 审查查出的两个问题：
 *
 * 1. **方向键会产出非法 accelerator**。`e.key` 对方向键是 `ArrowLeft` / `ArrowUp` / …
 *    而 Electron 只认 `Left` / `Up` / `Right` / `Down`。录音得到 `Control+ArrowLeft`，
 *    `globalShortcut.register` 失败 → 设置页弹出「多半是已经被系统或其它软件占用了」
 *    ——**错误归因**，老师怎么换方向键都"冲突"，永远修不好。
 * 2. **`Dead` / `Unidentified` / 中文等非 ASCII 键**会被记成 `Control+中` 这类东西，
 *    同样注册不上，且同样被误报成"被占用"。
 *
 * 现在的口径：能映射的映射成 Electron 认的名字；映射不了的返回空串，
 * 由调用方提示「这个键不能做快捷键」，而不是让它变成一个假的冲突。
 */
function keyToAccelerator(e: KeyboardEvent): string {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Meta');
  const key = acceleratorKeyOf(e.key);
  // 映射不出来（输入法组合键、Dead、Unidentified、中文…）→ 空串，交给调用方提示
  if (!key) return '';
  return [...mods, key].join('+');
}

/** 单个按键 → Electron 认的 key 名；认不出来返回空串 */
function acceleratorKeyOf(raw: string): string {
  if (!raw) return '';
  /** 方向键：`e.key` 是 Arrow*，Electron 只认去掉前缀的名字 */
  const arrows: Record<string, string> = {
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
  };
  if (arrows[raw]) return arrows[raw];
  if (raw === ' ') return 'Space';
  if (raw === 'Escape') return 'Esc';
  if (raw === 'Enter') return 'Return';
  if (raw === 'Backspace') return 'Backspace';
  if (raw === 'Delete') return 'Delete';
  if (raw === 'Tab') return 'Tab';
  if (raw === 'Home') return 'Home';
  if (raw === 'End') return 'End';
  if (raw === 'PageUp') return 'PageUp';
  if (raw === 'PageDown') return 'PageDown';
  // 输入法组合过程 / 无法识别的键：不能做快捷键
  if (raw === 'Dead' || raw === 'Unidentified' || raw === 'Process' || raw === 'Compose') return '';
  // 单字符：只接受 ASCII 可见字符（中文等非 ASCII 注册不上，且会被误报成冲突）
  if (raw.length === 1) {
    if (!/^[\x20-\x7e]$/.test(raw)) return '';
    return raw.toUpperCase();
  }
  // 其余 F1–F24 / 媒体键等：Electron 认原名，但必须全是 ASCII
  if (/^[A-Za-z0-9]+$/.test(raw)) return raw;
  return '';
}

/** 单条快捷键：点击武装后，下一次 keydown 录制 accelerator；空字符串表示禁用。 */
function ShortcutRecorder({
  value,
  onRecord,
}: {
  value: string;
  onRecord: (v: string) => void;
}): JSX.Element {
  const [armed, setArmed] = useState(false);
  const [hint, setHint] = useState('');
  const cbRef = useRef(onRecord);
  cbRef.current = onRecord;

  useEffect(() => {
    if (!armed) return;
    setHint('');
    const handler = (e: KeyboardEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setArmed(false);
        return;
      }
      // 仅按下修饰键时等待真正的按键
      if (MODIFIER_KEYS.has(e.key)) return;
      // BUG A 修复：拒绝无修饰键的裸键——这些会注册为全局快捷键，劫持其它程序的正常输入
      if (!e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        setHint('请配合修饰键 (Ctrl/Alt/Shift)');
        return;
      }
      setHint('');
      const accel = keyToAccelerator(e);
      /**
       * V1.0.0-alpha：映射不出合法 accelerator 时**不要说成"被占用"**。
       *
       * 旧行为会把这个键原样写进设置，主进程 `register` 失败后设置页弹
       * 「多半是已经被系统或其它软件占用了」—— 老师换任何方向键都"冲突"，永远修不好。
       * 真实原因只是这个键 Electron 不认。所以在这里就拦住并说清。
       */
      if (!accel) {
        setHint('这个键不能做快捷键，请换一个');
        return;
      }
      cbRef.current(accel);
      setArmed(false);
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [armed]);

  return (
    <div className="shortcut-row">
      <button
        type="button"
        className={`shortcut-recorder ${armed ? 'armed' : ''} ${value ? '' : 'empty'}`}
        onClick={() => setArmed((a) => !a)}
        title={armed ? '按下按键以录制，Esc 取消' : '点击录制快捷键'}
      >
        {armed ? (hint || '按下按键…') : value || '未设置'}
      </button>
      {value && !armed && (
        <button
          type="button"
          className="shortcut-clear"
          title="清除（禁用该快捷键）"
          onClick={() => onRecord('')}
        >
          ×
        </button>
      )}
    </div>
  );
}

export {
  Toggle,
  Segmented,
  TextField,
  NumberField,
  DescField,
  SelectField,
  SliderField,
  ShortcutRecorder,
  clampInt,
  keyToAccelerator,
};
