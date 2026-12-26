/**
 * lab-physics.ts —— 3D 实验台的**确定性计算内核**（纯函数，主进程 / 渲染层 / Node 测试共用）。
 *
 * 这一层是「实验」和「一张会动的图片」的分界线：所有随时间演化的实验都用真实微分方程
 * 做数值积分（RK4 + 固定子步），所有几何都是解析求值后的点集，不由模型画、不由 CSS 动画假扮。
 * 渲染层只负责把这些数字变成 Three.js 的顶点与变换，不参与任何规律计算。
 *
 * 为什么放在 shared：tsc 会把它编到 dist-electron/shared（Node 测试可直接 require），
 * Vite 也会把它打进 renderer bundle，两边读的是同一份公式，不存在「显示一套、算另一套」。
 */

import {
  coerceLabParams,
  defaultLabParams,
  type LabExperimentId,
  type LabParams,
} from './lab-spec';
import type { SubjectKey } from './types';

export type Vec3 = readonly [number, number, number];

/** 通用状态向量。每个实验约定自己的分量含义（见各 initial* 的注释） */
export type LabState = readonly number[];

export interface LabReadout {
  label: string;
  value: number | string;
  unit?: string;
  /** 数值保留小数位（渲染层据此格式化；字符串值忽略） */
  digits?: number;
}

/** 数值积分固定子步：60fps 下每帧切 4 步，参数调到极端也不会炸 */
export const LAB_FIXED_STEP = 1 / 240;
const MAX_SUBSTEPS = 240;

const DEG = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** 四阶 Runge–Kutta：deriv(state) → d(state)/dt */
function rk4(state: LabState, dt: number, deriv: (s: LabState) => LabState): LabState {
  const n = state.length;
  const add = (a: LabState, b: LabState, k: number): number[] => {
    const out = new Array<number>(n);
    for (let i = 0; i < n; i += 1) out[i] = a[i] + b[i] * k;
    return out;
  };
  const k1 = deriv(state);
  const k2 = deriv(add(state, k1, dt / 2));
  const k3 = deriv(add(state, k2, dt / 2));
  const k4 = deriv(add(state, k3, dt));
  const out = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    out[i] = state[i] + (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
  }
  return out;
}

/** 把一帧 dt 切成固定子步积分，返回终态 */
function integrate(
  state: LabState,
  dt: number,
  deriv: (s: LabState) => LabState,
  guard?: (s: LabState) => LabState,
): LabState {
  if (!Number.isFinite(dt) || dt <= 0) return state;
  const steps = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(dt / LAB_FIXED_STEP)));
  const h = dt / steps;
  let s = state;
  for (let i = 0; i < steps; i += 1) {
    s = rk4(s, h, deriv);
    if (guard) s = guard(s);
  }
  return s;
}

/** 各实验的初始状态。参数一律先过 coerce，避免外部输入直接进公式 */
export function initialLabState(id: LabExperimentId, params: LabParams): LabState {
  const p = coerceLabParams(id, params);
  switch (id) {
    // [θ(rad), ω(rad/s)]
    case 'pendulum':
      return [p.angle0 * DEG, 0];
    // [x, y, vx, vy]（落地后由 guard 钉在地面上）
    case 'projectile':
      return [0, 0.02, p.speed * Math.cos(p.angle * DEG), p.speed * Math.sin(p.angle * DEG)];
    // [x(m), v(m/s)]
    case 'spring':
      return [p.amplitude, 0];
    // [沿斜面位移(m), 沿斜面速度(m/s)]
    case 'incline':
      return [0, 0];
    // [归一化平移进度 s∈[0,1], 已平移位移(m)]
    case 'wire-loop-induction':
      return [0, 0];
    // 静态实验只需一个时间累加器 [t]
    default:
      return [0];
  }
}

/** 推进一帧。dt 单位秒；speed 倍率由渲染层施加在 dt 上，不由内核猜 */
export function advanceLab(id: LabExperimentId, params: LabParams, state: LabState, dt: number): LabState {
  const p = coerceLabParams(id, params);
  switch (id) {
    case 'pendulum': {
      const L = Math.max(0.05, p.length);
      return integrate(state, dt, (s) => [
        s[1],
        -(p.gravity / L) * Math.sin(s[0]) - p.damping * s[1],
      ]);
    }
    case 'projectile': {
      const g = p.gravity;
      const k = p.drag;
      return integrate(
        state,
        dt,
        (s) => {
          const speed = Math.hypot(s[2], s[3]);
          return [s[2], s[3], -k * speed * s[2], -g - k * speed * s[3]];
        },
        (s) => (s[1] <= 0 ? [s[0], 0, 0, 0] : s),
      );
    }
    case 'spring': {
      const m = Math.max(0.05, p.mass);
      return integrate(state, dt, (s) => [s[1], (-p.stiffness * s[0] - p.damping * s[1]) / m]);
    }
    case 'incline': {
      const a = inclineAcceleration(p);
      return integrate(
        state,
        dt,
        (s) => [s[1], s[1] === 0 && a === 0 ? 0 : a],
        (s) => (s[0] >= 6 ? [6, 0] : s[0] < 0 ? [0, 0] : s),
      );
    }
    case 'wire-loop-induction': {
      // 匀速平移：dt 已经在渲染层乘过速度倍率，这里只按参数 v 推进，到终点钉住
      const travel = wireLoopTravel(p);
      const s = clamp((state[0] ?? 0) + (p.speed * dt) / travel, 0, 1);
      return [s, s * travel];
    }
    default:
      return [state[0] + dt];
  }
}

/** 斜面：静摩擦锁死 → 未达临界角时加速度严格为 0（不是「慢慢滑」） */
export function inclineAcceleration(p: LabParams): number {
  const a = p.angle * DEG;
  const gravity = p.gravity;
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  const drive = sin - p.friction * cos;
  return drive > 0 ? gravity * drive : 0;
}

// ============ 11. 通电直导线磁场 · 线框电磁感应（Valpha-fix13 富实验） ============

/** 真空磁导率（T·m/A）。所有磁场读数都由它算，不写死常数结果 */
export const MU_0 = 4 * Math.PI * 1e-7;

/** 线框从 abcd 平移到 a′b′c′d′ 的总行程（m）：取近边距的 2.2 倍，保证磁通量变化明显 */
export function wireLoopTravel(p: LabParams): number {
  return Math.max(0.01, p.r1 * 2.2);
}

export interface WireLoopPhysics {
  /** 电流沿 y 的符号：+1 向上 / −1 向下 */
  currentSign: number;
  /** 导线右侧 (+x) 磁场的 z 分量符号：+1 出纸面 ⊙ / −1 入纸面 × */
  rightSign: number;
  /** 左侧符号（与右侧相反） */
  leftSign: number;
  r1: number;
  r2: number;
  /** 近边 / 远边处的磁感应强度（T） */
  B1: number;
  B2: number;
  /** 单匝磁通量（Wb），取 +z 为正 */
  flux: number;
  /** N 匝总磁链（Wb） */
  fluxTotal: number;
  /** 感应电动势 ε（V）；线框已到位（停下）时为 0 */
  emf: number;
  /** 感应电流方向（从 +z 俯视） */
  induced: string;
  displacement: number;
  progress: number;
}

/**
 * 全部物理量的**单一真源**：读数 HUD、3D 的 × / ⊙ 阵列、感应电流箭头都读这一份，
 * 不存在「画面画一套、读数是另一套」。参数一律先 coerce，杜绝 NaN 进公式。
 *
 * 坐标约定：纸面 = xy 平面，+z 朝向观察者（⊙ 出纸面），电流沿 ±y。
 * 由右手螺旋定则，电流 +y 时 ŷ × x̂ = −ẑ，故右侧 B 指向纸内（×），左侧指向纸外（⊙）；
 * 电流反向则整片翻面 —— 这就是把「电流方向」做成参数的物理依据，不是画面特判。
 */
export function wireLoopPhysics(raw: LabParams, state: LabState): WireLoopPhysics {
  const p = coerceLabParams('wire-loop-induction', raw);
  const I = Math.max(0.01, p.current);
  const w = Math.max(0.001, p.loopWidth);
  const h = Math.max(0.001, p.loopHeight);
  const N = Math.max(1, Math.round(p.turns));
  const travel = wireLoopTravel(p);
  const progress = clamp(state[0] ?? 0, 0, 1);
  const displacement = clamp(state[1] ?? progress * travel, 0, travel);
  const r1 = Math.max(1e-4, p.r1 + displacement);
  const r2 = r1 + w;

  const currentSign = p.direction >= 0.5 ? 1 : -1;
  const rightSign = -currentSign;
  const leftSign = currentSign;

  const K = (MU_0 * I * h) / (2 * Math.PI);
  const B1 = (MU_0 * I) / (2 * Math.PI * r1);
  const B2 = (MU_0 * I) / (2 * Math.PI * r2);
  // Φ = ∫_{r1}^{r2} B(r)·h dr = K·ln(r2/r1)，符号由磁场朝向决定
  const flux = rightSign * K * Math.log(r2 / r1);

  // ε = −N·dΦ/dt；dΦ/dr₁ = −rightSign·K·w/(r₁r₂)，dr₁/dt = v
  const moving = progress < 1 ? 1 : 0;
  const emf = moving ? (rightSign * N * K * w * p.speed) / (r1 * r2) : 0;
  const induced =
    emf > 1e-15
      ? '逆时针（俯视，补偿 +z 磁通）'
      : emf < -1e-15
        ? '顺时针（俯视，补偿 −z 磁通）'
        : '无（磁通量不变）';

  return {
    currentSign, rightSign, leftSign, r1, r2, B1, B2, flux,
    fluxTotal: N * flux, emf, induced, displacement, progress,
  };
}

/** 实时读数。字符串值用于「全反射」「欠阻尼」「双曲线」这类分类结论 */
export function labReadouts(
  id: LabExperimentId,
  params: LabParams,
  state: LabState,
  t: number,
): LabReadout[] {
  const p = coerceLabParams(id, params);
  switch (id) {
    case 'pendulum': {
      const L = Math.max(0.05, p.length);
      const energy = 0.5 * L * L * state[1] * state[1] + p.gravity * L * (1 - Math.cos(state[0]));
      return [
        { label: '摆角 θ', value: state[0] / DEG, unit: '°', digits: 1 },
        { label: '角速度 ω', value: state[1], unit: 'rad/s', digits: 2 },
        { label: '小角周期 T', value: 2 * Math.PI * Math.sqrt(L / p.gravity), unit: 's', digits: 2 },
        { label: '机械能 E', value: energy, unit: 'J/kg', digits: 2 },
        { label: '运行时间', value: t, unit: 's', digits: 1 },
      ];
    }
    case 'projectile': {
      const range = (p.speed * p.speed * Math.sin(2 * p.angle * DEG)) / p.gravity;
      const apex = (p.speed * Math.sin(p.angle * DEG)) ** 2 / (2 * p.gravity);
      return [
        { label: '水平距离 x', value: state[0], unit: 'm', digits: 2 },
        { label: '高度 y', value: state[1], unit: 'm', digits: 2 },
        { label: '速度 |v|', value: Math.hypot(state[2], state[3]), unit: 'm/s', digits: 2 },
        { label: '无阻力射程', value: range, unit: 'm', digits: 2 },
        { label: '理论最高点', value: apex, unit: 'm', digits: 2 },
        { label: '飞行时间', value: t, unit: 's', digits: 1 },
      ];
    }
    case 'spring': {
      const cc = 2 * Math.sqrt(p.mass * p.stiffness);
      const zeta = p.damping / cc;
      const kind = zeta < 0.98 ? '欠阻尼（振荡）' : zeta > 1.02 ? '过阻尼（不振荡）' : '临界阻尼';
      return [
        { label: '位移 x', value: state[0], unit: 'm', digits: 3 },
        { label: '速度 v', value: state[1], unit: 'm/s', digits: 3 },
        { label: '固有频率 ω₀', value: Math.sqrt(p.stiffness / p.mass), unit: 'rad/s', digits: 2 },
        { label: '临界阻尼 c_c', value: cc, unit: 'N·s/m', digits: 2 },
        { label: '阻尼比 ζ', value: zeta, digits: 3 },
        { label: '振动形态', value: kind },
        { label: '运行时间', value: t, unit: 's', digits: 1 },
      ];
    }
    case 'incline': {
      const critical = Math.atan(p.friction) / DEG;
      const a = inclineAcceleration(p);
      return [
        { label: '临界角 α_c', value: critical, unit: '°', digits: 1 },
        { label: '沿面合力 F', value: p.mass * a, unit: 'N', digits: 2 },
        { label: '加速度 a', value: a, unit: 'm/s²', digits: 2 },
        { label: '速度 v', value: state[1], unit: 'm/s', digits: 2 },
        { label: '沿面位移 s', value: state[0], unit: 'm', digits: 2 },
        { label: '状态', value: a === 0 ? '静止（静摩擦锁住）' : '下滑' },
      ];
    }
    case 'refraction': {
      const r = refractionResult(p);
      return [
        { label: '入射角 θ₁', value: p.incident, unit: '°', digits: 1 },
        { label: '折射角 θ₂', value: r.total ? '全反射' : r.refractedDeg, unit: r.total ? undefined : '°', digits: 1 },
        { label: '临界角 θ_c', value: r.criticalDeg === null ? '不存在' : r.criticalDeg, unit: r.criticalDeg === null ? undefined : '°', digits: 1 },
        { label: '相对折射率 n₂/n₁', value: p.n2 / p.n1, digits: 3 },
        { label: '正入射反射率 R', value: r.reflectance * 100, unit: '%', digits: 1 },
        { label: '现象', value: r.total ? '全反射：无折射光' : '同时有反射光与折射光' },
      ];
    }
    case 'interference': {
      const f = p.speed / p.wavelength;
      return [
        { label: '波长 λ', value: p.wavelength, unit: 'm', digits: 2 },
        { label: '频率 f', value: f, unit: 'Hz', digits: 2 },
        { label: '双源间距 d', value: p.separation, unit: 'm', digits: 2 },
        { label: '条纹间距 ≈λL/d', value: (p.wavelength * 6) / p.separation, unit: 'm', digits: 2 },
        { label: '波数 k', value: (2 * Math.PI) / p.wavelength, unit: 'rad/m', digits: 2 },
        { label: '相位 ωt', value: 2 * Math.PI * f * t, unit: 'rad', digits: 1 },
      ];
    }
    case 'surface': {
      const kind = ['椭圆抛物面', '双曲抛物面（马鞍）', '径向波纹'][Math.round(p.kind)] ?? '—';
      return [
        { label: '曲面类型', value: kind },
        { label: 'z = f(x,y)', value: surfaceFormula(p) },
        { label: '系数 a', value: p.a, digits: 2 },
        { label: '系数 b', value: p.b, digits: 2 },
        { label: '原点梯度', value: kind === '椭圆抛物面' ? '(0, 0)' : '随位置变化' },
        { label: '采样网格', value: '48 × 48（逐点求值）' },
      ];
    }
    case 'conic': {
      const c = conicSection(p);
      return [
        { label: '截线类型', value: c.kind },
        { label: '离心率 e', value: c.eccentricity, digits: 3 },
        { label: '平面倾角 β', value: p.tilt, unit: '°', digits: 1 },
        { label: '圆锥半角 φ', value: p.coneAngle, unit: '°', digits: 1 },
        { label: '临界角 β=φ', value: p.coneAngle, unit: '°', digits: 1 },
        { label: '交线采样点数', value: c.upper.length + c.lower.length, digits: 0 },
      ];
    }
    case 'molecule': {
      const m = moleculeModel(p);
      return [
        { label: '分子', value: m.name },
        { label: '分子式', value: m.formula },
        { label: '原子数', value: m.atoms.length, digits: 0 },
        { label: '化学键数', value: m.bonds.length, digits: 0 },
        { label: '特征键角', value: m.bondAngle },
        { label: '中心原子杂化', value: m.hybrid },
      ];
    }
    case 'dna': {
      const d = dnaModel(p);
      return [
        { label: '碱基对数', value: Math.round(p.pairs), unit: '对', digits: 0 },
        { label: '螺距 p', value: p.pitch, unit: 'nm', digits: 2 },
        { label: '每圈碱基对', value: d.pairsPerTurn, digits: 0 },
        { label: '螺旋圈数', value: d.turns, digits: 2 },
        { label: '螺旋半径 R', value: p.radius, unit: 'nm', digits: 2 },
        { label: '链长', value: d.length, unit: 'nm', digits: 2 },
      ];
    }
    case 'wire-loop-induction': {
      const f = wireLoopPhysics(p, state);
      const side = (sign: number): string => (sign > 0 ? '⊙ 出纸面' : '× 入纸面');
      return [
        { label: '电流 I', value: p.current, unit: 'A', digits: 1 },
        { label: '磁场方向（右 / 左）', value: `${side(f.rightSign)} / ${side(f.leftSign)}` },
        { label: '近边 B(r₁)', value: f.B1 * 1e6, unit: 'μT', digits: 2 },
        { label: '远边 B(r₂)', value: f.B2 * 1e6, unit: 'μT', digits: 2 },
        { label: '距导线 r₁', value: f.r1 * 100, unit: 'cm', digits: 2 },
        { label: '距导线 r₂', value: f.r2 * 100, unit: 'cm', digits: 2 },
        { label: '磁通量 Φ（单匝）', value: f.flux * 1e6, unit: 'μWb', digits: 4 },
        { label: '总磁链 NΦ', value: f.fluxTotal * 1e6, unit: 'μWb', digits: 4 },
        { label: '感应电动势 ε', value: f.emf * 1e9, unit: 'nV', digits: 2 },
        { label: '感应电流方向', value: f.induced },
        { label: '线框状态', value: f.progress >= 1 ? '已到位（ε = 0）' : '平移中' },
        { label: '平移进度', value: f.progress * 100, unit: '%', digits: 0 },
      ];
    }
    default:
      return [];
  }
}

// ============ 几何：解析求值得到点集，交给渲染层画 ============

/** 单摆：[θ, ω] → 摆球 3D 坐标（y 轴向上，悬挂点在原点） */
export function pendulumBob(p: LabParams, state: LabState, scale = 2): Vec3 {
  const L = Math.max(0.05, p.length) * scale;
  return [L * Math.sin(state[0]), -L * Math.cos(state[0]), 0];
}

/** 抛体：从当前参数**预积分整条轨迹**（不是画抛物线公式，阻力开启时轨迹会真实变形） */
export function projectilePath(p: LabParams, maxT = 6): Vec3[] {
  const pts: Vec3[] = [];
  let s = initialLabState('projectile', p);
  const dt = 1 / 60;
  for (let i = 0; i < Math.ceil(maxT / dt); i += 1) {
    pts.push([s[0], s[1], 0]);
    if (s[1] <= 0 && i > 0) break;
    s = advanceLab('projectile', p, s, dt);
  }
  return pts;
}

export function projectileBall(p: LabParams, state: LabState): Vec3 {
  return [state[0], state[1], 0];
}

/** 弹簧：从固定端到物块的螺旋线，圈数固定、长度随位移变化 */
export function springShape(p: LabParams, state: LabState, scale = 2): Vec3[] {
  const pts: Vec3[] = [];
  const endY = -2.2 - state[0] * scale * 0.5;
  const coils = 9;
  const n = coils * 12;
  for (let i = 0; i <= n; i += 1) {
    const u = i / n;
    const a = u * coils * Math.PI * 2;
    const r = u === 0 || u === 1 ? 0 : 0.32;
    pts.push([Math.cos(a) * r, 2.6 + u * (endY - 2.6), Math.sin(a) * r]);
  }
  return pts;
}

/** 斜面：斜面两端 + 滑块中心（沿面位移按 3D 向量投影） */
export function inclineGeometry(p: LabParams, state: LabState) {
  const a = p.angle * DEG;
  const len = 6;
  const dir: Vec3 = [Math.cos(a), -Math.sin(a), 0];
  const start: Vec3 = [-3 * Math.cos(a), 3 * Math.sin(a), 0];
  const end: Vec3 = [start[0] + len * dir[0], start[1] + len * dir[1], 0];
  const s = clamp(state[0], 0, len - 0.5);
  const block: Vec3 = [
    start[0] + (s + 0.45) * dir[0],
    start[1] + (s + 0.45) * dir[1] + 0.28,
    0,
  ];
  return { start, end, dir, block, angleRad: a };
}

export interface RefractionResult {
  total: boolean;
  incidentRad: number;
  reflectedRad: number;
  refractedRad: number | null;
  refractedDeg: number;
  criticalDeg: number | null;
  reflectance: number;
}

/** 斯涅尔定律 + 全反射判据 + 正入射菲涅耳反射率 */
export function refractionResult(p: LabParams): RefractionResult {
  const i = p.incident * DEG;
  const ratio = p.n1 / p.n2;
  const sinT = ratio * Math.sin(i);
  const critical = ratio > 1 ? Math.asin(clamp(1 / ratio, -1, 1)) : null;
  const total = sinT > 1;
  const t = total ? null : Math.asin(clamp(sinT, -1, 1));
  const r0 = ((p.n1 - p.n2) / (p.n1 + p.n2)) ** 2;
  return {
    total,
    incidentRad: i,
    reflectedRad: i,
    refractedRad: t,
    refractedDeg: t === null ? 90 : t / DEG,
    criticalDeg: critical === null ? null : critical / DEG,
    reflectance: r0,
  };
}

/** 三条光线的端点（法线沿 y，入射光从左上打到原点，界面为 y=0 平面） */
export function refractionRays(p: LabParams) {
  const r = refractionResult(p);
  const L = 3.4;
  const incoming: [Vec3, Vec3] = [
    [-L * Math.sin(r.incidentRad), L * Math.cos(r.incidentRad), 0],
    [0, 0, 0],
  ];
  const reflected: [Vec3, Vec3] = [
    [0, 0, 0],
    [L * Math.sin(r.reflectedRad), L * Math.cos(r.reflectedRad), 0],
  ];
  const refracted: [Vec3, Vec3] | null = r.refractedRad === null
    ? null
    : [
        [0, 0, 0],
        [L * Math.sin(r.refractedRad), -L * Math.cos(r.refractedRad), 0],
      ];
  return { incoming, reflected, refracted, normal: [[0, 2.4, 0], [0, -2.4, 0]] as [Vec3, Vec3] };
}

export interface SurfaceData {
  n: number;
  size: number;
  /** 行优先：z[y*n+x] */
  z: Float32Array;
  min: number;
  max: number;
}

/** 曲面 / 干涉波面：48×48 网格逐点真实求值 */
export function labSurfaceData(id: 'surface' | 'interference', p: LabParams, t: number): SurfaceData {
  const n = 48;
  const size = id === 'interference' ? 7 : Math.max(1.5, p.scale) * 2;
  const z = new Float32Array(n * n);
  let min = Infinity;
  let max = -Infinity;
  const half = size / 2;
  for (let iy = 0; iy < n; iy += 1) {
    for (let ix = 0; ix < n; ix += 1) {
      const x = (ix / (n - 1) - 0.5) * size;
      const y = (iy / (n - 1) - 0.5) * size;
      let v = 0;
      if (id === 'surface') {
        const r = Math.hypot(x, y);
        const kind = Math.round(p.kind);
        if (kind === 2) v = p.a * Math.sin(p.b * 3 * r) * 2;
        else v = p.a * x * x + p.b * y * y;
      } else {
        const d = Math.max(0.1, p.separation);
        const r1 = Math.hypot(x - d / 2, y + half);
        const r2 = Math.hypot(x + d / 2, y + half);
        const k = (2 * Math.PI) / Math.max(0.1, p.wavelength);
        const omega = k * p.speed;
        const atten = (r: number) => 1 / Math.sqrt(1 + r * 0.25);
        v = p.amplitude * 2 * (Math.sin(k * r1 - omega * t) * atten(r1) + Math.sin(k * r2 - omega * t) * atten(r2));
      }
      z[iy * n + ix] = v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    min = -1;
    max = 1;
  }
  return { n, size, z, min, max };
}

export function surfaceFormula(p: LabParams): string {
  const kind = Math.round(p.kind);
  if (kind === 2) return `a·sin(b·r)，a=${p.a.toFixed(2)}, b=${p.b.toFixed(2)}`;
  return `z = ${p.a.toFixed(2)}x² ${p.b >= 0 ? '+' : '−'} ${Math.abs(p.b).toFixed(2)}y²`;
}

export interface ConicData {
  kind: '圆 / 椭圆' | '抛物线' | '双曲线';
  eccentricity: number;
  beta: number;
  phi: number;
  upper: Vec3[];
  lower: Vec3[];
  /** 圆锥母线采样（渲染半透明锥面用） */
  cone: { apex: Vec3; height: number; radius: number };
  plane: { height: number; tiltRad: number; half: number };
}

/**
 * 圆锥 x²+z²=(y·tanφ)² 与平面 y=h+x·tanβ 求交。
 * 代入得 z² = tan²φ·(h+x·tanβ)² − x²，对 x 扫描取 ±√，逐点解析求值。
 */
export function conicSection(p: LabParams): ConicData {
  const beta = p.tilt * DEG;
  const phi = p.coneAngle * DEG;
  const tanPhi = Math.tan(phi);
  const tanBeta = Math.tan(beta);
  const h = Math.max(0.2, p.height);
  const upper: Vec3[] = [];
  const lower: Vec3[] = [];
  const span = 14;
  const step = 0.035;
  for (let x = -span; x <= span; x += step) {
    const y = h + x * tanBeta;
    const z2 = tanPhi * tanPhi * y * y - x * x;
    if (z2 < 0 || y < 0) continue;
    const z = Math.sqrt(z2);
    upper.push([x, y, z]);
    lower.push([x, y, -z]);
  }
  const e = Math.sin(beta) / Math.max(1e-6, Math.sin(phi));
  const kind: ConicData['kind'] = e < 0.98 ? '圆 / 椭圆' : e <= 1.02 ? '抛物线' : '双曲线';
  return {
    kind,
    eccentricity: e,
    beta,
    phi,
    upper,
    lower,
    cone: { apex: [0, 0, 0], height: 6, radius: 6 * tanPhi },
    plane: { height: h, tiltRad: beta, half: 4.2 },
  };
}

export interface LabAtom {
  element: 'H' | 'C' | 'N' | 'O';
  pos: Vec3;
  radius: number;
  color: number;
}
export interface MoleculeData {
  name: string;
  formula: string;
  bondAngle: string;
  hybrid: string;
  atoms: LabAtom[];
  bonds: Array<readonly [number, number, number]>;
}

const ATOM: Record<LabAtom['element'], { radius: number; color: number }> = {
  H: { radius: 0.26, color: 0xe8eef7 },
  C: { radius: 0.46, color: 0x5b6472 },
  N: { radius: 0.45, color: 0x4c7df0 },
  O: { radius: 0.44, color: 0xf2545b },
};

function atom(element: LabAtom['element'], x: number, y: number, z: number): LabAtom {
  return { element, pos: [x, y, z], ...ATOM[element] };
}

/** 分子球棍模型：坐标来自 VSEPR / 杂化几何，不是随手摆的球 */
export function moleculeModel(p: LabParams): MoleculeData {
  const idx = Math.round(p.molecule);
  const s = Math.max(0.3, p.bondScale);
  const showH = Math.round(p.showH) === 1;
  const atoms: LabAtom[] = [];
  const bonds: Array<readonly [number, number, number]> = [];
  let name = '水';
  let formula = 'H₂O';
  let bondAngle = '104.5°';
  let hybrid = 'sp³';

  if (idx === 0) {
    // H₂O：O 在原点，两条 O–H 夹角 104.5°，放在 x-y 平面
    const a = (104.5 / 2) * DEG;
    atoms.push(atom('O', 0, 0, 0));
    atoms.push(atom('H', -Math.sin(a) * s, Math.cos(a) * s, 0));
    atoms.push(atom('H', Math.sin(a) * s, Math.cos(a) * s, 0));
    bonds.push([0, 1, 1], [0, 2, 1]);
  } else if (idx === 1) {
    name = '甲烷';
    formula = 'CH₄';
    bondAngle = '109.5°';
    atoms.push(atom('C', 0, 0, 0));
    const dirs: Vec3[] = [
      [1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1],
    ];
    for (const d of dirs) {
      const k = s / Math.sqrt(3);
      atoms.push(atom('H', d[0] * k, d[1] * k, d[2] * k));
      bonds.push([0, atoms.length - 1, 1]);
    }
  } else if (idx === 2) {
    name = '氨';
    formula = 'NH₃';
    bondAngle = '107°';
    atoms.push(atom('N', 0, 0, 0));
    // H–N–H=107° ⇒ N–H 与三重轴夹角约 68°
    const polar = 68 * DEG;
    for (let i = 0; i < 3; i += 1) {
      const az = (i * 2 * Math.PI) / 3;
      atoms.push(atom('H', Math.sin(polar) * Math.cos(az) * s, Math.cos(polar) * s, Math.sin(polar) * Math.sin(az) * s));
      bonds.push([0, atoms.length - 1, 1]);
    }
  } else if (idx === 3) {
    name = '苯';
    formula = 'C₆H₆';
    bondAngle = '120°（平面正六边形）';
    hybrid = 'sp²';
    const rc = 1.39 * s;
    const rh = rc + 1.09 * s;
    for (let i = 0; i < 6; i += 1) {
      const a = (i * Math.PI) / 3;
      atoms.push(atom('C', rc * Math.cos(a), rc * Math.sin(a), 0));
    }
    for (let i = 0; i < 6; i += 1) bonds.push([i, (i + 1) % 6, i % 2 === 0 ? 2 : 1]);
    for (let i = 0; i < 6; i += 1) {
      const a = (i * Math.PI) / 3;
      atoms.push(atom('H', rh * Math.cos(a), rh * Math.sin(a), 0));
      bonds.push([i, atoms.length - 1, 1]);
    }
  } else {
    name = '乙醇';
    formula = 'C₂H₅OH';
    bondAngle = '≈109.5°（C 四面体）';
    // 简化的交错构象：C–C–O 主链放在 x 轴附近，H 按四面体方向补
    atoms.push(atom('C', -0.9 * s, 0, 0));
    atoms.push(atom('C', 0.6 * s, 0, 0));
    atoms.push(atom('O', 1.75 * s, 0.35 * s, 0));
    const hs: Array<readonly [number, Vec3]> = [
      [0, [-1.35, 0.95, 0.5]], [0, [-1.35, -0.5, 0.9]], [0, [-1.35, -0.45, -0.9]],
      [1, [0.95, 1.0, 0.3]], [1, [0.95, -0.6, 0.85]],
      [2, [2.35, -0.25, 0.2]],
    ];
    for (const [host, d] of hs) {
      atoms.push(atom('H', d[0] * s, d[1] * s, d[2] * s));
      bonds.push([host, atoms.length - 1, 1]);
    }
    bonds.push([0, 1, 1], [1, 2, 1]);
  }

  if (!showH) {
    const keep = atoms.map((a, i) => ({ a, i })).filter(({ a }) => a.element !== 'H');
    const remap = new Map<number, number>();
    keep.forEach(({ i }, k) => remap.set(i, k));
    const keptBonds = bonds
      .filter(([a, b]) => remap.has(a) && remap.has(b))
      .map(([a, b, o]) => [remap.get(a) as number, remap.get(b) as number, o] as const);
    return { name, formula, bondAngle, hybrid, atoms: keep.map(({ a }) => a), bonds: keptBonds };
  }
  return { name, formula, bondAngle, hybrid, atoms, bonds };
}

export interface DnaData {
  pairs: number;
  pairsPerTurn: number;
  turns: number;
  length: number;
  strandA: Vec3[];
  strandB: Vec3[];
  rungs: Array<readonly [Vec3, Vec3, number]>;
}

/** DNA 双螺旋：两条相位差 π 的螺旋线 + A–T / G–C 横档；每圈固定 10 对（B-DNA 近似） */
export function dnaModel(p: LabParams): DnaData {
  const pairs = Math.round(p.pairs);
  const perTurn = 10;
  const pitch = Math.max(0.5, p.pitch);
  const R = Math.max(0.1, p.radius);
  const totalAngle = (pairs / perTurn) * Math.PI * 2;
  const samples = Math.max(60, pairs * 6);
  const strandA: Vec3[] = [];
  const strandB: Vec3[] = [];
  const rungs: Array<readonly [Vec3, Vec3, number]> = [];
  const height = (totalAngle / (Math.PI * 2)) * pitch;
  for (let i = 0; i <= samples; i += 1) {
    const a = (i / samples) * totalAngle;
    const y = (a / (Math.PI * 2)) * pitch - height / 2;
    strandA.push([R * Math.cos(a), y, R * Math.sin(a)]);
    strandB.push([R * Math.cos(a + Math.PI), y, R * Math.sin(a + Math.PI)]);
  }
  for (let i = 0; i < pairs; i += 1) {
    const a = (i / perTurn) * Math.PI * 2;
    const y = (a / (Math.PI * 2)) * pitch - height / 2;
    rungs.push([
      [R * Math.cos(a), y, R * Math.sin(a)],
      [R * Math.cos(a + Math.PI), y, R * Math.sin(a + Math.PI)],
      i % 4 < 2 ? 0 : 1, // 0 = A–T，1 = G–C，用颜色区分
    ]);
  }
  return { pairs, pairsPerTurn: perTurn, turns: totalAngle / (Math.PI * 2), length: height, strandA, strandB, rungs };
}

/** 课表科目 → 本地默认实验（AI 不可用时的确定性兜底） */
export function localExperimentFor(
  subject: SubjectKey | null,
  preferred: string | null | undefined,
  map: Readonly<Record<SubjectKey, LabExperimentId>>,
): LabExperimentId {
  if (preferred && preferred !== 'auto') {
    const hit = map[preferred as SubjectKey];
    if (hit) return hit;
    // 允许设置里直接存实验 id
    const direct = ['pendulum', 'projectile', 'spring', 'incline', 'refraction', 'interference', 'surface', 'conic', 'molecule', 'dna'].find(
      (x) => x === preferred,
    );
    if (direct) return direct as LabExperimentId;
  }
  return subject ? map[subject] : 'pendulum';
}

/** 给某个实验补齐默认参数（合并外部覆盖值） */
export function mergedLabParams(id: LabExperimentId, overrides?: LabParams | null): LabParams {
  return coerceLabParams(id, { ...defaultLabParams(id), ...(overrides ?? {}) });
}
