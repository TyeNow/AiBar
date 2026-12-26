/**
 * Vbeta 本地回归（不连数据库）。
 * 跑法：cd /workspace/aibar-cloud && node --test tests/vbeta.local.test.mjs
 *
 * 覆盖：密码哈希、多学科提示词档位、账号密码路由装配、旧 Gitee 通道已移除、
 *       终端不接触 Key 的契约、网页后台可访问。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';

import { hashPassword, verifyPassword, validatePasswordStrength } from '../src/services/password.js';
import { buildSceneSystemPrompt, PROMPT_PROFILES } from '../src/services/scene-prompt.js';
import { buildMessages } from '../src/services/providers.js';
import { knownSubjects, promptProfileFor } from '../src/services/subject-policies.js';
import { HALO_MODES, assertHaloIdentity, extractHaloUsername, isHaloAnonymousUser, verifyCredentials } from '../src/services/halo-auth.js';
import { config } from '../src/config.js';
import { authRoutes } from '../src/routes/auth.js';
import { gatewayRoutes } from '../src/routes/gateway.js';
import { runtimeRoutes } from '../src/routes/runtime.js';
import { webRoutes } from '../src/routes/web.js';
import { meRoutes } from '../src/routes/me.js';
import { catalog, PROVIDERS, MODELS } from '../src/services/catalog.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
/** 只断言真实代码：注释里写「不再接受 apiKey」是给人看的说明，不该被当成实现 */
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('密码哈希：正确密码通过、错误密码拒绝、参数自描述', () => {
  const h = hashPassword('Abcd1234!');
  assert.match(h, /^scrypt\$\d+\$\d+\$\d+\$[^$]+\$[^$]+$/);
  assert.equal(verifyPassword('Abcd1234!', h), true);
  assert.equal(verifyPassword('abcd1234!', h), false);
  assert.equal(verifyPassword('Abcd1234!', h.replace(/.$/, 'X')), false);
  assert.equal(verifyPassword('x', 'garbage'), false);
  assert.equal(verifyPassword('x', ''), false);
});

test('密码强度基线：拒绝纯短密码与纯数字', () => {
  assert.equal(validatePasswordStrength('Abcd1234'), null);
  assert.match(validatePasswordStrength('123'), /至少 8 位/);
  assert.match(validatePasswordStrength('abcdefgh'), /字母和数字/);
  assert.match(validatePasswordStrength('12345678'), /字母和数字/);
});

test('多学科提示词档位：数学 / 化学 / 物理 / 生物 / 地理各有独立结构约束', () => {
  assert.ok(Object.keys(PROMPT_PROFILES).length >= 5);
  assert.match(buildSceneSystemPrompt('math-geometry'), /polyhedron/);
  assert.match(buildSceneSystemPrompt('math-geometry'), /截面/);
  assert.match(buildSceneSystemPrompt('math-geometry'), /二面角/);
  assert.match(buildSceneSystemPrompt('chemistry-molecule'), /原子/);
  assert.match(buildSceneSystemPrompt('chemistry-molecule'), /键角/);
  assert.match(buildSceneSystemPrompt('chemistry-molecule'), /晶胞/);
  assert.match(buildSceneSystemPrompt('physics-fields'), /磁感线/);
  assert.match(buildSceneSystemPrompt('physics-fields'), /motion/);
  assert.match(buildSceneSystemPrompt('biology-structure'), /双螺旋/);
  assert.match(buildSceneSystemPrompt('geo-surface'), /等高/);
  assert.doesNotMatch(buildSceneSystemPrompt('general'), /【本学科结构强化/);
});

test('学科矩阵覆盖 9 科，且每科都有档位与结构说明（不是只强化物理）', () => {
  const subjects = knownSubjects();
  assert.equal(subjects.length, 9);
  for (const s of subjects) {
    assert.ok(s.promptProfile, `${s.key} 缺档位`);
    assert.ok(s.structures, `${s.key} 缺结构说明`);
  }
  assert.equal(promptProfileFor('math'), 'math-geometry');
  assert.equal(promptProfileFor('chemistry'), 'chemistry-molecule');
  assert.equal(promptProfileFor('physics'), 'physics-fields');
  assert.equal(promptProfileFor('unknown'), 'general');
});

test('buildMessages 把学科档位注入 system prompt', () => {
  const msgs = buildMessages({ task: 'scene', subject: 'chemistry', text: '', promptProfile: 'chemistry-molecule' });
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[0].content, /本学科结构强化/);
  assert.match(msgs[0].content, /配位数/);
});

test('Halo 适配器暴露三种模式，默认本地可独立跑', () => {
  assert.deepEqual(HALO_MODES, ['local', 'halo-basic', 'halo-console']);
  assert.ok(HALO_MODES.includes(config.halo.mode));
  assert.ok(config.loginGuard.maxFailures > 0);
});

test('Halo 严格身份校验：2xx 不等于登录成功（防任意密码绕过）', () => {
  // ① 正常 Halo 当前用户对象 → 放行
  const user = JSON.stringify({ metadata: { name: 'zhangsan' }, spec: { displayName: '张三' } });
  assert.equal(assertHaloIdentity(user, 'application/json', 'zhangsan').ok, true);
  assert.equal(assertHaloIdentity(user, 'application/json', 'zhangsan').haloUsername, 'zhangsan');

  // ② 反代回退 / 登录页 HTML，哪怕 HTTP 200 也必须拒绝
  const html = '<!doctype html><html><body>login</body></html>';
  const vHtml = assertHaloIdentity(html, 'text/html;charset=utf-8', 'zhangsan');
  assert.equal(vHtml.ok, false);
  assert.match(vHtml.reason, /HTML/);

  // ③ 错误体伪装成 200（Spring whitelabel / 网关自定义错误）
  const vErr = assertHaloIdentity('{"status":401,"error":"Unauthorized"}', 'application/json', 'zhangsan');
  assert.equal(vErr.ok, false);
  assert.match(vErr.reason, /错误响应/);

  // ④ 端点对任意凭据都返回同一个用户 → 用户名不一致，拒绝
  const vMismatch = assertHaloIdentity(user, 'application/json', '账号');
  assert.equal(vMismatch.ok, false);
  assert.match(vMismatch.reason, /不一致/);

  // ⑤ 读不到用户名的 JSON：严格拒绝；非严格放行但明确告警
  const anon = '{"foo":"bar"}';
  const vStrict = assertHaloIdentity(anon, 'application/json', 'zhangsan', true);
  assert.equal(vStrict.ok, false);
  assert.match(vStrict.reason, /严格校验拒绝放行/);
  const vLoose = assertHaloIdentity(anon, 'application/json', 'zhangsan', false);
  assert.equal(vLoose.ok, true);
  assert.match(vLoose.warning, /未校验用户名/);

  // ⑥ 非 JSON / 数组 / 空响应一律拒绝
  assert.equal(assertHaloIdentity('not json', 'application/json', 'zhangsan').ok, false);
  assert.equal(assertHaloIdentity('[]', 'application/json', 'zhangsan').ok, false);
  assert.equal(assertHaloIdentity('', 'application/json', 'zhangsan').ok, false);

  // ⑦ 严格开关默认开，且代码里不能再出现「看一眼 2xx 就放行」
  assert.equal(config.halo.verifyStrict, true);
  const src = code(read('src/services/halo-auth.js'));
  assert.match(src, /assertHaloIdentity/);
  assert.doesNotMatch(src, /res\.status >= 200 && res\.status < 300\) return \{ ok: true/);
});

/** 线上 2026-11-08 实测：无认证 / 错误密码 / 真实账号 Basic 三次响应体完全相同 */
const HALO_ANON_FIXTURE = JSON.stringify({
  user: {
    apiVersion: 'v1alpha1', kind: 'User',
    metadata: {
      annotations: { 'rbac.authorization.halo.run/role-names': '["role-vvrkzznn"]' },
      creationTimestamp: '2025-07-04T08:30:27.963893233Z',
      finalizers: ['user-protection', 'system-protection'],
      labels: { 'halo.run/hidden-user': 'true' },
      name: 'anonymousUser', version: 281,
    },
    spec: { disabled: true, displayName: 'Anonymous User', email: 'anonymous@example.com', emailVerified: false },
    status: {},
  },
  roles: [], passwordSet: false,
});

test('本地登录读驼峰 passwordHash（连库字段别名，防回归）', async () => {
  const savedMode = config.halo.mode;
  const savedUser = config.bootstrap.username;
  try {
    config.halo.mode = 'local';
    config.bootstrap.username = '';
    const h = hashPassword('Abcd1234');
    // accounts.findByLoginName 返回的是 passwordHash，不是 password_hash
    assert.equal((await verifyCredentials('someone', 'Abcd1234', { passwordHash: h })).ok, true);
    assert.equal((await verifyCredentials('someone', 'bad', { passwordHash: h })).ok, false);
    // snake_case 写法也要兼容（外部调用方可能自己构造）
    assert.equal((await verifyCredentials('someone', 'Abcd1234', { password_hash: h })).ok, true);
    assert.equal((await verifyCredentials('someone', 'Abcd1234', null)).ok, false);
  } finally {
    config.halo.mode = savedMode;
    config.bootstrap.username = savedUser;
  }
});

test('引导管理员在 halo 模式下仍用本地密码登录（保证后台永远有 owner）', async () => {
  const savedMode = config.halo.mode;
  const savedUser = config.bootstrap.username;
  try {
    config.halo.mode = 'halo-basic';
    config.bootstrap.username = 'boss';
    const acct = { password_hash: hashPassword('Boss12345'), status: 'active' };
    const ok = await verifyCredentials('boss', 'Boss12345', acct);
    assert.equal(ok.ok, true);
    assert.equal(ok.source, 'local-bootstrap');
    assert.equal((await verifyCredentials('boss', 'wrong', acct)).ok, false);
    // 没建本地账号时不能蒙混过关
    assert.equal((await verifyCredentials('boss', 'anything', null)).ok, false);
  } finally {
    config.halo.mode = savedMode;
    config.bootstrap.username = savedUser;
  }
});

test('Halo anonymousUser 是硬底线：任意模式、任意登录名都拒绝', () => {
  assert.equal(isHaloAnonymousUser(JSON.parse(HALO_ANON_FIXTURE)), true);

  for (const loginName of ['jacklab286', 'anonymousUser', 'no-such-user-xyz']) {
    for (const strict of [true, false]) {
      const v = assertHaloIdentity(HALO_ANON_FIXTURE, 'application/json', loginName, strict);
      assert.equal(v.ok, false, `登录名 ${loginName} / strict=${strict} 竟然放行了匿名用户`);
      assert.match(v.reason, /anonymousUser/);
    }
  }
  // 报错要给出可操作的方向，而不是让人猜
  const v = assertHaloIdentity(HALO_ANON_FIXTURE, 'application/json', 'jacklab286');
  assert.match(v.reason, /halo-console|Basic Auth/);

  // 单个强信号也足以判定匿名
  assert.equal(isHaloAnonymousUser({ user: { metadata: { labels: { 'halo.run/hidden-user': 'true' } } } }), true);
  assert.equal(isHaloAnonymousUser({ user: { spec: { displayName: 'Anonymous User' } } }), true);

  // 真实用户不受影响（不能误杀）
  const realUser = JSON.stringify({ user: { metadata: { name: 'jacklab286' }, spec: { displayName: '梁老师' } }, roles: [{ name: 'admin' }], passwordSet: true });
  assert.equal(isHaloAnonymousUser(JSON.parse(realUser)), false);
  assert.equal(assertHaloIdentity(realUser, 'application/json', 'jacklab286').ok, true);
});

test('Halo 用户名抽取兼容多种响应形状，且不把显示名当身份', () => {
  assert.equal(extractHaloUsername({ metadata: { name: 'a' } }), 'a');
  assert.equal(extractHaloUsername({ user: { metadata: { name: 'b' } } }), 'b');
  assert.equal(extractHaloUsername({ data: { metadata: { name: 'c' }, spec: { displayName: '显示名' } } }), 'c');
  assert.equal(extractHaloUsername({ result: { username: 'd' } }), 'd');
  assert.equal(extractHaloUsername({ username: 'e' }), 'e');
  assert.equal(extractHaloUsername({ spec: { displayName: '张三' } }), null);
  assert.equal(extractHaloUsername(null), null);
});

test('旧 Gitee / BYOK 通道已从源码彻底移除', () => {
  const auth = read('src/routes/auth.js');
  const gw = read('src/routes/gateway.js');
  const providers = read('src/services/providers.js');
  const server = read('src/server.js');
  assert.doesNotMatch(code(auth), /gitee/i);
  assert.doesNotMatch(code(server), /gitee/i);
  assert.doesNotMatch(code(gw), /apiKey|baseUrl/);
  // providers.js 里 addProviderKey 的 apiKey 是「后台托管密钥」的合法入参；
  // 真正的红线是「调用上游时」不能接受终端传来的 Key / 覆盖地址。
  const prov = code(providers);
  const callBody = prov.slice(prov.indexOf('export async function callModel'), prov.indexOf('// ---------- 提示词装配'));
  assert.ok(callBody.length > 200);
  assert.doesNotMatch(callBody, /apiKey|baseUrl/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'src/services/gitee.js')));
  assert.ok(!fs.existsSync(path.join(ROOT, 'src/services/users.js')));
});

test('网关：用户自己的模型优先、平台兜底，且只接受 task/subject/text/image', () => {
  const gw = read('src/routes/gateway.js');
  assert.match(gw, /resolveUserSceneRoute/);
  assert.match(gw, /resolveSceneRoute/);
  assert.match(gw, /绝不传 baseUrl \/ apiKey/);
  // 请求体里不许再解构出 apiKey / baseUrl
  const gwCode = code(gw);
  assert.doesNotMatch(gwCode, /const\s*\{[^}]*apiKey/);
  assert.doesNotMatch(gwCode, /const\s*\{[^}]*baseUrl/);
  const prov = read('src/services/providers.js');
  assert.match(prov, /用户自己的 Key/);
  assert.match(prov, /activeKeyForProvider\(route\.provider, accountId\)/);
});

test('下发给桌面端的配置不含密钥、不含内部概念（租户 / 认证模式）', () => {
  const rt = code(read('src/routes/runtime.js'));
  assert.doesNotMatch(rt, /apiKey|enc_api_key|base_url|upstream_model/);
  assert.doesNotMatch(rt, /tenant|租户|authMode/);
  assert.match(rt, /defaultSceneModel/);
  assert.match(rt, /allowTeacherModelPick/);
  assert.match(rt, /usableModelsOf/);
});

test('迁移 0003 只新增表、带租户隔离、幂等', () => {
  const sql = read('src/migrations/0003_accounts.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS accounts/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS subject_policies/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS tenant_settings/);
  assert.match(sql, /tenant_id/);
  assert.match(sql, /uk_tenant_subject/);
  assert.doesNotMatch(sql, /ALTER TABLE/);
  assert.doesNotMatch(sql, /DROP TABLE/);
});

test('网页：注册 + 登录 + 我的模型/密钥，且不暴露内部概念与内部策略', () => {
  const html = read('public/console/index.html');
  assert.match(html, /立即注册/);
  assert.match(html, /\/api\/auth\/register/);
  assert.match(html, /\/api\/auth\/login/);
  assert.match(html, /\/api\/me\/keys/);
  assert.match(html, /\/api\/me\/models/);
  for (const t of ['我的模型', 'API 密钥', '使用情况', '桌面端']) {
    assert.ok(html.includes(t), `缺页签 ${t}`);
  }
  // 用户明确点名：不许把租户、认证方式、内部硬规则挂在网页上
  for (const banned of ['租户', '认证模式', '认证方式', '全国推广', '三条硬约束', 'BYOK', 'Gitee']) {
    assert.ok(!html.includes(banned), `网页上不该出现「${banned}」`);
  }
});

async function buildApp() {
  const app = Fastify({ logger: false });
  await app.register(webRoutes);
  await app.register(authRoutes);
  await app.register(meRoutes);
  await app.register(gatewayRoutes);
  await app.register(runtimeRoutes);
  await app.ready();
  return app;
}

test('HTTP：/api/auth/mode 可读、登录缺字段 400、旧 Gitee 路由 404', async () => {
  const app = await buildApp();
  const mode = await app.inject({ method: 'GET', url: '/api/auth/mode' });
  assert.equal(mode.statusCode, 200);
  const j = mode.json();
  assert.equal(j.ok, true);
  assert.ok(j.supportedModes.includes(j.mode));

  const bad = await app.inject({ method: 'POST', url: '/api/auth/login', payload: {} });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, 'missing_fields');

  const gone = await app.inject({ method: 'GET', url: '/api/auth/gitee/login' });
  assert.equal(gone.statusCode, 404);
  await app.close();
});

test('HTTP：网页后台可访问，且所有鉴权接口未登录一律 401', async () => {
  const app = await buildApp();
  const page = await app.inject({ method: 'GET', url: '/console/' });
  assert.equal(page.statusCode, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  assert.match(page.body, /AiBAR/);
  // 全局禁缓存 hook 在 server.js 装配（测试 app 没注册 server.js）
  assert.match(read('src/server.js'), /Cache-Control', 'no-store, private/);
  // 前置 CDN 会忽略 no-store，必须再用 Vary 按凭据隔离，防止把 A 的看板给 B
  assert.match(read('src/server.js'), /Vary', 'Authorization'/);

  for (const url of ['/api/v1/config', '/api/v1/models', '/api/v1/quota']) {
    const r = await app.inject({ method: 'GET', url });
    assert.equal(r.statusCode, 401, `${url} 应要求登录`);
  }
  const gen = await app.inject({ method: 'POST', url: '/api/v1/generate', payload: { task: 'scene' } });
  assert.equal(gen.statusCode, 401);
  await app.close();
});

/* ---------------- Vbeta-2「账号即空间」 ---------------- */

test('预设目录：每家厂商都有接口地址，每个模型都能归属到厂商', () => {
  assert.ok(PROVIDERS.length >= 5);
  for (const p of PROVIDERS) {
    assert.match(p.baseUrl, /^https:\/\//, `${p.id} 缺 baseUrl`);
    assert.ok(p.name && p.keyHint && p.consoleUrl);
  }
  const ids = new Set(PROVIDERS.map((p) => p.id));
  for (const m of MODELS) {
    assert.ok(ids.has(m.provider), `${m.key} 的厂商 ${m.provider} 不在目录里`);
    assert.ok(m.model && m.name && m.modality);
  }
  assert.ok(MODELS.some((m) => m.modality === 'scene'), '至少要有一个可识图模型');
  // 用户永远不需要知道这些：目录必须自带，而不是让用户填
  const c = catalog();
  assert.ok(c.providers.every((p) => !('baseUrl' in p)), '前端目录不该暴露 baseUrl');
});

test('迁移 0004 只新增三张表，不动旧表', () => {
  const sql = read('src/migrations/0004_user_space.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS user_keys/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS user_models/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS user_prefs/);
  assert.match(sql, /UNIQUE KEY uk_account_provider/);
  assert.match(sql, /UNIQUE KEY uk_account_model/);
  assert.doesNotMatch(sql, /ALTER TABLE/);
  assert.doesNotMatch(sql, /DROP TABLE/);
});

test('用户 Key：只回脱敏、必须选预设厂商、删 Key 连带停用该厂商模型', () => {
  const src = read('src/services/user-space.js');
  assert.match(src, /function maskKey/);
  assert.match(src, /请选择厂商/);
  assert.match(src, /请先填写「\$\{p\.name\}」的 API Key/);
  // 列表接口绝不返回 enc_api_key 字段
  const listFn = src.slice(src.indexOf('export async function listUserKeys'), src.indexOf('export async function saveUserKey'));
  assert.doesNotMatch(listFn, /enc_api_key:/);
  // 用户不能自填地址与上游 model id：只能来自目录
  const setFn = src.slice(src.indexOf('export async function setUserModel'), src.indexOf('export async function usableModelsOf'));
  assert.match(setFn, /providerById\(m\.provider\)/);
  assert.doesNotMatch(setFn, /request\.body\.baseUrl|body\.baseUrl/);
});

test('注册即建独立空间，且默认不需要用户理解租户', () => {
  const src = read('src/services/user-space.js');
  assert.match(src, /export async function registerAccount/);
  assert.match(src, /INSERT INTO tenants/);
  assert.match(src, /role, status\)\s*VALUES \(\?, \?, \?, \?, 'local', 'owner', 'active'\)/);
  assert.match(src, /INSERT INTO user_prefs/);
  // 网页与接口层不出现「租户」
  const me = read('src/routes/me.js');
  assert.ok(!code(me).includes('租户'));
});
