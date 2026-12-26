/**
 * Vbeta-fix12 回归：课前弹窗「点任意按钮反复弹很多次」的根因与修复。
 *
 * 根因：fix7 引入的 `askAgainAfterDecline`（设置项「点拒绝后下一节课继续弹」）
 * 判定逻辑颠倒——开关一开：
 *   ① `lesson-declined && askAgain!==true` 这道「本节拒绝即静默」闸被放开；
 *   ② `declineOverride` 又把「今天问过」闸一并放开；
 *   两闸同时失效 → 同一节课老师点「取消」后，只要发生任何一次 evaluate
 *   （课前点任意按钮 → SETTINGS_SET、ClassIsland change、30s tick 都会触发），
 *   就重新弹窗。老师看到的就是「点任何一个按钮都会再弹很多次弹窗」。
 *   这与 fix7 设计文档「只放开拒绝记忆、不放开今天问过，否则同一节课反复弹」
 *   的口径正好相反——实现违反了自己的设计。
 *
 * 修复：
 *   - 同一节课被拒绝（lessonSkip==='lesson-declined'）→ 无条件静默，与开关无关；
 *   - askAgain 只放开「下一节」的 asked-today（下一节 lessonIndex 变化、
 *     lessonSkip 不再命中 declined，只有按科目记的 asked 还拦着）。
 *
 * 本测试用真实编译产物（dist-electron/main/lesson-consent.js）验证行为契约。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const ROOT = '/root/.codebuddy/artifact/2f8a7d30-9c21-4f0b-1d6d-9a6433ce8000/aibar/ex/AiBAR-源码-Vbeta/source';
const require = createRequire(import.meta.url);
const { LessonConsentGate } = require(path.join(ROOT, 'dist-electron/main/lesson-consent.js'));

const TODAY = '2026-11-18';
function harness() {
  const memory = { date: TODAY, asked: [], granted: [] };
  let seq = 0;
  let shows = 0;
  const gate = new LessonConsentGate({
    readSettings: () => ({ activeMode: true }),
    readMemory: () => memory,
    writeMemory: (m) => Object.assign(memory, m),
    show: () => { shows += 1; },
    hide: () => {},
    onGranted: () => {},
    readLessonIndex: () => 3,
    now: () => new Date(2026, 10, 18, 8, 0, 0),
    newRequestId: () => `req-${++seq}`,
    log: () => {},
  });
  return { gate, shows: () => shows };
}
function evalPre(gate, lessonIndex, askAgain) {
  return gate.evaluate({
    phase: 'breaking', subject: 'math', minutesToClassEnd: 45,
    minutesToClassStart: 1.5, allowPreclass: true, leadMinutes: 2,
    lessonIndex, askAgainAfterDecline: askAgain,
  });
}
function cancel(gate) {
  const p = gate.getPending();
  return gate.decide({
    requestId: p.requestId, accepted: false, subject: p.subject,
    lessonIndex: p.lessonIndex, date: p.date,
  });
}

test('fix12：askAgain 打开时，同节点取消后重复 evaluate 不再重弹（核心 bug 回归）', () => {
  const { gate, shows } = harness();
  assert.equal(evalPre(gate, 3, true).ask, true, '首轮应弹');
  cancel(gate);
  for (let i = 0; i < 5; i++) {
    // 模拟"点任意按钮"引发的多次 evaluate
    const r = evalPre(gate, 3, true);
    assert.equal(r.ask, false, `同节点取消后第 ${i + 1} 次 evaluate 不应再弹`);
    assert.equal(r.reason, 'lesson-declined', '原因应为本节已拒绝');
  }
  assert.equal(shows(), 1, '整节只应弹一次，实际 ' + shows());
});

test('fix12：askAgain 打开时，下一节课能重新问（fix7 功能保留）', () => {
  const { gate, shows } = harness();
  evalPre(gate, 3, true);
  cancel(gate);
  evalPre(gate, 3, true); // 本节不重弹
  const next = evalPre(gate, 4, true); // 下一节
  assert.equal(next.ask, true, 'askAgain=true 下一节应能重新问');
  assert.equal(next.reason, 'ok');
  assert.equal(shows(), 2, '首节 + 下一节各一次');
});

test('fix12：askAgain 关闭（默认）时，同节与下一节都不弹（历史口径不变）', () => {
  const { gate, shows } = harness();
  evalPre(gate, 3, false);
  cancel(gate);
  assert.equal(evalPre(gate, 3, false).ask, false, '本节不弹');
  const next = evalPre(gate, 4, false);
  assert.equal(next.ask, false, 'askAgain=false 下一节不应弹');
  assert.equal(next.reason, 'asked-today');
  assert.equal(shows(), 1);
});

test('fix12：课中链同样修复——askAgain 打开时同节拒绝后不重弹', () => {
  const { gate, shows } = harness();
  const evalClass = (lesson, askAgain, minutes) => gate.evaluate({
    phase: 'on-class', subject: 'math', minutesToClassEnd: minutes,
    lessonIndex: lesson, askAgainAfterDecline: askAgain,
  });
  // 课中链有「迟到进入」口径：首次观测必须在提前量窗口外，先建立 firstSeen
  evalClass(3, true, 45);
  assert.equal(evalClass(3, true, 1).ask, true, '课中到点首轮应弹');
  cancel(gate);
  for (let i = 0; i < 3; i++) {
    const r = evalClass(3, true, 1);
    assert.equal(r.ask, false, '课中同节点取消后不应重弹');
    assert.equal(r.reason, 'lesson-declined');
  }
  assert.equal(shows(), 1);
});

test('fix12：窗口层幂等——同一 request 反复 showConsent 只创建/显示一个许可窗', () => {
  const windows = [];
  let sends = 0;
  class Win extends EventEmitter {
    constructor() {
      super();
      this.enabled = true; this.visible = false; this.destroyed = false;
      this.webContents = {
        send: () => { sends += 1; }, isLoading: () => false,
        setWindowOpenHandler: () => undefined, on: () => undefined,
      };
      windows.push(this);
    }
    static getAllWindows() { return windows; }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    isEnabled() { return this.enabled; }
    setEnabled(v) { this.enabled = v; }
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    hide() { this.visible = false; this.emit('hide'); }
    focus() {}
    moveTop() {}
    setAlwaysOnTop() {}
    setMinimumSize() {}
    setBounds() {}
    isResizable() { return false; }
    setResizable() {}
    setIgnoreMouseEvents() {}
  }
  const code = ts.transpileModule(
    readFileSync(path.join(ROOT, 'src/main/windows.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } },
  ).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports, __dirname: '.', process, console, setImmediate, setTimeout, clearTimeout,
    require: (id) => id === 'electron' ? {
      BrowserWindow: Win,
      screen: {
        getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
        getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
        getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
      },
      shell: {},
    } : id === '../shared/types' ? { IPC: { CONSENT_SHOW: 'consent:show' } }
      : id === '../shared/ball-geometry'
        ? require(path.join(ROOT, 'dist-electron/shared/ball-geometry.js'))
        : require(id),
  });
  const manager = new exports.WindowManager({});
  manager.ball = new Win();
  const req = { requestId: 'r1', subject: 'math', subjectLabel: '数学', lessonIndex: 3, date: TODAY };
  // 模拟事件风暴：同一 request 连续 10 次 showConsent
  for (let i = 0; i < 10; i++) manager.showConsent(req);
  // ball 已在外部建好一次；10 次 showConsent 应只懒建 1 个许可窗
  assert.equal(windows.length, 2, 'ball + 恰好 1 个许可窗，实际窗口数 ' + windows.length);
  const cw = manager.getConsentWindow();
  assert.ok(cw, '应持有许可窗');
  assert.equal(cw, manager.getConsentWindow(), 'getConsentWindow 恒指向同一实例');
});
