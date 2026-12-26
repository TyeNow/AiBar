/**
 * DiagramPanel.tsx（V1.8.4 主动模式·理科演示浮层 → V1.8.5 观感打磨 → V1.0.1 图解交互）：
 * 球在理科主动态点击后收到 'aibar:diagram:ready'，展开一张浮层卡片。
 *
 * 与 V1.5 的区别：主进程现在给的是「可演示的 SVG」而不是静态图 / 一段文字答案，
 * 所以这里必须能四件事：
 *  1) 把 .svg 资产还原成 SVG 源码并内联渲染（只有内联，SMIL 动画与 CSS 交互才跑得起来，
 *     <img> 里虽然能播 SMIL，但拿不到「按步点亮」的控制权）；
 *  2) 提供播放控制：SMIL 动画 → 暂停 / 继续 / 重播 + 进度条；data-step 分步 → 上一步 / 下一步 +
 *     分段进度 + 自动播放；静态 SVG → 重新生成；
 *  3) V1.0.1 起模型还能给这张图「装控件」（规则见 src/main/diagram-prompt.ts）：
 *     data-frame 动点关键帧（互斥切换）、data-part 拆件、data-layer 图层聚焦；
 *     舞台本身支持滚轮锚点缩放 1×~4× / 拖动平移 / 双击复位（纯逻辑在 diagram-interaction.ts）。
 *     注意 frame 与 step 语义冲突：有 data-frame 时**完全不走**分步逻辑；
 *  4) 兜底不白屏：读不到、或内容不是合法 SVG 时给明确的降级提示，
 *     并且绝不把「模型原文」翻出来当图解展示（那可能就是被禁止的答案）。
 *
 * 三态（生成中 / 生成失败 / 无可用模型）统一用 V1.8.5 的规范状态令牌
 * （--status-loading / --status-danger / --status-warn / --status-off）着色，与全应用状态卡一致。
 *
 * 挂载时经 set-ball-size 临时放大球窗，卸载时恢复用户设定的球尺寸；无图（纯文字 / 失败）场景
 * 同样在此渲染（V1.8.5 起统一收进同一张浮层卡片，不再走 sticky 便签）。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { SubjectKey } from '../../shared/types';
import { sanitizeSvg, hasSvgAnimation, parseStepValue, svgStepValues } from '../../shared/diagram-svg';
import {
  applyFrameVisibility,
  applyLayerFocus,
  applyPartExplode,
  collectFrames,
  collectLayers,
  zoomAt,
  type ZoomState,
} from './diagram-interaction';
import { IconClose } from './Icons';
import './DiagramPanel.css';

export interface DiagramPayload {
  subject: SubjectKey;
  text: string;
  imagePath?: string;
}

const SUBJECT_NAMES: Record<SubjectKey, string> = {
  chinese: '语文',
  math: '数学',
  english: '英语',
  physics: '物理',
  chemistry: '化学',
  biology: '生物',
  politics: '政治',
  history: '历史',
  geography: '地理',
};

/** 图解浮层展开尺寸：要容得下控制条 + 一张完整的演示图，比 V1.5 的纯图版略高一点 */
const EXPAND_SIZE = 420;

/** 分步自动播放的步进间隔（含每组自带过渡，讲台上不跳变） */
const STEP_AUTOPLAY_MS = 2600;

/** 「适配」= 1× 且无位移（V1.0.1 起取代两档放大；平移只在放大后才有意义） */
const VIEW_FIT: ZoomState = Object.freeze({ scale: 1, tx: 0, ty: 0 });

const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties;

/** 资产加载状态：idle 会因「无图」直接进入 ready，避免空 loading 卡死 */
type LoadState = 'idle' | 'loading' | 'ready' | 'error';
/** 读出来的资产形态：svg=内联播放，image=静态图（文生图兜底产物），fallback=降级提示 */
type AssetKind = 'svg' | 'image' | 'fallback' | null;

/**
 * 把 attachments.dataUrl 的返回值还原成 SVG 源码；不是 SVG（栅格图）时返回 null。
 *
 * 主进程 readFileDataUrl 是按扩展名拼 mime 的，.svg 会得到 `data:image/svg;base64,…`
 * （也可能被别处改成 `image/svg+xml`），所以这里两种前缀都认，并同时支持 base64 与 percent 两种编码。
 */
function decodeSvgSource(dataUrl: string, imagePath: string): string | null {
  const looksSvg = /\.svg($|\?|#)/i.test(imagePath) || /^data:image\/svg/i.test(dataUrl);
  if (!looksSvg) return null;

  const b64 = /^data:[^,]*;base64,([\s\S]+)$/i.exec(dataUrl);
  if (b64) {
    try {
      return base64ToUtf8(b64[1] ?? '');
    } catch {
      return null;
    }
  }
  const plain = /^data:[^,]*,([\s\S]+)$/i.exec(dataUrl);
  if (plain) {
    try {
      return decodeURIComponent(plain[1] ?? '');
    } catch {
      return null;
    }
  }
  return null;
}

/** base64 → UTF-8 文本（经由字节数组解码，避免中文标注变成乱码） */
function base64ToUtf8(b64: string): string {
  const bin = window.atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * 按当前步盘点亮分组：序号 <= 当前步的显示，其余隐藏（自带过渡，讲台上不跳变）。
 *
 * fix22：步号解析改用 `parseStepValue`（与 `svgStepValues` 同一份实现）。
 * 旧实现用 `Number(属性)` 直接比较，于是：
 *  - `data-step="0"` → 0 ≤ 当前步 → **永远可见**（本该属于第 0 步的分组不该常亮）；
 *  - `data-step="1.5"` → 小数与整数步号比较 → **永远点不亮**（那组内容死活不出现）。
 * 现在无合法步号的节点按「不属于任何一步」处理：不点亮也不隐藏，保持原样。
 */
function applyStepVisibility(root: SVGSVGElement, current: number): void {
  const nodes = root.querySelectorAll<SVGGraphicsElement>('[data-step]');
  for (const node of Array.from(nodes)) {
    const value = parseStepValue(node.getAttribute('data-step'));
    if (value == null) continue;
    const visible = value <= current;
    node.style.setProperty('opacity', visible ? '1' : '0');
    node.style.setProperty('transition', 'opacity 240ms var(--ease, ease)');
  }
}

/** 读某一帧的中文标签（data-frame-label）；没有就返回空串，由界面用「第 k/N 帧」兜底 */
function readFrameLabel(root: ParentNode | null | undefined, value: number): string {
  if (!root) return '';
  return (root.querySelector(`[data-frame="${value}"]`)?.getAttribute('data-frame-label') ?? '').trim();
}

/** 解析 SMIL 时间值：支持 "2s" / "500ms" / "0s" / 纯数字（秒） */
function parseSvgTime(value: string | null): number | null {
  if (!value) return null;
  const m = /^([0-9]+(?:\.[0-9]+)?)\s*(ms|s)?$/.exec(value.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return m[2] === 'ms' ? n / 1000 : n;
}

/**
 * 估算 SVG 中 SMIL 动画的总时长（秒）：取所有 <animate*> 的 begin + dur × repeatCount 的最大值。
 * 出现 repeatCount="indefinite" 或缺少 dur 的动画时返回 null（无法给出确定的进度终点，交给界面做不确定态）。
 * 这是「进度条」的数据来源，best-effort：绝大多数课堂演示动画是定长定格或定长循环，能拿到可信终点。
 */
function estimateSvgDuration(svgEl: SVGSVGElement): number | null {
  const anims = svgEl.querySelectorAll('animate, animateTransform, animateMotion');
  if (anims.length === 0) return null;
  let max = 0;
  let indefinite = false;
  anims.forEach((node) => {
    const begin = parseSvgTime(node.getAttribute('begin')) ?? 0;
    const dur = parseSvgTime(node.getAttribute('dur'));
    const rep = node.getAttribute('repeatCount');
    if (rep === 'indefinite') {
      indefinite = true;
      return;
    }
    if (dur === null) return;
    const repCount = rep ? Number.parseFloat(rep) : 1;
    const end = begin + dur * (Number.isFinite(repCount) ? repCount : 1);
    if (end > max) max = end;
  });
  if (indefinite) return null;
  return max > 0 ? max : null;
}

export function DiagramPanel(props: {
  subject: SubjectKey;
  text: string;
  imagePath?: string;
  restoreBallSize: number;
  onClose: () => void;
}): ReactNode {
  const { subject, text, imagePath, onClose } = props;
  const restoreRef = useRef(props.restoreBallSize);
  restoreRef.current = props.restoreBallSize;

  const [loadState, setLoadState] = useState<LoadState>(imagePath ? 'loading' : 'ready');
  const [kind, setKind] = useState<AssetKind>(null);
  const [svgMarkup, setSvgMarkup] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [failReason, setFailReason] = useState('');
  const [stepValues, setStepValues] = useState<number[]>([]);
  const [stepIndex, setStepIndex] = useState(1);
  const [paused, setPaused] = useState(false);
  /** V1.0.1：动点关键帧（data-frame）。非空即代表「这张图是帧演示」，分步逻辑整体让位 */
  const [frames, setFrames] = useState<number[]>([]);
  const [frameIndex, setFrameIndex] = useState(1);
  const [frameLabel, setFrameLabel] = useState('');
  /** V1.0.1：图层（data-layer）chips + 当前聚焦层。null = 全部显示 */
  const [layers, setLayers] = useState<Array<{ id: string; label: string }>>([]);
  const [activeLayer, setActiveLayer] = useState<string | null>(null);
  /** V1.0.1：拆件（data-part）状态；hasParts 决定「拆分 / 合起」按钮是否出现 */
  const [hasParts, setHasParts] = useState(false);
  const [exploded, setExploded] = useState(false);
  /** V1.0.1：自由缩放平移。transform-origin: 0 0，屏幕坐标 = t + s · p */
  const [view, setView] = useState<ZoomState>(VIEW_FIT);
  const [dragging, setDragging] = useState(false);
  const [autoPlay, setAutoPlay] = useState(false);
  const [progress, setProgress] = useState(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  /** 舞台外框（缩放锚点与拖动的坐标系原点都取它） */
  const viewportRef = useRef<HTMLDivElement | null>(null);
  /** 拖动会话：记 pointerId + 上一次指针位置，move 里按增量累加，避免累积误差 */
  const dragRef = useRef<{ id: number; x: number; y: number } | null>(null);

  // 动画总时长（定长动画才有，indefinite 为 null）：进度条按它换算百分比
  const durRef = useRef<number | null>(null);
  // 当前步索引的实时镜像：自动播放定时器里读，避免闭包拿到旧值
  const stepIndexRef = useRef(stepIndex);
  stepIndexRef.current = stepIndex;

  /**
   * 把 V1.0.1 的四组交互状态全部归零（换图 / 重新生成时调用）。
   * 必须定义在「读资产」「重新生成」两个 effect/callback 之前：后者在依赖数组里引用它，
   * 依赖数组是在 render 期求值的，放到后面会踩 TDZ。
   */
  const resetInteraction = useCallback((): void => {
    dragRef.current = null;
    setFrames([]);
    setFrameIndex(1);
    setFrameLabel('');
    setLayers([]);
    setActiveLayer(null);
    setHasParts(false);
    setExploded(false);
    setView(VIEW_FIT);
    setDragging(false);
  }, []);

  // 挂载即放大球窗以容纳浮层卡片；卸载（关闭/切换）恢复用户设定尺寸
  useEffect(() => {
    void window.aibar.window.command({ cmd: 'set-ball-size', size: EXPAND_SIZE });
    return () => {
      void window.aibar.window.command({ cmd: 'set-ball-size', size: restoreRef.current });
    };
  }, []);

  // 读资产：.svg → 还原源码并二次净化后内联；其他 → 按静态图渲染；读失败 → 降级提示
  useEffect(() => {
    if (!imagePath) return undefined;
    let alive = true;
    setLoadState('loading');
    setKind(null);
    setSvgMarkup('');
    setImageUrl('');
    setFailReason('');
    setStepValues([]);
    setStepIndex(1);
    setPaused(false);
    setAutoPlay(false);
    setProgress(0);
    resetInteraction();

    window.aibar.attachments
      .dataUrl(imagePath)
      .then((url) => {
        if (!alive) return;
        const source = decodeSvgSource(url, imagePath);
        if (source && /^<svg[\s>]/i.test(source.trim())) {
          // 渲染前再净化一次：这份内容最终会进 innerHTML，主进程已净过，这里是同名同一套规则的二次确认
          const cleaned = sanitizeSvg(source);
          if (cleaned.ok) {
            setSvgMarkup(cleaned.svg);
            setKind('svg');
            setLoadState('ready');
            return;
          }
          setFailReason(cleaned.reason);
          setKind('fallback');
          setLoadState('error');
          return;
        }
        if (source) {
          setFailReason('返回的内容不是合法 SVG');
          setKind('fallback');
          setLoadState('error');
          return;
        }
        setImageUrl(url);
        setKind('image');
        setLoadState('ready');
      })
      .catch(() => {
        if (!alive) return;
        setFailReason('图解文件读取失败');
        setKind('fallback');
        setLoadState('error');
      });
    return () => {
      alive = false;
    };
  }, [imagePath, resetInteraction]);

  const animated = useMemo(() => (svgMarkup ? hasSvgAnimation(svgMarkup) : false), [svgMarkup]);

  /**
   * SVG 内联完成后初始化「这张图能用什么控件」：
   *  - data-frame → 关键帧互斥切换，**并且完全放弃分步**（两者语义冲突：
   *    帧是同一时刻只显示一帧，步是累积点亮，混用会让老师点了下一步却看到两帧叠着）；
   *  - 没有 data-frame 才走 data-step 分步，只点亮第 1 步；
   *  - data-layer / data-part 只收集状态，真正的显隐由老师点按钮触发。
   * 依赖 svgMarkup 而不是 kind：换一张图但同样是 svg 时也要重跑。
   */
  useEffect(() => {
    if (kind !== 'svg' || !svgMarkup) {
      setStepValues([]);
      setStepIndex(1);
      setFrames([]);
      setFrameIndex(1);
      setFrameLabel('');
      setLayers([]);
      setHasParts(false);
      durRef.current = null;
      return;
    }
    const svg = stageRef.current?.querySelector('svg');
    const frameList = svg ? collectFrames(svg) : [];
    // 有帧就不做分步：stepValues 留空，后续所有分步 UI 与定时器自然不生效
    const values = frameList.length > 0 ? [] : svgStepValues(svgMarkup);

    setFrames(frameList);
    setFrameIndex(1);
    setStepValues(values);
    setStepIndex(1);
    setLayers(svg ? collectLayers(svg) : []);
    setActiveLayer(null);
    setExploded(false);
    setHasParts(svg ? svg.querySelectorAll('[data-part][data-explode]').length > 0 : false);

    if (svg) {
      if (frameList.length > 0) applyFrameVisibility(svg, frameList[0]);
      else if (values.length > 0) applyStepVisibility(svg, values[0]);
    }
    setFrameLabel(frameList.length > 0 ? readFrameLabel(svg, frameList[0]) : '');
    durRef.current = svg ? estimateSvgDuration(svg) : null;
  }, [kind, svgMarkup]);

  const total = stepValues.length;
  const currentStepValue = total > 0 ? stepValues[stepIndex - 1] ?? stepIndex : stepIndex;
  /** 有帧就只走帧控件（stepValues 此时恒为空，这里是双保险） */
  const frameTotal = frames.length;

  /**
   * 切到第 next 帧（1-based）：首帧 = 最小位置、末帧 = 最大位置（模型侧的规定），
   * 所以「到最小 / 到最大」就是 gotoFrame(1) / gotoFrame(frameTotal)。
   */
  const gotoFrame = useCallback(
    (next: number): void => {
      if (frameTotal === 0) return;
      const idx = Math.min(frameTotal, Math.max(1, next));
      setFrameIndex(idx);
      const svg = stageRef.current?.querySelector('svg');
      if (!svg) return;
      const value = frames[idx - 1];
      applyFrameVisibility(svg, value);
      setFrameLabel(readFrameLabel(svg, value));
    },
    [frames, frameTotal],
  );

  /** 点 chip 只看该层；再点同一层恢复全部（省掉一个「显示全部」按钮，控制条已经很挤） */
  const toggleLayer = useCallback(
    (id: string): void => {
      const next = activeLayer === id ? null : id;
      setActiveLayer(next);
      const svg = stageRef.current?.querySelector('svg');
      if (svg) applyLayerFocus(svg, next);
    },
    [activeLayer],
  );

  /** 拆件 / 合起：只改 CSS translate，不动部件自带 transform（见 diagram-interaction 注释） */
  const toggleExplode = useCallback((): void => {
    const next = !exploded;
    setExploded(next);
    const svg = stageRef.current?.querySelector('svg');
    if (svg) applyPartExplode(svg, next);
  }, [exploded]);

  /** 复位 = 回到「适配」：1× 且无位移 */
  const resetView = useCallback((): void => setView(VIEW_FIT), []);

  /**
   * 双击 = 「放大 2×」与「复位」切换。
   *
   * 为什么不是单纯复位：滚轮已改成需要 Ctrl，如果双击也只能复位，
   * 鼠标用户就没有「不用键盘也能放大」的路径了。双击放大 / 再双击还原，
   * 是这个尺寸的看图控件最通行的做法。
   */
  const toggleZoom = useCallback((): void => {
    setView((prev) => (prev.scale > 1 ? VIEW_FIT : { scale: 2, tx: 0, ty: 0 }));
  }, []);

  /**
   * 滚轮缩放：必须用原生监听（passive: false）。
   * React 的 onWheel 在根容器上是 passive 的，preventDefault 无效 —— 悬停图解滚轮会连带滚
   * 整个卡片，越缩越跑偏。锚点取「相对舞台内容框」的坐标（减掉边框，transform-origin 就在那里）。
   */
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || kind !== 'svg') return undefined;
    const onWheel = (e: WheelEvent): void => {
      if (!e.deltaY) return;
      /**
       * 只有按住 Ctrl / ⌘ 才缩放，否则**放行**给外层滚动。
       *
       * 为什么必须门控（真机反馈来的）：卡片本身是可滚动的，老师想往上翻内容时
       * 只要光标停在图解上，滚轮就把图放大了 —— 越翻越跑偏，还以为是卡住了。
       *
       * 为什么用 Ctrl 而不是别的键：**触控板双指捏合在 Chromium 里天然带 ctrlKey**，
       * 所以触控板用户捏合就能缩放，无需知道这个约定；鼠标用户按住 Ctrl 滚轮，
       * 另有双击放大/复位作为零学习成本的备用路径。
       */
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const anchor = { x: e.clientX - rect.left - viewport.clientLeft, y: e.clientY - rect.top - viewport.clientTop };
      setView((prev) => zoomAt(prev, e.deltaY, anchor));
    };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, [kind, svgMarkup]);

  /** 拖动平移：1× 时没有可平移余量，直接不启动（否则「适配」态也会被拖走，违背预期） */
  const onStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || view.scale <= 1) return;
    e.stopPropagation();
    dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 个别环境 pointerId 不可捕获：仍由指针事件驱动，只是移出舞台会断 */
    }
    setDragging(true);
  };

  const onStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    // 按增量累加：直接存「起点 + 总位移」在缩放变化后会有跳变，增量不会
    setView((prev) => (prev.scale <= 1 ? prev : { scale: prev.scale, tx: prev.tx + dx, ty: prev.ty + dy }));
  };

  const onStagePointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* 已自动释放 / 不可释放，忽略 */
    }
    setDragging(false);
  };

  const gotoStep = useCallback(
    (next: number): void => {
      if (total <= 1) return;
      const idx = Math.min(total, Math.max(1, next));
      setStepIndex(idx);
      const svg = stageRef.current?.querySelector('svg');
      if (svg) applyStepVisibility(svg, stepValues[idx - 1] ?? 1);
    },
    [stepValues, total],
  );

  /** 暂停 / 继续：直接操作 SMIL 时钟，比重新挂载 DOM 更稳（也不会丢已跑的时间） */
  const togglePlay = useCallback((): void => {
    const svg = stageRef.current?.querySelector('svg');
    if (!svg) return;
    if (paused) {
      svg.unpauseAnimations();
      setPaused(false);
    } else {
      svg.pauseAnimations();
      setPaused(true);
    }
  }, [paused]);

  /** 重播：时钟归零并恢复播放 */
  const replay = useCallback((): void => {
    const svg = stageRef.current?.querySelector('svg');
    if (!svg) return;
    svg.setCurrentTime(0);
    svg.unpauseAnimations();
    setPaused(false);
    setProgress(0);
  }, []);

  /** 重新生成：复用 request-diagram 通道重跑一轮（球窗在理科主动态才会受理） */
  const regenerate = useCallback((): void => {
    setLoadState('loading');
    setKind(null);
    setSvgMarkup('');
    setImageUrl('');
    setFailReason('');
    setStepValues([]);
    setStepIndex(1);
    setPaused(false);
    setAutoPlay(false);
    setProgress(0);
    resetInteraction();
    void window.aibar.window.command({ cmd: 'request-diagram' });
  }, [resetInteraction]);

  // 动画进度：rAF 抽样 svg.getCurrentTime()，节流到 ~10fps，按 durRef 换算百分比；
  // indefinite 动画拿不到终点，progress 保持 0，由 CSS 走不确定态。
  useEffect(() => {
    if (!animated) {
      setProgress(0);
      return undefined;
    }
    let raf = 0;
    let last = 0;
    const tick = (ts: number): void => {
      if (ts - last >= 90) {
        last = ts;
        const svg = stageRef.current?.querySelector('svg');
        if (svg) {
          const t = svg.getCurrentTime();
          const dur = durRef.current;
          setProgress(dur ? Math.min(1, t / dur) : 0);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [animated, svgMarkup]);

  // 分步自动播放：每 STEP_AUTOPLAY_MS 推进一步，到末步自动停止
  useEffect(() => {
    if (!autoPlay || total <= 1) return undefined;
    const id = window.setInterval(() => {
      const cur = stepIndexRef.current;
      if (cur >= total) {
        setAutoPlay(false);
        return;
      }
      const nxt = cur + 1;
      setStepIndex(nxt);
      const svg = stageRef.current?.querySelector('svg');
      if (svg) applyStepVisibility(svg, stepValues[nxt - 1] ?? nxt);
    }, STEP_AUTOPLAY_MS);
    return () => window.clearInterval(id);
  }, [autoPlay, total, stepValues]);

  const label = animated
    ? '动态演示'
    : frameTotal > 1
      ? '关键帧演示'
      : total > 1
        ? '分步演示'
        : imagePath
          ? '图解'
          : '说明';
  /** 缩放比例文案：1× 叫「适配」比「100%」更贴合老师的理解（就是回到能看全的状态） */
  const zoomText = view.scale > 1 ? `${Math.round(view.scale * 100)}%` : '适配';

  return (
    <div
      className="diagram-panel"
      style={noDrag}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <header className="diagram-head" style={noDrag}>
        <span className="diagram-title">
          {SUBJECT_NAMES[subject] ?? subject} · {label}
        </span>
        {/*
          帧标签放标题栏而不是控制条：420px 宽的卡片里控制条已经要放
          ◀ ▶ 最小 最大 放大 拆分 重画 七个按钮，再加一个 130px 的标签
          必然折行（真机实测 394px 装不下）。标签是「现在在哪一帧」的信息，
          跟标题同类，放这里既省宽度又更符合阅读顺序。
        */}
        {frameTotal > 0 && (
          <span className="diagram-frame-label" title={frameLabel || `第 ${frameIndex}/${frameTotal} 帧`}>
            {frameLabel || `第 ${frameIndex}/${frameTotal} 帧`}
          </span>
        )}
        <button type="button" className="diagram-close" title="关闭图解" onClick={onClose}>
          <IconClose size={14} />
        </button>
      </header>
      <div className="diagram-body">
        {loadState === 'loading' && (
          <div className="diagram-loading">
            <span className="diagram-status-pill status-loading">生成中</span>
            <p className="diagram-hint">正在生成演示图解…</p>
          </div>
        )}

        {loadState === 'error' && (
          <div className="diagram-fallback status-danger">
            <span className="diagram-status-pill status-danger">生成失败</span>
            <p className="diagram-fallback-title">暂时生成不了演示</p>
            <p className="diagram-fallback-desc">
              {failReason || '模型返回的内容不是合法 SVG，可以换种问法或再点一次试试。'}
            </p>
            <div className="diagram-controls diagram-controls--inline">
              <button type="button" className="diagram-btn" onClick={regenerate}>
                重新生成
              </button>
            </div>
          </div>
        )}

        {loadState !== 'loading' && loadState !== 'error' && (
          <>
            {kind === 'svg' && (
              <div
                ref={viewportRef}
                className={`diagram-stage${view.scale > 1 ? ' is-zoomed' : ''}${dragging ? ' is-dragging' : ''}`}
                onDoubleClick={toggleZoom}
                onPointerDown={onStagePointerDown}
                onPointerMove={onStagePointerMove}
                onPointerUp={onStagePointerUp}
                onPointerCancel={onStagePointerUp}
              >
                <div
                  ref={stageRef}
                  className="diagram-svg"
                  role="img"
                  aria-label={`${SUBJECT_NAMES[subject] ?? subject}演示图解`}
                  style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})` }}
                  dangerouslySetInnerHTML={{ __html: svgMarkup }}
                />
              </div>
            )}
            {kind === 'image' && imageUrl && (
              <img className="diagram-img" src={imageUrl} alt={`${subject} 图解`} />
            )}

            {/* 控制条：有动画给时钟控制 + 进度；有分步给按步推进 + 分段进度；静态图给适配/放大；都给重新生成 */}
            {(animated || frameTotal > 1 || total > 1 || kind === 'svg' || kind === 'image') && (
              <div className="diagram-controls" style={noDrag}>
                {animated && (
                  <>
                    <button type="button" className="diagram-btn" onClick={togglePlay}>
                      {paused ? '继续' : '暂停'}
                    </button>
                    <button type="button" className="diagram-btn" onClick={replay}>
                      重播
                    </button>
                    {!paused && <span className="diagram-demoing">演示中…</span>}
                    <span className="diagram-progressbar" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                      <span
                        className={`diagram-progressbar-fill${progress <= 0 ? ' indeterminate' : ''}`}
                        style={{ width: `${progress * 100}%` }}
                      />
                    </span>
                  </>
                )}
                {total > 1 && (
                  <>
                    <button
                      type="button"
                      className="diagram-btn"
                      disabled={stepIndex <= 1}
                      onClick={() => gotoStep(stepIndex - 1)}
                    >
                      上一步
                    </button>
                    <span className="diagram-progress" aria-hidden>
                      {stepValues.map((v) => (
                        <span
                          key={v}
                          className={`diagram-dot${v < currentStepValue ? ' done' : ''}${v === currentStepValue ? ' active' : ''}`}
                        />
                      ))}
                    </span>
                    <span className="diagram-step">
                      第 {stepIndex}/{total} 步
                    </span>
                    <button
                      type="button"
                      className="diagram-btn"
                      disabled={stepIndex >= total}
                      onClick={() => gotoStep(stepIndex + 1)}
                    >
                      下一步
                    </button>
                    <button
                      type="button"
                      className={`diagram-btn${autoPlay ? ' is-active' : ''}`}
                      onClick={() => setAutoPlay((v) => !v)}
                    >
                      {autoPlay ? '暂停步进' : '自动播放'}
                    </button>
                  </>
                )}
                {/* 关键帧（data-frame）：互斥切换，「到最小 / 到最大」= 首帧 / 末帧。
                    有帧时上面那段分步控件不会渲染（stepValues 已被清空），两套语义不会打架。 */}
                {frameTotal > 1 && (
                  <div className="diagram-ctrl-group" style={noDrag}>
                    <button
                      type="button"
                      className="diagram-btn diagram-btn--narrow"
                      title="上一帧"
                      disabled={frameIndex <= 1}
                      onClick={() => gotoFrame(frameIndex - 1)}
                    >
                      ◀
                    </button>
                    <button
                      type="button"
                      className="diagram-btn diagram-btn--narrow"
                      title="下一帧"
                      disabled={frameIndex >= frameTotal}
                      onClick={() => gotoFrame(frameIndex + 1)}
                    >
                      ▶
                    </button>
                    <button
                      type="button"
                      className="diagram-btn"
                      disabled={frameIndex <= 1}
                      title="跳到最小值位置"
                      onClick={() => gotoFrame(1)}
                    >
                      最小
                    </button>
                    <button
                      type="button"
                      className="diagram-btn"
                      disabled={frameIndex >= frameTotal}
                      title="跳到最大值位置"
                      onClick={() => gotoFrame(frameTotal)}
                    >
                      最大
                    </button>
                  </div>
                )}
                {/* 缩放：滚轮 / 拖动在舞台上做，这里只显示比例 + 复位（1× 时「适配」） */}
                {kind === 'svg' && (
                  <div className="diagram-ctrl-group" style={noDrag}>
                    <span className="diagram-zoom" aria-live="polite">
                      {zoomText}
                    </span>
                    {/*
                      一个按钮兼两用：1× 时是「放大」，已放大时是「适配」。
                      为什么不是两个按钮：420px 宽的卡片里控制条本来就挤，
                      多一个按钮就会把「重画」挤到第二行（真机截图确认过）。
                      滚轮已改成需要 Ctrl，所以这个按钮是鼠标用户最直接的放大入口。
                    */}
                    <button type="button" className="diagram-btn" onClick={toggleZoom}>
                      {view.scale > 1 ? '适配' : '放大'}
                    </button>
                  </div>
                )}
                {/* 拆件（data-part）：有 data-explode 才有按钮，没有就完全不出现 */}
                {kind === 'svg' && hasParts && (
                  <button
                    type="button"
                    className={`diagram-btn${exploded ? ' is-active' : ''}`}
                    onClick={toggleExplode}
                  >
                    {exploded ? '合起' : '拆分'}
                  </button>
                )}
                <button type="button" className="diagram-btn diagram-btn--regen" onClick={regenerate}>
                  重画
                </button>
              </div>
            )}
            {/* 图层（data-layer）：单独一行 chips，点一层只看该层，再点同一层恢复全部 */}
            {kind === 'svg' && layers.length > 0 && (
              <div className="diagram-chips" style={noDrag}>
                <span className="diagram-chips-label">图层</span>
                {layers.map((layer) => (
                  <button
                    key={layer.id}
                    type="button"
                    className={`diagram-chip${activeLayer === layer.id ? ' is-active' : ''}`}
                    style={noDrag}
                    onClick={() => toggleLayer(layer.id)}
                    title={activeLayer === layer.id ? '恢复全部图层' : `只看：${layer.label}`}
                  >
                    {layer.label}
                  </button>
                ))}
              </div>
            )}
            {kind === 'svg' && view.scale <= 1 && (
              <p className="diagram-hint">
                {!animated && total <= 1 && frameTotal <= 1 ? '静态图解（可直接讲）· ' : ''}
                滚轮缩放 · 拖动平移 · 双击复位
              </p>
            )}
            {kind === 'image' && (
              <p className="diagram-hint">静态图解（可直接讲，答案见课件）</p>
            )}
            {/* 纯文字 / 失败态（无 imagePath）：给一个重新生成入口，避免死路 */}
            {kind === null && (
              <div className="diagram-controls diagram-controls--inline" style={noDrag}>
                <button type="button" className="diagram-btn" onClick={regenerate}>
                  重画
                </button>
              </div>
            )}
            {text ? <p className="diagram-text">{text}</p> : null}
          </>
        )}
      </div>
    </div>
  );
}
