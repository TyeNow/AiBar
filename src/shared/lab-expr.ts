/**
 * 安全表达式求值器（fix6）。
 *
 * 为什么需要它：老师要的是「AI 读懂屏幕上的题目，按这道题生成实验」。
 * 让模型直接写 Three.js 代码再执行，等于把任意代码执行权交给一个会幻觉的东西——
 * 既跑不起来，也不安全。所以改成：模型只写**数学表达式**（`g*(sin(theta)-mu*cos(theta))`），
 * 本地用这个解释器求值，再由渲染层按数值摆物体。
 *
 * 安全边界（全部是硬约束，不是注释里的口头承诺）：
 *  1. 不用 `eval` / `new Function` / `Function` 构造器；
 *  2. 语法里没有属性访问（`.`）、没有索引、没有赋值、没有字符串、没有分号；
 *  3. 函数调用只认白名单表里的名字，未知名一律编译失败；
 *  4. 源串长度、AST 节点数、嵌套深度都有上限，防止构造超长表达式拖死渲染线程；
 *  5. 求值只用传入的 env 对象做变量查表，未知变量返回 NaN（渲染层跳过该物体），不抛异常。
 */

/** 编译后的表达式：变量名集合用于依赖分析，eval 只做纯算术 */
export interface CompiledExpr {
  readonly src: string;
  readonly vars: ReadonlySet<string>;
  eval(env: Readonly<Record<string, number>>): number;
}

export type ExprCompileResult = { ok: true; expr: CompiledExpr } | { ok: false; error: string };

const MAX_SRC = 320;
const MAX_NODES = 400;
const MAX_DEPTH = 20;

type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };

type CmpOp = '<' | '<=' | '>' | '>=' | '==' | '!=';

type Node =
  | { k: 'num'; v: number }
  | { k: 'var'; name: string }
  | { k: 'neg'; a: Node }
  | { k: 'bin'; op: '+' | '-' | '*' | '/' | '%' | '^'; a: Node; b: Node }
  /** 比较：只能出现在最外层（用于 stop / 条件），两边是纯算术 */
  | { k: 'cmp'; op: CmpOp; a: Node; b: Node }
  /** 条件：cond 为真取 then，否则取 else（只允许顶层，不支持嵌套三元） */
  | { k: 'cond'; cond: Node; then: Node; else: Node }
  | { k: 'call'; name: string; args: Node[] };

const FN1: Readonly<Record<string, (x: number) => number>> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  asinh: Math.asinh,
  acosh: Math.acosh,
  atanh: Math.atanh,
  sqrt: Math.sqrt,
  abs: Math.abs,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log,
  log10: (x) => Math.log10(x),
  log2: (x) => Math.log2(x),
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  sign: Math.sign,
  trunc: Math.trunc,
  // Valpha-fix15：三角函数全套。模型写「反余弦/正割」时不再因为少一个词就丢整条读数。
  sec: (x) => 1 / Math.cos(x),
  csc: (x) => 1 / Math.sin(x),
  cot: (x) => 1 / Math.tan(x),
  acot: (x) => Math.atan(1 / x),
};

const FN2: Readonly<Record<string, (a: number, b: number) => number>> = {
  atan2: Math.atan2,
  pow: Math.pow,
  mod: (a, b) => a % b,
};

/** 变参函数：模型经常写 max(0, a, b)，按 2 个参数卡会直接整份作废，不如放开 */
const VARIADIC: Readonly<Record<string, (args: readonly number[]) => number>> = {
  min: (xs) => Math.min(...xs),
  max: (xs) => Math.max(...xs),
};

const FN3: Readonly<Record<string, (a: number, b: number, c: number) => number>> = {
  clamp: (x, lo, hi) => Math.min(hi, Math.max(lo, x)),
};

/**
 * Valpha-fix15：函数别名「单一事实源」。
 *
 * 真机第二次跑数学题时模型写了 `arccos(...)`，编译器只认 `acos`，那条「二面角」读数
 * 被静默丢掉。逐个补词就是老师反复骂的打地鼠：今天 arccos，明天 arcctg，后天 ArcCos。
 * 所以改成**编译前的归一化层**：所有别名集中在这张表，编译器只认标准名，提示词也从
 * 这张表自动生成（见 buildSceneSystemPrompt），模型和编译器不会各说各话。
 */
export const FN_ALIASES: Readonly<Record<string, string>> = {
  arccos: 'acos', arcsin: 'asin', arctan: 'atan', arccot: 'acot',
  acosec: 'asin', asec: 'acos', arccosec: 'asin',
  tg: 'tan', ctg: 'cot', cotan: 'cot', taninv: 'atan',
  loge: 'ln', lg: 'log10', power: 'pow', ceiling: 'ceil', squareroot: 'sqrt',
  arcsinh: 'asinh', arccosh: 'acosh', arctanh: 'atanh',
};

/** 编译器认识的规范函数名（供提示词生成，避免手敲漂移） */
export const EXPR_FUNCTION_NAMES: readonly string[] = [
  ...Object.keys(FN1), ...Object.keys(FN2), ...Object.keys(FN3), ...Object.keys(VARIADIC),
].sort();

/** 标识符 → 规范函数名：先查别名，再允许大小写折叠（ACOS / ArcCos 都行） */
function fnKey(raw: string): string {
  const alias = FN_ALIASES[raw] ?? FN_ALIASES[raw.toLowerCase()];
  const base = alias ?? raw;
  if (base in FN1 || base in FN2 || base in FN3 || base in VARIADIC) return base;
  const lower = base.toLowerCase();
  if (lower in FN1 || lower in FN2 || lower in FN3 || lower in VARIADIC) return lower;
  return base;
}

const CONSTS: Readonly<Record<string, number>> = {
  pi: Math.PI,
  PI: Math.PI,
  e: Math.E,
  E: Math.E,
  tau: Math.PI * 2,
  // 物理常量（中学物理场景常用；模型按物理公式写 mu0*I/(2*pi*r) 这类式子时能直接算）
  mu0: 4 * Math.PI * 1e-7,
  mu_0: 4 * Math.PI * 1e-7,
  MU0: 4 * Math.PI * 1e-7,
  eps0: 8.854187817e-12,
  c: 299792458,
  G: 6.6743e-11,
  k: 8.9875517923e9,
  h: 6.62607015e-34,
  // Valpha-fix15：布尔字面量。真机化学题模型在表达式里写 true，旧逻辑把它当未声明变量
  // 自动补成一个叫「true」的滑块。这里在词法层就归一是常量，vars 里不会出现它。
  true: 1, True: 1, TRUE: 1,
  false: 0, False: 0, FALSE: 0,
};

/** 标识符必须是 ASCII 字母开头，只含字母数字下划线 —— 不给任何奇怪字符留缝 */
const IDENT_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i += 1;
      continue;
    }
    if (c >= '0' && c <= '9') {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j += 1;
      // 指数记法 1e-3
      if (j < src.length && (src[j] === 'e' || src[j] === 'E')) {
        let k = j + 1;
        if (k < src.length && (src[k] === '+' || src[k] === '-')) k += 1;
        if (k < src.length && /[0-9]/.test(src[k]!)) {
          while (k < src.length && /[0-9]/.test(src[k]!)) k += 1;
          j = k;
        }
      }
      const text = src.slice(i, j);
      const v = Number(text);
      if (!Number.isFinite(v)) throw new Error(`数字写法不合法：${text}`);
      out.push({ t: 'num', v });
      i = j;
      continue;
    }
    if (c === '.') {
      // 允许 .5 这种写法
      let j = i + 1;
      while (j < src.length && /[0-9]/.test(src[j]!)) j += 1;
      const text = src.slice(i, j);
      const v = Number(text);
      if (!Number.isFinite(v)) throw new Error(`数字写法不合法：${text}`);
      out.push({ t: 'num', v });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j]!)) j += 1;
      out.push({ t: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }
    if ('+-*/%^(),'.includes(c)) {
      out.push({ t: 'op', v: c });
      i += 1;
      continue;
    }
    // 比较运算：只给「条件 / 停止条件」用。两条杠相邻的组合必须先吃，否则 > 后跟 = 会拆坏
    const two = src.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '==' || two === '!=') {
      out.push({ t: 'op', v: two });
      i += 2;
      continue;
    }
    if (c === '<' || c === '>' || c === '?' || c === ':') {
      out.push({ t: 'op', v: c });
      i += 1;
      continue;
    }
    throw new Error(`表达式里出现不允许的字符「${c}」`);
  }
  return out;
}

class Parser {
  private pos = 0;

  private nodes = 0;

  /**
   * 声明过的参数 key 集合。Vbeta-fix11：局部声明的参数必须遮蔽同名的**内置常量**
   * （pi e mu0 eps0 c G k h…），这是标准作用域语义——模型把「弹簧劲度」「电子电荷」
   * 命名为 k / e 时，不应被 Coulomb / Euler 常量悄悄覆盖，否则物理静默错乱、仿真发散。
   * 不在此集合里的常量名仍按常量处理（未声明的 mu0 仍算真空磁导率）。
   */
  constructor(private readonly toks: Tok[], private readonly paramKeys?: ReadonlySet<string>) {}

  parse(): Node {
    const n = this.expr(0);
    if (this.pos < this.toks.length) {
      throw new Error(`表达式在「${this.toks[this.pos]!.v}」之后还有多余内容`);
    }
    return n;
  }

  /** 顶层：允许条件与比较，但一旦出现就整串只能是条件形式（不让 1<2 混进算术） */
  parseCondition(): Node {
    const a = this.expr(0);
    const t = this.peek();
    if (t && t.t === 'op' && ['<', '<=', '>', '>=', '==', '!='].includes(t.v)) {
      this.pos += 1;
      const b = this.expr(0);
      const node = this.node({ k: 'cmp', op: t.v as CmpOp, a, b }, 0);
      this.expectEnd();
      return node;
    }
    if (t && t.t === 'op' && t.v === '?') {
      this.pos += 1;
      const thenN = this.expr(0);
      this.need(':');
      const elseN = this.expr(0);
      const node = this.node({ k: 'cond', cond: a, then: thenN, else: elseN }, 0);
      this.expectEnd();
      return node;
    }
    this.expectEnd();
    return a;
  }

  private expectEnd(): void {
    if (this.pos < this.toks.length) {
      throw new Error(`表达式在「${this.toks[this.pos]!.v}」之后还有多余内容`);
    }
  }

  private peek(): Tok | undefined {
    return this.toks[this.pos];
  }

  private eat(v: string): boolean {
    const t = this.peek();
    if (t && t.t === 'op' && t.v === v) {
      this.pos += 1;
      return true;
    }
    return false;
  }

  private need(v: string): void {
    if (!this.eat(v)) throw new Error(`缺少「${v}」`);
  }

  private node(n: Node, depth: number): Node {
    this.nodes += 1;
    if (this.nodes > MAX_NODES) throw new Error('表达式过于复杂');
    if (depth > MAX_DEPTH) throw new Error('表达式嵌套过深');
    return n;
  }

  /** 加减 */
  private expr(depth: number): Node {
    let a = this.term(depth);
    for (;;) {
      if (this.eat('+')) a = this.node({ k: 'bin', op: '+', a, b: this.term(depth) }, depth);
      else if (this.eat('-')) a = this.node({ k: 'bin', op: '-', a, b: this.term(depth) }, depth);
      else return a;
    }
  }

  /** 乘除取余 */
  private term(depth: number): Node {
    let a = this.unary(depth);
    for (;;) {
      if (this.eat('*')) a = this.node({ k: 'bin', op: '*', a, b: this.unary(depth) }, depth);
      else if (this.eat('/')) a = this.node({ k: 'bin', op: '/', a, b: this.unary(depth) }, depth);
      else if (this.eat('%')) a = this.node({ k: 'bin', op: '%', a, b: this.unary(depth) }, depth);
      else return a;
    }
  }

  private unary(depth: number): Node {
    if (this.eat('-')) return this.node({ k: 'neg', a: this.unary(depth) }, depth);
    if (this.eat('+')) return this.unary(depth);
    return this.power(depth);
  }

  /** 幂：右结合，且允许 -x^2 解析为 -(x^2) */
  private power(depth: number): Node {
    const a = this.primary(depth);
    if (this.eat('^')) return this.node({ k: 'bin', op: '^', a, b: this.unary(depth) }, depth);
    return a;
  }

  private primary(depth: number): Node {
    const t = this.peek();
    if (!t) throw new Error('表达式不完整');
    if (t.t === 'num') {
      this.pos += 1;
      return this.node({ k: 'num', v: t.v }, depth);
    }
    if (t.t === 'id') {
      this.pos += 1;
      const name = fnKey(t.v);
      if (this.eat('(')) {
        const args: Node[] = [];
        if (!this.eat(')')) {
          args.push(this.expr(depth + 1));
          while (this.eat(',')) args.push(this.expr(depth + 1));
          this.need(')');
        }
        if (FN1[name]) {
          if (args.length !== 1) throw new Error(`函数 ${name} 需要 1 个参数`);
        } else if (VARIADIC[name]) {
          if (args.length < 2) throw new Error(`函数 ${name} 至少 2 个参数`);
          if (args.length > 8) throw new Error(`函数 ${name} 参数过多`);
        } else if (FN2[name]) {
          if (args.length !== 2) throw new Error(`函数 ${name} 需要 2 个参数`);
        } else if (FN3[name]) {
          if (args.length !== 3) throw new Error(`函数 ${name} 需要 3 个参数`);
        } else {
          throw new Error(`不认识的函数「${name}」`);
        }
        return this.node({ k: 'call', name, args }, depth);
      }
      if (!IDENT_RE.test(name)) throw new Error(`变量名不合法「${name}」`);
      // Vbeta-fix11：声明的参数遮蔽同名内置常量（见 Parser.paramKeys 说明）
      if (name in CONSTS && !(this.paramKeys && this.paramKeys.has(name))) {
        return this.node({ k: 'num', v: CONSTS[name]! }, depth);
      }
      return this.node({ k: 'var', name }, depth);
    }
    if (t.t === 'op' && t.v === '(') {
      this.pos += 1;
      const inner = this.expr(depth + 1);
      this.need(')');
      return inner;
    }
    throw new Error(`表达式里出现意外的「${t.v}」`);
  }
}

function collectVars(n: Node, out: Set<string>): void {
  switch (n.k) {
    case 'var':
      out.add(n.name);
      return;
    case 'neg':
      collectVars(n.a, out);
      return;
    case 'bin':
      collectVars(n.a, out);
      collectVars(n.b, out);
      return;
    case 'cmp':
      collectVars(n.a, out);
      collectVars(n.b, out);
      return;
    case 'cond':
      collectVars(n.cond, out);
      collectVars(n.then, out);
      collectVars(n.else, out);
      return;
    case 'call':
      for (const a of n.args) collectVars(a, out);
      return;
    default:
      return;
  }
}

function evalNode(n: Node, env: Readonly<Record<string, number>>): number {
  switch (n.k) {
    case 'num':
      return n.v;
    case 'var': {
      const v = env[n.name];
      return typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN;
    }
    case 'neg': {
      const a = evalNode(n.a, env);
      return -a;
    }
    case 'bin': {
      const a = evalNode(n.a, env);
      const b = evalNode(n.b, env);
      switch (n.op) {
        case '+':
          return a + b;
        case '-':
          return a - b;
        case '*':
          return a * b;
        case '/':
          return b === 0 ? Number.NaN : a / b;
        case '%':
          return b === 0 ? Number.NaN : a % b;
        case '^':
          return Math.pow(a, b);
      }
      return Number.NaN;
    }
    case 'cmp': {
      const a = evalNode(n.a, env);
      const b = evalNode(n.b, env);
      switch (n.op) {
        case '<':
          return a < b ? 1 : 0;
        case '<=':
          return a <= b ? 1 : 0;
        case '>':
          return a > b ? 1 : 0;
        case '>=':
          return a >= b ? 1 : 0;
        case '==':
          return a === b ? 1 : 0;
        case '!=':
          return a !== b ? 1 : 0;
      }
      return Number.NaN;
    }
    case 'cond':
      return evalNode(n.cond, env) !== 0 ? evalNode(n.then, env) : evalNode(n.else, env);
    case 'call': {
      const args = n.args.map((a) => evalNode(a, env));
      const f1 = FN1[n.name];
      if (f1) return f1(args[0]!);
      const fv = VARIADIC[n.name];
      if (fv) return fv(args);
      const f2 = FN2[n.name];
      if (f2) return f2(args[0]!, args[1]!);
      const f3 = FN3[n.name];
      if (f3) return f3(args[0]!, args[1]!, args[2]!);
      return Number.NaN;
    }
    default:
      return Number.NaN;
  }
}

const cache = new Map<string, ExprCompileResult>();
const condCache = new Map<string, ExprCompileResult>();

/**
 * 编译表达式。同一串重复编译走缓存（每帧对同一 spec 求值上百万次，不能每次都 parse）。
 *
 * `mode: 'cond'` 用于停止条件等「问真假」的场合，允许 `s>6.6`、`x<=0 ? 1 : 0`；
 * 默认 `'arith'` 只接受纯算术，`s>6.6` 这种写法出现在坐标/导数里会直接报错——
 * 因为 Three.js 拿到 1 当坐标只会把物体摆到莫名其妙的位置，早拒比晚错好。
 */
export function compileExpr(
  src: string,
  mode: 'arith' | 'cond' = 'arith',
  paramKeys?: readonly string[],
): ExprCompileResult {
  // Vbeta-fix11：缓存键必须含参数集合，否则「声明了 k 参数的场景」会复用「k 当常量」的旧缓存
  const key = paramKeys && paramKeys.length ? `${src} ${[...paramKeys].sort().join(',')}` : src;
  const store = mode === 'cond' ? condCache : cache;
  const hit = store.get(key);
  if (hit) return hit;
  let result: ExprCompileResult;
  try {
    if (typeof src !== 'string' || src.trim() === '') throw new Error('表达式为空');
    if (src.length > MAX_SRC) throw new Error('表达式过长');
    const toks = tokenize(src);
    if (toks.length === 0) throw new Error('表达式为空');
    if (toks.length > MAX_NODES * 2) throw new Error('表达式过于复杂');
    const pk = paramKeys ? new Set(paramKeys) : undefined;
    const parser = new Parser(toks, pk);
    const ast = mode === 'cond' ? parser.parseCondition() : parser.parse();
    const vars = new Set<string>();
    collectVars(ast, vars);
    result = {
      ok: true,
      expr: {
        src,
        vars,
        eval: (env) => evalNode(ast, env),
      },
    };
  } catch (e) {
    result = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  // 缓存上限：模型每轮可能给几十个新表达式，简单 FIFO 防止无限增长
  if (store.size > 4096) store.clear();
  store.set(key, result);
  return result;
}

/** 一次性求值（内部仍走缓存编译）；任何非法输入返回 NaN，不抛 */
export function evalExpr(src: string, env: Readonly<Record<string, number>>, mode: 'arith' | 'cond' = 'arith'): number {
  const r = compileExpr(src, mode);
  if (!r.ok) return Number.NaN;
  try {
    return r.expr.eval(env);
  } catch {
    return Number.NaN;
  }
}

/** 表达式引用的变量名（用于校验 AI 有没有用未声明的名字） */
export function exprVars(src: string, paramKeys?: readonly string[]): readonly string[] {
  const r = compileExpr(src, 'arith', paramKeys);
  return r.ok ? [...r.expr.vars] : [];
}
