import { defineConfig } from 'vite';
import { resolve } from 'path';

// 把 harness 单独打成浏览器单文件（含 three），不走主应用的渲染构建。
export default defineConfig({
  root: __dirname,
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2020',
    rollupOptions: {
      input: resolve(__dirname, 'index.html'),
      output: {
        format: 'es',
        entryFileNames: 'harness.js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
  // 不把 three 当 external，整体打进 harness.js
  ssr: false,
});
