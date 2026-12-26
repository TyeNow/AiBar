/**
 * fix20 回归：取消平台托管（P0）+ 按推荐指数落地的灵感（C/B/F/H/A/E/D/G）。
 *
 * 全部是本地静态/纯函数断言，不需要连数据库，也不改任何数据。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** 去注释后的代码体：避免注释里的说明文字干扰「代码里不许出现」的断言 */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const { normalizeQuestion, fingerprintOf } = await import('../src/services/scene-cache.js');
const { classifyUpstreamError, sanitize } = await import('../src/services/key-health.js');
const { resolvePrice, costWithPrice, customSummary, csvCell } = await import('../src/services/pricing.js');

/* ============================================================
   P0：平台托管密钥彻底取消
   ============================================================ */
test('P0：网关取 Key 只剩用户自己的一条路，没有 provider_keys 兜底', () => {
  const prov = code(read('src/services/providers.js'));
  assert.doesNotMatch(prov, /SELECT enc_api_key FROM provider_keys/,
    '不允许再从 provider_keys 解密平台 Key');
  const body = prov.slice(prov.indexOf('async function activeKeyForProvider'), prov.indexOf('// ---------- model routes'));
  assert.match(body, /userKeyForProvider/);
  assert.doesNotMatch(body, /provider_keys/);
  assert.match(read('src/services/providers.js'), /平台托管密钥已停用/);
});

test('P0：可用模型与勾选模型都只认自有 Key', () => {
  const us = code(read('src/services/user-space.js'));
  assert.doesNotMatch(us, /OR EXISTS\(SELECT 1 FROM provider_keys/);
  assert.doesNotMatch(us, /await platformProviders\(\)/, '不能再调用平台托管查询');
  const setBody = us.slice(us.indexOf('export async function setUserModel'), us.indexOf('/** 该用户已启用'));
  assert.doesNotMatch(setBody, /shared|platformProviders/);
  assert.match(us, /sharedProviders: \[\]/);
  assert.match(us, /shared: false/);
});

test('P0：管理入口不再能新增托管 Key，统计不再展示托管数', () => {
  const admin = code(read('src/routes/admin-gateway.js'));
  assert.match(admin, /hosting_disabled/);
  assert.match(admin, /reply\.code\(403\)/);
  assert.doesNotMatch(admin, /await addProviderKey\(/);
  assert.doesNotMatch(code(read('src/routes/admin-console.js')), /platformKeys/);
  assert.match(code(read('src/routes/admin-console.js')), /scenes/);
});

test('P0：网关平台兜底只留 mock 或自有 Key 厂商', () => {
  const gw = code(read('src/routes/gateway.js'));
  assert.match(gw, /mine\.includes\(r\.provider\)/);
  assert.match(gw, /Number\(r\.is_mock\) === 1/);
  assert.doesNotMatch(gw, /filter\(\(r\) => r\.is_active && !r\.is_mock\)/);
});

test('P0：网页零「平台额度 / 托管密钥 / 可直接使用 / 服务器资源」', () => {
  const html = read('public/console/index.html');
  for (const word of ['平台额度', '含平台额度', '托管密钥', '可直接使用平台', '服务器资源']) {
    assert.doesNotMatch(html, new RegExp(word), `网页不应再出现「${word}」`);
  }
  assert.match(html, /平台不托管任何密钥|平台不代付/);
});

test('P0：迁移 0006 清空托管表并建齐新表，且幂等', () => {
  const sql = read('src/migrations/0006_no_hosting_cache_library.sql');
  assert.match(sql, /DELETE FROM provider_keys/);
  for (const t of ['scene_cache', 'scene_library', 'key_health', 'telemetry_events', 'user_sync']) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}`));
  }
  assert.match(sql, /information_schema\.COLUMNS/);
  assert.match(sql, /ADD COLUMN cache_hit/);
  assert.match(sql, /ADD COLUMN saved_tokens/);
  assert.match(sql, /ADD COLUMN price_overrides/);
});

/* ============================================================
   ★★★★★ C：同题缓存 / 语义去重
   ============================================================ */
test('C：题目归一化抹平空格、全角标点、LaTeX 噪音与题号', () => {
  const a = normalizeQuestion('  1. 斜面 上的木块，会不会下滑？  ');
  const b = normalizeQuestion('第1题：斜面上的木块,会不会下滑?\n');
  const c = normalizeQuestion('斜面上的木块，会下滑吗？');
  assert.equal(a, b, '同一道题的不同排版应归一到同一指纹');
  assert.notEqual(a, c, '不同题意不能误判成同一题');
  assert.equal(normalizeQuestion('a\\, b \\left( x \\right)'), normalizeQuestion('a b (x)'));
});

test('C：指纹稳定、按账号隔离、图片参与但不落原文', () => {
  const base = { accountId: 7, task: 'scene', subject: 'physics', text: '斜面木块', imageBase64: 'AAAA' };
  const fp = fingerprintOf(base);
  assert.equal(fp.length, 64);
  assert.equal(fingerprintOf({ ...base, text: '  斜面 木块  ' }), fp, '排版变化不影响指纹');
  assert.notEqual(fingerprintOf({ ...base, accountId: 8 }), fp, '不同账号必须隔离');
  assert.notEqual(fingerprintOf({ ...base, imageBase64: 'BBBB' }), fp, '截图不同不能命中');
  assert.notEqual(fingerprintOf({ ...base, modelKey: 'other-model' }), fp, '换模型不能拿旧结果');
  assert.doesNotMatch(fp, /斜面/);
});

test('C：网关接线了查缓存 / 写缓存 / 命中零消耗 / 自动入库', () => {
  const gw = code(read('src/routes/gateway.js'));
  assert.match(gw, /getSceneCache\(/);
  assert.match(gw, /putSceneCache\(/);
  assert.match(gw, /ingestScene\(/);
  assert.match(gw, /cacheHit: true/);
  assert.match(gw, /cost: 0/);
  assert.match(gw, /savedTokens: cached\.savedTokens/);
  assert.match(gw, /scene_cache|同题缓存/);
});

test('C：缓存表只存指纹与结果，不存题目原文', () => {
  const cache = code(read('src/services/scene-cache.js'));
  assert.match(cache, /sha256/);
  assert.match(cache, /fingerprint, account_id/);
  const sql = read('src/migrations/0006_no_hosting_cache_library.sql');
  for (const col of ['question_text', 'raw_text', 'text_input', 'image_base64']) {
    assert.doesNotMatch(sql, new RegExp(col, 'i'), `缓存表不该有 ${col}`);
  }
  assert.match(read('src/services/scene-cache.js'), /按账号隔离/);
});

/* ============================================================
   ★★★★★ B：场景云库
   ============================================================ */
test('B：场景默认私有，共享需显式，列表不搜原文', () => {
  const lib = code(read('src/services/scene-library.js'));
  assert.match(lib, /'private'/);
  assert.match(lib, /visibility = 'shared'/);
  assert.match(lib, /review_status != 'removed'/);
  assert.match(lib, /title LIKE \? OR brief LIKE \? OR tags LIKE \?/);
  assert.doesNotMatch(lib, /scene_json LIKE/);
});

test('B：场景库接口齐全并挂在 fix20 路由上', () => {
  const routes = code(read('src/routes/fix20.js'));
  for (const m of ['GET', 'POST', 'PUT', 'DELETE']) {
    assert.ok(routes.includes(`fastify.${m.toLowerCase()}('/api/scenes`), `缺少 ${m} /api/scenes`);
  }
  assert.match(routes, /\/api\/scenes\/stats/);
  assert.match(routes, /\/api\/scenes\/:id\/use/);
  assert.match(routes, /只有管理员可以下架/);
  assert.match(code(read('src/server.js')), /fix20Routes/);
});

/* ============================================================
   ★★★★★ F：点球判据（桌面端，稍后单独测；这里先验云端不干扰）
   ============================================================ */
test('F：云端接口契约未改动桌面端生成响应必填字段', () => {
  const gw = code(read('src/routes/gateway.js'));
  for (const f of ['ok: true', 'costUsd:', 'currency: \'CNY\'', 'limitNotice', 'content']) {
    assert.ok(gw.includes(f), `生成响应缺字段 ${f}`);
  }
});

/* ============================================================
   ★★★★ H：密钥健康度（脱敏）
   ============================================================ */
test('H：上游错误分类且绝不回显 Key / 地址', () => {
  assert.equal(classifyUpstreamError(new Error('401 Unauthorized: sk-abcdefgh123456')).status, 'invalid_key');
  assert.equal(classifyUpstreamError(new Error('402 insufficient balance')).status, 'no_balance');
  assert.equal(classifyUpstreamError(new Error('404 model not found')).status, 'model_gone');
  assert.equal(classifyUpstreamError(new Error('429 rate limit')).status, 'rate_limited');
  assert.equal(classifyUpstreamError(new Error('fetch failed timeout')).status, 'network');
  assert.doesNotMatch(sanitize('sk-abcdefgh123456 https://api.example.com/v1 Bearer sk-zzz'), /sk-abcdefgh|api\.example|Bearer sk-zzz/);
  assert.match(sanitize('sk-abcdefgh123456'), /sk-\*\*\*/);
});

test('H：网关把失败/成功接到健康度，且挂在 /api/me/key-health', () => {
  assert.match(code(read('src/routes/gateway.js')), /markKeyFailure\(/);
  assert.match(code(read('src/routes/gateway.js')), /markKeySuccess\(/);
  assert.match(code(read('src/routes/fix20.js')), /\/api\/me\/key-health/);
});

/* ============================================================
   ★★★★ A：对账式看板
   ============================================================ */
test('A：自定义单价优先于平台预设，且只影响展示', () => {
  const overrides = { deepseek: { in: 1, out: 2 } };
  const p = resolvePrice('DeepSeek Chat', 'deepseek', overrides);
  assert.equal(p.custom, true);
  assert.equal(p.in, 1);
  assert.equal(resolvePrice('DeepSeek Chat', 'deepseek', {}).custom, false);
  const row = { model: 'DeepSeek Chat', provider: 'deepseek', prompt_tokens: 1_000_000, completion_tokens: 500_000, cost_usd: 8 };
  assert.equal(costWithPrice(row, overrides).cny, 2); // 1*1 + 0.5*2
  const sum = customSummary([row], overrides);
  assert.equal(sum.customApplied, true);
  assert.equal(sum.total, 2);
});

test('A：CSV 防公式注入，导出接口带 BOM 与下载头', () => {
  assert.equal(csvCell('=SUM(A1)'), '"\'=SUM(A1)"');
  assert.equal(csvCell('a"b'), '"a""b"');
  const routes = code(read('src/routes/fix20.js'));
  assert.match(routes, /text\/csv; charset=utf-8/);
  assert.match(routes, /Content-Disposition/);
  assert.match(routes, /\\uFEFF/);
  assert.match(routes, /按你的单价/);
});

/* ============================================================
   ★★★★ E / G / D：遥测、同步、版本检查
   ============================================================ */
test('E：遥测只收白名单指标，任何自由文本都进不来', () => {
  const routes = read('src/routes/fix20.js');
  assert.match(routes, /METRIC_KEYS/);
  assert.match(routes, /if \(!METRIC_KEYS\.has\(k\)\) continue/);
  assert.match(routes, /cleanMetrics\(b\.metrics\)/);
  assert.doesNotMatch(code(routes), /JSON\.stringify\(b\.metrics\)/);
  assert.match(routes, /\/api\/telemetry/);
  assert.match(routes, /\/api\/admin\/telemetry/);
});

test('G：同步剔除任何疑似密钥字段，且有大小上限', () => {
  const routes = read('src/routes/fix20.js');
  assert.match(routes, /apiKey\|api_key\|token\|password\|secret/);
  assert.match(routes, /512_000/);
  assert.match(routes, /\/api\/me\/sync/);
});

test('D：版本检查接口存在且默认给可用结果', () => {
  const routes = read('src/routes/fix20.js');
  assert.match(routes, /\/api\/update\/check/);
  assert.match(routes, /latest\.json/);
  assert.match(routes, /Valpha-fix20/);
});

/* ============================================================
   隐私与内部信息边界
   ============================================================ */
test('隐私：网页与新增接口不出现内部概念与密钥明文', () => {
  const html = read('public/console/index.html');
  for (const word of ['全国推广', '三条硬约束', '认证方式', '认证模式', '租户']) {
    assert.doesNotMatch(html, new RegExp(word), `网页不应出现「${word}」`);
  }
  const routes = code(read('src/routes/fix20.js'));
  assert.doesNotMatch(routes, /enc_api_key|decryptSecret/);
});
