/**
 * Vbeta-fix4：点球 → 按题生成 → **必须有可见落点** 的真实主进程链路冒烟。
 *
 * 为什么不是又一份静态断言：fix3 的 1491 条测试全绿，真机却是
 * 「它说正在生成实验，然后窗口都消失了，我验证都没法」。静态测试只检查源码里
 * 有没有某行字，检查不出「失败路径一次 showLab 都没调用」这种运行时行为。
 *
 * 这里直接 require 编译后的 dist-electron/main/ipc.js（真实 handleWindowCommand），
 * 只把 Electron 与窗口/模型/截图层换成可观测的 mock：
 *  - 能观测「生成中」这一刻 showLab 有没有被调用；
 *  - 能观测生成结束时到底有没有窗口、窗口带的是 AI 场景还是内置实验；
 *  - 能观测 Toast 是常驻还是会自动消失、有没有可点的动作按钮；
 *  - 能观测状态机是否复位（下一轮点球还能不能重新生成）。
 *
 * 运行前提：npm test 会先 npm run build，dist-electron 是最新代码。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const ipcPath = path.join(root, 'dist-electron', 'main', 'ipc.js');

/* ---------------------------------------------------------------- Electron mock */

function fakeImage() {
  const img = {
    getSize: () => ({ width: 320, height: 240 }),
    isEmpty: () => false,
    resize: () => img,
    // (W+1)×H×4 = 10×8×4 BGRA，正好够 dHashFromBitmap 采样
    // 真实截图有明暗结构；整块纯灰会算出全 0 的低信息指纹，fix7 起会被拒绝
    toBitmap: () => {
      const b = Buffer.alloc(10 * 8 * 4);
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 10; x += 1) {
          const i = (y * 10 + x) * 4;
          const v = (x + y) % 3 === 0 ? 40 : 210;
          b[i] = v; b[i + 1] = v; b[i + 2] = v; b[i + 3] = 255;
        }
      }
      return b;
    },
    toJPEG: () => Buffer.from('fake-jpeg'),
  };
  return img;
}

const electronMock = {
  app: {
    getPath: () => '/tmp',
    getName: () => 'AiBAR',
    getVersion: () => '1.0.0-beta.4',
    getAppPath: () => root,
    isPackaged: false,
    on: () => {},
    whenReady: () => Promise.resolve(),
    quit: () => {},
    relaunch: () => {},
  },
  BrowserWindow: function BrowserWindow() { return {}; },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  globalShortcut: { register: () => true, unregisterAll: () => {} },
  ipcMain: { on: () => {}, handle: () => {}, removeHandler: () => {} },
  Menu: { buildFromTemplate: () => ({}) },
  nativeImage: { createFromPath: () => fakeImage() },
  net: { fetch: async () => { throw new Error('no network in smoke test'); } },
  screen: {
    getPrimaryDisplay: () => ({
      id: 1,
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    }),
    on: () => {},
  },
  shell: { openExternal: () => {} },
};

const origLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return origLoad.call(this, request, parent, isMain);
};

/** 每个用例重新加载一次，隔离 ipc.js 里的模块级 labSession / labGate / labGeneratingPending */
function loadIpc() {
  delete require.cache[ipcPath];
  return require(ipcPath);
}

/* ---------------------------------------------------------------- 夹具与工具 */

const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(here, 'fixtures', 'live-scene-raws.json'), 'utf8'),
);
/** 真机数学题的实时生成产物（正方体截面与二面角），当模型成功返回的场景 */
const AI_SCENE = JSON.parse(FIXTURES.cases.find((c) => c.subject === 'math').raw);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** 让出足够多轮微任务，等 runAiScene → push → settle 全部跑完 */
async function flush(n = 8) {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r));
}

const progressToasts = (state) =>
  state.toast.filter((t) => t.payload && t.payload.id === 'lab-generating');

/**
 * 构造一套可观测 deps。默认：主动模式开 + 调试模式开 + 云端已登录，
 * 于是 ball-tap 一定分流到实验台（见 shared/ball-action.ts 的 ballTapTarget）。
 */
function makeEnv(opts = {}) {
  const state = {
    showLab: [], toast: [], sendLabSpec: [], showToast: 0, closeLab: 0,
    showLive: 0, cloudCalls: 0, completeCalls: 0, captures: 0,
    failureReports: 0, labVisible: false,
  };
  const gate = opts.gate || deferred();

  const windows = {
    showLab(spec) { state.showLab.push(spec); state.labVisible = true; },
    showToast() { state.showToast += 1; },
    broadcast(channel, payload) { state.toast.push({ channel, payload }); },
    closeLab() { state.closeLab += 1; state.labVisible = false; },
    isLabVisible() { return state.labVisible; },
    sendLabSpec(spec) { state.sendLabSpec.push(spec); },
    currentLabSpec() { return null; },
    showLive() { state.showLive += 1; },
    closeLive() {}, hideAll() {}, showBall() {}, hideBall() {},
    hideToast() {}, resizeToast() {},
  };

  const settings = {
    activeMode: true,
    debugMode: { enabled: true, includeWhiteboard: false },
    detectBoardEnabled: true,
    labAutoAi: opts.auto !== false,
    apiKey: opts.apiKey || '',
    diagramApi: {},
    visionApi: {},
    labDefaultExperiment: 'auto',
    cloud: opts.cloud === false
      ? { enabled: false, token: '', config: null }
      : { enabled: true, token: 'smoke-token', config: { baseUrl: 'http://smoke' } },
  };

  const ai = {
    cloudComplete: opts.cloudComplete || (async () => {
      state.cloudCalls += 1;
      return gate.promise;
    }),
    complete: async () => { state.completeCalls += 1; return ''; },
    cloudFailureReport: async () => { state.failureReports += 1; return { ok: true }; },
  };
  const screenshot = {
    capture: async () => { state.captures += 1; return { path: '/tmp/aibar-smoke.png' }; },
  };
  const store = {
    getSettings: () => settings,
    ensureActiveSession: () => {},
    onQuit: async () => {},
  };
  const detector = {
    sampleNow: async () => ({ ppt: true, slideshow: true, probeOk: true }),
    getDetection: () => ({ ppt: true }),
  };
  const activeMode = { getState: () => ({ subject: 'physics', phase: 'on-class' }) };
  const deps = {
    store, windows, screenshot, ai, detector, activeMode,
    classisland: { getStatus: () => ({}) },
  };
  return { deps, state, settings, gate, handleWindowCommand: loadIpc().handleWindowCommand };
}

/* ---------------------------------------------------------------- 用例 */

test('生成中：只有「生成中」小窗，主实验台一次都不弹（老师明确要求）', async () => {
  const { deps, state, gate, handleWindowCommand } = makeEnv();
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush(3);
  assert.equal(state.cloudCalls, 1, '按题生成应已发起');
  assert.equal(state.showLab.length, 0, '生成期间绝不弹主实验台');
  assert.equal(state.showToast, 1, '唤醒一次通知浮层');
  const p = progressToasts(state).at(-1);
  assert.ok(p, '必须有生成中小窗');
  assert.equal(p.payload.durationMs, 0, '生成中小窗必须常驻，不能自己消失');
  assert.equal(p.payload.action.cmd.cmd, 'close-lab', '小窗要有取消按钮');
  gate.resolve({ scene: AI_SCENE, communityHit: false });
  await flush();
  assert.equal(state.showLab.length, 1, '生成结束后才开窗');
});

test('生成成功：打开带 AI 场景的实验台，并给成功反馈', async () => {
  const { deps, state, gate, handleWindowCommand } = makeEnv();
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush(3);
  gate.resolve({ scene: AI_SCENE, communityHit: false });
  await flush();
  assert.equal(state.showLab.length, 1);
  assert.equal(state.showLab[0].source, 'ai', '必须是按题生成的场景，不是内置模板');
  assert.ok(state.showLab[0].scene, '窗口规格要带 scene');
  assert.equal(progressToasts(state).at(-1).payload.kind, 'success');
});

test('没填 API Key（真机最常见）：失败也必须打开可玩的内置实验台，不能满屏空白', async () => {
  const { deps, state, handleWindowCommand } = makeEnv({ cloud: false });
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush();
  assert.equal(state.cloudCalls, 0, '没 Key 不该白跑一次云端调用');
  assert.equal(state.showLab.length, 1, '★ 失败后必须有窗口可验证 —— fix3 这里就是 0');
  assert.equal(state.showLab[0].source, 'local');
  assert.match(state.showLab[0].note, /没填 API Key/, '窗口里要如实说明为什么是内置实验');
  const last = progressToasts(state).at(-1);
  assert.equal(last.payload.kind, 'error');
  assert.ok(last.payload.durationMs >= 9000, '失败原因要留够时间看清');
  assert.equal(last.payload.action.cmd.cmd, 'open-lab', '失败条要能一键重新读题');
});

test('云端抛异常：同样落到内置实验台，且状态机复位（下一次点球能重新生成）', async () => {
  const env = makeEnv({
    cloudComplete: async () => { env.state.cloudCalls += 1; throw new Error('登录已失效 401'); },
  });
  const { deps, state, handleWindowCommand } = env;
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush();
  assert.equal(state.showLab.length, 1, '异常也不能把老师晾在空桌面');
  assert.equal(state.showLab[0].source, 'local');
  assert.equal(progressToasts(state).at(-1).payload.kind, 'error');
  assert.ok(state.failureReports >= 1, '链路异常要留匿名失败报告');

  // 状态机复位验证：把实验台收起后再点球，应该能真正重新发起一次生成
  await handleWindowCommand({ cmd: 'close-lab' }, deps);
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush(3);
  assert.equal(state.cloudCalls, 2, '★ 不能卡在「生成中」，第二次点球必须重新跑');
});

test('生成中点取消：不抢屏开大窗，但留常驻且带「打开内置实验」的小窗', async () => {
  const { deps, state, gate, handleWindowCommand } = makeEnv();
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush(3);
  assert.equal(state.showLab.length, 0);
  await handleWindowCommand({ cmd: 'close-lab' }, deps);
  await flush();
  assert.equal(state.showLab.length, 0, '老师主动取消时不要弹主窗口');
  const last = progressToasts(state).at(-1);
  assert.equal(last.payload.durationMs, 0, '★ 取消条必须常驻，不能 1.5 秒后整屏消失');
  assert.equal(last.payload.action.cmd.cmd, 'open-lab-local', '取消条要能一键打开可玩实验');

  // 点那个按钮：立刻得到一个能拖参数的实验台，且不烧模型
  await handleWindowCommand({ cmd: 'open-lab-local' }, deps);
  assert.equal(state.showLab.length, 1);
  assert.equal(state.showLab[0].source, 'local');
  assert.equal(state.cloudCalls, 1, '打开内置实验不该再触发一次生成');
  gate.resolve({ scene: AI_SCENE, communityHit: false });
  await flush();
});

test('生成中连点球：只烧一次模型，只等待一次结果', async () => {
  const { deps, state, gate, handleWindowCommand } = makeEnv();
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush(3);
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush(3);
  assert.equal(state.cloudCalls, 1, '连点球不能叠两次生成');
  assert.equal(state.showToast, 2, '第二次点球只把小窗重新显示出来');
  assert.equal(state.showLab.length, 0);
  gate.resolve({ scene: AI_SCENE, communityHit: false });
  await flush();
  assert.equal(state.showLab.length, 1, '一次生成只开一次窗口');
});

test('关掉「按题生成」：直接给内置实验，不弹生成中小窗、不调模型', async () => {
  const { deps, state, handleWindowCommand } = makeEnv({ auto: false });
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush();
  assert.equal(state.showLab.length, 1);
  assert.equal(state.showLab[0].source, 'local');
  assert.equal(state.cloudCalls, 0);
  assert.equal(state.showToast, 0, '没有等待过程就不该有生成中提示');
});

test('open-lab-local：不依赖网络/Key，单独验收实验台 UI', async () => {
  const { deps, state, handleWindowCommand } = makeEnv({ cloud: false });
  await handleWindowCommand({ cmd: 'open-lab-local' }, deps);
  assert.equal(state.showLab.length, 1);
  assert.equal(state.showLab[0].source, 'local');
  assert.ok(state.showLab[0].experiment, '必须带可玩的实验规格');
  assert.equal(state.cloudCalls, 0);
  assert.equal(state.showToast, 0);
});

test('生成结束必有落点：成功 / 失败 / 异常三条路径都不允许出现「零窗口 + 无提示」', async () => {
  // 这条把上面三条路径收成一句不变量，防止以后有人再把失败分支的 showLab 删掉
  const ipcSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc.ts'), 'utf8');
  const body = ipcSrc.slice(ipcSrc.indexOf('async function handleOpenLab'));
  assert.match(body, /if \(labSession\) windows\.showLab\(labSession\)/, '收尾必须开窗');
  assert.doesNotMatch(body, /if \(r\.ok && labSession\)/, '不许退回「只有成功才开窗」');
  assert.match(body, /labGeneratingPending = false/, '收尾必须无条件复位状态机');
  assert.match(body, /\.then\(settle\)/, '成功与异常统一收口');
});

test('Vbeta-fix6：同一道题连点两次球，第二次同题秒回、不再调模型', async () => {
  const { deps, state, gate, handleWindowCommand } = makeEnv();
  // 第一次：真实走一次模型并拿到场景
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush(3);
  gate.resolve({ scene: AI_SCENE, communityHit: false });
  await flush();
  assert.equal(state.cloudCalls, 1, '第一次点球正常调用模型');
  assert.equal(state.showLab.length, 1);

  // 收起实验台，模拟老师讲同一道题时切走再点回来
  await handleWindowCommand({ cmd: 'close-lab' }, deps);
  const callsBefore = state.cloudCalls;
  const capturesBefore = state.captures;
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush();
  assert.equal(state.cloudCalls, callsBefore, '★ 同题秒回：第二次不能再调模型');
  assert.equal(state.captures, capturesBefore + 1, '仍要截一次图算题目指纹');
  assert.equal(state.showLab.length, 2, '秒回也要有可见窗口');
  assert.equal(state.showLab[1].source, 'ai', '秒回的仍是按题生成的场景');
  assert.match(state.showLab[1].note, /同题秒回/, '窗口如实标注来源');

  // 「重新读题」必须能强制绕过缓存，真的重新生成
  await handleWindowCommand({ cmd: 'close-lab' }, deps);
  await handleWindowCommand({ cmd: 'open-lab' }, deps);
  await flush(3);
  assert.equal(state.cloudCalls, callsBefore + 1, '★ 重新读题要绕过缓存重新调模型');
});

test('Vbeta-fix7：换了模型配置后，同题不能再秒回旧结果', async () => {
  const { deps, state, settings, gate, handleWindowCommand } = makeEnv();
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush(3);
  gate.resolve({ scene: AI_SCENE, communityHit: false });
  await flush();
  assert.equal(state.cloudCalls, 1, '第一次点球正常调用模型');

  // 老师在设置里换了云端凭据 / 网关，再讲同一道题
  await handleWindowCommand({ cmd: 'close-lab' }, deps);
  settings.cloud.token = 'another-token';
  settings.cloud.baseUrl = 'http://another-gateway';
  const before = state.cloudCalls;
  await handleWindowCommand({ cmd: 'ball-tap' }, deps);
  await flush(3);
  assert.equal(state.cloudCalls, before + 1,
    '★ 配置指纹变了，旧缓存必须失效，重新调模型');
  gate.resolve({ scene: AI_SCENE, communityHit: false });
  await flush();
  assert.ok(state.showLab.length >= 2, '重新生成后仍要有可见窗口');
});
