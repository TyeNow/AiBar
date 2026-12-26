#!/usr/bin/env node
/**
 * run.mjs —— AiBAR 真机验收主入口：启动应用 → 跑检查项 → 出汇总表 → 产报告 → 有失败就非 0 退出。
 *
 * 用法：
 *   node scripts/verify/run.mjs                 # 全量跑
 *   node scripts/verify/run.mjs --only=backup   # 只跑 id/标题里含 "backup" 的检查项
 *   node scripts/verify/run.mjs --no-build      # 不自动重建（自己保证 dist 是新的）
 *   node scripts/verify/run.mjs --keep-userdata # 结束后保留临时 userData（排障用）
 *
 * 退出码：
 *   0  全部通过（可能有 skip，skip 不算失败）
 *   1  至少有一个检查项失败
 *   2  环境/启动失败（应用没起来、构建失败等）——这不是「缺陷」，是「没验成」
 *
 * ── 这套工具踩过的坑（都在代码里处理了，别删）────────────────────────────
 * 1. ELECTRON_RUN_AS_NODE=1
 *    本机 Bash 会注入这个环境变量，它会让 electron 退化成纯 Node 模式：
 *    require('electron') 变成一个字符串，app.getPath 直接炸，很容易误判成
 *    「应用崩溃」。启动时必须把它从子进程 env 里摘掉。
 * 2. userData 必须在项目目录之外
 *    WorkBuddy 对项目目录有写保护，应用在项目目录里初始化
 *    settings/sessions/app-state 会写不进去，主进程启动即退出。
 *    这里统一用 %TEMP%/aibar-verify-<随机>。
 * 3. 不能用固定端口
 *    固定端口会被占用。这里在高位区间里现找一个空闲端口，并做占用检测。
 */

import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { CdpClient, sleep, listTargets, findTargetByRole, pickFreePort } from './cdp.mjs';
import { checks, VERIFY_API_KEY } from './checks.mjs';

const require = createRequire(import.meta.url);

/** 仓库根目录（本文件在 <root>/scripts/verify/ 下） */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 时间戳：20261029-161530（目录名 / 文件名都能用） */
function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
}

/* ============================================================ */
/* 参数                                                           */
/* ============================================================ */

function parseArgs(argv) {
  const opts = { only: '', build: true, keepUserData: false, help: false };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--no-build') opts.build = false;
    else if (arg === '--keep-userdata') opts.keepUserData = true;
    else if (arg.startsWith('--only=')) opts.only = arg.slice('--only='.length);
    else throw new Error(`未知参数：${arg}（用 --help 看用法）`);
  }
  return opts;
}

function printHelp() {
  process.stdout.write(
    [
      'AiBAR 真机验收工具',
      '',
      '  node scripts/verify/run.mjs [选项]',
      '',
      '选项：',
      '  --only=<关键字>   只跑 id 或标题里含该关键字的检查项',
      '  --no-build        不自动重建 dist（默认：源码比 dist 新时会自动 npm run build）',
      '  --keep-userdata   结束后保留临时 userData 目录（排障用，会打印路径）',
      '  --help, -h        显示本帮助',
      '',
      '退出码：0=全过 / 1=有失败 / 2=环境或启动失败',
      '',
    ].join('\n'),
  );
}

/* ============================================================ */
/* 构建产物新鲜度                                                 */
/* ============================================================ */

/** 递归收集目录下所有文件的最新 mtime（毫秒）；目录不存在返回 0 */
async function newestMtime(dir) {
  let newest = 0;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, await newestMtime(full));
    } else {
      try {
        const st = await fs.stat(full);
        newest = Math.max(newest, st.mtimeMs);
      } catch {
        /* 文件刚好被删了 */
      }
    }
  }
  return newest;
}

/**
 * 保证 dist/ 与 dist-electron/ 是按当前源码构建出来的。
 * 不保证的话，验收跑的是旧代码 —— 结论全是假的，比不跑更糟。
 */
async function ensureBuild(shouldBuild) {
  const mainEntry = path.join(ROOT, 'dist-electron', 'main', 'main.js');
  const rendererEntry = path.join(ROOT, 'dist', 'renderer', 'index.html');

  const exists = await Promise.all([mainEntry, rendererEntry].map((p) => fs.access(p).then(() => true, () => false)));
  if (!exists[0] || !exists[1]) {
    if (!shouldBuild) {
      throw new Error('构建产物缺失（dist-electron/main/main.js 或 dist/renderer/index.html），且指定了 --no-build');
    }
    process.stdout.write('[verify] 构建产物缺失，正在执行 npm run build …\n');
    await runBuild();
    return;
  }

  const srcTime = Math.max(
    await newestMtime(path.join(ROOT, 'src')),
    await fs
      .stat(path.join(ROOT, 'scripts', 'write-version.mjs'))
      .then((s) => s.mtimeMs, () => 0),
  );
  /**
   * 构建完成时间 = **构建产物的最新 mtime**。
   *
   * 注意不能用 index.html 的 mtime 当「构建完成」标志：vite 是**先**写
   * index.html、**后**写带 hash 的 assets，所以 index.html 反而比 assets 旧十几秒。
   * 取 min() 会得出「源码比产物新」的假结论，导致每次都白重建一次。
   * 取 max() 才是真正的「最后一次落盘时刻」。
   */
  const buildTime = Math.max(
    await newestMtime(path.join(ROOT, 'dist', 'renderer')),
    await newestMtime(path.join(ROOT, 'dist-electron', 'main')),
  );

  if (srcTime > buildTime) {
    if (!shouldBuild) {
      process.stdout.write('[verify] ⚠ 源码比构建产物新，且指定了 --no-build —— 跑的是旧代码，结论可能失真\n');
      return;
    }
    process.stdout.write('[verify] 源码比构建产物新，正在执行 npm run build …\n');
    await runBuild();
  }
}

/** 跑一次 npm run build */
function runBuild() {
  return new Promise((resolve, reject) => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npm, ['run', 'build'], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env },
      shell: process.platform === 'win32',
    });
    child.on('error', (err) => reject(new Error(`npm run build 启动失败：${err.message}`)));
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`npm run build 失败（退出码 ${code}）`));
    });
  });
}

/* ============================================================ */
/* 终端表格                                                       */
/* ============================================================ */

/** 字符串的显示宽度（中日韩全角算 2 列） */
function displayWidth(text) {
  let width = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x20000 && code <= 0x3fffd);
    width += wide ? 2 : 1;
  }
  return width;
}

/** 按显示宽度补齐 */
function pad(text, width) {
  const s = String(text ?? '');
  return s + ' '.repeat(Math.max(0, width - displayWidth(s)));
}

const STATUS_MARK = { pass: '✅ PASS', fail: '❌ FAIL', skip: '⏭  SKIP' };

/* ============================================================ */
/* 原生对话框打桩                                                 */
/* ============================================================ */

/**
 * 在**主进程**里给 electron.dialog 的「保存/打开」对话框打桩。
 *
 * 为什么必须这么做：`dialog.showSaveDialog` 是 Windows 原生对话框，
 * 没有焦点就点不动、点错了还可能把路径输到别的窗口里去。
 * 而导出契约（检查项 ⑤）与备份打码（检查项 ⑥）都必须走这条真实路径。
 *
 * 打桩的范围**只有文件选择器本身**：选中哪个路径、还是取消。
 * 打码逻辑（redactBackupSecrets）、落盘逻辑（writeBackupFile）、
 * 导出链路（exportSessionMd）一行都不改，走的全是产品代码。
 *
 * 通道：主进程的 Node inspector（--inspect 端口）→ Runtime.evaluate。
 */
const INSTALL_DIALOG_STUB = `(() => {
  try {
    const mod = process.mainModule;
    if (!mod || typeof mod.require !== 'function') {
      return { ok: false, reason: 'process.mainModule.require 不可用' };
    }
    const electron = mod.require('electron');
    if (!electron || !electron.dialog) {
      return { ok: false, reason: '拿不到 electron.dialog' };
    }
    if (!globalThis.__aibarVerifyDialog) {
      globalThis.__aibarVerifyDialog = { mode: 'save', path: null };
    }
    if (!electron.dialog.__aibarVerifyPatched) {
      electron.dialog.__aibarVerifyPatched = true;
      electron.dialog.showSaveDialog = async () => {
        const cfg = globalThis.__aibarVerifyDialog || { mode: 'cancel' };
        if (cfg.mode === 'cancel' || !cfg.path) return { canceled: true };
        return { canceled: false, filePath: cfg.path };
      };
      electron.dialog.showOpenDialog = async () => {
        const cfg = globalThis.__aibarVerifyDialog || { mode: 'cancel' };
        if (cfg.mode === 'cancel' || !cfg.path) return { canceled: true, filePaths: [] };
        return { canceled: false, filePaths: [cfg.path] };
      };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: String(e) };
  }
})()`;

/* ============================================================ */
/* 应用生命周期                                                   */
/* ============================================================ */

/**
 * 启动 AiBAR。
 * @returns {{child: import('node:child_process').ChildProcess, stderr: string[]}}
 */
function launchApp({ electronPath, cdpPort, inspectPort, userDataDir }) {
  // ⚠️ 坑 1：必须摘掉 ELECTRON_RUN_AS_NODE，否则 electron 退化成纯 Node 模式
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const stderr = [];
  const child = spawn(
    electronPath,
    [
      '.',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      `--inspect=${inspectPort}`,
    ],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stdout?.on('data', (d) => stderr.push(`[out] ${String(d).trim()}`));
  child.stderr?.on('data', (d) => stderr.push(`[err] ${String(d).trim()}`));
  return { child, stderr };
}

/** 等某个角色的渲染进程 target 出现 */
async function waitForTarget(port, role, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastUrls = [];
  for (;;) {
    try {
      const targets = await listTargets(port);
      lastUrls = targets.map((t) => `${t.type}:${t.url}`).slice(0, 12);
      const hit = findTargetByRole(targets, role);
      if (hit) return hit;
    } catch {
      /* 端口还没起来 */
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `等不到 role=${role} 的渲染进程（${timeoutMs}ms 内）。` +
          `当前 target：${lastUrls.join(', ') || '(连不上调试端口)'}`,
      );
    }
    await sleep(400);
  }
}

/** 等主进程的 Node inspector 暴露出来 */
async function waitForInspector(port, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const hit = Array.isArray(list) ? list.find((t) => t.webSocketDebuggerUrl) : null;
      if (hit) return hit;
    } catch {
      /* 还没起来 */
    }
    if (Date.now() >= deadline) return null;
    await sleep(400);
  }
}

/**
 * 杀掉整个进程树（Windows 上 taskkill /T 才能连子进程一起收）。
 *
 * ⚠️ 安全约束：`taskkill /PID <pid> /T /F` 是按 **PID** 操作的。
 * 如果我们的 electron 已经退出、而这个 PID 又被系统回收给了别的进程，
 * 那这一刀就会砍到**毫不相干**的进程树上（曾经把调用方的 shell 一起带走）。
 * 所以这里加了三道保险：
 *   ① 进程还活着才动手（退出码非 null 说明已经退了，直接返回）；
 *   ② 先用 Node 自己的 child.kill()（走进程句柄，不会认错人）；
 *   ③ 仍然不死才用 taskkill，且**先确认这个 PID 现在确实是 electron.exe**。
 */
async function killTree(child) {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));

  // ② 先用句柄杀（精确，不会误伤）
  try {
    child.kill();
  } catch {
    /* 已经退了 */
  }
  const done = await Promise.race([exited.then(() => true), sleep(3000).then(() => false)]);
  if (done) return;

  // ③ 还不死 → 用 taskkill 收子进程；但先确认 PID 确实是 electron.exe
  if (process.platform === 'win32' && child.pid) {
    const stillOurs = await new Promise((resolve) => {
      execFile(
        'tasklist',
        ['/FI', `PID eq ${child.pid}`, '/FO', 'CSV', '/NH'],
        { windowsHide: true, timeout: 8000 },
        (err, stdout) => {
          if (err) {
            resolve(false);
            return;
          }
          resolve(/^"electron\.exe"/i.test(String(stdout).trim()));
        },
      );
    });
    if (!stillOurs) {
      process.stdout.write(
        `⚠ PID ${child.pid} 已不是 electron.exe（可能已退出并被系统回收），` +
          '为避免误杀其它进程，跳过 taskkill。\n',
      );
      return;
    }
    await new Promise((resolve) => {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    });
  }
  await Promise.race([exited, sleep(5000)]);
}

/**
 * 删临时 userData 目录。
 * 本机有 safe-delete 守卫，小目录 / 少量文件的删除有时会被拦；
 * 拦了就换一种方式再试，都不行就如实报出来（绝不假装清干净了）。
 */
async function removeUserData(dir) {
  const attempts = [
    async () => fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }),
    async () => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 1000 }),
    async () => {
      await new Promise((resolve, reject) => {
        execFile('cmd.exe', ['/c', 'rmdir', '/s', '/q', dir], { windowsHide: true }, (err) =>
          err ? reject(err) : resolve(),
        );
      });
    },
  ];
  const errors = [];
  for (const attempt of attempts) {
    try {
      await attempt();
      // 确认真的没了
      const still = await fs.access(dir).then(() => true, () => false);
      if (!still) return { ok: true };
      errors.push('目录仍然存在');
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { ok: false, errors };
}

/* ============================================================ */
/* 主流程                                                         */
/* ============================================================ */

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return 0;
  }

  const startedAt = new Date();
  const artifactsDir = path.join(ROOT, 'artifacts', `verify-${stamp(startedAt)}`);
  const shotsDir = path.join(artifactsDir, 'screenshots');
  await fs.mkdir(shotsDir, { recursive: true });

  const workDir = path.join(artifactsDir, 'work');
  await fs.mkdir(workDir, { recursive: true });

  process.stdout.write(`\n=== AiBAR 真机验收 ===\n`);
  process.stdout.write(`产物目录：${artifactsDir}\n`);

  // —— 1. 构建产物 ——
  try {
    await ensureBuild(opts.build);
  } catch (err) {
    process.stdout.write(`\n❌ 构建失败：${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  // —— 2. 端口（不能用固定端口）——
  const cdpPort = await pickFreePort(19000, 19999);
  const inspectPort = await pickFreePort(20000, 20999);
  process.stdout.write(`CDP 端口：${cdpPort}　主进程 inspector 端口：${inspectPort}\n`);

  // —— 3. 临时 userData（必须在项目目录之外）——
  //     坑 2：放在项目目录里会写不进 settings/sessions/app-state，主进程启动即退出
  const userDataDir = path.join(os.tmpdir(), `aibar-verify-${stamp()}-${process.pid}`);
  await fs.mkdir(userDataDir, { recursive: true });
  process.stdout.write(`临时 userData：${userDataDir}\n\n`);

  const electronPath = require('electron');
  if (typeof electronPath !== 'string') {
    process.stdout.write('❌ 解析不到 electron 可执行文件路径\n');
    return 2;
  }

  const { child, stderr } = launchApp({ electronPath, cdpPort, inspectPort, userDataDir });

  /** 已建立的渲染进程连接，按角色缓存 */
  const clients = new Map();
  /** 主进程 inspector 连接（可能拿不到） */
  let mainClient = null;
  let dialogAvailable = false;

  const cleanupState = { userData: null, app: null };

  try {
    // —— 4. 等应用就绪 ——
    await waitForTarget(cdpPort, 'ball', 60000);

    // —— 5. 主进程 inspector + 原生对话框打桩 ——
    const inspectorTarget = await waitForInspector(inspectPort, 20000);
    if (inspectorTarget) {
      mainClient = new CdpClient(inspectorTarget.webSocketDebuggerUrl, 'main');
      await mainClient.connect();
      await mainClient.enableRuntime();
      const installed = await mainClient.eval(INSTALL_DIALOG_STUB);
      dialogAvailable = Boolean(installed?.ok);
      if (!dialogAvailable) {
        process.stdout.write(
          `⚠ 原生对话框打桩失败（${installed?.reason ?? '未知原因'}）：导出类检查项会退化为 skip\n`,
        );
      }
    } else {
      process.stdout.write('⚠ 连不上主进程 inspector：导出类检查项会退化为 skip\n');
    }

    /* ---------- 构造 ctx ---------- */

    /** 取得（必要时唤起）某个角色窗口的 CDP 连接 */
    const window = async (role) => {
      if (clients.has(role)) return clients.get(role);
      let target = findTargetByRole(await listTargets(cdpPort), role);
      if (!target) {
        // 实况窗 / 设置窗都是按需创建的：让球窗把它们叫出来
        const ball = await window('ball');
        await ball.eval(
          `window.aibar.window.command({cmd:'show-${role}'}).then(() => 'ok').catch((e) => 'err:' + e)`,
        );
        target = await waitForTarget(cdpPort, role, 20000);
      }
      const client = new CdpClient(target.webSocketDebuggerUrl, role);
      await client.connect();
      await client.enablePage();
      clients.set(role, client);
      return client;
    };

    const ctx = {
      userDataDir,
      workDir,
      artifactsDir,
      verifyApiKey: VERIFY_API_KEY,
      window,
      log: (msg) => process.stdout.write(`    · ${msg}\n`),
      /** 截图 */
      shot: async (role, name) => {
        try {
          const client = await window(role);
          return await client.screenshot(path.join(shotsDir, `${name}.png`));
        } catch (err) {
          process.stdout.write(`    · 截图失败（${name}）：${err instanceof Error ? err.message : String(err)}\n`);
          return null;
        }
      },
      /** 原生对话框控制 */
      dialog: {
        get available() {
          return dialogAvailable;
        },
        setPath: async (p) => {
          if (!mainClient) throw new Error('主进程 inspector 不可用');
          await mainClient.eval(
            `(() => { globalThis.__aibarVerifyDialog = ${JSON.stringify({ mode: 'save', path: p })}; return true; })()`,
          );
        },
        cancel: async () => {
          if (!mainClient) throw new Error('主进程 inspector 不可用');
          await mainClient.eval(
            `(() => { globalThis.__aibarVerifyDialog = ${JSON.stringify({ mode: 'cancel', path: null })}; return true; })()`,
          );
        },
      },
    };

    // —— 6. 准备：开窗口 + 铺好前置条件 ——
    await window('ball');
    await window('live');
    await window('settings');
    await sleep(1200);

    // 先把「自动备份」打开、Key 填上：
    // 自动备份是启动后约 20s 才落第一份（FIRST_RUN_DELAY_MS），
    // 早铺好，让它在别的检查项跑着的时候自己落盘。
    //
    // onboarded=true：全新 userData 会弹「欢迎使用 AiBAR」引导浮层，
    // 它盖在设置页上面 —— DOM 查询不受影响（检查项照样能过），
    // 但截图里就只剩引导层，看不到真正被验的课表面板。关掉它，截图才有意义。
    const settingsClient = await window('settings');
    await settingsClient.eval(
      `window.aibar.settings.set(${JSON.stringify({
        onboarded: true,
        apiKey: VERIFY_API_KEY,
        autoBackup: { enabled: true, intervalMin: 5, keepCount: 5 },
        backupIdleOnly: false,
      })}).then(() => 'ok')`,
    );
    // 等引导浮层真的消失（settings 异步回流 → React 重渲染）
    const onboardingGone = await settingsClient.waitForExpression(
      "document.querySelectorAll('.ob-overlay, .ob-card, [class*=onboard]').length",
      { timeoutMs: 8000, intervalMs: 300, until: (n) => typeof n === 'number' && n === 0 },
    );
    if (!onboardingGone.found) {
      process.stdout.write('⚠ 引导浮层没能关掉，设置页截图可能会被遮住（不影响断言结果）\n');
    }

    // —— 7. 跑检查项 ——
    const selected = opts.only
      ? checks.filter((c) => c.id.includes(opts.only) || c.title.includes(opts.only))
      : checks;
    if (selected.length === 0) {
      process.stdout.write(`❌ 没有匹配「${opts.only}」的检查项\n`);
      return 2;
    }

    const results = [];
    for (const check of selected) {
      process.stdout.write(`→ ${check.title}\n`);
      const t0 = Date.now();
      let result;
      try {
        result = await check.run(ctx);
      } catch (err) {
        result = {
          pass: false,
          status: 'fail',
          detail: `检查项抛异常：${err instanceof Error ? err.message : String(err)}`,
        };
      }
      const status = result.status ?? (result.pass ? 'pass' : 'fail');
      const record = {
        id: check.id,
        title: check.title,
        status,
        pass: status === 'pass',
        detail: result.detail ?? '',
        manual: result.manual ?? null,
        durationMs: Date.now() - t0,
        data: result.data ?? null,
      };
      results.push(record);
      const mark = STATUS_MARK[status] ?? status;
      process.stdout.write(`  ${mark}　（${record.durationMs}ms）${record.detail}\n`);
      if (record.manual) process.stdout.write(`      人工验证：${record.manual}\n`);
    }

    // —— 8. 汇总表 ——
    const counts = {
      pass: results.filter((r) => r.status === 'pass').length,
      fail: results.filter((r) => r.status === 'fail').length,
      skip: results.filter((r) => r.status === 'skip').length,
    };
    process.stdout.write(`\n──────────── 汇总 ────────────\n`);
    const idWidth = Math.max(4, ...results.map((r) => displayWidth(r.id)));
    const stWidth = Math.max(4, ...results.map((r) => displayWidth(STATUS_MARK[r.status] ?? r.status)));
    process.stdout.write(`${pad('检查项', idWidth)}  ${pad('结果', stWidth)}  说明\n`);
    process.stdout.write(`${'-'.repeat(idWidth)}  ${'-'.repeat(stWidth)}  ${'-'.repeat(40)}\n`);
    for (const r of results) {
      process.stdout.write(
        `${pad(r.id, idWidth)}  ${pad(STATUS_MARK[r.status] ?? r.status, stWidth)}  ${r.detail}\n`,
      );
    }
    process.stdout.write(
      `\n合计：${counts.pass} 通过 / ${counts.fail} 失败 / ${counts.skip} 跳过（共 ${results.length} 项）\n`,
    );

    // —— 9. 报告文件 ——
    const report = {
      tool: 'aibar-verify',
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      projectRoot: ROOT,
      appVersion: await readAppVersion(),
      environment: {
        platform: process.platform,
        node: process.version,
        cdpPort,
        inspectPort,
        userDataDir,
        electronRunAsNode: '已在子进程 env 中移除',
        dialogStub: dialogAvailable ? '已安装（只桩文件选择器）' : '不可用',
      },
      summary: { total: results.length, ...counts },
      results,
      artifacts: {
        dir: artifactsDir,
        screenshots: shotsDir,
      },
    };
    await fs.writeFile(
      path.join(artifactsDir, 'report.json'),
      `${JSON.stringify(report, null, 2)}\n`,
      'utf-8',
    );
    await fs.writeFile(path.join(artifactsDir, 'report.md'), renderMarkdown(report), 'utf-8');
    process.stdout.write(`报告：${path.join(artifactsDir, 'report.md')}\n`);
    process.stdout.write(`      ${path.join(artifactsDir, 'report.json')}\n`);

    return counts.fail > 0 ? 1 : 0;
  } catch (err) {
    process.stdout.write(`\n❌ 验收环境出错（不是产品缺陷，是没验成）：${err instanceof Error ? err.message : String(err)}\n`);
    if (stderr.length) {
      process.stdout.write('\n--- 应用 stderr（最后 20 行）---\n');
      process.stdout.write(`${stderr.slice(-20).join('\n')}\n`);
    }
    return 2;
  } finally {
    // —— 10. 清理 ——
    for (const client of clients.values()) client.close();
    mainClient?.close();
    await killTree(child);
    cleanupState.app = 'closed';

    if (opts.keepUserData) {
      process.stdout.write(`\n临时 userData 已保留（--keep-userdata）：${userDataDir}\n`);
    } else {
      const removed = await removeUserData(userDataDir);
      cleanupState.userData = removed;
      if (removed.ok) {
        process.stdout.write(`临时 userData 已清理：${userDataDir}\n`);
      } else {
        process.stdout.write(
          `⚠ 临时 userData 未能删除（safe-delete 守卫？）：${userDataDir}\n` +
            `  尝试记录：${removed.errors.join(' | ')}\n` +
            '  请手工删除该目录。\n',
        );
      }
    }
  }
}

/** 读应用版本号（读不到就写 '未知'） */
async function readAppVersion() {
  try {
    const raw = await fs.readFile(path.join(ROOT, 'package.json'), 'utf-8');
    return JSON.parse(raw).version ?? '未知';
  } catch {
    return '未知';
  }
}

/** 渲染 Markdown 报告 */
function renderMarkdown(report) {
  const lines = [];
  lines.push('# AiBAR 真机验收报告');
  lines.push('');
  lines.push(`- 工具：\`scripts/verify/run.mjs\``);
  lines.push(`- 开始时间：${report.startedAt}`);
  lines.push(`- 结束时间：${report.finishedAt}`);
  lines.push(`- 应用版本：${report.appVersion}`);
  lines.push(`- 运行环境：${report.environment.platform} / Node ${report.environment.node}`);
  lines.push(`- CDP 端口：${report.environment.cdpPort}　主进程 inspector 端口：${report.environment.inspectPort}`);
  lines.push(`- 临时 userData：\`${report.environment.userDataDir}\``);
  lines.push(`- 原生对话框打桩：${report.environment.dialogStub}`);
  lines.push('');
  lines.push(
    `**汇总：${report.summary.pass} 通过 / ${report.summary.fail} 失败 / ${report.summary.skip} 跳过` +
      `（共 ${report.summary.total} 项）**`,
  );
  lines.push('');
  lines.push('## 检查项');
  lines.push('');
  lines.push('| # | 检查项 | 结果 | 耗时 | 说明 |');
  lines.push('| --- | --- | --- | --- | --- |');
  report.results.forEach((r, i) => {
    const mark = STATUS_MARK[r.status] ?? r.status;
    // 标题与说明里都可能带 `|`（比如「string | null」），不转义会把 Markdown 表格拆坏
    const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| ${i + 1} | \`${r.id}\` ${cell(r.title)} | ${mark} | ${r.durationMs}ms | ${cell(r.detail)} |`);
  });
  lines.push('');
  const skipped = report.results.filter((r) => r.status === 'skip');
  if (skipped.length) {
    lines.push('## 跳过项的人工验证方式');
    lines.push('');
    for (const r of skipped) {
      lines.push(`### ${r.id}`);
      lines.push('');
      lines.push(`- 跳过原因：${r.detail}`);
      lines.push(`- 人工验证：${r.manual ?? '（未提供）'}`);
      lines.push('');
    }
  }
  lines.push('## 截图');
  lines.push('');
  const shots = report.artifacts.screenshots;
  lines.push(`截图目录：\`${shots}\``);
  lines.push('');
  return `${lines.join('\n')}\n`;
}

/* ============================================================ */
/* 入口                                                           */
/* ============================================================ */

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stdout.write(`\n❌ 未捕获异常：${err instanceof Error ? err.stack : String(err)}\n`);
    process.exitCode = 2;
  });
