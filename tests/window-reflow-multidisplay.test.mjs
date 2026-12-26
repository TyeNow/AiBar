/**
 * V1.0.0-alpha：显示器变化后重排的回归测试。
 *
 * ## 缺陷原委（发售前只读审查查出的阻塞缺陷）
 *
 * `reflowOnDisplayChange()` 旧实现：
 * ```ts
 * const point = screen.getCursorScreenPoint();
 * const display = screen.getDisplayNearestPoint(point);   // ← 鼠标所在屏
 * ```
 * 然后把这个「鼠标所在屏」当成**目标屏**，用于球窗、停靠细线、实况窗三者的重排与落盘。
 *
 * 教室场景里投影仪插拔每节课都发生（`display-metrics-changed` / `display-added` /
 * `display-removed` 都会触发），于是：
 * - **聊天窗跨屏搬家**：从投影屏跳回笔记本屏（老师正把窗口摆在投影屏上讲课）；
 * - **停靠细线跨屏搬家**：`dockedDisplayId` 跟着变；
 * - **每屏位置记忆写串**：球在副屏、却按鼠标所在的主屏 id 落盘 →
 *   下次启动只剩笔记本在线时 `clampBall` 把球夹到屏幕最右边，
 *   用户看到「我明明把球摆在中间，重启后它跑到最右边了」。
 *
 * ## 修复口径
 * 目标屏按**窗口自身位置**取（`getDisplayMatching`，按重叠面积），
 * 只有那块屏已不存在（被拔掉）时才回落鼠标所在屏。
 *
 * 运行：npm run build 后执行 node --test tests/window-reflow-multidisplay.test.mjs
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
const { computeLineWindowRect, computeLineVisualRect } = geom;

/* ---------- 双屏场景 ---------- */

/** 主屏 1920×1040（笔记本），副屏在右侧 x=1920 起（投影仪） */
const MAIN = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const EXT = { id: 2, workArea: { x: 1920, y: 0, width: 1920, height: 1080 } };

/**
 * 用 mock electron 加载真实 `src/main/windows.ts`。
 *
 * @param opts.displays 当前存在的屏（用来模拟「拔掉副屏」）
 * @param opts.cursor 鼠标位置（模拟「鼠标在主屏」）
 * @param opts.savedBall app-state 里的球位置记忆
 */
function loadWindows({ displays = [MAIN, EXT], cursor = { x: 100, y: 100 }, savedBall = {} } = {}) {
  const windows = [];
  const screenListeners = new Map();
  /** 可变光标：测试可以在 init 之后把鼠标挪到另一块屏（模拟真实操作） */
  const cursorRef = { ...cursor };
  /**
   * 可变屏列表：模拟「拔掉副屏」必须让 mock 的 getAllDisplays / getDisplayMatching
   * 看到新列表，否则它们仍在闭包里看旧数组，测的就不是拔屏路径。
   */
  let displaysRef = [...displays];

  class Window extends EventEmitter {
    constructor(options = {}) {
      super();
      this.options = options;
      this.enabled = true;
      this.visible = false;
      this.destroyed = false;
      this._bounds = {
        x: options.browserWindow?.x ?? options.x ?? 0,
        y: options.browserWindow?.y ?? options.y ?? 0,
        width: options.browserWindow?.width ?? options.width ?? 100,
        height: options.browserWindow?.height ?? options.height ?? 100,
      };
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
    setIgnoreMouseEvents() {}
    isResizable() { return true; }
    isMaximizable() { return true; }
    isMinimizable() { return true; }
    setResizable() {}
    setMovable() {}
    setMaximizable() {}
    setMinimizable() {}
    setFullScreenable() {}
    setSkipTaskbar() {}
    setHasShadow() {}
    setOpacity() {}
    setVisibleOnAllWorkspaces() {}
    isAlwaysOnTop() { return false; }
    isFocused() { return false; }
    setTitle() {}
    setMenuBarVisibility() {}
    removeMenu() {}
    setMenu() {}
    getContentBounds() { return { ...this._bounds }; }
    setContentBounds(b) { this.setBounds(b); }
    getBounds() { return { ...this._bounds }; }
    setBounds(b) {
      this._bounds = { x: b.x, y: b.y, width: b.width, height: b.height };
      this.emit('moved');
    }
    getPosition() { return [this._bounds.x, this._bounds.y]; }
    setPosition(x, y) { this._bounds.x = x; this._bounds.y = y; this.emit('moved'); }
    getSize() { return [this._bounds.width, this._bounds.height]; }
    setSize(w, h) { this._bounds.width = w; this._bounds.height = h; }
  }

  /** 按「重叠面积最大」选屏 —— 与 Electron `getDisplayMatching` 的语义一致 */
  const overlapArea = (a, b) => {
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.width, b.x + b.width);
    const y2 = Math.min(a.y + a.height, b.y + b.height);
    return x2 > x1 && y2 > y1 ? (x2 - x1) * (y2 - y1) : 0;
  };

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
            getPrimaryDisplay: () => displaysRef[0],
            getCursorScreenPoint: () => ({ ...cursorRef }),
            getDisplayNearestPoint: (p) =>
              displaysRef.find((d) => p.x >= d.workArea.x && p.x < d.workArea.x + d.workArea.width) ?? displaysRef[0],
            getAllDisplays: () => [...displaysRef],
            /** V1.0.0-alpha 修复后代码用这个按窗口矩形取屏 */
            getDisplayMatching: (rect) => {
              let best = displaysRef[0];
              let bestArea = -1;
              for (const d of displaysRef) {
                const area = overlapArea(rect, d.workArea);
                if (area > bestArea) { bestArea = area; best = d; }
              }
              return best;
            },
            on: (ev, cb) => {
              if (!screenListeners.has(ev)) screenListeners.set(ev, []);
              screenListeners.get(ev).push(cb);
            },
          },
          shell: {},
        };
      }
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

  const savedCalls = [];
  const store = {
    // liveBounds 必须给：ensureLive 会读 appState.liveBounds[displayId]，
    // 缺了它会报 "Cannot read properties of undefined (reading '1')"
    getAppState: () => ({ ballPositions: savedBall, liveBounds: {} }),
    getSettings: () => ({ dockToLine: true }),
    saveBallPosition: async (displayId, pos) => { savedCalls.push({ kind: 'ball', displayId, pos }); },
    saveLiveBounds: async (displayId, bounds) => { savedCalls.push({ kind: 'live', displayId, bounds }); },
  };
  const manager = new exports.WindowManager(store);
  const setDisplays = (next) => { displaysRef = [...next]; };
  return { manager, Window, windows, savedCalls, screenListeners, cursorRef, setDisplays };
}

/**
 * 触发一次「显示器几何变化」，并**同时切换 mock 的屏列表** ——
 * 拔屏场景下 getAllDisplays 必须立刻反映新状态，否则测的是假路径。
 */
function fireDisplayChange(ctx, nextDisplays) {
  ctx.setDisplays(nextDisplays);
  for (const cb of ctx.screenListeners.get('display-metrics-changed') ?? []) cb({}, nextDisplays[0], {});
}

/* ---------- 核心断言：球在副屏、鼠标在主屏，重排后球不能跨屏 ---------- */

test('球在副屏 + 鼠标在主屏 → 重排后球仍在副屏，落盘键必须是副屏 id', () => {
  // init 时鼠标在副屏 → 球建在副屏（这是真实的「老师把球拖到投影屏上」）
  const ctx = loadWindows({ cursor: { x: 2500, y: 300 } });
  const { manager, savedCalls, cursorRef } = ctx;
  manager.init();
  const ball = manager.getBall();
  assert.ok(ball, '应有球窗');
  assert.ok(ball.getBounds().x >= EXT.workArea.x, '前置条件：球应当建在副屏');

  // 鼠标挪回笔记本屏（老师去点别的东西），然后插拔投影仪
  cursorRef.x = 100;
  cursorRef.y = 100;
  savedCalls.length = 0;
  fireDisplayChange(ctx, [MAIN, EXT]);

  const pos = ball.getBounds();
  assert.ok(
    pos.x >= EXT.workArea.x,
    `球不得被搬到主屏（期望 x >= ${EXT.workArea.x}，实际 ${pos.x}）`,
  );
  const ballSave = savedCalls.find((c) => c.kind === 'ball');
  assert.ok(ballSave, '应当落盘球位');
  assert.equal(ballSave.displayId, 2, '落盘键必须是球所在的副屏 id（写串会污染每屏记忆）');
});

test('停靠细线在副屏 + 鼠标在主屏 → 细线不跨屏，dockedDisplayId 保持副屏', () => {
  const ctx = loadWindows({ savedBall: { 2: { x: 3000, y: 400, edge: 'right' } }, cursor: { x: 3000, y: 400 } });
  const { manager, cursorRef } = ctx;
  manager.init();
  const ball = manager.getBall();
  assert.ok(ball, '应有细线窗');
  assert.ok(ball.getBounds().x >= EXT.workArea.x, '前置条件：细线应当建在副屏');

  // 鼠标挪回笔记本屏，再触发显示器变化
  cursorRef.x = 100;
  cursorRef.y = 100;
  fireDisplayChange(ctx, [MAIN, EXT]);

  const pos = ball.getBounds();
  assert.ok(
    pos.x >= EXT.workArea.x,
    `细线不得被搬到主屏（期望 x >= ${EXT.workArea.x}，实际 ${pos.x}）`,
  );
  assert.equal(manager.dockedDisplayId, 2, 'dockedDisplayId 必须仍是副屏');
});

test('实况窗在副屏 + 鼠标在主屏 → 重排后仍在副屏，落盘键用副屏 id', () => {
  const ctx = loadWindows({ cursor: { x: 100, y: 100 } });
  const { manager, savedCalls } = ctx;
  manager.init();
  manager.showLive();
  const live = manager.live;
  assert.ok(live, '应有实况窗');

  // 把实况窗挪到副屏
  live.setPosition(2400, 200);
  savedCalls.length = 0;
  fireDisplayChange(ctx, [MAIN, EXT]);

  const pos = live.getBounds();
  assert.ok(pos.x >= EXT.workArea.x, `实况窗不得被搬回主屏（实际 x=${pos.x}）`);
  const liveSave = savedCalls.find((c) => c.kind === 'live');
  if (liveSave) assert.equal(liveSave.displayId, 2, '实况窗落盘键必须用副屏 id');
});

/* ---------- 对照：副屏被拔掉时，确实要迁回主屏 ---------- */

test('副屏被拔掉 → 球迁回主屏（这是唯一该回落鼠标屏的场景）', () => {
  const ctx = loadWindows({ cursor: { x: 2500, y: 300 } });
  const { manager } = ctx;
  manager.init();
  const ball = manager.getBall();
  assert.ok(ball, '应有球窗');
  assert.ok(ball.getBounds().x >= EXT.workArea.x, '前置条件：球应当建在副屏');

  // 只剩主屏
  fireDisplayChange(ctx, [MAIN]);

  const pos = ball.getBounds();
  assert.ok(
    pos.x >= MAIN.workArea.x && pos.x <= MAIN.workArea.x + MAIN.workArea.width,
    `副屏拔掉后球应在主屏工作区内（实际 x=${pos.x}）`,
  );
});

/* ================================================================
 * 细线沿边位置必须跟随球（V1.0.0-alpha 实机反馈的 bug）
 * ================================================================
 *
 * 老师报的原话：「剩下几面无论我怎么移动球的位置，这个条都只在中间位置」
 * 根因：`dockBall(edge, placement)` 把 placement 只用来判断"在哪块屏"，
 * 沿边坐标被整个丢掉；`computeLineWindowRect` 内部写死 `wa.x + (wa.width-120)/2`。
 */

test('细线：拖到右边靠上 / 中间 / 靠下，条必须在对应高度而不是永远居中', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  const ys = [120, 520, 900];
  const got = ys.map((y) => computeLineWindowRect('right', wa, y).y);
  // 三个位置必须互不相同（旧实现三处都会等于 (1040-120)/2 = 460）
  assert.notEqual(got[0], got[1], '靠上和中间不能落在同一处');
  assert.notEqual(got[1], got[2], '中间和靠下不能落在同一处');
  // 且应该跟着走（允许夹取，但顺序不变）
  assert.ok(got[0] < got[1] && got[1] < got[2], `应随球位置递增，实际 ${got.join(',')}`);
  assert.ok(!(got[0] === 460 && got[1] === 460 && got[2] === 460), '不能三处都是中点 460');
});

test('细线：四条边的沿边位置都跟随（不只右边）', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  // 水平边看 x，垂直边看 y
  for (const edge of ['top', 'bottom']) {
    const a = computeLineWindowRect(edge, wa, 300).x;
    const b = computeLineWindowRect(edge, wa, 1500).x;
    assert.notEqual(a, b, `${edge} 的 x 应随球位置变化`);
  }
  for (const edge of ['left', 'right']) {
    const a = computeLineWindowRect(edge, wa, 200).y;
    const b = computeLineWindowRect(edge, wa, 800).y;
    assert.notEqual(a, b, `${edge} 的 y 应随球位置变化`);
  }
});

test('细线：球靠近角落时夹进工作区，不越界', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  for (const edge of ['top', 'bottom', 'left', 'right']) {
    for (const along of [-500, 0, 5, 1915, 3000]) {
      const r = computeLineWindowRect(edge, wa, along);
      assert.ok(r.x >= wa.x, `${edge}@${along}: 左边越界 x=${r.x}`);
      assert.ok(r.y >= wa.y, `${edge}@${along}: 上边越界 y=${r.y}`);
      assert.ok(r.x + r.width <= wa.x + wa.width, `${edge}@${along}: 右边越界`);
      assert.ok(r.y + r.height <= wa.y + wa.height, `${edge}@${along}: 下边越界`);
    }
  }
});

test('细线：底部窗口完整落在工作区内（实机报「底部看不到」）', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  const win = computeLineWindowRect('bottom', wa);
  const visual = computeLineVisualRect('bottom', wa);
  // 窗口下沿 = 工作区底 - 4（不能超出，也不能刚好贴死 0）
  assert.equal(win.y + win.height, wa.y + wa.height - 4, '窗口下沿应距工作区底 4 DIP');
  // 视觉条在窗口内侧（向上生长），且仍完整在工作区内
  assert.equal(visual.y + visual.height, wa.y + wa.height - 4, '视觉条外沿也距底 4 DIP');
  assert.ok(visual.y >= win.y, '视觉条应在热区窗口内（向上生长，不向外）');
  assert.ok(visual.height === 8, '视觉条厚 8 DIP');
});

test('细线：不传 alongCenter 时保持旧行为（居中），兼容老调用', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  assert.equal(computeLineWindowRect('top', wa).x, Math.round((1920 - 120) / 2));
  assert.equal(computeLineWindowRect('left', wa).y, Math.round((1040 - 120) / 2));
});
