/**
 * 「开启主动模式时先探测 ClassIsland」单测（V1.8.7 产品裁决）。
 *
 * 要守住的判定口径（需求原话，逐条对应）：
 * ① 探测到且拿到数据   → 静默启用，不弹任何东西；
 * ② 没探测到           → 弹窗；
 * ③ 探测到但拿不到数据 → **也算失败**，一样弹窗（最重要，别漏）；
 * ④ 每次开都弹，不做「只弹一次」的记忆。
 *
 * 分三层测：
 * - shared 层 `classifyClassIslandDetect`：判定口径本身（纯函数）；
 * - main 层 `ActiveModeService.probeForEnable()`：主进程「开关动作返回结果对象」；
 * - renderer 层 logic + 真实 DOM：文案两种失败态分开 + 连开两次都弹。
 *
 * 运行：npm run build 后执行
 *       node --test tests/active-mode-detect.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupDom, mount, installAibarStub, loadModule, waitFor, normalizeText } from './helpers/dom.mjs';
import { seedStores, makeSettings } from './helpers/fixtures.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = (rel) => path.join(here, '..', 'dist-electron', rel);

/** 被测：shared 判定口径 + 主进程服务 */
const { classifyClassIslandDetect, probeFailureOutcome } = require(DIST('shared/active-mode-detect.js'));
const { ActiveModeService } = require(DIST('main/active-mode.js'));

/** 被测：渲染层纯逻辑（走 sucrase 现场编译，与生产同一份源码） */
const GROUP = 'src/renderer/components/settings/ClassIslandGroup.tsx';

/* ============================================================ */
/* 测试替身                                                      */
/* ============================================================ */

/** 最小可用的 ClassIslandClient 替身（只需 on / getStatus） */
function makeClassIsland(status = { phase: 'on-class', subject: 'math' }) {
  const handlers = [];
  let current = status;
  return {
    on: (_evt, cb) => {
      handlers.push(cb);
      return () => {
        const i = handlers.indexOf(cb);
        if (i >= 0) handlers.splice(i, 1);
      };
    },
    getStatus: () => current,
  };
}

/** 最小可用的 DetectorService 替身（只需 on / getDetection） */
function makeDetector(detection = { seewoWhiteboard: false, ppt: false, seewoVisualizer: false }) {
  return {
    on: () => () => undefined,
    getDetection: () => detection,
  };
}

/** 基础 settings：开主动模式、开检测、math=always */
function baseSettings(overrides = {}) {
  return {
    activeMode: true,
    detectBoardEnabled: true,
    activeSubjectModes: { math: 'always' },
    ...overrides,
  };
}

function setupService(settingsFactory = () => baseSettings(), status, detection) {
  return new ActiveModeService(settingsFactory, makeClassIsland(status), makeDetector(detection));
}

/* ============================================================ */
/* 一、shared 判定口径                                            */
/* ============================================================ */

/** 探测成功：found + feasible + 有课 */
function okResult(patch = {}) {
  return {
    found: true,
    dir: 'C:\\Users\\T\\AppData\\Roaming\\ClassIsland',
    feasible: true,
    reason: '从 课表.json 读到 12 节课',
    candidates: ['C:\\a', 'C:\\b'],
    lessons: [{ id: '1-08:00-语文', weekday: 1, subject: 'chinese' }],
    ...patch,
  };
}

/** 探测失败：完全没找到（detectClassIsland 的 fail() 形状） */
function notFoundResult(patch = {}) {
  return {
    found: false,
    dir: '',
    feasible: false,
    reason: '没在本机的常见位置找到 ClassIsland 的课表数据。',
    candidates: ['C:\\a'],
    lessons: [],
    ...patch,
  };
}

test('① 探测到且拿到数据 → ok=true，verdict=ok（静默启用）', () => {
  const o = classifyClassIslandDetect(okResult());
  assert.equal(o.ok, true);
  assert.equal(o.verdict, 'ok');
  assert.equal(o.foundButUnusable, false);
});

test('② 没探测到 → ok=false，verdict=not-found（要弹窗）', () => {
  const o = classifyClassIslandDetect(notFoundResult());
  assert.equal(o.ok, false);
  assert.equal(o.verdict, 'not-found');
  assert.equal(o.foundButUnusable, false);
});

test('③ 探测到进程但 feasible=false → ok=false + foundButUnusable=true（算失败，要弹窗）', () => {
  const o = classifyClassIslandDetect(
    okResult({ feasible: false, reason: '这个目录里没有读到课表。' }),
  );
  assert.equal(o.ok, false, '找到但读不出数据必须按失败处理');
  assert.equal(o.verdict, 'found-but-unusable');
  assert.equal(o.foundButUnusable, true);
});

test('③b 探测到进程但 lessons 为空 → 同样按失败处理（有目录没数据）', () => {
  const o = classifyClassIslandDetect(okResult({ lessons: [] }));
  assert.equal(o.ok, false);
  assert.equal(o.foundButUnusable, true, '读不到课就是失败，哪怕目录存在');
});

test('③c 探测到但 candidates/lessons 字段被弄脏 → 不崩，按失败处理', () => {
  const o = classifyClassIslandDetect({
    found: true,
    feasible: true,
    dir: 'x',
    reason: 'x',
    candidates: null,
    lessons: null,
  });
  assert.equal(o.ok, false);
  assert.equal(o.foundButUnusable, true);
});

test('④ null / undefined / 脏对象 → ok=false，verdict=not-found（不静默）', () => {
  for (const bad of [null, undefined, {}, 'not-an-object']) {
    const o = classifyClassIslandDetect(bad);
    assert.equal(o.ok, false, `${String(bad)} 应判为失败`);
    assert.equal(o.verdict, 'not-found');
  }
});

test('成功时 reason 用探测侧给的人话；缺失时给兜底文案', () => {
  assert.equal(classifyClassIslandDetect(okResult()).reason, '从 课表.json 读到 12 节课');
  const fallback = classifyClassIslandDetect(okResult({ reason: '   ' }));
  assert.ok(fallback.reason.length > 0, 'reason 缺失时要有兜底文案');
});

test('两种失败态的兜底文案必须真的不同（需求：文案要分开）', () => {
  const a = classifyClassIslandDetect(notFoundResult({ reason: '' })).reason;
  const b = classifyClassIslandDetect(okResult({ feasible: false, reason: '' })).reason;
  assert.notEqual(a, b);
});

test('探测抛错 → probeFailureOutcome 给 ok=false + 可追的原因', () => {
  const o = probeFailureOutcome(new Error('ENOENT'));
  assert.equal(o.ok, false);
  assert.match(o.reason, /ENOENT/);
});

/* ============================================================ */
/* 二、主进程：probeForEnable()                                   */
/* ============================================================ */

test('主进程：探测到且拿到数据 → { ok:true }（正常启用）', async () => {
  const svc = setupService();
  svc.setClassIslandProbe(() => okResult());
  const o = await svc.probeForEnable();
  assert.equal(o.ok, true);
  assert.equal(o.verdict, 'ok');
});

test('主进程：没探测到 → { ok:false, foundButUnusable:false }（要送到渲染层弹窗）', async () => {
  const svc = setupService();
  svc.setClassIslandProbe(() => notFoundResult());
  const o = await svc.probeForEnable();
  assert.equal(o.ok, false);
  assert.equal(o.verdict, 'not-found');
  assert.equal(o.foundButUnusable, false);
});

test('主进程：探测到进程但拿不到数据 → { ok:false, foundButUnusable:true }（算失败）', async () => {
  const svc = setupService();
  svc.setClassIslandProbe(() => okResult({ feasible: false, reason: '配置文件读不到。' }));
  const o = await svc.probeForEnable();
  assert.equal(o.ok, false, '找到进程但拿不到数据必须算失败');
  assert.equal(o.verdict, 'found-but-unusable');
  assert.equal(o.foundButUnusable, true);
});

test('主进程：异步探测钩子同样生效', async () => {
  const svc = setupService();
  svc.setClassIslandProbe(async () => okResult());
  const o = await svc.probeForEnable();
  assert.equal(o.ok, true);
});

test('主进程：探测钩子抛错 → 不静默，返回 ok=false（不把异常抛到顶层）', async () => {
  const svc = setupService();
  svc.setClassIslandProbe(() => {
    throw new Error('boom');
  });
  const o = await svc.probeForEnable();
  assert.equal(o.ok, false);
  assert.match(o.reason, /boom/);
});

test('主进程：未接探测钩子 → ok=false 且说清「没法确认」', async () => {
  const svc = setupService();
  const o = await svc.probeForEnable();
  assert.equal(o.ok, false);
  assert.equal(o.verdict, 'not-found');
  assert.ok(o.reason.length > 0);
});

test('主进程：探测不改动既有状态机（回归：refresh 判定与旧版一致）', async () => {
  const svc = setupService();
  svc.setClassIslandProbe(() => notFoundResult());
  await svc.probeForEnable();
  svc.refresh();
  const s = svc.getState();
  // 探测结论只作为「要不要提示老师」的返回对象，不参与 active 判定：
  // 这里仍是 on-class + math + always → active=true
  assert.equal(s.active, true);
  assert.equal(s.subject, 'math');
});

/* ============================================================ */
/* 三、渲染层纯逻辑                                              */
/* ============================================================ */

const logic = loadModule('src/renderer/features/classisland/logic.ts');

test('渲染层：待命状态卡保留主进程给出的具体检测原因', () => {
  const reason = '课堂状态源不可用，且程序检测已关闭，主动模式待命';
  const card = logic.activeModeCard({ active: false, reason }, true);
  assert.equal(card.state, 'standby');
  assert.equal(card.detail, reason);
});

test('渲染层：探测成功 → 不弹（shouldNotifyOnEnable=false）', () => {
  const o = logic.activeModeDetectOutcome(okResult());
  assert.equal(o.ok, true);
  assert.equal(logic.shouldNotifyOnEnable(o), false, '成功时必须静默');
});

test('渲染层：没探测到 → 弹（shouldNotifyOnEnable=true）', () => {
  const o = logic.activeModeDetectOutcome(notFoundResult());
  assert.equal(logic.shouldNotifyOnEnable(o), true);
});

test('渲染层：探测到但拿不到数据 → 也弹（shouldNotifyOnEnable=true）', () => {
  const o = logic.activeModeDetectOutcome(okResult({ feasible: false, reason: 'r' }));
  assert.equal(o.foundButUnusable, true);
  assert.equal(logic.shouldNotifyOnEnable(o), true, '这条最容易漏：找到进程不等于能用');
});

test('渲染层：两种失败态弹窗文案分开（标题 / 结论句都不同）', () => {
  const a = logic.activeModeDetectNotice(logic.activeModeDetectOutcome(notFoundResult()));
  const b = logic.activeModeDetectNotice(
    logic.activeModeDetectOutcome(okResult({ feasible: false, reason: 'r' })),
  );
  assert.notEqual(a.title, b.title);
  assert.notEqual(a.lead, b.lead);
  assert.equal(a.tone, 'warn');
  assert.equal(b.tone, 'danger');
});

test('渲染层：弹窗文案三件事齐全（结论 / 为什么重要 / 下一步）', () => {
  for (const r of [notFoundResult(), okResult({ feasible: false, reason: 'r' })]) {
    const n = logic.activeModeDetectNotice(logic.activeModeDetectOutcome(r));
    assert.ok(n.lead.length > 0, '① 探测结论');
    assert.match(n.why, /课表与科目状态依赖 ClassIsland/, '② 说明课表状态依赖');
    assert.match(n.why, /没有 ClassIsland.*检测独立触发/, '② 不把可选兼容当成检测触发前置');
    assert.ok(Array.isArray(n.steps) && n.steps.length > 0, '③ 要给下一步');
    assert.equal(n.confirmText, '知道了', '要有明确的关闭按钮');
  }
});

test('④ 每次开都弹：同一份失败结果连续判定两次，两次都 true（无「只弹一次」记忆）', () => {
  const failing = notFoundResult();
  const first = logic.activeModeDetectOutcome(failing);
  const second = logic.activeModeDetectOutcome(failing);
  assert.equal(logic.shouldNotifyOnEnable(first), true, '第一次要弹');
  assert.equal(logic.shouldNotifyOnEnable(second), true, '第二次也要弹：不做只弹一次的记忆');
});

/* ============================================================ */
/* 四、真实 DOM：开关 → 探测 → 弹窗（含「连开两次都弹」）          */
/* ============================================================ */

let env;

before(() => {
  env = setupDom();
});

after(() => {
  env.cleanup();
});

/**
 * 只挑「主动模式开关」本身的写回。
 * CiDetectCard 挂载时探测到目录后会 `set({ classIslandDirPath })`（既有 adopt 行为），
 * 与本用例无关，过掉只看 activeMode 这一项。
 */
function activeModeWrites(calls) {
  return calls.set.filter((p) => Object.prototype.hasOwnProperty.call(p, 'activeMode'));
}

/** 主动模式开关按钮：在 .set-toggle 行里找文案含「主动模式」的那一个 */
function activeModeSwitch(h) {
  const row = h
    .queryAll('.set-toggle')
    .find((el) => normalizeText(el.textContent ?? '').includes('主动模式'));
  return row ? row.querySelector('.switch') : null;
}

/**
 * 挂载「课堂模式」分组，并可指定每次探测的返回。
 * @param {object|(() => object)} detectResult 探测返回（或工厂，便于逐次变化）
 */
async function mountGroup(detectResult = notFoundResult()) {
  const calls = { detect: 0, set: [] };
  const res = typeof detectResult === 'function' ? detectResult : () => detectResult;
  installAibarStub({
    classisland: {
      status: async () => ({ presence: false, phase: 'disconnected', subject: null }),
      detect: async () => {
        calls.detect += 1;
        return res(calls.detect);
      },
    },
    activeMode: {
      status: async () => ({
        active: false,
        phase: 'disconnected',
        subject: null,
        trigger: null,
        reason: '未开启主动模式',
        questionDetected: false,
      }),
    },
  });
  seedStores({ settings: {} });
  const h = await mount(GROUP, {
    s: makeSettings({ activeMode: false }),
    set: async (patch) => {
      calls.set.push(patch);
    },
  });
  return { h, calls };
}

test('DOM：ClassIsland 缺席不弹阻断模态，仍开启主动模式', async () => {
  const { h, calls } = await mountGroup(notFoundResult());
  try {
    await h.click(activeModeSwitch(h));
    await waitFor(() => activeModeWrites(calls).length === 1);
    assert.equal(h.exists('.cfm-card'), false);
    assert.deepEqual(activeModeWrites(calls), [{ activeMode: true }]);
    assert.match(h.text, /没有 ClassIsland.*检测到的希沃白板/);
  } finally {
    await h.destroy();
  }
});

test('DOM：课表不可读不阻断独立检测触发，卡片仍展示具体原因', async () => {
  const { h, calls } = await mountGroup(okResult({ feasible: false, reason: '配置文件读不到。' }));
  try {
    await h.click(activeModeSwitch(h));
    await waitFor(() => activeModeWrites(calls).length === 1);
    assert.equal(h.exists('.cfm-card'), false);
    assert.match(h.text, /配置文件读不到/);
  } finally {
    await h.destroy();
  }
});

test('DOM：探测成功 → 完全静默，不弹任何东西', async () => {
  const { h, calls } = await mountGroup(okResult());
  try {
    await h.click(activeModeSwitch(h));
    await waitFor(() => calls.set.length > 0, { message: '应当把开关写回' });

    assert.equal(h.exists('.cfm-card'), false, '成功时绝不弹窗');
    assert.equal(h.exists('.am-probe-hint'), false, '探测结束后提示要收掉');
    assert.deepEqual(activeModeWrites(calls), [{ activeMode: true }]);
  } finally {
    await h.destroy();
  }
});

test('DOM：探测异常仍写回开关，不误报必须安装 ClassIsland', async () => {
  const { h, calls } = await mountGroup(() => { throw new Error('探测失败'); });
  try {
    await h.click(activeModeSwitch(h));
    await waitFor(() => activeModeWrites(calls).length === 1);
    assert.equal(h.exists('.cfm-card'), false);
    assert.equal(h.exists('.am-probe-hint'), false);
  } finally {
    await h.destroy();
  }
});

test('④ DOM：连续两次开启均探测，但均不以 ClassIsland 缺席阻断', async () => {
  const { h, calls } = await mountGroup(notFoundResult());
  try {
    // —— 第一次：关 → 开 ——
    await h.click(activeModeSwitch(h));
    await waitFor(() => activeModeWrites(calls).length === 1);
    assert.equal(h.exists('.cfm-card'), false);

    // —— 第二次：开 → 关（不探测）→ 开 ——
    await h.click(activeModeSwitch(h)); // 关掉
    await h.click(activeModeSwitch(h)); // 再打开
    await waitFor(() => activeModeWrites(calls).length >= 2);
    assert.equal(h.exists('.cfm-card'), false);

    assert.equal(calls.detect >= 2, true, `两次开启应各探测一次，实际 ${calls.detect}`);
  } finally {
    await h.destroy();
  }
});

test('DOM：探测失败也仍然把开关打开（弹窗是告知，不是拦着不让开）', async () => {
  const { h, calls } = await mountGroup(notFoundResult());
  try {
    await h.click(activeModeSwitch(h));
    await waitFor(() => activeModeWrites(calls).length === 1);
    assert.deepEqual(
      activeModeWrites(calls),
      [{ activeMode: true }],
      '失败也要照常打开开关，由弹窗告知原因',
    );
  } finally {
    await h.destroy();
  }
});
