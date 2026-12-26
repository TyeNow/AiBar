import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 额度与用量看板的回归测试。
 *
 * 用户要求（原话）：
 *   「别给别人限制额度（或者你加一个设置让用户自己限制额度）
 *     只给看板告诉用户消耗多少额度（或者钱，token）」
 *
 * 这组断言盯死三件事：
 *   1. 平台侧不再有强制额度（新用户额度 0 = 不限）。
 *   2. 限额只能是用户自己设的，且默认「只提醒」，只有用户选「到顶暂停」才拦。
 *   3. 单价是真源、能算钱，看板能给出 token / 金额 / 按天 / 按模型。
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* ------------------------------------------------------------------ */
/* 1. 单价目录                                                         */
/* ------------------------------------------------------------------ */

test('单价：17 个预设模型全部带 price，且是「元 / 百万 token」的合理量级', async () => {
  const { MODELS } = await import('../src/services/catalog.js');
  assert.equal(MODELS.length, 17, '预设模型数量变了，请同步单价');
  for (const m of MODELS) {
    assert.ok(m.price, `${m.key} 缺 price`);
    assert.equal(typeof m.price.in, 'number', `${m.key} 的输入价必须是数字`);
    assert.equal(typeof m.price.out, 'number', `${m.key} 的输出价必须是数字`);
    assert.ok(m.price.in >= 0 && m.price.in <= 200, `${m.key} 输入价不合常理：${m.price.in}`);
    assert.ok(m.price.out >= 0 && m.price.out <= 300, `${m.key} 输出价不合常理：${m.price.out}`);
  }
});

test('单价：priceOf 支持「预设 key / 上游 model id / 模糊匹配」三种入参', async () => {
  const { priceOf } = await import('../src/services/catalog.js');
  // 预设 key
  assert.deepEqual(priceOf('sf-qwen3-vl-32b'), { in: 1.5, out: 4.5 });
  // 上游 model id 精确
  assert.deepEqual(priceOf('qwen-vl-max'), { in: 3.0, out: 9.0 });
  // 上游 model id 带前缀（硅基流动的写法）
  assert.deepEqual(priceOf('Qwen/Qwen3-VL-32B-Instruct'), { in: 1.5, out: 4.5 });
  // 未知模型给兜底价，不能返回 undefined 让上层算崩
  const fallback = priceOf('some-unknown-model-xyz');
  assert.ok(fallback && typeof fallback.in === 'number' && typeof fallback.out === 'number');
});

test('本钱：estimateCost 按「元 / 百万 token」折算（不是美元 / 1K）', async () => {
  const { estimateCost } = await import('../src/services/providers.js');
  // Qwen3-VL 32B：输入 1.5 元/M，输出 4.5 元/M
  const c1 = estimateCost('Qwen/Qwen3-VL-32B-Instruct', 1_000_000, 0);
  assert.equal(c1, 1.5, `100 万输入 token 应为 1.5 元，实际 ${c1}`);
  const c2 = estimateCost('qwen-vl-max', 0, 1_000_000);
  assert.equal(c2, 9, `100 万输出 token 应为 9 元，实际 ${c2}`);
  // 一次典型点球：3k 输入 + 1.5k 输出
  const c3 = estimateCost('sf-qwen3-vl-32b', 3000, 1500);
  assert.ok(c3 > 0 && c3 < 0.05, `一次点球应在几分钱以内，实际 ${c3}`);
});

/* ------------------------------------------------------------------ */
/* 2. 额度：平台不设限                                                 */
/* ------------------------------------------------------------------ */

test('额度：注册写入的是 0（不限），不再预置 200000 的硬上限', async () => {
  const src = read('src/services/user-space.js');
  const block = src.slice(src.indexOf('export async function registerAccount'));
  const call = block.slice(0, block.indexOf('return {'));
  assert.match(call, /INSERT INTO tenant_quotas[\s\S]*?VALUES \(\?, 0\)/,
    '注册时应写 daily_token_quota = 0');
  assert.doesNotMatch(call, /200000/, '注册流程里不该再出现写死的额度');
});

test('额度：checkQuota 没设上限就直接放行，只有用户选 block 才抛错', () => {
  const src = read('src/services/usage.js');
  // 没上限 → 直接返回 limited:false
  assert.match(src, /if \(!limit \|\| limit <= 0\) return \{ limited: false/);
  // 超限只有在 action === 'block' 时才抛
  assert.match(src, /if \(over && action === LIMIT_ACTION\.BLOCK\)/);
  // 不允许再拿配置里的默认额度当强制上限
  assert.doesNotMatch(src, /defaultDailyTokenQuota/, '不得用全局默认额度兜底强制限制');
  // 读的是用户自己的 prefs，不是租户策略
  assert.match(src, /FROM user_prefs WHERE account_id = \?/);
});

test('额度：提醒策略只有 warn / block 两档，默认 warn', async () => {
  const { LIMIT_ACTION } = await import('../src/services/usage.js');
  assert.deepEqual(Object.values(LIMIT_ACTION).sort(), ['block', 'warn']);
  const sql = read('src/migrations/0005_self_limit.sql');
  assert.match(sql, /DEFAULT ''warn''/, 'limit_action 默认必须是 warn（只提醒）');
});

test('额度：用户自设上限有上下限校验，0/空 = 取消', () => {
  const src = read('src/services/user-space.js');
  assert.match(src, /raw > 0 && raw < 10000/, '低于 1 万的上限应被拒绝');
  assert.match(src, /raw > 50000000/, '高于 5000 万的上限应被拒绝');
  assert.match(src, /\['warn', 'block'\]\.includes\(act\)/, 'action 必须白名单校验');
  // 传 0 / 空 → 落库 NULL
  assert.match(src, /raw > 0 \? Math\.round\(raw\) : null/);
});

/* ------------------------------------------------------------------ */
/* 3. 迁移                                                             */
/* ------------------------------------------------------------------ */

test('迁移 0005：只加两列 + 清零旧额度 + 加索引，且幂等', () => {
  const sql = read('src/migrations/0005_self_limit.sql');
  assert.match(sql, /ADD COLUMN daily_token_limit/);
  assert.match(sql, /ADD COLUMN limit_action/);
  assert.match(sql, /UPDATE tenant_quotas SET daily_token_quota = 0/);
  assert.match(sql, /ADD KEY idx_user_time/);
  // 幂等：用 information_schema 判断后再执行，重复跑不报错
  assert.match(sql, /information_schema\.COLUMNS/);
  assert.match(sql, /information_schema\.STATISTICS/);
  assert.match(sql, /PREPARE stmt FROM @ddl/);
  // 不能删表
  assert.doesNotMatch(sql, /DROP TABLE/);
});

/* ------------------------------------------------------------------ */
/* 4. 看板聚合                                                         */
/* ------------------------------------------------------------------ */

test('看板：usageDashboard 给出 今日 / 本月 / 累计 / 按天 / 按模型', () => {
  const src = read('src/services/usage.js');
  const fn = src.slice(src.indexOf('export async function usageDashboard'));
  for (const key of ['today:', 'month:', 'total:', 'days:', 'models:', 'tasks:']) {
    assert.ok(fn.includes(key), `看板缺 ${key}`);
  }
  // 必须把缺失日期补 0，否则柱状图横轴会断裂
  assert.match(fn, /for \(let i = span - 1; i >= 0; i -= 1\)/);
  // 只读，不写库
  assert.doesNotMatch(fn, /INSERT |UPDATE |DELETE /, '看板必须是只读的');
});

test('看板：接口挂在 /api/me 下，且要求登录', () => {
  const src = read('src/routes/me.js');
  assert.match(src, /fastify\.get\('\/api\/me\/usage', \{ preHandler: requireAuth \}/);
  assert.match(src, /fastify\.get\('\/api\/me\/limit', \{ preHandler: requireAuth \}/);
  assert.match(src, /fastify\.put\('\/api\/me\/limit', \{ preHandler: requireAuth \}/);
  // 返回里要带「钱」的语义
  assert.match(src, /currency: 'CNY'/);
});

/* ------------------------------------------------------------------ */
/* 5. 网关不再因额度拒绝                                               */
/* ------------------------------------------------------------------ */

test('网关：额度检查不再是硬闸门，只在自设上限且 block 时才 429', () => {
  const src = read('src/routes/gateway.js');
  assert.match(src, /checkQuota\(\{ tenantId: auth\.tid, accountId: auth\.uid \}/);
  // 限流和额度分开处理，限流仍 429
  assert.match(src, /reply\.code\(429\)/);
  // 响应里带 limitNotice，让前端能提示「你自己设的上限到了」
  assert.match(src, /limitNotice/);
  // 费用字段用 CNY 语义
  assert.match(src, /costCny/);
  assert.match(src, /currency: 'CNY'/);
});

/* ------------------------------------------------------------------ */
/* 6. 网页                                                             */
/* ------------------------------------------------------------------ */

test('网页：看板说人话——有 token 也有钱，且明说不限量', () => {
  const html = read('public/console/index.html');
  for (const word of ['今日消耗', '本月消耗', '累计消耗', '钱花在哪儿', '额度提醒', '不限量']) {
    assert.ok(html.includes(word), `看板缺「${word}」`);
  }
  // 折算成钱：要有人民币符号与金额格式化
  assert.match(html, /function fmtMoney/);
  assert.ok(html.includes("'¥'") || html.includes('¥'), '金额应显示人民币符号');
  // 不许再出现「配额已用尽」这种硬限制口吻
  assert.doesNotMatch(html, /配额已用尽/, '平台不再设配额，措辞要改');
  assert.doesNotMatch(html, /今日额度/, '「今日额度」暗示硬限制，应改为「今日消耗」');
});

test('网页：额度设置是「可选的自我控制」，默认不限制', () => {
  const html = read('public/console/index.html');
  // 两个模式
  assert.ok(html.includes('data-mode="off"'), '缺「不限量」模式');
  assert.ok(html.includes('data-mode="set"'), '缺「设上限」模式');
  // 两种策略
  assert.ok(html.includes('data-act="warn"'));
  assert.ok(html.includes('data-act="block"'));
  assert.ok(html.includes('只提醒'));
  assert.ok(html.includes('到顶暂停'));
  // 明确告知「平台不会因为额度限制你」
  assert.ok(html.includes('平台不会因为额度限制你'));
  // 走的是自设接口
  assert.ok(html.includes('/api/me/limit'));
});

test('网页：暗色与浅色都定义完整（不漏变量）', () => {
  const html = read('public/console/index.html');
  const darkBlock = html.slice(html.indexOf('[data-theme="dark"]{'), html.indexOf('}', html.indexOf('[data-theme="dark"]{')));
  for (const v of ['--paper', '--surface', '--line', '--ink', '--brand', '--muted']) {
    assert.ok(darkBlock.includes(v), `暗色缺变量 ${v}`);
  }
  assert.ok(html.includes('prefers-color-scheme'), '应跟随系统偏好');
  assert.ok(html.includes('aibar_theme'), '应记忆用户选择');
});
