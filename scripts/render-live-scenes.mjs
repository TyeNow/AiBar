#!/usr/bin/env node
/**
 * render-live-scenes.mjs —— 把**真机模型当场写的场景**渲染成截图，供人眼验收「具象化」。
 *
 * 为什么要有它：物体数量 / kind 直方图 / 结构签名都只能证明「不是同一份模板」，
 * 证明不了「画面真的把这道题的几何画出来了」。之前吃过「自己看夹具截图冒充真机」的亏。
 * 本脚本读 live-scene-test.mjs 落下的原始模型回复（raw），用**生产解析器**解析，
 * 推给真实实验台窗口，逐题截图。截图给谁看？给人看，也给自己看。
 *
 * 用法：
 *   xvfb-run -a -s "-screen 0 1280x800x24" node scripts/render-live-scenes.mjs [结果JSON]
 * 默认读 /workspace/evidence/fix14-live-scene.json，输出到 evidence/fix15-live-*.png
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
const OUT = path.resolve(ROOT, '..', 'evidence');
const require = createRequire(import.meta.url);
const { parseLabSceneSpec } = require(path.join(ROOT, 'dist-electron', 'shared', 'lab-scene.js'));
const DATA = process.argv[2] || '/workspace/evidence/fix14-live-scene.json';
const PREFIX = process.env.SHOT_PREFIX || 'fix15-live';
const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon',
};

const LAB_SESSION = {
  version: 1, experiment: 'pendulum',
  params: { length: 1, gravity: 9.8, angle0: 35, damping: 0.04 },
  source: 'local', note: '真机场景渲染验收：起始内置实验', subject: 'physics', ts: 1,
};

async function serve() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.join(DIST, rel);
    if (!file.startsWith(DIST) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!fs.existsSync(DIST)) throw new Error(`找不到构建产物 ${DIST}，请先 npm run build`);
  fs.mkdirSync(OUT, { recursive: true });
  const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  const { server, port } = await serve();
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: false,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
      '--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-webgl',
      '--window-size=1280,800'],
    env: { ...process.env, LIBGL_ALWAYS_SOFTWARE: '1', GALLIUM_DRIVER: 'llvmpipe' },
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  await page.evaluateOnNewDocument((session) => {
    const listeners = [];
    window.aibar = {
      role: 'lab',
      lab: {
        current: async () => session,
        onSpec: (cb) => { listeners.push(cb); return () => {}; },
        requestAi: async () => ({ ok: false, message: '截图验收环境不调用模型' }),
      },
      window: { command: async () => undefined, on: () => () => {}, setClickThrough: async () => undefined },
    };
    window.__labPush = (s) => listeners.forEach((cb) => cb(s));
  }, LAB_SESSION);

  try {
    await page.goto(`http://127.0.0.1:${port}/index.html?role=lab`, { waitUntil: 'networkidle0', timeout: 30000 });
    await page.waitForFunction(() => window.__aibarLabProbe && window.__aibarLabProbe().frame > 8, { timeout: 20000 });

    const tags = ['math', 'chem', 'physics'];
    const sessions = [];
    for (let i = 0; i < data.cases.length; i += 1) {
      const c = data.cases[i];
      const before = errors.length;
      const parsed = parseLabSceneSpec(c.raw, { requireRich: true });
      if (!parsed.ok) { console.log(`FAIL ${c.title}: ${parsed.reason}`); continue; }
      const spec = parsed.spec;
      const params = Object.fromEntries(spec.params.map((p) => [p.key, p.def]));
      const session = {
        version: 1, experiment: 'incline', params, source: 'ai',
        note: `AI 按屏幕题目生成了「${spec.title}」：${spec.brief}`,
        subject: spec.subject, ts: Date.now(), scene: spec,
      };
      sessions.push(session);
      await page.evaluate((s) => window.__labPush(s), session);
      await sleep(1200);
      const p = await page.evaluate(() => (window.__aibarLabProbe ? window.__aibarLabProbe() : null));
      const tag = tags[i] || `case${i + 1}`;
      const file = path.join(OUT, `${PREFIX}-${tag}.png`);
      await page.screenshot({ path: file });
      console.log(`${c.title} → ${file}`);
      console.log(`  generated=${p?.generated} objects=${p?.sceneObjects} drawCalls=${p?.drawCalls} tris=${p?.triangles} readouts=${JSON.stringify(p?.readouts?.slice(0, 5) ?? [])}`);
      const fresh = errors.slice(before);
      console.log(`  本场景新增 console error: ${fresh.length}`);
      for (const e of fresh) console.log('    ERR:', e);
    }
    // STRESS=N：反复来回切场景，专抓「切换瞬间旧 geometry 已 dispose、新参数没到位」
    // 这类偶发 computeBoundingSphere NaN。之前两次都是复跑就消失，不能靠运气放过。
    const stress = Number(process.env.STRESS || 0);
    if (stress > 0 && sessions.length > 0) {
      const before = errors.length;
      for (let k = 0; k < stress; k += 1) {
        const s = sessions[k % sessions.length];
        await page.evaluate((x) => window.__labPush(x), s);
        await sleep(180);
      }
      const fresh = errors.slice(before);
      console.log(`STRESS ${stress} 次切换 → 新增 error ${fresh.length}`, fresh.slice(0, 3));
    }
    console.log('console errors:', errors.length, errors.slice(0, 5));
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
