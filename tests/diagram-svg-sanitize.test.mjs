/**
 * SVG 净化的安全回归测试。
 *
 * ## 为什么必须有这个文件
 *
 * `DiagramPanel` 用 `dangerouslySetInnerHTML` 内联模型产出的 SVG。
 * 模型输出是**不可信输入** —— 端点被换、被中间人、或模型被诱导，都能让它吐出脚本。
 * 所以 `sanitizeSvg` 是这一层唯一的安全边界。
 *
 * ## 已发生的事故（V1.0.0-alpha 审查查出）
 *
 * 原正则只把**空白**当属性/标签分隔符：`/\son[a-zA-Z-]+\s*=/`。
 * 但 HTML 里 `/` 同样是合法的属性分隔符。
 *
 * **实测结论（比审查报告更精确，我逐条验过）**：
 * - `</script>`：**确实能穿过**，是真正可利用的绕过 —— 已修。
 * - `…/onload="…"`：正则确实不匹配，但后续重建 `<svg>` 标签的步骤
 *   恰好把原属性丢了，所以**原实现下实测是安全的**（副作用救的，不是设计救的）。
 *
 * 结论：加固仍然值得做 —— 让「正则层」本身正确，不依赖下游副作用兜底。
 * 一旦哪天有人改掉重建 `<svg>` 那一步，`/onload` 就会立刻变成真漏洞。
 * 这个文件同时钉住这两类写法，防止任何一侧退化。
 *
 * 这个文件把各种已知绕过向量钉死。以后改净化规则，先跑这里。
 *
 * 运行：npm run build 后 node --test tests/diagram-svg-sanitize.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { sanitizeSvg } = require(
  path.join(here, '..', 'dist-electron', 'shared', 'diagram-svg.js'),
);

/** 断言某段 SVG 被净化后，输出里不含危险片段 */
function assertClean(svg, forbidden, label) {
  const r = sanitizeSvg(svg);
  if (r.ok === false) return; // 整段被拒也安全
  for (const f of forbidden) {
    assert.ok(
      !r.svg.toLowerCase().includes(f.toLowerCase()),
      `${label}：净化后仍含危险片段 "${f}"（输出：${r.svg.slice(0, 200)}）`,
    );
  }
}

/* ================================================================
 * 分隔符绕过（本次修的那个）
 * ================================================================ */

test('安全：`/onload=` 形式必须被剥掉（原正则不匹配，靠下游重建 svg 侥幸兜住）', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"/onload="alert(1)"><rect/></svg>',
    ['onload', 'alert(1)'],
    '自闭合斜杠分隔的 onload（正则层必须自己处理，不能依赖下游副作用）',
  );
});

test('安全：`<image .../>` 里的 `/onload` 必须被剥掉', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="x"/onload="alert(1)"/></svg>',
    ['onload', 'alert(1)'],
    'image 的 /onload',
  );
});

test('安全：`</script>` 这种斜杠形式也必须按危险节点处理', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"></script><rect/></svg>',
    ['</script', '<script'],
    '斜杠开头的 script 结束标签',
  );
});

/* ================================================================
 * 常规向量（原有能力，防回归）
 * ================================================================ */

test('安全：成对 <script> 连内容整块剔除', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect/></svg>',
    ['<script', 'alert(1)'],
    '成对 script',
  );
});

test('安全：自闭合 <script/> 被剔除', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"><script src="x.js"/><rect/></svg>',
    ['<script', 'x.js'],
    '自闭合 script',
  );
});

test('安全：<foreignObject> 被剔除（可藏 HTML）', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>x</div></foreignObject><rect/></svg>',
    ['foreignobject'],
    'foreignObject',
  );
});

test('安全：常规空白分隔的 on* 事件属性被剔除', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg" onclick="alert(1)"><rect onmouseover="alert(2)"/></svg>',
    ['onclick', 'onmouseover', 'alert('],
    '空白分隔的事件属性',
  );
});

test('安全：javascript: 伪协议被整条剔除', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><text>x</text></a></svg>',
    ['javascript:'],
    'javascript: 伪协议',
  );
});

test('安全：xlink:href 指向远程地址被剔除（防外链追踪/二次加载）', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="https://evil.example/x.png"/></svg>',
    ['evil.example'],
    'xlink 远程引用',
  );
});

test('安全：@import 被剔除（防外部样式注入）', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url("https://evil.example/a.css");</style></svg>',
    ['@import'],
    '@import',
  );
});

test('安全：HTML 注释被去掉（防用注释藏 payload）', () => {
  const r = sanitizeSvg(
    '<svg xmlns="http://www.w3.org/2000/svg"><!-- <script>alert(1)</script> --><rect/></svg>',
  );
  if (r.ok) {
    assert.ok(!r.svg.includes('<!--'), '注释应被去掉');
    assert.ok(!r.svg.includes('alert(1)'), '注释里的 payload 不该留下');
  }
});

/* ================================================================
 * 正常图形不能被误杀
 * ================================================================ */

test('可用性：正常示意图必须能渲染（不能为了安全把功能杀掉）', () => {
  const r = sanitizeSvg(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><circle cx="100" cy="100" r="40" fill="#3b82f6"/><text x="100" y="160">受力分析</text><line x1="0" y1="0" x2="400" y2="300" stroke="#000"/></svg>',
  );
  assert.equal(r.ok, true, '正常图形不该被拒');
  assert.ok(r.svg.includes('<circle'), '图形元素要保留');
  assert.ok(r.svg.includes('受力分析'), '中文文本要保留');
  assert.equal(r.width, 400);
  assert.equal(r.height, 300);
});

test('可用性：viewBox 缺失时用兜底画布（不崩）', () => {
  const r = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>');
  assert.equal(r.ok, true);
  assert.ok(r.width > 0 && r.height > 0, '应给出可用的画布尺寸');
});

test('可用性：非 SVG 输入被拒且给中文原因（不抛异常）', () => {
  for (const input of ['', '   ', 'hello', '<div>x</div>', null, undefined, 42]) {
    const r = sanitizeSvg(input);
    assert.equal(r.ok, false, `输入 ${JSON.stringify(input)} 应被拒`);
    assert.ok(typeof r.reason === 'string' && r.reason.length > 0, '要给中文原因');
  }
});

/* ================================================================
 * 链接属性白名单（V1.0.0-alpha 第二次安全审查加固）
 * ================================================================ */
/*
 * 原来的黑名单只挡 `javascript:` 字面量，漏了三类（审查实测穿过）：
 * - HTML 实体编码：`j&#97;vascript:`（`&#97;` 就是 `a`，正则按字面匹配不到）
 * - 本地文件：`file:///C:/Windows/…`
 * - data URI：`data:text/html;base64,…`（会被当文档解析）
 *
 * 改成白名单：只保留纯 `#fragment`，其余整条删。白名单不需要穷举攻击面。
 */

test('安全：HTML 实体编码的伪协议必须被删（`j&#97;vascript:`）', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="j&#97;vascript:alert(1)"><text>x</text></a></svg>',
    ['&#97;', 'javascript', 'alert(1)'],
    '实体编码伪协议',
  );
});

test('安全：file: 协议必须被删（能读本机路径）', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="file:///C:/Windows/win.ini"><text>x</text></a></svg>',
    ['file:', 'win.ini'],
    'file 协议',
  );
});

test('安全：data: URI 必须被删（里面的 HTML 会被当文档解析）', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:text/html;base64,PHNjcmlwdD4="/></svg>',
    ['data:', 'base64'],
    'data URI',
  );
});

test('安全：http 外链 href 也必须被删（防追踪与外链导航）', () => {
  assertClean(
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="https://evil.example/x"><text>x</text></a></svg>',
    ['evil.example', 'https://'],
    'http 外链',
  );
});

test('可用性：文档内锚点 #fragment 要保留（不是所有 href 都危险）', () => {
  const r = sanitizeSvg(
    '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g1"><stop offset="0" stop-color="#000"/></linearGradient></defs><rect fill="url(#g1)"/><use href="#g1"/></svg>',
  );
  assert.equal(r.ok, true, '含锚点引用的正常图形不该被拒');
  assert.ok(r.svg.includes('#g1'), '文档内锚点应保留（`url(#g1)` / `href="#g1"` 是 SVG 正常用法）');
});
