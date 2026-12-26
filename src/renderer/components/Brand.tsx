/**
 * Brand.tsx：AiBAR 官方 LOGO 接入。
 * 渲染进程通过 Vite import 引入 PNG（生产环境 base:'./' → aibar-file://app/assets/<hash>.png，
 * 与自定义协议映射一致；开发环境走 Vite dev server，两种模式均可用）。
 * 主题切换采用 CSS-only：两张图叠放，由 [data-theme='dark'] 控制显隐（data-theme 已落地为具体 light/dark）。
 */
import brandComboLight from '../assets/brand-combo-light.png';
import brandComboDark from '../assets/brand-combo-dark.png';
import brandIconLight from '../assets/brand-icon-light.png';
import brandIconDark from '../assets/brand-icon-dark.png';

interface BrandProps {
  variant?: 'combo' | 'icon';
  className?: string;
  alt?: string;
}

/** 官方 LOGO（组合标 = 图标 + 字标；icon = 仅图标）。随深浅色自动切换。 */
export function Brand({ variant = 'combo', className, alt = 'AiBAR' }: BrandProps): JSX.Element {
  const light = variant === 'combo' ? brandComboLight : brandIconLight;
  const dark = variant === 'combo' ? brandComboDark : brandIconDark;
  return (
    <span className={`brand ${variant === 'combo' ? 'brand-combo' : 'brand-icon'} ${className ?? ''}`}>
      <img className="brand-img brand-light" src={light} alt={alt} draggable={false} />
      <img className="brand-img brand-dark" src={dark} alt={alt} draggable={false} />
    </span>
  );
}
