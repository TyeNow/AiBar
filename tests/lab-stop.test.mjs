/**
 * Valpha-fix16：「题解可以叉掉，并且停止」的行为 + 接线回归测试。
 *
 * 原来 × 只做 `win.hide()`：后台 `runAiScene` 照样跑完，几秒后
 * `sendLabSpec()` 把结果推回来，刚叉掉的题解又自己弹回来，模型调用的钱也白烧。
 *
 * 本测试分两层：
 *  · 行为层：直接跑 `LabGenerationGate`，钉死「叉掉后在途结果一律丢弃」；
 *  · 接线层：确认 LAB_STOP 通道从 types → preload → 渲染层 → 窗口全链路都登记了，
 *    以及生成链路真的把 signal 透传到模型调用、结果真的只走 push。
 *
 * 运行：npm run build 后 node --test tests/lab-stop.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const { LabGenerationGate } = require(path.join(root, 'dist-electron', 'shared', 'lab-generation.js'));

/* ---------------- 行为：代次闸门 ---------------- */

test('叉掉题解后，在途那一代的结果一律被丢弃（不回弹）', () => {
  const gate = new LabGenerationGate();
  const ticket = gate.begin();
  assert.equal(gate.isLive(ticket), true);
  assert.equal(ticket.signal.aborted, false);

  gate.cancel();
  assert.equal(ticket.signal.aborted, true, 'cancel 必须真 abort 在途的模型请求');
  assert.equal(gate.isLive(ticket), false, '被叉掉的代次结果不许再推送到窗口');
});

test('叉掉之后再开新代，旧代永不复活', () => {
  const gate = new LabGenerationGate();
  const old = gate.begin();
  gate.cancel();
  const fresh = gate.begin();
  assert.equal(gate.isLive(old), false, '旧代结果即便迟到也不许覆盖新题解');
  assert.equal(gate.isLive(fresh), true);
});

test('连点球 / 连点重新读题：新代自动叫停旧代，不叠两次生成', () => {
  const gate = new LabGenerationGate();
  const first = gate.begin();
  const second = gate.begin();
  assert.equal(first.signal.aborted, true, '开新代要先 abort 上一代');
  assert.equal(gate.isLive(first), false);
  assert.equal(gate.isLive(second), true);
});

test('cancel 幂等：连点两次 × 不炸，也不影响之后新开的一代', () => {
  const gate = new LabGenerationGate();
  gate.cancel();
  gate.cancel();
  const t = gate.begin();
  assert.equal(gate.isLive(t), true);
  assert.equal(t.signal.aborted, false);
});

test('ticket 的 signal 可以直接喂给 fetch（是标准 AbortSignal）', () => {
  const gate = new LabGenerationGate();
  const { signal } = gate.begin();
  assert.equal(typeof signal.addEventListener, 'function');
  assert.equal(typeof signal.aborted, 'boolean');
});

/* ---------------- 接线：LAB_STOP 全链路 ---------------- */

test('契约：LAB_STOP 常量 / 事件白名单 / EventMap / Api 四处都登记', () => {
  const types = read('src/shared/types.ts');
  assert.match(types, /LAB_STOP: 'aibar:lab:stop'/);
  assert.match(types, /IPC\.LAB_STOP,\n\] as const;/, 'EVENT_CHANNELS 必须登记，否则渲染层收不到');
  assert.match(types, /'aibar:lab:stop': void/, 'AiBarEventMap 必须登记，否则 preload 的 subscribe 过不了类型');
  assert.match(types, /onStop\(cb: \(\) => void\): \(\) => void/, 'AiBarApi.lab 必须暴露 onStop');
});

test('接线：preload 白名单转发 onStop', () => {
  const preload = read('src/preload/preload.ts');
  assert.match(preload, /onStop:\s*\(cb\) => subscribe\(IPC\.LAB_STOP, cb\)/);
});

test('接线：close-lab 先取消生成再关窗；closeLab 清残留 + 广播停止 + 收起', () => {
  const ipc = read('src/main/ipc.ts');
  const branch = ipc.slice(ipc.indexOf("case 'close-lab':"), ipc.indexOf("case 'rewrite-ppt':"));
  assert.match(branch, /cancelLabGeneration\(\)/, '× 必须先让在途生成失效');
  assert.match(branch, /deps\.windows\.closeLab\(\)/);

  const windows = read('src/main/windows.ts');
  const body = windows.slice(windows.indexOf('  closeLab(): void {'), windows.indexOf('  isLabVisible()'));
  assert.match(body, /this\.pendingLabSpec = null/, '叉掉后不复原刚被丢弃的那份题解');
  assert.match(body, /IPC\.LAB_STOP/, '必须广播停止，让渲染层停播放');
  assert.match(body, /win\.hide\(\)/);
});

test('接线：渲染层订阅 onStop → 停播放 / rAF 空转 / × 语义改成叉掉', () => {
  const lab = read('src/renderer/components/LabWindow.tsx');
  assert.match(lab, /window\.aibar\.lab\.onStop\(/);
  assert.match(lab, /offStop\(\)/, '卸载时要退订');
  assert.match(lab, /if \(stoppedRef\.current\) return;/, 'rAF 循环要真停渲染');
  assert.match(lab, /stoppedRef\.current = false/, '重新下发题解要解除停止态');
  assert.match(lab, /叉掉题解并停止/, '× 的文案不许再说「收起边栏」');
  assert.doesNotMatch(lab, /title="收起边栏/);
});

test('接线：runAiScene 带 signal，结果只走 push，模型调用透传取消信号', () => {
  const ipc = read('src/main/ipc.ts');
  const start = ipc.indexOf('async function runAiScene(');
  const end = ipc.indexOf('处理 request-diagram');
  assert.ok(start > 0 && end > start, 'runAiScene 切片失效');
  const body = ipc.slice(start, end);
  assert.match(body, /signal: AbortSignal/, '生成函数必须持有取消信号');
  assert.match(body, /pushLabSpec\(deps, gen, signal, next\)/);
  assert.doesNotMatch(body, /windows\.sendLabSpec\(/, '结果不许绕过代次闸门直推窗口');
  assert.ok((body.match(/if \(signal\.aborted\) return labCancelled\(\)/g) ?? []).length >= 4,
    '每个 await 之后都要检查取消，不能只查一次');
  // Vbeta / #69：cloudComplete 后来多了 timeoutMs 参数，不再要求 signal 是「最后一个参数」；
  // 直接切片调用块，确认取消信号和按预算摊派的单次超时都在，语义比正则卡行尾更稳。
  const ccStart = body.indexOf('ai.cloudComplete({');
  const ccEnd = body.indexOf('});', ccStart);
  assert.ok(ccStart > 0 && ccEnd > ccStart, 'cloudComplete 调用切片失效');
  const cc = body.slice(ccStart, ccEnd);
  assert.match(cc, /signal,/, 'cloudComplete 要透传 signal');
  assert.match(cc, /timeoutMs: attemptTimeoutMs,/, 'Vbeta：单次超时要按总预算摊派');
  assert.match(body, /'diagram',\n\s*signal,/, '本地 complete 要透传 signal');

  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /externalSignal\?: AbortSignal/, 'complete 要接受外部 signal');
  assert.match(ai, /removeEventListener\('abort', abortFromOutside\)/, '要清理监听器');
  assert.match(ai, /signal\?: AbortSignal;/, 'cloudComplete 要接受 signal');
  assert.match(ai, /args\.signal\?\.aborted/, '取消不能伪装成超时');
});

test('接线：点球自动生成与「重新读题」都开新代，都能被 × 中止', () => {
  const ipc = read('src/main/ipc.ts');
  assert.ok((ipc.match(/beginLabGeneration\(\)/g) ?? []).length >= 2,
    'handleOpenLab 与 LAB_AI_PICK 两处都要开代');
  assert.match(ipc, /runAiScene\(deps, gen, signal\)/);
});
