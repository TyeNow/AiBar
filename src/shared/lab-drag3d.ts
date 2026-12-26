/**
 * lab-drag3d.ts —— Vbeta-fix1「3D 图上直接拖」的纯数值层。
 *
 * 与 2D 的 lab-plane.ts 同构：模型只给声明式数据，命中 / 投影 / 量化全在本地算。
 * 这里刻意不 import 任何 Three.js / DOM / lab-scene，保持纯函数，方便在 Node 测试里
 * 直接验证「拖到某点应该得到哪个参数值」。
 *
 * 为什么不把 drag 挂在 LabObjectSpec 上：
 *   validateLabSceneSpec() 会把 polyhedron / lattice 这类复合原语展开成几十条基础物体
 *   （expandOneObject → normObject），挂在原对象上的字段会被展开逻辑丢掉，且展开后
 *   下标会漂移。所以 3D 拖动声明放在 LabSceneSpec 顶层的 drags 数组里，自带世界坐标，
 *   与 objects 解耦；渲染层按声明生成一个可见手柄，老师拖手柄改参数，原子/键跟着动。
 */
export type DragVec3 = readonly [number, number, number];
export type DragExprVec3 = readonly [number | string, number | string, number | string];
export type DragAxis = 'x' | 'y' | 'z';

/** 模型输出的一条 3D 可拖对象声明。所有坐标都是「示意单位」，不是题目 SI 量纲。 */
export interface LabDrag3DSpec {
  /** 绑定的参数 key，必须已在 params 里声明 */
  param: string;
  /** 手柄中心（可写含参数 / 状态变量的表达式），不写则由轨道按当前参数值插值 */
  at?: DragExprVec3;
  /** 拖动轨道起点（世界坐标，可写表达式） */
  from?: DragExprVec3;
  /** 拖动轨道终点（世界坐标，可写表达式） */
  to?: DragExprVec3;
  /** 没写 from/to 时，按这个轴自动生成轨道 */
  axis?: DragAxis;
  /** 自动生成轨道的半长，默认 2.2 个示意单位 */
  span?: number;
  /** 手柄旁的文字提示，例如「拖动改键长」 */
  label?: string;
}

/** 渲染层用的数值化轨道：所有表达式已求值成 number，可直接参与射线投影。 */
export interface LabDrag3DResolved {
  param: string;
  label: string;
  at: DragVec3;
  from: DragVec3;
  to: DragVec3;
  min: number;
  max: number;
  step: number;
}

const AXES: readonly DragAxis[] = ['x', 'y', 'z'];
const FIN = (v: number, f: number): number => (Number.isFinite(v) ? v : f);

function vec(v: DragVec3 | undefined, fallback: DragVec3): DragVec3 {
  if (!v || v.length < 3) return fallback;
  return [FIN(v[0], fallback[0]), FIN(v[1], fallback[1]), FIN(v[2], fallback[2])];
}

/**
 * 校验一条模型声明。返回 null 表示可用，否则返回中文原因（会进 warnings，不整份作废）。
 * 注意这里只做结构校验；param 是否真的存在由 lab-scene.ts 拿 paramKeys 再判一次。
 */
export function validateDrag3D(raw: unknown, paramKeys: readonly string[]): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'drag 不是对象';
  const d = raw as Record<string, unknown>;
  if (typeof d.param !== 'string' || !d.param.trim()) return 'drag 缺少 param';
  if (!paramKeys.includes(d.param.trim())) return `drag 引用了未声明的参数 ${d.param}`;
  if (d.axis !== undefined && !AXES.includes(d.axis as DragAxis)) return 'drag.axis 只能是 x/y/z';
  for (const k of ['at', 'from', 'to'] as const) {
    const v = d[k];
    if (v === undefined) continue;
    if (!Array.isArray(v) || v.length !== 3) return `drag.${k} 必须是 3 元数组`;
    for (const c of v) {
      if (typeof c !== 'number' && typeof c !== 'string') return `drag.${k} 含非法坐标`;
      if (typeof c === 'number' && !Number.isFinite(c)) return `drag.${k} 含非有限坐标`;
    }
  }
  if (d.span !== undefined && (typeof d.span !== 'number' || !Number.isFinite(d.span) || d.span <= 0)) {
    return 'drag.span 必须是正数';
  }
  return null;
}

/** 没写 from/to 时，以手柄初始位置为中心沿指定轴生成一条对称轨道。 */
export function defaultDragTrack(at: DragVec3, axis: DragAxis, span = 2.2): { from: DragVec3; to: DragVec3 } {
  const s = Number.isFinite(span) && span > 0 ? Math.min(12, span) : 2.2;
  const i = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  const from: [number, number, number] = [...at] as [number, number, number];
  const to: [number, number, number] = [...at] as [number, number, number];
  from[i] -= s;
  to[i] += s;
  return { from, to };
}

/**
 * 把「已求值成数字」的声明固化成渲染层轨道。
 * min/max 允许倒着写（模型偶尔把 min 写成上限），这里统一成正序；
 * 轨道退化（两端重合）时返回 null，渲染层会跳过该手柄而不是画一个永远拖不动的点。
 */
export function resolveDrag3D(input: {
  param: string;
  label?: string;
  at?: DragVec3;
  from?: DragVec3;
  to?: DragVec3;
  min: number;
  max: number;
  step: number;
}): LabDrag3DResolved | null {
  const { param } = input;
  const min = FIN(input.min, 0);
  const max = FIN(input.max, 1);
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const step = FIN(input.step, 0) > 0 ? FIN(input.step, 0) : (hi - lo) / 100;
  const trackFrom = vec(input.from, [0, 0, 0]);
  const trackTo = vec(input.to, [1, 0, 0]);
  const mid: DragVec3 = [
    (trackFrom[0] + trackTo[0]) / 2,
    (trackFrom[1] + trackTo[1]) / 2,
    (trackFrom[2] + trackTo[2]) / 2,
  ];
  const at = vec(input.at, mid);
  const len2 =
    (trackTo[0] - trackFrom[0]) ** 2 +
    (trackTo[1] - trackFrom[1]) ** 2 +
    (trackTo[2] - trackFrom[2]) ** 2;
  if (len2 < 1e-6) return null;
  return {
    param,
    label: (input.label ?? '').slice(0, 40),
    at,
    from: trackFrom,
    to: trackTo,
    min: lo,
    max: hi,
    step,
  };
}

/**
 * 世界空间点 → 轨道上的归一化位置 [0,1]。
 * 用线段投影而不是「取最近轴分量」：轨道可以是斜的（化学键常是斜的），
 * 投影能保证老师把手柄往轨道反方向拖时值单调变化，不会突然跳。
 */
export function projectDragValue(r: LabDrag3DResolved, point: DragVec3): number {
  const dx = r.to[0] - r.from[0];
  const dy = r.to[1] - r.from[1];
  const dz = r.to[2] - r.from[2];
  const len2 = dx * dx + dy * dy + dz * dz;
  if (len2 < 1e-6) return 0;
  const t =
    ((point[0] - r.from[0]) * dx + (point[1] - r.from[1]) * dy + (point[2] - r.from[2]) * dz) / len2;
  return Math.min(1, Math.max(0, t));
}

/** 归一化位置 → 参数真实值，按 step 量化并钳制在 min/max 内。 */
export function dragParamValue(r: LabDrag3DResolved, t01: number): number {
  const t = Math.min(1, Math.max(0, FIN(t01, 0)));
  const raw = r.min + t * (r.max - r.min);
  const snapped = r.min + Math.round((raw - r.min) / r.step) * r.step;
  return Math.min(r.max, Math.max(r.min, Number(snapped.toFixed(6))));
}

/** 反过来：已知当前参数值，算手柄该摆在轨道的哪个位置（0~1）。 */
export function dragHandleFraction(r: LabDrag3DResolved, value: number): number {
  const v = FIN(value, r.min);
  if (r.max - r.min < 1e-9) return 0;
  return Math.min(1, Math.max(0, (v - r.min) / (r.max - r.min)));
}

/** 按当前参数值插值出手柄中心（模型没写 at 时用它，保证手柄跟着参数走）。 */
export function dragHandleAt(r: LabDrag3DResolved, value: number): DragVec3 {
  const f = dragHandleFraction(r, value);
  return [
    r.from[0] + (r.to[0] - r.from[0]) * f,
    r.from[1] + (r.to[1] - r.from[1]) * f,
    r.from[2] + (r.to[2] - r.from[2]) * f,
  ];
}

/**
 * 3D 提示词段落。既进云端 system（buildSceneSystemPrompt），也随桌面端
 * SCENE_VIEW_HINT 下发，这样「只装这个 EXE」的未升级云端也知道要输出 drags。
 */
export function drag3DPromptSection(): string {
  return [
    '【3D 场景的「直接拖」—— 化学键长 / 键角 / 原子位置 / 滑片 / 动点都靠它】',
    '· view:"3d" 时，只要题目里有能动的量（键长、键角、原子间距、杆长、滑块位置、',
    '  动点、电流大小、液面高度），就在顶层写 "drags" 数组，让老师能直接在 3D 图上拖黄色手柄，',
    '  而不是只能拉下面的参数滑块。手柄会实时改参数，物体位置/尺寸的表达式引用该参数就会跟着动。',
    '· 写法："drags":[{"param":"bond","at":["bond*1.6",0,0],"from":[0,0,0],"to":[4,0,0],',
    '                  "label":"拖动改键长"}]',
    '  param 必须已在 params 里声明；from→to 是手柄能拖的世界坐标轨道（示意单位），',
    '  不写 from/to 时按 axis（默认 x）+ span 自动生成；at 只作手柄初始位置提示，',
    '  不写时程序会按参数值把手柄摆在轨道对应位置，拖起来始终跟手。',
    '· 化学题示例：把「C–H 键长」做成参数 bond（def 取题目数值），两个原子球的 at 写成',
    '  ["-bond*1.6",0,0] 与 ["bond*1.6",0,0]，键用 line/cylinder 连接两端，',
    '  再写 drags 绑定 bond —— 拖手柄时原子球与键会一起伸缩，键角参数同理可拖。',
    '· 手写 drags 不超过 6 条；不要给纯展示用的 label / axes 加 drags。',
    '· drags 只是输入通道，读数仍由 readouts 的表达式真算，二者要引用同一个参数。',
  ].join('\n');
}
