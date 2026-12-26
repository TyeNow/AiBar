/**
 * Vbeta / #69 云端回归：题目生成「非常慢 + 一大堆问题」的根因修复。
 *
 * 证据链：scene 任务沿用了 chat 的 2048 输出上限，而一份合格的 3D 场景 JSON
 * （≥4 实体 / ≥3 种组件 / ≥2 条读数且引用 params、还要带复合原语）经常写到一半
 * 就被 max_tokens 拦腰截断 → JSON.parse 失败 → 桌面端 requireRich 拒收 →
 * 再白等一整轮完整的视觉模型调用。老师感知就是「慢，还总是生成失败」。
 *
 * 这里钉死四件事：输出下限、温度钳制、截断显式报错、截断不误伤 Key 状态灯。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveGenerationParams } from '../src/services/providers.js';
import { normalizeFailureReport, FAILURE_ENUMS } from '../src/services/failure-reports.js';
import { config } from '../src/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
/** 只看可执行代码：注释里允许解释「为什么这样改」 */
const codeOnly = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/* ------------------------------------------------ ① 输出 token */
test('scene 输出下限够用：没给 maxTokens 时不再用 2048', () => {
  const p = resolveGenerationParams({ jsonMode: true });
  assert.ok(p.outputTokens >= 4096, `scene 输出至少要 4096，实际 ${p.outputTokens}`);
  assert.equal(p.outputTokens, config.gateway.sceneOutputTokens);
  assert.ok(config.gateway.sceneOutputTokens > 2048, '默认值必须真的比旧的 2048 大');
});

test('scene 请求体给小值会被抬到下限，给大值会被封顶', () => {
  assert.ok(resolveGenerationParams({ maxTokens: 512, jsonMode: true }).outputTokens >= 4096);
  assert.equal(resolveGenerationParams({ maxTokens: 1024, jsonMode: true }).outputTokens,
    config.gateway.sceneOutputTokens);
  const big = resolveGenerationParams({ maxTokens: 999999, jsonMode: true });
  assert.equal(big.outputTokens, config.gateway.sceneOutputTokensCap);
  assert.ok(big.outputTokens <= 8192, '封顶防止请求体把成本顶穿');
});

test('maxTokens 是脏值（NaN / 负数 / 0 / 非数字）也不产出非法 token', () => {
  for (const v of [NaN, -1, 0, undefined, null, 'abc', Infinity]) {
    for (const jsonMode of [true, false]) {
      const p = resolveGenerationParams({ maxTokens: v, jsonMode });
      assert.ok(Number.isInteger(p.outputTokens), `maxTokens=${String(v)} 产出非整数`);
      assert.ok(p.outputTokens >= 1024 && p.outputTokens <= 8192,
        `maxTokens=${String(v)} 越界：${p.outputTokens}`);
    }
  }
});

/* ------------------------------------------------ ② 温度 */
test('scene 温度压到 0.4 以下：结构 JSON 不需要发散', () => {
  assert.ok(resolveGenerationParams({ jsonMode: true }).temperature <= 0.4);
  assert.ok(resolveGenerationParams({ temperature: 1.5, jsonMode: true }).temperature <= 0.4);
  // 调用方明确给更低值应被尊重，不是一刀切写死
  assert.equal(resolveGenerationParams({ temperature: 0.05, jsonMode: true }).temperature, 0.05);
  assert.ok(Number.isFinite(resolveGenerationParams({ temperature: NaN, jsonMode: true }).temperature));
});

test('chat 口径完全不变，不受 scene 调整影响', () => {
  assert.equal(resolveGenerationParams({}).outputTokens, 2048);
  assert.equal(resolveGenerationParams({}).temperature, 0.7);
  assert.equal(resolveGenerationParams({ maxTokens: 300 }).outputTokens, 300);
  assert.equal(resolveGenerationParams({ temperature: 0.9 }).temperature, 0.9);
});

/* ------------------------------------------------ ③ 截断 */
test('上游 finish_reason=length 会明确抛错，不再把半截 JSON 当成功返回', () => {
  const p = codeOnly(read('src/services/providers.js'));
  assert.match(p, /finish_reason === 'length'/, '必须检查截断标志');
  assert.match(p, /err\.code = 'output_truncated'/);
  assert.match(p, /throw err/);
  // 仍然走 json_object 模式，没为了图省事把结构化输出关掉
  assert.match(p, /response_format = \{ type: 'json_object' \}/);
});

test('截断不把一把好 Key 的状态灯染红', () => {
  const g = codeOnly(read('src/routes/gateway.js'));
  assert.match(g, /err\?\.code !== 'output_truncated'/);
  assert.match(g, /markKeyFailure/, '其它上游故障仍要记状态灯');
});

test('失败报告白名单收录 upstream_truncated，且仍然只放行枚举', () => {
  assert.ok(FAILURE_ENUMS.ERROR_CODES.has('upstream_truncated'));
  assert.equal(normalizeFailureReport({ errorCode: 'upstream_truncated' }).errorCode, 'upstream_truncated');
  assert.equal(
    normalizeFailureReport({ errorCode: '上游输出被截断：题目原文小明有3个苹果' }).errorCode,
    'unknown',
    '任何带原文的自由文本仍然进不来',
  );
});

/* ------------------------------------------------ ④ 可运维 */
test('scene 输出上限可按环境变量调整，且有安全默认值', () => {
  const c = read('src/config.js');
  assert.match(c, /GATEWAY_SCENE_OUTPUT_TOKENS/);
  assert.match(c, /GATEWAY_SCENE_OUTPUT_TOKENS_CAP/);
  assert.match(c, /GATEWAY_SCENE_TEMPERATURE/);
  assert.ok(config.gateway.sceneOutputTokens >= 2048);
  assert.ok(config.gateway.sceneOutputTokensCap >= config.gateway.sceneOutputTokens,
    '封顶不能小于下限，否则 Math.min 会把下限吃掉');
});
