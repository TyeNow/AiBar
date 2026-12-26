/**
 * V1.0 发售前：`windows.ts` 的 `createBall()` 接线层回归测试。
 *
 * 为什么要单独一个文件（QA 在发售前审查时指出）：
 * 当时 576 项测试**全绿**，却查不出 `createBall()` 停靠分支漏收尾这个真缺陷。
 * 根因：既有的 `tests/ball-multidisplay.test.mjs` 只测纯函数
 * （`grep -c windows` = 0），**从未执行过 `createBall()` 这段接线**。
 *
 * 本文件用 `vm.runInNewContext` + mock electron **真正执行** `createBall()`
 * （沿用 `tests/consent-window-modal.test.mjs` 的既有范式），断言它的行为，
 * 而不是对源码做文本匹配 —— 文本匹配太脆（切片一宽，自由球分支的同名字段
 * 就会让断言误判为通过，这是本文件第一版的实际缺陷）。
 *
 * 缺陷原委：停靠态恢复分支（`saved.edge` 非空）提前 `return`，
 * 漏掉了自由球分支里的收尾项：
 * - `this.ball = win` → `getBall()` 拿不到窗口 → 拖不动、点细线无反应、反复叠窗口；
 * - `did-finish-load` 广播几何 → 渲染层收不到 bounds → 细线画不出来；
 * - `resetBallClickThrough('create')` → 第一帧吞掉桌面点击；
 * - `ballDockSide` 未重置 → 残留上次朝向，影响解除停靠时的窗口摆放。
 *
 * 运行：npm run build 后执行 node --test tests/ball-create-wiring.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const geom = require(fileURLToPath(new URL('../dist-electron/shared/ball-geometry.js', import.meta.url)));

/**
 * 用 mock electron 加载真实的 `src/main/windows.ts`，并造一个能记录行为的 WindowManager。
 *
 * @param savedBallPositions app-state 里预置的球位置（用来触发停靠态恢复分支）
 */
function loadWindows(savedBallPositions = {}) {
  const windows = [];
  class Window extends EventEmitter {
    constructor(options = {}) {
      super();
      this.options = options;
      this.enabled = true;
      this.visible = false;
      this.destroyed = false;
      this.webContents = new EventEmitter();
      this.webContents.send = () => {};
      this.webContents.isLoading = () => false;
      this.webContents.executeJavaScript = () => Promise.resolve(null);
      // V1.0.0-alpha：makeWindow 现在给每个窗口挂导航保护（will-navigate + 新窗拒绝）
      this.webContents.setWindowOpenHandler = () => undefined;
      windows.push(this);
    }
    static getAllWindows() { return windows; }
    loadURL() { return Promise.resolve(); }
    loadFile() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    isEnabled() { return this.enabled; }
    setEnabled(v) { this.enabled = v; }
    isVisible() { return this.visible; }
    isMinimized() { return false; }
    restore() {}
    show() { this.visible = true; this.emit('show'); }
    hide() { this.visible = false; this.emit('hide'); }
    focus() {}
    moveTop() {}
    setAlwaysOnTop() {}
    close() { this.destroyed = true; this.emit('closed'); }
    setMinimumSize() {}
    setSize() {}
    /**
     * V1.0.0-alpha：mock 必须真的记录 bounds。
     *
     * 原来的空实现让 `setBounds` 不产生任何效果、`getBounds` 恒为 100×100 ——
     * 于是 `dockToEdge` 的「读回真实尺寸再锚定外沿」逻辑完全测不到，
     * 老师报的「贴到屏幕最底部细线看不到」也就无法用测试钉住。
     */
    setBounds(b) { this._bounds = { x: b.x, y: b.y, width: b.width, height: b.height }; }
    getBounds() { return this._bounds ?? { x: 0, y: 0, width: 100, height: 100 }; }
    getPosition() { const b = this.getBounds(); return [b.x, b.y]; }
    getSize() { const b = this.getBounds(); return [b.width, b.height]; }
    setPosition(x, y) { const b = this.getBounds(); this._bounds = { ...b, x, y }; }
    /** 真实 Electron 有这两个方法；`setBallBoundsExact` 会先放开 resizable 再复位 */
    isResizable() { return false; }
    setResizable() {}
    setIgnoreMouseEvents() {}
  }

  const code = ts.transpileModule(
    readFileSync(new URL('../src/main/windows.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } },
  ).outputText;

  const exports = {};
  vm.runInNewContext(code, {
    exports, __dirname: '.', process, console, setImmediate, setTimeout, clearTimeout,
    require: (id) => {
      if (id === 'electron') {
        return {
          BrowserWindow: Window,
          screen: {
            getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
            getCursorScreenPoint: () => ({ x: 100, y: 100 }),
            getDisplayNearestPoint: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
            getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
            // V1.8.7 起 init() 会订阅显示器增删 / 分辨率变化事件
            on: () => {},
          },
          shell: {},
        };
      }
      // IPC 常量必须给全：停靠态恢复要广播 DOCK_CHANGED 几何，
      // 少给一个会让广播的通道名变成 undefined，测不出真实行为。
      if (id === '../shared/types') {
        return {
          IPC: {
            CONSENT_SHOW: 'consent:show',
            DOCK_CHANGED: 'aibar:dock:changed',
            BALL_CLICK_THROUGH: 'aibar:ball:click-through',
            BALL_STATUS: 'aibar:ball:status',
            SCHEDULE_CHANGED: 'aibar:schedule:changed',
          },
        };
      }
      if (id === '../shared/ball-geometry') return geom;
      return require(id);
    },
  });

  // 最小 store：只需 app-state 与 getSettings
  const store = {
    getAppState: () => ({ ballPositions: savedBallPositions }),
    getSettings: () => ({ dockToLine: true }),
    saveBallPosition: async () => {},
  };
  const manager = new exports.WindowManager(store);
  return { manager, Window, windows };
}

/* ---------- 自由球态分支（对照组） ---------- */

test('自由球态：createBall 后 this.ball 有值、窗口已建、穿透已重置', () => {
  const { manager, windows } = loadWindows({ 1: { x: 100, y: 200 } });
  manager.init();
  assert.ok(manager.ball, 'this.ball 必须被赋值');
  assert.equal(manager.getBall(), manager.ball, 'getBall() 必须能拿到窗口');
  assert.ok(windows.length >= 1, '应当创建了球窗');
});

/* ---------- 停靠态恢复分支（缺陷所在） ---------- */

test('停靠态恢复：createBall 后 this.ball 必须有值（缺陷：漏赋值 → 球拖不动、点细线无反应）', () => {
  const { manager } = loadWindows({ 1: { x: 100, y: 200, edge: 'top' } });
  manager.init();
  assert.ok(manager.ball, '停靠态也必须赋值 this.ball');
  assert.equal(manager.getBall(), manager.ball, 'getBall() 必须能拿到窗口');
});

test('停靠态恢复：必须广播球几何（渲染层收不到 bounds 就画不出细线）', async () => {
  const { manager } = loadWindows({ 1: { x: 100, y: 200, edge: 'top' } });
  const sent = [];
  manager.broadcast = (ch, payload) => { sent.push([ch, payload]); };
  manager.init();
  // 触发 did-finish-load（makeWindow 内部会挂这个监听）
  const win = manager.getBall();
  assert.ok(win, '应有球窗');
  win.webContents.emit('did-finish-load');
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  const geometry = sent.find(([ch]) => ch === 'aibar:dock:changed');
  assert.ok(geometry, '停靠态也必须广播 DOCK_CHANGED 几何');
  assert.ok(geometry[1] && geometry[1].bounds, '广播里必须带 bounds');
  assert.equal(geometry[1].edge, 'top', '广播里必须带停靠边');
});

test('停靠态恢复：必须重置穿透（否则第一帧吞掉桌面点击）', () => {
  const { manager } = loadWindows({ 1: { x: 100, y: 200, edge: 'top' } });
  let ignoreCalls = 0;
  manager.resetBallClickThrough = () => { ignoreCalls += 1; };
  manager.init();
  assert.ok(ignoreCalls > 0, '停靠态也必须重置穿透');
});

test('停靠态恢复：ballDockSide 必须被重置（否则残留上次朝向）', () => {
  const { manager } = loadWindows({ 1: { x: 100, y: 200, edge: 'top' } });
  // V1.0.0-alpha QA 指出：ballDockSide 的**默认值本就是 'below'**，
  // 所以直接断言它是 'below' 是空断言（删掉停靠分支的显式赋值，测试依然全绿）。
  // 正确的做法是：先把它设成 'above'，再断言停靠分支把它**重置**回 'below'。
  manager.ballDockSide = 'above';
  manager.init();
  assert.equal(manager.ballDockSide, 'below', '停靠分支必须把 ballDockSide 重置为 below');
});

test('停靠态恢复：窗口尺寸按共享几何（长 120 × 厚 24）', () => {
  const { manager } = loadWindows({ 1: { x: 100, y: 200, edge: 'top' } });
  manager.init();
  const win = manager.getBall();
  assert.ok(win, '应有球窗');
  const opts = win.options;
  const size = opts.browserWindow?.width ?? opts.width;
  const height = opts.browserWindow?.height ?? opts.height;
  assert.equal(height, 24, '停靠细线窗厚度应为 24');
  assert.equal(size, 120, '停靠细线窗长度应为 120');
});

test('停靠态恢复：窗口位置按共享几何贴住工作区上沿外侧 4 DIP', () => {
  const { manager } = loadWindows({ 1: { x: 100, y: 200, edge: 'top' } });
  manager.init();
  const win = manager.getBall();
  const opts = win.options;
  const x = opts.browserWindow?.x ?? opts.x;
  const y = opts.browserWindow?.y ?? opts.y;
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  assert.equal(y, wa.y + 4, '细线上沿应距工作区上沿 4 DIP');
  assert.ok(x >= wa.x && x + 120 <= wa.x + wa.width, '细线不得越出工作区');
});

/* ---------- 两个分支的行为必须一致 ---------- */

test('两个分支：都会赋值 this.ball（一致性）', () => {
  const free = loadWindows({ 1: { x: 100, y: 200 } });
  free.manager.init();
  const docked = loadWindows({ 1: { x: 100, y: 200, edge: 'top' } });
  docked.manager.init();
  assert.ok(free.manager.ball, '自由球态应有 this.ball');
  assert.ok(docked.manager.ball, '停靠态也应有 this.ball');
  assert.equal(free.manager.getBall() === free.manager.ball, docked.manager.getBall() === docked.manager.ball);
});

test('两个分支：都会重置穿透（一致性）', () => {
  const mk = (saved) => {
    const w = loadWindows(saved);
    let calls = 0;
    w.manager.resetBallClickThrough = () => { calls += 1; };
    w.manager.init();
    return calls;
  };
  assert.ok(mk({ 1: { x: 1, y: 2 } }) > 0, '自由球态应重置穿透');
  assert.ok(mk({ 1: { x: 1, y: 2, edge: 'top' } }) > 0, '停靠态也应重置穿透');
});
