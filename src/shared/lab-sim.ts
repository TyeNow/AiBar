/**
 * 通用仿真内核（fix6）：给「AI 按题生成的场景」做数值积分与读数求值。
 *
 * 内置 11 个实验各有手写的状态方程；按题生成的场景没法预先枚举，
 * 所以这里做一套**与具体题目无关**的 RK4：
 *   状态向量 y ∈ Rⁿ（n ≤ 4），导数由场景里的一组表达式给出，
 *   表达式可以引用参数、状态分量与时间 t（所以导数是时变的也能算，
 *   例如带周期驱动力的受迫振动）。
 *
 * 固定子步 1/240 与内置实验一致：参数再极端也不会把一帧积成一大步炸掉。
 * 所有表达式在 `validateLabSceneSpec` 阶段已编译过，这里只做缓存取用与求值。
 */
import { compileExpr } from './lab-expr';
import type { ExprLike, LabSceneSpec } from './lab-scene';
import type { LabReadout } from './lab-physics';
import type { LabParams } from './lab-spec';

const FIXED_STEP = 1 / 240;
const MAX_SUBSTEPS = 240;

interface CompiledScene {
  init: ReadonlyArray<(env: Record<string, number>) => number>;
  derivs: ReadonlyArray<(env: Record<string, number>) => number>;
  readouts: ReadonlyArray<{
    label: string;
    unit?: string;
    digits?: number;
    fn: (env: Record<string, number>) => number;
    /** 定性读数：fn 求条件真值，>0 显示 yes，否则 no（fix14） */
    text?: { yes: string; no: string };
  }>;
  stop: ((env: Record<string, number>) => number) | null;
}

const cache = new WeakMap<LabSceneSpec, CompiledScene>();

function compileScene(spec: LabSceneSpec): CompiledScene {
  const hit = cache.get(spec);
  if (hit) return hit;
  // Vbeta-fix11：声明过的参数 key 必须遮蔽同名内置常量（k=弹簧劲度 / e=电子电荷 等），
  // 否则运行时读数会静默用 Coulomb/Euler 常量值，仿真发散。未声明的常量名仍当常量处理。
  const paramKeys = spec.params.map((p) => p.key);
  const mk = (src: string, mode: 'arith' | 'cond' = 'arith'): ((env: Record<string, number>) => number) => {
    const c = compileExpr(src, mode, paramKeys);
    if (!c.ok) return () => Number.NaN;
    return (env) => {
      try {
        return c.expr.eval(env);
      } catch {
        return Number.NaN;
      }
    };
  };
  const motion = spec.motion;
  const compiled: CompiledScene = {
    init: (motion?.init ?? []).map((v) => (typeof v === 'string' ? mk(v) : () => v)),
    derivs: (motion?.derivs ?? []).map((d) => mk(d)),
    readouts: spec.readouts.map((r) => ({
      label: r.label,
      ...(r.unit ? { unit: r.unit } : {}),
      ...(r.digits === undefined ? {} : { digits: r.digits }),
      fn: mk(r.text ? r.text.when : r.expr, r.text ? 'cond' : 'arith'),
      ...(r.text ? { text: { yes: r.text.yes, no: r.text.no } } : {}),
    })),
    stop: motion?.stop ? mk(motion.stop, 'cond') : null,
  };
  cache.set(spec, compiled);
  return compiled;
}

/** 求值：数字直接返回，字符串走表达式；非法值返回 NaN（调用方跳过，不抛） */
export function evalLike(v: ExprLike, env: Record<string, number>): number {
  if (typeof v === 'number') return v;
  const c = compileExpr(v);
  if (!c.ok) return Number.NaN;
  try {
    return c.expr.eval(env);
  } catch {
    return Number.NaN;
  }
}

/** 参数铺成求值环境。状态分量与 t 由 fillEnv 每步覆盖，复用同一个对象避免每帧分配。 */
export function makeEnv(spec: LabSceneSpec, params: LabParams): Record<string, number> {
  const env: Record<string, number> = {};
  for (const p of spec.params) {
    const v = params[p.key];
    env[p.key] = typeof v === 'number' && Number.isFinite(v) ? v : p.def;
  }
  for (const n of spec.motion?.state ?? []) env[n] = 0;
  env.t = 0;
  return env;
}

function fillEnv(
  env: Record<string, number>,
  names: readonly string[],
  state: readonly number[],
  t: number,
): void {
  for (let i = 0; i < names.length; i += 1) {
    const v = state[i];
    env[names[i]!] = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  }
  env.t = Number.isFinite(t) ? t : 0;
}

/** 一次性构造求值环境（渲染层每帧调一次，48 个物体共用同一个 env） */
export function sceneEnv(
  spec: LabSceneSpec,
  params: LabParams,
  state: readonly number[],
  t: number,
): Record<string, number> {
  const env = makeEnv(spec, params);
  fillEnv(env, spec.motion?.state ?? [], state, t);
  return env;
}

export function initialSceneState(spec: LabSceneSpec, params: LabParams): number[] {
  const motion = spec.motion;
  if (!motion) return [];
  const env = makeEnv(spec, params);
  const c = compileScene(spec);
  const out: number[] = [];
  for (let i = 0; i < motion.state.length; i += 1) {
    const v = c.init[i]!(env);
    out.push(Number.isFinite(v) ? v : 0);
  }
  return out;
}

/**
 * RK4 推进一帧。`t0` 是本帧开始时的仿真时间——导数可以依赖 t，
 * 所以不能像内置实验那样只传 dt 不传时间。
 */
export function advanceScene(
  spec: LabSceneSpec,
  params: LabParams,
  state: readonly number[],
  t0: number,
  dt: number,
): number[] {
  const motion = spec.motion;
  if (!motion || motion.state.length === 0) return [];
  const names = motion.state;
  const n = names.length;
  if (state.length !== n) return initialSceneState(spec, params);
  const c = compileScene(spec);
  const env = makeEnv(spec, params);
  let y = state.slice();
  let tCur = Number.isFinite(t0) ? t0 : 0;
  let remaining = Math.min(Math.max(dt, 0), 0.25);
  let guard = 0;
  const k1 = new Array<number>(n);
  const k2 = new Array<number>(n);
  const k3 = new Array<number>(n);
  const k4 = new Array<number>(n);
  const tmp = new Array<number>(n);

  while (remaining > 1e-9 && guard < MAX_SUBSTEPS) {
    guard += 1;
    const h = Math.min(FIXED_STEP, remaining);
    remaining -= h;

    fillEnv(env, names, y, tCur);
    for (let i = 0; i < n; i += 1) k1[i] = c.derivs[i]!(env);

    for (let i = 0; i < n; i += 1) tmp[i] = y[i]! + (h / 2) * k1[i]!;
    fillEnv(env, names, tmp, tCur + h / 2);
    for (let i = 0; i < n; i += 1) k2[i] = c.derivs[i]!(env);

    for (let i = 0; i < n; i += 1) tmp[i] = y[i]! + (h / 2) * k2[i]!;
    fillEnv(env, names, tmp, tCur + h / 2);
    for (let i = 0; i < n; i += 1) k3[i] = c.derivs[i]!(env);

    for (let i = 0; i < n; i += 1) tmp[i] = y[i]! + h * k3[i]!;
    fillEnv(env, names, tmp, tCur + h);
    for (let i = 0; i < n; i += 1) k4[i] = c.derivs[i]!(env);

    const next = new Array<number>(n);
    for (let i = 0; i < n; i += 1) {
      const v = y[i]! + (h / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!);
      next[i] = Number.isFinite(v) ? v : 0;
    }
    y = next;
    tCur += h;
  }
  return y;
}

/** 停止条件（可选）：表达式 > 0 时视为结束，界面暂停 */
export function sceneStopped(spec: LabSceneSpec, params: LabParams, state: readonly number[], t: number): boolean {
  const c = compileScene(spec);
  if (!c.stop) return false;
  const env = makeEnv(spec, params);
  fillEnv(env, spec.motion?.state ?? [], state, t);
  const v = c.stop(env);
  return Number.isFinite(v) && v > 0;
}

/** 读数：表达式求值 → 格式化。NaN 显示为「—」，不拿 0 冒充结果 */
export function sceneReadouts(
  spec: LabSceneSpec,
  params: LabParams,
  state: readonly number[],
  t: number,
): LabReadout[] {
  const c = compileScene(spec);
  const env = makeEnv(spec, params);
  fillEnv(env, spec.motion?.state ?? [], state, t);
  return c.readouts.map((r) => {
    const raw = r.fn(env);
    // fix14：定性读数（方向 / 判断结论）按条件真值显示对应文字，不冒充数值
    if (r.text) {
      return {
        label: r.label,
        value: Number.isFinite(raw) && raw > 0 ? r.text.yes : r.text.no,
        ...(r.unit ? { unit: r.unit } : {}),
      };
    }
    if (!Number.isFinite(raw)) {
      return { label: r.label, value: '—', ...(r.unit ? { unit: r.unit } : {}) };
    }
    /**
     * 真机物理题：B = μ₀I/(2πr) ≈ 4×10⁻⁶ T。默认 2 位小数会显示成 "0.00 T"，
     * 把这道题真正要求的答案抹成 0 —— 比没有读数更误导。极小量改用科学计数法。
     */
    if (raw !== 0 && Math.abs(raw) < 0.001) {
      return { label: r.label, value: `${raw.toExponential(2)}${r.unit ? ` ${r.unit}` : ''}` };
    }
    const digits = r.digits ?? (Math.abs(raw) >= 100 ? 1 : 2);
    return {
      label: r.label,
      value: Number(raw.toFixed(digits)),
      ...(r.unit ? { unit: r.unit } : {}),
      digits,
    };
  });
}

/** 场景是否随时间演化（无 motion 即静态，界面上不显示播放控制） */
export function sceneIsDynamic(spec: LabSceneSpec): boolean {
  return Boolean(spec.motion && spec.motion.state.length > 0);
}
