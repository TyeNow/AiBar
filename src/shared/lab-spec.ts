/**
 * lab-spec.ts —— 3D 可互动实验台的**规格单一真源**（main / renderer / 测试共用）。
 *
 * ## 这一层解决什么
 *
 * 老师原话：「图解太粗糙了，我需要的是3d可互动的实验」。旧链路是「截屏 → 让模型吐一段
 * SVG → 在 96×96 悬浮球上挂个 420px 浮层」，本质是**一张会动的图片**：不能转视角、
 * 不能改参数、没有数值读数，物理过程也是模型画出来的示意，不是算出来的。
 *
 * 本文件把「实验」定义成**受限的、可计算的规格**：
 *  - 实验清单写死在本地（10 个，覆盖数 / 理 / 化 / 生）；
 *  - 每个实验的参数是带 min/max/step/单位和默认值的数值轴；
 *  - AI 只被允许做两件事：从清单里选一个 id、给一组参数。**不允许输出代码 / HTML / SVG /
 *    表达式**。所以解析失败最多是「用内置实验」，绝不会白屏，也绝不会执行模型产出的脚本。
 *  - 物理过程由 `lab-physics.ts` 数值积分，不经过模型。
 *
 * ## 安全约束（勿放宽）
 *
 * `parseAiLabPick` 只认 JSON，用 `JSON.parse`，不 eval、不 new Function、不拼 DOM。
 * id 必须命中本地清单；params 的每个 key 必须是该实验声明过的参数，值必须是有限数且被
 * 钳到声明范围内。模型回一段 JS 或一段 SVG 时一律返回 { ok:false }。
 */

import type { LabSession, SubjectKey } from './types';

/** 会话类型定义在契约层（types.ts），这里 re-export 让实验层调用方只 import 一个模块 */
export type { LabSession } from './types';

/** 实验 id：加实验必须同时改这里、LAB_EXPERIMENTS、lab-physics 和 scenes（四处对账，测试会查） */
export type LabExperimentId =
  | 'pendulum'
  | 'projectile'
  | 'spring'
  | 'incline'
  | 'refraction'
  | 'interference'
  | 'surface'
  | 'conic'
  | 'molecule'
  | 'dna'
  /** Valpha-fix13：按用户参考图 1:1 做的富实验（通电直导线磁场 + 线框电磁感应） */
  | 'wire-loop-induction';

export type LabSubject = 'math' | 'physics' | 'chemistry' | 'biology';

/** 一条参数轴。枚举型参数用整数值 + options 呈现为下拉，避免把字符串传进物理内核 */
export interface LabParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  unit?: string;
  /** 有值 = 离散选项（下标即数值），渲染层画成下拉而不是滑块 */
  options?: readonly string[];
}

/** 参数值：键必须来自该实验的 params，值必须是有限数（由 coerceLabParams 保证） */
export type LabParams = Readonly<Record<string, number>>;

export interface LabExperiment {
  id: LabExperimentId;
  title: string;
  subject: LabSubject;
  subjectLabel: string;
  /** 一句话说明「这是在演示什么」，显示在实验台顶部 */
  brief: string;
  /** 真实公式 / 原理，显示在参数区，也是 AI 提示词的一部分 */
  principle: string;
  /** 课堂上怎么用：给老师的一句操作建议 */
  hint: string;
  params: readonly LabParamSpec[];
  /** 该实验是否随时间演化（false = 静态几何，播放按钮仍可用于自动旋转） */
  dynamic: boolean;
}

/**
 * 实验目录。参数范围刻意给得比教科书宽一点，方便老师演示「超出常规会怎样」
 * （例如 g 调到 1.6 看月球上的单摆），但都做了钳制，不会出现 NaN / 爆炸数值。
 */
export const LAB_EXPERIMENTS: readonly LabExperiment[] = [
  {
    id: 'pendulum',
    title: '单摆 · 周期与能量',
    subject: 'physics',
    subjectLabel: '物理',
    brief: '拖动摆长、重力与阻尼，看周期怎么变，读数区实时给出角度、角速度与机械能。',
    principle: 'θ″ = −(g/L)·sinθ − b·θ′（RK4 数值积分，非简谐小角近似）',
    hint: '把摆长调到 4 倍，周期正好变 2 倍；开大阻尼看能量单调衰减。',
    dynamic: true,
    params: [
      { key: 'length', label: '摆长 L', min: 0.2, max: 3, step: 0.05, def: 1, unit: 'm' },
      { key: 'gravity', label: '重力 g', min: 1, max: 20, step: 0.1, def: 9.8, unit: 'm/s²' },
      { key: 'angle0', label: '初始角 θ₀', min: 5, max: 80, step: 1, def: 35, unit: '°' },
      { key: 'damping', label: '阻尼 b', min: 0, max: 1.2, step: 0.02, def: 0.04, unit: '1/s' },
    ],
  },
  {
    id: 'projectile',
    title: '抛体运动 · 轨迹分解',
    subject: 'physics',
    subjectLabel: '物理',
    brief: '调初速、仰角与空气阻力，轨迹实时重画；水平/竖直速度分量同步读数。',
    principle: 'v′ = −g·ĵ − k·|v|·v（含二次阻力，逐帧积分）；无阻力时退化为抛物线',
    hint: '关掉阻力，比较 30° 与 60° 的射程；再开阻力看射程明显缩短。',
    dynamic: true,
    params: [
      { key: 'speed', label: '初速 v₀', min: 2, max: 30, step: 0.5, def: 14, unit: 'm/s' },
      { key: 'angle', label: '仰角 α', min: 5, max: 85, step: 1, def: 45, unit: '°' },
      { key: 'gravity', label: '重力 g', min: 1, max: 20, step: 0.1, def: 9.8, unit: 'm/s²' },
      { key: 'drag', label: '阻力系数 k', min: 0, max: 0.08, step: 0.002, def: 0, unit: '1/m' },
    ],
  },
  {
    id: 'spring',
    title: '弹簧振子 · 阻尼振动',
    subject: 'physics',
    subjectLabel: '物理',
    brief: '质量、劲度、阻尼三轴可调，欠阻尼 / 临界 / 过阻尼三种形态一眼分得清。',
    principle: 'm·x″ = −k·x − c·x′；临界阻尼 c = 2√(mk)',
    hint: '固定 m、k，把 c 从 0 慢慢推到 2√(mk)，观察越过临界后不再振荡。',
    dynamic: true,
    params: [
      { key: 'mass', label: '质量 m', min: 0.2, max: 5, step: 0.1, def: 1, unit: 'kg' },
      { key: 'stiffness', label: '劲度 k', min: 1, max: 60, step: 0.5, def: 16, unit: 'N/m' },
      { key: 'damping', label: '阻尼 c', min: 0, max: 20, step: 0.1, def: 0.6, unit: 'N·s/m' },
      { key: 'amplitude', label: '初始位移 A', min: 0.1, max: 2, step: 0.05, def: 1.2, unit: 'm' },
    ],
  },
  {
    id: 'incline',
    title: '斜面滑块 · 摩擦临界',
    subject: 'physics',
    subjectLabel: '物理',
    brief: '连续调倾角，看滑块从静止到启动的临界角；读数给出合力、加速度与摩擦角。',
    principle: 'a = g·(sinα − μ·cosα)；临界角 α_c = arctan μ',
    hint: '先固定 μ=0.5，慢慢加倾角，过了约 26.6° 滑块才会动。',
    dynamic: true,
    params: [
      { key: 'angle', label: '倾角 α', min: 0, max: 60, step: 0.5, def: 22, unit: '°' },
      { key: 'friction', label: '摩擦系数 μ', min: 0, max: 1.2, step: 0.02, def: 0.5 },
      { key: 'mass', label: '质量 m', min: 0.2, max: 5, step: 0.1, def: 1, unit: 'kg' },
      { key: 'gravity', label: '重力 g', min: 1, max: 20, step: 0.1, def: 9.8, unit: 'm/s²' },
    ],
  },
  {
    id: 'refraction',
    title: '光的折射 · 全反射',
    subject: 'physics',
    subjectLabel: '物理',
    brief: '调入射角与两侧折射率，实时画入射 / 反射 / 折射三条光线，超过临界角自动全反射。',
    principle: 'n₁·sinθ₁ = n₂·sinθ₂；当 n₁>n₂ 且 θ₁>arcsin(n₂/n₁) 时全反射',
    hint: '设 n₁=1.5、n₂=1.0，把入射角推过 41.8°，折射线会消失。',
    dynamic: false,
    params: [
      { key: 'incident', label: '入射角 θ₁', min: 1, max: 89, step: 1, def: 35, unit: '°' },
      { key: 'n1', label: '入射侧 n₁', min: 1, max: 2.5, step: 0.05, def: 1 },
      { key: 'n2', label: '折射侧 n₂', min: 1, max: 2.5, step: 0.05, def: 1.5 },
    ],
  },
  {
    id: 'interference',
    title: '水波干涉 · 双源叠加',
    subject: 'physics',
    subjectLabel: '物理',
    brief: '两个相干点源在 3D 波面上叠加，调波长与缝距，腹线 / 节线随参数移动。',
    principle: 'z(r,t) = A·[sin(kr₁−ωt)/√r₁ + sin(kr₂−ωt)/√r₂]，rᵢ 为到两源距离',
    hint: '加大缝距，屏上条纹变密；改波长看条纹间距怎么变。',
    dynamic: true,
    params: [
      { key: 'wavelength', label: '波长 λ', min: 0.4, max: 3, step: 0.05, def: 1.1, unit: 'm' },
      { key: 'separation', label: '双源间距 d', min: 0.5, max: 5, step: 0.1, def: 2.2, unit: 'm' },
      { key: 'amplitude', label: '振幅 A', min: 0.1, max: 1.2, step: 0.05, def: 0.6, unit: 'm' },
      { key: 'speed', label: '波速 c', min: 0.2, max: 3, step: 0.1, def: 1.2, unit: 'm/s' },
    ],
  },
  {
    id: 'surface',
    title: '函数曲面 · 三维图像',
    subject: 'math',
    subjectLabel: '数学',
    brief: '在抛物面、马鞍面、波纹面之间切换，绕曲面旋转观察脊线、鞍点与等高线。',
    principle: 'z = a·x² + b·y² / z = a·sin(b·√(x²+y²))，采样 48×48 真实求值',
    hint: '把 b 从正调到负，抛物面翻成马鞍面；等高线能帮学生看懂梯度。',
    dynamic: false,
    params: [
      {
        key: 'kind', label: '曲面类型', min: 0, max: 2, step: 1, def: 0,
        options: ['椭圆抛物面 z=ax²+by²', '双曲抛物面（马鞍）', '径向波纹 z=a·sin(br)'],
      },
      { key: 'a', label: '系数 a', min: -1.2, max: 1.2, step: 0.05, def: 0.35 },
      { key: 'b', label: '系数 b', min: -1.2, max: 1.2, step: 0.05, def: 0.6 },
      { key: 'scale', label: '定义域半径', min: 1.5, max: 5, step: 0.1, def: 3 },
    ],
  },
  {
    id: 'conic',
    title: '圆锥截面 · 四类曲线',
    subject: 'math',
    subjectLabel: '数学',
    brief: '用一个平面去切圆锥，调平面倾角看截线在圆 / 椭圆 / 抛物线 / 双曲线之间连续变化。',
    principle: '圆锥 x²+y²=(z·tanφ)² 与平面 z = h + x·tanβ 求交，解析参数化逐点计算',
    hint: '让 β 从 0° 增到接近 φ，截线从圆变成抛物线；超过 φ 就出现双支。',
    dynamic: false,
    params: [
      { key: 'tilt', label: '平面倾角 β', min: 0, max: 70, step: 1, def: 20, unit: '°' },
      { key: 'height', label: '平面高度 h', min: 1, max: 4, step: 0.1, def: 2.2, unit: 'm' },
      { key: 'coneAngle', label: '圆锥半角 φ', min: 15, max: 60, step: 1, def: 38, unit: '°' },
    ],
  },
  {
    id: 'molecule',
    title: '分子结构 · 球棍模型',
    subject: 'chemistry',
    subjectLabel: '化学',
    brief: '水、甲烷、氨、苯、乙醇的真实三维键角与键长，可旋转、可隐藏氢、可调键长。',
    principle: '按 VSEPR / 杂化几何给出原子坐标：H₂O 104.5°、CH₄ 109.5°、NH₃ 107°、苯环 120°',
    hint: '切到甲烷，让学生数清正四面体的六个键角；隐藏氢后只剩碳骨架。',
    dynamic: false,
    params: [
      {
        key: 'molecule', label: '分子', min: 0, max: 4, step: 1, def: 0,
        options: ['水 H₂O', '甲烷 CH₄', '氨 NH₃', '苯 C₆H₆', '乙醇 C₂H₅OH'],
      },
      { key: 'bondScale', label: '键长比例', min: 0.6, max: 1.8, step: 0.05, def: 1 },
      { key: 'showH', label: '显示氢原子', min: 0, max: 1, step: 1, def: 1, options: ['隐藏', '显示'] },
    ],
  },
  {
    id: 'dna',
    title: 'DNA 双螺旋 · 碱基配对',
    subject: 'biology',
    subjectLabel: '生物',
    brief: '双螺旋可旋转放大，碱基对横档随螺距与半径实时重排，能数清每圈多少对。',
    principle: 'r(t)=(R·cos t, p·t/2π, R·sin t) 与相位差 π 的互补链，横档连接 A–T / G–C',
    hint: '改螺距看每圈碱基对数变化；转到俯视能直接看出两条链反平行。',
    dynamic: true,
    params: [
      { key: 'pairs', label: '碱基对数', min: 8, max: 40, step: 1, def: 24, unit: '对' },
      { key: 'pitch', label: '螺距 p', min: 1.5, max: 6, step: 0.1, def: 3.4, unit: 'nm' },
      { key: 'radius', label: '螺旋半径 R', min: 0.5, max: 2.5, step: 0.05, def: 1, unit: 'nm' },
      { key: 'spin', label: '自转速度', min: 0, max: 1.5, step: 0.05, def: 0.25 },
    ],
  },
  {
    /**
     * Valpha-fix13 富实验：老师给的参考图里有什么，这里就真的画什么、算什么。
     *
     * 之前「按题生成」让模型临场编 DSL，结果只剩一根红线 + 一行文字，还挂着
     * 「本题未给出读数」。这一条把这节课要的全部要素做成本地确定式组件：
     * 电流箭头、× / ⊙ 磁场符号阵列、环绕导线的磁感线、可平移的实线/虚线线框、
     * r₁ / r₂ 标注、感应电流方向箭头，以及由 B=μ₀I/2πr 积分出来的 Φ 与 ε。
     * 参数从题目里抽，物理一律本地算，模型不碰画面。
     */
    id: 'wire-loop-induction',
    title: '通电直导线磁场 · 线框电磁感应',
    subject: 'physics',
    subjectLabel: '物理',
    brief: '真实画出导线两侧的磁场方向（× 入纸面 / ⊙ 出纸面）与可平移的矩形线框；磁通量 Φ、感应电动势 ε、感应电流方向全部由公式实时算出，不是文字标签。',
    principle: 'B(r)=μ₀I/(2πr)；Φ=∫B·dS=(μ₀Ih/2π)·ln(r₂/r₁)；ε=−N·dΦ/dt；方向由楞次定律判定',
    hint: '点「播放」让线框从 abcd 平移到 a′b′c′d′，看 Φ 变小、ε 出现；把电流方向反过来，整片 × / ⊙ 会翻面，感应电流方向也跟着变。',
    dynamic: true,
    params: [
      { key: 'current', label: '电流 I', min: 0.5, max: 10, step: 0.1, def: 2, unit: 'A' },
      {
        key: 'direction', label: '电流方向', min: 0, max: 1, step: 1, def: 0,
        options: ['向下 −y（左 × 右 ⊙）', '向上 +y（左 ⊙ 右 ×）'],
      },
      { key: 'r1', label: '近边距导线 r₁', min: 0.02, max: 0.3, step: 0.01, def: 0.05, unit: 'm' },
      { key: 'loopWidth', label: '线框宽 w', min: 0.02, max: 0.3, step: 0.01, def: 0.08, unit: 'm' },
      { key: 'loopHeight', label: '线框高 h', min: 0.05, max: 0.4, step: 0.01, def: 0.12, unit: 'm' },
      { key: 'speed', label: '平移速度 v', min: 0.005, max: 0.2, step: 0.005, def: 0.03, unit: 'm/s' },
      { key: 'turns', label: '线圈匝数 N', min: 1, max: 20, step: 1, def: 1, unit: '匝' },
    ],
  },
] as const;

export const LAB_EXPERIMENT_IDS: readonly LabExperimentId[] = LAB_EXPERIMENTS.map((e) => e.id);

/** 学科 → 默认实验。课表没给科目或给的是文科时落到 'pendulum'（最直观的一个） */
export const LAB_DEFAULT_BY_SUBJECT: Readonly<Record<SubjectKey, LabExperimentId>> = {
  chinese: 'surface',
  math: 'surface',
  english: 'surface',
  physics: 'pendulum',
  chemistry: 'molecule',
  biology: 'dna',
  politics: 'surface',
  history: 'surface',
  geography: 'surface',
};

export function getLabExperiment(id: string | null | undefined): LabExperiment | null {
  if (typeof id !== 'string') return null;
  return LAB_EXPERIMENTS.find((e) => e.id === id) ?? null;
}

/** 该实验的默认参数（全部来自声明，不读外部输入） */
export function defaultLabParams(id: LabExperimentId): LabParams {
  const spec = getLabExperiment(id);
  if (!spec) return {};
  const out: Record<string, number> = {};
  for (const p of spec.params) out[p.key] = p.def;
  return out;
}

/**
 * Valpha-fix22：枚举参数的「值 ↔ 下标」换算（**唯一实现，UI 与内核共用**）。
 *
 * 背景（真 bug）：枚举参数有两个空间——
 *  - **值空间**：模型给的 min / step / max，例如「电流方向：min=1, step=1, 有 2 项」；
 *  - **下标空间**：options 数组的第几项，0 起。
 *
 * 内置实验里两者恰好重合（全是 min=0, step=1），所以早期没暴露问题；
 * 但「AI 按题生成」的场景由模型自由写，它常写 min=1 / step=2 这类非零步长，
 * 于是旧代码出现三处不一致：
 *  ① `normParam` 把 `def` 按**下标**钳到 [0, len-1]，可 min/max 仍留在值空间；
 *  ② 实验台下拉框的 `<option value>` 用值空间，显示的文案却按下标取；
 *  ③ 内核 `Math.round(p.kind)` 又是下标语义。
 * 结果就是：老师选「向上 +y」，内核读到的却是另一项，画面与选项对不上。
 *
 * 现在统一约定：**枚举参数的值 = min + 下标 × step**，内核拿到的就是值空间数值，
 * UI 用下面两个函数换算，杜绝各处自己四舍五入。
 */
export function optionIndexOf(p: LabParamSpec, value: number): number {
  const n = p.options?.length ?? 0;
  if (n <= 0) return 0;
  const step = p.step > 1e-9 ? p.step : 1;
  const idx = Math.round((value - p.min) / step);
  return Math.min(n - 1, Math.max(0, idx));
}

/** 第 idx 个选项对应的数值（值空间） */
export function optionValueAt(p: LabParamSpec, idx: number): number {
  const n = p.options?.length ?? 0;
  if (n <= 0) return p.def;
  const step = p.step > 1e-9 ? p.step : 1;
  const i = Math.min(n - 1, Math.max(0, Math.round(idx)));
  return p.min + i * step;
}

/** 把任意数值吸附到最近的合法选项值（越界则夹到首/末项） */
export function snapOptionValue(p: LabParamSpec, value: number): number {
  const n = p.options?.length ?? 0;
  if (n <= 0) return value;
  const step = p.step > 1e-9 ? p.step : 1;
  const raw = Number.isFinite(value) ? value : p.def;
  const idx = Math.round((raw - p.min) / step);
  return p.min + Math.min(n - 1, Math.max(0, idx)) * step;
}

/**
 * 把任意外部输入（AI JSON / 老配置 / 用户手输）钳成合法参数。
 * 未知 key 直接丢；非有限数、字符串数字、null 一律回落默认；枚举型按 step 就近取整。
 */
export function coerceLabParams(id: LabExperimentId, raw: unknown): LabParams {
  const spec = getLabExperiment(id);
  if (!spec) return {};
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: Record<string, number> = {};
  for (const p of spec.params) {
    const v = typeof src[p.key] === 'number' ? (src[p.key] as number) : Number.NaN;
    let n = Number.isFinite(v) ? v : p.def;
    n = Math.min(p.max, Math.max(p.min, n));
    if (p.options) {
      // 离散选项：四舍五入到最近的合法下标（step 一定是 1，这里仍按 step 处理）
      n = Math.min(p.max, Math.max(p.min, Math.round((n - p.min) / p.step) * p.step + p.min));
    }
    out[p.key] = n;
  }
  return out;
}

/**
 * 主进程推给实验台窗口、以及窗口首帧主动拉取的会话状态。
 * 结构定义见 types.ts 的 `LabSession`（契约层），本函数只负责构造 + 保证参数已钳制。
 */
export function makeLabSession(
  experiment: LabExperimentId,
  params: LabParams,
  source: 'local' | 'ai',
  note: string,
  subject: SubjectKey | null,
  ts = Date.now(),
  scene?: unknown,
): LabSession {
  return { version: 1, experiment, params, source, note, subject, ts, ...(scene ? { scene } : {}) };
}

export type AiLabPick = { ok: true; id: LabExperimentId; params: LabParams } | { ok: false; reason: string };

/**
 * 从一段文本里抽出所有**花括号平衡**的 JSON 对象文本。
 * 不能用 `/\{[^{}]*\}/` 那种正则：实验选择里 `params` 本身就是嵌套对象，正则会漏掉。
 * 这里按字符扫描并处理字符串内转义，取到最外层闭合的 `}` 就切一段。
 */
function balancedJsonObjects(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < text.length; j += 1) {
      const c = text[j];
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
  return out;
}

/**
 * 从模型回复里解析「选哪个实验 + 什么参数」。
 *
 * 只允许一个 JSON 对象：`{"experiment":"pendulum","params":{"length":1.2,...}}`。
 * 允许 Markdown 代码块与前后解释文字（取第一个含合法 experiment 的 JSON 对象），
 * 但**绝不接受函数体、表达式、SVG、HTML**：出现这些特征直接整体拒绝，
 * 不试图从代码旁边「抠出」一个看起来合法的 JSON（那样等于默许提示词注入）。
 */
export function parseAiLabPick(raw: string): AiLabPick {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, reason: '模型没有回复内容' };
  const cleaned = raw.replace(/```(?:json)?/gi, '').trim();
  if (/\bfunction\b|=>|<script|<svg|<html|eval\s*\(|new\s+Function|javascript:/i.test(cleaned)) {
    return { ok: false, reason: '回复里含代码或标记语言，已拒绝（只允许实验选择 JSON）' };
  }
  let obj: Record<string, unknown> | null = null;
  for (const text of balancedJsonObjects(cleaned)) {
    try {
      const v: unknown = JSON.parse(text);
      if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Record<string, unknown>).experiment === 'string') {
        obj = v as Record<string, unknown>;
        break;
      }
    } catch {
      // 试下一个候选（模型可能在前面先写了个残缺示例）
    }
  }
  if (!obj) return { ok: false, reason: '回复里没有合法的实验选择 JSON' };
  const id = String(obj.experiment);
  const spec = getLabExperiment(id);
  if (!spec) return { ok: false, reason: `未知实验 id：${id.slice(0, 40)}` };
  if ('params' in obj) {
    const p = obj.params;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return { ok: false, reason: 'params 必须是对象' };
  }
  return { ok: true, id: spec.id, params: coerceLabParams(spec.id, obj.params) };
}

/** AI 系统提示词：把「只准选、不准写代码」写死，且把清单原样给它，避免它编 id */
export function buildLabSystemPrompt(): string {
  const catalog = LAB_EXPERIMENTS.map(
    (e) => `- ${e.id}｜${e.subjectLabel}｜${e.title}｜${e.brief}`,
  ).join('\n');
  return [
    '你在为一间中学教室选择「3D 可互动实验」。实验由本地 Three.js 程序真实渲染和数值积分，',
    '你**不负责**生成图形、代码、SVG、HTML、公式求解或任何可执行内容。',
    '',
    '你的唯一输出是一个 JSON 对象，格式：',
    '{"experiment":"<下面清单里的 id>","params":{"<参数名>":<数值>}}',
    '',
    '硬约束：',
    '1. experiment 必须逐字取自下面清单，不得自造、不得加引号外的文字。',
    '2. params 里只能出现该实验声明的参数名，值必须是数字，且落在给定范围内。',
    '3. 不要输出 Markdown 以外的解释、不要输出代码块以外的正文、不要输出任何函数或表达式。',
    '4. 屏幕内容看不清、和下列实验都无关、或你不确定时，选最贴近学科的那个即可。',
    '',
    '可选实验清单：',
    catalog,
    '',
    '参数说明：',
    ...LAB_EXPERIMENTS.map(
      (e) => `${e.id}: ${e.params.map((p) => `${p.key}[${p.min}~${p.max}]`).join(', ')}`,
    ),
  ].join('\n');
}

export function buildLabUserPrompt(subject: SubjectKey | null, subjectLabel: string): string {
  const hint = subject
    ? `当前课表科目是「${subjectLabel}」，优先选该学科的实验。`
    : '当前没有课表科目，请按屏幕上的学科内容自行判断。';
  return [
    hint,
    '请看屏幕截图：如果上面是一道具体题目或知识点，选最能演示其规律的实验并给出一组适合课堂讲解的参数；',
    '如果屏幕上没有可用信息，选一个该学科最经典的实验并给默认参数。',
    '只回复 JSON 对象。',
  ].join('\n');
}
