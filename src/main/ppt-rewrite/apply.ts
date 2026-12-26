/**
 * apply.ts —— 在 slide xml 上就地替换答案段落的文本。
 *
 * 核心约束：**除 `<a:t>` 的文本内容（以及本轮新增的 `<a:highlight>`）外，一个字节都不能变**。
 * pptx 对 xml 相当敏感（命名空间顺序、`<p:sp>` 之间的空白、PowerPoint 自己
 * 写进去的扩展属性都可能被它二次解释），用「解析成对象树再序列化」的做法
 * 很容易丢掉这些细节、导致文件能打开但版式全乱。
 *
 * 所以这里走最朴素的路线：扫描出每个 `<a:t>…</a:t>` 的文本区间，
 * 按区间**倒序** splice 回去（倒序保证前面的偏移不会失效）。
 * 段落里有多个 run 时，把文案放进第一个 run、其余 run 清空——
 * 否则同一句话会在页面上重复出现 N 次。
 *
 * ## N12：深橙高光
 *
 * 「不清楚是否改了 PPT」是老师最常见的反馈，所以被改动的字符要在页面上**看得见**。
 * 做法是只给**被改字符所在的那个 run** 的 `<a:rPr>` 加
 * `<a:highlight><a:srgbClr val="D2691E"/></a:highlight>`，绝不整段/整形状着色，
 * 也绝不动 `sz / b / i / u / 颜色 / 字体` —— 改排版会让老师的课件「看着变了」。
 *
 * 由此产生的唯一结构性副作用（也是 round-trip 审计里必须扣掉的部分）：
 *   1. 原本 `<a:rPr .../>` 自闭合的 run，加上子元素后必然变成 `<a:rPr ...>…</a:rPr>`；
 *   2. 原本**没有** `<a:rPr>` 的裸 run（表格单元格里极常见），需要插入一个
 *      `<a:rPr lang="zh-CN">`，且它必须是 `<a:r>` 的第一个子元素。
 * 审计断言（tests/ppt-rewrite.test.mjs / tests/ppt-v3.test.mjs）会显式地把这两类差异
 * 与 highlight 一起扣掉，而不是笼统地「放松」比较。
 */
import { scoreParagraph } from './answer-detect';
import { placeholderFor, isProtectedShapeName, effectiveThreshold, type RewritePlan } from './rewrite-plan';
import { scanXmlShapes, escapeXmlText, type SlideScan, type ShapeRange, type TextRunRange } from './slide-scan';

/** 高亮色：深橙（D2691E，chocolate）。刻意不取纯红——红色在课件里常表示「重点」，会误导 */
export const HIGHLIGHT_COLOR = 'D2691E';

/** 一段高亮标记（DrawingML，`a:highlight` 内必须是颜色容器） */
const HIGHLIGHT_XML = `<a:highlight><a:srgbClr val="${HIGHLIGHT_COLOR}"/></a:highlight>`;

/** 一处改动（报告与回滚都依赖它） */
export interface Change {
  /** 第几页（1 起，来自 slideN.xml 的 N） */
  slide: number;
  shapeId: string;
  shapeName: string;
  paraIndex: number;
  /** 改写前整段文本 */
  before: string;
  /** 改写后整段文本 */
  after: string;
  /** 命中原因（来自 answer-detect 的特征） */
  reason: string;
  /** 这次改动是否在页面上加了深橙高亮 */
  highlight: boolean;
  /** 原 run 本来就带高亮时，记下原色值（撤销时用来还原，别把老师自己的高亮弄丢） */
  originalHighlight?: string;
}

/** 没改的原因（回执里要给老师一个「为什么这几页没动」的交代） */
export type SkipReason = 'no-answer-shape' | 'image-text' | 'smartart' | 'chart' | 'unsupported';

/** 一处「看过了但没改」的记录 */
export interface SkippedItem {
  slide: number;
  /** 定位不到具体形状时为空串（例如整页没有答案） */
  shapeId: string;
  shapeName: string;
  reason: SkipReason;
}

/** applyRewrite 的可选项 */
export interface ApplyOptions {
  /** 是否给被改动的 run 加深橙高亮；默认 true（设置项里关掉时传 false） */
  highlight?: boolean;
}

/** 一处待写入的 xml 变更：把 [start,end) 换成 text（start===end 即插入） */
interface XmlEdit {
  start: number;
  end: number;
  text: string;
}

/** 一次 run 级替换的计划 */
interface RunReplacement {
  edits: XmlEdit[];
  /** 命中时拆成了几段 run（1 表示整段替换） */
  runs: number;
  /** 实际写入的高亮色（没有则为 undefined） */
  highlighted?: string;
  /** 原 run 已有的高亮色 */
  originalHighlight?: string;
}

/* ============================================================ */
/* xml 定位小工具                                                */
/* ============================================================ */

/** `<a:r>` 在 xml 中的边界（`<a:t>` 的外层容器） */
interface RunElement {
  /** `<a:r>` 的 `<` 下标 */
  open: number;
  /** `<a:r>` 的 `>` 之后 */
  openEnd: number;
  /** `</a:r>` 的 `<` 下标 */
  close: number;
  /** `</a:r>` 之后 */
  closeEnd: number;
}

/** `<a:rPr>` 在 xml 中的边界 */
interface RPrElement {
  start: number;
  end: number;
  selfClosing: boolean;
}

/**
 * 由 `<a:t>` 的位置反查它所属的 `<a:r>`。
 *
 * 为什么不用「第 n 个 a:t 属于第 n 个 a:r」：段落里完全可能有 `<a:br/>`
 * 或空的 `<a:r><a:t/></a:r>`，靠序号配对迟早错位一位。
 * 这里从 `<a:t>` 往前找最近的 `<a:r>` / `<a:r …>` 开标签，并要求两者之间
 * 没有 `</a:r>` —— 有就说明那不是它的外层（说明向前跨段了）。
 */
function findRunElement(xml: string, run: TextRunRange): RunElement | null {
  const tStart = run.start;
  const open = Math.max(xml.lastIndexOf('<a:r>', tStart), xml.lastIndexOf('<a:r ', tStart));
  if (open < 0) return null;
  const gt = xml.indexOf('>', open);
  if (gt < 0 || gt + 1 > tStart) return null;
  const openEnd = gt + 1;
  if (xml.slice(openEnd, tStart).includes('</a:r>')) return null;
  const close = xml.indexOf('</a:r>', run.end);
  if (close < 0) return null;
  return { open, openEnd, close, closeEnd: close + '</a:r>'.length };
}

/** 在 `<a:r>` 内部找 rPr（必须落在 `<a:t>` 之前） */
function findRPr(xml: string, el: RunElement, run: TextRunRange): RPrElement | null {
  const start = xml.indexOf('<a:rPr', el.openEnd);
  if (start < 0 || start >= run.start) return null;
  const gt = xml.indexOf('>', start);
  if (gt < 0 || gt >= run.start) return null;
  if (xml[gt - 1] === '/') return { start, end: gt + 1, selfClosing: true };
  const close = xml.indexOf('</a:rPr>', gt + 1);
  if (close < 0) return null;
  return { start, end: close + '</a:rPr>'.length, selfClosing: false };
}

/**
 * `<a:highlight>` 在 `a:rPr` 里的合法位置。
 *
 * DrawingML（CT_TextCharacterProperties）的子元素是有顺序的：
 * ln → fill（solidFill 等）→ effectLst → **highlight** → uLn/uFill → latin → ea → cs → sym → hlink* → rtl → extLst。
 * 所以高亮必须插在「第一个属于 highlight 之后的元素」之前；一个都没有就放到 `</a:rPr>` 前。
 * 顺序错了 PowerPoint 会报「内容有问题」，比不加高亮严重得多。
 */
function highlightSlot(inner: string): number {
  const re = /<a:(?:uLnTx|uLn|uFillTx|uFill|latin|ea|cs|sym|hlinkClick|hlinkMouseOver|rtl|extLst)[\s/>]/;
  const m = re.exec(inner);
  return m ? m.index : inner.length;
}

/** 读一个 rPr 片段里已有的高亮色（撤销/回执要用） */
function readHighlight(rPrXml: string): string | undefined {
  const m = /<a:highlight>([\s\S]*?)<\/a:highlight>/.exec(rPrXml);
  if (!m) return undefined;
  const srgb = /<a:srgbClr\s+val="([^"]+)"/.exec(m[1]);
  if (srgb) return srgb[1];
  const scheme = /<a:schemeClr\s+val="([^"]+)"/.exec(m[1]);
  if (scheme) return `scheme:${scheme[1]}`;
  const plain = m[1].replace(/<[^>]*>/g, '').trim();
  return plain || 'unknown';
}

/**
 * 给一个 rPr 片段叠加深橙高亮，返回新片段（纯字符串操作，不需要偏移）。
 *
 * 三种输入都要能处理：空（裸 run）、自闭合、已成对，以及「本来就带高亮」（替换成深橙）。
 * 除了高亮本身，**其余属性/子元素一个字都不动**。
 */
function withHighlight(rPrXml: string): string {
  if (!rPrXml) return `<a:rPr lang="zh-CN">${HIGHLIGHT_XML}</a:rPr>`;

  const exist = /<a:highlight>[\s\S]*?<\/a:highlight>/.exec(rPrXml);
  if (exist) {
    return rPrXml.slice(0, exist.index) + HIGHLIGHT_XML + rPrXml.slice(exist.index + exist[0].length);
  }

  if (/\/>$/.test(rPrXml)) {
    const head = rPrXml.slice(0, -2).replace(/\s+$/, '');
    return `${head}>${HIGHLIGHT_XML}</a:rPr>`;
  }

  const closeTag = '</a:rPr>';
  if (!rPrXml.endsWith(closeTag)) return rPrXml; // 结构异常：宁可不加高亮，也不拼出坏 xml
  const openEnd = rPrXml.indexOf('>') + 1;
  const inner = rPrXml.slice(openEnd, rPrXml.length - closeTag.length);
  const at = highlightSlot(inner);
  return rPrXml.slice(0, openEnd) + inner.slice(0, at) + HIGHLIGHT_XML + inner.slice(at) + closeTag;
}

/* ============================================================ */
/* run 级替换计划                                                */
/* ============================================================ */

/**
 * 计算「把一个 run 里 [from,to) 这段字符换成 replacement」需要的 xml 编辑。
 *
 * 整段替换（最常见）只改 `<a:t>` 的内容 + 给这个 run 加高亮；
 * 只替换中间一段时必须**拆 run**：保留段 / 改动段 / 保留段，
 * 保留段原样复制 rPr（老师原来的字号颜色不能变），只有改动段叠高亮。
 *
 * @param from 相对 run.text 的起始字符下标（含）
 * @param to 相对 run.text 的结束字符下标（不含）
 * @param replacement 新文本（未转义）
 */
function planRunReplacement(
  xml: string,
  run: TextRunRange,
  from: number,
  to: number,
  replacement: string,
  highlight: boolean,
): RunReplacement {
  const text = run.text;
  const el = findRunElement(xml, run);
  const rPrEl = el ? findRPr(xml, el, run) : null;
  const rPrRaw = el && rPrEl ? xml.slice(rPrEl.start, rPrEl.end) : '';
  const originalHighlight = readHighlight(rPrRaw);

  // —— 整段替换：只动 <a:t> 内容，结构不变（差量最小） ——
  if (from <= 0 && to >= text.length) {
    const edits: XmlEdit[] = [{ start: run.cellStart, end: run.cellEnd, text: escapeXmlText(replacement) }];
    // el 为 null 说明这个 <a:t> 不在 <a:r> 里（常见于页码域的 <a:fld>）。
    // 这种容器的子元素顺序是 rPr → pPr → t，硬插 rPr 有把 xml 写坏的风险，
    // 所以只改文本、不加高亮：宁可少一个视觉标记，也不能让文件打不开。
    let highlighted: string | undefined;
    if (highlight && el) {
      highlighted = HIGHLIGHT_COLOR;
      if (rPrEl) edits.push({ start: rPrEl.start, end: rPrEl.end, text: withHighlight(rPrRaw) });
      // 裸 run：a:rPr 必须是 <a:r> 的第一个子元素，所以紧跟在 <a:r> 之后插入。
      // （不是插在 <a:t> 前 —— run 里若还有 <a:br/>，那样会排到 br 后面，顺序就错了）
      else edits.push({ start: el.openEnd, end: el.openEnd, text: withHighlight('') });
    }
    return { edits, runs: 1, highlighted, originalHighlight };
  }

  const head = text.slice(0, from);
  const tail = text.slice(to);

  // 无法安全拆分（run 里还有 a:br 之类别的子元素）时退化：整段文本替换，
  // 高亮落在整段上。宁可高亮范围大一点，也不能丢字。
  const betweenOpen = xml.slice(rPrEl ? rPrEl.end : el ? el.openEnd : run.start, run.start);
  const betweenClose = el ? xml.slice(run.end, el.close) : '';
  const canSplit = el !== null && !betweenOpen.trim() && !betweenClose.trim();

  if (!canSplit) {
    const edits: XmlEdit[] = [
      { start: run.cellStart, end: run.cellEnd, text: escapeXmlText(head + replacement + tail) },
    ];
    let highlighted: string | undefined;
    if (highlight && el) {
      highlighted = HIGHLIGHT_COLOR;
      if (rPrEl) edits.push({ start: rPrEl.start, end: rPrEl.end, text: withHighlight(rPrRaw) });
      else edits.push({ start: el.openEnd, end: el.openEnd, text: withHighlight('') });
    }
    return { edits, runs: 1, highlighted, originalHighlight };
  }

  const parts: { text: string; rPr: string }[] = [];
  if (head) parts.push({ text: head, rPr: rPrRaw });
  parts.push({ text: replacement, rPr: highlight ? withHighlight(rPrRaw) : rPrRaw });
  if (tail) parts.push({ text: tail, rPr: rPrRaw });

  const rebuilt = parts
    .map((p) => `<a:r>${p.rPr}<a:t>${escapeXmlText(p.text)}</a:t></a:r>`)
    .join('');

  return {
    edits: [{ start: el.open, end: el.closeEnd, text: rebuilt }],
    runs: parts.length,
    highlighted: highlight ? HIGHLIGHT_COLOR : undefined,
    originalHighlight,
  };
}

/**
 * 直接导出的小工具：在**单个 run 内**做局部字符替换（会拆 run 并加高亮）。
 *
 * 为什么单独暴露：当前流水线是「整段换成提示语」，但「只挖掉答案那一小段、
 * 保留题面」是下一步要做的更精细的改法。把它做成可测的纯函数，
 * 免得到时候又要在 applyRewrite 里塞第二套偏移拼接逻辑。
 *
 * @returns 新 xml 与拆出的 run 段数
 */
export function replaceRunSpan(
  xml: string,
  run: TextRunRange,
  from: number,
  to: number,
  replacement: string,
  opts: ApplyOptions = {},
): { xml: string; runs: number } {
  const plan = planRunReplacement(xml, run, from, to, replacement, opts.highlight !== false);
  const edits = [...plan.edits].sort((a, b) => b.start - a.start);
  let out = xml;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return { xml: out, runs: plan.runs };
}

/* ============================================================ */
/* 跳过原因                                                      */
/* ============================================================ */

/** 从一段属性串里取 id / name（只用于给老师看，取不到就空串） */
function pickAttr(attrs: string, key: string): string {
  const m = new RegExp(`(?:^|\\s)${key}\\s*=\\s*"([^"]*)"`).exec(attrs);
  return m ? m[1] : '';
}

/** 图片形状：整张图就是题目/答案（截图型课件），文字改不了，只能如实告知 */
function scanPictureShapes(xml: string): { shapeId: string; name: string }[] {
  const out: { shapeId: string; name: string }[] = [];
  const re = /<p:pic\b[\s\S]*?<\/p:pic>/g;
  for (;;) {
    const m = re.exec(xml);
    if (!m) break;
    if (/<a:t[\s/>]/.test(m[0])) continue; // 图片里带文本节点（极少见）就不算纯图
    const cnv = /<p:cNvPr\b([^>]*)>/.exec(m[0]);
    const attrs = cnv ? cnv[1] : '';
    out.push({ shapeId: pickAttr(attrs, 'id'), name: pickAttr(attrs, 'name') });
  }
  return out;
}

/** 形状里一个 `<a:t>` 都没有：不是「纯图」就是空占位，一律算改不动 */
function hasAnyRun(shape: ShapeRange): boolean {
  return shape.paragraphs.some((p) => p.runs.length > 0);
}

/* ============================================================ */
/* 主流程                                                        */
/* ============================================================ */

/** applyRewrite 的结果 */
export interface ApplyResult {
  xml: string;
  changes: Change[];
  /** 看过了但没改的地方（回执里要能解释「为什么这几页没动」） */
  skipped: SkippedItem[];
}

/**
 * 按策略改写一页 xml。
 *
 * @param xml 原始 slide xml
 * @param plan 改写策略
 * @param scan 这一页的扫描结果（提供 slide 序号；结构以 xml 现场扫描为准）
 * @param opts 可选项（highlight 默认开）
 * @returns 新 xml、改动清单与跳过清单
 */
export function applyRewrite(
  xml: string,
  plan: RewritePlan,
  scan: SlideScan,
  opts: ApplyOptions = {},
): ApplyResult {
  const highlight = opts.highlight !== false;
  const shapes = scanXmlShapes(xml);
  const placeholder = placeholderFor(plan.level);
  const threshold = effectiveThreshold(plan);
  const edits: XmlEdit[] = [];
  const changes: Change[] = [];
  const skipped: SkippedItem[] = [];
  const skippedShapeIds = new Set<string>();

  const noteSkip = (item: SkippedItem): void => {
    if (item.shapeId) {
      if (skippedShapeIds.has(item.shapeId)) return;
      skippedShapeIds.add(item.shapeId);
    }
    skipped.push(item);
  };

  for (const shape of shapes) {
    // 标题/页码/占位符是版式骨架：改它们不是「改写」，是「弄坏课件」
    if (isProtectedShapeName(shape.name)) continue;

    if (!hasAnyRun(shape)) {
      noteSkip({ slide: scan.index, shapeId: shape.shapeId, shapeName: shape.name, reason: 'image-text' });
      continue;
    }

    for (const para of shape.paragraphs) {
      if (!para.text.trim()) continue;
      if (para.runs.length === 0) continue;

      const scored = scoreParagraph(para.text);
      if (scored.score < threshold) continue;
      if (para.text === placeholder) continue;

      // 文案只放第一个 run：同一句话放进每个 run 会在页面上重复 N 次
      const first = para.runs[0];
      const applied = planRunReplacement(xml, first, 0, first.text.length, placeholder, highlight);
      edits.push(...applied.edits);

      // 其余 run 清空（它们同样是「被改动的字符」，但已无字符可高亮）
      for (let i = 1; i < para.runs.length; i += 1) {
        edits.push({ start: para.runs[i].cellStart, end: para.runs[i].cellEnd, text: '' });
      }

      const change: Change = {
        slide: scan.index,
        shapeId: shape.shapeId,
        shapeName: shape.name,
        paraIndex: para.paraIndex,
        before: para.text,
        after: placeholder,
        reason: scored.reasons.length > 0 ? scored.reasons.join('、') : '综合特征命中',
        highlight: applied.highlighted !== undefined,
      };
      if (applied.originalHighlight) change.originalHighlight = applied.originalHighlight;
      changes.push(change);
    }
  }

  // 纯图片形状：连 p:txBody 都没有，scanXmlShapes 根本不会产出它，需要单独扫
  for (const pic of scanPictureShapes(xml)) {
    noteSkip({ slide: scan.index, shapeId: pic.shapeId, shapeName: pic.name, reason: 'image-text' });
  }

  // 整页没命中答案：每页只记一条，避免几十个形状刷屏
  if (changes.length === 0) {
    skipped.push({ slide: scan.index, shapeId: '', shapeName: '', reason: 'no-answer-shape' });
  }

  if (edits.length === 0) return { xml, changes, skipped };

  // 倒序拼接：从右往左替换，左侧偏移不受影响
  const ordered = edits.slice().sort((a, b) => b.start - a.start);
  let out = xml;
  for (const edit of ordered) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return { xml: out, changes, skipped };
}
