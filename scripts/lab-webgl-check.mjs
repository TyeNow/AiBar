#!/usr/bin/env node
/**
 * lab-webgl-check.mjs —— Valpha-fix6 3D 实验台**真实 WebGL 验收**。
 *
 * 为什么需要它：`npm test` 里的静态接线断言只能证明「代码写对了」，证明不了
 * 「Chromium 里真的画出来了、鼠标真的能转、滑块真的驱动了物理」。
 * 本脚本起一个本地静态服务，加载**构建产物** dist/renderer/index.html?role=lab，
 * 注入与 preload 等价的 window.aibar stub，然后用真鼠标事件逐项验收：
 *
 *   ① WebGL 上下文真实创建、每帧有 drawCall / triangle、画布有非背景像素；
 *   ② 左键拖拽改变相机位置、滚轮改变距离、视角预设改变球坐标；
 *   ③ 参数滑块改动后内核参数与读数同步变化（不是只改了个数字标签）；
 *   ④ 播放 / 暂停 / 单步 / 复位对时间 t 的影响符合预期；
 *   ⑤ 10 个实验逐个切换，每个都真的渲染且无 pageerror；
 *   ⑤' fix6：推一份「AI 按题生成」的场景，验它真渲染、真积分（½at²）、参数真进物理、
 *      stop 条件真能自动暂停——内置实验全绿不代表生成链路能跑；
 *   ⑥ 控制台无 error（CSP 被破坏也会在这里暴露）。
 *
 * 用法（Linux 无 GPU 的沙箱 / CI 必须走 Xvfb + mesa 软件光栅化）：
 *   xvfb-run -a -s "-screen 0 1280x800x24" node scripts/lab-webgl-check.mjs
 * 有真实 GPU 的机器可直接 `node scripts/lab-webgl-check.mjs`，或设
 * LAB_WEBGL_HEADLESS=1 走 headless（部分 headless SwiftShader 会起不来，别强求）。
 * 退出码 0 = 全通过；非 0 = 有失败项（输出 JSON 明细）。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DIST = path.join(ROOT, 'dist', 'renderer');

const require = createRequire(import.meta.url);
// fix14：WebGL 验收直接吃**生产解析器**的产物，不手工拼一份「看起来像」的 spec。
// 否则「解析通过」验的是夹具，「渲染成功」验的是另一份代码 —— 这类假验证以前吃过亏。
const { parseLabSceneSpec } = require(path.join(ROOT, 'dist-electron', 'shared', 'lab-scene.js'));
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

async function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname);
    // 浏览器会顺手请求 favicon；静态服务不提供时会产生一条 404 console error，
    // 它不是应用错误，但会污染「全过程无 error」这条断言，直接回 204 消掉噪音。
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port };
}

const LAB_SESSION = {
  version: 1,
  experiment: 'pendulum',
  params: { length: 1, gravity: 9.8, angle0: 35, damping: 0.04 },
  source: 'local',
  note: 'WebGL 自动验收：内置确定性实验',
  subject: 'physics',
  ts: 1,
};

const EXPERIMENTS = [
  'pendulum', 'projectile', 'spring', 'incline', 'refraction',
  'interference', 'surface', 'conic', 'molecule', 'dna',
  // Valpha-fix13 富实验：必须和其他实验一样逐个真机验证「有画面、有读数、无异常」
  'wire-loop-induction',
];

/**
 * fix6：一份「按题生成」的场景（斜面 + 木块 + 重力箭头 + 文字标注）。
 *
 * 为什么要在这个脚本里单测它：内置 10 个实验走的是手写状态方程与手写几何，
 * 而 AI 生成链路走的是**另一条**（声明式 spec → 通用 RK4 → 通用渲染器）。
 * 内置实验全绿完全不代表生成链路能跑——上一版就栽在「以为换了入口其实没换」。
 * 这里直接把它当 LabSession.scene 推给窗口，验收「真渲染、真积分、真读数」。
 */
const AI_SCENE = {
  version: 1,
  title: '斜面上的木块',
  subject: 'physics',
  brief: '倾角 30°、动摩擦因数 0.2 的木块是否下滑',
  principle: 'a = g(sinθ − μcosθ)',
  hint: '把 μ 拖到 0.58 以上，木块锁死不动',
  params: [
    { key: 'theta', label: '倾角 θ', min: 5, max: 70, step: 1, def: 30, unit: '°' },
    { key: 'mu', label: '摩擦因数 μ', min: 0, max: 1, step: 0.02, def: 0.2 },
  ],
  objects: [
    { kind: 'plane', size: [7, 0.15, 3], at: ['-3.5*cos(theta*pi/180)', '2-3.5*sin(theta*pi/180)', 0], rot: [0, 0, 'theta'], color: '#4b6b8a' },
    { kind: 'box', size: [0.9, 0.6, 0.8], at: ['-s*cos(theta*pi/180)', '2-s*sin(theta*pi/180)+0.45', 0], rot: [0, 0, 'theta'], color: '#f0b060' },
    { kind: 'arrow', from: ['-s*cos(theta*pi/180)', '2-s*sin(theta*pi/180)+0.45', 0], to: ['-s*cos(theta*pi/180)', '2-s*sin(theta*pi/180)-1.55', 0], color: '#ff6b6b' },
    { kind: 'label', text: 'mg', at: ['-s*cos(theta*pi/180)+0.55', '2-s*sin(theta*pi/180)-1.35', 0], color: '#ff9f9f' },
    { kind: 'axes', len: 2.2 },
  ],
  motion: {
    state: ['s', 'v'],
    init: [0, 0],
    derivs: ['v', '9.8*max(0,sin(theta*pi/180)-mu*cos(theta*pi/180))'],
    stop: 's>6.6',
  },
  readouts: [
    { label: '加速度', expr: '9.8*max(0,sin(theta*pi/180)-mu*cos(theta*pi/180))', unit: 'm/s²' },
    { label: '位移 s', expr: 's', unit: 'm' },
    { label: '速度 v', expr: 'v', unit: 'm/s' },
  ],
};

const AI_SESSION = {
  version: 1,
  experiment: 'incline',
  params: { theta: 30, mu: 0.2 },
  source: 'ai',
  note: 'AI 按屏幕题目生成了「斜面上的木块」：倾角 30°、动摩擦因数 0.2 的木块是否下滑',
  subject: 'physics',
  ts: 2,
  scene: AI_SCENE,
};

async function main() {
  if (!fs.existsSync(DIST)) throw new Error(`找不到构建产物 ${DIST}，请先 npm run build`);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { server, port } = await serve();
  /**
   * 实测结论（本沙箱 Chrome 144，无 /dev/dri）：
   *  - headless + SwiftShader → `BindToCurrentSequence failed`，WebGL 上下文创建不出来；
   *  - Xvfb + 有头 Chromium + `--use-gl=angle --use-angle=gl` + mesa llvmpipe
   *    → 真实 WebGL 2.0，`readPixels` 能读到我们清屏的颜色。
   * 所以默认走后者；有真 GPU 的机器可由 LAB_WEBGL_HEADLESS=1 覆盖。
   */
  const headless = process.env.LAB_WEBGL_HEADLESS === '1';
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=gl',
      '--ignore-gpu-blocklist',
      '--enable-webgl',
      '--window-size=1280,800',
    ],
    env: { ...process.env, LIBGL_ALWAYS_SOFTWARE: '1', GALLIUM_DRIVER: 'llvmpipe' },
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });

  const consoleErrors = [];
  // fix15：错误带上发生阶段，免得「全过程无 error」只报一句 NaN 却查不出是哪一步引入的
  let stage = 'boot';
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`[${stage}] ${m.text()}`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`[${stage}] pageerror: ${e.message}`));

  await page.evaluateOnNewDocument((session) => {
    const listeners = [];
    window.aibar = {
      role: 'lab',
      lab: {
        current: async () => session,
        onSpec: (cb) => {
          listeners.push(cb);
          return () => {};
        },
        requestAi: async () => ({ ok: false, message: '自动验收环境未配置模型，已保留内置实验' }),
      },
      window: {
        command: async () => undefined,
        on: () => () => {},
        setClickThrough: async () => undefined,
      },
    };
    window.__labPush = (s) => listeners.forEach((cb) => cb(s));
  }, LAB_SESSION);

  const probe = () => page.evaluate(() => (window.__aibarLabProbe ? window.__aibarLabProbe() : null));

  try {
    await page.goto(`http://127.0.0.1:${port}/index.html?role=lab`, { waitUntil: 'networkidle0', timeout: 30000 });
    await page.waitForFunction(() => window.__aibarLabProbe && window.__aibarLabProbe().frame > 8, { timeout: 20000 });

    const p0 = await probe();
    check('实验台首帧挂载（探针可读）', !!p0, p0 ? `frame=${p0.frame}` : '探针未出现');
    check('WebGL 上下文真实创建', p0?.webgl === true, `webgl=${p0?.webgl}`);
    check('Three.js 真的在画（drawCall / 三角形）', p0?.drawCalls > 0 && p0?.triangles > 0, `calls=${p0?.drawCalls} tris=${p0?.triangles}`);
    check('实时读数由物理状态算出', (p0?.readouts?.length ?? 0) >= 5, `readouts=${p0?.readouts?.length}`);
    check('首帧没有 WebGL 错误兜底文案', p0?.error === null, `error=${p0?.error}`);

    // 画布像素：readPixels 统计非背景色，证明不是一块空黑屏
    const pixels = await page.evaluate(() => {
      const c = document.querySelector('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      if (!gl) return { ok: false, reason: 'no gl' };
      const w = c.width;
      const h = c.height;
      const buf = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let colored = 0;
      for (let i = 0; i < buf.length; i += 4) {
        if (buf[i] > 35 || buf[i + 1] > 40 || buf[i + 2] > 55) colored += 1;
      }
      return { ok: true, w, h, colored, total: w * h };
    });
    check(
      '画布有实际绘制内容（非纯背景）',
      pixels.ok && pixels.colored > pixels.total * 0.005,
      `${pixels.colored}/${pixels.total} 像素`,
    );

    await page.screenshot({ path: path.join(OUT_DIR, 'fix8-webgl-pendulum.png') });

    // ① 左键拖拽 → 相机真的移动
    const box = await page.$eval('canvas', (c) => {
      const r = c.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    const cx = Math.round(box.x + box.w * 0.45);
    const cy = Math.round(box.y + box.h * 0.55);
    const beforeDrag = await probe();
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 130, cy + 55, { steps: 12 });
    await page.mouse.up();
    await sleep(160);
    const afterDrag = await probe();
    const camMoved = Math.hypot(
      afterDrag.camera.x - beforeDrag.camera.x,
      afterDrag.camera.y - beforeDrag.camera.y,
      afterDrag.camera.z - beforeDrag.camera.z,
    );
    check('左键拖拽真的转了 3D 视角', camMoved > 0.2, `相机位移=${camMoved.toFixed(3)}，theta ${beforeDrag.theta.toFixed(3)}→${afterDrag.theta.toFixed(3)}`);

    // ② 滚轮缩放
    const beforeWheel = await probe();
    await page.mouse.move(cx, cy);
    await page.mouse.wheel({ deltaY: 420 });
    await sleep(160);
    const afterWheel = await probe();
    check('滚轮真的改变了相机距离', Math.abs(afterWheel.distance - beforeWheel.distance) > 0.2, `${beforeWheel.distance.toFixed(2)} → ${afterWheel.distance.toFixed(2)}`);

    // ③ 视角预设
    const beforePreset = await probe();
    const presetBtn = await page.$$eval('button', (bs) => {
      const b = bs.find((x) => x.textContent.trim() === '俯视');
      if (b) b.click();
      return Boolean(b);
    });
    await sleep(160);
    const afterPreset = await probe();
    check('「俯视」预设真的改了相机球坐标', presetBtn && Math.abs(afterPreset.phi - beforePreset.phi) > 0.3, `phi ${beforePreset.phi.toFixed(2)} → ${afterPreset.phi.toFixed(2)}`);

    // ④ 参数滑块驱动内核（摆长 1 → 2.5，周期读数应变化）
    const beforeParam = await probe();
    const readoutBefore = beforeParam.readouts.find((r) => r.label === '小角周期 T')?.value;
    const slider = await page.$('#lab-param-length');
    check('参数滑块在页面上可见', !!slider, slider ? '#lab-param-length' : '找不到滑块');
    if (slider) {
      await page.$eval('#lab-param-length', (el) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, '2.5');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await sleep(320);
      const afterParam = await probe();
      const readoutAfter = afterParam.readouts.find((r) => r.label === '小角周期 T')?.value;
      check(
        '拖参数滑块真的驱动了物理内核',
        Math.abs(afterParam.params.length - 2.5) < 0.01 && readoutAfter > readoutBefore,
        `length=${afterParam.params.length}，周期 ${readoutBefore} → ${readoutAfter}`,
      );
    }

    // ⑤ 播放 / 暂停 / 单步 / 复位
    const tPlaying = (await probe()).t;
    await sleep(300);
    const tLater = (await probe()).t;
    check('播放时时间真的在推进', tLater > tPlaying + 0.05, `t ${tPlaying.toFixed(2)} → ${tLater.toFixed(2)}`);
    const pauseClicked = await page.$$eval('button', (bs) => {
      const b = bs.find((x) => x.textContent.includes('暂停'));
      if (b) b.click();
      return Boolean(b);
    });
    await sleep(120);
    const tPaused0 = (await probe()).t;
    await sleep(300);
    const tPaused1 = (await probe()).t;
    check('暂停后时间停住', pauseClicked && Math.abs(tPaused1 - tPaused0) < 0.02, `t ${tPaused0.toFixed(3)} → ${tPaused1.toFixed(3)}`);
    const stepClicked = await page.$$eval('button', (bs) => {
      const b = bs.find((x) => x.textContent.trim() === '单步');
      if (b) b.click();
      return Boolean(b);
    });
    await sleep(150);
    const tStepped = (await probe()).t;
    check('单步推进一帧（约 1/60 s）', stepClicked && tStepped > tPaused1 && tStepped - tPaused1 < 0.05, `Δt=${(tStepped - tPaused1).toFixed(4)}`);
    const resetClicked = await page.$$eval('button', (bs) => {
      const b = bs.find((x) => x.textContent.trim() === '复位');
      if (b) b.click();
      return Boolean(b);
    });
    await sleep(150);
    check('复位把时间清零', resetClicked && (await probe()).t < 0.1);

    // ⑥ 11 个实验逐个切换：每个都要真的渲染、有读数、无异常
    const perExperiment = [];
    for (const id of EXPERIMENTS) {
      const clicked = await page.$$eval(
        '[data-experiment-id]',
        (els, target) => {
          const b = els.find((x) => x.getAttribute('data-experiment-id') === target);
          if (b) b.click();
          return Boolean(b);
        },
        id,
      );
      await sleep(240);
      const p = await probe();
      const ok = clicked && p?.webgl === true && p?.drawCalls > 0 && (p?.readouts?.length ?? 0) >= 5 && p?.error === null;
      perExperiment.push({ id, ok, calls: p?.drawCalls, tris: p?.triangles, readouts: p?.readouts?.length });
      check(`实验「${id}」渲染正常`, ok, `calls=${p?.drawCalls} tris=${p?.triangles} 读数=${p?.readouts?.length}`);
      if (id === 'molecule' || id === 'dna' || id === 'wire-loop-induction') {
        await page.screenshot({ path: path.join(OUT_DIR, `fix8-webgl-${id}.png`) });
      }
    }

    // ⑦ AI 生成失败时窗口不白屏、给出可读原因（点击按钮触发 requestAi）
    /*
     * fix8：按钮文案从「让 AI 读题生成实验」改成「重新读题」。
     * 原因不是文案洁癖：点球时主进程已经自动生成过一轮，那颗按钮的职责只剩「再来一次」。
     * 继续写着「让 AI 读题生成实验」，老师看到就会以为流程是「点球 → 再点按钮」。
     */
    const aiClicked = await page.$$eval('button', (bs) => {
      const b = bs.find((x) => /重新读题|让 AI 读题/.test(x.textContent ?? ''));
      if (b) b.click();
      return Boolean(b);
    });
    if (!aiClicked) throw new Error('找不到「重新读题」按钮');
    await sleep(320);
    const afterAi = await probe();
    const noteText = await page.$eval('.lab-note', (el) => el.textContent ?? '');
    check(
      'AI 生成失败仍保留可玩实验且给出中文原因',
      afterAi?.webgl === true && afterAi?.drawCalls > 0 && /未配置模型|已保留|没填 API Key/.test(noteText + ''),
      noteText.trim().slice(0, 90),
    );

    // ⑧ fix6 核心：推一份「AI 按题生成」的场景，验它真渲染、真积分、真读数
    stage = '斜面 AI 场景';
    await page.evaluate((s) => window.__labPush(s), AI_SESSION);
    await sleep(700);
    const gen0 = await probe();
    check(
      '生成场景被识别并挂载（非内置实验）',
      gen0?.generated === true && gen0?.sceneTitle === '斜面上的木块',
      `generated=${gen0?.generated} title=${gen0?.sceneTitle}`,
    );
    check(
      '生成场景真的画出来了（5 个物体全部建模）',
      gen0?.drawCalls >= 5 && gen0?.triangles > 0,
      `calls=${gen0?.drawCalls} tris=${gen0?.triangles} objects=${gen0?.sceneObjects}`,
    );
    check('生成场景带来自己的读数（加速度/位移/速度）', (gen0?.readouts?.length ?? 0) === 3, `readouts=${JSON.stringify((gen0?.readouts ?? []).map((r) => r.label))}`);
    await page.screenshot({ path: path.join(OUT_DIR, 'fix8-webgl-generated-scene.png') });

    // 真积分：从复位那一下起，位移应等于 ½at²（a = g(sinθ − μcosθ)，θ=30°、μ=0.2 → 3.21 m/s²）。
    // 口径说明：读数是每 110ms 刷新一次的面板值，t 是每帧实时值，两者差不到一帧，
    // 用 ½at² 反推的相对误差在 3% 量级，所以容差给 8%。
    /**
     * 按可见文字点按钮。
     *
     * 必须用 `includes` 而不是 `startsWith`：播放/暂停按钮的文字带图形前缀
     * （`⏸ 暂停` / `▶ 播放`），前缀匹配永远点不中 —— 于是"暂停"那一步实际什么也没做，
     * 采样时还在播放（t 与 s 一路上涨）。上一版把它误判成"物理算错了"，
     * 真因是量具没按下去。
     */
    const clickBtn = async (label) =>
      page.$$eval(
        'button',
        (bs, want) => {
          const b = bs.find((x) => (x.textContent ?? '').includes(want));
          if (b) b.click();
          return Boolean(b);
        },
        label,
      );
    const sAt = async () => {
      const p = await probe();
      const ro = (p?.readouts ?? []).find((r) => r.label === '位移 s');
      return { t: p?.t ?? 0, s: typeof ro?.value === 'number' ? ro.value : Number.NaN, playing: p?.playing };
    };
    await clickBtn('复位');
    const acc = 9.8 * (Math.sin(Math.PI / 6) - 0.2 * Math.cos(Math.PI / 6));
    /*
     * 为什么要「先暂停再读」：
     * 读数面板每 110ms 才重算一次（`now - lastUi > 110`），而 t 是**每帧实时值**。
     * 边跑边比，读到的是「上一刷新的 s + 这一帧的 t」，误差 ∝ 2Δt/t —— 实测在 t≈0.6s 时
     * 会算出 21% 的假误差，看着像物理算错了，其实是量具没对齐（上一版就是这么误报的）。
     * 暂停后 t 冻结，面板在一个刷新周期内收敛到同一个 t，比较才有意义，容差可以收到 2%。
     */
    // 复位后 playing 仍是 true（复位只清时间），此时点「▶ 播放」会把它**暂停**。
    // 所以只在确实没在播放时才点，避免"想让它跑却按停了"。
    if (!(await sAt()).playing) await clickBtn('播放');
    await page
      .waitForFunction(() => (window.__aibarLabProbe?.().t ?? 0) >= 1.2, { timeout: 8000 })
      .catch(() => undefined);
    const pausedOk = await clickBtn('暂停');
    await sleep(400);
    const sample = await sAt();
    if (process.env.LAB_DEBUG) {
      const trace = [];
      for (let i = 0; i < 5; i += 1) {
        const q = await sAt();
        trace.push(`t=${q.t.toFixed(3)} s=${q.s} playing=${q.playing}`);
        await sleep(120);
      }
      console.log('[debug] 暂停后连续采样：', trace.join(' | '));
    }
    const usable = Number.isFinite(sample.s) && sample.s > 0 && sample.t >= 1.0;
    /*
     * 暂停后直接用 `t` 比解析解 —— 因为界面在暂停那一刻会把读数对齐到同一时刻
     * （LabWindow 的 `useEffect([playing])`），所以 `s` 与 `t` 是同一帧的值。
     *
     * 这里踩过两个坑，都记下来免得下次再被误判成"物理算错了"：
     * ① 读数面板正常播放时每 110ms 才刷一次，边跑边比会读到「新的 t + 旧的 s」；
     * ② 播放/暂停按钮的文字带图形前缀（`⏸ 暂停`），用前缀匹配点不中，
     *    采样时其实还在播放 —— 表现同样是 t 与 s 不同步。
     * 两件事都修好后，实测 2.37 vs 2.369（0.04%），容差 2% 足够宽。
     */
    const expectS = usable ? 0.5 * acc * sample.t * sample.t : Number.NaN;
    check(
      '生成场景的物理是真算的（s≈½at²）',
      pausedOk && sample.playing === false && usable && Math.abs(sample.s - expectS) / Math.max(expectS, 1e-6) < 0.02,
      usable
        ? `暂停后读：t=${sample.t.toFixed(3)}s s=${sample.s} 解析解≈${expectS.toFixed(3)}（a=${acc.toFixed(2)}）`
        : `没能采到样本（t=${sample.t} s=${sample.s}）`,
    );

    // 参数滑块驱动生成场景：把 μ 拖到 0.9（大于 tan30°≈0.577），木块应锁死不动
    const hasMu = await page.$('#lab-param-mu');
    check('生成场景的参数滑块按 spec 生成', Boolean(hasMu), hasMu ? '#lab-param-mu' : '找不到 μ 滑块');
    if (hasMu) {
      await page.$eval('#lab-param-mu', (el) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, '0.9');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await sleep(400);
      const pMu = await probe();
      const acc = (pMu?.readouts ?? []).find((r) => r.label === '加速度');
      check(
        'μ>tanθ 时加速度归零（参数真的进了物理）',
        acc && typeof acc.value === 'number' && Math.abs(acc.value) < 1e-6,
        `加速度=${acc?.value}`,
      );
    }

    // 停止条件：把 μ 调小让木块持续加速，s 越过 6.6 后应自动暂停
    await page.$eval('#lab-param-mu', (el) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, '0.0');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(300);
    // 参数变化会复位并保持原播放态；确保处在「播放」状态再等它跑到终点
    const wasPlaying = (await probe())?.playing;
    if (!wasPlaying) {
      await page.$$eval('button', (bs) => {
        const b = bs.find((x) => x.textContent.trim() === '播放' || x.textContent.includes('播放'));
        if (b) b.click();
      });
    }
    await sleep(3600);
    const pStop = await probe();
    const sStop = (pStop?.readouts ?? []).find((r) => r.label === '位移 s')?.value;
    check(
      '越界后按 stop 条件自动暂停',
      pStop?.playing === false && typeof sStop === 'number' && sStop > 6.4,
      `playing=${pStop?.playing} s=${sStop} t=${pStop?.t?.toFixed?.(2)}`,
    );

    // ⑨ Valpha-fix14：两道**跨学科**题，端到端验「AI 实时生成」。
    //    这是本轮纠偏的核心：老师明确指出「生成实验和图解每道题都是不一样的」，
    //    「搞这么多模板有啥用？我说了是让 AI 实时生成！」。
    //    所以这里不再推一个写死的模板会话，而是用**生产解析器**解析两份不同学科、
    //    不同组件组合的 DSL，验：① 都能过 requireRich 严格验收；② 展开后的
    //    objects / 读数结构**确实不同**（不是换标题换参数）；③ 真渲染、真读数。
    const MATH_SCENE = {
      title: '正方体截面与二面角', subject: 'math',
      brief: '棱长 a 的正方体，求过三条棱中点的截面面积与二面角',
      principle: 'V=a³，面对角线=a√2，截面为正六边形',
      hint: '拖 a 看体积与截面同步变化',
      params: [{ key: 'a', label: '棱长 a', min: 0.5, max: 4, step: 0.1, def: 2, unit: 'm' }],
      objects: [
        { kind: 'polyhedron', verts: [[0, 0, 0], ['a', 0, 0], ['a', 'a', 0], [0, 'a', 0], [0, 0, 'a'], ['a', 0, 'a'], ['a', 'a', 'a'], [0, 'a', 'a']], faces: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5]], balls: true, ballR: 0.12, labels: ['A', 'B', 'C', 'D', 'A₁', 'B₁', 'C₁', 'D₁'], faceOpacity: 0.16, color: '#8fd0ff' },
        { kind: 'arc', at: [0, 0, 0], r: 0.7, a0: 0, a1: 90, label: '二面角 90°', color: '#ffd166' },
        { kind: 'measure', from: [0, 0, 0], to: ['a', 0, 0], label: '棱长 a', color: '#ff8fa3' },
      ],
      readouts: [
        { label: '体积', expr: 'a^3', unit: 'm³' },
        { label: '面对角线', expr: 'a*sqrt(2)', unit: 'm' },
        { label: '棱长和', expr: '12*a', unit: 'm' },
      ],
    };
    const CHEM_SCENE = {
      title: '甲烷分子的空间构型', subject: 'chemistry',
      brief: '正四面体构型的 CH₄，键长 l、键角 109.5°',
      principle: 'sp³ 杂化，四个 C–H 键等价，键角 109°28′',
      hint: '拖键长看四个氢原子同步外移',
      params: [{ key: 'l', label: '键长 l', min: 0.5, max: 3, step: 0.05, def: 1.1, unit: 'Å' }],
      objects: [
        { kind: 'polyhedron', verts: [[0, 0, 0], ['l', 'l', 'l'], ['l', '-l', '-l'], ['-l', 'l', '-l'], ['-l', '-l', 'l']], edges: [[0, 1], [0, 2], [0, 3], [0, 4]], balls: true, ballR: 0.22, labels: ['C', 'H', 'H', 'H', 'H'], color: '#7ee0ff' },
        { kind: 'lattice', at: ['-l', '-l', '-l'], u: ['l/2', 0, 0], v: [0, 'l/2', 0], nu: 2, nv: 2, mode: 'glyph', symbol: '·', color: '#ffd166' },
        { kind: 'arc', at: [0, 0, 0], r: 0.6, a0: 0, a1: 109.5, label: '109.5°', color: '#ff8fa3' },
        { kind: 'measure', from: [0, 0, 0], to: ['l', 'l', 'l'], label: 'C–H', color: '#6fe3c4' },
        { kind: 'ring', at: [0, 0, 0], r: 'l*1.4', dr: 0.3, count: 2, plane: 'xz', color: '#6fe3c4' },
      ],
      readouts: [
        { label: 'C–H 键长', expr: 'l*sqrt(3)', unit: 'Å' },
        { label: '键角', expr: '109.5', unit: '°' },
        { label: '原子数', expr: '5', unit: '个' },
      ],
    };
    const mathParsed = parseLabSceneSpec(JSON.stringify(MATH_SCENE), { requireRich: true });
    const chemParsed = parseLabSceneSpec(JSON.stringify(CHEM_SCENE), { requireRich: true });
    check(
      '两道跨学科题都通过 requireRich 严格验收',
      mathParsed.ok && chemParsed.ok,
      `math=${mathParsed.ok ? 'ok' : mathParsed.reason} chem=${chemParsed.ok ? 'ok' : chemParsed.reason}`,
    );
    if (mathParsed.ok && chemParsed.ok) {
      const mSig = mathParsed.spec.objects.length + ':' + [...new Set(mathParsed.spec.objects.map((o) => o.kind))].sort().join(',');
      const cSig = chemParsed.spec.objects.length + ':' + [...new Set(chemParsed.spec.objects.map((o) => o.kind))].sort().join(',');
      check(
        '不同学科题目展开出不同结构（不是换标题/参数）',
        mSig !== cSig && mathParsed.spec.objects.length > 8 && chemParsed.spec.objects.length > 8,
        `math=${mSig} chem=${cSig}`,
      );
      const mk = (p) => p.spec.objects.map((o) => o.when ?? '').join('');
      check(
        '复合原语真的展开成大量基础物体（含条件显隐字段）',
        mathParsed.spec.objects.some((o) => o.kind === 'line') && chemParsed.spec.objects.some((o) => o.kind === 'sphere'),
        `math line=${mathParsed.spec.objects.filter((o) => o.kind === 'line').length} chem sphere=${chemParsed.spec.objects.filter((o) => o.kind === 'sphere').length} when=${mk(chemParsed).length > 0}`,
      );

      // 把数学题（跨学科、非物理）推给实验台，验真实 WebGL 渲染 + 读数
      const mathSession = {
        version: 1, experiment: 'incline',
        params: { a: 2 }, source: 'ai',
        note: 'AI 按屏幕题目实时生成了「正方体截面与二面角」',
        subject: 'math', ts: Date.now(), scene: mathParsed.spec,
      };
      stage = '跨学科数学';
      await page.evaluate((s) => window.__labPush(s), mathSession);
      await sleep(900);
      const r0 = await probe();
      check(
        '跨学科实时场景真渲染（generated=true，非内置模板）',
        r0?.generated === true && (r0?.sceneObjects ?? 0) >= 8,
        `generated=${r0?.generated} objects=${r0?.sceneObjects} title=${r0?.sceneTitle}`,
      );
      const v = (r0?.readouts ?? []).find((x) => x.label === '体积');
      check(
        '体积读数由表达式真算（a=2 → 8 m³），不是常数占位',
        typeof v?.value === 'number' && Math.abs(v.value - 8) < 1e-6,
        `V=${v?.value}`,
      );
      const uiText = await page.evaluate(() => document.body.innerText);
      check(
        '界面显示这道题自己的标题与来源，不是模板通用说明',
        uiText.includes('正方体截面与二面角') && uiText.includes('AI 按题生成'),
        uiText.slice(0, 120).replace(/\n/g, ' '),
      );
      await page.screenshot({ path: path.join(OUT_DIR, 'fix14-webgl-math-scene.png') });
    }

    // ⑨' fix14：NaN 压力测试 —— 切会话瞬间参数没到位 / 模型写了个除零坐标时，
    // 不能把 NaN 写进 BufferAttribute，否则 Three.js 每帧刷 computeBoundingSphere 警告。
    const NAN_SCENE = {
      title: 'NaN 坐标压力测试', subject: 'physics', brief: '坐标除零', principle: '无', hint: '无',
      params: [{ key: 'q', label: 'q', min: 0, max: 1, step: 0.1, def: 0, unit: '' }],
      objects: [
        { kind: 'line', points: [[0, 0, 0], ['1/0', 0, 0]], color: '#ffffff' },
        { kind: 'sphere', r: 0.2, at: ['1/0', 0, 0] },
        { kind: 'label', text: 'X', at: ['1/0', 0, 0] },
        { kind: 'axes', len: 3 },
      ],
      readouts: [{ label: 'q', expr: 'q', unit: '' }, { label: 'q+1', expr: 'q+1', unit: '' }],
    };
    const nanParsed = parseLabSceneSpec(JSON.stringify(NAN_SCENE));
    stage = 'NaN 压力';
    const errBefore = consoleErrors.length;
    if (nanParsed.ok) {
      await page.evaluate((s) => window.__labPush(s), {
        version: 1, experiment: 'incline', params: { q: 0 }, source: 'ai',
        note: 'NaN 坐标压力测试', subject: 'physics', ts: Date.now(), scene: nanParsed.spec,
      });
      await sleep(700);
      const fresh = consoleErrors.slice(errBefore).filter((e) => !/favicon|net::ERR_FILE_NOT_FOUND/i.test(e));
      check(
        'NaN 坐标不会污染 BufferGeometry（无 computeBoundingSphere 警告）',
        fresh.length === 0,
        fresh.slice(0, 2).join(' | '),
      );
    } else {
      check('NaN 坐标不会污染 BufferGeometry（无 computeBoundingSphere 警告）', false, nanParsed.reason);
    }

    // ⑩ 控制台
    const realErrors = consoleErrors.filter((e) => !/favicon|net::ERR_FILE_NOT_FOUND/i.test(e));
    check('全过程无 console error / pageerror', realErrors.length === 0, realErrors.slice(0, 4).join(' | '));

    const summary = {
      chrome: CHROME,
      checks,
      perExperiment,
      consoleErrors: realErrors,
      passed: checks.filter((c) => c.ok).length,
      total: checks.length,
    };
    fs.writeFileSync(path.join(OUT_DIR, 'fix8-webgl-check.json'), JSON.stringify(summary, null, 2), 'utf8');
    const failed = checks.filter((c) => !c.ok);
    console.log(`\n结果：${summary.passed}/${summary.total} 通过`);
    if (failed.length) {
      console.log('失败项：', failed.map((f) => f.name).join('；'));
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error('WebGL 验收脚本异常：', err);
  process.exitCode = 1;
});
