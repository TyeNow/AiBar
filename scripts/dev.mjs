#!/usr/bin/env node
/**
 * 开发编排脚本（替代 concurrently/wait-on，零额外依赖）：
 *   1. 先跑一次 tsc 编译主进程/预加载（dist-electron/），保证 electron 入口存在
 *   2. spawn vite dev server，轮询端口就绪
 *   3. spawn electron（注入 VITE_DEV_SERVER_URL），渲染层走 dev server + HMR
 *   4. 任一子进程退出时清理全部子进程
 *
 * 已知边界：主进程代码改动需重启 dev（渲染层 HMR 不受影响）。
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const PORT = 5173;
const DEV_URL = `http://127.0.0.1:${PORT}`;

/** 从包 package.json 的 bin 字段解析可执行脚本路径（绕过 exports 子路径限制） */
function resolveBin(pkgName, binKey) {
  const pkgJsonPath = require.resolve(`${pkgName}/package.json`);
  const pkg = require(pkgJsonPath);
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin[binKey ?? pkgName];
  return path.join(path.dirname(pkgJsonPath), bin);
}

const electronPath = require('electron'); // electron 主导出即二进制路径字符串
const tscBin = resolveBin('typescript', 'tsc');
const viteBin = resolveBin('vite', 'vite');

const children = [];
let shuttingDown = false;

function cleanup(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    try {
      child.kill();
    } catch {
      /* 已退出 */
    }
  }
  process.exit(code);
}

process.on('SIGINT', () => cleanup(0));
process.on('SIGTERM', () => cleanup(0));

async function waitForVite(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(DEV_URL, { method: 'GET' });
      if (res.ok) return true;
    } catch {
      /* 尚未就绪 */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function main() {
  // 1) 编译主进程（阻塞，失败即退出）
  const tsc = spawn(process.execPath, [tscBin, '-p', 'tsconfig.electron.json'], { stdio: 'inherit' });
  children.push(tsc);
  const tscCode = await new Promise((resolve) => tsc.on('exit', resolve));
  if (tscCode !== 0) {
    console.error('[dev] 主进程 TypeScript 编译失败');
    cleanup(1);
    return;
  }

  // 2) vite dev server
  const vite = spawn(process.execPath, [viteBin, '--port', String(PORT), '--strictPort'], {
    stdio: 'inherit',
  });
  children.push(vite);

  if (!(await waitForVite())) {
    console.error(`[dev] vite 未能在 60s 内就绪（${DEV_URL}）`);
    cleanup(1);
    return;
  }

  // 3) electron
  const electron = spawn(electronPath, ['.', '--remote-debugging-port=9224'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: DEV_URL },
  });
  children.push(electron);

  electron.on('exit', (code) => cleanup(code ?? 0));
  vite.on('exit', (code) => {
    if (code) cleanup(code);
  });
}

void main();
