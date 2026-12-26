/**
 * diagram-interaction.ts（V1.0.1 图解交互）：
 * DiagramPanel 里四类「老师手上真的会做的动作」的纯逻辑层 —— 关键帧切换 / 拆件 / 图层聚焦 /
 * 缩放平移。抽出来的理由和 features 下的 logic.ts 一样：这些判定以前只能靠真机上手试
 * （滚轮缩放锚点跑偏、拆件把部件自带 transform 冲掉、图层回不去），一旦抽成
 * 「DOM 进、DOM 出」的纯函数，就能用最小 stub 逐条钉死。
 *
 * 依赖约定（决定了可测性）：只用到 querySelectorAll / getAttribute / style.setProperty
 * 这三个 DOM 能力，不碰布局、不碰事件、不读 getBoundingClientRect ——
 * 所以测试可以用手写的最小假元素，不需要 jsdom。
 *
 * 与 data-step 的关系：step 是「累积点亮」（序号 <= 当前步都显示），frame 是「互斥切换」
 * （同一时刻只显示一帧）。两者语义冲突，调用方（DiagramPanel）在检测到 data-frame 时
 * 必须完全不碰 data-step。
 */

/** 缩放状态：translate 在前、scale 在后，配合 `transform-origin: 0 0` 才有锚点缩放的直线数学 */
export interface ZoomState {
  scale: number;
  tx: number;
  ty: number;
}

export const MIN_SCALE = 1;
export const MAX_SCALE = 4;

/**
 * 滚轮灵敏度：一档标准滚轮（deltaY = ±100）约 16% 缩放。
 * 用指数映射而不是「每格乘 1.1」，是因为触控板的 deltaY 是连续小值，
 * 离散档位会让触控板缩放一顿一顿的。
 */
const ZOOM_SENSITIVITY = 0.0015;

/** 帧 / 图层切换的统一过渡（与 applyStepVisibility 保持一致，讲台上不跳变） */
const FADE = 'opacity 240ms var(--ease, ease)';
/** 图层聚焦时未选中层的压暗程度：还能看见位置关系，但视觉重心明确落在选中层 */
const LAYER_DIM = '0.15';

/** 元素 + 内联样式（SVGElement / HTMLElement 都有 style，但 Element 没有，故收窄一次） */
type StyledNode = Element & { style: { setProperty(name: string, value: string): void } };

/** 统一把 querySelectorAll 结果转成数组（NodeList 在新旧环境下 forEach 行为不一致） */
function select(root: ParentNode, selector: string): StyledNode[] {
  return Array.from(root.querySelectorAll(selector)) as StyledNode[];
}

/**
 * 扫 `<g data-frame="k">` 的关键帧序号集合（升序、去重）。
 * 与 svgStepValues 同口径：只认正数，小数四舍五入。
 */
export function collectFrames(root: ParentNode): number[] {
  const found = new Set<number>();
  for (const node of select(root, '[data-frame]')) {
    const n = Number(node.getAttribute('data-frame'));
    if (Number.isFinite(n) && n > 0) found.add(Math.round(n));
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * 互斥显示某一帧：当前帧 opacity 1，其余帧 0（帧外的共用图形不受影响）。
 * `current` 不在帧集合里时全部隐藏 —— 宁可空白也不要把两帧叠在一起讲错。
 */
export function applyFrameVisibility(root: ParentNode, current: number): void {
  const want = Math.round(current);
  for (const node of select(root, '[data-frame]')) {
    const value = Number(node.getAttribute('data-frame'));
    const visible = Number.isFinite(value) && Math.round(value) === want;
    node.style.setProperty('opacity', visible ? '1' : '0');
    node.style.setProperty('transition', FADE);
  }
}

/**
 * 扫 `<g data-layer="id" data-label="显示名">`：按文档顺序收集图层，同 id 只留第一次出现。
 * 没有 data-label 时用 id 兜底（总比 chips 上空着强）。
 */
export function collectLayers(root: ParentNode): Array<{ id: string; label: string }> {
  const seen = new Set<string>();
  const out: Array<{ id: string; label: string }> = [];
  for (const node of select(root, '[data-layer]')) {
    const id = (node.getAttribute('data-layer') ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = (node.getAttribute('data-label') ?? '').trim() || id;
    out.push({ id, label });
  }
  return out;
}

/**
 * 图层聚焦：选中层 opacity 1、其余压到 0.15；`activeId = null` 表示恢复全部（都回 1）。
 * 传一个不存在的 id 等价于「全部压暗」——调用方只传 collectLayers 里的 id，不会走到这里。
 */
export function applyLayerFocus(root: ParentNode, activeId: string | null): void {
  for (const node of select(root, '[data-layer]')) {
    const id = (node.getAttribute('data-layer') ?? '').trim();
    const visible = activeId === null || id === activeId;
    node.style.setProperty('opacity', visible ? '1' : LAYER_DIM);
    node.style.setProperty('transition', FADE);
  }
}

/** 解析 `data-explode="40,-30"`：支持逗号或空格分隔，非法值返回 null（该部件不参与拆分） */
function parseExplode(value: string | null): { dx: number; dy: number } | null {
  if (!value) return null;
  const parts = value.trim().split(/[\s,]+/).map(Number);
  if (parts.length < 2) return null;
  const [dx, dy] = parts;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  return { dx, dy };
}

/**
 * 拆件 / 合起：给每个 `[data-part][data-explode]` 设 CSS `translate`。
 *
 * 为什么必须是 `translate` 而不是 `transform`：部件自己常常带着 `transform="rotate() translate()"`
 * （立体图的斜二测面就是），写 `transform` 会把模型画的变换整个覆盖掉 ——
 * 拆开的瞬间零件会跳到错误位置。`translate` 是独立属性，与 `transform` 叠加，
 * 只加位移、不动原图。合起时显式写回 0（把内联值清成 '' 会让过渡失效）。
 */
export function applyPartExplode(root: ParentNode, exploded: boolean): void {
  for (const node of select(root, '[data-part][data-explode]')) {
    const offset = parseExplode(node.getAttribute('data-explode'));
    const shift = exploded && offset ? `${offset.dx}px ${offset.dy}px` : '0px 0px';
    node.style.setProperty('translate', shift);
  }
}

/** 缩放倍率夹到 [1, 4]；NaN 回落到 1，±Infinity 落到对应的边界 */
export function clampScale(scale: number): number {
  if (Number.isNaN(scale)) return MIN_SCALE;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/**
 * 以鼠标位置为锚点缩放：**锚点下的内容坐标在缩放前后保持不变**。
 *
 * 推导（transform-origin: 0 0，屏幕坐标 = t + s · p）：
 *   p = (a − t) / s              锚点处的「内容坐标系」位置
 *   t' = a − s' · p              缩放后仍要让 p 落在同一屏幕坐标 a
 *      = a − (a − t) · s'/s
 *
 * 若以容器中心为锚点，放大后目标会从指针下跑掉 —— 老师看到的就是「越滚越对不上」。
 * scale 触底（<= 1）时平移必须归零：1× 就是「适配」，带着残余位移的适配是错的状态。
 */
export function zoomAt(
  prev: ZoomState,
  deltaY: number,
  anchor: { x: number; y: number },
): ZoomState {
  const base = clampScale(prev.scale);
  const dy = Number.isFinite(deltaY) ? deltaY : 0;
  const next = clampScale(base * Math.exp(-dy * ZOOM_SENSITIVITY));
  if (next <= MIN_SCALE) return { scale: MIN_SCALE, tx: 0, ty: 0 };
  const ratio = next / base;
  return {
    scale: next,
    tx: anchor.x - (anchor.x - prev.tx) * ratio,
    ty: anchor.y - (anchor.y - prev.ty) * ratio,
  };
}
