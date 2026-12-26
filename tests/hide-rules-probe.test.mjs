/**
 * N06 回归（Valpha-fix3）：设置页「立即测试」必须真的读到当前窗口。
 *
 * ## 缺陷原委
 *
 * `HideRuleService.probeNow()` 上一轮就写好了，但全仓（含解包后的 app.asar）
 * 只有定义、没有任何调用方。于是 `BallGroup.tsx` 的「立即测试」只能写
 * 「仅校验输入格式」「当前版本不读前台窗口，所以这里不报是否命中」——
 * 老师看见按钮、点得动，却永远拿不到自己要的答案。这是典型的
 * 「代码在、入口不可达」，也正是产物审查里 N06 判 PARTIAL 的原因。
 *
 * 本文件两头都钉死：
 * - 静态对账：`types.ts 常量 → INVOKE_CHANNELS → ipcMain.handle → preload → UI` 五环齐全；
 * - 运行时：用构造 deps 真跑 `probeNow()`，验证命中、不可判定、只读不改球。
 *
 * 运行：npm run build 后 node --test tests/hide-rules-probe.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
const { HideRuleService } = require(path.join(root, 'dist-electron', 'main', 'hide-rules.js'));

const typesSrc = read('src/shared/types.ts');
const ipcSrc = read('src/main/ipc.ts');
const preloadSrc = read('src/preload/preload.ts');
const uiSrc = read('src/renderer/components/settings/BallGroup.tsx');

/** 构造一个 WindowInfo（字段与 window-probe.ts 一致） */
const win = (over = {}) => ({
  left: 0, top: 0, right: 1920, bottom: 1080,
  handle: '123456', pid: 4242, process: 'NOTEPAD.EXE',
  className: 'Notepad', title: '无标题 - 记事本', foreground: true, visible: true,
  ...over,
});

/** 造一个服务实例 + 记录副作用调用次数 */
function makeService(over = {}) {
  const calls = { hide: 0, show: 0 };
  const deps = {
    readSettings: () => ({ hideRules: { duringClass: false, programs: [] } }),
    inClass: () => false,
    windows: () => ({ windows: [], at: Date.now() }),
    hideBall: () => { calls.hide += 1; },
    showBall: () => { calls.show += 1; },
    log: () => {},
    ...over,
  };
  return { svc: new HideRuleService(deps), calls };
}

/* ================= 静态接线（五环齐全） ================= */

test('接线：IPC 常量存在且登记进 INVOKE_CHANNELS', () => {
  assert.match(typesSrc, /HIDE_RULES_PROBE:\s*'aibar:hide-rules:probe'/);
  const start = typesSrc.indexOf('export const INVOKE_CHANNELS = [');
  const block = typesSrc.slice(start, typesSrc.indexOf('] as const', start));
  assert.match(block, /IPC\.HIDE_RULES_PROBE/, '漏登记会让通道静默失踪');
});

test('接线：主进程注册 handler，且真的调用 probeNow()', () => {
  assert.match(ipcSrc, /ipcMain\.handle\(IPC\.HIDE_RULES_PROBE/);
  const start = ipcSrc.indexOf('ipcMain.handle(IPC.HIDE_RULES_PROBE');
  const body = ipcSrc.slice(start, start + 1400);
  assert.match(body, /hideRules\.probeNow\(\)/, 'handler 不许自己重算一遍判定');
  assert.match(body, /windowsAvailable/, '探针没出帧必须如实回传');
  assert.match(body, /inClass/, '上课状态要一起回传，老师才看得懂为什么');
  assert.doesNotMatch(body, /hideBall\(|showBall\(/, '测试按钮只读，不许把球变没');
});

test('接线：preload 暴露 hideRules.probe，且 AiBarApi 有对应签名', () => {
  assert.match(preloadSrc, /ipcRenderer\.invoke\(IPC\.HIDE_RULES_PROBE\)/);
  assert.match(preloadSrc, /hideRules:\s*\{[\s\S]{0,200}probe:/);
  assert.match(typesSrc, /readonly hideRules:\s*\{[\s\S]{0,200}probe\(\):\s*Promise<HideRuleProbeResult>/);
});

test('接线：设置页真的调探针，旧「仅校验格式」假文案已清除', () => {
  assert.match(uiSrc, /window\.aibar\.hideRules\.probe\(\)/);
  assert.match(uiSrc, /disabled=\{probing\}/, '请求在途要禁用按钮');
  assert.match(uiSrc, /windowsAvailable/, '判不准与未命中必须分开显示');
  for (const stale of ['仅校验输入格式', '不读前台窗口', '只检查规则写法', '不报"是否命中"']) {
    assert.doesNotMatch(uiSrc, new RegExp(stale.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `残留旧假文案：${stale}`);
  }
  assert.match(uiSrc, /读取当前窗口，报出这一刻是否命中/);
});

test('接线：UI 对「判不准」给出可操作提示，不假装未命中', () => {
  assert.match(uiSrc, /这次判不准/);
  assert.match(uiSrc, /等 2 秒再点一次/);
  assert.match(uiSrc, /这不算「未命中」/);
});

/* ================= 运行时（真跑 probeNow） ================= */

test('probeNow：上课规则命中 → 报 during-class，理由是人话', () => {
  const { svc, calls } = makeService({
    readSettings: () => ({ hideRules: { duringClass: true, programs: [] } }),
    inClass: () => true,
  });
  const d = svc.probeNow();
  assert.equal(d.hide, true);
  assert.equal(d.rule, 'during-class');
  assert.match(d.detail, /正在上课/);
  assert.deepEqual(calls, { hide: 0, show: 0 }, '只读探针绝不改球的状态');
});

test('probeNow：程序规则命中 → 报 program，带进程名与标题', () => {
  const { svc, calls } = makeService({
    readSettings: () => ({ hideRules: { duringClass: false, programs: ['notepad'] } }),
    windows: () => ({ windows: [win()], at: Date.now() }),
  });
  const d = svc.probeNow();
  assert.equal(d.hide, true);
  assert.equal(d.rule, 'program');
  assert.match(d.detail, /notepad/);
  assert.deepEqual(calls, { hide: 0, show: 0 });
});

test('probeNow：窗口快照不可用 + 有程序规则 → 不可判定，不假报未命中', () => {
  const { svc } = makeService({
    readSettings: () => ({ hideRules: { duringClass: false, programs: ['notepad'] } }),
    windows: () => null,
  });
  const d = svc.probeNow();
  assert.equal(d.hide, false);
  assert.equal(d.rule, null);
  assert.match(d.detail, /暂不可用|不可判定/, '必须让 UI 能识别出"这一轮没数据"');
  assert.doesNotMatch(d.detail, /未命中任何隐藏规则/);
});

test('probeNow：快照不可用但只有上课规则 → 结论依旧确定', () => {
  const { svc } = makeService({
    readSettings: () => ({ hideRules: { duringClass: true, programs: [] } }),
    inClass: () => false,
    windows: () => null,
  });
  const d = svc.probeNow();
  assert.equal(d.hide, false);
  assert.equal(d.detail, '未命中任何隐藏规则');
});

test('probeNow：上课规则优先于程序规则（更稳定、更可解释）', () => {
  const { svc } = makeService({
    readSettings: () => ({ hideRules: { duringClass: true, programs: ['notepad'] } }),
    inClass: () => true,
    windows: () => ({ windows: [win()], at: Date.now() }),
  });
  const d = svc.probeNow();
  assert.equal(d.rule, 'during-class');
});

test('probeNow：最小化窗口不该把球藏起来（只看可见窗口）', () => {
  const { svc } = makeService({
    readSettings: () => ({ hideRules: { duringClass: false, programs: ['notepad'] } }),
    windows: () => ({ windows: [win({ visible: false })], at: Date.now() }),
  });
  assert.equal(svc.probeNow().hide, false);
});

test('probeNow：设置对象为 null 时不崩，回落"无规则"', () => {
  const { svc } = makeService({ readSettings: () => null });
  const d = svc.probeNow();
  assert.equal(d.hide, false);
  assert.equal(d.rule, null);
});
