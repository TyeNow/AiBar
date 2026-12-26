import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 仅构建时注入 CSP，杜绝外部脚本注入（也消除 Electron 的 CSP 安全警告）。
 * dev 不注入——Vite HMR 依赖 eval，注入会打断热更新。
 * 脚本锁 'self' aibar-file:（渲染层无 eval，安全）；样式保留 'unsafe-inline'（React 内联样式所需）；
 * 其余资源限定本地，connect-src 锁 'self'（所有外部网络请求都在主进程 net.fetch，渲染层不发外网）。
 */
function injectCsp(): Plugin {
  const csp =
    "default-src 'self' aibar-file: data:; script-src 'self' aibar-file:; " +
    "style-src 'self' 'unsafe-inline'; img-src 'self' aibar-file: data:; " +
    "font-src 'self' aibar-file: data:; connect-src 'self'";
  return {
    name: 'inject-csp-meta',
    transformIndexHtml() {
      // 仅构建时注入；dev 下 NODE_ENV=development，保留 Vite HMR 的 eval 不动
      if (process.env.NODE_ENV !== 'production') return [];
      return [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: csp },
          injectTo: 'head',
        },
      ];
    },
  };
}


/**
 * 渲染层构建配置。
 * - base './'：file:// / aibar-file:// 协议下相对路径加载资源
 * - outDir dist/renderer：与 dist-electron（tsc 产出）并列，供 electron-builder 打包
 * - target chrome132：Electron 44 = Chromium 132
 */
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    target: 'chrome132',
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  plugins: [react(), injectCsp()],
});
