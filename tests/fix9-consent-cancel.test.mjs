/**
 * fix9 回归：课前弹窗「点取消却一直弹窗」的根因与修复。
 *
 * 根因链（Vbeta-fix9 说明）：
 *   1. ipc.ts 的 CONSENT_DECIDE 用 `BrowserWindow.fromWebContents(e.sender) !== win` 校验。
 *      许可窗是模态子窗（modal:true, parent:ball），fromWebContents 在某些 Electron 版本
 *      会把模态子窗解析回父窗 → 合法答复被误判「非许可窗」而**丢弃** → gate.decide 不执行、
 *      gate.pending 常驻。
 *   2. 下一轮 30s 的 evaluate 因 gate.pending 非空而重新 safeShow → 窗口重弹。
 *   3. 重弹仍是同一节课（subject#lessonIndex 相同）→ LessonConsent 的 payloadKey 不变 →
 *      decidedRef 防连击锁不复位 → 取消按钮变死键 → 每 30s 重弹且永远关不掉。
 *
 * 本测试用真实编译产物（windows.js + lesson-consent.js）复现：
 *   - OLD 校验 + 模态陷阱：决策被丢弃，窗口重弹（复现 bug）。
 *   - NEW 校验（直比 win.webContents === e.sender）：决策被接受，窗口隐藏且不再重弹（修复）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Module from 'node:module';
import { EventEmitter } from 'node:events';

const ROOT = '/root/.codebuddy/artifact/2f8a7d30-9c21-4f0b-1d6d-9a6433ce8000/aibar/ex/AiBAR-源码-Vbeta/source';
const require = createRequire(import.meta.url);

class FakeWebContents extends EventEmitter {
  send() {}
  isLoading() { return false; }
  setWindowOpenHandler() {}
}
const allWindows = [];
class BrowserWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.enabled = true;
    this.visible = false;
    this.destroyed = false;
    this.focused = false;
    this.webContents = new FakeWebContents();
    allWindows.push(this);
  }
  static getAllWindows() { return allWindows; }
  loadURL() { return Promise.resolve(); }
  isDestroyed() { return this.destroyed; }
  isEnabled() { return this.enabled; }
  setEnabled(v) { this.enabled = v; }
  isVisible() { return this.visible; }
  show() { this.visible = true; this.emit('show'); }
  hide() { this.visible = false; this.emit('hide'); }
  focus() { this.focused = true; this.emit('focus'); }
  moveTop() {}
  setAlwaysOnTop(v, l) { this.level = l; }
  close() { let p = false; this.emit('close', { preventDefault() { p = true; } }); if (!p) { this.destroyed = true; this.emit('closed'); } return p; }
}

// 模拟 Electron 模态子窗的 fromWebContents 怪异行为：把「许可子窗的 webContents」解析成父窗 ball。
// modalTrap=true 时开启该陷阱（复现 bug 的 OLD 校验路径）。
let modalTrap = false;
let ball = null;
BrowserWindow.fromWebContents = (wc) => {
  const w = allWindows.find((x) => x.webContents === wc);
  if (modalTrap && w && w.options && w.options.modal) return ball; // 返回父窗而非子窗
  return w ?? null;
};

const electronMock = {
  BrowserWindow,
  screen: {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getCursorScreenPoint: () => ({ x: 1, y: 1 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
  },
  shell: {},
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return origLoad.apply(this, arguments);
};

const { WindowManager } = require(path.join(ROOT, 'dist-electron/main/windows.js'));
const { LessonConsentGate } = require(path.join(ROOT, 'dist-electron/main/lesson-consent.js'));

const TODAY = '2026-10-17';
function atLocal(d, hh = 8, mm = 0) { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd, hh, mm, 0, 0); }

/**
 * 搭一套 gate + windows，并暴露一个「模仿 ipc.ts CONSENT_DECIDE 处理器」的函数。
 * @param {'old'|'new'} guardKind old=fromWebContents 校验 / new=直比 webContents 校验
 */
function harness(guardKind) {
  const manager = new WindowManager({});
  ball = new BrowserWindow();
  ball.options = { isBall: true };
  manager.ball = ball;
  const memory = { date: TODAY, asked: [], granted: [] };
  let seq = 0;
  const gate = new LessonConsentGate({
    readSettings: () => ({ activeMode: true }),
    readMemory: () => memory,
    writeMemory: (m) => { Object.assign(memory, m); },
    show: (req) => manager.showConsent(req),
    hide: () => manager.hideConsent(),
    onGranted: () => {},
    readLessonIndex: () => 3,
    now: () => atLocal(TODAY),
    newRequestId: (date, subject, lessonIndex) => `req-${++seq}-${date}-${subject}-${lessonIndex}`,
    log: () => {},
    queuedRetryMs: 10,
  });
  function handleDecide(e, decision) {
    const win = manager.getConsentWindow();
    if (!win) return false;
    if (guardKind === 'old') {
      if (BrowserWindow.fromWebContents(e.sender) !== win) return false; // OLD 脆弱校验
    } else if (win.webContents !== e.sender) {
      return false; // NEW 稳健校验
    }
    return gate.decide(decision).ok;
  }
  const preclassEval = (patch = {}) => gate.evaluate({
    phase: 'breaking', subject: 'math', minutesToClassEnd: 45,
    minutesToClassStart: 1.5, allowPreclass: true, leadMinutes: 2,
    lessonIndex: 3, ...patch,
  });
  return { manager, gate, handleDecide, preclassEval };
}

function consentWin(manager) { return manager.getConsentWindow(); }

test('OLD 校验（fromWebContents 模态陷阱）：合法取消被丢弃 → 窗口重弹（复现 bug）', () => {
  modalTrap = true;
  const { manager, gate, handleDecide, preclassEval } = harness('old');
  preclassEval();
  const win = consentWin(manager);
  assert.equal(win.visible, true, '课前应弹出许可窗');

  // 老师点「取消」：renderer 把完整 request 回传主进程
  const pending = gate.getPending();
  const accepted = handleDecide(
    { sender: win.webContents },
    { requestId: pending.requestId, accepted: false, subject: pending.subject, lessonIndex: pending.lessonIndex, date: pending.date },
  );
  assert.equal(accepted, false, 'OLD 校验应误判为「非许可窗」丢弃答复');
  assert.equal(win.visible, true, '答复被丢弃 → 窗口仍可见');
  assert.ok(gate.getPending(), 'gate.pending 仍常驻（未走 decide 清空）');

  // 下一轮 30s 的 evaluate：因 pending 非空而重新 safeShow → 窗口重弹
  preclassEval();
  assert.equal(win.visible, true, 'BUG：窗口被反复重弹');
  assert.ok(gate.getPending(), 'BUG：pending 始终非空，取消关不掉');
});

test('NEW 校验（直比 win.webContents === e.sender）：合法取消被接受 → 窗口隐藏且不再重弹（修复）', () => {
  modalTrap = false;
  const { manager, gate, handleDecide, preclassEval } = harness('new');
  preclassEval();
  const win = consentWin(manager);
  assert.equal(win.visible, true, '课前应弹出许可窗');

  const pending = gate.getPending();
  const accepted = handleDecide(
    { sender: win.webContents },
    { requestId: pending.requestId, accepted: false, subject: pending.subject, lessonIndex: pending.lessonIndex, date: pending.date },
  );
  assert.equal(accepted, true, 'NEW 校验应接受合法答复');
  assert.equal(win.visible, false, '取消后窗口应被隐藏');
  assert.equal(gate.getPending(), null, 'gate.pending 应被清空');

  // 下一轮 evaluate（甚至 phase 切到 on-class）：declinedLessons 拦住，不再重弹
  const r2 = preclassEval({ phase: 'on-class', minutesToClassStart: null, minutesToClassEnd: 40 });
  assert.equal(r2.ask, false, '取消后不应再弹');
  assert.equal(r2.reason, 'lesson-declined', `应为 lesson-declined，实际 ${r2.reason}`);
  assert.equal(win.visible, false, '窗口应保持隐藏');
});
