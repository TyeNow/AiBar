/**
 * diagram-svg.ts（V1.8.4 理科主动模式）：图解 / 动态演示的 SVG 工具层。
 *
 * 为什么独立成一个文件，而且放在 shared/：
 *  1) 主进程（生成侧：抽取模型回复里的 SVG）与渲染进程（渲染侧：净化后可内联播放）
 *     必须用同一套「抽取 / 净化 / 判定」规则——同一份 SVG 在两端必须得到同一个结论，
 *     否则会出现「主进程认为成功，界面却白屏」这种最难查的不一致。
 *  2) 全部为纯函数：字符串进、字符串出，不依赖 Electron / Node / DOM，两侧都能安全引入。
 *  3) 模型输出不可信。这里的立场是 belt-and-braces：落盘前净化一次，渲染前再净化一次；
 *     禁止 <script> / 事件属性 / javascript: 伪协议 / 外部 <image> 引用，
 *     因为这份 SVG 会被内联进我们自己的 DOM，等价于把外部代码执行了一半。
 */
/** SVG 体积上限：超过这个量级基本是模型跑飞了，宁可报错也不要把几百 KB 塞进 IPC / DOM */
export const MAX_SVG_CHARS = 200_000;

/** 缺省画布：模型没给 viewBox / width / height 时用它，保证无论如何有一个可缩放的坐标系 */
const FALLBACK_W = 960;
const FALLBACK_H = 600;

/**
 * 危险节点（成对写法）：连内容一起整块剔除
 *
 * V1.0.0-alpha 安全审查：属性/标签分隔符原只认空白，但 HTML 里 `/` 同样合法。
 *
 * 实测结论（逐条验过，比审查报告精确）：
 * - `</script>` **确实能穿过**，是真绕过 —— 已修；
 * - `…/onload="…"` 正则不匹配，但下游重建 `<svg>` 标签时恰好丢了原属性，
 *   所以原实现实测安全 —— 靠副作用救的，不是靠设计。
 *
 * 仍然全部放宽到 `[\s/]`：让正则层自己正确，不依赖下游副作用。
 * 哪天有人改掉「重建 svg」那一步，`/onload` 会立刻变成真漏洞。
 */
const DANGEROUS_PAIR = /<[\s/]*(script|iframe|embed|object|foreignobject)\b[\s\S]*?<\/\s*\1\s*>/gi;
/** 危险节点（自闭合 / 未闭合写法） */
const DANGEROUS_SELF = /<[\s/]*(script|iframe|embed|object|foreignobject)\b[^>]*\/?>/gi;
/** 内联事件属性（onclick / onload / onbegin 等）；`/` 也是属性分隔符，必须一并覆盖 */
const EVENT_ATTR = /[\s/]on[a-zA-Z-]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
/** CSS @import：会把外部样式拖进内联 SVG */
const IMPORT_RULE = /@import[^;]*;/gi;
/** HTML 注释：既藏字符串也干扰后续正则，一律去掉 */
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
/**
 * 链接类属性的**白名单**策略（V1.0.0-alpha 安全审查加固）：
 * 只允许 `#fragment`（文档内锚点），其余一律整条删。
 *
 * 为什么改成白名单而不是继续加黑名单：审查查出黑名单漏了三类 ——
 * - HTML 实体编码的 `j&#97;vascript:`（`&#97;` = `a`，正则按字面匹配不到）；
 * - `file:///C:/…`（能读本机路径）；
 * - `data:text/html;base64,…`（data URI 里的 HTML 会被当文档解析）。
 *
 * 白名单是有限集合，不需要穷举攻击面。属性本身保留会更有兼容性，
 * 但这里宁可删整条：`<a>` 少了 href 只是不可点，图仍然画得出来。
 */
const LINK_ATTRS = /(?:xlink:href|href)\s*=\s*("[^"]*"|'[^']*')/gi;
/** 属性值里出现这些 token 一律视为不安全（含实体编码后的形态） */
const UNSAFE_LINK_VALUE = /(?:javascript|vbscript|file|data|about|blob):|&#/i;

export interface SanitizeOk {
  ok: true;
  /** 可直接内联渲染的 SVG 源码 */
  svg: string;
  /** viewBox 逻辑宽度（渲染层据此算宽高比） */
  width: number;
  /** viewBox 逻辑高度 */
  height: number;
}

export interface SanitizeFail {
  ok: false;
  /** 面向用户的中文原因（会显示在浮层的降级提示里） */
  reason: string;
}

export type SanitizeResult = SanitizeOk | SanitizeFail;

/**
 * 从一整段模型回复里截出 `<svg ...>...</svg>`。
 * 两条路都试：先看 Markdown 代码围栏（模型最常见写法），再看裸文本。
 */
export function extractSvgBlock(raw: string): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const fences = raw.match(/```[a-zA-Z]*\s*([\s\S]*?)```/g);
  if (fences) {
    for (const fence of fences) {
      // 去掉围栏首行（```svg）与末行（```）
      const inner = fence.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '');
      const hit = pickSvg(inner);
      if (hit) return hit;
    }
  }
  return pickSvg(raw);
}

/** 在一段文本里做一次 `<svg>` 到 `</svg>` 的截取；没找到或超限返回 null */
function pickSvg(text: string): string | null {
  const start = text.search(/<svg[\s>]/i);
  const end = text.toLowerCase().lastIndexOf('</svg>');
  if (start < 0 || end < 0 || end <= start) return null;
  const out = text.slice(start, end + '</svg>'.length).trim();
  if (out.length === 0 || out.length > MAX_SVG_CHARS) return null;
  return out;
}

/**
 * 净化一份候选 SVG：去 HTML 注释 / 危险节点 / 事件属性 / 伪协议 / 远程引用，
 * 并把根节点的 xmlns、width、height、viewBox 规整成「一定能缩放」的形态。
 *
 * 规整是必要的：模型经常只给 width/height 不给 viewBox（无法等比缩放），
 * 或只给 viewBox（某些容器下高度塌成 150px 默认值的老问题）；
 * 这里统一补成 `width/height/viewBox` 三者齐全且数值一致。
 */
export function sanitizeSvg(input: string): SanitizeResult {
  const trimmed = typeof input === 'string' ? input.trim() : '';
  if (trimmed === '') return { ok: false, reason: '模型没有返回任何内容' };
  const block = /^<svg[\s>]/i.test(trimmed) ? trimmed : extractSvgBlock(trimmed);
  if (!block) return { ok: false, reason: '模型没有返回可识别的 <svg> 图形' };
  if (block.length > MAX_SVG_CHARS) {
    return { ok: false, reason: `SVG 内容超过 ${MAX_SVG_CHARS} 字符，已丢弃` };
  }

  let svg = block
    .replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, '')
    .replace(/^\s*<!DOCTYPE[\s\S]*?>\s*/i, '')
    .replace(HTML_COMMENT, '');
  // 连续两次：应对 `<script><script>` 这类嵌套写法（第二次清理外层残留）
  svg = svg.replace(DANGEROUS_PAIR, '').replace(DANGEROUS_PAIR, '');
  svg = svg.replace(DANGEROUS_SELF, '');
  svg = svg.replace(EVENT_ATTR, '');
  svg = svg.replace(IMPORT_RULE, '');
  /**
   * 链接属性：**白名单**——只保留纯 `#fragment`，其余整条删。
   *
   * 黑名单挡不住的三类（审查实测穿过去的）：
   * - HTML 实体编码：`j&#97;vascript:alert(1)`
   * - 本地文件：`file:///C:/Windows/…`
   * - data URI：`data:text/html;base64,…`
   * 白名单不依赖穷举，天然覆盖它们。
   */
  svg = svg.replace(LINK_ATTRS, (whole, quoted: string) => {
    const value = quoted.slice(1, -1).trim();
    // 只允许文档内锚点（#xxx）；空值也删掉（留着没意义）
    if (value.startsWith('#') && value.length > 1) return whole;
    return '';
  });
  // 兜底：任何位置残留的伪协议 token 一并抹掉（含大小写混写）
  svg = svg.replace(/(?:javascript|vbscript):/gi, '');

  if (!/<\/svg>\s*$/i.test(svg)) return { ok: false, reason: 'SVG 缺少 </svg> 结束标签' };
  const gt = svg.indexOf('>');
  if (gt < 0) return { ok: false, reason: 'SVG 根节点不完整' };

  const originalOpen = svg.slice(0, gt);
  let open = originalOpen;
  const rest = svg.slice(gt); // 含根节点的 '>'
  if (!/^<svg\b/i.test(open)) return { ok: false, reason: 'SVG 根节点不是 <svg>' };

  // —— 画布尺寸：viewBox 优先，其次 width/height，都没有就用缺省画布 ——
  const vb = /\sviewBox\s*=\s*"([^"]*)"|\sviewBox\s*=\s*'([^']*)'/i.exec(originalOpen);
  const vbParts = vb ? (vb[1] ?? vb[2] ?? '').trim().split(/[\s,]+/).map(Number) : [];
  let w = vbParts.length === 4 && Number.isFinite(vbParts[2]) && vbParts[2] > 0 ? vbParts[2] : readNumAttr(originalOpen, 'width');
  let h = vbParts.length === 4 && Number.isFinite(vbParts[3]) && vbParts[3] > 0 ? vbParts[3] : readNumAttr(originalOpen, 'height');
  if (!w || !(w > 0)) w = FALLBACK_W;
  if (!h || !(h > 0)) h = FALLBACK_H;
  const width = Math.round(w);
  const height = Math.round(h);

  // —— 根节点重写：width/height/viewBox 去重后统一追加，保证三者齐全且数值一致 ——
  open = dropAttr(open, 'width');
  open = dropAttr(open, 'height');
  open = dropAttr(open, 'viewBox');
  if (!/\sxmlns\s*=/i.test(open)) open = open.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  open = `${open} width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"`;

  return { ok: true, svg: `${open}${rest}`, width, height };
}

/** 读取数值型属性（width/height），百分比或缺失一律视为没有 */
function readNumAttr(tag: string, name: string): number | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*["']?([0-9]+(?:\\.[0-9]+)?)["']?`, 'i').exec(tag);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/** 从标签串里摘掉某个属性（用于重写前去重） */
function dropAttr(tag: string, name: string): string {
  return tag.replace(new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+)`, 'i'), '');
}

/** 是否含 SMIL 动画标签：有则界面提供「暂停 / 继续 / 重播」 */
export function hasSvgAnimation(svg: string): boolean {
  return /<\s*(animate|animatetransform|animatemotion|set)\b/i.test(svg);
}

/**
 * 解析一个 `data-step` / `data-frame` 的步序号。
 *
 * fix22：**唯一实现**（原先有三套口径在打架）。
 *
 * 旧实现：
 *  - `svgStepValues`（源码口径）：正则只认正整数 → `data-step="1.5"` 得到 1、`"0"` 被丢掉；
 *  - `applyStepVisibility`（DOM 口径）：`Number(属性)` 不过滤 0、不四舍五入
 *    → `data-step="0"` 变成「序号 0 ≤ 当前步」，**永远可见**；
 *    → `data-step="1.5"` 是小数，与整数步号比较永远为 false，**永远点不亮**。
 *
 * 结果：模型给出的 SVG 里只要出现这两种写法，就会有一组内容「死活不出现」——
 * 老师看到某块内容永远不出来，以为程序坏了。
 *
 * 现在统一成一条规则：**步序号必须是 ≥ 1 的整数**，其余一律视为「无步号」
 * （返回 null，调用方按「不属于任何一步」处理，既不点亮也不隐藏）。
 *
 * @returns 合法步序号（≥1 的整数）；不合法时返回 null
 */
export function parseStepValue(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1) return null;
  return n;
}

/**
 * 分步演示的步骤序号集合（升序、去重）。
 * 约定：模型把每个演示步骤包进 `<g data-step="k">`，界面据此按步点亮。
 */
export function svgStepValues(svg: string): number[] {
  const found = new Set<number>();
  for (const m of svg.matchAll(/\sdata-step\s*=\s*["']?([^"'\s>]+)["']?/gi)) {
    const n = parseStepValue(m[1]);
    if (n != null) found.add(n);
  }
  return [...found].sort((a, b) => a - b);
}

/** 给标题/提示用的一句中文定性描述 */
export function describeDiagramKind(svg: string): string {
  if (hasSvgAnimation(svg)) return '动态演示';
  if (svgStepValues(svg).length > 1) return '分步演示';
  return '图解';
}
