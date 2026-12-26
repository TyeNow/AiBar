/**
 * ball-geometry.ts —— 贴边细线的**唯一几何真源**（V1.8.7）。
 *
 * 为什么单独抽一个文件：这份几何要同时被三处使用，且三处必须逐像素一致 ——
 * ① 主进程 windows.ts 摆细线窗（决定窗口矩形）；
 * ② 渲染层 Ball.css 画视觉细条（决定 8 DIP 细条在 24 DIP 热区里的落位）；
 * ③ 渲染层 Ball.tsx 拖动结束判定吸附边（决定用多少厚度算「贴边了没」）。
 * 只要其中一处数值漂移，用户看到的就会是「细条跑到屏幕外 / 热区对不上细条 /
 * 拖到边缘却不吸附」这类玄学问题。故此处只留纯函数与常量，两侧都从这里取。
 *
 * 几何约定（V1.8.7 定死，勿凭直觉改）：
 * - 视觉细条厚 `LINE_THICK`(8 DIP)，长 `LINE_LENGTH`(120 DIP)；
 * - 热区窗口厚 `LINE_HIT_THICK`(24 DIP)，用来让「鼠标靠近就能点中」；
 * - 视觉细条的**外沿**（靠屏幕外侧那一侧）恒距工作区边缘 `LINE_INSET`(4 DIP)；
 * - 多出来的热区厚度**一律向屏幕内侧生长**：向外生长会让窗口越出工作区。
 *
 * 为什么不能「把细条在热区里居中」：居中后外沿会从 4 DIP 变成 8 DIP（外沿移位，
 * 细条不再贴着屏幕边），而若改成向外扩窗口又会直接出界。这是本文件存在的全部理由。
 */

/** 贴边细线的视觉厚度（DIP）—— 渲染层画出来的、用户真正看得见的那一条 */
export const LINE_THICK = 8;
/** 贴边细线的热区厚度（DIP）—— 窗口实际厚度，用来兜住「鼠标靠近」 */
export const LINE_HIT_THICK = 24;
/** 贴边细线的长度（DIP） */
export const LINE_LENGTH = 120;
/** 视觉细条外沿距工作区边缘的距离（DIP） */
export const LINE_INSET = 4;

/** 贴边方向 */
export type DockEdge = 'top' | 'right' | 'bottom' | 'left';

/** 工作区矩形（与 Electron 的 workArea 同形） */
export interface WorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 屏幕矩形 */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 数值夹取到 [min, max]（max < min 时退化为 min） */
function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

/**
 * 细线**热区窗口**的矩形。
 *
 * 不变量：窗口的「外沿」= 视觉细条的外沿 = 工作区边缘 + LINE_INSET；
 * 窗口从该点**向内**延伸 LINE_HIT_THICK。
 * 因此窗口永远完整落在工作区内，且视觉细条仍然贴着屏幕边。
 */
/**
 * 细线热区窗口在屏幕上的矩形。
 *
 * @param edge 贴哪条边
 * @param wa 目标屏的工作区
 * @param alongCenter 沿边方向的**期望中心**（DIP）。
 *   - `top` / `bottom` 时是 X 坐标；`left` / `right` 时是 Y 坐标。
 *   - 省略则居中（旧行为）。
 *
 * ## 为什么必须传 alongCenter（V1.0.0-alpha 实机反馈的 bug）
 *
 * 原来沿边位置是**写死的中点**：`wa.x + (wa.width - LINE_LENGTH) / 2`。
 * 后果：老师把球拖到屏幕右边靠上的位置松手，细线却出现在**右边正中间** ——
 * 无论球拖到哪里，细线永远在边的中点，与球的位置完全脱节。
 * 这是设计缺陷，不是参数没调好：调用方 `dockBall(edge, placement)` 明明带着球的落点，
 * 却只用来判断"在哪块屏"，落点的沿边坐标被整个丢掉了。
 *
 * 现在沿边位置跟随球，并夹进工作区（球靠近角落时细线不越界）。
 */
export function computeLineWindowRect(
  edge: DockEdge,
  wa: WorkArea,
  alongCenter?: number,
): ScreenRect {
  const half = LINE_LENGTH / 2;
  /** 沿边方向的起始坐标：期望中心 → 左上角，再夹进工作区 */
  const alongStart = (origin: number, extent: number): number => {
    const want = alongCenter == null ? origin + extent / 2 : alongCenter;
    const raw = Math.round(want - half);
    return Math.min(Math.max(raw, origin), Math.max(origin, origin + extent - LINE_LENGTH));
  };

  switch (edge) {
    case 'top':
      return {
        x: alongStart(wa.x, wa.width),
        y: wa.y + LINE_INSET,
        width: LINE_LENGTH,
        height: LINE_HIT_THICK,
      };
    case 'bottom':
      return {
        x: alongStart(wa.x, wa.width),
        y: wa.y + wa.height - LINE_INSET - LINE_HIT_THICK,
        width: LINE_LENGTH,
        height: LINE_HIT_THICK,
      };
    case 'left':
      return {
        x: wa.x + LINE_INSET,
        y: alongStart(wa.y, wa.height),
        width: LINE_HIT_THICK,
        height: LINE_LENGTH,
      };
    case 'right':
      return {
        x: wa.x + wa.width - LINE_INSET - LINE_HIT_THICK,
        y: alongStart(wa.y, wa.height),
        width: LINE_HIT_THICK,
        height: LINE_LENGTH,
      };
  }
}

/**
 * 视觉细条在屏幕上的矩形（8 DIP 厚，贴住热区窗口的外沿那一侧）。
 * 渲染层用不着画坐标（CSS 按 data-edge 落位），但测试与主进程要用它断言不变量。
 */
export function computeLineVisualRect(
  edge: DockEdge,
  wa: WorkArea,
  alongCenter?: number,
): ScreenRect {
  const win = computeLineWindowRect(edge, wa, alongCenter);
  switch (edge) {
    case 'top':
      return { x: win.x, y: wa.y + LINE_INSET, width: LINE_LENGTH, height: LINE_THICK };
    case 'bottom':
      return {
        x: win.x,
        y: wa.y + wa.height - LINE_INSET - LINE_THICK,
        width: LINE_LENGTH,
        height: LINE_THICK,
      };
    case 'left':
      return { x: wa.x + LINE_INSET, y: win.y, width: LINE_THICK, height: LINE_LENGTH };
    case 'right':
      return {
        x: wa.x + wa.width - LINE_INSET - LINE_THICK,
        y: win.y,
        width: LINE_THICK,
        height: LINE_LENGTH,
      };
  }
}

/**
 * 解除停靠后，**球**该出现在哪。
 *
 * 口径（V1.8.7）：同显示器、同侧附近、且球**完整**落在工作区内。
 * 不要求回到停靠前的锚点 —— 用户拖走再拖回来的期待是「回到这一侧」，
 * 而不是「回到我上次摆它的那个像素」。
 *
 * @param edge 停靠边（null 表示本来就没停靠，退化成原地摆放）
 * @param line 细线热区窗口当前所在位置（用来对齐同侧的那一轴）
 * @param size 球的边长
 */
export function computeRestoreBallRect(
  edge: DockEdge | null,
  line: { x: number; y: number },
  size: number,
  wa: WorkArea,
): { x: number; y: number } {
  const minX = wa.x;
  const maxX = Math.max(wa.x, wa.x + wa.width - size);
  const minY = wa.y;
  const maxY = Math.max(wa.y, wa.y + wa.height - size);

  if (!edge) {
    return {
      x: clamp(Math.round(line.x), minX, maxX),
      y: clamp(Math.round(line.y), minY, maxY),
    };
  }

  // 沿「切边」那一轴保持细线位置（细线是横的就保持 x，是竖的就保持 y）；
  // 沿「法线」那一轴贴到该侧的视觉外沿处。
  const lineCenterX = line.x + LINE_LENGTH / 2;
  const lineCenterY = line.y + LINE_LENGTH / 2;
  const alongX = clamp(Math.round(lineCenterX - size / 2), minX, maxX);
  const alongY = clamp(Math.round(lineCenterY - size / 2), minY, maxY);

  switch (edge) {
    case 'top':
      return { x: alongX, y: wa.y + LINE_INSET };
    case 'bottom':
      return { x: alongX, y: wa.y + wa.height - LINE_INSET - size };
    case 'left':
      return { x: wa.x + LINE_INSET, y: alongY };
    case 'right':
      return { x: wa.x + wa.width - LINE_INSET - size, y: alongY };
  }
}

/**
 * 判断一个值是否是合法的停靠边。
 *
 * 为什么需要：`app-state` 是磁盘上的 JSON，可能被手改、被降级版本写坏、
 * 被中断的写入截断。`computeLineWindowRect(非法边)` 返回 undefined，
 * 调用方紧接着读 `.width` 就抛 TypeError —— 而那个调用点在 `createBall()` 里，
 * 于是**启动后没有球，且无法自救**（只能去删配置文件）。
 * 与其相信磁盘，不如在用之前问一句「这是不是四个边之一」。
 */
export function isEdge(value: unknown): value is DockEdge {
  return value === 'top' || value === 'bottom' || value === 'left' || value === 'right';
}

/* =============================================================
 * V1.10 拖动几何（触摸专项 touch-v2 的唯一真源）
 *
 * 为什么拖动的数学也必须抽成纯函数：
 * 用户报的是「拖动随机瞬移 / 松手回弹 / 收边拖不回来」—— 这三条**都不是**
 * 「参数没调好」，而是位置计算里混进了非增量项（速度预测、回写基准、双写入者）。
 * 把「阈值 / 阻尼 / 夹取 / 吸附边」写成无状态的纯函数之后，每条规则都可以
 * 用合成输入逐条钉死（tests/ball-geometry.test.mjs），不必每次都上真机猜。
 *
 * 本节的铁律（改动前先读）：
 * 1. **纯增量**：位置只由 `origin + (current − originScreen)` 得出，无速度、无惯性、无 lerp。
 *    低采样率（触摸常见 60–90Hz，Win 触摸偶发掉帧到 30Hz）下任何预测都必然过冲，
 *    松手那一下的「回弹」就是预测项在被清空时把球拽回去。
 * 2. **夹取用目标屏**：`WorkArea` 由调用方按**目标点所在显示器**传入，
 *    不许拿主屏口径顶替（多屏下那是「拖到副屏又弹回主屏」的根因）。
 * 3. **常量集中在这里**：渲染层与探针读同一份，避免两边各写一个 8 和 24。
 * ============================================================= */

/** 触摸/笔的拖动阈值（DIP）：手指比鼠标抖，阈值要大一些，否则轻点就变成拖动 */
export const DRAG_THRESHOLD_TOUCH_PX = 8;
/** 鼠标的拖动阈值（DIP） */
export const DRAG_THRESHOLD_MOUSE_PX = 4;
/**
 * Vbeta 一体机：大屏触控的拖动阈值（DIP）。
 *
 * 4K 一体机在 150%/200% 缩放下，指腹落点抖动按 DIP 算更大，
 * 8 DIP 会让「想点一下」变成「拖了一下」——老师在课上点球却弹出拖动浮起态。
 * 只在大屏 + 触摸时启用，鼠标和笔记本触摸屏仍用原阈值。
 */
export const DRAG_THRESHOLD_TOUCH_LARGE_PX = 12;
/** 判定「大屏」的工作区宽度门槛（DIP）：1920 及以上视为一体机/交互大屏 */
export const LARGE_SCREEN_MIN_WIDTH_DIP = 1920;

/* —— Vbeta 一体机：掌触抑制 —— */
/** 接触椭圆长边超过这个尺寸（DIP）即视为掌/指根误触，不再当成手指 */
export const PALM_CONTACT_MIN_PX = 36;
/** 接触阈值同时随球尺寸放大：球越大，正常手指的接触面积也允许更大 */
export const PALM_CONTACT_RATIO = 0.42;
/** 判定为掌触后，这段时间内连补发的 click 一并吃掉（ms） */
export const PALM_SUPPRESS_MS = 700;
/** rAF 超过这么久还没回调（低帧率 / 后台节流）就用定时器兜底写一次（ms） */
export const FLUSH_FALLBACK_MS = 40;
/** 松手提交后的写入锁（ms）：这段时间内渲染层任何「位置回写」一律丢弃，防止松手回弹 */
export const WRITE_LOCK_MS = 300;
/** 吸附延迟（ms）：松手后等这么久再吸，避免「松手瞬间跳一下」 */
export const SNAP_DELAY_MS = 120;
/** 吸附进入阈值（DIP） */
export const SNAP_ENTER_PX = 24;
/** 已在该边上时的脱离阈值（DIP）—— 迟滞，防止边界上 1px 抖动反复吸/脱 */
export const SNAP_LEAVE_PX = 40;
/** 边缘阻尼区（DIP）：距工作区边缘这么近时，朝边的位移开始被压 */
export const EDGE_DAMP_ZONE_PX = 60;
/** 阻尼系数：进入阻尼区后朝边位移只剩 55% */
export const EDGE_DAMP_FACTOR = 0.55;
/** 硬停距离（DIP）：距边不足这么多时，朝边的位移被完全吃掉（手指继续推也不动） */
export const EDGE_HARD_STOP_PX = 12;
/** 长按判定（ms）：按下超过这么久且几乎没动 = 长按，不触发点击 */
export const LONG_PRESS_MS = 600;
/** 长按判定允许的位移（DIP） */
export const LONG_PRESS_SLOP_PX = 8;

/** 点（屏幕坐标，DIP） */
export interface Point {
  x: number;
  y: number;
}

/** 位移向量（DIP） */
export interface Delta {
  x: number;
  y: number;
}

/**
 * 本次手势的拖动阈值。
 *
 * 为什么按 `pointerType` 分：鼠标有 1px 精度的实时反馈，4 DIP 就够；
 * 手指的落点本身有 8–10 DIP 的抖动（指腹接触面积 + 触摸屏报告精度），
 * 用 4 会让「想点一下」变成「拖了一下」。笔介于两者之间，按触摸处理。
 */
export function dragThreshold(pointerType: string, largeScreenTouch = false): number {
  if (pointerType === 'mouse') return DRAG_THRESHOLD_MOUSE_PX;
  return largeScreenTouch ? DRAG_THRESHOLD_TOUCH_LARGE_PX : DRAG_THRESHOLD_TOUCH_PX;
}

/**
 * 当前这块屏 + 这类指针，要不要按「大屏触控」放宽阈值。
 * 用工作区宽度（DIP）而不是物理分辨率：主进程 workArea 与渲染层 screenX 都是 DIP，
 * 只有同一套单位才能避免 150%/200% 缩放下的误判。
 */
export function isLargeScreenTouch(workAreaWidthDip: number, pointerType: string): boolean {
  return pointerType !== 'mouse' && Number.isFinite(workAreaWidthDip) &&
    workAreaWidthDip >= LARGE_SCREEN_MIN_WIDTH_DIP;
}

/**
 * 这次 pointerdown 是不是「掌 / 指根压到了球上」。
 *
 * 一体机大屏上老师讲课时手掌常贴到屏幕边缘，报出来的 touch 接触椭圆
 * 比指尖大一个数量级；不拦会误触发点球（弹出实验台）或拖走悬浮球。
 *
 * 两个保险：
 * - 只拦 `touch`。笔尖接触天然很小，鼠标 width/height 恒为 1；
 * - 驱动常把「尺寸未知」报成 1×1，这种情况一律放行，绝不误杀正常点击。
 */
export function isPalmTouch(
  pointerType: string,
  width: number,
  height: number,
  ballSize: number,
): boolean {
  if (pointerType !== 'touch') return false;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
  if (width <= 1 || height <= 1) return false; // 尺寸未知
  const contact = Math.max(width, height);
  const limit = Math.max(PALM_CONTACT_MIN_PX, (Number.isFinite(ballSize) ? ballSize : 0) * PALM_CONTACT_RATIO);
  return contact >= limit;
}

/** 位移是否已越过拖动阈值（`distance` 是当前的欧氏距离，DIP） */
export function shouldBeginDrag(distance: number, pointerType: string, threshold?: number): boolean {
  if (!Number.isFinite(distance)) return false;
  return distance >= (threshold ?? dragThreshold(pointerType));
}

/**
 * 目标点是否落在某块工作区内（含边界）。
 *
 * 用途：多屏时判断「这次的落点还在当前屏内吗」。出界即说明手指可能已经拖到
 * 隔壁屏去了 —— 此时必须把夹取交给主进程（它才有 `getDisplayNearestPoint`），
 * 用当前屏的工作区硬夹会把球按在旧屏边上（「拖到副屏又弹回来」）。
 */
export function isInsideWorkArea(p: Point, wa: WorkArea, pad = 0): boolean {
  return (
    p.x >= wa.x - pad &&
    p.x <= wa.x + wa.width + pad &&
    p.y >= wa.y - pad &&
    p.y <= wa.y + wa.height + pad
  );
}

/**
 * 把点夹进工作区，保证 `size × size` 的方块**完整可见**（取整到 DIP）。
 * 工作区比球还小时退化为左上角对齐（不返回越界值）。
 */
export function clampToWorkArea(p: Point, size: number, wa: WorkArea): Point {
  const maxX = Math.max(wa.x, wa.x + wa.width - size);
  const maxY = Math.max(wa.y, wa.y + wa.height - size);
  return {
    x: clamp(Math.round(p.x), wa.x, maxX),
    y: clamp(Math.round(p.y), wa.y, maxY),
  };
}

/**
 * 按**目标屏**夹取：点在当前屏内 → 夹完整可见；点已在屏外 → 原样返回，
 * 交给主进程用 `getDisplayNearestPoint(target).workArea` 夹（这才是多屏正确的做法）。
 *
 * 为什么需要这个分支：渲染层拿不到别的显示器的工作区（preload 没暴露屏幕枚举），
 * 硬用当前屏的 workArea 夹会把「拖向副屏」在边界处按死，用户看到的就是
 * 「拖到副屏，球弹回主屏边」。出界即放行，是这里唯一不撒谎的做法。
 */
export function clampToTargetDisplay(p: Point, size: number, wa: WorkArea): Point {
  if (!isInsideWorkArea(p, wa)) return { x: Math.round(p.x), y: Math.round(p.y) };
  return clampToWorkArea(p, size, wa);
}

/**
 * 单轴「朝边」阻尼。
 *
 * @param distance 本次想朝该边走的距离（≥0）
 * @param gap      球当前距该边的余量（≥0）
 *
 * 规则：
 * - 离边比阻尼区远 → 1:1（**绝不改变正常拖动的跟随精度**）；
 * - 进入阻尼区 → 区内那一段位移按 `EDGE_DAMP_FACTOR` 缩；
 * - 距边不足 `EDGE_HARD_STOP_PX` → 完全吃掉（手感上「到头了」，但球不动就不会过冲）。
 */
function dampAxisTowardEdge(distance: number, gap: number): number {
  if (!(distance > 0)) return 0;
  if (!Number.isFinite(gap)) return distance;
  if (gap <= EDGE_HARD_STOP_PX) return 0;
  /** 阻尼区外还剩下多少可以 1:1 走的距离（球已经贴得比区还近时为 0） */
  const free = Math.max(0, gap - EDGE_DAMP_ZONE_PX);
  if (distance <= free) return distance; // 这一步还没进阻尼区：严格 1:1
  const damped = free + (distance - free) * EDGE_DAMP_FACTOR;
  // 硬停：任何情况下都不允许把球推到「距边不足 EDGE_HARD_STOP_PX」
  return Math.min(damped, gap - EDGE_HARD_STOP_PX);
}

/**
 * 对整个位移向量做边缘阻尼（**只压「朝边」那一半，离开边永远 1:1**）。
 *
 * 为什么只压朝边：用户投诉过「收边拖不回来」。若离开边也被压，
 * 球贴到边上就再也拖不出来了 —— 那是最难受的一种「拖不动」。
 *
 * @param delta  相对按下点的累计位移
 * @param origin 按下时的球位（固定基准，**不要在拖动过程中更新**）
 * @param size   球的边长
 * @param wa     目标屏工作区
 */
export function dampDragDelta(delta: Delta, origin: Point, size: number, wa: WorkArea): Delta {
  const gapRight = wa.x + wa.width - (origin.x + size);
  const gapLeft = origin.x - wa.x;
  const gapBottom = wa.y + wa.height - (origin.y + size);
  const gapTop = origin.y - wa.y;
  const x = delta.x >= 0 ? dampAxisTowardEdge(delta.x, gapRight) : -dampAxisTowardEdge(-delta.x, gapLeft);
  const y = delta.y >= 0 ? dampAxisTowardEdge(delta.y, gapBottom) : -dampAxisTowardEdge(-delta.y, gapTop);
  return { x, y };
}

/**
 * 本次帧要写给窗口的球位：`origin + (可选的边缘阻尼) + 按目标屏夹取`。
 *
 * **纯增量**：同一组入参永远得到同一个结果，与历史帧无关 —— 没有速度项、
 * 没有「上一帧位置」参与运算，因此低采样率下不会过冲、松手不会回弹。
 *
 * @param damp 是否启用边缘阻尼，**默认关闭**（原因见下）
 *
 * ## 为什么默认关闭阻尼（实测结论，不是口味问题）
 *
 * 合成探针 `scripts/probe-touch-v2.cjs` 实测：`EDGE_DAMP_FACTOR=0.55` +
 * `EDGE_HARD_STOP=12` 时，手指从屏幕中间一路拖到**物理左边缘**（指针到 x=8），
 * 球只走到 x=31 —— 距边 31 > `SNAP_ENTER_PX`(24)，**永远吸不上**。
 * 触摸屏上手指不可能越过物理边缘继续推，于是「贴边」这个核心交互直接失效。
 * 阻尼用在鼠标上像手感，用在手指上是缺陷。
 *
 * 保留实现是为了将来做「越界回弹」（指针拖出屏幕后那一段），届时按需打开。
 */
export function computeDragTarget(
  origin: Point,
  delta: Delta,
  size: number,
  wa: WorkArea,
  damp = false,
): Point {
  const d = damp ? dampDragDelta(delta, origin, size, wa) : delta;
  return clampToTargetDisplay({ x: origin.x + d.x, y: origin.y + d.y }, size, wa);
}

/**
 * 松手后的吸附边（带迟滞）。
 *
 * @param pos      松手时的球位（已夹取）
 * @param fromEdge 本次拖动开始时贴的是哪条边（null = 本来是球态）
 * @param enabled  设置里的「贴边收细线」是否开启
 *
 * 迟滞口径：进入用 `SNAP_ENTER_PX`(24)、已在同一条边上则脱离要用 `SNAP_LEAVE_PX`(40)。
 * 单一阈值在边界上来回 1px 就会「吸住 → 松开 → 吸住」，球在松手瞬间闪一下。
 */
export function pickDockEdge(
  pos: Point,
  size: number,
  wa: WorkArea,
  fromEdge: DockEdge | null,
  enabled = true,
): DockEdge | null {
  if (!enabled) return null;
  const near = (e: DockEdge): number => (fromEdge === e ? SNAP_LEAVE_PX : SNAP_ENTER_PX);
  if (pos.x - wa.x <= near('left')) return 'left';
  if (wa.x + wa.width - (pos.x + size) <= near('right')) return 'right';
  if (pos.y - wa.y <= near('top')) return 'top';
  if (wa.y + wa.height - (pos.y + size) <= near('bottom')) return 'bottom';
  return null;
}

/**
 * 写入锁是否生效（`now < lockedUntil`）。
 *
 * 为什么要有锁：`pointerup` 提交位置之后，之前排队的 rAF 回调 / 迟到的 IPC 回话 /
 * 任何 store→bounds 的 effect 都还可能再写一次**旧位置**。那一次写就是用户看到的
 * 「松手回弹」。锁窗口内一律丢弃，代价是 300ms 内不接受外部几何回写（可接受：
 * 松手后本来就只有主进程的落定广播，而那是读取、不是写入）。
 */
export function isWriteLocked(now: number, lockedUntil: number): boolean {
  return now < lockedUntil;
}

/**
 * 松手时这一下算不算长按（长按不触发点击，也不弹菜单）。
 *
 * @param durationMs 按下到抬起的时长
 * @param distance   按下到抬起的位移（DIP）
 * @param moved      拖动阈值是否已被越过（越过就一定不是长按）
 */
export function isLongPress(durationMs: number, distance: number, moved: boolean): boolean {
  if (moved) return false;
  if (!Number.isFinite(durationMs) || !Number.isFinite(distance)) return false;
  return durationMs >= LONG_PRESS_MS && distance < LONG_PRESS_SLOP_PX;
}
