/**
 * slide-scan.ts —— 从 slideN.xml 里抽出「形状 → 段落 → 文本」结构。
 *
 * 为什么不上 XML 库：pptx 的 slide xml 结构稳定、只需要读 `<a:t>` 文本与
 * `<p:cNvPr>` 的 id/name，引一个 DOM 库会让主进程包体和依赖面都变大，
 * 而本仓库明确「零新增依赖」。手写扫描的代价是要自己处理实体与偏移，
 * 所以这里同时给出**带偏移**的结果（scanXmlShapes），apply 直接复用，
 * 避免出现「扫描逻辑写两遍、两边判定不一致」的经典 bug。
 */

/** 一个 `<a:t>` 文本节点在 xml 中的位置（cell 指标签内部的文本区间） */
export interface TextRunRange {
  /** 标签起点（`<` 的下标） */
  start: number;
  /** 标签结束（`>` 之后的下标） */
  end: number;
  /** 文本内容起点 */
  cellStart: number;
  /** 文本内容终点 */
  cellEnd: number;
  /** 解码后的文本 */
  text: string;
}

/** 一个 `<a:p>` 段落 */
export interface ParaRange {
  paraIndex: number;
  /** 段落标签起点 */
  start: number;
  /** 段落标签结束（`</a:p>` 之后） */
  end: number;
  /** 段落纯文本（所有 run 拼接，已解码实体） */
  text: string;
  runs: TextRunRange[];
}

/** 一个形状（`<p:cNvPr>` 到它的 `</p:txBody>`） */
export interface ShapeRange {
  shapeId: string;
  name: string;
  /** 形状在 xml 中的起点（cNvPr 处） */
  start: number;
  /** txBody 结束位置；无 txBody 时等于 start */
  end: number;
  paragraphs: ParaRange[];
}

/** 段落级扫描结果（对外，不含偏移） */
export interface ParaScan {
  paraIndex: number;
  runs: string[];
  text: string;
}

/** 形状级扫描结果（对外，不含偏移） */
export interface ShapeScan {
  shapeId: string;
  name: string;
  paragraphs: ParaScan[];
}

/** 单页扫描结果 */
export interface SlideScan {
  /** 幻灯片序号（取自文件名 slideN.xml 的 N，1 起） */
  index: number;
  shapes: ShapeScan[];
  /** 原始 xml，便于 round-trip 与调试 */
  raw?: string;
}

/**
 * 解码 XML 实体。
 *
 * 顺序很关键：必须先处理 `&amp;` 之外的命名实体，最后再处理 `&amp;`，
 * 否则 `&amp;lt;` 会被二次解码成 `<`（真实文件里 `&amp;lt;` 表示字符串 "&lt;"）。
 * 这里用一次性正则替换天然规避了顺序问题。
 */
export function decodeXmlEntities(text: string): string {
  if (text.indexOf('&') < 0) return text;
  return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    switch (body) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        // 未知实体原样保留：宁可让老师看到 "&nbsp;"，也不要静默吞字符
        return whole;
    }
  });
}

/** 转义写回 xml 时必须处理的三个字符（引号在文本节点里不需要转） */
export function escapeXmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 从属性串里取某个属性值（属性值可能用单/双引号） */
function readAttr(attrs: string, key: string): string {
  const re = new RegExp(`(?:^|\\s)${key}\\s*=\\s*("([^"]*)"|'([^']*)')`);
  const m = re.exec(attrs);
  if (!m) return '';
  return decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
}

/** 在 [from, to) 范围内找下一个能匹配 re 的位置，找不到返回 -1 */
function indexOfFrom(hay: string, needle: string, from: number, to: number): number {
  const at = hay.indexOf(needle, from);
  return at < 0 || at >= to ? -1 : at;
}

/** 扫描一个 `<p:txBody>` 区域内的段落 */
function scanParagraphs(xml: string, bodyStart: number, bodyEnd: number): ParaRange[] {
  const out: ParaRange[] = [];
  // 段开头标签：`<a:p>` 或 `<a:p 属性...>`；`<a:p/>` 表示空段落，跳过（没有文本可改）
  const openRe = /<a:p(\s[^>]*)?>/g;
  openRe.lastIndex = bodyStart;
  let paraIndex = 0;
  for (;;) {
    openRe.lastIndex = Math.max(openRe.lastIndex, bodyStart);
    const m = openRe.exec(xml);
    if (!m || m.index >= bodyEnd) break;
    const tagEnd = m.index + m[0].length;
    if (m[0].endsWith('/>')) {
      // 自闭合空段落：占一个 paraIndex，保持与 PowerPoint 的段落序号一致
      out.push({ paraIndex, start: m.index, end: tagEnd, text: '', runs: [] });
      paraIndex += 1;
      openRe.lastIndex = tagEnd;
      continue;
    }
    const closeAt = indexOfFrom(xml, '</a:p>', tagEnd, bodyEnd);
    const end = closeAt < 0 ? bodyEnd : closeAt + '</a:p>'.length;
    const runs = scanRuns(xml, tagEnd, closeAt < 0 ? bodyEnd : closeAt);
    out.push({
      paraIndex,
      start: m.index,
      end,
      text: runs.map((r) => r.text).join(''),
      runs,
    });
    paraIndex += 1;
    openRe.lastIndex = end;
  }
  return out;
}

/** 扫描段落内的 `<a:t>` 文本节点 */
function scanRuns(xml: string, from: number, to: number): TextRunRange[] {
  const runs: TextRunRange[] = [];
  const re = /<a:t(\s[^>]*)?>/g;
  re.lastIndex = from;
  for (;;) {
    re.lastIndex = Math.max(re.lastIndex, from);
    const m = re.exec(xml);
    if (!m || m.index >= to) break;
    const cellStart = m.index + m[0].length;
    if (m[0].endsWith('/>')) {
      // `<a:t/>`：空文本节点，保留占位但不参与替换
      runs.push({ start: m.index, end: cellStart, cellStart, cellEnd: cellStart, text: '' });
      re.lastIndex = cellStart;
      continue;
    }
    const closeAt = indexOfFrom(xml, '</a:t>', cellStart, to);
    if (closeAt < 0) break; // 标签没闭合：后面的内容无法可靠归属，停止而不是猜
    runs.push({
      start: m.index,
      end: closeAt + '</a:t>'.length,
      cellStart,
      cellEnd: closeAt,
      text: decodeXmlEntities(xml.slice(cellStart, closeAt)),
    });
    re.lastIndex = closeAt + '</a:t>'.length;
  }
  return runs;
}

/**
 * 扫描 xml 里所有带文本的形状，返回**带偏移**的结构。
 *
 * 归属规则：一个 `<p:txBody>` 归属于它前面最近的那个 `<p:cNvPr>`。
 * 组合形状（`<p:grpSp>`）自身没有 txBody，它的 cNvPr 会被子形状的 cNvPr 覆盖，
 * 因此子形状的文本框仍能正确归属，不会张冠李戴。
 */
export function scanXmlShapes(xml: string): ShapeRange[] {
  const cnvRe = /<p:cNvPr\b([^>]*)>/g;
  const marks: { start: number; end: number; attrs: string }[] = [];
  for (;;) {
    const m = cnvRe.exec(xml);
    if (!m) break;
    marks.push({ start: m.index, end: m.index + m[0].length, attrs: m[1] });
  }

  const shapes: ShapeRange[] = [];
  for (let i = 0; i < marks.length; i += 1) {
    const mark = marks[i];
    const nextStart = i + 1 < marks.length ? marks[i + 1].start : xml.length;

    const bodyOpen = indexOfFrom(xml, '<p:txBody', mark.end, nextStart);
    if (bodyOpen < 0) {
      /**
       * 表格（`<p:graphicFrame>`）走另一条路。
       *
       * 真实课件大量用表格排答案：「题目 | 答案」两行两列是最常见的版式。
       * 而表格单元格用的是 **`<a:txBody>`**（不是 `p:txBody`），
       * 只认 `p:txBody` 会把整张表当成「没有文本的形状」静默跳过 ——
       * 表现是老师选了份表格排版的课件，报告写「改动 0 处」。
       *
       * 这里把整个 `<a:tbl>` 当作这个形状的文本体：`scanParagraphs` 会在其中
       * 按顺序扫出所有单元格的 `<a:p>`，读与改都成立（改的还是 `<a:t>` 文本节点）。
       */
      const tblOpen = indexOfFrom(xml, '<a:tbl', mark.end, nextStart);
      if (tblOpen < 0) {
        // 没有文本框也没有表格（图片、连接线、组合容器等）：
        // 不产出 shape，避免产生「空形状」噪音
        continue;
      }
      const tblTagEnd = xml.indexOf('>', tblOpen);
      if (tblTagEnd < 0 || tblTagEnd >= nextStart) continue;
      const tblClose = indexOfFrom(xml, '</a:tbl>', tblTagEnd + 1, nextStart);
      const tblEnd = tblClose < 0 ? nextStart : tblClose;
      shapes.push({
        shapeId: readAttr(mark.attrs, 'id'),
        name: readAttr(mark.attrs, 'name'),
        start: mark.start,
        end: tblClose < 0 ? nextStart : tblClose + '</a:tbl>'.length,
        paragraphs: scanParagraphs(xml, tblTagEnd + 1, tblEnd),
      });
      continue;
    }
    const bodyTagEnd = xml.indexOf('>', bodyOpen);
    if (bodyTagEnd < 0 || bodyTagEnd >= nextStart) continue;
    const bodyClose = indexOfFrom(xml, '</p:txBody>', bodyTagEnd + 1, nextStart);
    const bodyEnd = bodyClose < 0 ? nextStart : bodyClose;

    shapes.push({
      shapeId: readAttr(mark.attrs, 'id'),
      name: readAttr(mark.attrs, 'name'),
      start: mark.start,
      end: bodyClose < 0 ? nextStart : bodyClose + '</p:txBody>'.length,
      paragraphs: scanParagraphs(xml, bodyTagEnd + 1, bodyEnd),
    });
  }
  return shapes;
}

/** 只保留对外的精简结构（丢掉偏移，降低误用概率） */
export function toShapeScan(range: ShapeRange): ShapeScan {
  return {
    shapeId: range.shapeId,
    name: range.name,
    paragraphs: range.paragraphs.map((p) => ({
      paraIndex: p.paraIndex,
      runs: p.runs.map((r) => r.text),
      text: p.text,
    })),
  };
}

/** slideN.xml 的路径正则 */
const SLIDE_PATH_RE = /^ppt\/slides\/slide(\d+)\.xml$/;

/**
 * 扫描整个包里的所有幻灯片。
 *
 * 排序必须按**数值**：字符串排序下 slide10 会排在 slide9 前面，
 * 导致报告里的「第 N 页」与老师看到的页码完全错位。
 */
export function scanSlides(files: Map<string, Buffer>): SlideScan[] {
  const pages: { index: number; path: string }[] = [];
  files.forEach((_buf, path) => {
    const m = SLIDE_PATH_RE.exec(path);
    if (m) pages.push({ index: Number.parseInt(m[1], 10), path });
  });
  pages.sort((a, b) => a.index - b.index);

  return pages.map((page) => {
    const xml = (files.get(page.path) as Buffer).toString('utf8');
    return {
      index: page.index,
      shapes: scanXmlShapes(xml).map(toShapeScan),
      raw: xml,
    };
  });
}

/** 由 slide 序号反查它在包内的路径（写回时用） */
export function slidePath(index: number): string {
  return `ppt/slides/slide${index}.xml`;
}
