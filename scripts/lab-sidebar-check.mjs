#!/usr/bin/env node
/**
 * lab-sidebar-check.mjs —— Valpha-fix8「实验台边栏形态」真实浏览器验收。
 *
 * 为什么单独写一个：`lab-webgl-check.mjs` 验的是"3D 画得对不对、物理算得对不对"，
 * 它用的视口是 1280×800（三栏），而**真机窗口现在是 448 宽的右侧边栏**。
 * 也就是说：那份全绿的验收根本覆盖不到老师真正看到的布局。
 * 本轮投诉的正是这类问题（"你是直接多了一个弹窗"）——
 * 所以必须有一个按 448 视口跑的、只验形态与交互可达性的脚本。
 *
 * 验收项：
 *   ① 448 宽下是单列（画布 → 工具条 → 参数 → 实验列表），无横向溢出；
 *   ② 圆角卡片 + 半透明底（无边框窗口靠 CSS 画出边界）；
 *   ③ 顶部拖动带存在且 `app-region: drag`，按钮是 `no-drag`（否则点按钮会变成拖窗）；
 *   ④ × 真的发 `close-lab`；
 *   ⑤ 画布高度仍够用（≥ 200px），读数 HUD 在画布内可见；
 *   ⑥ 顶部按钮文案是「重新读题」而不是「让 AI 读题生成实验」（消除"要点第二遍"的误导）；
 *   ⑦ 拖宽到 1000 时自动回到三栏（CSS 自适应不是写死的单列）；
 *   ⑧ 全程无 console error / pageerror。
 *
 * 用法：
 *   xvfb-run -a -s "-screen 0 1280x900x24" node scripts/lab-sidebar-check.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DIST = path.join(ROOT, 'dist', 'renderer');
const OUT_DIR = path.resolve(ROOT, '..', 'evidence');
const CHROME = process.argv[2] || process.env.CHROME_PATH || '/usr/bin/chromium';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function serve() {
  const server = http.createServer((req, res) => {
    let rel = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
    if (rel === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.join(DIST, rel);
    if (!file.startsWith(DIST) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/** 与主进程 `ensureLab` 同口径：448 宽 × 工作区高 */
const LAB_W = 448;
const LAB_H = 800;

const SESSION = {
  version: 1,
  experiment: 'incline',
  params: { theta: 30, mu: 0.2, length: 1, gravity: 9.8 },
  source: 'local',
  note: '边栏形态验收：内置确定性实验',
  subject: 'physics',
  ts: 1,
};

let serverRef = null;
let browserRef = null;

async function main() {
  if (!fs.existsSync(DIST)) throw new Error(`找不到构建产物 ${DIST}，请先 npm run build`);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const { server, port } = await serve();
  serverRef = server;

  /*
   * 与 lab-webgl-check 完全同一组启动参数 + 同一组 mesa 环境变量。
   * 少一个 `--ignore-gpu-blocklist` 或少了 `LIBGL_ALWAYS_SOFTWARE`，
   * 这台无 GPU 的机器上就是 `BindToCurrentSequence failed`（实测踩过）。
   */
  browserRef = await puppeteer.launch({
    executablePath: CHROME,
    headless: false,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=gl',
      '--ignore-gpu-blocklist',
      '--enable-webgl',
      '--window-size=1280,900',
    ],
    env: { ...process.env, LIBGL_ALWAYS_SOFTWARE: '1', GALLIUM_DRIVER: 'llvmpipe' },
  });
  const browser = browserRef;

  const page = await browser.newPage();
  // 与真机窗口同尺寸：448 宽、800 高（工作区常见高度）
  await page.setViewport({ width: LAB_W, height: LAB_H, deviceScaleFactor: 1 });

  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

  await page.evaluateOnNewDocument((session) => {
    window.__cmds = [];
    window.aibar = {
      role: 'lab',
      lab: {
        current: async () => session,
        onSpec: () => () => {},
        requestAi: async () => ({ ok: false, message: '验收环境未配置模型' }),
      },
      window: {
        command: async (c) => {
          window.__cmds.push(c);
        },
        on: () => () => {},
        setClickThrough: async () => undefined,
      },
    };
  }, SESSION);

  await page.goto(`http://127.0.0.1:${port}/index.html?role=lab`, {
    waitUntil: 'networkidle0',
    timeout: 30000,
  });
  await page.waitForSelector('.lab-root', { timeout: 15000 });
  /*
   * 探针只在 3D 循环跑起来之后才有值。布局验收不该被"这台机器有没有 GPU"卡死：
   * 等不到就继续（下面会单独报一条 WebGL 状态），否则在无 GPU 的 CI 上
   * 整个脚本会因为一条与布局无关的原因直接退出。
   */
  await page
    .waitForFunction(() => (window.__aibarLabProbe?.().frame ?? 0) > 8, { timeout: 15000 })
    .catch(() => undefined);
  await sleep(400);
  const probe0 = await page.evaluate(() => (window.__aibarLabProbe ? window.__aibarLabProbe() : null));
  check(
    '前置：3D 循环真的在跑（否则下面的布局是在量一块空壳）',
    (probe0?.frame ?? 0) > 8,
    `frame=${probe0?.frame} webgl=${probe0?.webgl} error=${probe0?.error ?? 'null'}`,
  );

  const layout = await page.evaluate(() => {
    const q = (sel) => document.querySelector(sel);
    const rect = (sel) => {
      const el = q(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const css = (sel, prop) => {
      const el = q(sel);
      return el ? getComputedStyle(el)[prop] : null;
    };
    const root = q('.lab-root');
    return {
      root: rect('.lab-root'),
      radius: root ? getComputedStyle(root).borderRadius : null,
      bg: root ? getComputedStyle(root).backgroundColor : null,
      mainDisplay: css('.lab-main', 'display'),
      mainDir: css('.lab-main', 'flexDirection'),
      stage: rect('.lab-stage'),
      params: rect('.lab-params'),
      list: rect('.lab-list'),
      hud: rect('.lab-hud'),
      drag: rect('.lab-dragbar'),
      dragRegion: css('.lab-dragbar', 'appRegion') ?? css('.lab-dragbar', 'webkitAppRegion'),
      btnRegion: css('.lab-btn', 'appRegion') ?? css('.lab-btn', 'webkitAppRegion'),
      aiText: (q('.lab-btn-ai')?.textContent ?? '').trim(),
      closeText: (q('.lab-close')?.textContent ?? '').trim(),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });

  check(
    '① 448 宽下是单列布局（不是被裁掉的三栏）',
    layout.mainDisplay === 'flex' && layout.mainDir === 'column',
    `display=${layout.mainDisplay} direction=${layout.mainDir}`,
  );
  check(
    '① 无横向溢出（内容不超出窗口）',
    layout.overflowX <= 1,
    `scrollWidth-innerWidth=${layout.overflowX}px`,
  );
  check(
    '② 圆角卡片 + 半透明底（无边框窗口的边界全靠这两条）',
    layout.radius === '18px' && /rgba?\(/.test(layout.bg ?? ''),
    `radius=${layout.radius} bg=${layout.bg}`,
  );
  check(
    '③ 拖动带存在且 app-region=drag',
    layout.drag && layout.drag.h >= 8 && layout.dragRegion === 'drag',
    `h=${layout.drag?.h} region=${layout.dragRegion}`,
  );
  check(
    '③ 按钮是 no-drag（否则想点「暂停」会变成拖窗口）',
    layout.btnRegion === 'no-drag',
    `region=${layout.btnRegion}`,
  );
  check(
    '④ 右上角有 × 关闭按钮',
    layout.closeText === '×' && !!layout.hud,
    `text=${layout.closeText}`,
  );
  check(
    '⑤ 画布在参数区上方，且高度够用（≥200）',
    !!layout.stage && !!layout.params && layout.stage.top < layout.params.top && layout.stage.h >= 200,
    `stage.top=${layout.stage?.top} h=${layout.stage?.h} params.top=${layout.params?.top}`,
  );
  check(
    '⑤ 实验列表沉底（不再是左侧竖条）',
    !!layout.list && !!layout.params && layout.list.top >= layout.params.top,
    `list.top=${layout.list?.top} params.top=${layout.params?.top}`,
  );
  check(
    '⑤ 读数 HUD 落在画布范围内',
    !!layout.hud && !!layout.stage && layout.hud.top >= layout.stage.top && layout.hud.top < layout.stage.top + layout.stage.h,
    `hud.top=${layout.hud?.top}`,
  );
  check(
    '⑥ 顶部按钮是「重新读题」（不是"让 AI 读题生成实验"）',
    layout.aiText === '重新读题',
    `text=${layout.aiText}`,
  );

  await page.screenshot({ path: path.join(OUT_DIR, 'lab-sidebar-448.png') });

  // ④ 点 ×：必须真的发出 close-lab（不是只把 DOM 藏起来）
  await page.click('.lab-close');
  await sleep(200);
  const cmds = await page.evaluate(() => window.__cmds ?? []);
  check(
    '④ 点 × 真的下发 close-lab 命令',
    cmds.some((c) => c?.cmd === 'close-lab'),
    JSON.stringify(cmds.slice(-3)),
  );

  // ⑦ 拖宽到 1000：CSS 自适应回三栏
  await page.setViewport({ width: 1000, height: LAB_H, deviceScaleFactor: 1 });
  await sleep(400);
  const wide = await page.evaluate(() => {
    const main = document.querySelector('.lab-main');
    const get = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width) };
    };
    return {
      display: main ? getComputedStyle(main).display : null,
      list: get('.lab-list'),
      stage: get('.lab-stage'),
      params: get('.lab-params'),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  check(
    '⑦ 拖宽到 1000 后自动回到三栏（左列表 / 中画布 / 右参数）',
    wide.display === 'grid' &&
      !!wide.list &&
      !!wide.stage &&
      !!wide.params &&
      wide.list.left < wide.stage.left &&
      wide.stage.left < wide.params.left,
    `display=${wide.display} list.left=${wide.list?.left} stage.left=${wide.stage?.left} params.left=${wide.params?.left}`,
  );
  await page.screenshot({ path: path.join(OUT_DIR, 'lab-sidebar-1000.png') });

  check('⑧ 全程无 console error / pageerror', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

  const passed = checks.filter((c) => c.ok).length;
  const result = {
    at: new Date().toISOString(),
    viewport: { w: LAB_W, h: LAB_H },
    passed,
    total: checks.length,
    checks,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'fix8-lab-sidebar-check.json'), JSON.stringify(result, null, 2));
  console.log(`\n结果：${passed}/${checks.length} 通过`);
  if (passed !== checks.length) {
    console.log('失败项：', checks.filter((c) => !c.ok).map((c) => c.name).join('；'));
    process.exitCode = 1;
  }
}

main()
  .catch(async (err) => {
    console.error('验收脚本自身失败：', err);
    try {
      await browserRef?.close();
    } catch {
      /* 已关或没起来 */
    }
    try {
      serverRef?.close();
    } catch {
      /* 同上 */
    }
    process.exitCode = 2;
  })
  .finally(async () => {
    try {
      await browserRef?.close();
    } catch {
      /* 已关 */
    }
    try {
      serverRef?.close();
    } catch {
      /* 已关 */
    }
  });
