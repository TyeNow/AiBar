/**
 * verify-ai.mjs：离线验收 T03 AI 引擎（P0–P6）。
 * 用项目自带 tsc 把 src/renderer/ai + src/shared/types 编译到 .verify-ai，再导入真实模块跑断言。
 * 验收：① 路由 scene 正确（6 用例）；② mock 流式可分片且停止后保留；③ ApiEngine 对本地 mock SSE 完整收齐；④ AiError 错误码。
 * 目标：6/6 PASS。运行：node scripts/verify-ai.mjs
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createServer } from 'node:http';
import { rmSync, existsSync, mkdirSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const outDir = join(root, '.verify-ai');
const nodeExe = process.execPath;
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');

// —— 1. 编译真实模块 ——
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
execFileSync(
  nodeExe,
  [tsc,
    '--target', 'ES2020',
    '--module', 'commonjs',
    '--moduleResolution', 'node',
    '--esModuleInterop',
    '--skipLibCheck',
    '--outDir', outDir,
    '--rootDir', join(root, 'src'),
    join(root, 'src', 'renderer', 'ai', 'prompts.ts'),
    join(root, 'src', 'renderer', 'ai', 'router.ts'),
    join(root, 'src', 'renderer', 'ai', 'engine.ts'),
    join(root, 'src', 'shared', 'types.ts'),
  ],
  { cwd: root, stdio: 'pipe' },
);

import { pathToFileURL } from 'node:url';
const routerMod = await import(pathToFileURL(join(outDir, 'renderer', 'ai', 'router.js')).href);
const route = routerMod.route ?? routerMod.default.route;
const engineMod = await import(pathToFileURL(join(outDir, 'renderer', 'ai', 'engine.js')).href);
const MockEngine = engineMod.MockEngine ?? engineMod.default.MockEngine;
const ApiEngine = engineMod.ApiEngine ?? engineMod.default.ApiEngine;
const AiError = engineMod.AiError ?? engineMod.default.AiError;
const createEngine = engineMod.createEngine ?? engineMod.default.createEngine;

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}  ${detail}`);
  }
}

const req = (content, surface = 'window', scene = 'general', action = null) => ({
  surface,
  scene,
  messages: [{ role: 'user', content, ...(action ? { action } : {}) }],
});

console.log('① 路由 scene 验收（6 用例）');
check('学术文献句 → academic', route('这是论文的 abstract 与 introduction 部分，讨论显著性水平', false).scene === 'academic');
check('代码段 → code', route('function foo() { return const x = import("mod") }', false).scene === 'code');
check('办公邮件 → office', route('附件是本周的会议纪要和客户报价，请润色周报', false).scene === 'office');
check('日常闲聊 → general', route('今天天气不错，帮我随便聊聊', false).scene === 'general');
check('截图指代且弱命中 → general(低置信)', route('图中的按钮在哪', true).scene === 'general');
check('含截图强命中优先学术', route('这张图的论文摘要怎么理解', true).scene === 'academic');

console.log('② mock 流式可分片 + 停止后保留');
{
  const eng = new MockEngine();
  const chunks = [];
  const ctrl = new AbortController();
  const p = eng.chat(req('解释一下量子纠缠'), (t) => chunks.push(t), ctrl.signal);
  setTimeout(() => ctrl.abort(), 120);
  const result = await p;
  check('mock 产出非空', result.length > 0, `len=${result.length}`);
  check('mock 分片 >1', chunks.length > 1, `chunks=${chunks.length}`);
  check('停止后内容保留（部分流）', result.length > 0 && chunks.join('').startsWith(result.slice(0, 4)), `result=${result.length}`);
  check('mock 含场景标识', result.includes('已识别场景'), '');
}

console.log('③ ApiEngine 对本地 mock SSE 完整收齐');
{
  const payload = '你好，这是流式回答。';
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    let i = 0;
    const timer = setInterval(() => {
      if (i >= payload.length) {
        res.write('data: [DONE]\n\n');
        clearInterval(timer);
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: payload[i] } }] })}\n\n`);
      i++;
    }, 5);
  });
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const eng = new ApiEngine({ baseUrl: `http://127.0.0.1:${port}`, apiKey: 'x', model: 'm', translateTargetLang: '英文', polishStyle: '简洁专业' });
  const chunks = [];
  const full = await eng.chat(req('hi'), (t) => chunks.push(t));
  check('ApiEngine 完整收齐', full === payload, `got=${full}`);
  check('ApiEngine 分片数=字数', chunks.length === payload.length, `chunks=${chunks.length}`);
  server.close();
}

console.log('④ AiError 错误码');
{
  const eng = new ApiEngine({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', model: 'm', translateTargetLang: '英文', polishStyle: '简洁专业' });
  try {
    await eng.chat(req('hi'), () => {});
    check('网络不可达抛 network', false, '未抛错');
  } catch (e) {
    check('网络不可达抛 network', e instanceof AiError && e.code === 'network', `got=${e?.code}`);
  }
  check('工厂按 mode 选择', createEngine('mock', {}).mode === 'mock' && createEngine('api', {}).mode === 'api');
}

console.log(`\n结果：共 ${pass} 项通过 / ${fail} 项失败`);
if (fail > 0) process.exit(1);
console.log('RESULT: PASS');
