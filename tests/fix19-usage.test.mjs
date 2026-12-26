/**
 * fix19：桌面端「用量看板」契约回归。
 *
 * 背景：云端 Vbeta-3 起平台不再给用户设额度，只把消耗（token / 钱）摊开给用户看。
 * 桌面端必须跟上这条口径，且守住老边界：
 *   - 令牌只在主进程，渲染层拿到的是数字；
 *   - 用量只读、不落盘、不进备份、不在本端拦任何调用；
 *   - 请求带防缓存参数（线上 CDN 曾把 /api/me/usage 缓存成 0）；
 *   - 界面不出现用户点名不许挂出来的内部词。
 *
 * 运行：npm run build 后 node --test tests/fix19-usage.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cloudRoot = path.resolve(root, '../../aibar-cloud');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const readCloud = (p) => fs.readFileSync(path.join(cloudRoot, p), 'utf8');
/** 注释是给人看的说明，断言实现时去掉，避免把「文档写了」当成「代码做了」 */
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('当前版本号：显示版本 / 输出目录 / 产物名三者一致', () => {
  const pkg = JSON.parse(read('package.json'));
  // Vbeta-fix1 起展示版本形态固定为 Vbeta-fixN（用户明确要求不再出现 V1.0.0-Alpha）。
  // 写成正则而不是字面量：后续 fix2 / fix3 递增时不必再回来改测试。
  assert.match(pkg.displayVersion, /^Vbeta-fix\d+$/, '不能回到 V1.0.0-Alpha');
  const yml = read('electron-builder.yml');
  const mOut = /^\s*output:\s*release-(Vbeta-fix\d+)\s*$/m.exec(yml);
  const mArt = /artifactName:\s*\$\{productName\}-Setup-(Vbeta-fix\d+)\.\$\{ext\}/.exec(yml);
  assert.ok(mOut, '输出目录名要带版本号');
  assert.ok(mArt, '安装包名要带版本号');
  assert.equal(mOut[1], pkg.displayVersion, '输出目录与展示版本要一致');
  assert.equal(mArt[1], pkg.displayVersion, '安装包名与展示版本要一致');
});

test('CLOUD_USAGE 走完整三层契约：常量 → 白名单 → preload → ipc → 主进程', () => {
  const t = read('src/shared/types.ts');
  assert.match(t, /CLOUD_USAGE: 'aibar:cloud:usage'/);
  const channels = t.slice(t.indexOf('export const INVOKE_CHANNELS'), t.indexOf('export const EVENT_CHANNELS'));
  assert.match(channels, /IPC\.CLOUD_USAGE,/);
  assert.match(t, /usage\(\): Promise<CloudUsage \| null>/);
  assert.match(t, /export interface CloudUsage \{/);

  const p = read('src/preload/preload.ts');
  assert.match(p, /ipcRenderer\.invoke\(IPC\.CLOUD_USAGE\)/);
  assert.match(p, /usage: \(\) =>/);
  // 渲染层拿到的只有 invoke 句柄，没有任何令牌参数
  assert.doesNotMatch(code(p), /CLOUD_USAGE[^\n]*token/);

  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /IPC\.CLOUD_USAGE, \(\): Promise<CloudUsage \| null> => deps\.ai\.cloudUsage\(\)/);

  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /async cloudUsage\(\): Promise<CloudUsage \| null>/);
});

test('用量请求：带 JWT + 防缓存参数，只发 days/_t，不带上任何密钥', () => {
  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /\/api\/me\/usage\?days=14&_t=\$\{Date\.now\(\)\}/);
  assert.match(ai, /Authorization: `Bearer \$\{token\}`/);
  assert.match(ai, /'Cache-Control': 'no-cache'/);
  assert.match(ai, /Pragma: 'no-cache'/);

  // 只看 cloudFetchUsage 的函数体，避免被同文件里 cloudPostJson / cloudComplete 的字段误伤
  const fn = ai.slice(ai.indexOf('async function cloudFetchUsage('), ai.indexOf('async function cloudFetchOptional'));
  assert.doesNotMatch(fn, /apiKey|enc_api_key|base_url|Authorization: `Bearer.*apiKey/);
  assert.doesNotMatch(fn, /body:/); // 只读 GET，没有请求体
  assert.match(fn, /net\.fetch/);

  // 只读：方法体不写设置、不落盘
  // fix20：cloudUsage 后面新增了 cloudSync / cloudReport，切片必须精确到方法末尾，
  // 否则会把「同步确实要写设置」误判成「用量看板写设置」。
  const method = ai.slice(ai.indexOf('async cloudUsage('), ai.indexOf('async cloudSync('));
  assert.doesNotMatch(method, /updateSettings|writeFile|localStorage/);
});

test('用量看板只做展示：平台不设额度，本端不拦调用、不进备份', () => {
  const ui = read('src/renderer/components/settings/ModelGroup.tsx');
  const block = ui.slice(ui.indexOf('function CloudGateway'), ui.indexOf('export function Model'));
  assert.match(block, /用量（只读）/);
  assert.match(block, /平台不设额度/);
  assert.match(block, /'不限量'/);
  assert.match(block, /bridge\.usage\(\)/);
  assert.match(block, /刷新用量/);
  assert.match(block, /今日 tokens/);
  assert.match(block, /累计费用（元）/);
  // 读不到用量时静默留空，不能让设置页崩
  assert.match(block, /catch \{/);
  // 用量只存在内存 state：绝不写进 settings（也就不会进备份导出）
  assert.doesNotMatch(code(block), /set\(\{\s*cloud:[\s\S]{0,200}usage/);
  assert.doesNotMatch(block, /配额已用尽|额度已用完|quota_exceeded/);

  for (const banned of ['全国推广', '三条硬约束', '认证方式', '认证模式', '租户']) {
    assert.ok(!block.includes(banned), `桌面端设置页不该出现「${banned}」`);
  }
});

test('跨端口径对齐：云端 /api/me/usage 返回的字段正是桌面端消费的字段', () => {
  const me = readCloud('src/routes/me.js');
  assert.match(me, /fastify\.get\('\/api\/me\/usage'/);
  assert.match(me, /usageDashboard\(\{ tenantId: auth\.tid, accountId: auth\.uid, days \}\)/);
  assert.match(me, /currency: 'CNY'/);
  assert.match(me, /limit: \{[\s\S]{0,200}tokens: prefs\.dailyTokenLimit \|\| null/);

  const usage = readCloud('src/services/usage.js');
  // 平台侧不设硬额度：没设上限直接放行，只有用户自己勾了 block 才拒
  assert.match(usage, /if \(!limit \|\| limit <= 0\) return \{ limited: false/);
  assert.match(usage, /if \(over && action === LIMIT_ACTION\.BLOCK\)/);
  assert.match(usage, /unlimited: !limit/);
  assert.match(usage, /days: series/);
  assert.match(usage, /models: modelRows\.map/);
  assert.match(usage, /tasks: taskRows\.map/);

  // 网关记账用人民币元，且单价唯一真源在 catalog.price
  const gw = readCloud('src/routes/gateway.js');
  assert.match(gw, /currency: 'CNY'/);
  const catalog = readCloud('src/services/catalog.js');
  assert.match(catalog, /price: \{ in:/);
});

test('网页与桌面端都不出现内部口径词', () => {
  const html = readCloud('public/console/index.html');
  for (const banned of ['租户', '认证模式', '认证方式', '全国推广', '三条硬约束']) {
    assert.ok(!html.includes(banned), `网页上不该出现「${banned}」`);
  }
  const src = read('src/shared/types.ts') + read('src/main/ai-service.ts') + read('src/main/ipc.ts');
  assert.doesNotMatch(src, /全国推广|三条硬约束|认证方式/);
});
