/**
 * 学科中立的复合几何原语（Valpha-fix14）。
 *
 * ## 为什么是「复合原语」而不是「实验模板」
 *
 * fix13 走了弯路：把按题生成改成「从 11 个内置实验里挑一个」，结果每道题都是同一个
 * 线框电磁感应，只换标题和参数。老师两句话把问题钉死了：
 *   「你所谓让 AI 生成的实验都是一样的？！」
 *   「我说了是让 AI 实时生成！不是你搞一个示例实验！」
 *
 * 所以这里**没有任何题型 → 实验的映射表**。模型仍然每道题实时写一份 JSON，
 * 只是手里的积木从 8 种基本体扩展到「8 种基本体 + 9 种通用构造原语」。
 * 这些原语刻意用学科中立的名字（polyhedron / lattice / curve / surface / field /
 * glyph / ring / arc / measure），因为同一块积木要能被四个学科拿来搭不同的东西：
 *
 *   polyhedron  数学：棱柱/棱锥/截面/二面角   化学：配位多面体、分子骨架   生物：病毒衣壳
 *   lattice     数学：格点、数列点阵           化学：晶格原子、电子式       物理：探针点阵
 *   curve       数学：函数图像、参数方程       物理：抛体轨迹、波形、势能    生物：增长曲线
 *   surface     数学：二元函数曲面、等高线     物理：势能面                 化学：电子云/轨道
 *   field       物理：电场/磁场/流速场         数学：梯度场、方向场
 *   glyph       物理：× ⊙ 磁场方向、正负电荷   化学：Lewis 电子式、电荷标注
 *   ring        物理：磁感线、圆轨道           数学：圆周、截面圆、极坐标   化学：苯环
 *   arc         数学：几何角、二面角           化学：键角                   物理：入射角/折射角
 *   measure     数学：棱长、距离               化学：键长                   物理：力臂、半径
 *
 * ## 为什么在校验层展开、不碰 Three.js
 *
 * 每个原语都在 `validateLabSceneSpec` 里**降级成基础物体**（line / sphere / cylinder /
 * arrow / label），渲染层 `generated-scene.ts` 除条件显隐外零改动。这样：
 *  - 表达式、读数、motion 全部复用既有安全链路（无 eval、变量白名单、自动补参）；
 *  - 展开产生的坐标仍是含参数/状态变量的表达式字符串，拖滑块时几何实时变化；
 *  - WebGL 验收过的渲染路径不动，风险收敛在纯函数里。
 *
 * ## 输出形态
 *
 * `normComposite()` 返回的是**原始物体描述**（Record），调用方再逐个喂给
 * `normObject()` 走标准归一化 —— 展开产物与模型直接写的基础物体受同一套校验，
 * 也避免 `lab-primitives` 反向依赖 `lab-scene` 的类型造成循环 import。
 */

/** 复合原语 kind（学科中立；与 lab-scene 的 8 种基础 kind 并列） */
export type CompositeKind =
  | 'polyhedron'
  | 'lattice'
  | 'curve'
  | 'surface'
  | 'field'
  | 'glyph'
  | 'ring'
  | 'arc'
  | 'measure';

export const COMPOSITE_KINDS: readonly CompositeKind[] = [
  'polyhedron', 'lattice', 'curve', 'surface', 'field', 'glyph', 'ring', 'arc', 'measure',
];

/** 复合原语近义词：模型爱用的学科词一律归一到中立原语，不整份丢弃 */
export const COMPOSITE_ALIASES: Readonly<Record<string, CompositeKind>> = {
  polyhedra: 'polyhedron', mesh: 'polyhedron', solid: 'polyhedron', prism: 'polyhedron',
  pyramid: 'polyhedron', poly: 'polyhedron', framework: 'polyhedron', skeleton: 'polyhedron',
  grid3d: 'lattice', pointcloud: 'lattice', points: 'lattice', array: 'lattice',
  crystal: 'lattice', lattice3d: 'lattice', scatter: 'lattice', atomarray: 'lattice',
  functiongraph: 'curve', plot: 'curve', graph: 'curve', trajectory2: 'curve',
  paramcurve: 'curve', parametric: 'curve', wave: 'curve', waveform: 'curve',
  funcgraph: 'curve',
  meshsurface: 'surface', grid: 'surface', heightfield: 'surface',
  parabolic: 'surface', contour: 'surface', topography: 'surface',
  vectorfield: 'field', fieldlines: 'field', arrows: 'field', arrowgrid: 'field',
  symbols: 'glyph', symbolarray: 'glyph', marks: 'glyph', signs: 'glyph',
  crossdot: 'glyph', chargedots: 'glyph',
  circle: 'ring', circles: 'ring', concentric: 'ring', orbit: 'ring', loop: 'ring',
  torus: 'ring', ringarray: 'ring',
  angle: 'arc', anglearc: 'arc', anglemark: 'arc',
  dimension: 'measure', distance: 'measure', dimline: 'measure', ruler: 'measure',
};

export function normalizeCompositeKind(raw: unknown): CompositeKind | null {
  if (typeof raw !== 'string') return null;
  const k = raw.trim().toLowerCase().replace(/[\s_-]/g, '');
  if ((COMPOSITE_KINDS as readonly string[]).includes(k)) return k as CompositeKind;
  return COMPOSITE_ALIASES[k] ?? null;
}

/** 展开规模硬上限：防止模型要一个 100×100 点阵把渲染拖死 */
const MAX_CELLS = 64;
const MAX_VERTS = 24;
const MAX_EDGES = 48;
const MAX_FACES = 12;
const MAX_SEGMENTS = 64;
const MAX_GRID = 20;
const MAX_EXPR_LEN = 300;

type Raw = Record<string, unknown>;
type Vec = readonly unknown[];

export interface CompositeResult {
  ok: boolean;
  objects: Raw[];
  reason?: string;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function text(v: unknown, max: number, fallback = ''): string {
  if (typeof v !== 'string') return fallback;
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

/** 数字或表达式字符串 → 可安全拼接的表达式片段（一律加括号） */
function ex(v: unknown, fallback: number): string {
  if (typeof v === 'number' && Number.isFinite(v)) return `(${v})`;
  if (typeof v === 'string' && v.trim() && v.length <= MAX_EXPR_LEN) return `(${v.trim()})`;
  return `(${fallback})`;
}

function vec3(v: unknown, fallback?: Vec): [string, string, string] | null {
  if (!Array.isArray(v) || v.length !== 3) {
    if (!fallback) return null;
    return [ex(fallback[0], 0), ex(fallback[1], 0), ex(fallback[2], 0)];
  }
  return [ex(v[0], 0), ex(v[1], 0), ex(v[2], 0)];
}

/**
 * 把表达式里的自变量（x / y / u / px / py / pz）替换成采样表达式。
 *
 * 必须**单次扫描**：先替换 x 再替换 y，会把刚插进去的采样式里出现的 y 二次替换，
 * 生成 `((...y...))` 套娃，表达式编译器直接报错。用一条联合正则一次替换完就没这问题。
 */
function substitute(src: string, vars: Readonly<Record<string, string>>): string {
  const keys = Object.keys(vars);
  if (keys.length === 0) return src;
  const re = new RegExp(`\\b(${keys.join('|')})\\b`, 'g');
  return src.replace(re, (m) => vars[m] ?? m);
}

/**
 * 单项常量折叠：系数为 0 直接省项，纯数字基向量直接乘开。
 *
 * 不这么做的话，一个 3×3 点阵会展开出 `(0)+(0)*(1)+(0)*(0)+(0)*(0)` 这种串，
 * 再被 field / measure 二次嵌套就会撞上表达式编译器的长度上限（MAX_SRC）。
 * 折叠后同一位置只剩 `(0)`，既短又更不容易在编译期出错。
 */
function term(coeff: number, base: string): string | null {
  if (coeff === 0) return null;
  const m = /^\((-?\d+(?:\.\d+)?)\)$/.exec(base);
  if (m) return `(${coeff * Number(m[1])})`;
  if (coeff === 1) return base;
  return `(${coeff})*${base}`;
}

/** 格点坐标：at + i*u + j*v + k*w（i/j/k 为字面整数，u/v/w 可含参数表达式） */
function latticeCoord(
  at: [string, string, string],
  u: [string, string, string],
  v: [string, string, string],
  w: [string, string, string],
  i: number, j: number, k: number, axis: number,
): string {
  const parts = [at[axis]!, term(i, u[axis]!), term(j, v[axis]!), term(k, w[axis]!)].filter(
    (s): s is string => s !== null,
  );
  return parts.length > 0 ? parts.join('+') : '(0)';
}

function color(o: Raw, fallback: string): string {
  const c = text(o.color, 12);
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(c) ? c : fallback;
}

/** 原语级公共字段：color / opacity / when 透传给每个展开出来的基础物体 */
function common(o: Raw, fallbackColor: string): Raw {
  const base: Raw = { color: color(o, fallbackColor) };
  if (typeof o.opacity === 'number') base.opacity = clamp(o.opacity, 0.05, 1);
  if (typeof o.when === 'string' && o.when.trim()) base.when = text(o.when, 160);
  return base;
}

function withCommon(o: Raw, fallbackColor: string, extra: Raw): Raw {
  return { ...common(o, fallbackColor), ...extra };
}

function fail(reason: string): CompositeResult {
  return { ok: false, objects: [], reason };
}

// ---------------------------------------------------------------- polyhedron

/**
 * 顶点表 + 棱 / 面 / 顶点球 / 顶点标签。
 * 立体几何、分子骨架、晶体配位、截面全靠它；学科中立在于「顶点和面由题目给」。
 */
function expandPolyhedron(o: Raw): CompositeResult {
  const vertsRaw = o.verts ?? o.vertices ?? o.points;
  if (!Array.isArray(vertsRaw) || vertsRaw.length < 2) return fail('polyhedron 需要 verts（至少 2 个顶点）');
  const verts: Array<[string, string, string]> = [];
  for (const p of vertsRaw.slice(0, MAX_VERTS)) {
    const v = vec3(p);
    if (!v) return fail('polyhedron.verts 里每项必须是 3 个数或表达式');
    verts.push(v);
  }
  const at = vec3(o.at, [0, 0, 0]) ?? ['(0)', '(0)', '(0)'];
  /** 顶点整体偏移：把 at 加进每个分量，保证表达式仍随参数变化 */
  const P = verts.map((v) => v.map((c, k) => `${at[k]!}+${c}`) as [string, string, string]);
  const out: Raw[] = [];
  const lineColor = color(o, '#8fd0ff');
  const ballColor = text(o.ballColor, 12) || '#ffd166';

  // 面：半透明闭合折线（首尾相接），用来表示截面 / 晶面 / 多边形面
  const faces = Array.isArray(o.faces) ? o.faces.slice(0, MAX_FACES) : [];
  for (const f of faces) {
    if (!Array.isArray(f) || f.length < 3) continue;
    const idx = f.filter((n) => Number.isInteger(n) && n >= 0 && n < P.length).slice(0, MAX_VERTS);
    if (idx.length < 3) continue;
    const pts = idx.map((n) => P[n]!);
    pts.push(P[idx[0]!]!);
    out.push(withCommon(o, lineColor, {
      kind: 'line', points: pts, opacity: clamp(num(o.faceOpacity, 0.18), 0.05, 0.9),
    }));
  }

  // 棱：线段；没给 edges 时，若有 faces 就由面边自动补，否则按顺序连成折线
  const edges = Array.isArray(o.edges) && o.edges.length > 0
    ? o.edges.slice(0, MAX_EDGES)
    : faces.length > 0
      ? dedupeEdges(faces)
      : P.slice(1).map((_, i) => [i, i + 1]);
  for (const e of edges) {
    if (!Array.isArray(e) || e.length < 2) continue;
    const a = e[0], b = e[1];
    if (!Number.isInteger(a) || !Number.isInteger(b) || !P[a] || !P[b]) continue;
    out.push(withCommon(o, lineColor, { kind: 'line', points: [P[a]!, P[b]!] }));
  }

  // 顶点球（分子/晶体的原子）；balls 可为 true 或半径表达式
  if (o.balls !== undefined && o.balls !== false) {
    const r = o.balls === true ? ex(o.ballR, 0.16) : ex(o.balls, 0.16);
    for (const p of P) out.push(withCommon(o, ballColor, { kind: 'sphere', r, at: p, color: ballColor }));
  }

  // 顶点标签（A/B/C/D、C/H/O …）
  const labels = Array.isArray(o.labels) ? o.labels.slice(0, MAX_VERTS) : [];
  for (let i = 0; i < labels.length && i < P.length; i += 1) {
    const t = text(labels[i], 6);
    if (!t) continue;
    const up = `${P[i]![1]}+0.22`;
    out.push(withCommon(o, '#ffffff', {
      kind: 'label', text: t, at: [P[i]![0], up, P[i]![2]], gen: true,
    }));
  }
  if (out.length === 0) return fail('polyhedron 没展开出任何棱/面/原子，请给 edges 或 faces');
  return { ok: true, objects: out };
}

function dedupeEdges(faces: readonly unknown[]): number[][] {
  const seen = new Set<string>();
  const out: number[][] = [];
  for (const f of faces) {
    if (!Array.isArray(f)) continue;
    for (let i = 0; i < f.length; i += 1) {
      const a = f[i], b = f[(i + 1) % f.length];
      if (!Number.isInteger(a) || !Number.isInteger(b)) continue;
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([a, b]);
    }
  }
  return out.slice(0, MAX_EDGES);
}

// ---------------------------------------------------------------- lattice

/**
 * 三维格点阵。mode=sphere（原子/质点）| label（数值/符号标注）| glyph（× ⊙ + −）。
 * 步长 u/v/w 可含参数表达式 → 拖滑块时整片点阵缩放/移动。
 */
function expandLattice(o: Raw): CompositeResult {
  const u = vec3(o.u, [1, 0, 0]);
  const v = vec3(o.v, [0, 1, 0]);
  const w = vec3(o.w, [0, 0, 1]);
  const at = vec3(o.at, [0, 0, 0]);
  if (!u || !v || !w || !at) return fail('lattice 的 at/u/v/w 必须是 3 个数或表达式');
  const nu = clamp(Math.round(num(o.nu, num(o.cols, 3))), 1, MAX_GRID);
  const nv = clamp(Math.round(num(o.nv, num(o.rows, 3))), 1, MAX_GRID);
  const nw = clamp(Math.round(num(o.nw, num(o.layers, 1))), 1, MAX_GRID);
  if (nu * nv * nw > MAX_CELLS) return fail(`lattice 点数 ${nu * nv * nw} 超过上限 ${MAX_CELLS}`);
  const mode = text(o.mode, 12, 'sphere').toLowerCase();
  const out: Raw[] = [];
  const c = color(o, '#ffd166');
  const texts = Array.isArray(o.texts) ? o.texts.slice(0, MAX_CELLS) : [];
  const symbols = Array.isArray(o.symbols) ? o.symbols.slice(0, MAX_CELLS) : [];
  let n = 0;
  for (let i = 0; i < nu; i += 1) {
    for (let j = 0; j < nv; j += 1) {
      for (let k = 0; k < nw; k += 1) {
        const p: [string, string, string] = [
          latticeCoord(at, u, v, w, i, j, k, 0),
          latticeCoord(at, u, v, w, i, j, k, 1),
          latticeCoord(at, u, v, w, i, j, k, 2),
        ];
        if (mode === 'label' || mode === 'text') {
          const t = text(texts[n % Math.max(1, texts.length)] ?? o.text, 8, '·');
          out.push(withCommon(o, '#ffffff', { kind: 'label', text: t, at: p, gen: true }));
        } else if (mode === 'glyph' || mode === 'symbol') {
          const t = text(symbols[n % Math.max(1, symbols.length)] ?? o.symbol, 4, '×');
          out.push(withCommon(o, c, { kind: 'label', text: t, at: p, gen: true }));
        } else {
          out.push(withCommon(o, c, { kind: 'sphere', r: ex(o.r, 0.12), at: p }));
        }
        n += 1;
      }
    }
  }
  return { ok: true, objects: out };
}

// ---------------------------------------------------------------- curve

/**
 * 参数曲线：x/y/z 是关于自变量 u 的表达式，u0→u1 采样 n 点。
 * 函数图像 / 抛体轨迹 / 波形 / 反应进程 / 增长曲线共用。
 */
function expandCurve(o: Raw): CompositeResult {
  const fx = typeof o.x === 'string' ? o.x : 'u';
  const fy = typeof o.y === 'string' ? o.y : (typeof o.expr === 'string' ? o.expr : '0');
  const fz = typeof o.z === 'string' ? o.z : '0';
  if (fx.length > MAX_EXPR_LEN || fy.length > MAX_EXPR_LEN || fz.length > MAX_EXPR_LEN) {
    return fail('curve 的 x/y/z 表达式过长');
  }
  const u0 = ex(o.u0, 0);
  const u1 = ex(o.u1, 6.28);
  const n = clamp(Math.round(num(o.n, 48)), 4, 96);
  const at = vec3(o.at, [0, 0, 0]) ?? ['(0)', '(0)', '(0)'];
  const du = `(${u1}-${u0})/(${n - 1})`;
  const pts: Array<[string, string, string]> = [];
  for (let i = 0; i < n; i += 1) {
    const us = `(${u0}+(${i})*${du})`;
    pts.push([
      `${at[0]!}+${substitute(fx, { u: us })}`,
      `${at[1]!}+${substitute(fy, { u: us })}`,
      `${at[2]!}+${substitute(fz, { u: us })}`,
    ]);
  }
  const out: Raw[] = [withCommon(o, '#7ee0ff', { kind: 'line', points: pts })];
  // 可选切向箭头（速度/方向）
  if (o.tangent === true && n >= 2) {
    const a = pts[n - 2]!, b = pts[n - 1]!;
    out.push(withCommon(o, '#ff9f6b', {
      kind: 'arrow',
      from: a,
      to: [b[0], b[1], b[2]],
    }));
  }
  return { ok: true, objects: out };
}

// ---------------------------------------------------------------- surface

/** z = f(x,y) 网格曲面：沿 x 的 ny 条 + 沿 y 的 nx 条折线，全部由表达式采样 */
function expandSurface(o: Raw): CompositeResult {
  const fz = typeof o.z === 'string' ? o.z : (typeof o.expr === 'string' ? o.expr : '0');
  if (fz.length > MAX_EXPR_LEN) return fail('surface 的 z 表达式过长');
  const x0 = ex(o.x0, -3), x1 = ex(o.x1, 3);
  const y0 = ex(o.y0, -3), y1 = ex(o.y1, 3);
  const nx = clamp(Math.round(num(o.nx, 16)), 3, MAX_GRID);
  const ny = clamp(Math.round(num(o.ny, 16)), 3, MAX_GRID);
  const at = vec3(o.at, [0, 0, 0]) ?? ['(0)', '(0)', '(0)'];
  const dx = `(${x1}-${x0})/(${nx - 1})`;
  const dy = `(${y1}-${y0})/(${ny - 1})`;
  const zAt = (xs: string, ys: string): string => substitute(fz, { x: xs, y: ys });
  const out: Raw[] = [];
  for (let j = 0; j < ny; j += 1) {
    const ys = `(${y0}+(${j})*${dy})`;
    const pts: Array<[string, string, string]> = [];
    for (let i = 0; i < nx; i += 1) {
      const xs = `(${x0}+(${i})*${dx})`;
      pts.push([`${at[0]!}+${xs}`, `${at[1]!}+${ys}`, `${at[2]!}+${zAt(xs, ys)}`]);
    }
    out.push(withCommon(o, '#7fd1ff', { kind: 'line', points: pts, opacity: 0.8 }));
  }
  for (let i = 0; i < nx; i += 1) {
    const xs = `(${x0}+(${i})*${dx})`;
    const pts: Array<[string, string, string]> = [];
    for (let j = 0; j < ny; j += 1) {
      const ys = `(${y0}+(${j})*${dy})`;
      pts.push([`${at[0]!}+${xs}`, `${at[1]!}+${ys}`, `${at[2]!}+${zAt(xs, ys)}`]);
    }
    out.push(withCommon(o, '#7fd1ff', { kind: 'line', points: pts, opacity: 0.8 }));
  }
  return { ok: true, objects: out };
}

// ---------------------------------------------------------------- field

/**
 * 矢量场：格点上批量箭头。dir 可引用 px/py/pz（格点坐标）与任意参数，
 * 所以电场 E ∝ 1/r²、磁场 B ∝ I/r、梯度场都能随参数实时重算。
 */
function expandField(o: Raw): CompositeResult {
  const u = vec3(o.u, [1, 0, 0]);
  const v = vec3(o.v, [0, 1, 0]);
  const at = vec3(o.at, [0, 0, 0]);
  if (!u || !v || !at) return fail('field 的 at/u/v 必须是 3 个数或表达式');
  const nu = clamp(Math.round(num(o.nu, 4)), 1, MAX_GRID);
  const nv = clamp(Math.round(num(o.nv, 3)), 1, MAX_GRID);
  if (nu * nv > MAX_CELLS) return fail(`field 箭头数 ${nu * nv} 超过上限 ${MAX_CELLS}`);
  const dirRaw = Array.isArray(o.dir) && o.dir.length === 3 ? o.dir : [0, 0, 1];
  const dir: [string, string, string] = [ex(dirRaw[0], 0), ex(dirRaw[1], 0), ex(dirRaw[2], 1)];
  const len = ex(o.len, 0.6);
  const out: Raw[] = [];
  const c = color(o, '#ff8fa3');
  for (let i = 0; i < nu; i += 1) {
    for (let j = 0; j < nv; j += 1) {
      const p: [string, string, string] = [
        latticeCoord(at, u, v, ['(0)', '(0)', '(0)'], i, j, 0, 0),
        latticeCoord(at, u, v, ['(0)', '(0)', '(0)'], i, j, 0, 1),
        latticeCoord(at, u, v, ['(0)', '(0)', '(0)'], i, j, 0, 2),
      ];
      const sub = { px: p[0], py: p[1], pz: p[2] };
      const tip: [string, string, string] = [
        `${p[0]}+(${len})*${substitute(dir[0], sub)}`,
        `${p[1]}+(${len})*${substitute(dir[1], sub)}`,
        `${p[2]}+(${len})*${substitute(dir[2], sub)}`,
      ];
      out.push(withCommon(o, c, { kind: 'arrow', from: p, to: tip }));
    }
  }
  return { ok: true, objects: out };
}

// ---------------------------------------------------------------- glyph

/**
 * 批量符号（× ⊙ + − ↑ ↓ · e⁻）。
 *
 * 语义（全部由模型按题写，本地不内置任何物理量）：
 *  · `when`     → 主符号组（symbol / symbols）的显示条件；
 *  · `altWhen`  → 另一组符号（alt）的显示条件；
 *  · 只写 altWhen 时，主符号组条件自动取「altWhen 取反」（简单比较式换运算符）；
 *  · 两个都写时就是**两组各自带条件**，真机模型常这么写，必须照做而不是丢弃。
 *
 * 这仍是「学科中立的条件符号组」，不是物理模板。之前提示词宣传了 alt/altWhen、
 * 实现却整个忽略；后来又矫枉过正地把「两个都写」整组丢掉 —— 那正好把老师要的
 * × / ⊙ 阵列弄没了。两种静默失败都要消灭。
 */
const CMP_INVERT: Readonly<Record<string, string>> = {
  '<': '>=', '>': '<=', '<=': '>', '>=': '<', '==': '!=', '!=': '==',
};

/** 简单比较式取反；cond 编译器不支持 `!` / `&&` / 比较嵌套算术，只能换运算符。 */
function invertCondition(src: string): string | null {
  const m = /^\s*(.+?)\s*(<=|>=|==|!=|<|>)\s*(.+?)\s*$/.exec(src);
  if (!m) return null;
  return `${m[1]}${CMP_INVERT[m[2]]}${m[3]}`;
}

function expandGlyph(o: Raw): CompositeResult {
  const u = vec3(o.u, [1, 0, 0]);
  const v = vec3(o.v, [0, 1, 0]);
  const at = vec3(o.at, [0, 0, 0]);
  if (!u || !v || !at) return fail('glyph 的 at/u/v 必须是 3 个数或表达式');
  const nu = clamp(Math.round(num(o.nu, 3)), 1, MAX_GRID);
  const nv = clamp(Math.round(num(o.nv, 3)), 1, MAX_GRID);
  if (nu * nv > MAX_CELLS) return fail(`glyph 符号数 ${nu * nv} 超过上限 ${MAX_CELLS}`);
  const zero: [string, string, string] = ['(0)', '(0)', '(0)'];
  const symbols = Array.isArray(o.symbols) ? o.symbols.slice(0, MAX_CELLS) : [];
  const single = text(o.symbol, 4, '×') || '×';
  const ownWhen = text(o.when, 160, '');
  const altWhen = text(o.altWhen, 160, '');
  const altSymbol = text(o.alt, 4, '⊙') || '⊙';
  let mainWhen = ownWhen;
  let altGroupWhen = '';
  if (altWhen) {
    if (ownWhen) {
      // 真机模型常见写法：when:"I>0" 管 ×，altWhen:"I<0" 管 ⊙。两组条件都照用。
      altGroupWhen = altWhen;
    } else {
      const off = invertCondition(altWhen);
      if (!off) {
        return fail(`glyph.altWhen「${altWhen}」需是简单比较式（如 I<0）；复杂条件请同时写 when 指定主符号组条件，或写两组 glyph`);
      }
      // when <= 0 时隐藏；主符号在 altWhen 为假时显示，alt 符号在 altWhen 为真时显示
      mainWhen = off;
      altGroupWhen = altWhen;
    }
  }
  const out: Raw[] = [];
  const c = color(o, '#ffd166');
  let n = 0;
  for (let i = 0; i < nu; i += 1) {
    for (let j = 0; j < nv; j += 1) {
      const p: [string, string, string] = [
        latticeCoord(at, u, v, zero, i, j, 0, 0),
        latticeCoord(at, u, v, zero, i, j, 0, 1),
        latticeCoord(at, u, v, zero, i, j, 0, 2),
      ];
      const t = text(symbols[n % Math.max(1, symbols.length)] ?? single, 4, single);
      out.push(withCommon(o, c, {
        kind: 'label', text: t, at: p, gen: true, ...(mainWhen ? { when: mainWhen } : {}),
      }));
      if (altGroupWhen) {
        out.push(withCommon(o, c, {
          kind: 'label', text: altSymbol, at: p, gen: true, when: altGroupWhen,
        }));
      }
      n += 1;
    }
  }
  return { ok: true, objects: out };
}

// ---------------------------------------------------------------- ring

/** 同心圆环 / 圆轨道 / 截面圆。plane=xy|xz|yz，可加切向箭头表示环向场 */
function expandRing(o: Raw): CompositeResult {
  const at = vec3(o.at, [0, 0, 0]) ?? ['(0)', '(0)', '(0)'];
  const r0 = ex(o.r, 1);
  const dr = ex(o.dr, 0.6);
  const count = clamp(Math.round(num(o.count, 3)), 1, 8);
  const seg = clamp(Math.round(num(o.segments, 40)), 8, MAX_SEGMENTS);
  const plane = text(o.plane, 4, 'xy').toLowerCase();
  const c = color(o, '#6fe3c4');
  const out: Raw[] = [];
  for (let k = 0; k < count; k += 1) {
    const rr = `(${r0})+(${k})*(${dr})`;
    const pts: Array<[string, string, string]> = [];
    for (let i = 0; i <= seg; i += 1) {
      const a = `(2*pi*${i}/${seg})`;
      const cx = `(${rr})*cos(${a})`;
      const cy = `(${rr})*sin(${a})`;
      if (plane === 'xz') {
        pts.push([`${at[0]!}+${cx}`, `${at[1]!}`, `${at[2]!}+${cy}`]);
      } else if (plane === 'yz') {
        pts.push([`${at[0]!}`, `${at[1]!}+${cx}`, `${at[2]!}+${cy}`]);
      } else {
        pts.push([`${at[0]!}+${cx}`, `${at[1]!}+${cy}`, `${at[2]!}`]);
      }
    }
    out.push(withCommon(o, c, { kind: 'line', points: pts }));
    if (o.tangent === true) {
      // 圆周切向箭头：θ=0 处切线方向随 plane 变化
      const p0 = pts[0]!, p1 = pts[1]!;
      out.push(withCommon(o, '#ff9f6b', { kind: 'arrow', from: p0, to: p1 }));
    }
  }
  return { ok: true, objects: out };
}

// ---------------------------------------------------------------- arc

/** 角弧 + 角度文字：几何角、二面角、键角、入射角 */
function expandArc(o: Raw): CompositeResult {
  const at = vec3(o.at, [0, 0, 0]) ?? ['(0)', '(0)', '(0)'];
  const r = ex(o.r, 0.8);
  const a0 = ex(o.a0, 0);
  const a1 = ex(o.a1, 90);
  const n = clamp(Math.round(num(o.n, 24)), 6, MAX_SEGMENTS);
  const c = color(o, '#ffd166');
  const pts: Array<[string, string, string]> = [];
  for (let i = 0; i <= n; i += 1) {
    const a = `((${a0})+(${a1})-(${a0}))*${i}/${n}*pi/180`;
    pts.push([`${at[0]!}+(${r})*cos(${a})`, `${at[1]!}+(${r})*sin(${a})`, `${at[2]!}`]);
  }
  const out: Raw[] = [withCommon(o, c, { kind: 'line', points: pts })];
  const label = text(o.label, 12);
  if (label) {
    const mid = pts[Math.floor(n / 2)]!;
    out.push(withCommon(o, '#ffffff', {
      kind: 'label', text: label, gen: true,
      at: [`${mid[0]}+0.15`, `${mid[1]}+0.15`, mid[2]],
    }));
  }
  return { ok: true, objects: out };
}

// ---------------------------------------------------------------- measure

/** 尺寸标注：双向箭头 + 文字（棱长、键长、距离、半径） */
function expandMeasure(o: Raw): CompositeResult {
  const from = vec3(o.from), to = vec3(o.to, [1, 0, 0]);
  if (!from || !to) return fail('measure 需要 from / to');
  const offset = ex(o.offset, 0);
  const c = color(o, '#ffd166');
  const A: [string, string, string] = [from[0], `${from[1]}+(${offset})`, from[2]];
  const B: [string, string, string] = [to[0], `${to[1]}+(${offset})`, to[2]];
  const out: Raw[] = [
    withCommon(o, c, { kind: 'line', points: [A, B] }),
    withCommon(o, c, { kind: 'arrow', from: A, to: B }),
    withCommon(o, c, { kind: 'arrow', from: B, to: A }),
  ];
  const label = text(o.label, 16);
  if (label) {
    out.push(withCommon(o, '#ffffff', {
      kind: 'label', text: label, gen: true,
      at: [`(${A[0]}+${B[0]})/2`, `(${A[1]}+${B[1]})/2+0.18`, `(${A[2]}+${B[2]})/2`],
    }));
  }
  return { ok: true, objects: out };
}

/** 归一化 + 展开一个复合原语；返回的每个 Raw 都是标准基础物体描述 */
export function normComposite(raw: unknown, idx: number): CompositeResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(`objects[${idx}] 不是对象`);
  const o = raw as Raw;
  const kind = normalizeCompositeKind(o.kind);
  if (!kind) return fail(`objects[${idx}] 不是复合原语`);
  let r: CompositeResult;
  switch (kind) {
    case 'polyhedron': r = expandPolyhedron(o); break;
    case 'lattice': r = expandLattice(o); break;
    case 'curve': r = expandCurve(o); break;
    case 'surface': r = expandSurface(o); break;
    case 'field': r = expandField(o); break;
    case 'glyph': r = expandGlyph(o); break;
    case 'ring': r = expandRing(o); break;
    case 'arc': r = expandArc(o); break;
    case 'measure': r = expandMeasure(o); break;
    default: return fail(`objects[${idx}] 未知复合原语`);
  }
  if (!r.ok) return { ...r, reason: `objects[${idx}] ${kind}：${r.reason}` };
  return r;
}

/** 提示词用的原语速查表（单一事实源，与实现同处一个模块，不手抄漂移） */
export const COMPOSITE_HELP: readonly string[] = [
  '· polyhedron 立体/分子骨架：{kind,verts:[[x,y,z]...],edges:[[i,j]...],faces:[[i,j,k]...],balls:true,ballR:0.16,labels:["A","B"],faceOpacity:0.2,color}',
  '  → 数学棱柱/棱锥/截面、化学分子与配位多面体、生物衣壳；faces 自动补棱，balls 把顶点画成原子球',
  '· lattice    三维点阵：{kind,at,u,v,w,nu,nv,nw,mode:"sphere|label|glyph",r:0.12,texts:[],symbols:[],color}',
  '  → 数学格点、化学晶格原子、物理探针点阵；u/v/w 可含参数，拖滑块整片点阵会缩放',
  '· curve      参数曲线：{kind,x:"u",y:"a*sin(u)",z:"0",u0:-3,u1:3,n:48,tangent:true,color}',
  '  → 数学函数图像、物理抛体轨迹/波形、化学反应进程、生物增长曲线；u 是采样自变量',
  '· surface    曲面 z=f(x,y)：{kind,z:"sin(x)*cos(y)",x0:-3,x1:3,y0:-3,y1:3,nx:16,ny:16,color}',
  '  → 数学二元函数、物理势能面、化学电子云；表达式里用 x、y 作自变量',
  '· field      矢量场：{kind,at,u,v,nu:4,nv:3,dir:["-py","px","0"],len:0.6,color}',
  '  → 物理电场/磁场/流速场、数学梯度场；dir 可用 px/py/pz（格点坐标）与任意参数',
  '· glyph      符号阵列：{kind,at,u,v,nu:3,nv:3,symbol:"×",symbols:[],when:"I>0",alt:"⊙",altWhen:"I<0",color}',
  '  → 物理 × ⊙ 磁场方向、正负电荷；化学 Lewis 电子式。when 管主符号组的显隐，altWhen 管 alt 符号组；',
  '    两个都写就是两组各自带条件（如 × 在 I>0、⊙ 在 I<0），只写 altWhen 则主符号组自动取反条件',
  '· ring       同心圆环：{kind,at,r:1,dr:0.6,count:3,plane:"xy|xz|yz",segments:40,tangent:true,color}',
  '  → 物理磁感线/圆轨道、数学圆周/截面圆/极坐标、化学苯环',
  '· arc        角弧：{kind,at,r:0.8,a0:0,a1:90,label:"θ",color}  → 数学几何角/二面角、化学键角、物理入射角',
  '· measure    尺寸标注：{kind,from:[x,y,z],to:[x,y,z],label:"a",offset:0.3,color}  → 棱长、键长、距离、半径',
];

/** 提示词用的跨学科组合示例（示范「怎么用积木」，不是题型→实验对照表） */
export const COMPOSITE_EXAMPLES: readonly string[] = [
  '【数学·立体几何】求正方体截面与二面角：polyhedron 给 8 个 verts + 12 条 edges + 6 个 faces（半透明）+ labels 标 A/B/C/D；再用 arc 标二面角、measure 标棱长 a、polyhedron 的 faces 单画一个截面；readouts 写体积 "a^3"、面对角线 "a*sqrt(2)"、截面面积。',
  '【数学·函数】研究 y=a·sin(bx) 的图像：curve 写 y:"a*sin(b*u)"、axes 给坐标系、measure 标振幅、lattice 标出极值点；readouts 写周期 "2*pi/b"、振幅 "a"。',
  '【化学·分子构造】甲烷/水分子的空间构型：polyhedron 给中心与配位原子的 verts + balls:true + ballR（按元素给不同半径）+ labels:["C","H","H","H","H"]，edges 当成化学键；arc 标键角（109.5° / 104.5°）、measure 标键长；readouts 写键角与原子数。',
  '【化学·晶体】NaCl 晶胞：lattice 用 mode:"sphere" 两套不同 u/v/w 起点错开半格、两套颜色分别代表 Na⁺/Cl⁻；polyhedron 画晶胞棱框；readouts 写配位数、晶胞内离子数。',
  '【物理·磁场】通电直导线周围磁场：cylinder 当导线 + ring 画同心圆磁感线（count:3,dr）+ glyph 画 × ⊙ 阵列（alt/altWhen 随电流方向翻转）+ field 画环向 B 箭头（dir 用 py/px）+ arrow 标电流 I；readouts 写 "mu0*I/(2*pi*r)"。',
  '【物理·力学】斜抛轨迹：curve 写 x:"v*cos(theta*pi/180)*u"、y:"v*sin(theta*pi/180)*u-4.9*u*u"、tangent:true；arrow 标初速度、measure 标射程；readouts 写射程与最大高度。',
  '【生物·DNA】双螺旋：两条 curve 用 x/y/z 写相位差 pi 的螺旋参数方程，再用 lattice 或 measure 标碱基对间距（0.34 nm）与螺距（3.4 nm）；readouts 写每圈碱基对数。',
];
