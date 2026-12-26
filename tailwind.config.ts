import type { Config } from 'tailwindcss';

/**
 * Tailwind token 映射（§9 约定 2）：
 * 颜色/圆角/阴影全部指向 styles.css 的 CSS 变量，禁止在工具类层写死值；
 * 动效时长只允许 120/180/240/320ms，缓动统一 --ease。
 *
 * 变量命名权威来源 = docs/AiBAR-UI-Mockups.html :root（明暗双色板 × accent 琥珀/墨蓝），
 * 半径/时长/缓动令牌见 ARCHITECTURE.md §9.2/3。T02 的 styles.css 全量落地时保持同名。
 */
const config: Config = {
  content: ['./index.html', './src/renderer/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        'page-bg': 'var(--page-bg)',
        surface: 'var(--surface)',
        'surface-2': 'var(--surface-2)',
        'surface-3': 'var(--surface-3)',
        'ink-1': 'var(--text-1)',
        'ink-2': 'var(--text-2)',
        'ink-3': 'var(--text-3)',
        hairline: 'var(--hairline)',
        'hairline-strong': 'var(--hairline-strong)',
        accent: 'var(--accent)',
        'accent-2': 'var(--accent-2)',
        'accent-wash': 'var(--accent-wash)',
        danger: 'var(--danger)',
        ok: 'var(--ok)',
        sel: 'var(--sel)',
      },
      borderRadius: {
        window: 'var(--r-window)',
        ball: 'var(--r-ball)',
        chip: 'var(--r-chip)',
      },
      boxShadow: {
        win: 'var(--shadow-win)',
        ball: 'var(--shadow-ball)',
        menu: 'var(--shadow-menu)',
      },
      transitionDuration: {
        1: 'var(--dur-1)',
        2: 'var(--dur-2)',
        3: 'var(--dur-3)',
        4: 'var(--dur-4)',
      },
      transitionTimingFunction: {
        out: 'var(--ease)',
      },
      fontFamily: {
        sans: ['"Segoe UI Variable Text"', '"Segoe UI"', '"Microsoft YaHei UI"', '"PingFang SC"', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
};

export default config;
