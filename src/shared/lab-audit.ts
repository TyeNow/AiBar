/**
 * lab-audit.ts —— Vbeta-fix9：试验台质量护栏。
 *
 * ## 为什么要有这一层
 *
 * 老师实机/自测反复出现两类「生成出来能用但质量不对」的问题：
 *
 *  ① **读数整条消失（2D 链路独有 bug）**
 *     `validateLabPlaneSpec`（lab-plane.ts:679-680）对「引用了未声明变量」的读数
 *     直接丢弃。模型写 `expr:"m*g"` 却忘了在 params 里声明 `m`、`g`，这条读数就没了。
 *     而**同一条 3D 链路会自动把未声明变量补成参数**（lab-scene.ts:881-898，`guessAutoParam`），
 *     3D 读数能活、2D 读数被枪毙 —— 同一份模型输出，2D 反而更脆弱。
 *     这里在 2D 校验**之前**补同样的逻辑：缺失变量先补成参数，读数就保住了。
 *
 *  ② **死控件（滑动 / 数值滑块拖了毫无反应）**
 *     模型给了一堆 params，但其中某些既不被任何读数引用、画面几何也不依赖它、
 *     题干里又没提 —— 就是一个谁也没接的孤立滑块。老师在侧栏拖它，图上什么都不变。
 *     本地校验层对「孤立参数」没有任何拦截，于是死控件原样进了试验台。
 *     这里在 spec 成型**之后**扫描：引用不到且题干没提的参数一律移除，并清掉依赖它的手柄。
 *
 * ## 边界（勿放宽）
 *  - 纯函数、零 DOM、零网络，可直接 node --test；
 *  - 只动 params / draggables / drags，**绝不改读数表达式、绝不改几何** —— 不伪造题目答案；
 *  - 删除死控件是安全的：被读数/动画/几何引用的参数一定在 `referenced` 集合里，绝不会被删；
 *    题干里提到名字的参数（"求位移 x"、"设 θ=30°"）即使表达式没引也保留，留给老师手调；
 *  - 保留词 t / pi / e 视为常量（解释器内置），不会被当成"未声明变量"补参，也不会被当死控件删。
 */
import { exprVars } from './lab-expr';

/** 读数表达式里出现但没声明的常见物理符号，给一个合理初始值（老师仍可改）。与 lab-scene-rescue SYMBOL_DEFAULTS 同源。 */
const SYMBOL_DEFAULTS: Readonly<Record<string, number>> = {
  E: 1.5, e: 1.5, r: 0.5, R: 1, I: 1, U: 1, V: 1, P: 1, t: 1,
  m: 1, g: 9.8, v: 1, a: 1, F: 1, L: 1, q: 1, B: 1, C: 1, n: 1,
  k: 1, h: 1, s: 1, d: 1, T: 1, f: 1, N: 1, Q: 1, W: 1,
};

/** 解释器内置常量，不当变量处理 */
const RESERVED = new Set(['t', 'pi', 'e']);

/**
 * 扫描一段表达式字符串里的变量名。条件读数 `when?"是":"否"` 只取问号前的条件部分。
 * 返回的是「可能存在的变量」，是否真声明由调用方决定。
 */
/**
 * 从已校验（或原始 merged）场景里收集全部**表达式**引用的变量名。
 *
 * 只扫描已知的「表达式承载字段」（at / to / expr / points / from / readouts …），
 * 绝不递归任意对象字段 —— 否则会把 `animation.mode:"pingpong"`、`kind:"battery"`、
 * `when` 之外的自由文本字段误当成表达式，把 "pingpong" / "battery" 当成未声明变量，
 * 进而被 prepPlaneForValidation 错误地补成参数（Vbeta-fix9 自测发现的真 bug）。
 * bind / param / current 是「参数名绑定」，不是表达式，但同样构成对参数的引用，单独收。
 *
 * Vbeta-fix11：传入 paramKeys 后，被声明的参数 key 会遮蔽同名内置常量（k / e / G / h …），
 * 从而被收为「被引用变量」——否则死控件剔除会误删运动方程 / 读数依赖的参数（如弹簧劲度 k）。
 */
export function collectSceneExprVars(scene: unknown, paramKeys?: readonly string[]): Set<string> {
  const out = new Set<string>();
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return out;

  // varsOf / scanExpr 闭包捕获 paramKeys，避免逐处透传；声明过的参数 key 遮蔽同名内置常量
  const varsOf = (s: unknown): string[] => {
    if (typeof s !== 'string' || !s.trim()) return [];
    const head = s.indexOf('?') >= 0 ? s.slice(0, s.indexOf('?')) : s;
    return exprVars(head, paramKeys) as string[];
  };
  const scanExpr = (v: unknown): void => {
    if (typeof v === 'string') {
      for (const x of varsOf(v)) out.add(x);
    } else if (Array.isArray(v)) {
      for (const e of v) scanExpr(e);
    }
  };

  const s = scene as Record<string, unknown>;

  // —— 2D 平面（plane 可能是 spec.plane，也可能是顶层 merged 原始形态）——
  const plane =
    s.plane && typeof s.plane === 'object' && !Array.isArray(s.plane) ? (s.plane as Record<string, unknown>) : s;
  const hasPlane =
    Array.isArray(plane.elements) || Array.isArray(plane.wires) ||
    Array.isArray(plane.draggables) || Array.isArray(plane.readouts) || (plane.animation ?? null);

  if (hasPlane) {
    for (const el of (plane.elements as unknown[]) ?? []) {
      if (!el) continue;
      const e = el as Record<string, unknown>;
      scanExpr(e.at); scanExpr(e.to); scanExpr(e.expr);
      for (const pt of (e.points as unknown[]) ?? []) scanExpr(pt);
      scanExpr(e.when);
      if (typeof e.bind === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(e.bind)) out.add(e.bind);
    }
    for (const w of (plane.wires as unknown[]) ?? []) {
      if (!w) continue;
      const ww = w as Record<string, unknown>;
      for (const pt of (ww.points as unknown[]) ?? []) scanExpr(pt);
      scanExpr(ww.when);
      if (typeof ww.current === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(ww.current)) out.add(ww.current);
    }
    for (const d of (plane.draggables as unknown[]) ?? []) {
      if (!d) continue;
      const dd = d as Record<string, unknown>;
      if (typeof dd.param === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(dd.param)) out.add(dd.param);
      scanExpr(dd.track); scanExpr(dd.at); scanExpr(dd.to);
      for (const pt of (dd.path as unknown[]) ?? []) scanExpr(pt);
    }
    for (const r of (plane.readouts as unknown[]) ?? []) {
      if (!r) continue;
      const rr = r as Record<string, unknown>;
      scanExpr(rr.expr);
      const t = rr.text as Record<string, unknown> | undefined;
      if (t && typeof t.when === 'string') scanExpr(t.when);
    }
    // animation：只扫表达式字段 param / from / to，绝不扫 mode / dur（不是表达式）
    const a = plane.animation as Record<string, unknown> | null;
    if (a && typeof a === 'object') {
      if (typeof a.param === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(a.param)) out.add(a.param);
      scanExpr(a.from); scanExpr(a.to);
    }
  }

  // —— 3D 物体 ——
  for (const o of (s.objects as unknown[]) ?? []) {
    if (!o) continue;
    const ob = o as Record<string, unknown>;
    scanExpr(ob.at); scanExpr(ob.rot); scanExpr(ob.size);
    scanExpr(ob.r); scanExpr(ob.h); scanExpr(ob.len);
    for (const pt of (ob.points as unknown[]) ?? []) scanExpr(pt);
    scanExpr(ob.from); scanExpr(ob.to); scanExpr(ob.when);
  }
  for (const d of (s.drags as unknown[]) ?? []) {
    if (!d) continue;
    const dd = d as Record<string, unknown>;
    if (typeof dd.param === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(dd.param)) out.add(dd.param);
  }
  // 顶层 readouts（3D 形态；2D 已在 plane 里收过，避免重复）
  if (Array.isArray(s.readouts) && !hasPlane) {
    for (const r of s.readouts as unknown[]) {
      if (!r) continue;
      const rr = r as Record<string, unknown>;
      scanExpr(rr.expr);
      const t = rr.text as Record<string, unknown> | undefined;
      if (t && typeof t.when === 'string') scanExpr(t.when);
    }
  }
  // motion：derivs / stop 是表达式，init 也可能是表达式（状态变量本身由 params 声明）
  if (s.motion && typeof s.motion === 'object') {
    const m = s.motion as Record<string, unknown>;
    scanExpr(m.derivs); scanExpr(m.stop); scanExpr(m.init);
  }
  return out;
}

/**
 * 2D 校验前置：把读数 / 几何表达式里引用、但 params 没声明的变量，补成参数。
 * 让 2D 链路与 3D 链路一致 —— 不再整条丢掉"漏声明变量的读数"。
 * 返回的 merged 可直接喂给 validateLabPlaneSpec。
 */
export interface PrepResult {
  merged: Record<string, unknown>;
  added: string[];
  note: string[];
}

export function prepPlaneForValidation(
  merged: Record<string, unknown>,
  _briefText: string,
  /** motion.state 变量名：它们由仿真内核提供值，不是题目参数，绝不能补成滑块（R13 回归） */
  stateNames: readonly string[] = [],
): PrepResult {
  const paramsIn = Array.isArray(merged.params) ? (merged.params as Record<string, unknown>[]) : [];
  const existing = new Map<string, Record<string, unknown>>();
  for (const p of paramsIn) {
    if (p && typeof p === 'object' && typeof p.key === 'string') existing.set(p.key, p);
  }
  const referenced = collectSceneExprVars(merged);
  /**
   * 曲线原语 curve.expr 里的 x 是扫描自变量（渲染层 eval 时注入 x=xv，
   * 见 lab-plane.ts GEOMETRY.curve），不是题目参数。过去它会被误补成
   * 「x（题目常量）」滑块，既多一个永远拖不动的死控件，又可能遮蔽扫描值。
   * 这里把 curve.expr 引用的变量列入排除集；已声明的同名参数仍保留（existing 优先）。
   */
  const exclude = new Set<string>(stateNames);
  const elements = Array.isArray(merged.elements) ? (merged.elements as Record<string, unknown>[]) : [];
  for (const el of elements) {
    if (!el || el.kind !== 'curve' || typeof el.expr !== 'string') continue;
    const head = el.expr.indexOf('?') >= 0 ? el.expr.slice(0, el.expr.indexOf('?')) : el.expr;
    for (const v of exprVars(head)) if (/^[A-Za-z][A-Za-z0-9_]*$/.test(v)) exclude.add(v);
  }
  const added: string[] = [];
  for (const v of referenced) {
    if (RESERVED.has(v) || existing.has(v) || exclude.has(v)) continue;
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(v)) continue; // 只补像 m / g / R1 这种像符号名的引用
    const d = SYMBOL_DEFAULTS[v] ?? 1;
    existing.set(v, {
      key: v,
      label: `${v}（题目常量）`,
      min: 0,
      max: Math.max(10, Math.abs(d) * 4),
      step: 0.01,
      def: d,
      kind: 'value',
      group: '题目参数',
    });
    added.push(v);
  }
  const outParams = [...existing.values()];
  return {
    merged: { ...merged, params: outParams, paramSpecs: outParams },
    added,
    note: added.map((k) => `已自动补充参数「${k}」（默认 ${SYMBOL_DEFAULTS[k] ?? 1}，可在侧栏拖动调整）`),
  };
}

/**
 * spec 成型后：剔除"死控件"——既不被任何表达式引用、题干里又没提的参数。
 * 同时清掉依赖被删参数的可拖手柄（draggables / drags），避免悬空引用。
 * 返回新的 spec（不改动入参）。
 */
export interface DeadParamResult {
  spec: Record<string, unknown>;
  removed: string[];
}

export function removeDeadParams(spec: unknown, briefText: string): DeadParamResult {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { spec: spec as Record<string, unknown>, removed: [] };
  }
  const s = spec as Record<string, unknown>;
  const params = Array.isArray(s.params) ? (s.params as Record<string, unknown>[]) : [];
  if (params.length === 0) return { spec: s, removed: [] };
  const referenced = collectSceneExprVars(s, params.map((p) => (p && typeof p.key === 'string' ? p.key : '')));

  const text = typeof briefText === 'string' ? briefText : '';
  /** 参数是否被题干/原理/提示文本提及：按 key 词边界匹配，或 label 去掉 key 后的主体出现在文本里
   *  （如 key=L、label="板长 L"，hint 写"调节板长" → 命中，避免把真实题目参数当死控件删掉）。 */
  const mentionedInText = (key: string, label?: unknown): boolean => {
    if (!text) return false;
    const kEsc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${kEsc}\\b`, 'i').test(text)) return true;
    if (typeof label === 'string') {
      const stem = label.replace(key, '').replace(/\s+/g, '').trim();
      if (stem && text.includes(stem)) return true;
    }
    return false;
  };
  const removed: string[] = [];
  const kept = params.filter((p) => {
    if (!p || typeof p !== 'object' || typeof p.key !== 'string') return true;
    const key = p.key;
    if (RESERVED.has(key)) return true; // t/pi/e 是内置常量，永不删
    const ref = referenced.has(key);
    if (!ref && !mentionedInText(key, p.label)) {
      removed.push(typeof p.label === 'string' ? p.label : key);
      return false;
    }
    return true;
  });
  if (removed.length === 0) return { spec: s, removed: [] };

  const removedKeys = new Set(
    params.filter((p) => !kept.includes(p)).map((p) => (p && typeof p.key === 'string' ? p.key : '')).filter(Boolean),
  );

  const out: Record<string, unknown> = { ...s, params: kept, paramSpecs: kept };

  // 2D 手柄
  const plane = s.plane;
  if (plane && typeof plane === 'object' && !Array.isArray(plane)) {
    const pl = plane as Record<string, unknown>;
    if (Array.isArray(pl.draggables)) {
      out.plane = {
        ...pl,
        draggables: (pl.draggables as Record<string, unknown>[]).filter(
          (d) => !d || typeof d.param !== 'string' || !removedKeys.has(d.param),
        ),
      };
    }
  }
  // 3D 手柄
  if (Array.isArray(s.drags)) {
    out.drags = (s.drags as Record<string, unknown>[]).filter(
      (d) => !d || typeof d.param !== 'string' || !removedKeys.has(d.param),
    );
  }
  return { spec: out, removed };
}
