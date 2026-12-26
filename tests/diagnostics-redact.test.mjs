/**
 * 诊断包脱敏的安全回归测试。
 *
 * ## 为什么这个文件最重要
 *
 * 老师遇到问题时的操作是「设置 → 关于 → 导出诊断包 → 发给我们」。
 * 那个 zip 里装着 settings 快照。如果脱敏漏了任何一处凭据，
 * **老师就在不知情的情况下把 API Key 发了出来** —— 这是不可挽回的隐私事故
 * （他事后只会觉得「你们把我的 key 弄丢了」，而 key 早已进了聊天记录）。
 *
 * ## 已发生的事故（V1.0.0-alpha 审查 + 我实测确认）
 *
 * 原实现只把字段名匹配 `apiKey / api_key / API-KEY` 三种写法清空。
 * 实测穿过去的四类：
 *   1. `classIslandHttpUrl: "http://h:8080?token=sk-…"`（凭据在 query 里，字段名无害）
 *   2. `customHeaders.Authorization: "Bearer sk-…"`
 *   3. `baseUrl: "https://user:sk-…@api.example.com/v1"`（userinfo 里的密码）
 *   4. `token` / `secret` / `password` 这些**同样致命**但名字不叫 apiKey 的字段
 *
 * 修法：字段名按语义族匹配（含驼峰）+ 字符串值里的 URL 凭据按值打码。
 *
 * 运行：npm run build 后 node --test tests/diagnostics-redact.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { redactDiagnosticsSettings } = require(
  path.join(here, '..', 'dist-electron', 'main', 'diagnostics-report.js'),
);

/** 每次都用一个唯一的假 key，避免「恰好等于占位符」造成的假阴性 */
const CANARY = 'sk-CANARY-9f3a7b2c1d4e5f60';

/** 脱敏后断言 canary 不在输出里 */
function assertNoLeak(settings, label) {
  const out = JSON.stringify(redactDiagnosticsSettings(settings));
  assert.ok(!out.includes(CANARY), `${label}：诊断包里泄漏了 key（输出片段：${out.slice(0, 300)}）`);
}

/* ================================================================
 * 一、字段名族（原实现只认 apiKey 三种写法）
 * ================================================================ */

test('脱敏：顶层 apiKey', () => assertNoLeak({ apiKey: CANARY }, '顶层 apiKey'));

test('脱敏：任意嵌套深度的 apiKey', () =>
  assertNoLeak({ a: { b: { c: { apiKey: CANARY } } } }, '深嵌套 apiKey'));

test('脱敏：契约里的三组子配置（vision / voice / imageGen）', () => {
  assertNoLeak(
    {
      visionApi: { baseUrl: 'https://v.example.com', apiKey: CANARY },
      voiceRecognition: { enabled: true, baseUrl: 'https://a.example.com', apiKey: CANARY },
      imageGen: { enabled: true, baseUrl: 'https://i.example.com', apiKey: CANARY },
    },
    '三组子配置',
  );
});

test('脱敏：`token` / `secret` / `password` 字段（名字不叫 apiKey 但同样致命）', () => {
  assertNoLeak({ token: CANARY }, 'token');
  assertNoLeak({ secret: CANARY }, 'secret');
  assertNoLeak({ password: CANARY }, 'password');
  assertNoLeak({ x: { y: { token: CANARY } } }, '嵌套 token');
});

test('脱敏：驼峰命名的衍生字段（accessToken / clientSecret / xxxApiKey）', () => {
  assertNoLeak({ accessToken: CANARY }, 'accessToken');
  assertNoLeak({ clientSecret: CANARY }, 'clientSecret');
  assertNoLeak({ myApiKey: CANARY }, 'myApiKey');
  assertNoLeak({ refreshToken: CANARY }, 'refreshToken');
});

test('脱敏：连字符 / 下划线命名的衍生字段', () => {
  assertNoLeak({ 'api-key': CANARY }, 'api-key');
  assertNoLeak({ api_key: CANARY }, 'api_key');
  assertNoLeak({ access_token: CANARY }, 'access_token');
  assertNoLeak({ 'client-secret': CANARY }, 'client-secret');
});

/* ================================================================
 * 二、字符串值里的凭据（字段名无害，凭据藏在 URL 里）
 * ================================================================ */

test('脱敏：ClassIsland HTTP 地址里的 query token（原实现必漏）', () => {
  assertNoLeak({ classIslandHttpUrl: `http://127.0.0.1:8080?token=${CANARY}` }, 'query token');
  assertNoLeak({ classIslandHttpUrl: `http://h:8080?api_key=${CANARY}` }, 'query api_key');
  assertNoLeak({ classIslandHttpUrl: `http://h:8080?a=1&access_token=${CANARY}` }, '多参数里的 token');
});

test('脱敏：baseUrl 的 userinfo 密码（原实现必漏）', () => {
  assertNoLeak({ baseUrl: `https://user:${CANARY}@api.example.com/v1` }, 'userinfo 密码');
});

test('脱敏：Authorization 请求头（原实现必漏）', () => {
  assertNoLeak({ customHeaders: { Authorization: `Bearer ${CANARY}` } }, 'Authorization 头');
});

/* ================================================================
 * 三、组合场景（真实 settings 的形态）
 * ================================================================ */

test('脱敏：一份「到处都埋了 key」的完整 settings，输出里不许出现 canary', () => {
  const settings = {
    baseUrl: `https://user:${CANARY}@api.example.com/v1`,
    apiKey: CANARY,
    model: 'gpt-4',
    visionApi: { baseUrl: 'https://v.example.com', apiKey: CANARY, model: 'v' },
    voiceRecognition: { enabled: true, baseUrl: 'https://a.example.com', apiKey: CANARY },
    imageGen: { enabled: true, baseUrl: 'https://i.example.com', apiKey: CANARY },
    classIslandHttpUrl: `http://h:8080?token=${CANARY}`,
    classIslandDirPath: 'D:\\ClassIsland',
    shortcuts: { toggle: 'Alt+Space' },
    activeSubjectModes: { math: 'always' },
    someFutureGroup: { nested: { deeper: { apiKey: CANARY, token: CANARY } } },
    customHeaders: { Authorization: `Bearer ${CANARY}`, 'X-Api-Key': CANARY },
  };
  const out = JSON.stringify(redactDiagnosticsSettings(settings));
  assert.ok(!out.includes(CANARY), `完整 settings 里泄漏了 key：${out.slice(0, 400)}`);
});

/* ================================================================
 * 四、不能把有用的诊断信息一起弄没（可用性）
 * ================================================================ */

test('可用性：脱敏后仍保留排查必需的非敏感字段', () => {
  const out = redactDiagnosticsSettings({
    baseUrl: 'https://api.example.com/v1',
    apiKey: CANARY,
    model: 'gpt-4o',
    classIslandDirPath: 'D:\\ClassIsland',
    classIslandHttpUrl: 'http://127.0.0.1:8080',
    shortcuts: { toggle: 'Alt+Space' },
    ballSize: 96,
  });
  assert.equal(out.model, 'gpt-4o', '模型名要留着（排查用）');
  assert.equal(out.classIslandDirPath, 'D:\\ClassIsland', '目录路径要留着');
  assert.equal(out.classIslandHttpUrl, 'http://127.0.0.1:8080', '不带凭据的地址应原样保留');
  assert.equal(out.ballSize, 96, '普通数值字段不受影响');
  assert.equal(out.apiKey, '', 'apiKey 清成空串（而不是删除字段）');
});

test('可用性：URL 打码保留结构，便于判断填的是哪个地址', () => {
  const out = redactDiagnosticsSettings({
    classIslandHttpUrl: `http://127.0.0.1:8080/api?token=${CANARY}&host=school`,
  });
  assert.ok(out.classIslandHttpUrl.includes('127.0.0.1:8080'), '主机与端口要留着');
  assert.ok(out.classIslandHttpUrl.includes('token=***'), 'token 位置应打码成 ***');
  assert.ok(out.classIslandHttpUrl.includes('host=school'), '非敏感参数要留着');
});

test('可用性：null / 数组 / 数字等非对象输入不抛异常', () => {
  for (const input of [null, undefined, 42, 'text', [], [1, 2], {}]) {
    assert.doesNotThrow(() => redactDiagnosticsSettings(input));
  }
});
