/**
 * 「按题生成的实验」声明层（fix6 起，fix14 纠偏）。
 *
 * 老师要的是「AI 看懂屏幕上的题，按这道题生成实验」，**不是从内置实验里挑一个**。
 * fix13 走过弯路：改成「模型读题 → 选 11 个本地实验之一 → 换标题换参数」，结果每道题
 * 都是同一个线框电磁感应。老师两句话驳回：「你所谓让 AI 生成的实验都是一样的？！」
 * 「我说了是让 AI 实时生成！不是你搞一个示例实验！」
 *
 * fix14 因此回到唯一一条路径：**模型每道题实时写一份声明式场景 JSON**，本地校验后
 * 由 Three.js 解释执行。为了不让「实时生成」退化成「一根红线 + 一行文字」，手里的积木
 * 从 8 种基本体扩到「8 种基本体 + 9 种学科中立的复合构造原语」（见 lab-primitives.ts）：
 * polyhedron / lattice / curve / surface / field / glyph / ring / arc / measure。
 * 这些原语刻意不带学科色彩 —— 同一块 polyhedron 能搭数学棱柱、化学配位多面体、生物衣壳；
 * 模型按题自由组合，**没有任何题型 → 实验的对照表**。
 *
 * 这一层职责三件：
 *  1. 定义场景 DSL 类型（基础物体 + 可展开的复合原语）；
 *  2. 把模型给的任意 JSON 收敛成**安全、有界、可计算**的 spec（`parseLabSceneSpec`）；
 *  3. 写提示词（跨学科示例 + 完整示例，比抽象规则管用）。
 *
 * 结构层宽容、计算层严格：未知 kind 或坏字段丢弃该物体并告警，不整场失败；
 * 但表达式一律编译、变量一律白名单/自动补参，读数由本地无 eval 解释器真算。
 */
import { compileExpr, EXPR_FUNCTION_NAMES, FN_ALIASES } from './lab-expr';
import type { LabParamSpec, LabSubject } from './lab-spec';
import { snapOptionValue } from './lab-spec';
import { COMPOSITE_KINDS, COMPOSITE_HELP, COMPOSITE_EXAMPLES, normComposite, normalizeCompositeKind } from './lab-primitives';
/**
 * Vbeta-fix1：2D 平面场景（电路图 / 平面几何 / 受力图 / 函数图像…）。
 * 3D 与 2D 共用同一份 LabSceneSpec 外壳，由 `view` 字段分流；
 * 老场景没写 view 时一律按 3D 处理，零迁移成本。
 */
import { validateLabPlaneSpec, repairCircuitPlane, planePromptSection, type LabPlaneSpec } from './lab-plane';
import { pruneSceneParams, rescueSceneView, stripMarkup } from './lab-scene-rescue';
import { prepPlaneForValidation, removeDeadParams } from './lab-audit';
import {
  validateDrag3D,
  drag3DPromptSection,
  type LabDrag3DSpec,
  type DragExprVec3,
} from './lab-drag3d';
/**
 * Vbeta-fix11：动态仿真失控检测需要干跑 RK4。lab-sim 对 lab-scene 只做 `import type`
 * （编译期擦除），这里引入运行时会形成「lab-scene → lab-sim（→ lab-scene 仅类型）」，
 * 没有运行时循环依赖。
 */
import { advanceScene, sceneReadouts, initialSceneState } from './lab-sim';

/** 数字或表达式字符串。表达式里可用参数、状态变量、`t` 与白名单函数 */
export type ExprLike = number | string;
export type Vec3Like = readonly [ExprLike, ExprLike, ExprLike];

export type LabObjectKind = 'box' | 'sphere' | 'cylinder' | 'plane' | 'line' | 'arrow' | 'axes' | 'label';

/** 单一事实源：所有合法 kind。提示词与校验器都从这里读，杜绝两处漂移。 */
export const LAB_OBJECT_KINDS: readonly LabObjectKind[] = [
  'box', 'sphere', 'cylinder', 'plane', 'line', 'arrow', 'axes', 'label',
];

/**
 * 「实体」kind：能画出物理图景的物体。
 *
 * 与 `axes`（坐标轴）、`label`（文字）相对——后者只解释、不构成实验内容。
 * 校验时要求至少有一个实体，否则就是空壳场景（见 `validateLabSceneSpec`）。
 */
const SOLID_KINDS: readonly LabObjectKind[] = ['box', 'sphere', 'cylinder', 'plane', 'line', 'arrow'];

/**
 * 模型常把 kind 写成近义词（axis / vector / text / curve / point / rect …），而不是约定的 8 个标准词。
 * 之前这类写法会让 `default` 分支整份枪毙，于是陷入「修一个词冒出下一个词」的打地鼠循环。
 * 这里集中维护「近义词 → 标准词」映射，解析时先归一化，能映射就当标准词处理；映射不上的物体再丢弃（见 validateLabSceneSpec）。
 */
const KIND_ALIASES: Readonly<Record<string, LabObjectKind>> = {
  // 坐标轴线
  axis: 'axes', axisx: 'axes', axisy: 'axes', axisz: 'axes',
  coordinate: 'axes', coordinates: 'axes', coord: 'axes', coordaxes: 'axes',
  grid: 'axes', origin: 'axes',
  // 矢量 / 力 / 箭头
  vector: 'arrow', vectors: 'arrow', vec: 'arrow', force: 'arrow',
  forcearrow: 'arrow', arrowvec: 'arrow', dir: 'arrow', direction: 'arrow',
  // 文字标注
  text: 'label', textlabel: 'label', text3d: 'label', annotation: 'label',
  caption: 'label', tag: 'label', note: 'label', label3d: 'label',
  // 线 / 曲线 / 轨迹 / 绳 / 弹簧
  curve: 'line', curves: 'line', path: 'line', trajectory: 'line', trail: 'line',
  rope: 'line', spring: 'line', wire: 'line', polyline: 'line', segment: 'line',
  // 方块 / 矩形 / 立方体
  rect: 'box', rectangle: 'box', cube: 'box', block: 'box', slab: 'box', cuboid: 'box',
  // 球 / 圆 / 点 / 珠
  ball: 'sphere', circle: 'sphere', disc: 'sphere', disk: 'sphere', bubble: 'sphere',
  point: 'sphere', dot: 'sphere', marker: 'sphere', node: 'sphere', bead: 'sphere',
  // 圆柱 / 管 / 杆
  tube: 'cylinder', rod: 'cylinder', pillar: 'cylinder', column: 'cylinder', bar: 'cylinder',
  // 平面 / 地面 / 墙 / 曲面
  ground: 'plane', floor: 'plane', wall: 'plane', surface: 'plane', sheet: 'plane',
  board: 'plane', plane3d: 'plane', planeyz: 'plane', planexy: 'plane', planexz: 'plane',
};

function normalizeKind(raw: unknown): LabObjectKind | null {
  if (typeof raw !== 'string') return null;
  const k = raw.trim().toLowerCase();
  if ((LAB_OBJECT_KINDS as readonly string[]).includes(k)) return k as LabObjectKind;
  return KIND_ALIASES[k] ?? null;
}

export interface LabObjectSpec {
  kind: LabObjectKind;
  color?: string;
  opacity?: number;
  /** 位置（可随参数 / 状态变化） */
  at?: Vec3Like;
  /** 欧拉角，单位度 */
  rot?: Vec3Like;
  /** box / plane 的尺寸；cylinder 用 r + h */
  size?: Vec3Like;
  r?: ExprLike;
  h?: ExprLike;
  /** line / arrow 的端点 */
  points?: readonly Vec3Like[];
  from?: Vec3Like;
  to?: Vec3Like;
  /** label 的文字 */
  text?: string;
  /** axes 的臂长 */
  len?: ExprLike;
  /**
   * fix14：条件显隐（cond 表达式，值 > 0 时显示）。
   *
   * 复合原语 glyph 用它让「电流 I>0 显示 ×、I<0 显示 ⊙」两组符号互斥；
   * 模型也能直接写在任意物体上做「拖动参数时某条辅助线出现/消失」。
   * 用 cond 模式编译（允许 I>0 这类比较），变量同样进白名单 / 自动补参。
   */
  when?: string;
}

export interface LabMotionSpec {
  /** 状态变量名（1~4 个），会自动成为表达式里的可用变量 */
  state: readonly string[];
  init: readonly ExprLike[];
  /** 与 state 等长：d(state)/dt 的表达式 */
  derivs: readonly string[];
  /** 可选停止条件：表达式 > 0 时暂停（例如小球落地） */
  stop?: string;
}

export interface LabReadoutSpec {
  label: string;
  expr: string;
  unit?: string;
  digits?: number;
  /**
   * 定性读数（方向 / 判断类结论）。模型很自然会把「A 点磁场向里还是向外」写成
   * `expr: "I>0?\"垂直纸面向里\":\"垂直纸面向外\""` —— 以前这不是能力，是报错。
   * fix14 把它归一化成条件文字读数：when 用 cond 模式编译，每帧按真值显示 yes / no。
   * 这样定性答案不会丢，也不会被当成数值算错。
   */
  text?: { when: string; yes: string; no: string };
}

/** 把模型常写的 `COND ? "文字A" : "文字B"` 解析成定性读数；不是这种形式返回 null。 */
type TextReadout = { when: string; yes: string; no: string };

/**
 * fix23：判断一段「不是数值表达式」的字符串，到底是**结论**还是**写坏的表达式**。
 *
 * 只认三类结论：
 *   ① 含中文（「垂直纸面向里」「切线斜率为 ±1/3」这类文字答案）；
 *   ② 含等号（数学方程 / 公式本身就是老师要展示的结论）；
 *   ③ 逗号分隔的数字/分数列表（选择题选项，如 `-3,3,-1/3,1/3`）。
 * 其余一律当作「模型把公式写坏了」丢弃 —— 典型如 `sin(`、`2*`、`sqrt(`。
 * 这条边界很重要：把写坏的表达式当结论显示出来，老师看到的是一行乱码。
 */
function looksLikeConclusionText(expr: string): boolean {
  const s = String(expr ?? '').trim();
  if (!s || s.length > 120) return false;
  if (/[\u4e00-\u9fff]/.test(s)) return true;
  if (s.includes('=')) return true;
  if (s.includes(',') && /^[\d\s,./+\-]+$/.test(s)) return true;
  return false;
}

function parseTextReadout(expr: string): TextReadout | null {
  const m = /^\s*(.+?)\s*\?\s*"([^"]{0,40})"\s*:\s*"([^"]{0,40})"\s*$/.exec(expr);
  if (!m) return null;
  const when = m[1]!.trim();
  if (!when || when.length > 120) return null;
  return compileExpr(when, 'cond').ok ? { when, yes: m[2]!, no: m[3]! } : null;
}

/** fix15：parse 已经归一化过的定性读数，二次校验要原样保留，不能把 when 当数值式再探测一次 */
function normTextReadout(v: unknown): TextReadout | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const t = v as Record<string, unknown>;
  const when = typeof t.when === 'string' ? t.when.trim() : '';
  const yes = typeof t.yes === 'string' ? asText(t.yes, 40) : '';
  const no = typeof t.no === 'string' ? asText(t.no, 40) : '';
  if (!when || when.length > 120 || !yes || !no) return null;
  return compileExpr(when, 'cond').ok ? { when, yes, no } : null;
}

export interface LabSceneSpec {
  version: 1;
  title: string;
  subject: LabSubject;
  /** 这道题在问什么，显示在顶部 */
  brief: string;
  /** 原理 / 公式，显示在参数区 */
  principle: string;
  /** 课堂操作建议 */
  hint: string;
  params: readonly LabParamSpec[];
  objects: readonly LabObjectSpec[];
  motion: LabMotionSpec | null;
  readouts: readonly LabReadoutSpec[];
  /**
   * Valpha-fix15：本 spec 里的复合原语**已经展开**成基础物体。
   *
   * 产品链路会连续校验三次（parse → 主进程 recheck → 渲染层 strictVars），
   * 旧版对「模型原始输入」和「已展开 spec」用同一套 `MAX_OBJECTS=48` 上限：
   * 真机数学题展开出 51 个物体，parse 通过后，实验台二次校验直接拒绝，
   * 老师看到的是「已保留当前实验」的单摆 —— 生成链路明明成功却打不开。
   * 带上这个标记，二次校验改用展开上限，并且不再重新探测定性读数，保证校验幂等。
   */
  expanded?: true;
  /**
   * Vbeta-fix1：视图形态。'3d'（缺省）= Three.js 透视实验；'2d' = 本地内联 SVG 平面实验。
   * 由模型按题目自己判断（电路图/平面几何 → 2d，立体结构 → 3d）。
   */
  view?: '2d' | '3d';
  /** view==='2d' 时的平面场景声明；3D 场景为 undefined */
  plane?: LabPlaneSpec;
  /**
   * Vbeta-fix1：3D 场景的图上可拖手柄声明（化学键长 / 键角 / 原子间距 / 动点…）。
   *
   * 刻意放在顶层而不是 LabObjectSpec 上：expandOneObject() 会把复合原语摊成几十条
   * 基础物体，挂在原对象上的字段会被丢掉、下标也会漂移。顶层声明自带世界坐标，
   * 由渲染层生成可见手柄，拖手柄改参数，引用该参数的物体表达式自然跟着动。
   */
  drags?: readonly LabDrag3DSpec[];
}

export type SceneParseResult =
  | { ok: true; spec: LabSceneSpec; warnings: readonly string[] }
  | { ok: false; reason: string };

const MAX_OBJECTS = 48;
/** 展开后的物体总数上限：一个复合原语会摊成几十个基础物体，不能按输入条数算 */
const MAX_EXPANDED_OBJECTS = 260;
const MAX_PARAMS = 6;
const MAX_READOUTS = 6;
/** Vbeta-fix1：3D 拖动手柄上限，与参数上限同量级，避免画面上一堆黄球 */
const MAX_DRAGS = 6;
const MAX_STATE = 4;
const MAX_LINE_POINTS = 120;

const clampNum = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function asFinite(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function asText(v: unknown, max: number, fallback = ''): string {
  if (typeof v !== 'string') return fallback;
  /**
   * Vbeta-fix2 真机反馈：模型把读数名写成 `R<sub>总</sub>`，旧实现只删控制字符，
   * React 于是把 `<sub>` 当纯文本显示，读数卡被拆成「R<sub>」「总</sub>」两行。
   * stripMarkup() 把下标转成 Unicode（R₁）、上标转成 x²、其余标签与实体去掉，
   * 同时保留原有的控制字符清理与长度截断。
   */
  return stripMarkup(v, max);
}

function asExprLike(v: unknown): ExprLike | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && v.length <= 320) return v.trim();
  return null;
}

function asVec3(v: unknown): Vec3Like | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const x = asExprLike(v[0]);
  const y = asExprLike(v[1]);
  const z = asExprLike(v[2]);
  if (x === null || y === null || z === null) return null;
  return [x, y, z];
}

const COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function asColor(v: unknown, fallback: string): string {
  if (typeof v !== 'string') return fallback;
  const s = v.trim();
  if (!COLOR_RE.test(s)) return fallback;
  if (s.length === 4) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  return s.toLowerCase();
}

/**
 * 单物体的归一化结果：
 *  - 成功 → LabObjectSpec；
 *  - 失败 → { drop: true, reason }，由调用方丢弃该物体并告警（而不是枪毙整份场景）。
 * 这样模型多写了一个我们不支持的物体（例如自创的 axis/point），最多只是少渲染那一个，
 * 不会再触发「已保留当前实验」式的整场失败。
 */
type NormObjectResult = LabObjectSpec | { drop: true; reason: string };

/**
 * fix14：复合原语的「特征字段」。
 *
 * 为什么需要它：`curve` / `surface` / `grid` / `circle` / `loop` 这些词，旧 `KIND_ALIASES`
 * 早就把它们映射到基础 kind（curve→line、surface→plane…），存量容错测试钉死了这条行为。
 * 复合原语用了同样的词，若见词就展开，`{"kind":"curve","points":[...]}` 会被误判成
 * 函数曲线而丢掉 points —— 等于修新功能拆旧功能。
 *
 * 所以按**字段**消歧：只有带着该原语专属字段的物体才走复合展开，其余照旧走基础 kind。
 * 这样「模型写 curve 画折线」和「模型写 curve 画函数图像」两种意图都能成立。
 */
const COMPOSITE_SIGNATURES: Readonly<Record<string, readonly string[]>> = {
  polyhedron: ['verts', 'vertices', 'faces', 'edges', 'balls', 'labels'],
  lattice: ['u', 'nu', 'cols', 'rows', 'nv', 'nw', 'mode', 'texts', 'symbols'],
  curve: ['x', 'y', 'expr', 'u0', 'u1', 'tangent'],
  surface: ['z', 'x0', 'y0', 'nx', 'ny'],
  field: ['dir', 'len'],
  glyph: ['symbol', 'symbols', 'alt', 'altWhen'],
  ring: ['count', 'dr', 'segments', 'plane'],
  arc: ['a0', 'a1'],
  measure: ['offset'],
};

function compositeIntent(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const kind = normalizeCompositeKind(o.kind);
  if (!kind) return null;
  const sig = COMPOSITE_SIGNATURES[kind] ?? [];
  // measure 的 from/to 与 arrow 重名，必须额外要求 label 或 offset 才算标注
  if (kind === 'measure') {
    return typeof o.label === 'string' || typeof o.offset === 'number' || typeof o.offset === 'string'
      ? (COMPOSITE_KINDS.includes(kind) ? kind : null)
      : null;
  }
  return sig.some((f) => o[f] !== undefined) ? kind : null;
}

/** 一条输入物体 → 若干条基础物体描述（复合原语展开；基础物体原样返回） */
function expandOneObject(raw: unknown, idx: number): { raws: unknown[]; reason?: string } {
  const intent = compositeIntent(raw);
  if (!intent) return { raws: [raw] };
  const r = normComposite(raw, idx);
  if (!r.ok) return { raws: [], reason: r.reason };
  return { raws: r.objects };
}

function normObject(raw: unknown, idx: number): NormObjectResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { drop: true, reason: `objects[${idx}] 不是对象，已忽略` };
  }
  const o = raw as Record<string, unknown>;
  const normKind = normalizeKind(o.kind);
  if (!normKind) {
    const shown = typeof o.kind === 'string' ? o.kind.slice(0, 16) : '(空)';
    return {
      drop: true,
      reason: `objects[${idx}] 的 kind「${shown}」不被支持（支持：${LAB_OBJECT_KINDS.join(' / ')}），已忽略`,
    };
  }
  const at = o.at === undefined ? undefined : asVec3(o.at);
  if (o.at !== undefined && !at) return { drop: true, reason: `objects[${idx}].at 必须是 3 个数或表达式，已忽略` };
  const rot = o.rot === undefined ? undefined : asVec3(o.rot);
  if (o.rot !== undefined && !rot) return { drop: true, reason: `objects[${idx}].rot 必须是 3 个数或表达式，已忽略` };
  // fix14：条件显隐。复合原语展开出来的物体会带这个字段，模型也能直接写在基础物体上。
  // 只收字符串表达式（cond 模式编译，见下方表达式全量校验），非法值忽略该条件而不是丢物体。
  const when =
    typeof o.when === 'string' && o.when.trim() && o.when.length <= 200 ? o.when.trim() : undefined;
  const base: LabObjectSpec = {
    kind: normKind,
    color: asColor(o.color, '#9fd2ff'),
    opacity: clampNum(asFinite(o.opacity, 1), 0.05, 1),
    ...(at ? { at } : {}),
    ...(rot ? { rot } : {}),
    ...(when ? { when } : {}),
  };
  switch (normKind) {
    case 'box':
    case 'plane': {
      const size = o.size === undefined ? ([3, 0.2, 2] as Vec3Like) : asVec3(o.size);
      if (!size) return { drop: true, reason: `objects[${idx}].size 必须是 3 个数，已忽略` };
      return { ...base, size };
    }
    case 'sphere': {
      // point/dot/marker 等常被模型当成 sphere 的同义词；缺 r 时给一个默认小球半径，避免丢弃。
      const r = asExprLike(o.r ?? o.radius) ?? 0.15;
      return { ...base, r };
    }
    case 'cylinder': {
      const r = asExprLike(o.r ?? o.radius);
      const h = asExprLike(o.h ?? o.height);
      if (r === null || h === null) return { drop: true, reason: `objects[${idx}] 圆柱需要 r 与 h，已忽略` };
      return { ...base, r, h };
    }
    case 'line': {
      /**
       * fix23（线上实测）：模型极自然地写 `{kind:'line', from:[...], to:[...]}` ——
       * 和 `arrow` 完全对称。旧实现只认 `points`，于是这根线被**整根静默丢弃**，
       * 场景实体数凭空少一个，再被 requireRich 打回重做。单摆那份真实场景就是这么废的。
       * 现在把 from/to 归一成两点线段；`points` 写法照旧优先，行为完全不变。
       */
      let pts = o.points;
      if (!Array.isArray(pts) && o.from !== undefined && o.to !== undefined) {
        const from = asVec3(o.from);
        const to = asVec3(o.to);
        if (from && to) pts = [from, to];
      }
      if (!Array.isArray(pts) || pts.length < 2) return { drop: true, reason: `objects[${idx}].points 至少 2 个点，已忽略` };
      const points: Vec3Like[] = [];
      for (const p of pts.slice(0, MAX_LINE_POINTS)) {
        const v = asVec3(p);
        if (!v) return { drop: true, reason: `objects[${idx}].points 里有非法点，已忽略` };
        points.push(v);
      }
      return { ...base, points };
    }
    case 'arrow': {
      const from = o.from === undefined ? ([0, 0, 0] as Vec3Like) : asVec3(o.from);
      const to = asVec3(o.to);
      if (!from || !to) return { drop: true, reason: `objects[${idx}] 箭头需要 from / to，已忽略` };
      return { ...base, from, to };
    }
    case 'axes': {
      const len = asExprLike(o.len ?? 3);
      return { ...base, len: len ?? 3 };
    }
    case 'label': {
      const text = asText(o.text, 24);
      if (!text) return { drop: true, reason: `objects[${idx}].text 为空，已忽略` };
      return { ...base, text, at: at ?? ([0, 0, 0] as Vec3Like) };
    }
    default:
      return { drop: true, reason: `objects[${idx}].kind「${normKind}」无法处理，已忽略` };
  }
}

function normParam(raw: unknown, idx: number): LabParamSpec | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return `params[${idx}] 不是对象`;
  const p = raw as Record<string, unknown>;
  const key = typeof p.key === 'string' ? p.key.trim() : '';
  if (!/^[A-Za-z][A-Za-z0-9_]{0,23}$/.test(key)) return `params[${idx}].key 不合法（须字母开头的英文标识符）`;
  const min = asFinite(p.min, 0);
  const max = asFinite(p.max, 1);
  if (!(max > min)) return `params[${idx}] 的 max 必须大于 min`;
  const def = clampNum(asFinite(p.def, (min + max) / 2), min, max);
  const step = clampNum(asFinite(p.step, (max - min) / 100), 1e-6, max - min);
  const label = asText(p.label, 16, key);
  const unit = p.unit === undefined ? undefined : asText(p.unit, 8);
  const options =
    Array.isArray(p.options) && p.options.length >= 2
      ? p.options.slice(0, 8).map((x) => asText(x, 12)).filter((x) => x.length > 0)
      : undefined;
  if (options && options.length >= 2) {
    /**
     * Valpha-fix22：枚举参数统一到**值空间**（值 = min + 下标 × step）。
     *
     * 旧实现在这里把 `def` 按**下标**钳到 [0, len-1]，却把 min/max/step 留在模型给的值空间，
     * 于是三处语义打架：
     *  ① 内核 `Math.round(p.kind)` 取的是**下标**（内置实验约定 min=0/step=1，恰好同值）；
     *  ② 实验台下拉框显示的文案按**下标**取；
     *  ③ 下拉框 `<option value>` 却按**值**写。
     * 结果：模型给的 min 不是 0 时（AI 按题生成的场景常见），老师选「向上 +y」，
     * 画面里读到的却是另一项。
     *
     * 现在明确约定：**枚举参数的值永远在值空间**（AI 场景的公式里直接引用这个数值，
     * 改成下标会把模型的公式算错）。具体做法：
     *  - max 与选项个数对齐（选项比区间多就扩 max，少就收 max），保证每个选项都有一个合法值；
     *  - def 吸附到最近的合法**选项值**（不是下标）。
     *
     * 内置实验本来就是 min=0 / step=1（下标 = 值），所以对内置实验零影响；
     * 下标 ↔ 值的换算集中在 lab-spec.ts 的 optionIndexOf / optionValueAt，UI 与内核共用。
     */
    const n = options.length;
    const alignedMax = Math.max(min + step * (n - 1), min + step);
    // 注意：吸附必须带上 options，否则 snapOptionValue 看不到选项数，会原样返回
    const snapped = snapOptionValue(
      { key, label, min, max: alignedMax, step, def, options, ...(unit ? { unit } : {}) },
      def,
    );
    return {
      key,
      label,
      min,
      max: alignedMax,
      step,
      def: snapped,
      ...(unit ? { unit } : {}),
      options,
    };
  }
  return {
    key,
    label,
    min,
    max,
    step,
    def,
    ...(unit ? { unit } : {}),
  };
}

/**
 * Valpha-fix11：为「模型用了但没声明」的变量猜一个合理的参数默认值。
 *
 * 场景里所有长度都按米计、物体尺寸多在 1 附近，所以单字母长度量默认 1 最稳；
 * 半径、角度、速度等按常识给区间，保证初次渲染就有画面、且滑块范围不荒唐。
 * 老师随后按题目给的数值拖一下即可（公式本身是模型写的，不改）。
 */
function guessAutoParam(key: string): LabParamSpec {
  const k = key.toLowerCase();
  const base = { key, label: key };
  if (/^(r|radius|rad)$/.test(k)) return { ...base, min: 0.05, max: 2, step: 0.01, def: 0.5 };
  if (/^(m|mass)$/.test(k)) return { ...base, min: 0.1, max: 10, step: 0.1, def: 1 };
  if (/^(v|u|speed|vel|velocity)$/.test(k)) return { ...base, min: 0, max: 50, step: 0.1, def: 5 };
  if (/^(g|gravity)$/.test(k)) return { ...base, min: 0, max: 20, step: 0.1, def: 9.8 };
  if (/^(theta|angle|alpha|beta|gamma|phi|psi)$/.test(k)) return { ...base, min: 0, max: 90, step: 1, def: 30 };
  if (/^(d|l|len|length|h|w|a|b|s|x|y|z|width|height|q|b0)$/.test(k)) {
    return { ...base, min: 0.1, max: 10, step: 0.1, def: 1 };
  }
  return { ...base, min: 0.1, max: 10, step: 0.1, def: 1 };
}

/**
 * 校验函数：输入是模型（或测试）给的任意 JSON，输出只有两种结果——可用的 spec，或明确的拒绝原因。
 * 所有表达式在这里就编译一遍，编译不过直接拒绝，不留到运行时每帧报错。
 */
export function validateLabSceneSpec(
  raw: unknown,
  opts: { strictVars?: boolean; requireRich?: boolean; rescued?: boolean } = {},
): SceneParseResult {
  const strictVars = opts.strictVars !== false;
  const requireRich = opts.requireRich === true;
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: '场景不是 JSON 对象' };
  const o = raw as Record<string, unknown>;

  const title = asText(o.title, 40);
  if (!title) return { ok: false, reason: '缺少 title（这道实验的标题）' };
  const subjectRaw = typeof o.subject === 'string' ? o.subject : 'physics';
  const subject: LabSubject =
    subjectRaw === 'math' || subjectRaw === 'chemistry' || subjectRaw === 'biology' ? subjectRaw : 'physics';
  const brief = asText(o.brief, 140, title);
  const principle = asText(o.principle, 200, '');
  const hint = asText(o.hint, 120, '');

  /**
   * Vbeta-fix1：2D 平面场景分流。
   *
   * 这一步必须放在 3D 的「params / objects 非空」校验**之前**：一张标准串联电路图
   * 没有 3D 物体、也没有「体/面类实体」，若走 3D 的 requireRich 会被整份打回，
   * 老师白等两轮视觉模型。2D 用自己的宽松门槛（有元件即可），并由本地渲染 SVG。
   *
   * 同时兼容两种输入形态：模型原始输出（plane 里带 elements）与已经归一过的 spec
   * （主进程 recheck / 渲染层 strictVars 会把上一轮的 spec 再传进来），保证校验幂等。
   */
  if (o.view === '2d' || (o.plane && typeof o.plane === 'object' && !Array.isArray(o.plane))) {
    const src: Record<string, unknown> =
      o.plane && typeof o.plane === 'object' && !Array.isArray(o.plane)
        ? (o.plane as Record<string, unknown>)
        : o;
    const merged: Record<string, unknown> = {
      ...src,
      params: (Array.isArray(o.params) && o.params.length > 0 ? o.params : src.params) ?? [],
      readouts: (Array.isArray(o.readouts) && o.readouts.length > 0 ? o.readouts : src.readouts) ?? [],
    };
    // Vbeta-fix9：2D 链路补「未声明变量 → 自动补参」，与 3D 链路（lab-scene.ts:881-898）
    // 行为对齐。否则模型写了 `expr:"m*g"` 却漏声明 m/g 时，2D 整条丢掉该读数，3D 却保留。
    // R13：motion.state 变量由仿真内核提供值，不能补成题目参数（多一个永远拖不动的死滑块），
    // 否则读数里写 state 变量（提示词鼓励的写法）反而被误判为「题目常量」。
    const briefText = [o.brief, o.principle, o.hint].filter((x) => typeof x === 'string').join(' ');
    const motionRaw = src.motion ?? o.motion;
    const rawState = motionRaw && typeof motionRaw === 'object' && !Array.isArray(motionRaw)
      ? (motionRaw as Record<string, unknown>).state
      : null;
    const stateNames = Array.isArray(rawState)
      ? (rawState as unknown[]).filter((s): s is string => typeof s === 'string')
      : [];
    const prepped = prepPlaneForValidation(merged, briefText, stateNames);
    for (const n of prepped.note) warnings.push(n);
    const r = validateLabPlaneSpec(prepped.merged, { requireRich, extraVars: stateNames });
    if (!r.ok) return { ok: false, reason: `2D 场景校验未通过：${r.reason ?? '结构不完整'}` };
    // Vbeta-fix8：电路物理救援 —— 把脱节的滑片接回电路（仅对「滑片未驱动任何读数」的电路生效）
    let plane = r.spec;
    const repaired = repairCircuitPlane(r.spec);
    if (repaired.changed && repaired.note) {
      plane = repaired.spec;
      warnings.push(repaired.note);
    }
    const m = src.motion ?? o.motion;
    let motion: LabMotionSpec | null = null;
    if (m && typeof m === 'object' && !Array.isArray(m)) {
      const mo = m as Record<string, unknown>;
      const st = Array.isArray(mo.state) ? mo.state.slice(0, 4).map((s) => asText(s, 20)).filter(Boolean) : [];
      const dv = Array.isArray(mo.derivs) ? mo.derivs.slice(0, 4).map((s) => asText(s, 240)).filter(Boolean) : [];
      const ini = Array.isArray(mo.init) ? mo.init.slice(0, 4).map((v) => asExprLike(v) ?? 0) : st.map(() => 0);
      if (st.length > 0 && st.length === dv.length) {
        motion = { state: st, init: ini, derivs: dv, ...(typeof mo.stop === 'string' ? { stop: mo.stop.slice(0, 160) } : {}) };
      }
    }
    const spec: LabSceneSpec = {
      version: 1,
      title,
      subject,
      brief,
      principle,
      hint,
      params: plane.paramSpecs as unknown as LabParamSpec[],
      objects: [],
      motion,
      readouts: plane.readouts as unknown as LabReadoutSpec[],
      view: '2d',
      plane,
      expanded: true,
    };
    return { ok: true, spec, warnings: [...warnings, ...r.warnings] };
  }

  if (!Array.isArray(o.params)) return { ok: false, reason: '缺少 params 数组' };
  if (o.params.length > MAX_PARAMS) return { ok: false, reason: `参数最多 ${MAX_PARAMS} 个` };
  const params: LabParamSpec[] = [];
  const paramKeys = new Set<string>();
  for (let i = 0; i < o.params.length; i += 1) {
    const p = normParam(o.params[i], i);
    if (typeof p === 'string') return { ok: false, reason: p };
    if (paramKeys.has(p.key)) return { ok: false, reason: `参数名重复：${p.key}` };
    paramKeys.add(p.key);
    params.push(p);
  }

  /**
   * Vbeta-fix1：3D 拖动手柄声明。
   *
   * 单条结构不合法只丢弃该手柄并记 warning，**不整份打回模型重做**：
   * 少一个可拖手柄只是少一个交互，让老师白等一轮视觉模型才是真损失。
   * 归一后的 spec 再被 recheck / strictVars 校验时，drags 仍是合法结构，保证幂等。
   */
  const drags: LabDrag3DSpec[] = [];
  if (Array.isArray(o.drags)) {
    const keys = [...paramKeys];
    for (let i = 0; i < o.drags.length && drags.length < MAX_DRAGS; i += 1) {
      const raw = o.drags[i];
      const why = validateDrag3D(raw, keys);
      if (why) {
        warnings.push(`已忽略第 ${i + 1} 个 3D 拖动手柄：${why}`);
        continue;
      }
      const d = raw as Record<string, unknown>;
      const v3 = (v: unknown): DragExprVec3 | undefined =>
        Array.isArray(v) && v.length === 3
          ? (v.slice(0, 3).map((c) =>
              typeof c === 'string' ? c.slice(0, 120) : Number(c),
            ) as unknown as DragExprVec3)
          : undefined;
      const item: LabDrag3DSpec = { param: String(d.param).trim() };
      const at = v3(d.at);
      const from = v3(d.from);
      const to = v3(d.to);
      if (at) item.at = at;
      if (from) item.from = from;
      if (to) item.to = to;
      if (d.axis === 'x' || d.axis === 'y' || d.axis === 'z') item.axis = d.axis;
      if (typeof d.span === 'number' && Number.isFinite(d.span) && d.span > 0) item.span = Math.min(12, d.span);
      if (typeof d.label === 'string' && d.label.trim()) item.label = d.label.trim().slice(0, 40);
      drags.push(item);
    }
  }

  if (!Array.isArray(o.objects) || o.objects.length === 0) return { ok: false, reason: '至少要有一个物体' };
  /**
   * fix15：输入条数上限只管「模型写了多少条」；已展开 spec 里的物体数是展开结果，
   * 该用展开上限。否则校验不幂等，真机生成的稍复杂场景会被自己的下游拒之门外。
   */
  const objectLimit = o.expanded === true ? MAX_EXPANDED_OBJECTS : MAX_OBJECTS;
  if (o.objects.length > objectLimit) {
    return { ok: false, reason: `物体最多 ${objectLimit} 个` };
  }
  const objects: LabObjectSpec[] = [];
  const dropped: string[] = [];
  /** 结构多样性：记录模型用了几种不同 kind（含复合原语），防「所有题都画同一堆东西」 */
  const usedKinds = new Set<string>();
  for (let i = 0; i < o.objects.length && objects.length < MAX_EXPANDED_OBJECTS; i += 1) {
    const src = o.objects[i] as Record<string, unknown> | null;
    if (src && typeof src === 'object' && typeof src.kind === 'string') {
      usedKinds.add(String(src.kind).trim().toLowerCase());
    }
    const { raws, reason } = expandOneObject(o.objects[i], i);
    if (reason) {
      dropped.push(reason ?? '复合原语展开失败');
      continue;
    }
    for (const item of raws) {
      if (objects.length >= MAX_EXPANDED_OBJECTS) {
        dropped.push('展开后物体数超过上限，已截断');
        break;
      }
      const ob = normObject(item, i);
      if ('drop' in ob) {
        dropped.push(ob.reason);
        continue;
      }
      objects.push(ob);
    }
  }
  if (objects.length === 0) {
    const first = dropped[0] ?? '没有可用物体';
    return {
      ok: false,
      reason: `${first}（所有物体都因 kind/字段无法识别被丢弃；支持 kind：${LAB_OBJECT_KINDS.join(' / ')}）`,
    };
  }
  if (dropped.length > 0) {
    warnings.push(`已忽略 ${dropped.length} 个无法识别的物体：${dropped[0]}`);
  }

  /**
   * Valpha-fix12：必须至少有一个「看得见的东西」。
   *
   * ## 这一条是拿真机截图换来的
   *
   * 老师的截图里，顶部写着「AI 按屏幕题目生成了『通电直导线磁场方向』：演示通电直导线周围
   * 磁场方向分布」，而画面里只有一副空坐标轴 + 一行文字标签，导线的圆柱没有、磁场的箭头没有、
   * 读数一直停在「正在计算…」。可校验器只要求 `objects.length >= 1`，于是 **空壳场景算成功**。
   *
   * 这比报错更糟：报错老师至少知道要重试；空壳会被当成"生成好了"，他还得自己数出少了什么。
   *
   * 所以显式区分两类物体：
   * - **实体**：box / sphere / cylinder / plane / line / arrow —— 能画出物理图景的东西；
   * - **装饰**：axes（坐标轴）/ label（文字）—— 只能解释，不能代替。
   *
   * 一个实体都没有 → 拒绝，并把原因交给 `runAiScene` 的重试环回灌给模型
   * （「你只画了坐标轴和标签，没有任何实体」），第二轮通常就会把导线和箭头补上。
   */
  const solids = objects.filter((ob) => SOLID_KINDS.includes(ob.kind));
  if (solids.length === 0) {
    return {
      ok: false,
      reason:
        '场景里只有坐标轴 / 文字标签，没有任何实体物体（导线、箭头、滑块、斜面等）——题目要演示的东西必须真的画出来',
    };
  }

  // —— 运动方程 ——
  let motion: LabMotionSpec | null = null;
  if (o.motion !== undefined && o.motion !== null) {
    const m = o.motion as Record<string, unknown>;
    if (!m || typeof m !== 'object' || Array.isArray(m)) return { ok: false, reason: 'motion 必须是对象' };
    // 空 state = 静态场景（如磁场叠加矢量图，无时间演化，但参数仍可拖动实时改变物体/读数）。
    // 等价于不写 motion，允许模型产出纯静态演示，而不是一刀切打回。
    if (!Array.isArray(m.state) || m.state.length === 0) {
      motion = null;
    } else {
    if (m.state.length > MAX_STATE) return { ok: false, reason: `状态变量最多 ${MAX_STATE} 个` };
    const names: string[] = [];
    for (const s of m.state) {
      if (typeof s !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,15}$/.test(s.trim())) {
        return { ok: false, reason: 'motion.state 里只能是英文标识符' };
      }
      const n = s.trim();
      if (paramKeys.has(n)) return { ok: false, reason: `状态变量与参数重名：${n}` };
      if (names.includes(n)) return { ok: false, reason: `状态变量重复：${n}` };
      names.push(n);
    }
    if (!Array.isArray(m.derivs) || m.derivs.length !== names.length) {
      return { ok: false, reason: 'motion.derivs 必须与 state 等长' };
    }
    if (!Array.isArray(m.init) || m.init.length !== names.length) {
      return { ok: false, reason: 'motion.init 必须与 state 等长' };
    }
    const derivs: string[] = [];
    for (const d of m.derivs) {
      if (typeof d !== 'string' || d.trim() === '') return { ok: false, reason: 'motion.derivs 里有空表达式' };
      derivs.push(d.trim());
    }
    const init: ExprLike[] = [];
    for (const v of m.init) {
      const e = asExprLike(v);
      if (e === null) return { ok: false, reason: 'motion.init 里有非法初值' };
      init.push(e);
    }
    let stop: string | undefined;
    if (m.stop !== undefined) {
      if (typeof m.stop !== 'string' || m.stop.trim() === '') return { ok: false, reason: 'motion.stop 必须是表达式' };
      stop = m.stop.trim();
    }
    motion = { state: names, init, derivs, ...(stop ? { stop } : {}) };
    }
  }

  // —— 读数 ——
  const readouts: LabReadoutSpec[] = [];
  if (o.readouts !== undefined) {
    if (!Array.isArray(o.readouts)) return { ok: false, reason: 'readouts 必须是数组' };
    if (o.readouts.length > MAX_READOUTS) return { ok: false, reason: `读数最多 ${MAX_READOUTS} 条` };
    for (let i = 0; i < o.readouts.length; i += 1) {
      const r = o.readouts[i] as Record<string, unknown>;
      if (!r || typeof r !== 'object') return { ok: false, reason: `readouts[${i}] 不是对象` };
      const label = asText(r.label, 20);
      const expr = typeof r.expr === 'string' ? r.expr.trim() : '';
      if (!label || !expr) return { ok: false, reason: `readouts[${i}] 缺少 label / expr` };
      /**
       * fix14 真机踩坑：模型把「方向」写成文本三元
       *   "expr":"I>0?\"垂直纸面向里\":\"垂直纸面向外\""
       * 旧逻辑把整份场景枪毙，老师看到的就是「又一个新错误」。这不是模型犯傻，
       * 是 DSL 缺了「定性结论」这一类读数。现在：
       *   ① 标准文本三元 → 归一化成条件文字读数（每帧按条件真值显示其一）；
       *   ② 其它非数值写法 → 只丢这一条并告警，不连坐整场（结构层宽容）；
       * 剩下的读数若不够 requireRich 门槛，仍会被打回模型重做（理由具体）。
       */
      let numericExpr = expr;
      let text: LabReadoutSpec['text'];
      // fix15：二次校验（主进程 / 实验台）拿到的是 parse 已经归一化的 spec。
      // 旧版在这里把 `I>0` 当非法数值表达式丢掉，真机物理题的方向读数就此消失。
      const kept = normTextReadout(r.text);
      if (kept) {
        readouts.push({
          label, expr: kept.when,
          ...(r.unit === undefined ? {} : { unit: asText(r.unit, 8) }),
          ...(r.digits === undefined ? {} : { digits: clampNum(Math.round(asFinite(r.digits, 2)), 0, 4) }),
          text: kept,
        });
        continue;
      }
      const probe = compileExpr(expr, 'arith', [...paramKeys]);
      if (!probe.ok) {
        const tr = parseTextReadout(expr);
        if (tr) {
          numericExpr = tr.when;
          text = tr;
        } else {
          /**
           * fix23（线上实测）：`"(x-2)^2+(y+1)^2=r^2"`、`"-3,3,-1/3,1/3"` 这类
           * **方程 / 选项结论**本来就是老师要讲的答案，旧实现直接丢掉，
           * 于是真实场景 2 条读数全没 → requireRich 判「读数 0 条」→ 整份打回重做。
           * 现在把非数值但**确实是结论**的文本保留成静态文字读数：
           * when='1' 恒真 ⇒ 每帧显示原文；不参与任何求值、不引用参数、不算计算读数。
           * 但「sin(」这种**写坏的表达式**仍然必须丢掉 —— 它要是被当成结论显示出来，
           * 老师看到的就是一行乱码。判据见 looksLikeConclusionText()。
           */
          const shown = looksLikeConclusionText(expr) ? asText(expr, 60) : '';
          if (shown) {
            numericExpr = '1';
            text = { when: '1', yes: shown, no: '—' };
            warnings.push(`readouts[${i}]「${label}」是文字结论，已作为文字读数保留（不参与计算）`);
          } else {
            warnings.push(
              `readouts[${i}]「${label}」不是数值表达式，已忽略：${probe.error}；定性结论请写 "条件?\\"文字A\\":\\"文字B\\""`,
            );
            continue;
          }
        }
      }
      const unit = r.unit === undefined ? undefined : asText(r.unit, 8);
      const digits = r.digits === undefined ? undefined : clampNum(Math.round(asFinite(r.digits, 2)), 0, 4);
      readouts.push({
        label, expr: numericExpr,
        ...(unit ? { unit } : {}), ...(digits === undefined ? {} : { digits }),
        ...(text ? { text } : {}),
      });
    }
  }

  // —— 表达式全量编译 + 变量白名单 ——
  // Valpha-fix11：模型常在 at / points 里写 d/2 这类表达式，却忘了在 params 里声明 d。
  // 过去这会整份拒绝（「用了未声明的变量」），老师看到的就是又一个新错误。
  // 现在把未声明变量**自动补成参数**（合理默认值 + 滑块），公式不动、老师拖滑块即可调到题给值，
  // 与 fix10「丢弃坏物体」同源：结构层宽容；但表达式编译（物理公式是否正确）仍是硬校验。
  const declared = new Set<string>([...paramKeys, ...(motion?.state ?? []), 't']);
  const exprs: Array<{ where: string; src: string; mode?: 'arith' | 'cond' }> = [];
  const pushExpr = (where: string, v: ExprLike | undefined): void => {
    if (typeof v === 'string') exprs.push({ where, src: v });
  };
  for (const [i, ob] of objects.entries()) {
    for (const [axis, v] of (ob.at ?? []).entries()) pushExpr(`objects[${i}].at[${axis}]`, v);
    for (const [axis, v] of (ob.rot ?? []).entries()) pushExpr(`objects[${i}].rot[${axis}]`, v);
    for (const [axis, v] of (ob.size ?? []).entries()) pushExpr(`objects[${i}].size[${axis}]`, v);
    pushExpr(`objects[${i}].r`, ob.r);
    pushExpr(`objects[${i}].h`, ob.h);
    pushExpr(`objects[${i}].len`, ob.len);
    for (const [pi, pt] of (ob.points ?? []).entries()) {
      for (const [axis, v] of pt.entries()) pushExpr(`objects[${i}].points[${pi}][${axis}]`, v);
    }
    for (const [axis, v] of (ob.from ?? []).entries()) pushExpr(`objects[${i}].from[${axis}]`, v);
    for (const [axis, v] of (ob.to ?? []).entries()) pushExpr(`objects[${i}].to[${axis}]`, v);
    // fix14：条件显隐用 cond 模式编译（允许 I>0 / theta<30 这类比较）
    if (ob.when) exprs.push({ where: `objects[${i}].when`, src: ob.when, mode: 'cond' });
  }
  if (motion) {
    for (const [i, v] of motion.init.entries()) pushExpr(`motion.init[${i}]`, v);
    for (const [i, d] of motion.derivs.entries()) exprs.push({ where: `motion.derivs[${i}]`, src: d });
    if (motion.stop) exprs.push({ where: 'motion.stop', src: motion.stop, mode: 'cond' });
  }
  for (const [i, r] of readouts.entries()) {
    exprs.push({ where: `readouts[${i}].expr`, src: r.expr, ...(r.text ? { mode: 'cond' as const } : {}) });
  }

  const MAX_AUTO_PARAMS = 12;
  const autoAdded: string[] = [];
  for (const { where, src, mode } of exprs) {
    const c = compileExpr(src, mode ?? 'arith', [...paramKeys]);
    if (!c.ok) return { ok: false, reason: `${where} 表达式有误：${c.error}` };
    if (!strictVars) continue;
    for (const v of c.expr.vars) {
      if (declared.has(v)) continue;
      if (autoAdded.length >= MAX_AUTO_PARAMS) {
        return { ok: false, reason: `${where} 用了未声明的变量「${v}」（自动补参已达上限 ${MAX_AUTO_PARAMS}）` };
      }
      const p = guessAutoParam(v);
      autoAdded.push(v);
      params.push(p);
      paramKeys.add(v);
      declared.add(v);
      warnings.push(`已自动补充参数「${v}」（默认 ${p.def}，可在侧栏拖动调整）`);
    }
  }

  // 尺寸 / 半径至少为正数（表达式无法静态判断，交给渲染层兜底）
  for (const [i, ob] of objects.entries()) {
    if (typeof ob.r === 'number' && !(ob.r > 0)) return { ok: false, reason: `objects[${i}].r 必须大于 0` };
    if (typeof ob.h === 'number' && !(ob.h > 0)) return { ok: false, reason: `objects[${i}].h 必须大于 0` };
    if (ob.size) {
      for (const [axis, v] of ob.size.entries()) {
        if (typeof v === 'number' && v <= 0) return { ok: false, reason: `objects[${i}].size[${axis}] 必须大于 0` };
      }
    }
  }
  if (objects.length > 32) warnings.push('物体较多，低配显卡可能掉帧');
  /**
   * Valpha-fix12：读数可以没有（纯定性演示），但必须让老师说清"没有"而不是让界面
   * 永远停在「正在计算…」。`readouts` 为空时界面改显示「本题未给出读数」。
   */
  if (readouts.length === 0) warnings.push('本题没有给出可计算的读数（readouts 为空）');

  /**
   * fix14：生产链路的「真实验」验收（requireRich）。
   *
   * 只校验**结构**，不夹带任何学科假设：数学立体几何、化学分子、物理磁场一视同仁。
   * 之所以放到表达式编译之后，是因为「读数是否真的引用题目参数」要用到 declared。
   *
   * 四条都是拿真机截图换来的：
   *  · ≥4 实体：fix12 只要求 ≥1，真机上就出现「坐标网格 + 一根红线 + 一行文字」；
   *  · ≥3 种 kind：防「所有题都用同一堆同类物体」，这是「每道题不一样」的可判定下界；
   *  · ≥2 条读数：只有一条等于没有对照，学生看不出规律；
   *  · 至少一条读数引用 params：防模型把读数写成常数冒充计算（界面会一直显示同一个数）。
   *
   * 失败不是静默降级：reason 会由 runAiScene 回灌模型，让它按这道题重画。
   */
  if (requireRich) {
    const richSolids = objects.filter((ob) => SOLID_KINDS.includes(ob.kind));
    let referencesParam = false;
    for (const r of readouts) {
      const c = r.text ? compileExpr(r.text.when, 'cond', [...paramKeys]) : compileExpr(r.expr, 'arith', [...paramKeys]);
      if (c.ok && [...c.expr.vars].some((v) => paramKeys.has(v))) {
        referencesParam = true;
        break;
      }
    }
    const gaps: string[] = [];
    const labelCount = objects.filter((ob) => ob.kind === 'label').length;
    const volumeKinds = ['box', 'sphere', 'cylinder', 'plane'];
    if (richSolids.length < 4) gaps.push(`实体只有 ${richSolids.length} 个（至少 4 个）`);
    // fix15：只有线 / 箭头 / 文字时画面是「示意图」而不是「实验」，学生看不出题目里的实体。
    if (!objects.some((ob) => volumeKinds.includes(ob.kind))) {
      gaps.push('缺少体/面类实体（sphere / cylinder / box / plane 至少 1 个），不能只画线和箭头');
    }
    if (usedKinds.size < 3) gaps.push(`只用了 ${usedKinds.size} 种组件（至少 3 种，如 polyhedron + arc + measure）`);
    if (readouts.length < 2) gaps.push(`读数只有 ${readouts.length} 条（至少 2 条）`);
    if (!referencesParam) gaps.push('读数表达式没有引用任何题目参数（不能写常数冒充计算）');
    // fix15：真机物理题 41 个物体里 21 个是 label，画面成了「一堆文字糊在原点」。
    // 文字只能解释几何，不能替代几何 —— 这是「具象化」的可判定下界。
    // fix23：**不再因为多几个文字标签就整份打回模型重做**。这只是排版问题，
    // 本地裁掉多余 label 即可；线上实测单摆那份场景就是「label 5 个压过 3 个实体」
    // 被拒，老师白等了一整轮视觉模型调用。裁剪只动文字，不动任何题目几何。
    if (labelCount > richSolids.length * 1.5) {
      const keep = Math.max(1, Math.floor(richSolids.length * 1.5));
      let seenLabel = 0;
      const trimmed = objects.filter((ob) => ob.kind !== 'label' || ++seenLabel <= keep);
      const removed = objects.length - trimmed.length;
      objects.splice(0, objects.length, ...trimmed);
      if (removed > 0) warnings.push(`已自动收起 ${removed} 个多余文字标签，让几何露出来`);
    }
    if (gaps.length > 0) {
      return {
        ok: false,
        reason: `场景不够像这道题的实验：${gaps.join('；')}。请按题目本身的几何/结构重新组合组件（可用复合原语 polyhedron / lattice / curve / surface / field / glyph / ring / arc / measure），并给出引用题目参数的读数`,
      };
    }
  }

  const builtSpec: LabSceneSpec = {
    version: 1, title, subject, brief, principle, hint, params, objects, motion, readouts,
    // 模型明确判成 3D 时把结论留在 spec 里（老师要求「按题智能判断视图」，
    // 不该被本地悄悄丢掉）；老场景不写 view 仍按 3D 处理，零迁移。
    ...(o.view === '3d' ? { view: '3d' as const } : {}),
    ...(drags.length > 0 ? { drags } : {}),
    expanded: true,
  };
  return {
    ok: true,
    // expanded:true 让后续两次校验（主进程 recheck / 渲染层 strictVars）走展开上限，
    // 并且不再重复展开复合原语 —— 同一份 spec 校验 N 次结果必须一致。
    // 注：死控件剔除不在这里做（这里也是 recheck 入口，重复剔除会误删救援层保留的合法参数），
    // 统一在 parseLabSceneSpec 解析边界只跑一次（见下方）。
    spec: builtSpec,
    warnings,
  };
}

/** 从一段可能夹着解释文字 / 代码块的回复里，取出所有花括号平衡的 JSON 对象 */
function balancedJsonObjects(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < text.length; j += 1) {
      const c = text[j]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === '{') depth += 1;
      else if (c === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push(text.slice(i, j + 1));
          i = j;
          break;
        }
      }
    }
  }
  // Valpha-fix11：再补一个「最外层贪心」候选（首个 { 一直到**文本结尾**）。
  // 场景 JSON 里常嵌着平衡的小对象（如 params 里的某个参数对象 / objects 里已写完的物体），
  // 它们会被当成候选、却因「缺少 title」被拒；max_tokens 截断时外层根本没有闭合的 }。
  //
  // 这里刻意**不**用 `lastIndexOf('}')` 收尾：截断往往发生在外层最后一个平衡小对象之后
  // （objects 第二个物体写到一半），按「末个 }」切会把截断点之后的残句整段丢掉 ——
  // JSON 看起来合法了，物体却被静默吞掉，老师看到的是「生成成功，但讲台上的球没了」。
  // 取到结尾再交给 closeUnclosedJson 补括号，才能把截断前缀里已经写全的物体都救回来。
  const a0 = text.indexOf('{');
  if (a0 !== -1) {
    const greedy = text.slice(a0);
    if (greedy && !out.includes(greedy)) out.push(greedy);
  }
  return out;
}

/**
 * 剥掉字符串之外的 // 行注释与 /* 块注释；字符串内部的照常保留。
 * 注释未闭合等无法安全确定边界时返回 null（由调用方放弃修复，不强行改）。
 */
function stripExternalComments(src: string): string | null {
  let out = '';
  let inStr = false;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]!;
    if (inStr) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) inStr = false;
      continue;
    }
    if (c === '"' || c === "'") {
      inStr = true;
      quote = c;
      out += c;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      if (i >= src.length) return null;
      i += 1; // 跳过闭合的 '/'
      continue;
    }
    out += c;
  }
  return out;
}

/** 去掉对象 / 数组末尾紧跟的尾随逗号：{ "a":1, } → { "a":1 } */
function stripTrailingCommas(src: string): string {
  return src.replace(/,(\s*[}\]])/g, '$1');
}

/**
 * 兜底修复：把模型漏加引号的「裸表达式 / 裸标识符 / 裸 key」补成合法 JSON 字符串。
 *
 * 这是「回复里没有可用的场景 JSON」最高频的真因——模型把表达式裸奔了，例如
 * `{"at":[d,0,0]}` 或 `{"at":[d/2,r,0]}`，JSON.parse 会直接报 `Unexpected token 'd'`。
 * 表达式本就该写成字符串（`"d"` / `"d/2"`），这里在 JSON.parse 失败后才触发，
 * 对已经合法的 JSON 零影响。
 */
function quoteBareExpressions(src: string): string {
  const isWs = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
  const isIdentStart = (c: string) => /[A-Za-z_$]/.test(c);
  const literals = new Set(['true', 'false', 'null', 'NaN', 'Infinity']);
  /** 结构符：它们不是表达式的一部分 */
  const isStruct = (c: string) => c === '{' || c === '}' || c === '[' || c === ']' || c === ':' || c === ',';
  let out = '';
  let lastStruct = '';
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i]!;
    // 字符串原样跳过（内部的 , : [ ] 都不是结构）
    if (c === '"' || c === "'") {
      const q = c;
      let j = i + 1;
      let esc = false;
      while (j < n) {
        const d = src[j]!;
        if (esc) esc = false;
        else if (d === '\\') esc = true;
        else if (d === q) break;
        j += 1;
      }
      out += src.slice(i, Math.min(j + 1, n));
      i = j + 1;
      continue;
    }
    if (isStruct(c)) {
      out += c;
      lastStruct = c;
      i += 1;
      continue;
    }
    if (isWs(c)) {
      out += c;
      i += 1;
      continue;
    }
    // 裸 key：标识符后紧跟 : → 补成 "key"
    if (isIdentStart(c)) {
      let j = i;
      while (j < n && !(/[,}\]:\s"']/.test(src[j]!))) j += 1;
      const word = src.slice(i, j);
      let k = j;
      while (k < n && isWs(src[k]!)) k += 1;
      if (src[k] === ':') {
        out += '"' + word + '"';
        i = j;
        continue;
      }
    }
    /**
     * 值位置的裸表达式：**整段**扫描后统一加引号。
     *
     * ## 为什么不能逐个标识符补（fix12 修的就是这个）
     *
     * 旧实现遇到标识符就补一次引号，于是 `"at":[-r,0,0]` 变成 `"at":[-"r",0,0]` ——
     * 比原文更坏，JSON 直接非法。真机上模型极爱写 `[-r,0,0]`（把参数名当变量），
     * 这条一炸，正确性再好的场景也进不来。
     *
     * 现在从当前位置一直吃到「深度 0 的结构符 / 换行」为止，
     * 把 `-r`、`d/2`、`max(0,sin(x))`、`2*pi*r` 当作一个整体加引号；
     * 纯数字与 true/false/null 不碰（它们是合法 JSON 值）。
     */
    const atValueStart = lastStruct === ':' || lastStruct === '[' || lastStruct === ',';
    if (atValueStart) {
      let j = i;
      let depth = 0;
      while (j < n) {
        const d = src[j]!;
        if (d === '(' || d === '[') depth += 1;
        else if (d === ')' || d === ']') {
          if (depth === 0) break;
          depth -= 1;
        } else if (depth === 0 && (d === ',' || d === '}' || d === '\n' || d === '\r')) break;
        j += 1;
      }
      const word = src.slice(i, j).trim();
      if (word && literals.has(word)) {
        out += word;
        i = j;
        continue;
      }
      if (word && /[A-Za-z_]/.test(word)) {
        out += '"' + word + '"';
        i = j;
        continue;
      }
      // 纯数字：整段吐出，别逐字符绕圈
      if (word) {
        out += word;
        i = j;
        continue;
      }
    }
    out += c;
    i += 1;
  }
  return out;
}

/**
 * 截断兜底：模型输出被 max_tokens 截断时，末尾的 `]` / `}` 会缺失。
 * 这里数一遍未闭合的括号（字符串内的不算），在末尾补上；顺带收尾悬挂的逗号/冒号/未闭合字符串。
 * 已平衡时返回 null（表示不需要修）。宁可少几个装饰物，也别让整场实验作废。
 */
function closeUnclosedJson(src: string): string | null {
  const stack: string[] = [];
  let inStr = false;
  let q = '';
  let esc = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === q) inStr = false;
      continue;
    }
    if (c === '"' || c === "'") {
      inStr = true;
      q = c;
      continue;
    }
    if (c === '{' || c === '[') stack.push(c);
    else if (c === '}' || c === ']') stack.pop();
  }
  if (stack.length === 0) return null;
  let t = src;
  if (inStr) t += q; // 收尾未闭合的字符串
  t = t.replace(/[,\s]+$/, ''); // 去掉末尾悬挂的逗号/空白
  if (/:\s*$/.test(t)) t += 'null'; // 悬挂的 key: → 补 null
  const suffix = stack
    .reverse()
    .map((c) => (c === '{' ? '}' : ']'))
    .join('');
  return t + suffix;
}

/** 修掉 LLM 最常见的几类 JSON 语法瑕疵，返回修复后文本；无法安全修复时返回 null */
function repairJsonText(src: string): string | null {
  // 注释未闭合等极端情况不再直接放弃——退回原文继续做其余修复
  const stripped = stripExternalComments(src) ?? src;
  let t = stripTrailingCommas(stripped);
  // 单引号 JSON：仅当双引号明显更少时才整体转双引号，避免破坏字符串内部的 '
  const dq = (t.match(/"/g) ?? []).length;
  const sq = (t.match(/'/g) ?? []).length;
  if (sq > dq) t = t.replace(/'/g, '"');
  // 裸表达式兜底：把漏加引号的表达式/标识符补成字符串（"at":[d,0,0] → "at":["d",0,0]）
  t = quoteBareExpressions(t);
  // 截断兜底：补齐 max_tokens 用尽时缺失的 ] / }（在裸表达式补引号之后做，避免误判）
  const closed = closeUnclosedJson(t);
  if (closed !== null) t = closed;
  return t;
}

/**
 * 宽松解析：先标准 JSON.parse，失败再尝试修掉注释 / 尾随逗号 / 单引号后重试。
 * 成功返回 value；失败返回标准 parse 的错误信息（用于给用户定位）。
 */
function looseParseJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e1) {
    const std = e1 instanceof Error ? e1.message : String(e1);
    const fixed = repairJsonText(text);
    if (fixed === null) return { ok: false, error: std };
    try {
      return { ok: true, value: JSON.parse(fixed) };
    } catch {
      return { ok: false, error: std };
    }
  }
}

/**
 * Vbeta-fix11：动态仿真失控检测。
 *
 * 模型偶尔会把真实极端常量（电子电荷 e≈1.6e-19、电子质量 m≈9.1e-31）直接塞进 motion
 * 导数，或忘了让周期驱动依赖 t（写成恒定加速度），导致 RK4 积分出的速度 / 位移以
 * 1e11~1e31 量级单调发散——画面里电子瞬间飞出宇宙、读数全是物理上不可能的垃圾数
 * （速度超过光速 3e8、位移远超板间距）。这类题物理没算错，但仿真尺度失控，教学上一文不值。
 *
 * 做法：干跑一段仿真（最多 ~8 秒、约 160 步），跟踪所有读数与状态分量的最大绝对值，
 * 若超过物理 / 几何合理上界则判为失控，返回中文告警（拼进实验说明，老师看得到）。
 */
const C_LIGHT = 2.998e8;
function checkMotionRunaway(spec: LabSceneSpec): string | null {
  if (!spec.motion || spec.motion.state.length === 0) return null;
  const params: Record<string, number> = {};
  for (const p of spec.params) params[p.key] = typeof p.def === 'number' ? p.def : Number(p.def);
  let state = initialSceneState(spec, params);
  let t = 0;
  const dt = 0.05;
  const STEPS = 160;
  let maxAbs = 0;
  for (let i = 0; i < STEPS; i += 1) {
    state = advanceScene(spec, params, state, t, dt);
    t += dt;
    const ro = sceneReadouts(spec, params, state, t);
    let local = 0;
    for (const r of ro) {
      const v = typeof r.value === 'number' ? Math.abs(r.value) : 0;
      if (v > local) local = v;
    }
    for (const s of state) {
      const v = Number.isFinite(s) ? Math.abs(s) : 0;
      if (v > local) local = v;
    }
    if (local > maxAbs) maxAbs = local;
    // 已经明显失控，无需继续空跑
    if (maxAbs > 1e10) break;
  }
  if (maxAbs > 1e8) {
    const mag = maxAbs.toExponential(1);
    return (
      `仿真量级疑似失控：运动方程产生的速度/位移达到 ${mag} 量级` +
      `（速度超过光速、位移远超场景尺度都是不可能的）。` +
      `常见原因是 motion 导数误用了真实极端常量（如电子电荷 e、电子质量 m），` +
      `或周期驱动漏写了随 t 变化的项（如 cos(2*pi*t/T)）。` +
      `建议改用示意归一化参数（加速度幅值 a0=1~20、周期 T 用秒），并让驱动随时间交变。`
    );
  }
  return null;
}

/**
 * 解析模型回复 → 场景 spec。
 *
 * 与 fix5 的 `parseAiLabPick` 一样先做代码特征拒绝，但**不再要求 id 命中白名单**——
 * 这正是老师指出的问题：题目是斜面加滑轮，白名单只会给单摆。现在换成语义校验：
 * 结构合法、表达式可编译、变量都声明过、数量和数值有界。
 */
export function parseLabSceneSpec(
  raw: string,
  opts: { requireRich?: boolean; rescuePlane?: boolean } = {},
): SceneParseResult {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, reason: '模型没有回复内容' };
  const cleaned = raw.replace(/```(?:json|javascript|js)?/gi, '').trim();
  /**
   * Vbeta-fix5：只拦「真的能执行的代码构造」，不再按裸单词枪毙整份回复。
   *
   * 旧守卫写了 `\bfunction\b`，结果 `Graph of quadratic function y = a*x^2 ...`
   * 这种**初中数学最常见的英文题干**被整份拒绝 —— 老师要求「任何理科题目都
   * 能拿出题目」，英文函数题也算。这里把 function 收紧到函数定义形态：
   *   `function(` / `function* ` / `function f(x) {` / `function{`
   * 而 `quadratic function`、`the function f(x) = ...`（数学表述，没有函数体）
   * 都不再命中。其余标记 / eval / new Function / import / require 保持原样。
   *
   * 安全边界不在这条正则上：所有文本都过 stripMarkup，SVG 由 lab-plane.ts
   * 本地生成，表达式只走 compileExpr，全链路没有 eval / new Function，
   * 所以「放行一个英文单词」不等于「放行一段可执行代码」。
   */
  const CODE_SMELLS: readonly RegExp[] = [
    /\bfunction\s*(?:\*|\(|\{)/,
    /\bfunction\s+[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{/,
    /=>/,
    /<script/i,
    /<svg/i,
    /<html/i,
    /eval\s*\(/i,
    /new\s+Function/i,
    /javascript:/i,
    /import\s+/i,
    /require\s*\(/i,
  ];
  if (CODE_SMELLS.some((re) => re.test(cleaned))) {
    return { ok: false, reason: '回复里含代码或标记语言，已拒绝（只接受声明式场景 JSON）' };
  }
  const candidates = balancedJsonObjects(cleaned);
  if (candidates.length === 0) {
    const head = cleaned.slice(0, 160).replace(/\s+/g, ' ');
    return {
      ok: false,
      reason: `回复里没有 JSON 对象（模型没有输出 JSON；常见原因：模型把内容写成了自然语言、或吐了思考过程而没给 JSON）。开头：${head}`,
    };
  }
  const reasons: string[] = [];
  const parseErrors: string[] = [];
  let bestParseErr = '';
  for (const text of candidates) {
    const p = looseParseJson(text);
    if (!p.ok) {
      parseErrors.push(p.error);
      bestParseErr = p.error;
      continue;
    }
    /**
     * Vbeta-fix2：视图纠偏只在**生产生成链路显式开启**（runAiScene 的云端 / 本地两处
     * 传 rescuePlane:true）。校验层本身默认不开 —— 否则历史回归样本里那些正确的 3D
     * 场景（磁场题、单摆、方程结论）会因为文本里顺带出现「电阻 / 动点 / 三角形」
     * 被误判成 2D，把 objects 清空，等于用兜底逻辑毁掉正常结果。
     *
     * 开启后覆盖云端生成、社区精确命中、同题缓存、本地直连四条入口：线上云端 system
     * 仍是纯 3D 规范，模型 / 旧缓存仍可能给电路题吐 3D 空壳，rescueSceneView() 按题意
     * 换成可拖 2D 图，模型算好的参数与读数原样复用。已是 2D 或实质立体场景不干预。
     */
    /**
     * Vbeta-fix6：先按题干剔除凭空造的参数（题目写「不计重力」却给 g、
     * 「沿垂直于电场方向射入」却给初始角 θ），再做视图纠偏与校验。
     * 纯本地、只动 params，读数表达式一个字不改。
     */
    const pruned = pruneSceneParams(p.value);
    const rescue = opts.rescuePlane === true ? rescueSceneView(pruned.scene) : null;
    const r = validateLabSceneSpec(rescue ? rescue.scene : pruned.scene, {
      requireRich: opts.requireRich,
      rescued: !!(rescue && rescue.rescued),
    });
    if (r.ok) {
      // Vbeta-fix9：死控件剔除**只在这里做一遍**（解析边界），不在 validateLabSceneSpec 里做 ——
      // 后者也是主进程 / 渲染层 recheck 的入口，重复剔除会误删救援层为「平行板题保留板长 L」这类合法参数。
      // 救援重建的场景（rescueSceneView 已按题精选过 params）跳过，尊重其保留意图。
      let spec = r.spec;
      const auditWarn: string[] = [];
      if (!rescue?.rescued) {
        const bt = [r.spec.brief, r.spec.principle, r.spec.hint].filter((x) => typeof x === 'string').join(' ');
        const dead = removeDeadParams(spec, bt);
        if (dead.removed.length) {
          auditWarn.push(`已移除 ${dead.removed.length} 个无用参数（不被任何读数或几何引用，且题干未提及）：${dead.removed.join('、')}`);
          spec = dead.spec as unknown as LabSceneSpec;
        }
        // Vbeta-fix11：动态仿真失控检测（真实极端常量 / 周期驱动漏写 t 依赖都会触发）
        const runaway = checkMotionRunaway(spec);
        if (runaway) auditWarn.push(runaway);
      }
      const extra = [
        ...(rescue?.rescued ? [rescue.reason] : []),
        ...(pruned.dropped.length ? [`已按题干去掉无关参数：${pruned.dropped.join('、')}`] : []),
        ...auditWarn,
      ];
      const finalResult = { ...r, spec, warnings: [...r.warnings, ...extra] };
      return finalResult;
    }
    reasons.push(r.reason);
  }
  /**
   * 至少有一条能通过「JSON 语法」→ 给出首个**具体**原因。
   *
   * 但不能无脑取 `reasons[0]`：候选里混着嵌套的小对象（`{"kind":"axes"}` 这种），
   * 它们天然「缺少 title」，会把真正有用的错误（`objects[1].at[2] 表达式有误`）盖掉 ——
   * 老师看到的就永远是「缺少 title」，完全不知道该改哪儿。
   * 所以优先报「最外层那条」的具体问题：凡是提到字段/表达式/结构的都优先，
   * 「缺少 title」「至少要有一个物体」这类**残缺片段**的典型抱怨放最后兜底。
   */
  if (reasons.length > 0) {
    const specific = reasons.find((r) => !/缺少 title|至少要有一个物体/.test(r));
    return { ok: false, reason: specific ?? reasons[reasons.length - 1]! };
  }
  // 全都是语法层面解析不过（注释 / 尾随逗号 / 单引号 / 截断）→ 给出片段，便于定位真因
  const sample = candidates[0]!.slice(0, 160).replace(/\s+/g, ' ');
  return {
    ok: false,
    reason: `模型返回的 JSON 语法有误（常见原因：含 // 注释、尾随逗号、或用了单引号）。最像 JSON 的片段：${sample}${bestParseErr ? `（${bestParseErr}）` : ''}`,
  };
}

/**
 * 给模型的系统提示词。
 *
 * 一条实际经验：示例比规则有效。所以这里给了一个完整的「斜面木块」例子，
 * 并且把可用函数、坐标约定、数值范围都写死，减少它自由发挥的空间。
 */

/** 从单一事实源 LAB_OBJECT_KINDS 生成提示词里的 kind 速查表，避免手敲两份导致漂移。 */
const LAB_OBJECT_KINDS_HELP: readonly string[] = LAB_OBJECT_KINDS.map((k) => {
  switch (k) {
    case 'box': return '· box      {kind,size:[x,y,z],at,rot,color,opacity}      —— 方块、滑块、底座';
    case 'sphere': return '· sphere   {kind,r,at,color}                           —— 质点、原子、测量点';
    case 'cylinder': return '· cylinder {kind,r,h,at,rot,color}                    —— 导线、杆、键、柱';
    case 'plane': return '· plane    {kind,size:[w,h,0.05],at,rot,color,opacity} —— 斜面板、纸面、截面';
    case 'line': return '· line     {kind,points:[[x,y,z],...],color}           —— 折线、棱、轨迹、光线';
    case 'arrow': return '· arrow    {kind,from:[x,y,z],to:[x,y,z],color}       —— 力、速度、矢量、电流';
    case 'label': return '· label    {kind,text:"mg",at,color,when:"I>0"}        —— 文字/符号标注，when 条件显隐';
    case 'axes': return '· axes     {kind,len:3}                                —— 坐标轴线';
    default: return '';
  }
}).filter((s) => s.length > 0);

/** 所有可用 kind（基础 8 + 复合 9），单一事实源拼出，模型不用猜 */
const ALL_KINDS_LINE = [...LAB_OBJECT_KINDS, ...COMPOSITE_KINDS].join(' / ');

/** fix15：函数清单与别名都从编译器单一事实源生成，模型写 arccos / tg / ACOS 都能落地 */
const EXPR_FN_LINE = EXPR_FUNCTION_NAMES.join(' ');
const EXPR_ALIAS_LINE = Object.entries(FN_ALIASES)
  .filter(([, std]) => EXPR_FUNCTION_NAMES.includes(std))
  .map(([alias, std]) => `${alias}→${std}`)
  .join(' ');

export function buildSceneSystemPrompt(): string {
  return [
    // Vbeta-fix1：2D/3D 判断规则与 2D 写法放在最前面，模型先决定视图再读 3D 细则
    planePromptSection(),
    '',
    '════════ 以下为 3D 场景写法（view:"3d" 时使用；view:"2d" 时不必写 objects）════════',
    '',
    '你在为中学课堂生成一个「3D 可互动实验」，用来演示屏幕上那道具体题目。',
    '你不是在写代码，也不输出任何 HTML / SVG / JavaScript。你只输出一份 JSON，',
    '由本地程序解析后真实渲染（Three.js）并用数值积分求解。',
    '',
    '【第一原则：为这道具体的题实时生成，不是从模板里挑】',
    '不要输出实验 id、不要选内置实验、不要照抄任何清单。屏幕上是什么题，就用下面的组件',
    '把它**这道题目独有的几何结构与数量关系**搭出来。同一套组件换一道题就该长得不一样；',
    '把不同题目都画成「一根线 + 一行文字」或同一个套路，会被判为不合格并退回重做。',
    '',
    '【必须同时满足，否则整份作废并退回重做】',
    '1. 展开后至少 4 个实体物体（axes / label 不算实体）。',
    '2. 至少 3 种不同的 kind（跨学科中立组件任选，见下表）。',
    '3. 至少 2 条 readouts，且其中至少一条表达式必须引用 params 里的题目参数——不许写常数冒充计算。',
    '4. title / brief / principle / hint 必须写这道屏幕上的题，不许写通用说明书。',
    '5. 画面以**实体几何**为主：至少 1 个体/面类物体（sphere / cylinder / box / plane），',
    '   label 只留 4~6 个关键标注、数量不得超过实体数；文字标签不能替代几何。',
    '6. 坐标必须让题目的关键结构在画面上分得开（见下面「示意单位」，这是最容易画糊的一条）。',
    '',
    '只输出一个 JSON 对象，除此之外不要任何文字、不要思考过程：',
    '· 不要输出解释文字、不要输出思考 / reasoning 过程（如「好的，我来分析这道题…」）',
    '· 不要用 // 或 /* */ 注释，不要使用尾随逗号（如 { "a":1, } 的逗号）',
    '· 所有字符串必须用双引号，不要用单引号',
    '· 数值与表达式必须写成双引号字符串：正确 "at":["d",0,0]、"at":["d/2","r",0]；错误 "at":[d,0,0]、"at":[d/2,r,0]（漏引号整份作废）',
    '· 凡在 at / points / from / to / size / 读数表达式里用到的字母变量（如 d、r、m、v、I、θ 的英文名），必须先在 params 里声明（key/label/min/max/step/def）；否则程序会按默认值自动补参，数值可能不是你想要的',
    '· 不要用 Markdown 代码块（```json … ```）包裹，直接输出花括号开始的 JSON',
    '{',
    '  "title": "不超过 20 字的实验名",',
    '  "subject": "physics | math | chemistry | biology",',
    '  "brief": "一句话说清这道题在问什么",',
    '  "principle": "用到的公式/原理",',
    '  "hint": "课堂上怎么操作最直观",',
    '  "params": [{"key":"theta","label":"倾角 θ","min":5,"max":70,"step":1,"def":30,"unit":"°"}],',
    '  "objects": [ ... ],',
    '  "motion": { "state":["s","v"], "init":[0,0], "derivs":["v","g*(sin(theta)-mu*cos(theta))"] },',
    '  "readouts": [{"label":"加速度","expr":"g*(sin(theta)-mu*cos(theta))","unit":"m/s²"}]',
    '}',
    '',
    `全部可用 kind（${ALL_KINDS_LINE}），只用这些标准词，不要自造：`,
    '',
    '■ 基础图元（几何与拓扑由你给）：',
    ...LAB_OBJECT_KINDS_HELP,
    '',
    '■ 通用构造原语（学科中立；一个原语会自动展开成几十个基础物体，仍可随参数实时变化）：',
    ...COMPOSITE_HELP,
    '',
    '· 坐标轴线用 axes 而不是 axis；文字标注用 label 而不是 text；矢量用 arrow 而不是 vector。',
    '  常见错写（axis / vector / text / point / rect 等）会被自动映射到最近的标准词；实在映射不上的物体会被忽略，而不是整份失败。',
    '· 复合原语 fields 里的数值同样可写成表达式字符串（如 "r":"a/2"、"u0":"-L"），会随参数滑块实时重算。',
    '',
    '【跨学科示例：示范「怎么按题组合」，不是题型对照表，不要照抄】',
    ...COMPOSITE_EXAMPLES,
    '',
    '数值与表达式规则：',
    '1. 任何数值字段都可以写成表达式字符串，可用变量 = params 里的 key + motion.state 里的变量 + t。',
    `2. 可用函数（编译器单一事实源）：${EXPR_FN_LINE}；常量 pi e mu0 eps0 c G k h，布尔 true/false 当 1/0。`,
    `   常见别名自动归一：${EXPR_ALIAS_LINE}；写 ArcCos / ACOS 也认。未知函数会被拒绝，不要自造函数名。`,
    '3. 表达式里不能有属性访问、函数定义、字符串、分号。**变量名必须与 params/state 完全一致**，写错整份会作废。',
    '4. 角度参数自己按「度」理解，但 sin/cos 里要先乘 pi/180，例如 sin(theta*pi/180)。',
    '5. 场景坐标用**示意单位**，x∈[-6,6]、y∈[-5,6]、z∈[-6,6]，y 轴向上；主体跨度约 3~6 个单位。',
    '6. 输入的 objects ≤ 24 条即可（每个复合原语会自动展开成几十个基础物体，展开后由程序限额，不要自己拆开写）；',
    '   参数 ≤ 6 个，读数 ≤ 6 条，状态变量 ≤ 4 个。',
    '7. 颜色用 #rrggbb，深色背景上要能看清（建议亮色）。',
    '',
    '【示意单位：坐标不是题目的 SI 量纲 —— 真机翻车就翻在这里】',
    '· 反面实例：题目给 r=0.1 m，模型把 A 点写成 "at":[0.1,0,0]，同时导线画了 2 个单位高，',
    '  结果 A/B 两点和 × / ⊙ 符号全挤在原点成一坨，画面只剩一根红线和一团糊字 —— 这就是「不具象」。',
    '· 正确做法：几何位置用画面尺度，关键位置之间至少相距 1 个单位（建议 1.5~3）；',
    '  题目给的真实数值（0.1 m、1.09 Å、2 A）只放进 params 的 def 和 readouts 的表达式。',
    '  例：r=0.1 m 的 A 点 → params 里 r 的 def=0.1；画面上 A 点写 "at":[2,0,0]（或 "2+2*(r-0.1)" 随滑块微动），',
    '  读数写 "4*pi*10^-7*I/(2*pi*r)"。物理正确性放在读数里，画面只负责让学生看得清。',
    '· 符号阵列（glyph / lattice / field）的格点间距 ≥ 1，不要把 4 个 × 全堆在同一坐标。',
    '· label 字号固定，坐标离太近必然互相盖住；宁可少标几个，也要让几何露出来。',
    '',
    '【动态仿真尺度：motion 的导数与读数也要「示意归一化」，否则数值会炸】',
    '· 坐标用示意单位，motion 的**数量级同样要用示意单位**，不要直接搬真实极端常量进导数。',
    '  反面：电子在交变电场中运动，若把 e=1.6e-19、m=9.1e-31 直接写进 motion 导数，',
    '  加速度会达到 1e11 量级、速度超过光速、位移远超板间距——画面里电子瞬间飞出宇宙，',
    '  读数全是物理上不可能的垃圾数。正确做法：用示意归一化参数（如「加速度幅值 a0 = 1~20」、',
    '  「周期 T」用秒），让仿真在几秒内、几单位尺度内看得清；题目要的真实数值放进 readouts 表达式。',
    '· **周期 / 交变驱动必须让导数依赖 t**，否则会退化成单向匀加速、物体一去不回。',
    '  例：交变电场里的往复运动写 "derivs":["v","a0*cos(2*pi*t/T)"]（或 a0*sign(cos(2*pi*t/T))），',
    '  电子才会来回振荡；若写成常量 "a0" 则电子一路加速飞出场景。',
    '· 简谐 / 阻尼振动同理：derivs 里必须含状态变量（如 "-kk*x"、"-bb*v"），只有常数会发散。',
    '· **参数名不要与内置常量重名**（pi e mu0 eps0 c G k h 都是被保留的内置常量）：',
    '  电子电荷用 e0 / q / qe（别用 e，会被欧拉数 e≈2.718 覆盖）、弹簧劲度用 kk / stiff（别用 k，会被玻尔兹曼常量覆盖）、',
    '  万有引力常量用 G0（别用 G）。用重名参数名会导致物理静默错乱、仿真发散，本地校验已让「声明过的参数」优先于同名常量，',
    '  但最好从源头避开。',
    '· 自检：跑一下心里预期——若 t=1s 时速度已 > 1e6、位移已 > 场景十几单位，就是量级失控，',
    '  立刻改回示意归一化参数，并改用不与内置常量重名的参数名。本地校验会检测并把「疑似失控」提示出来，但最好第一次就别写错。',
    '',
    '【「具象」的判定：学生能看出、数出题目里的东西 —— 只示范组件用法，不是题型对应表】',
    '同一个 polyhedron 既能搭正方体截面、也能搭分子骨架、还能搭晶胞；同一个 glyph 既能画 × / ⊙ 磁场、',
    '也能画正负电荷、Lewis 电子点。别记「哪科用哪个」，按这道题**真实存在的结构**自由组合：',
    '· 有顶点棱面 → 给 verts / edges / faces（画成半透明面 + 顶点球），别只画坐标轴；',
    '  有截面就再给一个 plane 或一组 faces，有二面角 / 键角就配 arc + measure。',
    '· 有原子或质点 → 用 polyhedron 的 balls:true 或 lattice 的 sphere 模式，键用 edges / line，',
    '  要能数出几个原子、几条键；不要只写一行 label「CH₄ 正四面体」。',
    '· 有场或方向分布 → 导线线圈用 cylinder + ring，方向符号用 glyph（× / ⊙ 随 I 翻转写 when + altWhen），',
    '  环形磁感线用 ring 或 field 的箭头阵列，测量点用 sphere，读数给 B / Φ / ε；',
    '  要能看出方向分布，而不是写「磁场方向如图」。',
    '· 有函数关系 → curve 画曲线、surface 画曲面，配 measure 标出题目问的那段长度 / 面积。',
    '',
    drag3DPromptSection(),
    '',
    '学科诚实性（物理 / 数学 / 化学 / 生物都适用）：',
    '· **把题目里真实存在的结构画出来**：立体几何的顶点棱面用 polyhedron，分子原子球用 polyhedron 的 balls 或 lattice，',
    '  函数图像用 curve，二元函数用 surface，磁场方向用 glyph + ring，角度用 arc，长度用 measure。',
    '  只给 axes 和 label（坐标轴 + 一行文字）会被判为「空场景」作废——学生看不到任何东西。',
    '· 不要写一行 label「磁场方向如图」就算画了磁场；也不要把化学键、键角、格点只写成文字。',
    '· **arrow 的 from→to 就是矢量真实方向**：物理按对应定律定（B = I×r 方向、速度沿切线、力按牛顿/洛伦兹），',
    '  数学按向量坐标定，化学按键的偶极方向定。真机踩过的坑：电流沿 +y、A 点在 +x，把 B 画成 +y 是错的，',
    '  右侧 A 点 B 应指向 -z（y×x = -z），左侧 B 点指向 +z。',
    '· 能用 motion 描述的运动就用 motion，不要用一堆静态物体假装在动。',
    '· 读数用 readouts 给表达式，程序会真算：物理给 B / Φ / a / v，数学给体积/夹角/周期/面积，',
    '  化学给键角/配位数/晶胞离子数，生物给螺距/碱基对数。表达式只能用已声明参数、状态变量和 t。',
    '· readouts 分两类：数值读数写普通表达式（必须能算出数字）；',
    '  方向 / 定性判断写成文本三元 "expr":"条件?\\"结论A\\":\\"结论B\\""，如',
    '  "expr":"I>0?\\"垂直纸面向里\\":\\"垂直纸面向外\\""，程序会按条件实时显示其中一条。',
    '  除这两种写法外的乱码表达式会被忽略并告警；读数不够 2 条整份仍会作废。',
    '· 题目给了具体数值（角度、棱长、键长、电流、周期…）就做成 params 并设成题目的值。',
    '· 绝不编造题目里没有的结论；演示不了的部分退一步演示最核心的关系，并在 brief 里说明。',
    '',
    '完整示例（斜面木块是否下滑；注意 s 表示沿斜面向下的位移，几何与公式自洽，满足上面 4 条硬约束）：',
    '{"title":"斜面上的木块","subject":"physics","brief":"倾角 30°、动摩擦因数 0.2 的木块是否会下滑",',
    '"principle":"a = g(sinθ − μcosθ)，临界角 θc = arctan μ","hint":"把 μ 拖到 0.58 以上，木块锁死不动",',
    '"params":[{"key":"theta","label":"倾角 θ","min":5,"max":70,"step":1,"def":30,"unit":"°"},',
    '{"key":"mu","label":"摩擦因数 μ","min":0,"max":1,"step":0.02,"def":0.2}],',
    '"objects":[',
    '{"kind":"plane","size":[7,0.15,3],"at":["-3.5*cos(theta*pi/180)","2-3.5*sin(theta*pi/180)","0"],"rot":[0,0,"theta"],"color":"#4b6b8a"},',
    '{"kind":"box","size":[0.9,0.6,0.8],"at":["-s*cos(theta*pi/180)","2-s*sin(theta*pi/180)+0.45","0"],"rot":[0,0,"theta"],"color":"#f0b060"},',
    '{"kind":"arrow","from":["-s*cos(theta*pi/180)","2-s*sin(theta*pi/180)+0.45","0"],"to":["-s*cos(theta*pi/180)","2-s*sin(theta*pi/180)-1.55","0"],"color":"#ff6b6b"},',
    '{"kind":"label","text":"mg","at":["-s*cos(theta*pi/180)+0.55","2-s*sin(theta*pi/180)-1.35","0"],"color":"#ff9f9f"},',
    '{"kind":"measure","from":["-7*cos(theta*pi/180)","2-7*sin(theta*pi/180)","0"],"to":[0,2,0],"label":"斜面 L","color":"#7fd1ff"}],',
    '"motion":{"state":["s","v"],"init":[0,0],"derivs":["v","9.8*max(0,sin(theta*pi/180)-mu*cos(theta*pi/180))"],"stop":"s>6.6"},',
    '"readouts":[{"label":"加速度","expr":"9.8*max(0,sin(theta*pi/180)-mu*cos(theta*pi/180))","unit":"m/s²"},',
    '{"label":"位移","expr":"s","unit":"m"},{"label":"速度","expr":"v","unit":"m/s"}]}',
  ].join('\n');
}

export function buildSceneUserPrompt(subjectLabel: string | null, extra: string): string {
  return [
    subjectLabel ? `当前科目是「${subjectLabel}」。` : '当前没有课表科目，按屏幕内容判断学科。',
    extra ? `补充信息：${extra}` : '',
    '请仔细读屏幕截图里的题目（题干、已知条件、所求量），为**这道具体的题**实时生成实验：',
    '第一步先判断视图并写进 JSON：电路图 / 平面几何 / 受力图 / 光路图 / 函数图像 / 流程图写 "view":"2d" 并填 plane；',
    '立体几何 / 分子构型 / 晶胞 / 三维场与双螺旋写 "view":"3d" 并填 objects。判断错视图等于整份答错。',
    '2D 场景里凡是有滑片、动点、开关、液面、可移动对象，都要在 draggables 里声明，让老师能直接在图上拖。',
    '3D 场景里凡是能动的结构（化学键长 / 键角 / 原子间距 / 动点 / 滑片），都要在顶层 drags 里声明，',
    '老师能直接拖 3D 图上的黄色手柄；被拖的参数要同时被物体坐标表达式与读数引用，拖了才看得见变化。',
    '先判断学科（物理 / 数学 / 化学 / 生物），再按题目独有的结构挑组件组合，不要套用任何固定实验。',
    '立体几何画顶点棱面与截面，分子画原子球与键角，函数画曲线或曲面，磁场画圆环与方向符号——',
    '画面必须由这道题决定，换个题就该是另一套结构。',
    '坐标用示意单位：题目里的 0.1 m / 1.09 Å / 2 A 放进 params 与读数公式，画面上关键点之间隔开 1~3 个单位，',
    '别把真实量纲直接当坐标，否则所有点会挤在原点糊成一团；label 只留 4~6 个关键标注，让几何露出来。',
    '参数取题目给的数值，读数对应题目所求并引用参数，物体摆成题目独有的几何关系。',
    '如果屏幕上不是具体题目而是一个知识点，就围绕这个知识点生成最能说明它的实验。',
    '只输出 JSON 对象，不要输出实验 id 或任何清单选择。',
  ]
    .filter(Boolean)
    .join('\n');
}
