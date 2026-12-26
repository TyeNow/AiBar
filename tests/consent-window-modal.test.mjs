import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function fixture() {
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
      // V1.0.0-alpha：makeWindow 现在给每个窗口挂导航保护
      this.webContents.setWindowOpenHandler = () => undefined;
      windows.push(this);
    }
    static getAllWindows() { return windows; }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    isEnabled() { return this.enabled; }
    setEnabled(value) { this.enabled = value; }
    isVisible() { return this.visible; }
    show() { this.visible = true; this.emit('show'); }
    hide() { this.visible = false; this.emit('hide'); }
    focus() { this.focused = true; }
    moveTop() { this.raised = true; }
    setAlwaysOnTop(value, level) { this.level = level; }
    close() {
      let prevented = false;
      this.emit('close', { preventDefault() { prevented = true; } });
      if (!prevented) { this.destroyed = true; this.emit('closed'); }
      return prevented;
    }
    setMinimumSize() {}
  }
  const code = ts.transpileModule(readFileSync(new URL('../src/main/windows.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports, __dirname: '.', process, console, setImmediate, setTimeout, clearTimeout,
    require: (id) => id === 'electron' ? {
      BrowserWindow: Window,
      screen: {
        getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
        getCursorScreenPoint: () => ({ x: 100, y: 100 }),
        getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
        getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
      },
      shell: {},
    } : id === '../shared/types' ? { IPC: { CONSENT_SHOW: 'consent:show' } }
      // windows.ts 里对 '../shared/ball-geometry' 的相对导入是相对 src/main/ 的，
      // 直接 require 会以本测试文件为基准解析而找不到，故显式指向编译产物。
      : id === '../shared/ball-geometry'
        ? require(fileURLToPath(new URL('../dist-electron/shared/ball-geometry.js', import.meta.url)))
        : require(id),
  });
  const manager = new exports.WindowManager({});
  const ball = new Window();
  manager.ball = ball;
  return { manager, Window, ball };
}

const request = { requestId: 'test', subject: 'math', subjectLabel: '数学', lessonIndex: 2, date: '2026-10-17' };

test('许可窗为原生父子模态；全部旧窗和期间新窗禁用，回答后恢复原状态', () => {
  const { manager, Window, ball } = fixture();
  const alreadyDisabled = new Window();
  alreadyDisabled.setEnabled(false);
  manager.showConsent(request);
  const consent = manager.getConsentWindow();
  assert.equal(consent.options.parent, ball);
  assert.equal(consent.options.modal, true);
  assert.equal(consent.options.closable, false);
  assert.equal(consent.level, 'screen-saver');
  assert.equal(ball.enabled, false);
  assert.equal(consent.enabled, true);
  manager.showSettings();
  const settings = Window.getAllWindows().at(-1);
  assert.equal(settings.enabled, false);
  settings.emit('ready-to-show');
  assert.equal(settings.enabled, false);
  manager.showConsent(request);
  manager.hideConsent();
  assert.equal(consent.visible, false);
  assert.equal(ball.enabled, true);
  assert.equal(settings.enabled, true);
  assert.equal(alreadyDisabled.enabled, false);
});

test('关闭、Escape、Alt+F4、hideAll 与失焦不能绕过模态锁', async () => {
  const { manager, ball } = fixture();
  manager.showConsent(request);
  const consent = manager.getConsentWindow();
  assert.equal(consent.close(), true);
  for (const input of [{ key: 'Escape' }, { key: 'F4', alt: true }]) {
    let prevented = false;
    consent.webContents.emit('before-input-event', { preventDefault() { prevented = true; } }, input);
    assert.equal(prevented, true);
  }
  manager.hideAll();
  assert.equal(consent.visible, true);
  consent.hide();
  consent.emit('blur');
  await new Promise(setImmediate);
  assert.equal(consent.visible, true);
  assert.equal(ball.enabled, false);
  manager.hideConsent();
  await new Promise(setImmediate);
  assert.equal(consent.visible, false);
  assert.equal(ball.enabled, true);
});
