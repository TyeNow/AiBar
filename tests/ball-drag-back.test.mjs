/**
 * Vbeta-fix13 收边拖回手感回归。
 *
 * 症状：一体机上把球收成边缘细线后，再用手指按下细线往回拖，球会「先跳一下」——
 * 根因是「按下即脱离」路径把触点 down 传给主进程 undockBall，而后者按
 * 「细线左上角 + LINE_LENGTH/2」反推球位，落点与渲染层 originBall 相差几十像素，
 * 于是出现「主进程摆一处 → 渲染层 .then(writeBallPos) 再拽回」的双写跳变。
 *
 * 修复：undock-ball 命令新增可选 restoreAt（直接球位）。按下即脱离传 restoreAt=originBall，
 * 主进程直接落位；细线单击恢复（restoreBall）不传，保持旧语义。
 *
 * 本测试用 mock electron 加载真实编译产物 windows.js，直接调用 undockBall 断言落点。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');

const WA = { x: 0, y: 0, width: 1920, height: 1080 };
const BALL_SIZE = 96;

/** 用 mock electron 加载 windows.js，返回 { WM, electronMock } */
function loadWindows() {
  const broadcasts = [];
  const electronMock = {
    screen: {
      getAllDisplays: () => [{ id: 1, workArea: WA, bounds: WA }],
      getDisplayNearestPoint: () => ({ id: 1, workArea: WA, bounds: WA }),
      getCursorScreenPoint: () => ({ x: 960, y: 540 }),
      getPrimaryDisplay: () => ({ id: 1, workArea: WA, bounds: WA }),
      on: () => undefined,
    },
    shell: { openExternal: () => undefined, openPath: () => undefined },
    BrowserWindow: class {
      constructor() { throw new Error('unexpected window creation'); }
    },
  };
  const Module = require('node:module');
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return origLoad.call(this, request, parent, isMain);
  };
  let WM;
  try {
    const winPath = path.join(ROOT, 'dist-electron', 'main', 'windows.js');
    delete require.cache[require.resolve(winPath)];
    WM = require(winPath).WindowManager;
  } finally {
    Module._load = origLoad;
  }
  return { WM, broadcasts };
}

/** 造一个记录 setBounds 的 mock ball，塞给 manager */
function withBall(manager) {
  const calls = [];
  const b = {
    isDestroyed: () => false,
    isResizable: () => false,
    setResizable: () => undefined,
    setMinimumSize: () => undefined,
    setBounds: (r) => calls.push({ ...r }),
    getBounds: () => ({ x: 0, y: 0, width: 280, height: BALL_SIZE + 80 }),
    getPosition: () => [0, 0],
    getSize: () => [280, BALL_SIZE + 80],
    setIgnoreMouseEvents: () => undefined,
    show: () => undefined,
    hide: () => undefined,
    focus: () => undefined,
    on: () => undefined,
  };
  manager.ball = b;
  manager.ballSize = BALL_SIZE;
  manager.ballDockSide = 'below';
  manager.broadcast = () => undefined;
  manager.broadcastBallGeometry = () => undefined;
  manager.resetBallClickThrough = () => undefined;
  manager.store = { saveBallPosition: () => undefined };
  return calls;
}

test('fix13：有 restoreAt 时 undockBall 直接落到该球位（不 +60，不双写跳变）', () => {
  const { WM } = loadWindows();
  const m = new WM({});
  withBall(m);
  m.dockedEdge = 'right';
  m.dockedDisplayId = 1;
  // 老师手指在 (1850, 540) 按下细线 → 渲染层算出的 originBall（球左上角）
  const down = { x: 1850, y: 540 };
  const originBall = { x: down.x - BALL_SIZE / 2, y: down.y - BALL_SIZE / 2 };
  m.undockBall(down, originBall);
  assert.deepEqual(m.ballVisual, originBall, '球位应精确等于 restoreAt，不允许沿边 +60 偏移');
});

test('fix13：restoreAt 越界时被夹进工作区，整颗球可见', () => {
  const { WM } = loadWindows();
  const m = new WM({});
  withBall(m);
  m.dockedEdge = 'bottom';
  m.dockedDisplayId = 1;
  m.undockBall({ x: 1900, y: 1070 }, { x: 2000, y: 2000 });
  assert.ok(m.ballVisual.x >= WA.x && m.ballVisual.x + BALL_SIZE <= WA.x + WA.width);
  assert.ok(m.ballVisual.y >= WA.y && m.ballVisual.y + BALL_SIZE <= WA.y + WA.height);
});

test('fix13：无 restoreAt 时保持旧语义（细线单击恢复，按细线左上角算）一字未改', () => {
  const { WM } = loadWindows();
  const m = new WM({});
  withBall(m);
  m.dockedEdge = 'left';
  m.dockedDisplayId = 1;
  const line = { x: WA.x + 4, y: 460 }; // 细线窗口左上角
  m.undockBall(line);
  // 旧语义：球贴左边，x = 工作区左 + LINE_INSET；沿边 y 由 line.y + 60 - size/2 决定
  assert.equal(m.ballVisual.x, WA.x + 4);
  assert.equal(m.ballVisual.y, 460 + 120 / 2 - BALL_SIZE / 2);
});

test('fix13：源码契约——按下即脱离传 restoreAt，且不再残留 .then(writeBallPos) 双写', () => {
  const ballSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'components', 'Ball.tsx'), 'utf8');
  const startDrag = ballSrc.slice(ballSrc.indexOf('function startDrag'), ballSrc.indexOf('function readCachedBallPos'));
  assert.match(startDrag, /restoreAt:\s*originBall/, '按下即脱离应传 restoreAt: originBall');
  assert.doesNotMatch(startDrag, /\.then\(\(\)\s*=>\s*writeBallPos\(originBall\)\)/, '不得残留第二次 writeBallPos 双写');
  // 细线单击恢复仍走不带 restoreAt 的 restoreBall()
  assert.match(ballSrc, /cmd:\s*'undock-ball',\s*\n\s*placement:\s*\{ x: ballPosRef\.current\.x/);
});

test('fix13：新一轮 startDrag 解除上一轮松手的写入锁（连续微调不卡）', () => {
  const ballSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'components', 'Ball.tsx'), 'utf8');
  const startDrag = ballSrc.slice(ballSrc.indexOf('function startDrag'), ballSrc.indexOf('function readCachedBallPos'));
  // startDrag 内必须清写锁，且这行要在设置 pointerId 之后、拖动真正开始处
  assert.match(startDrag, /writesLockedUntilRef\.current\s*=\s*0/, '新一轮拖动开始应解除旧写入锁');
  // 解除写锁不能动 RELEASE_GUARD 守卫（防回弹的另一道闸门必须保留）
  assert.match(ballSrc, /const justReleased = now - lastDragEndAtRef\.current < RELEASE_GUARD_MS/);
  assert.match(ballSrc, /if \(dragging \|\| \(justReleased && !selfReceipt\)\)/);
  // 写锁本身仍在 pointerup 设置（防松手回弹的第一道闸门没被移除）
  assert.match(ballSrc, /writesLockedUntilRef\.current = performance\.now\(\) \+ WRITE_LOCK_MS/);
});
