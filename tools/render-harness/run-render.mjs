/**
 * 无头驱动：起静态服务 + Chromium(swiftshader) 逐例渲染三科真机场景并截图。
 * 输出到 /workspace/aibar/render-output/<subject>-<idx>.png
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, 'dist');
const out = path.join(process.cwd(), 'render-output');
fs.mkdirSync(out, { recursive: true });

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url || '/');
  if (p === '/') p = '/index.html';
  const fp = path.join(dist, p);
  if (!fp.startsWith(dist) || !fs.existsSync(fp)) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});

await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/index.html`;
console.log('serving', url);

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium',
  headless: 'new',
  args: [
    '--no-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--enable-webgl',
    '--window-size=1280,800',
  ],
});

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
page.on('console', (m) => {
  if (m.type() === 'error') console.log('  [browser-error]', m.text());
});

await page.goto(url, { waitUntil: 'networkidle0' });
await page.waitForFunction('typeof window.__renderScene === "function"', { timeout: 15000 });

const cases = await page.evaluate('window.__caseInfo()');
console.log('fixtures:', cases.length, cases.map((c) => `${c.subject}:${c.title}`).join(' | '));

for (let i = 0; i < cases.length; i += 1) {
  const info = cases[i];
  // 每次渲染前重载页面，拿到干净的 canvas（避免复用 WebGL 上下文导致的 null 崩溃）
  await page.goto(url, { waitUntil: 'networkidle0' });
  await page.waitForFunction('typeof window.__renderScene === "function"', { timeout: 15000 });
  const result = await page.evaluate((idx) => window.__renderScene(idx, '等轴测'), i);
  const safe = (info.subject || 'x') + '-' + i;
  const shot = path.join(out, `${safe}.png`);
  await page.screenshot({ path: shot });
  console.log(
    `  [${i}] ${info.subject}/${info.title} ->`,
    JSON.stringify(result),
  );
  console.log('       screenshot:', shot);
}

await browser.close();
server.close();
console.log('DONE');
