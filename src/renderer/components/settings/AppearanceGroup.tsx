/**
 * 外观分组（V1.8 T02 拆分：从 SettingsWindow.tsx 原样搬出，逻辑一字未改）。
 * 内容：主题 / 页面主题 / 主题配色 + 定时切换 + 配套壁纸入口。
 * V1.8.1（D3）：移除「主色」控件——它与「主题配色」抢同一个 --accent，且被 palette 恒定覆盖，
 * 点了没有反应是个死控件；主色统一由「主题配色」承载，页面主题只管底色色温。
 */
import type { PageTheme, PaletteMode, ThemeMode } from '../../../shared/types';
import { paletteOf } from '../../stores/settings-store';
import { DescField, Segmented, Toggle } from './controls';
import type { GroupProps } from './types';

export function Appearance({ s, set }: GroupProps): JSX.Element {
  // 色卡圆点取各配色在浅色主题下的主色，选前即可见颜色
  const palOpts: Array<{ value: PaletteMode; label: string; swatch: string }> = [
    { value: 'amber', label: '琥珀金', swatch: '#b9893f' },
    { value: 'ink', label: '墨蓝', swatch: '#3e5c8a' },
    { value: 'obsidian', label: '曜石', swatch: '#8f86ea' },
  ];
  const themeOpts: Array<{ value: ThemeMode; label: string }> = [
    { value: 'light', label: '浅色' },
    { value: 'dark', label: '深色' },
    { value: 'system', label: '跟随系统' },
  ];
  const pageOpts: Array<{ value: PageTheme; label: string }> = [
    { value: 'default', label: '默认' },
    { value: 'warm', label: '暖阳' },
    { value: 'midnight', label: '墨夜' },
    { value: 'azure', label: '青蓝' },
  ];
  return (
    <div className="settings-scroll">
      <div className="set-field">
        <span className="set-label">主题</span>
        <Segmented value={s.theme} options={themeOpts} onChange={(v) => void set({ theme: v })} />
      </div>
      {/* V1.8.1：补一句人话说明两条轴的优先关系——留白跟随配色，选了则由页面主题接管底色 */}
      <DescField
        label="页面主题"
        desc="默认跟着「主题配色」走；选了就由它决定页面底色，按钮等主色仍由「主题配色」决定"
      >
        <Segmented value={s.pageTheme} options={pageOpts} onChange={(v) => void set({ pageTheme: v })} />
      </DescField>
      {/* V1.2：三套完整主题配色（球 / 条 / 窗 / 图标同步换），配色本体由 styles.css 的 data-palette 令牌提供
       * V1.8.1：本控件即外观主色的唯一入口（原「主色」控件已下线） */}
      <div className="set-field">
        <span className="set-label">主题配色</span>
        <Segmented value={paletteOf(s)} options={palOpts} onChange={(v) => void set({ palette: v })} />
      </div>
      <div className="set-divider" />
      <Toggle
        label="高对比度模式"
        desc="文字和背景对比更强、边框更粗，光线差或视力不好时更好认"
        checked={s.contrast === 'high'}
        onChange={(v) => void set({ contrast: v ? 'high' : 'normal' })}
      />
      <div className="set-field">
        <span className="set-label">字号缩放</span>
        <input
          type="range"
          /* V1.0.0-alpha 审查查出：`range-input` 在全项目 22 个 CSS、779 个选择器里
             一条规则都没有 —— 于是这个滑块渲染成系统原生蓝色、默认宽度，
             而同页另外三个滑块是主题色 200px。改用项目既有的 `.slider`。 */
          className="slider"
          min={0.9}
          max={1.25}
          step={0.05}
          value={s.fontScale}
          onChange={(e) => void set({ fontScale: Number(e.target.value) })}
        />
      </div>
      <div className="set-divider" />
      <Toggle
        label="定时切换深浅色"
        desc="在指定时段之间自动切换浅色 / 深色"
        checked={s.themeSchedule.enabled}
        onChange={(v) => void set((prev) => ({ themeSchedule: { ...(prev.themeSchedule ?? {}), enabled: v } }))}
      />
      <div className="set-field">
        <span className="set-label">浅色时段</span>
        <input
          type="time"
          className="text-input"
          value={s.themeSchedule.lightTime}
          onChange={(e) => void set((prev) => ({ themeSchedule: { ...(prev.themeSchedule ?? {}), lightTime: e.target.value } }))}
        />
      </div>
      <div className="set-field">
        <span className="set-label">深色时段</span>
        <input
          type="time"
          className="text-input"
          value={s.themeSchedule.darkTime}
          onChange={(e) => void set((prev) => ({ themeSchedule: { ...(prev.themeSchedule ?? {}), darkTime: e.target.value } }))}
        />
      </div>
      {/* V1.3 配套壁纸：同一套「曜石+琥珀」视觉，用户愿意用就是最好的传播 */}
      <div className="set-field">
        <span className="set-label">配套壁纸</span>
        <button className="btn-secondary" onClick={() => window.aibar.window.command({ cmd: 'open-wallpapers' })}>
          打开壁纸目录
        </button>
      </div>
    </div>
  );
}
