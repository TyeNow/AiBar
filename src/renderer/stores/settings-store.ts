/**
 * 设置镜像 store（T02）：启动拉取 settings、乐观写回、订阅广播；
 * 负责把 theme / palette / ballStyle / 球自定义 / 定时主题写到 documentElement.dataset 与 CSS 变量（组件不感知主题逻辑）；
 * 监听系统明暗（matchMedia）、定时主题（setInterval），自动切换。
 */
import { create } from 'zustand';
import type { PaletteMode, Settings, ThemeSchedule } from '../../shared/types';

/** 合法主题配色（与 styles.css 的 data-palette 令牌一一对应）；用于拦掉损坏配置里的脏值 */
const PALETTE_MODES: PaletteMode[] = ['amber', 'ink', 'obsidian'];
const DEFAULT_PALETTE: PaletteMode = 'amber';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface SettingsState {
  settings: Settings | null;
  load: () => Promise<void>;
  /**
   * V1.0.0-alpha：支持**函数式补丁**。
   *
   * 为什么需要：同一组嵌套设置的两个字段各自展开 props 里的旧值拼补丁，会出现
   * 「读-改-写」竞态 —— 先关掉「启用自动备份」，紧接着改「备份间隔」，
   * 第二次的补丁是用**渲染时**的旧对象拼的，会把刚关掉的开关又打开。
   * 传函数则从 `get().settings`（最新内存值）求值，竞态从根上消失。
   */
  set: (patch: Partial<Settings> | ((prev: Settings) => Partial<Settings>)) => Promise<void>;
  /** 主题配色（V1.8.1 已进契约，直接写回 settings.palette，不再做强转） */
  setPalette: (mode: PaletteMode) => Promise<void>;
}

/**
 * 读取主题配色：契约字段 `settings.palette`。
 * 主进程已做旧 `accent` → `palette` 的迁移，这里只做最后一道脏值兜底（缺省 / 非法回落琥珀金），
 * 避免手改过的 settings.json 把 dataset.palette 写成不存在的键导致整套配色令牌失效。
 */
export function paletteOf(s: Settings): PaletteMode {
  return PALETTE_MODES.includes(s.palette) ? s.palette : DEFAULT_PALETTE;
}

function toMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** 定时主题：在 [lightTime, darkTime) 视为浅色，否则深色（支持跨午夜） */
function isLightBySchedule(sch: ThemeSchedule): boolean {
  const cur = new Date().getHours() * 60 + new Date().getMinutes();
  const light = toMinutes(sch.lightTime);
  const dark = toMinutes(sch.darkTime);
  if (light < 0 || dark < 0 || light === dark) return true;
  if (light < dark) return cur >= light && cur < dark;
  return cur >= light || cur < dark;
}

function resolveTheme(s: Settings): 'light' | 'dark' {
  if (s.theme === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  if (s.themeSchedule.enabled) {
    return isLightBySchedule(s.themeSchedule) ? 'light' : 'dark';
  }
  return s.theme;
}

function apply(s: Settings): void {
  const root = document.documentElement;
  // V1.3 主题渐变过渡：深浅色真正变化时，给 300ms 颜色渐变（像天慢慢变色，而不是硬跳）
  const nextTheme = resolveTheme(s);
  if (root.dataset.theme && root.dataset.theme !== nextTheme) {
    root.classList.add('theme-anim');
    window.setTimeout(() => root.classList.remove('theme-anim'), 340);
  }
  root.dataset.theme = nextTheme;
  root.dataset.ball = s.ballStyle;
  root.dataset.ballMaterial = s.ballMaterial ?? 'obsidian';
  root.dataset.page = s.pageTheme;
  root.dataset.palette = paletteOf(s);
  root.dataset.ballBreathe = s.ballBreathe ? 'on' : 'off';
  root.dataset.contrast = s.contrast ?? 'normal';
  root.style.setProperty('--fs-scale', String(clamp(s.fontScale ?? 1, 0.9, 1.25)));
  root.style.setProperty('--ball-size', `${s.ballSize}px`);
  root.style.setProperty('--ball-opacity', String(s.ballOpacity));
  // 球尺寸变化：仅在数值真正变化时下发 IPC（避免每次 settings apply 都打扰主进程 resize）
  if (s.ballSize !== lastSentBallSize) {
    lastSentBallSize = s.ballSize;
    void window.aibar.window.command({ cmd: 'set-ball-size', size: s.ballSize });
  }
}

let scheduleTimer: number | null = null;

/** 上次已下发主进程的球尺寸，避免重复 IPC（apply 在 load/set/订阅回调中会被多次调用） */
let lastSentBallSize = -1;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: null,
  async load() {
    const s = await window.aibar.settings.get();
    apply(s);
    set({ settings: s });
    window.aibar.settings.onChange((next) => {
      apply(next);
      set({ settings: next });
    });
    // system 模式跟随系统切换
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', () => {
      const cur = get().settings;
      if (cur && cur.theme === 'system') {
        document.documentElement.dataset.theme = resolveTheme(cur);
      }
    });
    // 定时主题：每分钟重算一次（仅 enabled 时有意义）
    if (scheduleTimer === null) {
      scheduleTimer = window.setInterval(() => {
        const cur = get().settings;
        if (cur && cur.themeSchedule.enabled) {
          document.documentElement.dataset.theme = resolveTheme(cur);
        }
      }, 60_000);
    }
  },
  async set(patchOrFn) {
    // V1.3 课堂只读模式：开启后只放行「关闭本模式」这一项，其他设置改动一律拒绝
    const cur = get().settings;
    // V1.0.0-alpha：函数式补丁在**最新的**内存设置上求值，避免用渲染时的旧对象拼补丁
    const patch =
      typeof patchOrFn === 'function'
        ? // cur 为 null（尚未加载完）时不支持函数式补丁，退回空补丁 —— 此时也没有 UI 可操作
          cur
          ? patchOrFn(cur)
          : {}
        : patchOrFn;
    if (cur?.classroomMode) {
      const keys = Object.keys(patch);
      const onlyToggleOff = keys.length === 1 && keys[0] === 'classroomMode' && patch.classroomMode === false;
      if (!onlyToggleOff) {
        void window.aibar.app.toast({
          id: 'classroom-readonly',
          kind: 'warn',
          title: '课堂只读模式',
          message: '已开启课堂只读，设置改动被拦截（仅可关闭本模式）',
        });
        /**
         * fix22：**必须抛错**，不能静默 return。
         *
         * 旧实现只弹一个 warn 就 `return`（Promise 正常 resolve），
         * 于是调用方（设置窗的 applyDraft）以为保存成功：
         * 弹绿色「设置已保存 · 本次提交 N 项改动」，把草稿重置回 committed，
         * 老师的改动**静默消失**——重启后全没了。
         * 「谎报成功」比「直接报错」更坏：老师根本不会再去改一遍。
         *
         * 现在抛出可识别错误，调用方走失败分支：保留草稿 + 明确提示「改动未保存」。
         */
        throw new Error('课堂只读模式已拦截：本次设置改动未保存（仅可关闭课堂只读模式）');
      }
    }
    const next = await window.aibar.settings.set(patch);
    apply(next);
    set({ settings: next });
  },
  async setPalette(mode) {
    const next = await window.aibar.settings.set({ palette: mode });
    apply(next);
    set({ settings: next });
  },
}));
