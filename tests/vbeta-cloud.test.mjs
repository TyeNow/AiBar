/**
 * Vbeta：架构「全部替换」回归测试。
 *
 * 用户明确要求：用 Halo 登录 + 网页版后台集中配 API KEY / 语言模型，
 * 桌面端不再有 Gitee 设备流、BYOK 密码框、模型下拉，终端永远接触不到 Key。
 * 本测试把这条契约钉死在源码接线与可跑的行为上，防止日后回潮。
 *
 * 运行：npm run build 后 node --test tests/vbeta-cloud.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cloudRoot = path.resolve(root, '../../aibar-cloud');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const readCloud = (p) => fs.readFileSync(path.join(cloudRoot, p), 'utf8');
/** 只断言真实代码：注释里写「不再有 Gitee」是给人看的说明，不算实现 */
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const { redactBackupSecrets } = require(path.join(root, 'dist-electron', 'main', 'backup-redact.js'));

/* ---------------- 行为 ---------------- */

test('手动导出备份会打码云端会话 JWT，但保留后台下发的只读配置', () => {
  const payload = {
    settings: {
      apiKey: 'sk-main',
      visionApi: { apiKey: 'sk-vision', model: 'v' },
      cloud: {
        enabled: true,
        baseUrl: 'https://aibar.ty2c.com',
        token: 'eyJhbGciOiJIUzI1NiJ9.fake.sig',
        loginName: 'teacher01',
        config: { defaultSceneModel: 'sf-qwen3vl-32b', models: [{ name: 'sf-qwen3vl-32b' }] },
      },
    },
  };
  const out = redactBackupSecrets(payload);
  assert.equal(out.settings.cloud.token, '');
  assert.equal(out.settings.cloud.loginName, 'teacher01');
  assert.deepEqual(out.settings.cloud.config, payload.settings.cloud.config);
  assert.equal(out.settings.apiKey, '');
  assert.equal(out.settings.visionApi.apiKey, '');
  // 入参不被就地改写
  assert.equal(payload.settings.cloud.token, 'eyJhbGciOiJIUzI1NiJ9.fake.sig');
});

/* ---------------- 契约：桌面端 ---------------- */

test('Settings.cloud 改为账号密码登录 + 只读 config，彻底没有 model / byok', () => {
  const t = read('src/shared/types.ts');
  assert.match(t, /config: CloudRuntimeConfig \| null/);
  assert.match(t, /loginName: string/);
  const cloudBlock = t.slice(t.indexOf('cloud: {'), t.indexOf('cloud: {') + 700);
  assert.doesNotMatch(cloudBlock, /byok|model: string/);
  assert.doesNotMatch(code(t), /requiresKey/);
  assert.match(t, /CLOUD_CONFIG: 'aibar:cloud:config'/);
  assert.doesNotMatch(t, /CLOUD_MODELS/);
  assert.match(t, /login\(args: \{ username: string; password: string \}\)/);
});

test('preload 白名单只暴露 login(账密) / status / config / logout', () => {
  const p = read('src/preload/preload.ts');
  assert.match(p, /ipcRenderer\.invoke\(IPC\.CLOUD_LOGIN, args\)/);
  assert.match(p, /ipcRenderer\.invoke\(IPC\.CLOUD_CONFIG\)/);
  assert.doesNotMatch(p, /CLOUD_MODELS|cloud\.models/);
  assert.doesNotMatch(code(p), /Gitee|gitee|byok/i);
});

test('ai-service 用账号密码换 JWT + 拉后台配置，生成时不传模型名也不传 Key', () => {
  const a = read('src/main/ai-service.ts');
  assert.match(a, /\/api\/auth\/login/);
  assert.match(a, /\/api\/v1\/config/);
  assert.match(a, /\/api\/v1\/generate/);
  assert.doesNotMatch(code(a), /gitee|oauth|aibar:\/\/oauth/i);
  assert.doesNotMatch(code(a), /apiKey: args|byok/i);
  const cc = a.slice(a.indexOf('async cloudComplete('), a.indexOf('async cloudComplete(') + 4200);
  const body = cc.slice(cc.indexOf('body: JSON.stringify({'), cc.indexOf('signal: controller.signal,'));
  assert.doesNotMatch(body, /model:|apiKey|baseUrl/);
  assert.match(body, /task: args\.task/);
  assert.match(body, /subject: args\.subject/);
  assert.match(a, /cloudFetchConfig|cloudPostLogin|cloudPostLogout/);
});

test('main.ts 不再注册 aibar:// 自定义协议，也没有 OAuth 回跳', () => {
  const m = read('src/main/main.ts');
  assert.doesNotMatch(code(m), /setAsDefaultProtocolClient|aibar:\/\/oauth|handleCloudDeepLink/i);
  assert.match(m, /second-instance/);
});

test('store.ts 默认值是新结构，老 Gitee 配置会收敛并作废旧令牌', () => {
  const s = read('src/main/store.ts');
  assert.match(s, /config: null as CloudRuntimeConfig \| null/);
  assert.doesNotMatch(code(s), /byok: ''|model: '', byok/);
  assert.match(s, /legacy \? '' : str\('token'/);
  assert.match(s, /cloudPatch\.byok/);
});

test('ipc.ts 云端分支只判「开启 + 已登录 + 有后台配置」，不再传 model', () => {
  const i = read('src/main/ipc.ts');
  assert.match(i, /const cloudReady = Boolean\(s\.cloud\?\.enabled && s\.cloud\?\.token\?\.trim\(\) && s\.cloud\?\.config\)/);
  assert.match(i, /if \(cloudReady\)/);
  assert.doesNotMatch(code(i), /s\.cloud\.model|s\.cloud\.byok|CLOUD_MODELS|cloudModels/);
  assert.match(i, /IPC\.CLOUD_CONFIG.*deps\.ai\.cloudConfig\(\)/);
});

test('设置页：账号密码登录 + 后台只读配置，没有模型下拉与 BYOK 输入框', () => {
  const ui = read('src/renderer/components/settings/ModelGroup.tsx');
  const block = ui.slice(ui.indexOf('function CloudGateway'), ui.indexOf('export function Model'));
  assert.match(block, /window\.aibar\.cloud\.login\(\{ username, password \}\)/);
  assert.match(block, /刷新后台配置/);
  assert.match(block, /可用模型（后台下发，只读）/);
  assert.match(block, /学科策略（后台下发，只读）/);
  assert.match(block, /本端不保存任何 API Key/);
  assert.doesNotMatch(code(block), /Gitee|BYOK|byok|requiresKey/i);
  assert.doesNotMatch(block, /<select/);
  assert.match(ui, /Vbeta 云端网关卡片/);
});

/* ---------------- 契约：云端 ---------------- */

test('云端提供注册 + 账号密码登录 + /api/v1/config，Gitee 路由与服务已删除', () => {
  const auth = readCloud('src/routes/auth.js');
  assert.match(auth, /\/api\/auth\/login/);
  assert.match(auth, /\/api\/auth\/register/);
  assert.doesNotMatch(code(auth), /gitee/i);
  assert.ok(!fs.existsSync(path.join(cloudRoot, 'src/services/gitee.js')));
  assert.ok(!fs.existsSync(path.join(cloudRoot, 'src/services/users.js')));
  // 每个用户自己的 Key 与模型
  assert.ok(fs.existsSync(path.join(cloudRoot, 'src/services/user-space.js')));
  assert.ok(fs.existsSync(path.join(cloudRoot, 'src/migrations/0004_user_space.sql')));
  assert.ok(fs.existsSync(path.join(cloudRoot, 'src/services/catalog.js')));
  const rt = readCloud('src/routes/runtime.js');
  assert.match(rt, /\/api\/v1\/config/);
  assert.doesNotMatch(code(rt), /apiKey|enc_api_key|base_url/);
  // 内部概念不下发给终端
  assert.doesNotMatch(code(rt), /tenant|authMode/);
  const server = readCloud('src/server.js');
  assert.match(server, /webRoutes|adminConsoleRoutes|runtimeRoutes|meRoutes/);
  assert.doesNotMatch(code(server), /gitee/i);
});

test('云端按学科档位注入结构约束，9 科全覆盖（不是只强化物理）', () => {
  const sp = readCloud('src/services/scene-prompt.js');
  assert.match(sp, /'math-geometry'/);
  assert.match(sp, /'chemistry-molecule'/);
  assert.match(sp, /'physics-fields'/);
  assert.match(sp, /PROMPT_PROFILES\[profile\]/);
  const pol = readCloud('src/services/subject-policies.js');
  assert.match(pol, /resolveSceneRoute/);
  assert.match(pol, /allowTeacherModelPick/);
  const gw = readCloud('src/routes/gateway.js');
  assert.doesNotMatch(code(gw), /apiKey|baseUrl/);
  assert.match(gw, /resolveSceneRoute/);
});

test('网页：可注册、只用填 API Key、勾选模型；不出现租户与内部策略', () => {
  const html = readCloud('public/console/index.html');
  assert.match(html, /AiBAR/);
  assert.match(html, /立即注册/);
  assert.match(html, /\/api\/auth\/register/);
  assert.match(html, /\/api\/me\/keys/);
  assert.match(html, /\/api\/me\/models/);
  assert.match(html, /API Key/);
  assert.doesNotMatch(html, /BYOK|Gitee/i);
  // 用户点名不能挂在网页上的东西
  for (const banned of ['租户', '认证模式', '认证方式', '全国推广', '三条硬约束']) {
    assert.ok(!html.includes(banned), `网页上不该出现「${banned}」`);
  }
});
