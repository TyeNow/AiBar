/**
 * V1.8.7 贴边细线几何的单测。
 *
 * 这批几何要同时被主进程（摆窗）、渲染层 CSS（画条）、拖动判定（算吸附）三处使用，
 * 数值一旦漂移，用户看到的就是「细条跑到屏幕外 / 热区对不上细条 / 拖到边缘不吸附」。
 * 所以这里把三条不变量钉死：
 * ① 视觉条外沿恒距工作区边 4 DIP（不能因为加厚而往外挪）；
 * ② 热区窗口完整落在工作区内（不能出界）；
 * ③ 解除停靠后球回到**同一块屏、同一侧**，且整颗球可见。
 *
 * 运行：npm run build 后执行 node --test tests/ball-geometry.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const geom = require(path.join(here, '..', 'dist-electron', 'shared', 'ball-geometry.js'));

const {
  isEdge,
  LINE_THICK,
  LINE_HIT_THICK,
  LINE_LENGTH,
  LINE_INSET,
  computeLineWindowRect,
  computeLineVisualRect,
  computeRestoreBallRect,
} = geom;

/** 一块 1920×1040 的工作区（避开任务栏） */
const WA = { x: 0, y: 0, width: 1920, height: 1040 };
/** 左侧第二块屏（用于验证「不跨屏恢复」） */
const WA2 = { x: 1920, y: 0, width: 1280, height: 1024 };

const EDGES = ['top', 'right', 'bottom', 'left'];

test('尺寸常量符合 V1.8.7 口径：视觉 8 / 热区 24 / 长 120 / 外沿 4', () => {
  assert.equal(LINE_THICK, 8);
  assert.equal(LINE_HIT_THICK, 24);
  assert.equal(LINE_LENGTH, 120);
  assert.equal(LINE_INSET, 4);
});

test('热区窗口厚度为 24，长边为 120', () => {
  for (const edge of EDGES) {
    const r = computeLineWindowRect(edge, WA);
    const thick = edge === 'top' || edge === 'bottom' ? r.height : r.width;
    const long = edge === 'top' || edge === 'bottom' ? r.width : r.height;
    assert.equal(thick, LINE_HIT_THICK, `${edge} 侧厚度应为 24`);
    assert.equal(long, LINE_LENGTH, `${edge} 侧长度应为 120`);
  }
});

test('视觉条外沿恒距工作区边 4 DIP（加厚不许往外挪）', () => {
  // top：视觉条上沿 = 工作区上沿 + 4
  const top = computeLineVisualRect('top', WA);
  assert.equal(top.y - WA.y, LINE_INSET);
  // bottom：视觉条下沿 = 工作区下沿 - 4
  const bottom = computeLineVisualRect('bottom', WA);
  assert.equal(WA.y + WA.height - (bottom.y + bottom.height), LINE_INSET);
  // left / right 同理
  const left = computeLineVisualRect('left', WA);
  assert.equal(left.x - WA.x, LINE_INSET);
  const right = computeLineVisualRect('right', WA);
  assert.equal(WA.x + WA.width - (right.x + right.width), LINE_INSET);
});

test('视觉条厚度为 8 DIP，且完整落在热区窗口内', () => {
  for (const edge of EDGES) {
    const win = computeLineWindowRect(edge, WA);
    const vis = computeLineVisualRect(edge, WA);
    const thick = edge === 'top' || edge === 'bottom' ? vis.height : vis.width;
    assert.equal(thick, LINE_THICK, `${edge} 侧视觉厚度应为 8`);
    const inside =
      vis.x >= win.x &&
      vis.y >= win.y &&
      vis.x + vis.width <= win.x + win.width &&
      vis.y + vis.height <= win.y + win.height;
    assert.ok(inside, `${edge} 侧视觉条必须完整落在热区内`);
  }
});

test('热区窗口完整落在工作区内（不出界）', () => {
  for (const edge of EDGES) {
    const r = computeLineWindowRect(edge, WA);
    assert.ok(r.x >= WA.x, `${edge} 侧左边界出界`);
    assert.ok(r.y >= WA.y, `${edge} 侧上边界出界`);
    assert.ok(r.x + r.width <= WA.x + WA.width, `${edge} 侧右边界出界`);
    assert.ok(r.y + r.height <= WA.y + WA.height, `${edge} 侧下边界出界`);
  }
});

test('热区向内生长：外沿与工作区边的距离恒为 4，多出的厚度在内侧', () => {
  // top：窗口上沿 = 工作区上沿 + 4（不是 0），窗口向下（向内）延伸 24
  const top = computeLineWindowRect('top', WA);
  assert.equal(top.y - WA.y, LINE_INSET);
  assert.equal(top.height, LINE_HIT_THICK);
  // right：窗口右沿 = 工作区右沿 - 4，窗口向左（向内）延伸 24
  const right = computeLineWindowRect('right', WA);
  assert.equal(WA.x + WA.width - (right.x + right.width), LINE_INSET);
  assert.equal(right.width, LINE_HIT_THICK);
});

test('解除停靠：球回到同一侧且整颗可见', () => {
  const size = 96;
  // 顶部停靠 → 球出现在顶部，且整颗在工作区内
  const top = computeRestoreBallRect('top', { x: 900, y: 4 }, size, WA);
  assert.equal(top.y, WA.y + LINE_INSET);
  assert.ok(top.x >= WA.x && top.x + size <= WA.x + WA.width);
  assert.ok(top.y >= WA.y && top.y + size <= WA.y + WA.height);

  // 底部停靠 → 球出现在底部（贴着下沿内侧），整颗可见
  const bottom = computeRestoreBallRect('bottom', { x: 900, y: 1012 }, size, WA);
  assert.equal(bottom.y + size, WA.y + WA.height - LINE_INSET);
  assert.ok(bottom.y >= WA.y && bottom.y + size <= WA.y + WA.height);

  // 左侧停靠 → 球贴左边；右侧停靠 → 球贴右边
  const left = computeRestoreBallRect('left', { x: 4, y: 460 }, size, WA);
  assert.equal(left.x, WA.x + LINE_INSET);
  const right = computeRestoreBallRect('right', { x: 1892, y: 460 }, size, WA);
  assert.equal(right.x + size, WA.x + WA.width - LINE_INSET);
});

test('解除停靠：沿边方向与细线对齐（不是随机位置）', () => {
  const size = 96;
  // 顶部细线在 x=900（中心 960）→ 球中心也应落在 960 附近
  const top = computeRestoreBallRect('top', { x: 900, y: 4 }, size, WA);
  assert.equal(top.x + size / 2, 960);
});

test('解除停靠：在第二块屏上时也不越界（不跨屏的落点由主进程选屏保证）', () => {
  const size = 96;
  const r = computeRestoreBallRect('left', { x: WA2.x + 4, y: 400 }, size, WA2);
  assert.ok(r.x >= WA2.x && r.x + size <= WA2.x + WA2.width);
  assert.ok(r.y >= WA2.y && r.y + size <= WA2.y + WA2.height);
});

test('解除停靠：极端情况下（贴角）球仍整颗可见', () => {
  const size = 96;
  const tiny = { x: 0, y: 0, width: 100, height: 100 };
  for (const edge of EDGES) {
    const r = computeRestoreBallRect(edge, { x: 0, y: 0 }, size, tiny);
    assert.ok(r.x >= tiny.x, `${edge} 侧左边界越界`);
    assert.ok(r.y >= tiny.y, `${edge} 侧上边界越界`);
    assert.ok(r.x + size <= tiny.x + tiny.width, `${edge} 侧右边界越界`);
    assert.ok(r.y + size <= tiny.y + tiny.height, `${edge} 侧下边界越界`);
  }
});

/* ============================================================ */
/* V1.0.0-alpha：isEdge 白名单（防止脏 edge 让启动后没有球）        */
/* ============================================================ */
/*
 * `app-state` 是磁盘上的 JSON，可能被手改 / 被降级版本写坏 / 被中断的写入截断。
 * `computeLineWindowRect(非法边)` 返回 undefined，而调用点在 `createBall()` 里紧接着读 `.width`
 * → TypeError → init 失败 → **启动后没有球，且无法自救**（只能去删配置文件）。
 */

test('isEdge：四条合法边都认', () => {
  for (const e of ['top', 'bottom', 'left', 'right']) {
    assert.equal(isEdge(e), true, `${e} 应被认作合法边`);
  }
});

test('isEdge：大小写错 / 拼错 / 非字符串一律拒绝', () => {
  const bad = ['TOP', 'Right', 'up', 'center', '', ' top', null, undefined, 0, 1, {}, [], true];
  for (const v of bad) {
    assert.equal(isEdge(v), false, `${JSON.stringify(v)} 不该被认作合法边`);
  }
});

test('isEdge：脏边不会让停靠几何抛异常（按自由球恢复才是安全侧）', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  // 非法边在几何层返回 undefined —— 所以调用方必须先 isEdge 挡住
  assert.equal(computeLineWindowRect('RIGHT', wa), undefined);
  assert.equal(isEdge('RIGHT'), false, 'isEdge 必须挡住它，否则 createBall 会崩');
  // 合法边则一定有矩形
  assert.ok(computeLineWindowRect('right', wa));
});

/* ============================================================ */
/* V1.10 拖动几何（touch-v2）：阈值 / 纯增量 / 阻尼 / 夹取 / 吸附   */
/* ============================================================ */
/*
 * 用户投诉「拖动随机瞬移 / 松手回弹 / 收边拖不回来」。
 * 这三条都不是「参数没调好」，而是位置计算里混进了非增量项。
 * 下面把拖动数学的每一条规则钉成断言，改常量或改公式都会在这里先红。
 */

const drag = require(path.join(here, '..', 'dist-electron', 'shared', 'ball-geometry.js'));
const {
  DRAG_THRESHOLD_TOUCH_PX,
  DRAG_THRESHOLD_MOUSE_PX,
  WRITE_LOCK_MS,
  SNAP_DELAY_MS,
  SNAP_ENTER_PX,
  SNAP_LEAVE_PX,
  EDGE_DAMP_ZONE_PX,
  EDGE_DAMP_FACTOR,
  EDGE_HARD_STOP_PX,
  LONG_PRESS_MS,
  LONG_PRESS_SLOP_PX,
  dragThreshold,
  shouldBeginDrag,
  isInsideWorkArea,
  clampToWorkArea,
  clampToTargetDisplay,
  dampDragDelta,
  computeDragTarget,
  pickDockEdge,
  isWriteLocked,
  isLongPress,
} = drag;

/** 拖动测试用的主屏工作区与球尺寸 */
const DWA = { x: 0, y: 0, width: 1920, height: 1040 };
const SIZE = 96;
/** 屏幕正中（远离任何一条边，阻尼与夹取都不该生效） */
const MID = { x: 900, y: 460 };

test('参数表与规格一致：阈值 8/4、锁 300、吸附 24/40/120、阻尼 60/0.55/12', () => {
  assert.equal(DRAG_THRESHOLD_TOUCH_PX, 8);
  assert.equal(DRAG_THRESHOLD_MOUSE_PX, 4);
  assert.equal(WRITE_LOCK_MS, 300);
  assert.equal(SNAP_DELAY_MS, 120);
  assert.equal(SNAP_ENTER_PX, 24);
  assert.equal(SNAP_LEAVE_PX, 40);
  assert.equal(EDGE_DAMP_ZONE_PX, 60);
  assert.equal(EDGE_DAMP_FACTOR, 0.55);
  assert.equal(EDGE_HARD_STOP_PX, 12);
  assert.equal(LONG_PRESS_MS, 600);
  assert.equal(LONG_PRESS_SLOP_PX, 8);
});

test('拖动阈值按 pointerType 分：触摸 8、鼠标 4、笔按触摸处理', () => {
  assert.equal(dragThreshold('touch'), 8);
  assert.equal(dragThreshold('mouse'), 4);
  assert.equal(dragThreshold('pen'), 8);
  // 未知类型必须往「保守」（大阈值）倒，宁可少搬一次也别把点击误判成拖动
  assert.equal(dragThreshold('unknown'), 8);
});

test('shouldBeginDrag：阈值下不搬窗口、阈值上才搬（触摸与鼠标各自的边界）', () => {
  assert.equal(shouldBeginDrag(7.9, 'touch'), false);
  assert.equal(shouldBeginDrag(8, 'touch'), true);
  assert.equal(shouldBeginDrag(3.9, 'mouse'), false);
  assert.equal(shouldBeginDrag(4, 'mouse'), true);
  // 3-4-5 三角形：斜向位移也必须按欧氏距离判定
  assert.equal(shouldBeginDrag(Math.hypot(3, 4), 'mouse'), true);
  // 非法输入绝不开启拖动（NaN 会让后续所有比较都为 false，静默卡死）
  assert.equal(shouldBeginDrag(Number.NaN, 'touch'), false);
  assert.equal(shouldBeginDrag(Number.POSITIVE_INFINITY, 'touch'), false);
});

test('clampToWorkArea：屏内原样、越界夹回，且保证整颗球可见', () => {
  assert.deepEqual(clampToWorkArea({ x: 500, y: 400 }, SIZE, DWA), { x: 500, y: 400 });
  // 右下角越界：球右沿/下沿不得越出工作区
  const br = clampToWorkArea({ x: 1900, y: 1030 }, SIZE, DWA);
  assert.equal(br.x, DWA.x + DWA.width - SIZE);
  assert.equal(br.y, DWA.y + DWA.height - SIZE);
  // 左上角越界
  assert.deepEqual(clampToWorkArea({ x: -50, y: -10 }, SIZE, DWA), { x: 0, y: 0 });
  // 小数取整，避免窗口位置出现 0.5 DIP 的抖动
  assert.deepEqual(clampToWorkArea({ x: 500.4, y: 400.6 }, SIZE, DWA), { x: 500, y: 401 });
});

test('clampToWorkArea：副屏坐标为负时仍按副屏工作区夹取（不弹回主屏）', () => {
  const waLeft = { x: -1280, y: 0, width: 1280, height: 1024 };
  const p = clampToWorkArea({ x: -1281, y: 9999 }, SIZE, waLeft);
  assert.equal(p.x, -1280);
  assert.equal(p.y, waLeft.height - SIZE);
  assert.ok(p.x + SIZE <= 0, '整颗球必须留在左侧副屏内');
});

test('clampToWorkArea：工作区比球还小时退化为左上角对齐，绝不返回越界值', () => {
  const tiny = { x: 10, y: 20, width: 40, height: 40 };
  assert.deepEqual(clampToWorkArea({ x: 999, y: 999 }, SIZE, tiny), { x: 10, y: 20 });
});

test('clampToTargetDisplay：点在当前屏内才本地夹；已出界则原样放行交给目标屏', () => {
  // 屏内：夹完整可见
  assert.deepEqual(clampToTargetDisplay({ x: 1910, y: 100 }, SIZE, DWA), {
    x: DWA.width - SIZE,
    y: 100,
  });
  // 已出界（往副屏拖）：必须原样返回，否在边界处会被旧屏按死 →「拖到副屏弹回主屏」
  const out = clampToTargetDisplay({ x: 2200, y: 300 }, SIZE, DWA);
  assert.deepEqual(out, { x: 2200, y: 300 });
});

test('isInsideWorkArea：边界算在内，pad 可放宽', () => {
  assert.equal(isInsideWorkArea({ x: 0, y: 0 }, DWA), true);
  assert.equal(isInsideWorkArea({ x: 1920, y: 1040 }, DWA), true);
  assert.equal(isInsideWorkArea({ x: 1921, y: 500 }, DWA), false);
  assert.equal(isInsideWorkArea({ x: 1921, y: 500 }, DWA, 4), true);
});

test('远离边缘时阻尼必须完全不生效（拖动跟随精度 1:1，10 轮误差 ≤2px 靠这条）', () => {
  const d = dampDragDelta({ x: 160, y: -120 }, MID, SIZE, DWA);
  assert.deepEqual(d, { x: 160, y: -120 });
});

test('进入阻尼区后「朝边」位移被压到 55%（「收边」有手感但不冲过头）', () => {
  // 球右沿距屏幕右边 40 → 已在 60 的阻尼区内，且余量 > 12 的硬停
  const origin = { x: DWA.width - SIZE - 40, y: 400 };
  const d = dampDragDelta({ x: 20, y: 0 }, origin, SIZE, DWA);
  assert.ok(d.x > 0, '朝边仍应能移动（不是硬停）');
  assert.ok(d.x < 20, '朝边位移必须被压小');
  assert.ok(Math.abs(d.x - 20 * EDGE_DAMP_FACTOR) < 0.001, `期望 ${20 * EDGE_DAMP_FACTOR}，实际 ${d.x}`);
  // 反向（离开边）永远 1:1，否则「收边拖不回来」
  const back = dampDragDelta({ x: -20, y: 0 }, origin, SIZE, DWA);
  assert.equal(back.x, -20);
});

test('距边不足 12 的硬停：继续朝边推也不动，离开边仍然 1:1', () => {
  const origin = { x: DWA.width - SIZE - 6, y: 400 };
  assert.equal(dampDragDelta({ x: 30, y: 0 }, origin, SIZE, DWA).x, 0);
  assert.equal(dampDragDelta({ x: -30, y: 0 }, origin, SIZE, DWA).x, -30);
});

test('跨阻尼区边界：区外那一段 1:1、区内那一段打 55%（不是整段一起压）', () => {
  // 球右沿距右边 70（区外 10），朝边 30 → 前 10 全速，后 20 打 55%
  const origin = { x: DWA.width - SIZE - 70, y: 400 };
  const d = dampDragDelta({ x: 30, y: 0 }, origin, SIZE, DWA);
  assert.ok(Math.abs(d.x - (10 + 20 * EDGE_DAMP_FACTOR)) < 0.001, `实际 ${d.x}`);
});

test('computeDragTarget 是纯增量：同一入参永远同一输出，与调用次数无关', () => {
  const origin = { x: 600, y: 300 };
  const a = computeDragTarget(origin, { x: 120, y: 80 }, SIZE, DWA);
  const b = computeDragTarget(origin, { x: 120, y: 80 }, SIZE, DWA);
  const c = computeDragTarget(origin, { x: 120, y: 80 }, SIZE, DWA);
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);
  assert.deepEqual(a, { x: 720, y: 380 });
  // 无速度项：位移为 0 时位置必须**精确**回到基准（不会因为「刚才很快」而过冲）
  assert.deepEqual(computeDragTarget(origin, { x: 0, y: 0 }, SIZE, DWA), origin);
});

test('computeDragTarget：往回拖 200 必须精确回到基准（「收边拖回」不失真）', () => {
  const origin = { x: 800, y: 400 };
  const out = computeDragTarget(origin, { x: 200, y: 0 }, SIZE, DWA);
  const back = computeDragTarget(origin, { x: 0, y: 0 }, SIZE, DWA);
  assert.deepEqual(out, { x: 1000, y: 400 });
  assert.deepEqual(back, { x: 800, y: 400 });
});

test('pickDockEdge：离边 24 以内吸附、23/25 两侧行为稳定', () => {
  assert.equal(pickDockEdge({ x: 24, y: 400 }, SIZE, DWA, null), 'left');
  assert.equal(pickDockEdge({ x: 25, y: 400 }, SIZE, DWA, null), null);
  assert.equal(pickDockEdge({ x: DWA.width - SIZE - 24, y: 400 }, SIZE, DWA, null), 'right');
  assert.equal(pickDockEdge({ x: DWA.width - SIZE - 25, y: 400 }, SIZE, DWA, null), null);
  assert.equal(pickDockEdge({ x: 800, y: 24 }, SIZE, DWA, null), 'top');
  assert.equal(pickDockEdge({ x: 800, y: DWA.height - SIZE - 24 }, SIZE, DWA, null), 'bottom');
  // 屏幕正中：四条边都不吸
  assert.equal(pickDockEdge(MID, SIZE, DWA, null), null);
});

test('pickDockEdge 迟滞：已在该边上要退到 40 才脱、未在该边上 24 就吸', () => {
  // 距左边 30：从桌面拖进来吸不住（>24），但从左边拖出去也还没脱（<40）
  assert.equal(pickDockEdge({ x: 30, y: 400 }, SIZE, DWA, null), null);
  assert.equal(pickDockEdge({ x: 30, y: 400 }, SIZE, DWA, 'left'), 'left');
  // 距左边 41：两边都放开
  assert.equal(pickDockEdge({ x: 41, y: 400 }, SIZE, DWA, 'left'), null);
});

test('pickDockEdge：关掉「贴边收细线」时绝不吸附', () => {
  assert.equal(pickDockEdge({ x: 0, y: 0 }, SIZE, DWA, null, false), null);
  assert.equal(pickDockEdge({ x: 0, y: 0 }, SIZE, DWA, 'left', false), null);
});

test('isWriteLocked：松手后 300ms 内一律丢弃位置回写', () => {
  const t0 = 1_000_000;
  assert.equal(isWriteLocked(t0, t0 + WRITE_LOCK_MS), true);
  assert.equal(isWriteLocked(t0 + WRITE_LOCK_MS - 1, t0 + WRITE_LOCK_MS), true);
  assert.equal(isWriteLocked(t0 + WRITE_LOCK_MS, t0 + WRITE_LOCK_MS), false);
  // 未设置锁（0）时永远不拦
  assert.equal(isWriteLocked(t0, 0), false);
});

test('isLongPress：600ms 且位移 <8 才算长按；动过 / 太短都不算', () => {
  assert.equal(isLongPress(600, 0, false), true);
  assert.equal(isLongPress(1200, 7.9, false), true);
  assert.equal(isLongPress(599, 0, false), false);
  assert.equal(isLongPress(600, 8, false), false);
  // 已经越过拖动阈值的一律不是长按（哪怕它同时也很久）
  assert.equal(isLongPress(900, 3, true), false);
  assert.equal(isLongPress(Number.NaN, 0, false), false);
});

test('阻尼默认**不参与**拖动位置：纯增量 1:1，才能贴到边（探针实测的回归）', () => {
  // 从屏幕中间一路拖到左边：指针到 x=8，球必须也到 x=8。
  // 若这里变成 31（阻尼吃掉 23px），SNAP_ENTER_PX=24 就永远判不到贴边 —— 贴边功能整体失效。
  const origin = { x: 700, y: 320 };
  const got = computeDragTarget(origin, { x: 8 - origin.x, y: 0 }, SIZE, DWA);
  assert.deepEqual(got, { x: 8, y: 320 });
  // 显式打开阻尼时才会缩（保留给将来的「越界回弹」）
  const damped = computeDragTarget(origin, { x: 8 - origin.x, y: 0 }, SIZE, DWA, true);
  assert.ok(damped.x > 8, '阻尼开启后应当走不到 8');
  assert.deepEqual(damped, clampToWorkArea({ x: origin.x + dampDragDelta({ x: 8 - origin.x, y: 0 }, origin, SIZE, DWA).x, y: 320 }, SIZE, DWA));
});

test('computeDragTarget 出界时按目标屏放行（不拿当前屏硬夹）', () => {
  const origin = { x: DWA.width - SIZE - 10, y: 300 };
  const got = computeDragTarget(origin, { x: 400, y: 0 }, SIZE, DWA);
  // 目标已越出当前屏右沿 → 原样交给主进程按目标屏夹取
  assert.equal(got.x, DWA.width - SIZE - 10 + 400);
});
