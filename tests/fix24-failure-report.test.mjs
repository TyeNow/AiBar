/**
 * fix24/fix25 桌面端回归：失败/崩溃上报、按题引用必须 100% 精确、共享实验能被实验台真正打开。
 *
 * 最关键的两条：
 *  ① 官方共享实验要过云端 + 桌面端 parseLabSceneSpec(requireRich) + validateLabSceneSpec
 *     三层校验，否则老师点开就是一个白屏——那比不给资源更糟；
 *  ② fix25 硬规则：生成失败后**绝不**从共享库抓一份「看起来像 / 同学科」的实验顶替
 *     当前题；社区自动引用只认服务端明确标注 exactMatch 的题目指纹精确等值命中。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const nodeRequire = createRequire(import.meta.url);
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const dist = (rel) => nodeRequire(path.join(root, 'dist-electron', rel));
const cloudRead = (rel) => fs.readFileSync(path.join(root, '../../aibar-cloud', rel), 'utf8');

const { classifyError, gapCodesFromReason } = dist('main/failure-codes.js');
const bus = dist('main/failure-report-bus.js');
const { parseLabSceneSpec, validateLabSceneSpec } = dist('shared/lab-scene.js');

/* ------------------------------------------------ ① 错误原文不外传 */
test('classifyError 把人话错误收敛成固定枚举，不带原文', () => {
  assert.equal(classifyError('云端生成超时（60 秒没有响应）'), 'upstream_timeout');
  assert.equal(classifyError('云端登录已失效，请重新登录'), 'upstream_auth');
  assert.equal(classifyError('云端生成失败（502）：题目原文小明有3个苹果'), 'upstream_error');
  assert.equal(classifyError('模型没有返回内容'), 'no_model_response');
  assert.equal(classifyError('已取消'), 'cancelled');
  assert.equal(classifyError('截图失败'), 'screenshot_failed');
  assert.equal(classifyError('不知道啥错'), 'unknown');
});

test('gapCodesFromReason 只产出枚举，中文缺口说明不会原样上云', () => {
  const codes = gapCodesFromReason('实体只有 3 个（至少 4 个）；读数只有 0 条（至少 2 条）；读数没有引用题目参数；文字标签 5 个压过了 3 个实体；readouts[1] 不是数值表达式，已忽略');
  assert.ok(codes.includes('few_solids'));
  assert.ok(codes.includes('few_readouts'));
  assert.ok(codes.includes('no_param_ref'));
  assert.ok(codes.includes('too_many_labels'));
  assert.ok(codes.includes('bad_expr'));
  assert.ok(codes.length <= 6);
  for (const c of codes) assert.match(c, /^[a-z_]+$/);
  assert.deepEqual(gapCodesFromReason(''), ['unknown']);
});

test('崩溃上报总线：未注册时静默丢弃，注册后只转发枚举', () => {
  bus.resetFailureReporter();
  assert.doesNotThrow(() => bus.reportFailure({ kind: 'app_crash', stage: 'renderer', errorCode: 'renderer_crashed' }));
  const got = [];
  bus.setFailureReporter((r) => got.push(r));
  bus.reportFailure({ kind: 'app_crash', stage: 'main_process', errorCode: 'uncaught_exception' });
  assert.equal(got.length, 1);
  assert.equal(got[0].errorCode, 'uncaught_exception');
  bus.resetFailureReporter();
});

/* ------------------------------------------------ ② 官方共享实验真能打开 */
test('16 份官方共享实验全部过桌面端 parse + recheck 三层校验，覆盖高中四科', () => {
  const items = JSON.parse(cloudRead('data/shared-experiments.json'));
  assert.equal(items.length, 16);
  const subjects = new Set();
  for (const it of items) {
    subjects.add(it.subject);
    const parsed = parseLabSceneSpec(JSON.stringify(it.scene), { requireRich: true });
    assert.equal(parsed.ok, true, `${it.topic} 解析失败：${parsed.ok ? '' : parsed.reason}`);
    const recheck = validateLabSceneSpec(parsed.spec);
    assert.equal(recheck.ok, true, `${it.topic} 二次校验失败：${recheck.ok ? '' : recheck.reason}`);
    assert.ok(parsed.spec.params.length >= 2);
    assert.ok(parsed.spec.readouts.length >= 2);
  }
  for (const s of ['physics', 'chemistry', 'biology', 'math']) {
    assert.ok(subjects.has(s), `共享实验要覆盖 ${s}`);
  }
});

test('桌面端手动载入路径对 16 份共享实验直接校验也全过（LAB_OPEN_SCENE 入口不同）', () => {
  const items = JSON.parse(cloudRead('data/shared-experiments.json'));
  for (const it of items) {
    // ipc.ts 的 LAB_OPEN_SCENE 是 validateLabSceneSpec(raw)，不是「先 parse 再 recheck」。
    // 只测后者会漏掉老师在场景库里点开就报「这个场景存的是坏的」的情况。
    const direct = validateLabSceneSpec(it.scene);
    assert.equal(direct.ok, true,
      `${it.topic} 手动载入会失败：${direct.ok ? '' : direct.reason}`);
  }
  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /LAB_OPEN_SCENE/);
  assert.match(ipc, /validateLabSceneSpec\(raw\)/);
});

/* ------------------------------------------------ ③ 链路接线 */
test('AiService：失败报告复用 telemetryOptIn（默认关），只发枚举与数字', () => {
  const s = read('src/main/ai-service.ts');
  assert.match(s, /async cloudFailureReport\(/);
  assert.match(s, /if \(s\.telemetryOptIn !== true\) return;/);
  assert.match(s, /'\/api\/failures'/);
  // 只发枚举与数字，不把 err.message / 场景正文塞进报告
  const body = s.slice(s.indexOf('async cloudFailureReport'), s.indexOf('private async communityLookup'));
  assert.doesNotMatch(body, /errMessage|imageBase64|scene:|stack/);
});

test('communityLookup 只认服务端明确标注的精确等值命中，且不存在任何模糊兜底', () => {
  const s = read('src/main/ai-service.ts');
  assert.match(s, /'\/api\/community\/lookup'/);
  assert.match(s, /r\?\.hit && r\?\.exactMatch === true && r\.scene \? r\.scene : null/,
    '缺 exactMatch 标记一律当未命中，防止后端被悄悄改成模糊匹配');
  assert.match(s, /s\.communityFirst !== false/, '仍尊重「解题时优先从社区获得」开关');
  assert.doesNotMatch(s, /communityFeaturedFallback/, 'fix25 起不存在模糊兜底方法');
  assert.doesNotMatch(s, /\/api\/community\/fallback/);
  assert.doesNotMatch(s, /\/api\/community\/featured/);
});

test('runAiScene：失败只上报 + 如实保留当前实验，绝不抓相近实验顶替', () => {
  const s = read('src/main/ipc.ts');
  assert.match(s, /cloudFailureReport\(\{/);
  assert.match(s, /kind: 'scene_generation_failed'/);
  assert.match(s, /gapCodesFromReason\(lastReason\)/);
  assert.match(s, /已保留当前实验/);
  assert.match(s, /从共享库抓一份/, '失败分支注释要钉死「绝不模糊替换」');
  // 失败分支里连一个兜底痕迹都不能有
  for (const bad of [
    /communityFeaturedFallback/,
    /\/api\/community\/fallback/,
    /parseLabSceneSpec\(JSON\.stringify\(fallback\.scene\)/,
    /已从社区打开内置实验/,
    /本次没有调用模型，也不是按这道题生成的/,
  ]) {
    assert.doesNotMatch(s, bad, `不该残留：${bad}`);
  }
});

test('main.ts：主进程崩溃上报只发枚举码，堆栈只留本地', () => {
  const s = read('src/main/main.ts');
  assert.match(s, /setFailureReporter\(\(r\) => void aiService\.cloudFailureReport\(r\)\)/);
  assert.match(s, /errorCode: 'unhandled_rejection'/);
  assert.match(s, /errorCode: 'uncaught_exception'/);
  assert.match(s, /报告|堆栈只写本地日志/);
  // 守卫必须比 AiService 先装（启动早期错误也要留痕）
  assert.ok(s.indexOf('installGlobalErrorGuard()') < s.indexOf('const aiService = new AiService'));
});

test('设置页把新增的失败/崩溃上报说清楚，版本号统一 Vbeta-fixN', () => {
  const g = read('src/renderer/components/settings/GeneralGroup.tsx');
  assert.match(g, /崩溃、实验生成失败的「原因分类」/);
  assert.match(g, /错误原文、堆栈/);
  assert.match(JSON.parse(read('package.json')).displayVersion, /^Vbeta-fix\d+$/);
  assert.match(read('electron-builder.yml'), /Vbeta-fix\d+/);
  assert.match(read('tests/fix19-usage.test.mjs'), /Vbeta-fix/);
});
