/**
 * lab-scene-rescue.ts —— Vbeta-fix2 起：按题视图纠偏 + 3D 空壳救援。
 *
 * ## 为什么要有这一层（真机反馈 fix2）
 *
 * 老师实机截图：屏幕上是一道平面电路题，AI 按题生成却给了一个标着 3D、只有
 * 透视网格和几根彩线的空壳。根因是**线上云端没升级**：桌面端把 2D 规范作为
 * `text` 下发，云端 buildSceneUserPrompt() 只把它拼成「补充信息：…」，system
 * 仍是纯 3D 硬规范，模型优先听 system；本地 requireRich 又只数实体数量，
 * 空壳顺利通过。服务端代码不在这个 EXE 里，所以纠偏必须**本地做**。
 *
 * ## Vbeta-fix3 修正（老师第二次真机反馈）
 *
 * 「没有滑动变阻器的题目竟然硬加上？」——fix2 的 circuitPlane() 是一张**写死**
 * 的九元件电路图：不管题目是什么，一律画 S₁/S₂ 两个开关、R₂ 滑动变阻器、
 * 黄色滑片，提示语还写「拖动黄色滑片改变接入电阻，点击 S₁ / S₂ 切换通断」。
 * 一道「电阻表满偏与半偏原理」的题既没有开关也没有变阻器，被硬塞了一整套
 * 不相干元件 —— 这比空壳更糟，属于**伪造题目结构**。
 *
 * 现在改成「按题取元件，宁缺勿滥」：只画题干文本里确实出现的元件，滑片 /
 * 开关手柄与其参数只在对应元件存在时才生成；提示语按实际控件生成，绝不
 * 承诺画布上不存在的操作。模型算好的 params / readouts 仍一字不改复用。
 *
 * ## 边界（勿放宽）
 *  - 纯函数、零 DOM、零网络，可直接 node --test；
 *  - 只产出**声明式 JSON**，SVG 仍由 lab-plane.ts 本地生成，模型碰不到标签；
 *  - 不伪造题目数值：读数表达式一字不改，只为表达式里未声明的变量补可调参数；
 *  - 不把立体题误判成平面 —— 立体关键词优先，且有实质 3D 实体时保守放行；
 *  - 不凭空造元件：题干没提变阻器/开关/表/灯泡，就一律不画。
 */
import { compileExpr, exprVars } from './lab-expr';

export type PlaneTemplateKind = 'circuit' | 'optics' | 'mechanics' | 'graph' | 'geometry' | 'field' | 'generic';

export interface RescueResult {
  /** 交给 validateLabSceneSpec 的场景 JSON（可能被换成 2D 形态） */
  scene: unknown;
  rescued: boolean;
  /** 给 note / warnings 的简短说明，不暴露内部术语 */
  reason: string;
  kind: PlaneTemplateKind | null;
}

// ---------------------------------------------------------------- 文本清洗

const SUB_DIGITS: Readonly<Record<string, string>> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄',
  '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎',
};
const SUP_DIGITS: Readonly<Record<string, string>> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
  '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
};

/**
 * 清洗模型写进 label 的 HTML 标记。真机截图里读数名被写成 `R<sub>总</sub>`，
 * React 把 `<sub>` 当纯文本显示，读数卡被拆成两行。这里把下标 / 上标转成
 * Unicode（R₁、x²），其余标签与实体一并去掉 —— 既修显示，又不给 HTML 注入留口子。
 */
export function stripMarkup(v: unknown, max = 40): string {
  let s = typeof v === 'string' ? v : '';
  s = s.replace(/<sub>\s*([^<]*?)\s*<\/sub>/gi, (_m, c: string) =>
    Array.from(c).map((ch) => SUB_DIGITS[ch] ?? ch).join(''));
  s = s.replace(/<sup>\s*([^<]*?)\s*<\/sup>/gi, (_m, c: string) =>
    Array.from(c).map((ch) => SUP_DIGITS[ch] ?? ch).join(''));
  s = s.replace(/<br\s*\/?\s*>/gi, ' ');
  s = s.replace(/<\/?[A-Za-z][^>]*>/g, '');
  // 空白类实体先换成空格再删其余实体，否则 `U&nbsp;=&nbsp;E` 会被压成 `U=E`
  s = s.replace(/&(?:nbsp|ensp|emsp|thinsp|#160);/gi, ' ');
  s = s.replace(/&[A-Za-z#][A-Za-z0-9#]*;/g, '');
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// ---------------------------------------------------------------- 题目判定

/** 明确立体：这些题压成 2D 反而丢结构，优先放行 */
const D3_STRONG =
  /立体|空间几何|三维|空间中|棱柱|棱锥|正方体|长方体|球体|球面|分子构型|分子结构|晶胞|DNA|双螺旋|绕.{0,4}轴旋转|四面体|八面体|二面角|截面|透视/i;

const PLANE_PATTERNS: ReadonlyArray<readonly [PlaneTemplateKind, RegExp]> = [
  ['circuit', /电路|电源|电动势|路端电压|内阻|电阻|电流|电压|开关|滑动变阻器|变阻器|电位器|安培|伏特|欧姆|串联|并联|电功率|电表|电流表|电压表|灯泡|电容|电感|二极管|继电器|短路|断路|总电阻|接线柱/i],
  /**
   * Vbeta-fix6 真机补充：平行板电场 / 带电粒子偏转这类题的示意图是**上下两条
   * 极板 + 两条抛物线轨迹**，纯二维。旧表只认电路与光路，模型给它套了 3D，
   * 结果画面只剩一块棕色板和几根彩线（老师截图）。刻意不收「轨迹 / 偏转」这类
   * 泛用词，避免把立体题误判成平面。
   */
  /**
   * Vbeta-fix6 真机补充 / Vbeta-fix7 收紧：平行板电场 + 带电粒子**偏转轨迹**的
   * 示意图是上下两条极板 + 两条抛物线，纯二维。fix6 初版把「电场中」「匀强电场」
   * 「带电粒子」这些泛用词也收了进来，结果「空间匀强电场中带电小球的立体受力分析」
   * 被强改成极板图 —— 修好一个空壳却毁掉正常 3D 结果。
   *
   * 取舍：这里只认「平行板 / 极板 / 打在极板 / 类平抛」这类**装置级**信号；
   * 泛泛的「电场中」不再归类为 field，交给 D3_STRONG + 保守闸门尊重模型。
   */
  ['field', /平行板|两极板|上极板|下极板|极板间|偏转电场|类平抛|示波管|打到(?:上|下)?(?:极)?板|打在(?:上|下)?(?:极)?板|带电粒子.{0,10}(?:偏转|轨迹)|极板.{0,8}轨迹/i],
  ['optics', /光路|光的反射|光的折射|入射角|折射角|折射率|透镜|平面镜|凹镜|凸镜|棱镜|焦距|成像|实像|虚像|光线/i],
  ['mechanics', /受力分析|受力图|斜面|滑轮|杠杆|弹簧|摩擦力|合力|分力|力臂|平衡|浮力|压强|液面|活塞|自由落体|平抛/i],
  ['graph', /函数图像|函数图象|抛物线|一次函数|二次函数|反比例函数|坐标系|斜率|截距|极值|导数|图像上|图象上/i],
  ['geometry', /平面几何|求证|证明|三角形|四边形|相似|全等|勾股|弦|切线|动点|中点|角平分|垂直平分|平移|旋转变换|轴对称|多边形|圆周角|圆心角/i],
];

/**
 * 只有**明确是平行板偏转轨迹题**时才允许绕过「3D 有实质实体就尊重模型」的
 * 保守闸门。截图里那道题含「两平行板」「上极板」「打在上极板同一点」，命中；
 * 「空间电场中带电小球受力（立体）」不命中，即使被归到别的题型也照常放行。
 */
const STRONG_FIELD_PLANE =
  /平行板|两极板|上极板|下极板|极板间|打到(?:上|下)?极板|打在(?:上|下)?极板|偏转轨迹|类平抛|示波管/i;

/** 3D 里真正算「实体」的 kind；轴 / 线 / 箭头 / 文字只是示意骨架 */
const MEANINGFUL_3D = new Set([
  'box', 'sphere', 'cylinder', 'plane', 'polyhedron', 'lattice', 'curve',
  'surface', 'field', 'glyph', 'ring', 'arc', 'measure',
]);

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** 只取题干四段：题型判定绝不能被模型自己写的 params/readouts label 带偏 */
function questionTextOf(raw: Record<string, unknown>): string {
  return [asString(raw.title), asString(raw.brief), asString(raw.principle), asString(raw.hint)].join(' ');
}

function textOf(raw: Record<string, unknown>): string {
  const parts: string[] = [questionTextOf(raw)];
  if (Array.isArray(raw.params)) {
    for (const p of raw.params) {
      if (p && typeof p === 'object') parts.push(asString((p as Record<string, unknown>).label));
    }
  }
  if (Array.isArray(raw.readouts)) {
    for (const r of raw.readouts) {
      if (r && typeof r === 'object') parts.push(asString((r as Record<string, unknown>).label));
    }
  }
  return parts.join(' ');
}

function meaningful3DCount(raw: Record<string, unknown>): number {
  if (!Array.isArray(raw.objects)) return 0;
  let n = 0;
  for (const o of raw.objects) {
    if (!o || typeof o !== 'object') continue;
    const k = asString((o as Record<string, unknown>).kind).trim().toLowerCase();
    if (MEANINGFUL_3D.has(k)) n += 1;
  }
  return n;
}

/** 判定用哪个平面模板；null = 不救援 */
export function classifyPlane(raw: Record<string, unknown>): PlaneTemplateKind | null {
  // fix7：只看题干。textOf 会把 params/readouts 的 label 拼进来（circuitFeatures
  // 需要靠它找元件名），但那些 label 是模型自己写的，出现「极板」「电路」不该
  // 让一道立体题被判成平面图。
  const text = questionTextOf(raw);
  // 立体关键词 + 确实画了实体 → 尊重模型，不动
  if (D3_STRONG.test(text) && meaningful3DCount(raw) >= 3) return null;
  for (const [kind, re] of PLANE_PATTERNS) if (re.test(text)) return kind;
  return null;
}

// ---------------------------------------------------------------- 按题取元件

/**
 * 只认题干里**明确写出**的元件。刻意不把「闭合 / 断开 / 移动 / 拖动」这类
 * 泛用动词当元件信号 —— 模型的 hint 常写「拖动滑片改变电阻」，但那道题究竟
 * 有没有滑片，要看它有没有说出「滑动变阻器 / 变阻器 / 电位器」这些名词。
 */
export interface CircuitFeatures {
  battery: boolean;
  rheostat: boolean;
  switchKeys: readonly string[];
  ammeter: boolean;
  voltmeter: boolean;
  lamp: boolean;
  terminals: boolean;
  resistorLabels: readonly string[];
}

const RE_RHEOSTAT = /滑动变阻器|变阻器|滑片|电位器|电阻箱|可调电阻/i;
const RE_SWITCH = /开关|电键|(?:S|K)\s*[₁₂12]|拨到|掷向|换向开关/i;
const RE_TWO_SWITCH = /S₁.{0,12}S₂|S1.{0,12}S2|两(?:个|只)开关|双刀|双掷|双向开关/i;
const RE_AMMETER = /电流表|安培表|表头|检流计|电流计|微安表|毫安表/i;
const RE_VOLTMETER = /电压表|伏特表|伏特计/i;
/**
 * 「电流表改装为电压表」「把它当作电压表用」说的是**改装目标**，不是电路里
 * 另有一只电压表。真机截图里模型 brief 正是这么写的，早期白名单因此又凭空
 * 画了一只电压表 —— 与「硬塞滑动变阻器」是同一类错误，必须排除。
 */
const RE_VOLTMETER_AS_TARGET = /改装(?:为|成|作)|改(?:为|成)|当作电压表|作为电压表|变成电压表|等效电压表/i;
const RE_LAMP = /灯泡|小灯泡|灯珠/i;
const RE_TERMINAL = /接线柱|接线端|表笔|A、B|AB\s*间|待测电阻|红黑表笔/i;
const RE_BATTERY = /电源|电动势|电池|E\s*,?\s*r|内阻|路端电压/i;

/**
 * Vbeta-fix5：题干里的**否定句**不能读成「有这个元件」。
 *
 * 真机已经反馈过一次「没有滑动变阻器的题竟然硬加上」，那次根因是模板写死；
 * 这次是模型把否定句原样抄进 brief（「题目没有滑动变阻器，也没有开关」），
 * 白名单又把否定词忽略掉，照样画出滑片和开关。
 *
 * 判定方式：对每个元件关键词，比较「全文出现次数」与「紧跟否定词出现次数」。
 * 只出现在否定语境里的元件判为不存在；正文里另有正面提及的仍保留 ——
 * 例如「不用电压表，改用电流表」只否定电压表，电流表照样画。
 * 刻意不放单字「无」/「不计」：「无论开关是否闭合」「内阻不计」都是常见
 * 肯定语境，放宽会把真元件抹掉。
 */
const NEG_WORDS =
  '(?:没有|不含|未接|不接|未设|不设|不使用|不用|无需|不需要|不涉及|不存在|忽略|略去|省去|去掉|不画|不出现|并无|也无|也没有|无(?:滑动变阻器|开关|电压表|电流表|灯泡|电源))';

/** 该关键词是否**只**出现在否定语境里 */
function negatedOnly(text: string, re: RegExp): boolean {
  const all = (text.match(new RegExp(re.source, 'gi')) ?? []).length;
  if (all === 0) return false;
  // 否定词与元件名之间最多 6 个非标点字（「没有使用滑动变阻器」），遇到逗号/句号即断句
  const negRe = new RegExp(`${NEG_WORDS}[^，,；;。.!?！？]{0,6}(?:${re.source})`, 'gi');
  return (text.match(negRe) ?? []).length >= all;
}

export function circuitFeatures(raw: Record<string, unknown>, text: string): CircuitFeatures {
  const has = (re: RegExp): boolean => re.test(text) && !negatedOnly(text, re);
  const switchKeys: string[] = [];
  if (has(RE_SWITCH)) {
    switchKeys.push('sw1');
    if (has(RE_TWO_SWITCH)) switchKeys.push('sw2');
  }
  /** 题干里出现的 R₁ / R₂ / R₀ / Rg 之类，决定画几个电阻；一个都没有时画一个等效负载 */
  const normR = (s: string): string =>
    s.replace(/[₀₁₂₃]/g, (ch) => ({ '₀': '0', '₁': '1', '₂': '2', '₃': '3' }[ch] ?? ch));
  const labels = new Set<string>();
  for (const m of text.matchAll(/R\s*[₀₁₂₃0-9gG]/g)) labels.add(normR(m[0].replace(/\s/g, '')));
  if (Array.isArray(raw.params)) {
    for (const p of raw.params) {
      if (!p || typeof p !== 'object') continue;
      const k = asString((p as Record<string, unknown>).key).trim();
      if (/^R[₀₁₂₃0-9gG]?$/.test(k)) labels.add(normR(k));
    }
  }
  // Rg 是表头内阻，已经由 ammeter 符号代表，不再单独画成一个电阻
  if (has(RE_AMMETER)) {
    for (const l of Array.from(labels)) if (/^Rg$/i.test(l)) labels.delete(l);
  }
  const resistorLabels = Array.from(labels).slice(0, 3);
  if (resistorLabels.length === 0) resistorLabels.push('R');
  return {
    battery: has(RE_BATTERY),
    rheostat: has(RE_RHEOSTAT),
    switchKeys,
    ammeter: has(RE_AMMETER),
    voltmeter: has(RE_VOLTMETER) && !has(RE_VOLTMETER_AS_TARGET),
    lamp: has(RE_LAMP),
    terminals: has(RE_TERMINAL),
    resistorLabels,
  };
}

// ---------------------------------------------------------------- 参数拼装

interface ParamOut {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  unit?: string;
  kind?: string;
  group?: string;
}

/** 读数表达式里出现但没声明的常见物理符号，给一个合理初始值（老师仍可改） */
const SYMBOL_DEFAULTS: Readonly<Record<string, number>> = {
  E: 1.5, e: 1.5, r: 0.5, R: 1, I: 1, U: 1, V: 1, P: 1, t: 1,
  m: 1, g: 9.8, v: 1, a: 1, F: 1, L: 1, q: 1, B: 1, C: 1, n: 1,
  k: 1, h: 1, s: 1, d: 1, T: 1, f: 1, N: 1, Q: 1, W: 1,
};

const MAX_PARAMS = 10; // 与 lab-plane.ts 的 MAX_PLANE_PARAMS 对齐

/** 模板自身的可调量：只按**实际存在**的元件生成，不再无条件塞 x / y / sw1 / sw2 */
function circuitOwnParams(f: CircuitFeatures): ParamOut[] {
  const own: ParamOut[] = [];
  if (f.rheostat) {
    own.push({ key: 'x', label: '滑片位置', min: 0, max: 1, step: 0.01, def: 0.5, kind: 'slider', group: '图上可拖' });
  }
  if (f.switchKeys.includes('sw1')) {
    own.push({ key: 'sw1', label: '开关 S₁（0 断 / 1 合）', min: 0, max: 1, step: 1, def: 1, kind: 'toggle', group: '电路状态' });
  }
  if (f.switchKeys.includes('sw2')) {
    own.push({ key: 'sw2', label: '开关 S₂（0 断 / 1 合）', min: 0, max: 1, step: 1, def: 0, kind: 'toggle', group: '电路状态' });
  }
  return own;
}

function genericOwnParams(): ParamOut[] {
  return [
    { key: 'x', label: '动点横向位置', min: 0, max: 1, step: 0.01, def: 0.5, kind: 'slider', group: '图上可拖' },
    { key: 'y', label: '动点纵向位置', min: 0, max: 1, step: 0.01, def: 0.5, kind: 'position', group: '图上可拖' },
  ];
}

function collectParams(raw: Record<string, unknown>, extraExprs: readonly string[], own: readonly ParamOut[]): ParamOut[] {
  const out: ParamOut[] = [];
  const keys = new Set<string>();
  const reserved = new Set(own.map((p) => p.key));
  if (Array.isArray(raw.params)) {
    for (const p of raw.params) {
      if (!p || typeof p !== 'object') continue;
      const q = p as Record<string, unknown>;
      // 与 lab-plane.ts 的 key 规则一致：数字可出现在非首位（R1 / sw1 不能被洗成 R_ / sw_）
      const key = asString(q.key).trim().replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z_]/, '_').slice(0, 24);
      if (!key || keys.has(key) || reserved.has(key)) continue;
      const min = Number.isFinite(q.min) ? Number(q.min) : 0;
      const max = Number.isFinite(q.max) ? Number(q.max) : 1;
      const step = Number.isFinite(q.step) && Number(q.step) > 0 ? Number(q.step) : (max - min) / 100 || 0.01;
      const def = Number.isFinite(q.def) ? Math.min(Math.max(Number(q.def), Math.min(min, max)), Math.max(min, max)) : min;
      out.push({
        key,
        label: stripMarkup(q.label ?? key, 24) || key,
        min, max, step, def,
        ...(asString(q.unit) ? { unit: stripMarkup(q.unit, 8) } : {}),
        ...(asString(q.kind) ? { kind: asString(q.kind).slice(0, 20) } : {}),
        group: '题目参数',
      });
      keys.add(key);
    }
  }
  for (const p of own) {
    if (out.length >= MAX_PARAMS) break;
    out.push(p);
    keys.add(p.key);
  }
  // 读数表达式里的未声明变量：补成可调参数，避免读数被「未知变量」整条丢弃
  for (const expr of extraExprs) {
    if (out.length >= MAX_PARAMS) break;
    const c = compileExpr(expr);
    if (!c.ok) continue;
    for (const v of c.expr.vars) {
      if (out.length >= MAX_PARAMS) break;
      if (keys.has(v) || v === 'pi' || v === 'e' || v === 't') continue;
      const d = SYMBOL_DEFAULTS[v] ?? 1;
      out.push({
        key: v, label: `${v}（题目常量）`, min: 0, max: Math.max(10, Math.abs(d) * 4),
        step: 0.01, def: d, kind: 'value', group: '题目参数',
      });
      keys.add(v);
    }
  }
  return out;
}

interface ReadoutOut { label: string; expr: string; unit?: string; digits?: number }

/**
 * 模型一条读数都没给时，用**真实存在**的参数补，绝不补「滑片位置」这种
 * 画布上没有的假读数。plane 校验本来就不要求读数数量（作图题属正常）。
 */
function collectReadouts(raw: Record<string, unknown>, fallbackKeys: readonly string[]): ReadoutOut[] {
  const out: ReadoutOut[] = [];
  if (Array.isArray(raw.readouts)) {
    for (const r of raw.readouts) {
      if (!r || typeof r !== 'object' || out.length >= 6) continue;
      const q = r as Record<string, unknown>;
      let expr = asString(q.expr).trim();
      const t = q.text;
      if (t && typeof t === 'object' && !Array.isArray(t)) {
        const tq = t as Record<string, unknown>;
        const when = asString(tq.when).trim() || '1';
        const yes = stripMarkup(tq.yes, 40).replace(/"/g, '');
        const no = stripMarkup(tq.no, 40).replace(/"/g, '') || '—';
        expr = `${when}?"${yes}":"${no}"`;
      }
      if (!expr) continue;
      const c = compileExpr(expr.replace(/^\s*(.+?)\s*\?.*$/s, '$1'), /^\s*.+\?/.test(expr) ? 'cond' : undefined);
      if (!c.ok) continue;
      out.push({
        label: stripMarkup(q.label ?? `读数${out.length + 1}`, 24) || `读数${out.length + 1}`,
        expr,
        ...(asString(q.unit) ? { unit: stripMarkup(q.unit, 12) } : {}),
        ...(q.digits != null && q.digits !== '' && typeof q.digits !== 'boolean' && Number.isFinite(Number(q.digits))
          ? { digits: Math.min(6, Math.max(0, Math.round(Number(q.digits)))) } : {}),
      });
    }
  }
  if (out.length === 0) {
    for (const key of fallbackKeys.slice(0, 2)) {
      out.push({ label: `${key}（可调）`, expr: key });
    }
  }
  return out;
}

// ---------------------------------------------------------------- 模板

/** 单回路矩形：只把题干里确实存在的元件摆上去，导线随元件收敛 */
function circuitPlane(f: CircuitFeatures, params: ParamOut[], readouts: ReadoutOut[]): Record<string, unknown> {
  const LEFT = 140, RIGHT = 820, TOP = 170, BOTTOM = 450, MID = 310;
  const elements: Record<string, unknown>[] = [];
  const draggables: Record<string, unknown>[] = [];

  if (f.battery) elements.push({ id: 'bat', kind: 'battery', at: [LEFT, MID], label: '电源 E, r' });

  // 上边：表头 / 主电阻 / 开关（按题干出现与否决定）
  let topX = 340;
  if (f.ammeter) {
    elements.push({ id: 'am', kind: 'ammeter', at: [topX, TOP], label: '表头 Rg' });
    topX += 180;
  }
  const loadKind = f.lamp ? 'lamp' : 'resistor';
  elements.push({ id: 'r1', kind: loadKind, at: [topX, TOP], label: f.resistorLabels[0] ?? 'R₁' });
  if (f.switchKeys.includes('sw1')) {
    elements.push({ id: 'sw1', kind: 'switch', at: [700, TOP], bind: 'sw1', label: 'S₁' });
    draggables.push({ id: 'sw1d', kind: 'switch', param: 'sw1', track: [670, TOP, 730, TOP], label: '点我：S₁' });
  }

  // 下边：第二个电阻 / 接线柱 / 第二个开关
  if (f.resistorLabels.length > 1) {
    elements.push({ id: 'r2', kind: 'resistor', at: [420, BOTTOM], label: f.resistorLabels[1] });
  }
  if (f.terminals) {
    elements.push({ id: 'ta', kind: 'terminal', at: [280, BOTTOM], label: 'A' });
    elements.push({ id: 'tb', kind: 'terminal', at: [680, BOTTOM], label: 'B' });
  }
  if (f.switchKeys.includes('sw2')) {
    elements.push({ id: 'sw2', kind: 'switch', at: [700, BOTTOM], bind: 'sw2', label: 'S₂' });
    draggables.push({ id: 'sw2d', kind: 'switch', param: 'sw2', track: [670, BOTTOM, 730, BOTTOM], label: '点我：S₂' });
  }

  // 右侧竖边：只在题目真有变阻器 / 电压表时放元件。
  // Vbeta-fix5：两者可以同时出现在题干（「移动滑片，电流表和电压表读数如何变化」），
  // 旧写法是 else if，有变阻器就把电压表吞掉了；现在各自独立判断并错开纵坐标。
  if (f.rheostat) {
    const ry = f.voltmeter ? MID - 70 : MID;
    elements.push({ id: 'rh', kind: 'rheostat', at: [RIGHT, ry], label: '滑动变阻器' });
    draggables.push({
      id: 'slide', kind: 'slider', param: 'x', track: [RIGHT - 45, ry - 32, RIGHT + 45, ry - 32],
      host: 'rh', label: '拖我：滑片',
    });
  }
  if (f.voltmeter) {
    const vy = f.rheostat ? MID + 70 : MID;
    elements.push({ id: 'vm', kind: 'voltmeter', at: [RIGHT, vy], label: 'V' });
  }

  const wires: Record<string, unknown>[] = [
    { points: [[LEFT, MID], [LEFT, TOP], [RIGHT, TOP]] },
    { points: [[LEFT, MID], [LEFT, BOTTOM], [RIGHT, BOTTOM]] },
    { points: [[RIGHT, TOP], [RIGHT, MID], [RIGHT, BOTTOM]] },
  ];

  /** 动画只驱动真实存在的参数：优先可拖量，否则用题目参数往复演示读数联动 */
  let animation: Record<string, unknown> | null = null;
  const animParam = params.find((p) => p.key === 'x') ?? params[0];
  if (animParam) {
    const from = animParam.key === 'x' ? 0.05 : animParam.min;
    const to = animParam.key === 'x' ? 0.95 : animParam.max;
    if (to > from) {
      animation = { param: animParam.key, from, to, dur: 4, mode: 'pingpong' };
    }
  }

  return { elements, wires, draggables, readouts, animation };
}

/** 平行板电场题只保留一个「落点位置」可调量，其余题目参数按模型原文复用 */
function fieldOwnParams(): ParamOut[] {
  return [
    { key: 'u', label: '落点位置', min: 0.2, max: 1, step: 0.01, def: 0.8, kind: 'position', group: '图上可拖' },
  ];
}

/**
 * 平行板电场 / 带电粒子偏转的 2D 兜底图。
 *
 * 不用 genericPlane 的「斜面 + 物块」或「正弦曲线」—— 那对这道题是张冠李戴。
 * 按题目示意图画：上下两块极板、P 从正中央射入、Q 从下极板边缘射入，
 * 两条抛物线打到上极板同一点；落点可拖、可播放，读数沿用模型算好的结果。
 */
function fieldPlane(title: string, readouts: ReadoutOut[]): Record<string, unknown> {
  const s = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const trajectory = (y0: number, rise: number): Record<string, unknown> => ({
    points: s.map((k) => [`180+560*u*${k.toFixed(2)}`, y0 - rise * k * k]),
  });
  return {
    elements: [
      { id: 'top', kind: 'line', at: [120, 150], to: [720, 0], label: '上极板' },
      { id: 'bot', kind: 'line', at: [120, 450], to: [720, 0], label: '下极板' },
      { id: 'ef', kind: 'arrow', at: [830, 300], to: [0, -110], label: 'E' },
      { id: 'cap', kind: 'text', at: [480, 70], label: stripMarkup(title, 32) },
      // dot / line 由 renderPlaneSvg 统一渲染 label，不再额外加 text 元素，
      // 否则同一处会画出「P P」「Q Q」两个标签（本地 PNG 目检发现的重复）
      { id: 'p0', kind: 'dot', at: [180, 300], label: 'P' },
      { id: 'q0', kind: 'dot', at: [180, 450], label: 'Q' },
      { id: 'hit', kind: 'dot', at: ['180+560*u', 150], label: '同一点' },
    ],
    wires: [
      { points: trajectory(300, 150).points, color: '#ffd166' },
      { points: trajectory(450, 300).points, color: '#5ee0a8' },
    ],
    draggables: [
      { id: 'uh', kind: 'point', param: 'u', track: [200, 150, 740, 150], label: '拖我：落点' },
    ],
    readouts,
    animation: { param: 'u', from: 0.3, to: 0.95, dur: 5, mode: 'pingpong' },
  };
}

// ---------------------------------------------------------------- 参数按题取

/** 自由文本字段：这些字段里的字符不算「表达式引用了某个变量」 */
const FREE_TEXT_KEYS = new Set([
  'title', 'brief', 'principle', 'hint', 'label', 'unit', 'yes', 'no',
  'note', 'description', 'name', 'group', 'id', 'host', 'bind', 'kind', 'color',
]);

/**
 * 递归收集场景里**真正出现在表达式中**的变量名。
 *
 * Vbeta-fix7 自主排查：原实现把整段场景 JSON.stringify 后用 `\bkey\b` 匹配，
 * 题干写「g 是重力加速度符号」、读数 label 写「根据 g 估算」都会误命中，
 * 本该按题剔除的「重力 g」被留下。改成只编译能解析成表达式的字符串：
 * 精确，且不会漏掉模型写在 at / points / when / animation 里的动态量。
 * 条件读数 `when?"是":"否"` 只取问号前的条件部分编译。
 */
function collectReferencedVars(node: unknown, out: Set<string>, depth = 0): void {
  if (depth > 10 || out.size > 512) return;
  if (typeof node === 'string') {
    const q = node.indexOf('?');
    for (const v of exprVars(q >= 0 ? node.slice(0, q) : node)) out.add(v);
    return;
  }
  if (Array.isArray(node)) {
    for (const x of node) collectReferencedVars(x, out, depth + 1);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    // params 里的 key / label 是声明本身，不能自己证明自己被引用
    if (k === 'params' || FREE_TEXT_KEYS.has(k)) continue;
    collectReferencedVars(v, out, depth + 1);
  }
}

/**
 * 题干明确排除 / 根本没提的物理量，不能凭空做成可调参数。
 *
 * Vbeta-fix6 真机：题目写「不计粒子间的相互作用及重力」「沿垂直于电场方向
 * 射入」，模型却在参数区给了「重力 g 9.80 m/s²」和「初始角 θp 35°」——
 * 元件保真 fix3 修过一次，参数保真一直没人管。这里只删**没有被任何读数 /
 * 动画 / 拖动引用**的参数，避免把读数表达式里的变量删掉导致整条读数失效。
 */
const PARAM_PRUNE_RULES: ReadonlyArray<{ when: RegExp; drop: RegExp }> = [
  {
    // fix7：「重力不可忽略 / 不能忽略」是**肯定**语境，旧正则的第二个分支
    // 会把「不可忽略」里的「忽略」当成排除词，误删题目真正需要的 g。
    // tempered token 阻止跨越这些反转短语。
    when: /(?:不计|忽略|不考虑|略去)[^，,；;。]{0,12}重力|重力(?:(?!不可忽略|不能忽略|不可不计|不能不计)[^，,；;。]){0,8}(?:不计|忽略)/,
    drop: /重力|重力加速度|^g$|^G$/i,
  },
  {
    when: /沿?垂直于电场方向射入|垂直射入|水平射入|垂直于(?:磁场|极板)方向射入/,
    drop: /初始角|入射角|发射角|抛射角|^θ|^theta/i,
  },
  {
    when: /(?:不计|忽略|不考虑)[^，,；;。]{0,12}(?:空气阻力|摩擦力?|阻力)/,
    drop: /摩擦系数|阻力系数|空气阻力|^μ$|^f$/i,
  },
];

export interface ParamPruneResult {
  scene: unknown;
  dropped: string[];
}

export function pruneSceneParams(raw: unknown): ParamPruneResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { scene: raw, dropped: [] };
  const o = raw as Record<string, unknown>;
  // 只看题干四段文本，不含 params.label —— 否则「重力 g」会自我证明自己存在
  const text = questionTextOf(o);
  const active = PARAM_PRUNE_RULES.filter((r) => r.when.test(text));
  if (active.length === 0 || !Array.isArray(o.params)) return { scene: raw, dropped: [] };

  // 只认表达式里的真引用，不再拿整段 JSON 做 \b 文本匹配（见 collectReferencedVars）
  const referenced = new Set<string>();
  collectReferencedVars(o, referenced);
  const dropped: string[] = [];
  const kept = o.params.filter((p) => {
    if (!p || typeof p !== 'object') return true;
    const q = p as Record<string, unknown>;
    const key = asString(q.key).trim();
    const label = stripMarkup(q.label ?? key, 24) || key;
    if (!active.some((r) => r.drop.test(label) || r.drop.test(key))) return true;
    // 被读数 / 画面表达式引用就保留，宁可多一个滑块也不能让读数整条消失
    if (key && referenced.has(key)) return true;
    dropped.push(label || key);
    return false;
  });
  if (dropped.length === 0) return { scene: raw, dropped: [] };
  return { scene: { ...o, params: kept }, dropped };
}

function genericPlane(
  kind: PlaneTemplateKind,
  title: string,
  readouts: ReadoutOut[],
): Record<string, unknown> {
  if (kind === 'field') return fieldPlane(title, readouts);
  const elements: Record<string, unknown>[] = [
    { id: 'ax', kind: 'axis', at: [480, 300] },
    { id: 'p', kind: 'dot', at: ['160+560*x', '420-240*y'], label: '动点 P' },
    { id: 'seg', kind: 'line', at: [160, 420], to: ['160+560*x', '420-240*y'] },
    { id: 'cap', kind: 'text', at: [480, 70], label: stripMarkup(title, 32) },
  ];
  if (kind === 'graph') {
    elements.push({ id: 'cv', kind: 'curve', at: [480, 300], expr: 'y*sin(x*6.28)', x0: -3, x1: 3 });
  } else if (kind === 'optics') {
    elements.push({ id: 'mir', kind: 'mirror', at: [480, 300], label: '镜面' });
    elements.push({ id: 'ray', kind: 'ray', at: [160, 420], to: ['160+560*x', '420-240*y'] });
  } else if (kind === 'mechanics') {
    elements.push({ id: 'inc', kind: 'incline', at: [480, 360], label: '斜面' });
    elements.push({ id: 'blk', kind: 'block', at: ['300+360*x', '330-120*y'], label: '物块' });
    elements.push({ id: 'fa', kind: 'arrow', at: ['300+360*x', '330-120*y'], to: ['300+360*x+80', '330-120*y-80'] });
  } else {
    elements.push({ id: 'cir', kind: 'circle', at: [480, 300], r: 150 });
    elements.push({ id: 'ang', kind: 'angleMark', at: [480, 300], r: 90 });
  }
  const draggables: Record<string, unknown>[] = [
    { id: 'px', kind: 'point', param: 'x', track: [160, 420, 720, 420], label: '拖我：横向' },
    { id: 'py', kind: 'position', param: 'y', track: [480, 420, 480, 180], label: '拖我：纵向' },
  ];
  return {
    elements,
    wires: [{ points: [[160, 420], ['160+560*x', '420-240*y']], color: '#ffd166' }],
    draggables,
    readouts,
    animation: { param: 'x', from: 0.05, to: 0.95, dur: 5, mode: 'pingpong' },
  };
}

/** 提示语只承诺画布上真有的操作，不再写死「拖动黄色滑片 / 点击 S₁ S₂」 */
function circuitHint(f: CircuitFeatures, hasDraggable: boolean): string {
  const ops: string[] = [];
  if (f.rheostat) ops.push('拖动黄色滑片改变接入电阻');
  if (f.switchKeys.length) ops.push('点击开关切换通断');
  if (!hasDraggable) ops.push('在下方参数区调节题目数值');
  return `${ops.join('，')}，右侧读数实时联动；也可以点播放让它自动往复演示。`;
}

// ---------------------------------------------------------------- 主入口

/**
 * 视图纠偏。返回的新对象仍是**模型原始形态的 JSON**（未归一化），
 * 由 validateLabSceneSpec() 的 2D 分支接手，保证二次校验幂等。
 */
export function rescueSceneView(raw: unknown): RescueResult {
  const pass = (reason: string): RescueResult => ({ scene: raw, rescued: false, reason, kind: null });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return pass('不是场景对象');
  const o = raw as Record<string, unknown>;
  const plane = o.plane;
  if (o.view === '2d' || (plane && typeof plane === 'object' && !Array.isArray(plane))) {
    return pass('已经是 2D 平面场景');
  }
  if (o.drags && Array.isArray(o.drags) && o.drags.length > 0 && meaningful3DCount(o) >= 4) {
    return pass('模型给了带可拖手柄的实质 3D 场景');
  }
  const kind = classifyPlane(o);
  if (!kind) return pass('题目未命中平面图特征');

  const text = textOf(o);
  /**
   * 保守闸门：题干里顺带出现「电阻 / 动点 / 三角形」不代表这题就是平面图 ——
   * 磁场题、单摆、立体证明都可能提到这些词。只有①电路信号非常明确，或
   * ②3D 场景确实是空壳（没有实质实体），才允许本地重解释，避免毁掉正常 3D 结果。
   */
  const questionText = questionTextOf(o);
  const strongCircuit = /电路图|如图电路|电源|电动势|路端电压|滑动变阻器|电流表|电压表|开关\s*S|总电阻|串联电路|并联电路|接线柱/i.test(text);
  /**
   * Vbeta-fix6 / fix7：只有**明确的平行板偏转轨迹题**才允许绕过保守闸门。
   * fix6 初版写成 `kind === 'field'` 一律放行，把「空间匀强电场中带电小球的立体
   * 受力分析」也改成了极板图（自主排查已复现）。强信号只认装置级关键词，
   * 其余题型哪怕被归到 field，只要 3D 有实质实体就尊重模型结果。
   */
  const strongField = kind === 'field' && STRONG_FIELD_PLANE.test(questionText);
  if (!strongCircuit && !strongField && meaningful3DCount(o) >= 2) {
    return pass('3D 场景已有实质实体，尊重模型结果');
  }

  const features = kind === 'circuit' ? circuitFeatures(o, text) : null;
  const own = features
    ? circuitOwnParams(features)
    : kind === 'field' ? fieldOwnParams() : genericOwnParams();
  const fallbackKeys = [
    ...own.map((p) => p.key),
    ...(Array.isArray(o.params)
      ? o.params.map((p) => (p && typeof p === 'object' ? asString((p as Record<string, unknown>).key) : '')).filter(Boolean)
      : []),
  ];
  const readouts = collectReadouts(o, fallbackKeys);
  const exprs = readouts.map((r) => r.expr.replace(/^\s*(.+?)\s*\?.*$/s, '$1'));
  const params = collectParams(o, exprs, own);
  const planeSpec = features
    ? circuitPlane(features, params, readouts)
    : genericPlane(kind, asString(o.title) || '本题图解', readouts);

  const hasHandle = Array.isArray(planeSpec.draggables) && planeSpec.draggables.length > 0;
  const hint = features
    ? circuitHint(features, hasHandle)
    : kind === 'field'
      ? '拖动黄色手柄改变落点，两条轨迹与读数实时联动；也可以点播放让它自己动。'
      : '拖动黄色手柄移动动点，几何与读数会实时联动；也可以点播放让它自己动。';

  const scene: Record<string, unknown> = {
    version: 1,
    title: stripMarkup(o.title, 40) || '本题图解',
    subject: asString(o.subject) || 'physics',
    brief: stripMarkup(o.brief, 140),
    principle: stripMarkup(o.principle, 200),
    // 不再拼模型 hint：它常写「拖动滑片改变电阻」，而题目可能根本没有滑片
    hint,
    view: '2d',
    params,
    plane: planeSpec,
  };
  return {
    scene,
    rescued: true,
    reason: `已按题目自动改成 2D ${kind === 'circuit' ? '电路图' : kind === 'field' ? '平行板电场轨迹图' : '平面图'}（元件按题干生成）`,
    kind,
  };
}
