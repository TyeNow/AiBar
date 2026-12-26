/**
 * lab-plane.ts —— Vbeta-fix1「2D 可互动平面实验」声明层。
 *
 * ## 为什么会有这一层
 *
 * 老师明确要求：**不是所有题都该做成 3D**。电路图、平面几何、受力图、光路图、
 * 函数图像这些题，硬塞进透视相机里反而看不清；而且「滑动变阻器的滑片」「几何动点」
 * 「化学键」必须能在画面上**直接拖**，不是只在侧栏调一个数字。
 *
 * 所以模型现在按题目自己判断 `view: "2d" | "3d"`：
 *  - 3D 继续走原来的 Three.js 链路（lab-scene.ts / generated-scene.ts），零改动；
 *  - 2D 走本文件声明的 plane spec，本地渲染成**内联 SVG**（本地生成，模型绝不吐 SVG），
 *    元件用国标符号库画，可拖对象用 pointer 事件改参数，像几何画板一样。
 *
 * ## 安全边界（勿放宽）
 *  - 模型只输出声明式 JSON：元件 kind + 坐标 + 连线 + 可拖对象 + 读数表达式；
 *  - 所有 `<svg>` 由本地 `renderPlaneSvg()` 拼出，标签名/属性全部来自白名单；
 *  - 文本走 `esc()` 转义，颜色走 `#rrggbb` 白名单，数值全部 `Number.isFinite` 校验；
 *  - 坐标/读数表达式由 `compileExpr` 编译（无 eval 解释器）后按参数求值。
 *
 * 本文件是**纯函数、零 DOM 依赖**，可直接被 node --test 单测，也被主进程 / 渲染层共用。
 */
import { compileExpr } from './lab-expr';
import type { LabParamSpec } from './lab-spec';

// ============================================================ 类型

/** 语义控件类型：初高中常见「可调的量」全在这里，UI 按类型给不同控件 */
export type PlaneControlKind =
  | 'value'       // 普通数值（电压/电流/质量/温度…）
  | 'position'    // 动点位置：沿路径 t∈[0,1]，画面上可直接拖
  | 'slider'      // 滑片位置：沿滑动变阻器/直杆轨道，画面上可直接拖
  | 'toggle'      // 开关：断开 / 闭合（0/1）
  | 'changeover'  // 换向开关 / 三档开关（离散档位）
  | 'angle'       // 角度（入射角、倾角、二面角、键角）
  | 'length'      // 长度 / 距离（物距、像距、棱长、摆长）
  | 'ratio'       // 比例（分压比、匝数比、浓度、缩放）
  | 'level'       // 液面 / 活塞 / 高度
  | 'direction'   // 方向（电流方向、力的方向、磁场方向）
  | 'connection'  // 接线柱通断 / 电路连接关系
  | 'bond'        // 化学键：旋转 / 拉伸（3D 也用同一语义）
  | 'time'        // 时间 / 播放进度
  | 'enum';       // 一般离散档位（options）

/** 控件注册表：单一事实源，UI 与提示词都从这里生成，避免两处漂移 */
export const PLANE_CONTROLS: ReadonlyArray<{ kind: PlaneControlKind; label: string; hint: string }> = [
  { kind: 'value', label: '数值', hint: '电压、电流、质量、温度等连续量，滑块调节' },
  { kind: 'position', label: '动点位置', hint: '沿线段 / 曲线 / 圆周的归一化位置 0~1，画面上可直接拖动' },
  { kind: 'slider', label: '滑片位置', hint: '滑动变阻器 / 电位器的滑片，沿轨道拖动，联动接入电阻' },
  { kind: 'toggle', label: '开关', hint: '断开 / 闭合，0 或 1，画面上点击拨动' },
  { kind: 'changeover', label: '换向 / 档位开关', hint: '三档及以上的离散档位，用分段按钮' },
  { kind: 'angle', label: '角度', hint: '入射角、倾角、二面角、键角，单位度，可拖射线端点' },
  { kind: 'length', label: '长度 / 距离', hint: '物距、像距、棱长、摆长、力臂' },
  { kind: 'ratio', label: '比例', hint: '分压比、匝数比、浓度、相似比' },
  { kind: 'level', label: '液面 / 高度', hint: '液面高度、活塞位置、弹簧伸长' },
  { kind: 'direction', label: '方向', hint: '电流方向、力的方向、磁场方向，正负切换' },
  { kind: 'connection', label: '接线 / 通断', hint: '接线柱连接关系、支路通断' },
  { kind: 'bond', label: '化学键', hint: '键长 / 键角，3D 里可直接拖动原子' },
  { kind: 'time', label: '时间 / 进度', hint: '播放进度，随动画推进' },
  { kind: 'enum', label: '离散选项', hint: '用 options 给中文选项' },
] as const;

/** 扩展参数：在原 LabParamSpec 上增加语义类型与拖动绑定（全部可选，向后兼容） */
export interface PlaneParamSpec extends LabParamSpec {
  /** 语义控件类型；不写时按 value 处理 */
  kind?: PlaneControlKind;
  /** 该参数由画面上哪个可拖对象驱动 */
  dragId?: string;
  /** 展示时换算：value * scale + offset（例如 0~1 → 0~100%） */
  scale?: number;
  /** 参数分组（位置 / 电路状态 / 物理量…） */
  group?: string;
}

/** 平面元件：kind 必须命中符号库白名单 */
export interface PlaneElementSpec {
  id: string;
  kind: string;
  /** 中心坐标 [x,y]，可含表达式字符串 */
  at: readonly [unknown, unknown];
  /** 旋转角（度） */
  rot?: number;
  /** 文字标注 */
  label?: string;
  /** 数值标注（如 R=10Ω、6V） */
  value?: string;
  /** 颜色 #rrggbb */
  color?: string;
  /** 绑定的开关 / 状态参数（开关按参数值画开/合） */
  bind?: string;
  /** 几何图元专用：第二个端点 / 半径 / 顶点表 */
  to?: readonly [unknown, unknown];
  r?: unknown;
  points?: ReadonlyArray<readonly [unknown, unknown]>;
  /** 函数曲线：y=f(x) 的表达式与采样区间 */
  expr?: string;
  x0?: number;
  x1?: number;
  /** 条件显隐：表达式 > 0 时显示 */
  when?: string;
}

/** 导线 / 连线：坐标折线，或用元件 id 自动取端点 */
export interface PlaneWireSpec {
  from?: string;
  to?: string;
  points?: ReadonlyArray<readonly [unknown, unknown]>;
  color?: string;
  dashed?: boolean;
  /** 是否有电流（用于动画流向箭头） */
  current?: string;
  when?: string;
}

/** 可拖对象：GeoGebra 式交互的核心 */
export interface PlaneDraggableSpec {
  id: string;
  /** 控件语义，决定拖动手柄长什么样 */
  kind: PlaneControlKind | 'point' | 'handle' | 'bond' | 'switch';
  /** 驱动哪个参数 */
  param: string;
  /** 直线轨道 [x1,y1,x2,y2] */
  track?: ReadonlyArray<unknown>;
  /** 折线 / 曲线路径（动点沿路径走） */
  path?: ReadonlyArray<readonly [unknown, unknown]>;
  /** 圆周轨道 [cx,cy,r] */
  circle?: ReadonlyArray<unknown>;
  /** 手柄文字 */
  label?: string;
  color?: string;
  /** 关联元件 id（滑片画在变阻器上） */
  host?: string;
}

/** 读数：沿用 lab-scene 的结构（label/expr/unit/digits/text），复用 lab-sim 的求值器 */
export interface PlaneReadoutSpec {
  label: string;
  expr: string;
  unit?: string;
  digits?: number;
  text?: { when: string; yes: string; no: string };
}

/** 动画：让滑片 / 动点 / 液面自己往复运动，不需要老师一直拖 */
export interface PlaneAnimationSpec {
  param: string;
  from: number;
  to: number;
  /** 单程秒数 */
  dur: number;
  /** 默认往复（三角波）；'once' 为单程 */
  mode?: 'pingpong' | 'once' | 'loop';
}

export interface LabPlaneSpec {
  /** 固定 960×600 正交画布 */
  width: number;
  height: number;
  /** 参数语义（kind/dragId/group…）：UI 按它给不同控件，动画按它钳制范围 */
  paramSpecs: readonly PlaneParamSpec[];
  elements: readonly PlaneElementSpec[];
  wires: readonly PlaneWireSpec[];
  draggables: readonly PlaneDraggableSpec[];
  readouts: readonly PlaneReadoutSpec[];
  animation: PlaneAnimationSpec | null;
}

export interface PlaneParseResult {
  ok: boolean;
  spec: LabPlaneSpec;
  params: PlaneParamSpec[];
  warnings: string[];
  reason?: string;
}

// ============================================================ 电路符号库（初高中全量）

/**
 * 符号生成函数：以 (0,0) 为中心画一个约 60×40 的国标符号。
 * 返回 SVG 片段，由 renderPlaneSvg 包一层 <g transform>，模型碰不到标签。
 */
type SymbolFn = (e: PlaneElementSpec, env: Record<string, number>) => string;

const S = '#d8e6ff';           // 默认描边
const ACC = '#ffd166';         // 强调（可动部件）
const ON = '#5ee0a8';          // 通电 / 闭合
const OFF = '#8794ad';         // 断开

/** 两端引脚：所有两端元件统一从 -42 到 +42，方便连线自动吸附 */
const LEADS = (c: string): string =>
  `<line x1="-42" y1="0" x2="-22" y2="0" stroke="${c}" stroke-width="2.6"/>` +
  `<line x1="22" y1="0" x2="42" y2="0" stroke="${c}" stroke-width="2.6"/>`;

const rectZig = (c: string): string =>
  `<rect x="-22" y="-11" width="44" height="22" rx="2" fill="none" stroke="${c}" stroke-width="2.6"/>`;

const CIRCUIT: Record<string, SymbolFn> = {
  // —— 电源 ——
  cell: (e, _) => `${LEADS(S)}<line x1="-8" y1="-16" x2="-8" y2="16" stroke="${S}" stroke-width="3"/><line x1="4" y1="-9" x2="4" y2="9" stroke="${S}" stroke-width="2.2"/><text x="26" y="-16" font-size="13" fill="${ACC}">+</text>`,
  battery: (e, _) => `${LEADS(S)}<line x1="-14" y1="-16" x2="-14" y2="16" stroke="${S}" stroke-width="3"/><line x1="-4" y1="-9" x2="-4" y2="9" stroke="${S}" stroke-width="2.2"/><line x1="6" y1="-16" x2="6" y2="16" stroke="${S}" stroke-width="3"/><line x1="16" y1="-9" x2="16" y2="9" stroke="${S}" stroke-width="2.2"/><text x="30" y="-16" font-size="13" fill="${ACC}">+</text>`,
  dcSource: (e, _) => `<circle cx="0" cy="0" r="21" fill="none" stroke="${S}" stroke-width="2.6"/>${LEADS(S)}<line x1="-9" y1="-5" x2="-9" y2="5" stroke="${S}" stroke-width="2.4"/><line x1="4" y1="-10" x2="4" y2="10" stroke="${S}" stroke-width="2.4"/>`,
  acSource: (e, _) => `<circle cx="0" cy="0" r="21" fill="none" stroke="${S}" stroke-width="2.6"/>${LEADS(S)}<path d="M -13 0 Q -6 -12 0 0 Q 6 12 13 0" fill="none" stroke="${S}" stroke-width="2.4"/>`,
  solarCell: (e, _) => `${rectZig(S)}${LEADS(S)}<path d="M -12 -18 L -2 -18 M -6 -24 L 4 -24" stroke="${ACC}" stroke-width="2"/>`,

  // —— 开关 / 控制 ——
  switch: (e, env) => {
    const closed = e.bind ? (env[e.bind] ?? 0) > 0.5 : false;
    return `${LEADS(S)}<circle cx="-20" cy="0" r="2.6" fill="${S}"/><circle cx="20" cy="0" r="2.6" fill="${S}"/>` +
      (closed
        ? `<line x1="-20" y1="0" x2="20" y2="0" stroke="${ON}" stroke-width="3"/>`
        : `<line x1="-20" y1="0" x2="16" y2="-15" stroke="${OFF}" stroke-width="3"/>`) +
      `<text x="-4" y="26" font-size="12" fill="${closed ? ON : OFF}">${closed ? '闭合' : '断开'}</text>`;
  },
  switchClosed: (e, _) => `${LEADS(S)}<line x1="-20" y1="0" x2="20" y2="0" stroke="${ON}" stroke-width="3"/>`,
  knifeSwitch: (e, env) => CIRCUIT.switch!(e, env),
  pushButton: (e, _) => `${LEADS(S)}<line x1="-12" y1="-14" x2="12" y2="-14" stroke="${S}" stroke-width="2.4"/><line x1="0" y1="-14" x2="0" y2="-4" stroke="${ACC}" stroke-width="2.4"/><circle cx="-18" cy="0" r="2.4" fill="${S}"/><circle cx="18" cy="0" r="2.4" fill="${S}"/>`,
  changeover: (e, env) => {
    const v = e.bind ? Math.round(env[e.bind] ?? 0) : 0;
    const y = v <= 0 ? -12 : v === 1 ? 0 : 12;
    return `${LEADS(S)}<circle cx="-20" cy="0" r="2.6" fill="${S}"/><circle cx="20" cy="-12" r="2.6" fill="${S}"/><circle cx="20" cy="0" r="2.6" fill="${S}"/><circle cx="20" cy="12" r="2.6" fill="${S}"/><line x1="-20" y1="0" x2="20" y2="${y}" stroke="${ON}" stroke-width="2.8"/>`;
  },
  relay: (e, _) => `${rectZig(S)}${LEADS(S)}<text x="-6" y="5" font-size="13" fill="${S}">K</text>`,

  // —— 电阻 / 负载 ——
  resistor: (e, _) => `${LEADS(S)}${rectZig(S)}`,
  rheostat: (e, _) => `${LEADS(S)}${rectZig(S)}<path d="M -14 -20 L 14 -20" stroke="${ACC}" stroke-width="2"/>`,
  potentiometer: (e, _) => `${LEADS(S)}${rectZig(S)}<line x1="0" y1="-24" x2="0" y2="-11" stroke="${ACC}" stroke-width="2.4"/>`,
  lamp: (e, _) => `${LEADS(S)}<circle cx="0" cy="0" r="18" fill="none" stroke="${S}" stroke-width="2.6"/><path d="M -12 -12 L 12 12 M 12 -12 L -12 12" stroke="${S}" stroke-width="2.2"/>`,
  motor: (e, _) => `${LEADS(S)}<circle cx="0" cy="0" r="19" fill="none" stroke="${S}" stroke-width="2.6"/><text x="-7" y="7" font-size="17" fill="${S}">M</text>`,
  buzzer: (e, _) => `${LEADS(S)}<path d="M -20 -14 A 20 20 0 0 1 20 -14 Z" fill="none" stroke="${S}" stroke-width="2.6"/><line x1="-20" y1="-14" x2="20" y2="-14" stroke="${S}" stroke-width="2.4"/>`,
  heater: (e, _) => `${LEADS(S)}<path d="M -22 0 L -16 -10 L -10 10 L -4 -10 L 2 10 L 8 -10 L 14 10 L 20 0" fill="none" stroke="${S}" stroke-width="2.4"/>`,
  electrolytic: (e, _) => `${LEADS(S)}<path d="M -18 -14 L -18 14 M 18 -14 L 18 14" stroke="${S}" stroke-width="2.6"/><text x="-4" y="5" font-size="13" fill="${ACC}">+</text>`,
  speaker: (e, _) => `${LEADS(S)}<path d="M -16 -10 L -4 -10 L 10 -20 L 10 20 L -4 10 L -16 10 Z" fill="none" stroke="${S}" stroke-width="2.4"/>`,

  // —— 仪表 ——
  ammeter: (e, _) => `${LEADS(S)}<circle cx="0" cy="0" r="21" fill="none" stroke="${S}" stroke-width="2.6"/><text x="-8" y="7" font-size="18" fill="${S}">A</text>`,
  voltmeter: (e, _) => `${LEADS(S)}<circle cx="0" cy="0" r="21" fill="none" stroke="${S}" stroke-width="2.6"/><text x="-8" y="7" font-size="18" fill="${S}">V</text>`,
  galvanometer: (e, _) => `${LEADS(S)}<circle cx="0" cy="0" r="21" fill="none" stroke="${S}" stroke-width="2.6"/><text x="-8" y="7" font-size="18" fill="${S}">G</text>`,
  ohmmeter: (e, _) => `${LEADS(S)}<circle cx="0" cy="0" r="21" fill="none" stroke="${S}" stroke-width="2.6"/><text x="-9" y="7" font-size="16" fill="${S}">Ω</text>`,
  multimeter: (e, _) => `${LEADS(S)}<circle cx="0" cy="0" r="21" fill="none" stroke="${S}" stroke-width="2.6"/><text x="-10" y="6" font-size="14" fill="${S}">多用</text>`,

  // —— 半导体 / 敏感元件 ——
  diode: (e, _) => `${LEADS(S)}<path d="M -12 -13 L -12 13 L 10 0 Z" fill="none" stroke="${S}" stroke-width="2.4"/><line x1="10" y1="-13" x2="10" y2="13" stroke="${S}" stroke-width="2.4"/>`,
  led: (e, _) => `${CIRCUIT.diode!(e, {})}<path d="M 4 -24 L 16 -32 M 12 -20 L 24 -28" stroke="${ACC}" stroke-width="2"/>`,
  photodiode: (e, _) => `${CIRCUIT.diode!(e, {})}<path d="M -22 -24 L -10 -32 M -16 -20 L -4 -28" stroke="${ACC}" stroke-width="2"/>`,
  transistor: (e, _) => `${LEADS(S)}<circle cx="0" cy="0" r="20" fill="none" stroke="${S}" stroke-width="2"/><line x1="-6" y1="-12" x2="-6" y2="12" stroke="${S}" stroke-width="2.4"/><line x1="-6" y1="-6" x2="12" y2="-16" stroke="${S}" stroke-width="2"/><line x1="-6" y1="6" x2="12" y2="16" stroke="${S}" stroke-width="2"/>`,
  thermistor: (e, _) => `${LEADS(S)}${rectZig(S)}<path d="M -20 -20 L 12 12" stroke="${ACC}" stroke-width="2"/>`,
  photoresistor: (e, _) => `${LEADS(S)}${rectZig(S)}<path d="M -18 -22 L -8 -32 M -10 -22 L 0 -32" stroke="${ACC}" stroke-width="2"/>`,
  varistor: (e, _) => `${LEADS(S)}${rectZig(S)}<line x1="-22" y1="-18" x2="22" y2="-18" stroke="${ACC}" stroke-width="2"/>`,

  // —— 储能 / 电磁 ——
  capacitor: (e, _) => `${LEADS(S)}<line x1="-7" y1="-16" x2="-7" y2="16" stroke="${S}" stroke-width="3"/><line x1="7" y1="-16" x2="7" y2="16" stroke="${S}" stroke-width="3"/>`,
  inductor: (e, _) => `${LEADS(S)}<path d="M -22 0 Q -16 -14 -10 0 Q -4 -14 2 0 Q 8 -14 14 0 Q 20 -14 22 0" fill="none" stroke="${S}" stroke-width="2.4"/>`,
  coil: (e, _) => CIRCUIT.inductor!(e, {}),
  transformer: (e, _) => `${CIRCUIT.inductor!({ ...e, at: [0, 0] }, {})}<line x1="0" y1="-20" x2="0" y2="20" stroke="${S}" stroke-width="2"/>`,
  fuse: (e, _) => `${LEADS(S)}<rect x="-22" y="-9" width="44" height="18" rx="2" fill="none" stroke="${S}" stroke-width="2.4"/><line x1="-18" y1="0" x2="18" y2="0" stroke="${ACC}" stroke-width="2"/>`,
  ground: (e, _) => `<line x1="0" y1="-20" x2="0" y2="0" stroke="${S}" stroke-width="2.6"/><line x1="-16" y1="0" x2="16" y2="0" stroke="${S}" stroke-width="2.6"/><line x1="-10" y1="7" x2="10" y2="7" stroke="${S}" stroke-width="2.4"/><line x1="-5" y1="14" x2="5" y2="14" stroke="${S}" stroke-width="2.2"/>`,
  junction: (e, _) => `<circle cx="0" cy="0" r="4.5" fill="${S}"/>`,
  terminal: (e, _) => `<circle cx="0" cy="0" r="6" fill="none" stroke="${S}" stroke-width="2.4"/>`,
  wire: (e, _) => `<line x1="-42" y1="0" x2="42" y2="0" stroke="${S}" stroke-width="2.6"/>`,
  cross: (e, _) => `<line x1="-20" y1="0" x2="20" y2="0" stroke="${S}" stroke-width="2.4"/><line x1="0" y1="-20" x2="0" y2="20" stroke="${S}" stroke-width="2.4"/><path d="M -8 -8 A 11 11 0 0 1 8 -8" fill="none" stroke="${S}" stroke-width="2"/>`,
  magnet: (e, _) => `<rect x="-26" y="-13" width="52" height="26" rx="2" fill="none" stroke="${S}" stroke-width="2.4"/><line x1="0" y1="-13" x2="0" y2="13" stroke="${S}" stroke-width="2"/><text x="-22" y="6" font-size="15" fill="${ACC}">N</text><text x="8" y="6" font-size="15" fill="${S}">S</text>`,
  compass: (e, _) => `<circle cx="0" cy="0" r="18" fill="none" stroke="${S}" stroke-width="2"/><path d="M 0 -14 L 5 0 L 0 14 L -5 0 Z" fill="${ACC}"/>`,
};

/** 几何 / 通用图元（非电路题也走同一套） */
const GEOMETRY: Record<string, SymbolFn> = {
  dot: (e, _) => `<circle cx="0" cy="0" r="5" fill="${ACC}"/>`,
  line: (e, env) => {
    const [x2, y2] = e.to ?? [40, 0];
    return `<line x1="0" y1="0" x2="${n(x2, env, 40)}" y2="${n(y2, env, 0)}" stroke="${S}" stroke-width="2.6"/>`;
  },
  polyline: (e, env) => polyPoints(e.points, env),
  polygon: (e, env) => polyPoints(e.points, env, true),
  rect: (e, env) => {
    const [w, h] = e.to ?? [60, 40];
    return `<rect x="${-n(w, env, 60) / 2}" y="${-n(h, env, 40) / 2}" width="${n(w, env, 60)}" height="${n(h, env, 40)}" fill="none" stroke="${S}" stroke-width="2.4"/>`;
  },
  circle: (e, env) => `<circle cx="0" cy="0" r="${n(e.r, env, 28)}" fill="none" stroke="${S}" stroke-width="2.4"/>`,
  arc: (e, env) => `<path d="M ${-n(e.r, env, 28)} 0 A ${n(e.r, env, 28)} ${n(e.r, env, 28)} 0 0 1 0 ${-n(e.r, env, 28)}" fill="none" stroke="${ACC}" stroke-width="2.4"/>`,
  arrow: (e, env) => {
    const [x2, y2] = e.to ?? [60, 0];
    return `<line x1="0" y1="0" x2="${n(x2, env, 60)}" y2="${n(y2, env, 0)}" stroke="${ACC}" stroke-width="3" marker-end="url(#pa)"/>`;
  },
  vector: (e, env) => GEOMETRY.arrow!(e, env),
  axis: (e, _) => `<line x1="-40" y1="0" x2="40" y2="0" stroke="${OFF}" stroke-width="1.6" marker-end="url(#pa)"/><line x1="0" y1="30" x2="0" y2="-30" stroke="${OFF}" stroke-width="1.6" marker-end="url(#pa)"/><text x="34" y="-6" font-size="12" fill="${OFF}">x</text><text x="6" y="-26" font-size="12" fill="${OFF}">y</text>`,
  curve: (e, env) => {
    const x0 = e.x0 ?? -3, x1 = e.x1 ?? 3, expr = e.expr ?? 'x';
    const c = compileExpr(expr);
    const pts: string[] = [];
    for (let i = 0; i <= 48; i += 1) {
      const xv = x0 + (x1 - x0) * i / 48;
      const yv = c.ok ? c.expr.eval({ ...env, x: xv }) : 0;
      if (Number.isFinite(yv)) pts.push(`${40 + xv * 12},${40 - yv * 12}`);
    }
    return pts.length > 1 ? `<polyline points="${pts.join(' ')}" fill="none" stroke="${ACC}" stroke-width="2.6"/>` : '';
  },
  text: (e, _) => `<text x="0" y="0" font-size="18" text-anchor="middle" fill="${S}">${esc(e.label ?? e.value ?? '')}</text>`,
  angleMark: (e, env) => `<path d="M ${n(e.r, env, 26)} 0 A ${n(e.r, env, 26)} ${n(e.r, env, 26)} 0 0 0 0 ${-n(e.r, env, 26)}" fill="none" stroke="${ACC}" stroke-width="2.2"/>`,
  measure: (e, env) => {
    const [x2, y2] = e.to ?? [80, 0];
    return `<line x1="0" y1="0" x2="${n(x2, env, 80)}" y2="${n(y2, env, 0)}" stroke="${ACC}" stroke-width="1.8" stroke-dasharray="5 4"/><text x="${n(x2, env, 80) / 2}" y="-8" font-size="13" text-anchor="middle" fill="${ACC}">${esc(e.label ?? '')}</text>`;
  },
  mirror: (e, _) => `<line x1="0" y1="-30" x2="0" y2="30" stroke="${S}" stroke-width="3"/><path d="M -8 -26 L -8 -18 M -8 -12 L -8 -4 M -8 2 L -8 10 M -8 16 L -8 24" stroke="${OFF}" stroke-width="1.8"/>`,
  lens: (e, _) => `<path d="M 0 -28 Q 12 0 0 28 Q -12 0 0 -28 Z" fill="rgba(120,200,255,.18)" stroke="${S}" stroke-width="2.4"/><line x1="-16" y1="0" x2="16" y2="0" stroke="${OFF}" stroke-width="1.4" stroke-dasharray="4 4"/>`,
  prism: (e, _) => `<polygon points="0,-28 24,22 -24,22" fill="rgba(120,200,255,.12)" stroke="${S}" stroke-width="2.4"/>`,
  ray: (e, env) => GEOMETRY.arrow!({ ...e, to: e.to ?? [90, 0] }, env),
  spring: (e, _) => `<path d="M -30 0 L -24 -8 L -16 8 L -8 -8 L 0 8 L 8 -8 L 16 8 L 24 -8 L 30 0" fill="none" stroke="${S}" stroke-width="2.2"/>`,
  pulley: (e, _) => `<circle cx="0" cy="0" r="20" fill="none" stroke="${S}" stroke-width="2.4"/><line x1="0" y1="-20" x2="0" y2="-34" stroke="${S}" stroke-width="2"/>`,
  incline: (e, _) => `<polygon points="-40,22 40,22 40,-18" fill="rgba(120,160,220,.12)" stroke="${S}" stroke-width="2.4"/>`,
  block: (e, _) => `<rect x="-16" y="-12" width="32" height="24" rx="2" fill="rgba(255,196,107,.18)" stroke="${ACC}" stroke-width="2.4"/>`,
  container: (e, _) => `<path d="M -26 -24 L -26 26 L 26 26 L 26 -24" fill="none" stroke="${S}" stroke-width="2.6"/>`,
  liquid: (e, _) => `<rect x="-24" y="0" width="48" height="24" fill="rgba(90,190,255,.28)"/><line x1="-26" y1="0" x2="26" y2="0" stroke="${ACC}" stroke-width="2.4"/>`,
  valve: (e, _) => `<path d="M -18 -12 L 0 0 L -18 12 Z M 18 -12 L 0 0 L 18 12 Z" fill="none" stroke="${ACC}" stroke-width="2.4"/>`,
  piston: (e, _) => `<rect x="-22" y="-8" width="44" height="16" fill="rgba(255,196,107,.2)" stroke="${ACC}" stroke-width="2.4"/><line x1="0" y1="-8" x2="0" y2="-30" stroke="${S}" stroke-width="2.4"/>`,
  molecule: (e, _) => `<circle cx="0" cy="0" r="10" fill="${ACC}"/><circle cx="-26" cy="-16" r="6" fill="${S}"/><circle cx="26" cy="-16" r="6" fill="${S}"/><line x1="-8" y1="-5" x2="-21" y2="-13" stroke="${S}" stroke-width="2.2"/><line x1="8" y1="-5" x2="21" y2="-13" stroke="${S}" stroke-width="2.2"/>`,
  orbit: (e, env) => `<ellipse cx="0" cy="0" rx="${n(e.r, env, 34)}" ry="${n(e.r, env, 34) * 0.5}" fill="none" stroke="${S}" stroke-width="2" stroke-dasharray="5 4"/>`,
  field: (e, _) => `<line x1="-30" y1="0" x2="30" y2="0" stroke="${ACC}" stroke-width="2" marker-end="url(#pa)"/><text x="-6" y="-10" font-size="13" fill="${ACC}">B</text>`,
  pendulum: (e, _) => `<line x1="0" y1="-30" x2="0" y2="0" stroke="${S}" stroke-width="2"/><circle cx="0" cy="0" r="8" fill="${ACC}"/>`,
  // —— Vbeta-fix7：跨学科装置（化学 / 生物 / 地理）。模型按题意写出这些符号时，
  //    旧白名单不认识会把整题判成「2D 场景没有可用元件」，老师拿到空壳。
  electrode: (e, _) => `<line x1="0" y1="-30" x2="0" y2="30" stroke="${S}" stroke-width="3"/><text x="10" y="-18" font-size="12" fill="${ACC}">${esc(e.label ?? '')}</text>`,
  plate: (e, env) => {
    const [x2, y2] = e.to ?? [120, 0];
    return `<line x1="0" y1="0" x2="${n(x2, env, 120)}" y2="${n(y2, env, 0)}" stroke="${S}" stroke-width="4"/>`;
  },
  membrane: (e, _) => `<line x1="-34" y1="-12" x2="34" y2="-12" stroke="${ACC}" stroke-width="2" stroke-dasharray="4 3"/><line x1="-34" y1="12" x2="34" y2="12" stroke="${ACC}" stroke-width="2" stroke-dasharray="4 3"/>`,
  screen: (e, _) => `<line x1="0" y1="-34" x2="0" y2="34" stroke="${S}" stroke-width="3"/><path d="M 0 -30 L 12 -22 M 0 -14 L 12 -6 M 0 2 L 12 10 M 0 18 L 12 26" stroke="${OFF}" stroke-width="1.6"/>`,
  contour: (e, env) => {
    const r = n(e.r, env, 34);
    const rings = [1, 0.7, 0.42].map((k) =>
      `<ellipse cx="0" cy="0" rx="${(r * k).toFixed(1)}" ry="${(r * k * 0.62).toFixed(1)}" fill="none" stroke="${S}" stroke-width="1.8"/>`,
    ).join('');
    return rings + (e.label
      ? `<text x="${(-r - 10).toFixed(1)}" y="${(-r * 0.62 - 6).toFixed(1)}" font-size="12" fill="${ACC}">${esc(e.label, 24)}</text>`
      : '');
  },
  map: (e, env) => GEOMETRY.contour!(e, env),
};

/** 合并后的符号库（单一事实源，提示词与校验都读它） */
export const PLANE_SYMBOLS: Readonly<Record<string, SymbolFn>> = { ...CIRCUIT, ...GEOMETRY };

/** 模型常写的别名 → 标准 kind，不让一份好场景因为一个词被丢掉 */
export const SYMBOL_ALIASES: Readonly<Record<string, string>> = {
  batterycell: 'cell', cells: 'battery', powersupply: 'dcSource', powersource: 'dcSource',
  ac: 'acSource', supply: 'battery', source: 'battery',
  openswitch: 'switch', closedswitch: 'switchClosed', key: 'switch', keyswitch: 'knifeSwitch',
  button: 'pushButton', spdt: 'changeover', selector: 'changeover',
  resistance: 'resistor', r: 'resistor', variableresistor: 'rheostat', slider: 'rheostat',
  variableresistance: 'rheostat', pot: 'potentiometer', bulb: 'lamp', lightbulb: 'lamp',
  electricalmotor: 'motor', bell: 'buzzer', resistorbox: 'resistor', heating: 'heater',
  currentmeter: 'ammeter', a: 'ammeter', voltagemeter: 'voltmeter', v: 'voltmeter',
  g: 'galvanometer', ohm: 'ohmmeter',
  semiconductordiode: 'diode', lightemittingdiode: 'led', photoresistance: 'photoresistor',
  thermoresistance: 'thermistor', lightsensitiveresistor: 'photoresistor',
  capacitance: 'capacitor', condenser: 'capacitor', c: 'capacitor',
  solenoid: 'coil', inductance: 'inductor', l: 'inductor', mutualinductor: 'transformer',
  earth: 'ground', gnd: 'ground', node: 'junction', dotnode: 'junction',
  connectingwire: 'wire', lead: 'wire', crossing: 'cross',
  point: 'dot', segment: 'line', polygonline: 'polyline', square: 'rect',
  circ: 'circle', anglearc: 'arc', force: 'arrow', velocity: 'arrow',
  coordinate: 'axis', functiongraph: 'curve', graph: 'curve', annotation: 'text',
  dimension: 'measure', planeMirror: 'mirror', convexlens: 'lens', concaveLens: 'lens',
  lightRay: 'ray', inclinePlane: 'incline', mass: 'block', beaker: 'container',
  water: 'liquid', atom: 'molecule', ellipse: 'orbit',
  // Vbeta-fix7：跨学科装置别名（键同样会被 normalizeSymbolKind 小写化，见下方索引）
  electrodeplate: 'electrode', anode: 'electrode', cathode: 'electrode', electrodes: 'electrode',
  parallelplate: 'plate', plateelectrode: 'plate',
  semipermeable: 'membrane', cellmembrane: 'membrane',
  lightscreen: 'screen', contourline: 'contour', isoline: 'contour', elevationline: 'contour',
};

/**
 * Vbeta-fix7：符号名的大小写 / 驼峰兼容索引。
 *
 * 旧实现把输入一律小写化后直接查表，于是提示词里明明白白列出的
 * dcSource / acSource / solarCell / switchClosed / knifeSwitch / pushButton
 * 全部查不到（表里 key 是驼峰），别名表里的 planeMirror / lightRay /
 * inclinePlane 也永远命中不了 —— 模型照提示词写，元件却被整份丢弃。
 * 现在先精确匹配，再用统一小写索引兜底，两种写法都认。
 */
const SYMBOL_INDEX: ReadonlyMap<string, string> = new Map(
  Object.keys(PLANE_SYMBOLS).map((k) => [k.toLowerCase().replace(/[\s_-]/g, ''), k]),
);
const ALIAS_INDEX: ReadonlyMap<string, string> = new Map(
  Object.entries(SYMBOL_ALIASES).map(([k, v]) => [k.toLowerCase().replace(/[\s_-]/g, ''), v]),
);

export function normalizeSymbolKind(raw: string): string | null {
  const trimmed = raw.trim();
  if (Object.prototype.hasOwnProperty.call(PLANE_SYMBOLS, trimmed)) return trimmed;
  const k = trimmed.toLowerCase().replace(/[\s_-]/g, '');
  return SYMBOL_INDEX.get(k) ?? ALIAS_INDEX.get(k) ?? null;
}

/** 提示词用的符号清单（分组，模型照着选） */
export const PLANE_SYMBOL_HELP: readonly string[] = [
  '【电源】cell 单节电池 / battery 电池组 / dcSource 直流电源 / acSource 交流电源 / solarCell 光电池',
  '【开关】switch 开关(写 bind 绑定开关参数，自动画开合) / switchClosed 闭合开关 / knifeSwitch 闸刀 / pushButton 按钮 / changeover 换向三档 / relay 继电器',
  '【负载】resistor 定值电阻 / rheostat 滑动变阻器(配 draggables 的 slider) / potentiometer 电位器 / lamp 灯泡 / motor 电动机 / buzzer 电铃 / heater 电热器 / electrolytic 电解槽 / speaker 扬声器',
  '【仪表】ammeter 电流表 / voltmeter 电压表 / galvanometer 灵敏电流计 / ohmmeter 欧姆表 / multimeter 多用表',
  '【半导体】diode 二极管 / led 发光二极管 / photodiode 光电二极管 / transistor 三极管 / thermistor 热敏电阻 / photoresistor 光敏电阻 / varistor 压敏电阻',
  '【电磁储能】capacitor 电容 / inductor 电感 / coil 螺线管 / transformer 变压器 / fuse 保险丝 / magnet 磁铁 / compass 小磁针',
  '【连接】wire 导线 / junction 连接点 / terminal 接线柱 / cross 交叉不连接 / ground 接地',
  '【几何与通用】dot 点 / line 线段(to) / polyline 折线(points) / polygon 多边形 / rect 矩形(to=[宽,高]) / circle 圆(r) / arc 圆弧 / arrow 矢量(to) / axis 坐标轴 / curve 函数曲线(expr,x0,x1) / text 文字 / angleMark 角标 / measure 尺寸标注',
  '【光学力学】mirror 平面镜 / lens 透镜 / prism 棱镜 / ray 光线 / spring 弹簧 / pulley 滑轮 / incline 斜面 / block 物块 / container 容器 / liquid 液面 / valve 阀门 / piston 活塞 / molecule 分子 / orbit 轨道 / field 场 / pendulum 单摆',
  '【跨学科通用】electrode 电极 / plate 极板 / membrane 半透膜 / screen 光屏 / contour 等高线（map 同义）',
];

// ============================================================ 工具

function esc(v: unknown, max = 60): string {
  const s = String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function color(v: unknown, fallback: string): string {
  return typeof v === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) ? v : fallback;
}
function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
/** 坐标分量：数字直接用，字符串当表达式按参数环境求值（无 eval） */
function n(v: unknown, env: Record<string, number>, fallback: number): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
  if (typeof v === 'string' && v.trim() && v.length <= 240) {
    const c = compileExpr(v);
    if (c.ok) {
      try {
        const r = c.expr.eval(env);
        return Number.isFinite(r) ? r : fallback;
      } catch { return fallback; }
    }
  }
  return fallback;
}
function pt(p: readonly unknown[] | undefined, env: Record<string, number>, fb: [number, number]): [number, number] {
  if (!p || p.length < 2) return fb;
  return [n(p[0], env, fb[0]), n(p[1], env, fb[1])];
}
function polyPoints(points: ReadonlyArray<readonly [unknown, unknown]> | undefined, env: Record<string, number>, close = false): string {
  if (!points || points.length < 2) return '';
  const pts = points.slice(0, 64).map((p) => pt(p, env, [0, 0]).join(',')).join(' ');
  return close
    ? `<polygon points="${pts}" fill="rgba(120,180,255,.10)" stroke="${S}" stroke-width="2.4"/>`
    : `<polyline points="${pts}" fill="none" stroke="${S}" stroke-width="2.4"/>`;
}

/** 参数环境：params + 动画覆盖值 + t；字符串表达式都在这里求值 */
export function planeEnv(params: Readonly<Record<string, number>>, t = 0): Record<string, number> {
  const env: Record<string, number> = { t, pi: Math.PI, e: Math.E };
  for (const [k, v] of Object.entries(params)) if (Number.isFinite(v)) env[k] = v;
  return env;
}

/** 动画值：往复三角波（默认）/ 单程 / 循环，纯函数可测 */
export function planeAnimationValue(anim: PlaneAnimationSpec | null, t: number): number | null {
  if (!anim) return null;
  const dur = Math.max(0.1, anim.dur);
  const p = (t % dur) / dur;
  if (anim.mode === 'once') return anim.from + (anim.to - anim.from) * Math.min(1, t / dur);
  if (anim.mode === 'loop') return anim.from + (anim.to - anim.from) * p;
  // pingpong：0→1→0，用余弦保证端点平滑
  return anim.from + (anim.to - anim.from) * (0.5 - 0.5 * Math.cos(2 * Math.PI * p));
}

/**
 * Vbeta-fix6：场景动画周期（秒）。
 *
 * 真机截图里实验台开着跑了 99 秒，HUD 显示「t = 99.08 s」，而同一屏上
 * 「P 粒子运动时间 0.17 s / Q 0.06 s」—— 读数里凡是引用 `t` 的表达式
 * 也会按 99 秒算飞。动画本身按 `animation.dur` 循环（见 planeAnimationValue），
 * 所以 HUD 与读数只该显示**当前循环内的相位时间**，不该显示累计播放时长。
 */
export function sceneTimeSpan(plane: LabPlaneSpec | null | undefined, fallback = 4): number {
  const d = plane?.animation?.dur;
  return typeof d === 'number' && Number.isFinite(d) && d > 0 ? Math.max(0.5, d) : fallback;
}

/** 把累计播放时间折叠到 [0, span)，纯函数可测 */
export function scenePhaseTime(t: number, span: number): number {
  if (!(span > 0) || !Number.isFinite(t)) return t;
  return ((t % span) + span) % span;
}

/**
 * 本帧真正生效的参数：把动画值覆盖到对应参数上（并按该参数的 min/max 钳制）。
 * 渲染层与读数层都调它，保证「画面上的滑片位置」和「读数」永远对得上。
 */
export function effectivePlaneParams(
  plane: LabPlaneSpec,
  params: Readonly<Record<string, number>>,
  t: number,
): Record<string, number> {
  const out: Record<string, number> = { ...params };
  const v = planeAnimationValue(plane.animation, t);
  if (plane.animation && v !== null) {
    const p = plane.paramSpecs.find((x) => x.key === plane.animation!.param);
    out[plane.animation.param] = p ? clamp(v, Math.min(p.min, p.max), Math.max(p.min, p.max)) : v;
  }
  return out;
}

/**
 * Vbeta-fix5：某一帧真正生效的参数，**画面与读数必须调同一个函数**。
 *
 * 旧实现里 PlaneStage 写 `playing && !dragging ? effective(...) : {...params}`，
 * 而 LabWindow 的 2D rAF 只判断「正在拖」、没判断 playing，于是按下暂停后
 * 画面停在老师手动拖到的位置，右侧读数却仍按动画值计算 —— 滑片在 0.35、
 * 电流却显示 0.72 对应的数，图和数对不上。这类「看着能动能拖、数是假的」
 * 正是老师反复反馈的问题。现在两端统一走这里：
 *   播放中且没在拖 → 动画覆盖值；暂停 / 拖动中 → 手动参数值。
 */
export function planeFrameParams(
  plane: LabPlaneSpec,
  params: Readonly<Record<string, number>>,
  t: number,
  playing: boolean,
  dragging: boolean,
): Record<string, number> {
  return playing && !dragging ? effectivePlaneParams(plane, params, t) : { ...params };
}

// ============================================================ 校验 / 归一

const MAX_ELEMENTS = 120;
const MAX_WIRES = 200;
const MAX_DRAGGABLES = 24;
const MAX_PLANE_PARAMS = 10;
const MAX_PLANE_READOUTS = 8;

/**
 * 把模型给的 2D 场景收敛成安全 spec。
 *
 * 关键：**2D 不套用 3D 的 requireRich 硬规则**（≥4 实体 / ≥3 kind / ≥2 读数 /
 * 至少 1 个体面类）。平面图只要「有元件或图元 + 连线/可拖对象」就算成立；
 * 否则一张标准串联电路图会被判「实体不足」整份打回，老师白等两轮模型。
 */
export function validateLabPlaneSpec(
  raw: unknown,
  opts: { requireRich?: boolean; extraVars?: readonly string[] } = {},
): PlaneParseResult {
  const warnings: string[] = [];
  const empty: LabPlaneSpec = { width: 960, height: 600, paramSpecs: [], elements: [], wires: [], draggables: [], readouts: [], animation: null };
  const fail = (reason: string): PlaneParseResult => ({ ok: false, spec: empty, params: [], warnings, reason });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('plane 不是 JSON 对象');
  const o = raw as Record<string, unknown>;

  // —— params ——
  const rawParams = Array.isArray(o.params) ? o.params : [];
  if (rawParams.length > MAX_PLANE_PARAMS) return fail(`平面实验参数最多 ${MAX_PLANE_PARAMS} 个`);
  const params: PlaneParamSpec[] = [];
  const paramKeys = new Set<string>();
  for (let i = 0; i < rawParams.length; i += 1) {
    const p = rawParams[i] as Record<string, unknown>;
    if (!p || typeof p !== 'object') { warnings.push(`params[${i}] 非法，已忽略`); continue; }
    /**
     * Vbeta-fix2 真机踩坑：旧正则 `[^A-Za-z_][^A-Za-z0-9_]*` 的否定类把**数字**
     * 也算成非法首字符，于是 `R1`/`R2`/`sw1`/`sw2` 全被洗成 `R_`/`sw_` ——
     * 两个参数撞车丢一个，引用它们的读数编译不过、拖动手柄也被整条丢弃。
     * 初高中题目里带数字下标的参数名极其常见，必须允许数字出现在非首位。
     */
    const key = typeof p.key === 'string'
      ? p.key.trim().replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z_]/, '_').slice(0, 24)
      : '';
    if (!key) { warnings.push(`params[${i}] 缺 key，已忽略`); continue; }
    if (paramKeys.has(key)) { warnings.push(`参数重复：${key}`); continue; }
    const min = num(p.min, 0), max = num(p.max, 1);
    const step = Math.max(1e-6, num(p.step, (max - min) / 100 || 0.01));
    const def = clamp(num(p.def, min), Math.min(min, max), Math.max(min, max));
    const kind = typeof p.kind === 'string' && PLANE_CONTROLS.some((c) => c.kind === p.kind)
      ? p.kind as PlaneControlKind : 'value';
    const options = Array.isArray(p.options) ? p.options.slice(0, 8).map((s) => esc(s, 24)) : undefined;
    params.push({
      key, label: esc(p.label ?? key, 24) || key, min, max, step, def,
      ...(typeof p.unit === 'string' ? { unit: esc(p.unit, 12) } : {}),
      ...(options && options.length ? { options } : {}),
      kind,
      ...(typeof p.dragId === 'string' ? { dragId: esc(p.dragId, 24) } : {}),
      ...(num(p.scale, 1) !== 1 ? { scale: num(p.scale, 1) } : {}),
      ...(typeof p.group === 'string' ? { group: esc(p.group, 20) } : {}),
    });
    paramKeys.add(key);
  }

  // —— elements ——
  const rawEls = Array.isArray(o.elements) ? o.elements : [];
  if (rawEls.length === 0) return fail('2D 场景没有任何元件（elements 为空）');
  if (rawEls.length > MAX_ELEMENTS) warnings.push(`元件超过 ${MAX_ELEMENTS} 个，多余的已忽略`);
  const elements: PlaneElementSpec[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < rawEls.length && elements.length < MAX_ELEMENTS; i += 1) {
    const e = rawEls[i] as Record<string, unknown>;
    if (!e || typeof e !== 'object') continue;
    const kind = normalizeSymbolKind(String(e.kind ?? ''));
    if (!kind) { warnings.push(`elements[${i}] 未知符号「${esc(e.kind, 20)}」，已忽略`); continue; }
    const id = esc(e.id ?? `el${i}`, 28) || `el${i}`;
    if (ids.has(id)) { warnings.push(`元件 id 重复：${id}，已忽略`); continue; }
    ids.add(id);
    const at = Array.isArray(e.at) && e.at.length >= 2 ? [e.at[0], e.at[1]] as const : [0, 0] as const;
    elements.push({
      id, kind, at,
      ...(typeof e.label === 'string' ? { label: esc(e.label, 40) } : {}),
      ...(typeof e.value === 'string' ? { value: esc(e.value, 24) } : {}),
      ...(typeof e.rot === 'number' && Number.isFinite(e.rot) ? { rot: clamp(e.rot, -360, 360) } : {}),
      ...(typeof e.color === 'string' ? { color: color(e.color, S) } : {}),
      ...(typeof e.bind === 'string' ? { bind: esc(e.bind, 24) } : {}),
      ...(Array.isArray(e.to) && e.to.length >= 2 ? { to: [e.to[0], e.to[1]] as const } : {}),
      ...(e.r !== undefined ? { r: e.r } : {}),
      ...(Array.isArray(e.points) ? { points: e.points.slice(0, 64).filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [p[0], p[1]] as const) } : {}),
      ...(typeof e.expr === 'string' ? { expr: e.expr.slice(0, 240) } : {}),
      ...(typeof e.x0 === 'number' ? { x0: num(e.x0, -3) } : {}),
      ...(typeof e.x1 === 'number' ? { x1: num(e.x1, 3) } : {}),
      ...(typeof e.when === 'string' ? { when: e.when.slice(0, 160) } : {}),
    });
  }
  if (elements.length === 0) return fail('2D 场景没有可用元件（符号名都不认识）');

  // —— wires ——
  const rawWires = Array.isArray(o.wires) ? o.wires : [];
  const wires: PlaneWireSpec[] = [];
  for (let i = 0; i < rawWires.length && wires.length < MAX_WIRES; i += 1) {
    const w = rawWires[i] as Record<string, unknown>;
    if (!w || typeof w !== 'object') continue;
    wires.push({
      ...(typeof w.from === 'string' ? { from: esc(w.from, 32) } : {}),
      ...(typeof w.to === 'string' ? { to: esc(w.to, 32) } : {}),
      ...(Array.isArray(w.points) ? { points: w.points.slice(0, 32).filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [p[0], p[1]] as const) } : {}),
      ...(typeof w.color === 'string' ? { color: color(w.color, S) } : {}),
      ...(w.dashed === true ? { dashed: true } : {}),
      ...(typeof w.current === 'string' ? { current: esc(w.current, 24) } : {}),
      ...(typeof w.when === 'string' ? { when: w.when.slice(0, 160) } : {}),
    });
  }

  // —— draggables（GeoGebra 式可拖对象）——
  const rawDrags = Array.isArray(o.draggables) ? o.draggables : [];
  const draggables: PlaneDraggableSpec[] = [];
  const dragKinds = new Set<string>([...PLANE_CONTROLS.map((c) => c.kind), 'point', 'handle', 'bond', 'switch']);
  for (let i = 0; i < rawDrags.length && draggables.length < MAX_DRAGGABLES; i += 1) {
    const d = rawDrags[i] as Record<string, unknown>;
    if (!d || typeof d !== 'object') continue;
    const kind = String(d.kind ?? 'point').trim().toLowerCase();
    if (!dragKinds.has(kind)) { warnings.push(`draggables[${i}] 未知控件 ${kind}，已忽略`); continue; }
    const param = typeof d.param === 'string' ? d.param.trim() : '';
    if (!param || !paramKeys.has(param)) { warnings.push(`draggables[${i}] 的 param「${esc(param, 20)}」不在 params 里，已忽略`); continue; }
    draggables.push({
      id: esc(d.id ?? `drag${i}`, 28) || `drag${i}`,
      kind: kind as PlaneDraggableSpec['kind'],
      param,
      ...(Array.isArray(d.track) && d.track.length >= 4 ? { track: d.track.slice(0, 4) } : {}),
      ...(Array.isArray(d.path) ? { path: d.path.slice(0, 64).filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [p[0], p[1]] as const) } : {}),
      ...(Array.isArray(d.circle) && d.circle.length >= 3 ? { circle: d.circle.slice(0, 3) } : {}),
      ...(typeof d.label === 'string' ? { label: esc(d.label, 24) } : {}),
      ...(typeof d.color === 'string' ? { color: color(d.color, ACC) } : {}),
      ...(typeof d.host === 'string' ? { host: esc(d.host, 28) } : {}),
    });
  }

  // —— readouts：表达式必须能编译，变量必须已声明 ——
  const rawReadouts = Array.isArray(o.readouts) ? o.readouts : [];
  const readouts: PlaneReadoutSpec[] = [];
  for (let i = 0; i < rawReadouts.length && readouts.length < MAX_PLANE_READOUTS; i += 1) {
    const r = rawReadouts[i] as Record<string, unknown>;
    if (!r || typeof r !== 'object') continue;
    const label = esc(r.label ?? `读数${i + 1}`, 24);
    const expr = typeof r.expr === 'string' ? r.expr.trim().slice(0, 240) : '';
    if (!expr) continue;
    // 定性读数：COND ? "文字A" : "文字B"
    const tm = /^\s*(.+?)\s*\?\s*"([^"]{0,40})"\s*:\s*"([^"]{0,40})"\s*$/.exec(expr);
    if (tm) {
      const c = compileExpr(tm[1]!, 'cond');
      if (!c.ok) { warnings.push(`读数「${label}」条件式无法编译，已忽略`); continue; }
      readouts.push({ label, expr, text: { when: tm[1]!.trim(), yes: esc(tm[2], 40), no: esc(tm[3], 40) }, ...(typeof r.unit === 'string' ? { unit: esc(r.unit, 12) } : {}) });
      continue;
    }
    const c = compileExpr(expr);
    if (!c.ok) { warnings.push(`读数「${label}」表达式无法编译，已忽略`); continue; }
    const known = new Set<string>([...paramKeys, ...(opts.extraVars ?? []), 't', 'pi', 'e']);
    const unknown = [...c.expr.vars].filter((v) => !known.has(v));
    if (unknown.length) { warnings.push(`读数「${label}」引用了未声明变量 ${unknown.join(',')}，已忽略`); continue; }
    readouts.push({ label, expr, ...(typeof r.unit === 'string' ? { unit: esc(r.unit, 12) } : {}), ...(r.digits != null && r.digits !== '' && typeof r.digits !== 'boolean' && Number.isFinite(Number(r.digits)) ? { digits: clamp(Math.round(Number(r.digits)), 0, 6) } : {}) });
  }

  // —— animation ——
  let animation: PlaneAnimationSpec | null = null;
  const a = o.animation;
  if (a && typeof a === 'object' && !Array.isArray(a)) {
    const an = a as Record<string, unknown>;
    const p = typeof an.param === 'string' ? an.param.trim() : '';
    if (p && paramKeys.has(p)) {
      const from = num(an.from, 0), to = num(an.to, 1);
      animation = {
        param: p, from, to,
        dur: clamp(num(an.dur, 4), 0.5, 60),
        mode: an.mode === 'once' || an.mode === 'loop' ? an.mode : 'pingpong',
      };
    } else if (p) warnings.push(`animation.param「${esc(p, 20)}」不在 params 里，动画已忽略`);
  }

  // 2D 的「成功」门槛：有元件即可；不要求读数、不要求 3D 实体、不要求引用参数
  if (opts.requireRich && elements.length === 0) return fail('2D 场景没有元件');
  if (readouts.length === 0) warnings.push('本题没有可计算读数（作图 / 证明类题目属正常）');

  return {
    ok: true,
    spec: { width: 960, height: 600, paramSpecs: params, elements, wires, draggables, readouts, animation },
    params,
    warnings,
  };
}

// ============================================================ 电路物理救援（fix8）

/**
 * Vbeta-fix8：让滑动变阻器滑片真正驱动电路。
 *
 * 真机反复反馈「生成无效果 / 无效」：截图里是一张 2D 电路，滑片手柄能拖、电流表与灯泡
 * 读数都在，但**拖动滑片时读数纹丝不动**。根因是模型把「电流表读数」当成了独立输入参数、
 * 而滑片位置 `x` 没被任何读数引用 —— 滑片与电路完全脱节，实验看着能拖、实际失效，老师
 * 没法用它演示「移动滑片使灯泡正常发光」。
 *
 * 救援只在「清晰脱节」签名上触发，绝不碰已经连好的场景：
 *   ① 存在滑动变阻器 + 绑定滑块参数 `x` 的可拖手柄；
 *   ② 电路里有电流表，或读数/参数明显是电流量；
 *   ③ 没有任何读数引用 `x`（滑片未驱动任何量 —— 脱节的确证）；
 *   ④ 存在一个「电流量」参数被读数引用、却是自由输入（未由 `x` 派生）。
 * 触发后把电流量改写为 `x` 的单调函数（用电流表自身量程做扫描：电阻越大电流越小，
 * `I(x)=Imax − x·(Imax−Imin)`），再把所有引用它的读数用 `I(x)` 代入、移除该自由参数、
 * 补一个「电流表读数」读数 —— 滑片一动，电流/电阻/功率全部联动。
 * 全程只用场景里已有的值（电流表量程），不凭空造物理量，避免引入更错的模型。
 */
export interface PlaneRepairResult {
  ok: boolean;
  spec: LabPlaneSpec;
  changed: boolean;
  note?: string;
}

export function repairCircuitPlane(input: LabPlaneSpec): PlaneRepairResult {
  if (!input || !Array.isArray(input.elements) || !Array.isArray(input.draggables) || !Array.isArray(input.readouts)) {
    return { ok: false, spec: input, changed: false };
  }
  const elements = input.elements;
  const draggables = input.draggables;
  const paramSpecs = input.paramSpecs ?? [];

  // ① 滑动变阻器上的滑片滑块参数
  const slider = draggables.find(
    (d) => d.kind === 'slider' && elements.some((e) => e.id === d.host && e.kind === 'rheostat'),
  );
  if (!slider) return { ok: false, spec: input, changed: false };
  const x = slider.param;

  // ② 电流表 / 电流量
  const hasAmmeter = elements.some((e) => e.kind === 'ammeter');

  // ③ 滑片已被某读数引用 → 已连通，不干预（这是最重要的护栏）
  const readoutExprs = input.readouts.map((r) => r.expr || '');
  const xReferenced = readoutExprs.some((e) => {
    const c = compileExpr(e);
    return c.ok && c.expr.vars.has(x);
  });
  if (xReferenced) return { ok: false, spec: input, changed: false };

  // 收集所有被读数（含定性读数的条件）引用的变量
  const refVars = new Set<string>();
  for (const r of input.readouts) {
    const c = compileExpr(r.expr || '');
    if (c.ok) for (const v of c.expr.vars) refVars.add(v);
    if (r.text?.when) {
      const c2 = compileExpr(r.text.when);
      if (c2.ok) for (const v of c2.expr.vars) refVars.add(v);
    }
  }
  const paramKeys = new Set(paramSpecs.map((p) => p.key));
  const isCurrent = (v: string): boolean => {
    if (!paramKeys.has(v) || v === x) return false;
    if (/^I$|^i$|电流|ammeter/i.test(v)) return true;
    const p = paramSpecs.find((q) => q.key === v);
    return !!p && /电流|ammeter/i.test(p.label || '');
  };
  const currentVars = [...refVars].filter(isCurrent);
  if (currentVars.length === 0) return { ok: false, spec: input, changed: false };
  if (!hasAmmeter && !currentVars.some((v) => /电流|ammeter/i.test(v))) {
    return { ok: false, spec: input, changed: false };
  }
  const currentVar = currentVars[0]!;
  const cp = paramSpecs.find((p) => p.key === currentVar);
  if (!cp) return { ok: false, spec: input, changed: false };

  const hi = Math.max(cp.min, cp.max);
  const lo = Math.min(cp.min, cp.max);
  if (!(hi > lo)) return { ok: false, spec: input, changed: false };

  // I(x) = Imax − x·(Imax − Imin)，电阻越大电流越小（单调、有界、只用到场景已有量程）
  const Iexpr = `(${hi} - ${x} * (${hi - lo}))`;
  const re = new RegExp(`(?<![A-Za-z0-9_])${currentVar}(?![A-Za-z0-9_])`, 'g');

  const newReadouts = input.readouts.map((r) => ({ ...r, expr: (r.expr || '').replace(re, Iexpr) }));
  const newParams = paramSpecs.filter((p) => p.key !== currentVar);
  if (!newReadouts.some((r) => /电流|ammeter/i.test(r.label || ''))) {
    newReadouts.unshift({ label: '电流表读数', expr: Iexpr, unit: cp.unit || 'A' });
  }

  return {
    ok: true,
    changed: true,
    note: '已把电流表读数接回滑片：拖动滑片位置将联动改变电流 / 电阻 / 功率',
    spec: { ...input, paramSpecs: newParams, readouts: newReadouts },
  };
}

// ============================================================ SVG 渲染（纯函数）

/** 条件显隐：when 表达式 > 0 时显示 */
function visible(when: string | undefined, env: Record<string, number>): boolean {
  if (!when) return true;
  const c = compileExpr(when, 'cond');
  if (!c.ok) return true;
  try { return c.expr.eval(env) > 0; } catch { return true; }
}

/** 元件中心（供导线按 id 自动取端点） */
function elementCenter(e: PlaneElementSpec, env: Record<string, number>): [number, number] {
  return pt(e.at, env, [480, 300]);
}

/**
 * 生成完整内联 SVG。所有标签由本地拼装，模型内容只作为「数据」进入（转义后的文本 / 白名单符号 / 数值）。
 * 可拖对象带 data-drag / data-param / data-track / data-path，供渲染层 pointer 事件换算参数。
 */
export function renderPlaneSvg(
  spec: LabPlaneSpec,
  params: Readonly<Record<string, number>>,
  t = 0,
): string {
  const env = planeEnv(params, t);
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.width}" height="${spec.height}" viewBox="0 0 ${spec.width} ${spec.height}">`,
    `<defs><marker id="pa" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${ACC}"/></marker></defs>`,
    `<rect width="${spec.width}" height="${spec.height}" fill="#0d1626"/>`,
    // 淡网格：给平面几何 / 函数图像一个读数参照，电路图也不刺眼
    `<g stroke="#1b2942" stroke-width="1">`,
  );
  for (let x = 0; x <= spec.width; x += 40) parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${spec.height}"/>`);
  for (let y = 0; y <= spec.height; y += 40) parts.push(`<line x1="0" y1="${y}" x2="${spec.width}" y2="${y}"/>`);
  parts.push('</g>');

  const centers = new Map<string, [number, number]>();
  for (const e of spec.elements) centers.set(e.id, elementCenter(e, env));

  // 导线：先画在最底层，元件压在上面
  parts.push('<g data-layer="wires">');
  for (const w of spec.wires) {
    if (!visible(w.when, env)) continue;
    let pts: string[] = [];
    if (w.points && w.points.length >= 2) {
      pts = w.points.map((p) => pt(p, env, [0, 0]).join(','));
    } else if (w.from && w.to) {
      const a = centers.get(w.from) ?? elementCenter({ id: '', kind: '', at: [w.from, w.to] }, env);
      const b = centers.get(w.to);
      if (b) pts = [`${a[0]},${a[1]}`, `${b[0]},${a[1]}`, `${b[0]},${b[1]}`];
    }
    if (pts.length < 2) continue;
    const c = color(w.color, S);
    parts.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${c}" stroke-width="2.8"${w.dashed ? ' stroke-dasharray="7 5"' : ''} stroke-linejoin="round"/>`);
    if (w.current && visible(w.current, env)) {
      const [mx, my] = pt(w.points?.[Math.floor((w.points?.length ?? 0) / 2)] ?? [480, 300], env, [480, 300]);
      parts.push(`<circle cx="${mx}" cy="${my}" r="3.6" fill="${ON}"><animate attributeName="opacity" values="1;0.2;1" dur="1.2s" repeatCount="indefinite"/></circle>`);
    }
  }
  parts.push('</g>');

  // 元件
  for (const e of spec.elements) {
    if (!visible(e.when, env)) continue;
    const fn = PLANE_SYMBOLS[e.kind];
    if (!fn) continue;
    const [x, y] = elementCenter(e, env);
    const c = color(e.color, S);
    const body = fn(e, env).replace(/stroke="#d8e6ff"/g, `stroke="${c}"`);
    parts.push(`<g data-element-id="${esc(e.id, 28)}" transform="translate(${x.toFixed(2)},${y.toFixed(2)}) rotate(${num(e.rot, 0)})">${body}</g>`);
    const label = e.label ?? e.value;
    if (label) {
      parts.push(`<text x="${(x + 30).toFixed(2)}" y="${(y - 24).toFixed(2)}" font-size="15" fill="${ACC}" font-family="Microsoft YaHei, PingFang SC, sans-serif">${esc(label, 40)}</text>`);
    }
  }

  // 可拖手柄（最上层，保证能点到）
  for (const d of spec.draggables) {
    const v = params[d.param] ?? 0;
    /**
     * findDragPoint / dragValueFromPoint 都用 **0~1 归一化** 坐标，
     * 而 params 里存的是参数真实物理量（滑片 0~100 Ω、动点 0~10 cm）。
     * 不归一化 → clamp(v,0,1) 恒为 1，手柄永远贴死在轨道终点，
     * 老师拖不动、读数却在变，是最迷惑人的一类 bug。
     */
    const ps = spec.paramSpecs.find((s) => s.key === d.param);
    const lo = ps ? Math.min(ps.min, ps.max) : 0;
    const hi = ps ? Math.max(ps.min, ps.max) : 1;
    const norm = hi > lo ? clamp((v - lo) / (hi - lo), 0, 1) : clamp(v, 0, 1);
    const p = findDragPoint(d, norm, env);
    const c = color(d.color, ACC);
    const trackAttr = d.track ? esc(JSON.stringify(d.track), 200) : '';
    const pathAttr = d.path ? esc(JSON.stringify(d.path), 900) : '';
    const circleAttr = d.circle ? esc(JSON.stringify(d.circle), 120) : '';
    parts.push(
      `<g data-drag="${esc(d.id, 28)}" data-param="${esc(d.param, 28)}" data-kind="${esc(d.kind, 20)}"` +
      `${trackAttr ? ` data-track="${trackAttr}"` : ''}${pathAttr ? ` data-path="${pathAttr}"` : ''}${circleAttr ? ` data-circle="${circleAttr}"` : ''}` +
      ` transform="translate(${p[0].toFixed(2)},${p[1].toFixed(2)})" style="cursor:grab">`,
      d.kind === 'toggle' || d.kind === 'switch'
        ? `<circle r="15" fill="rgba(255,209,102,.20)" stroke="${c}" stroke-width="2.6"/><text y="6" font-size="14" text-anchor="middle" fill="${c}">${norm > 0.5 ? '合' : '断'}</text>`
        : `<circle r="13" fill="rgba(255,209,102,.22)" stroke="${c}" stroke-width="2.8"/><circle r="4" fill="${c}"/>`,
      // 手柄标签放在「远离元件标签」的一侧（元件标签固定在元件正上方），避免二者叠在一起；
      // 同时防止贴顶裁切：手柄太靠上时把标签翻到下方。
      d.label ? (() => {
        const hostEl = d.host ? spec.elements.find((e) => e.id === d.host) : undefined;
        const ec = hostEl ? elementCenter(hostEl, env) : p;
        let ly = p[1] - 22;
        if (p[1] <= ec[1]) ly = p[1] + 22;
        if (ly < 12) ly = p[1] + 22;
        return `<text y="${ly.toFixed(2)}" font-size="13" text-anchor="middle" fill="${c}" font-family="Microsoft YaHei, sans-serif">${esc(d.label, 24)}</text>`;
      })() : '',
      '</g>',
    );
    // 轨道虚线：让老师看清「能往哪拖」
    if (d.track && d.track.length >= 4) {
      const a = pt(d.track as unknown[], env, [0, 0]);
      const b = pt((d.track as unknown[]).slice(2), env, [100, 0]);
      parts.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${c}" stroke-width="1.6" stroke-dasharray="5 5" opacity="0.65"/>`);
    }
  }

  parts.push('</svg>');
  return parts.join('');
}

/** 参数值 → 手柄坐标（沿 track / path / circle 插值）；纯函数，单测可钉死 */
export function findDragPoint(
  d: PlaneDraggableSpec,
  value: number,
  env: Record<string, number>,
): [number, number] {
  const p = planeEnv({ ...env, __v: value });
  const t01 = clamp(value, 0, 1);
  if (d.path && d.path.length >= 2) {
    const pts = d.path.map((q) => pt(q, p, [0, 0]));
    const f = t01 * (pts.length - 1);
    const i = Math.min(pts.length - 2, Math.floor(f));
    const k = f - i;
    return [pts[i]![0] + (pts[i + 1]![0] - pts[i]![0]) * k, pts[i]![1] + (pts[i + 1]![1] - pts[i]![1]) * k];
  }
  if (d.circle && d.circle.length >= 3) {
    const cx = n(d.circle[0], p, 480), cy = n(d.circle[1], p, 300), r = Math.abs(n(d.circle[2], p, 100));
    const a = t01 * 2 * Math.PI;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  }
  if (d.track && d.track.length >= 4) {
    const a = pt(d.track as unknown[], p, [0, 0]);
    const b = pt((d.track as unknown[]).slice(2), p, [100, 0]);
    return [a[0] + (b[0] - a[0]) * t01, a[1] + (b[1] - a[1]) * t01];
  }
  return [480, 300];
}

/**
 * 指针坐标 → 参数值：把点投影到轨道 / 路径 / 圆周上，返回 0~1 的归一化位置。
 * GeoGebra 式「拖到哪就停在哪」的核心；纯函数，不依赖 DOM。
 */
export function dragValueFromPoint(
  d: PlaneDraggableSpec,
  x: number,
  y: number,
  env: Record<string, number>,
): number {
  if (d.kind === 'toggle' || d.kind === 'switch') return 0; // 开关由点击翻转，调用方处理
  if (d.circle && d.circle.length >= 3) {
    const cx = n(d.circle[0], env, 480), cy = n(d.circle[1], env, 300);
    let a = Math.atan2(y - cy, x - cx);
    if (a < 0) a += 2 * Math.PI;
    return clamp(a / (2 * Math.PI), 0, 1);
  }
  const path = d.path && d.path.length >= 2
    ? d.path.map((q) => pt(q, env, [0, 0]))
    : d.track && d.track.length >= 4
      ? [pt(d.track as unknown[], env, [0, 0]), pt((d.track as unknown[]).slice(2), env, [100, 0])]
      : [];
  if (path.length < 2) return 0;
  let best = 0, bestD = Infinity, acc = 0;
  const segLens: number[] = [];
  for (let i = 0; i < path.length - 1; i += 1) {
    const L = Math.hypot(path[i + 1]![0] - path[i]![0], path[i + 1]![1] - path[i]![1]);
    segLens.push(L); acc += L;
  }
  if (acc <= 0) return 0;
  let walked = 0;
  for (let i = 0; i < path.length - 1; i += 1) {
    const a = path[i]!, b = path[i + 1]!;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L2 = dx * dx + dy * dy;
    const k = L2 > 0 ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / L2, 0, 1) : 0;
    const px = a[0] + dx * k, py = a[1] + dy * k;
    const dist = Math.hypot(x - px, y - py);
    if (dist < bestD) { bestD = dist; best = (walked + k * (segLens[i] ?? 0)) / acc; }
    walked += segLens[i] ?? 0;
  }
  return clamp(best, 0, 1);
}

// ============================================================ 提示词片段（单一真源）

/** 给生成模型看的 2D 写法说明；桌面与云端共用同一份文本 */
export function planePromptSection(): string {
  return [
    '【第二原则：先按题判断 2D 还是 3D —— 这是硬性要求】',
    '· 题目是**平面图**就写 "view":"2d"：电路图、平面几何/证明、受力分析图、光路图、',
    '  函数图像、坐标图、流程图、遗传图解、地图/等高线；**平行板电场、带电粒子偏转轨迹、',
    '  抛体/类平抛运动、打在极板上的轨迹示意图也算平面图**；这些题压成 3D 反而看不清。',
    '· 题目是**立体结构**就写 "view":"3d" 并照旧写 objects（立体几何、分子构型、晶胞、',
    '  磁场空间分布、DNA 双螺旋、三维受力）。3D 写法见下面的原有规范。',
    '· 拿不准时看题干：出现「如图电路」「平面内」「在纸上」「示意图」「平行板」「极板」',
    '  「带电粒子」「打到上板」一律 2D；出现「空间中」「立体」「棱柱/棱锥」「绕轴旋转」',
    '  一律 3D。平面轨迹题要画全**两块极板与 P/Q 两个粒子**，别只给一块板和一根线。',
    '· **2D 也必须能互动**：只要有滑片、动点、开关、可移动对象，就必须在 draggables 里声明，',
    '  让老师能像几何画板一样在图上直接拖，而不是只调侧栏数字。',
    '· **元件必须按题取，严禁照抄下面的示例**：示例只演示 JSON 写法。题目没写滑动变阻器',
    '  就不要画 rheostat / 滑片；没写开关就不要画 switch；没写电压表就不要画 voltmeter。',
    '  「改装为电压表」「闭合电路」这类描述不是元件。题目没有可拖量时 draggables 写 [] 即可，',
    '  把数值放进 params 让老师在下方调，绝不凭空造元件或手柄。',
    '· **参数也按题取**：题干写「不计…重力」就不要给重力加速度 g；写「沿垂直于电场方向',
    '  射入 / 水平射入」就不要给初始角 θ；没提到的角度、摩擦系数、阻力系数一律不造。',
    '  示例 JSON 里的 params 只是写法演示，不构成「题目里有这个量」的证据。',
    '· **否定句按否定处理**：「没有滑动变阻器，也没有开关」「电路中不用电压表，改用电流表」',
    '  里被否定的元件一律不画、不写进 draggables；但「无论开关是否闭合」「内阻不计」不是',
    '  否定元件，开关照画。示例 JSON 里出现过的元件，不构成「题目里有它」的证据。',
    '',
    '【2D 场景写法（view:"2d" 时必填 plane 对象）】',
    '"plane": {',
    '  "elements": [ {"id":"bat","kind":"battery","at":[160,300],"label":"电源 6V"},',
    '                {"id":"r1","kind":"rheostat","at":[400,180],"label":"滑动变阻器"},',
    '                {"id":"sw","kind":"switch","at":[260,300],"bind":"sw"},',
    '                {"id":"am","kind":"ammeter","at":[600,300]} ],',
    '  "wires": [ {"points":[[160,300],[260,300]]}, {"from":"sw","to":"r1"}, {"from":"r1","to":"am"} ],',
    '  "draggables": [ {"id":"slide","kind":"slider","param":"x","track":[340,150,460,150],"host":"r1","label":"滑片"},',
    '                   {"id":"p","kind":"point","param":"u","path":[[100,400],[300,300],[500,400]],"label":"动点 P"} ],',
    '  "readouts": [ {"label":"接入电阻","expr":"R*x","unit":"Ω"},',
    '                 {"label":"电流","expr":"6*sw/(R*x+10)","unit":"A"} ],',
    '  "animation": {"param":"x","from":0.05,"to":0.95,"dur":4,"mode":"pingpong"}',
    '}',
    '· 画布固定 960×600，坐标用像素，四周留 40 以上；元件中心 at 摆开，别叠在一起。',
    '· 导线用 points 折线（可写成含参数的表达式字符串）或 from/to 元件 id 自动连。',
    '· draggables 的 param 必须已在 params 里声明；滑片/动点的参数请写成 0~1 归一化位置',
    '  （min:0,max:1,step:0.01），读数里再用 R*x 之类换算成真实量。',
    '· params 加 "kind" 指定语义控件：slider 滑片 / position 动点 / toggle 开关 / angle 角度 /',
    '  length 长度 / ratio 比例 / level 液面 / direction 方向 / connection 通断 / bond 化学键 / value 普通数值。',
    '· 开关类元件写 "bind":"参数名"，本地会按参数值自动画「断开/闭合」。',
    '· animation 让滑片 / 动点 / 液面自己往复动；没有可动对象就不要写。',
  '· 读数表达式支持 params 变量、t、四则运算、括号，以及常用数学函数：',
  '  sin cos tan asin acos atan atan2 sqrt abs exp ln log log10 pow(底数,指数) abs floor ceil round；',
  '  反三角函数别名也会被归一（arccos→acos、arctan→atan、arctg→atan、cot→1/tan 等），放心用。',
  '  例如抛体射程 "v0*v0*sin(2*a*pi/180)/g"、弹簧周期 "2*pi*sqrt(m/k)"、斜面临界角 "atan(mu)*180/pi" 都能算。',
  '· **读数必须写公式、不要写死数字**：读数是给老师拖动参数后实时联动的，把结果算死成常量（如 "9.8"）',
  '  图就永远不会变，等于废了互动。除非该量真与任何参数无关（如强酸强碱滴定终点 pH=7），否则一律写含参数的表达式。',
  '· **表达式只写在数学字段里**：读数 expr、元件 at/points、draggable 的 track/path/at、animation 的 from/to 是表达式；',
  '  而 animation.mode（"pingpong"）、kind、bind、param 这些**不是表达式**——别把 "pingpong" / "battery" 之类当变量写进读数，',
  '  本地不会把它们当参数，反而可能污染参数表。',
  '· **不要写三元 ?:**（本地表达式解释器不支持，会被整条丢弃）：开关通断用 0/1 参数相乘表达，',
  '  例如断开时电流为 0 就写 "6*sw/(R*x+10)"，别写 "sw>0 ? 6/(R*x+10) : 0"。',
  '  定性结论（方向 / 判断）才用 COND ? "文字A" : "文字B" 这种带引号的形式。',
    '· **严禁**输出任何 SVG / HTML / JavaScript：符号由本地按 kind 画，你只给数据。',
    '',
    '【可用符号 kind（初高中全量，直接用标准词）】',
    ...PLANE_SYMBOL_HELP,
    '',
    '【语义控件 kind（params.kind 可选值）】',
    ...PLANE_CONTROLS.map((c) => `· ${c.kind.padEnd(11)} ${c.label} —— ${c.hint}`),
    '',
    '【输出前自洽检查（务必逐条核对，能杜绝 90% 的"生成无效"反馈）】',
    '在写出最终 JSON 之前，按这份清单自检一遍，任何一条不满足就改到满足为止：',
    '  1. params 里**每一个**量，要么被某条 readouts.expr 引用、要么被某个 element 的 at/points 表达式引用、',
    '     要么题干里明确提到（"求 x"、"设 θ=30°"）。凡是既没被引用、题干也没提的量，一律删掉 —— 那是"死控件"，拖了没反应。',
    '  2. 每一条 readouts.expr 里出现的变量，都必须在 params 里声明。漏了就补进 params，别指望本地兜底。',
    '  3. 每画一个 element，都要对应题目图上真实存在的元件；题目没写就不要画，更不要凭示例顺手抄。',
  '  4. draggables 里每个手柄的 param，都必须已在 params 里声明；滑片/动点用 0~1 归一化参数。',
  '  5. 再确认一次 view 是否选对（平面图一律 2d，仅立体结构才 3d）。',
  '  6. 每条读数都应是「含参数的公式」而非写死的数字；写死成常量（如 "9.8"）图就永远不变，等于废掉互动。',
  '  7. 表达式只写在数学字段（读数 expr、元件 at/points、draggable 的 track/path/at、animation 的 from/to）；',
  '     mode（"pingpong"）/ kind / bind / param 不是表达式，别把这类词当变量塞进读数。',
  ].join('\n');
}
