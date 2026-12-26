/**
 * 贴边几何的真机行为回归测试：**Windows 会撑大无框窗**。
 *
 * ## 这条测试守的是一个真实事故
 *
 * 老师实机反馈：「只有贴到屏幕最底部细线才没有出现，其余正常」。
 *
 * 我在本机（恰好也是 125% 缩放）实测出根因：**Windows 对无框窗有最小尺寸**：
 *
 *   请求 120×24  → 实际得到 120×38
 *   请求  24×120 → 实际得到  32×120
 *
 * 而贴边位置是按「期望厚度 24」算的：
 * - 底部：`y = 工作区底(816) − 4 − 24 = 788`，实际高 38 → 下沿 **826 > 816**
 *   → 窗口越界 10，视觉条（画在窗内侧靠外沿）**整条落在屏幕外** → 完全不可见。
 * - 右边：`x = 1536 − 4 − 24 = 1508`，实际宽 32 → 右沿 **1540 > 1536**
 *   → 视觉条只剩 4 DIP 露在屏内（看起来「很细 / 似有似无」）。
 * - 顶部 / 左边：越界方向朝屏幕内 → 视觉条位置恰好不受影响 → 一直正常。
 *
 * 与老师的描述 **逐条吻合**（只有底部"没出现"，右边"看起来正常"）。
 *
 * ## 修法
 *
 * `dockToEdge()`：先按期望尺寸设一次 → **读回真实尺寸** → 按真实尺寸重算原点，
 * 把「视觉条外沿」钉在距工作区边 `LINE_INSET` 处，多出来的厚度一律向屏幕内侧生长。
 *
 * 这个文件在 mock 里**模拟系统的撑大行为**，否则测试永远绿而线上永远错。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const nodeRequire = createRequire(import.meta.url);
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
/** 项目根（dist-electron 在这里） */
const ROOT = path.join(here, '..');

/** 无框窗的最小尺寸（125% 缩放下实测值）：低于它会被系统撑大 */
const MIN_W = 32;
const MIN_H = 38;

const WA = { x: 0, y: 0, width: 1536, height: 816 };

/** 建一个 WindowManager 实例（mock electron，且 setBounds 会模拟撑大） */
function makeManager() {
  const windows = [];
  class Window {
    constructor(opts) {
      this.opts = opts;
      this.destroyed = false;
      this.visible = false;
      this.enabled = true;
      this.webContents = {
        on() {},
        send() {},
        executeJavaScript() {
          return Promise.resolve(null);
        },
        setWindowOpenHandler() {},
        isDestroyed() {
          return false;
        },
      };
      const b = { x: opts.x ?? 0, y: opts.y ?? 0, width: opts.width ?? 100, height: opts.height ?? 100 };
      this._bounds = b;
      windows.push(this);
    }
    static getAllWindows() {
      return windows;
    }
    loadURL() {
      return Promise.resolve();
    }
    loadFile() {
      return Promise.resolve();
    }
    isDestroyed() {
      return this.destroyed;
    }
    isEnabled() {
      return this.enabled;
    }
    setEnabled(v) {
      this.enabled = v;
    }
    isVisible() {
      return this.visible;
    }
    isMinimized() {
      return false;
    }
    restore() {}
    show() {
      this.visible = true;
      this.emit('show');
    }
    hide() {
      this.visible = false;
      this.emit('hide');
    }
    focus() {}
    moveTop() {}
    setAlwaysOnTop() {}
    close() {
      this.destroyed = true;
      this.emit('closed');
    }
    setMinimumSize() {}
    setSize(w, h) {
      this.setBounds({ ...this._bounds, width: w, height: h });
    }
    /** 关键：模拟 Windows——小于最小尺寸的请求会被撑大 */
    setBounds(b) {
      this._bounds = {
        x: Math.round(b.x),
        y: Math.round(b.y),
        width: Math.max(Math.round(b.width), MIN_W),
        height: Math.max(Math.round(b.height), MIN_H),
      };
    }
    getBounds() {
      return { ...this._bounds };
    }
    getPosition() {
      return [this._bounds.x, this._bounds.y];
    }
    getSize() {
      return [this._bounds.width, this._bounds.height];
    }
    setPosition(x, y) {
      this._bounds = { ...this._bounds, x: Math.round(x), y: Math.round(y) };
    }
    setIgnoreMouseEvents() {}
    isResizable() {
      return false;
    }
    setResizable() {}
    on() {}
    once() {}
    emit() {}
  }

  const code = ts.transpileModule(readFileSync(new URL('../src/main/windows.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;

  const exports = {};
  vm.runInNewContext(code, {
    exports,
    __dirname: '.',
    process,
    console,
    setImmediate,
    setTimeout,
    clearTimeout,
    require: (id) => {
      if (id === 'electron') {
        return {
          BrowserWindow: Window,
          screen: {
            getPrimaryDisplay: () => ({ id: 1, workArea: WA, scaleFactor: 1.25 }),
            getAllDisplays: () => [{ id: 1, workArea: WA, scaleFactor: 1.25 }],
            getDisplayNearestPoint: () => ({ id: 1, workArea: WA, scaleFactor: 1.25 }),
            getDisplayMatching: () => ({ id: 1, workArea: WA, scaleFactor: 1.25 }),
            on() {},
          },
          app: {
            getPath: () => '.',
            getVersion: () => '1.0.0-alpha',
            getAppPath: () => '.',
          },
          Menu: { buildFromTemplate: () => ({ popup() {} }), setApplicationMenu() {} },
          Tray: class {
            setToolTip() {}
            setContextMenu() {}
            on() {}
            destroy() {}
          },
          nativeImage: { createFromPath: () => ({ isEmpty: () => true, resize: () => ({}) }) },
          ipcMain: { handle() {}, on() {} },
        };
      }
      // windows.ts 的 `../shared/*` 相对路径在 vm 里解析不到根目录 → 指向编译产物
      if (id.startsWith('../shared/')) {
        const name = id.slice('../shared/'.length);
        return nodeRequire(path.join(ROOT, 'dist-electron', 'shared', `${name}.js`));
      }
      // 其它模块交给真实 require（node:path / node:child_process 等）
      return nodeRequire(id);
    },
  });

  const { WindowManager } = exports;
  return { mgr: new WindowManager(), windows, Window };
}

const LINE_INSET = 4;

test('Windows 撑大窗口时，底部细线仍完整落在工作区内（实机报的那个 bug）', () => {
  const { mgr, Window } = makeManager();
  // dockToEdge 操作的是"当前球窗"，先造一个（尺寸随意，随后会被改成细线窗）
  mgr.ball = new Window({ x: 600, y: 400, width: 280, height: 176 });
  // 直接调私有方法（TS private 只是编译期约束，运行时就是普通属性）
  const rect = mgr.dockToEdge('bottom', WA, 760);
  assert.ok(rect, '应返回窗口矩形');
  assert.ok(
    rect.y + rect.height <= WA.y + WA.height,
    `底部窗口越界：下沿 ${rect.y + rect.height} > 工作区底 ${WA.y + WA.height}`,
  );
  // 视觉条外沿（窗口下沿）应恒距工作区底 4
  assert.equal(rect.y + rect.height, WA.y + WA.height - LINE_INSET, '视觉条外沿应距工作区底 4');
  // 且窗口被撑到最小尺寸（证明这条测试确实在模拟撑大）
  assert.equal(rect.height, MIN_H, `底部窗口高应为被撑大的 ${MIN_H}`);
});

test('Windows 撑大窗口时，右侧细线仍完整落在工作区内', () => {
  const { mgr, Window } = makeManager();
  mgr.ball = new Window({ x: 600, y: 400, width: 280, height: 176 });
  const rect = mgr.dockToEdge('right', WA, 400);
  assert.ok(rect.y + 1);
  assert.ok(
    rect.x + rect.width <= WA.x + WA.width,
    `右侧窗口越界：右沿 ${rect.x + rect.width} > 工作区右 ${WA.x + WA.width}`,
  );
  assert.equal(rect.x + rect.width, WA.x + WA.width - LINE_INSET, '视觉条外沿应距工作区右 4');
  assert.equal(rect.width, MIN_W, `右侧窗口宽应为被撑大的 ${MIN_W}`);
});

test('顶部与左边：撑大后外沿同样锚定（这两边原本就"看起来正常"）', () => {
  const { mgr, Window } = makeManager();
  mgr.ball = new Window({ x: 600, y: 400, width: 280, height: 176 });
  const top = mgr.dockToEdge('top', WA, 400);
  assert.equal(top.y, WA.y + LINE_INSET, '顶部外沿应距工作区顶 4');
  assert.ok(top.y + top.height <= WA.y + WA.height);
  const left = mgr.dockToEdge('left', WA, 400);
  assert.equal(left.x, WA.x + LINE_INSET, '左侧外沿应距工作区左 4');
  assert.ok(left.x + left.width <= WA.x + WA.width);
});

test('四条边：无论被撑到多大，视觉条外沿都恒距工作区边 4', () => {
  const { mgr, Window } = makeManager();
  mgr.ball = new Window({ x: 600, y: 400, width: 280, height: 176 });
  for (const edge of ['top', 'bottom', 'left', 'right']) {
    const r = mgr.dockToEdge(edge, WA, 500);
    if (edge === 'top') assert.equal(r.y, WA.y + LINE_INSET, edge);
    if (edge === 'left') assert.equal(r.x, WA.x + LINE_INSET, edge);
    if (edge === 'bottom') assert.equal(r.y + r.height, WA.y + WA.height - LINE_INSET, edge);
    if (edge === 'right') assert.equal(r.x + r.width, WA.x + WA.width - LINE_INSET, edge);
    // 且完整在工作区内
    assert.ok(r.x >= WA.x && r.y >= WA.y, `${edge} 左上越界`);
    assert.ok(r.x + r.width <= WA.x + WA.width, `${edge} 右越界`);
    assert.ok(r.y + r.height <= WA.y + WA.height, `${edge} 下越界`);
  }
});

test('沿边位置仍然跟随球（撑大不影响这一条）', () => {
  const { mgr, Window } = makeManager();
  mgr.ball = new Window({ x: 600, y: 400, width: 280, height: 176 });
  const a = mgr.dockToEdge('right', WA, 150);
  const b = mgr.dockToEdge('right', WA, 700);
  assert.notEqual(a.y, b.y, '不同沿边位置应落在不同高度');
});
