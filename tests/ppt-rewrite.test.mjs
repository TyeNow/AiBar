/**
 * ppt-rewrite 核心模块的单元测试。
 *
 * 为什么重点砸在 apply 上：改写算法只要有两处不一致（改了别的字节、动了标题），
 * 老师打不开文件或课件结构被破坏，这个功能就是负资产。所以这里最硬的一条断言是
 * 「去掉所有 <a:t> 文本后，改写前后字节完全一致」——它一次性守住了
 * 命名空间、属性顺序、空白、段落顺序这些 PowerPoint 敏感的东西。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const DIST = path.join(here, '..', 'dist-electron', 'main', 'ppt-rewrite');

const { readZip } = nodeRequire(path.join(DIST, 'zip-read.js'));
const { scanSlides, scanXmlShapes } = nodeRequire(path.join(DIST, 'slide-scan.js'));
const { scoreParagraph, isAnswer } = nodeRequire(path.join(DIST, 'answer-detect.js'));
const { planFor, isProtectedShapeName } = nodeRequire(path.join(DIST, 'rewrite-plan.js'));
const { applyRewrite } = nodeRequire(path.join(DIST, 'apply.js'));
const { review } = nodeRequire(path.join(DIST, 'review.js'));
const { verifyRoundTrip } = nodeRequire(path.join(DIST, 'verify.js'));
const { renderReport } = nodeRequire(path.join(DIST, 'report.js'));
const { runPptRewrite } = nodeRequire(path.join(DIST, 'index.js'));

const fixtureScript = nodeRequire(path.join(here, '..', 'scripts', 'make-pptx-fixture.cjs'));
const FIXTURE = path.join(here, 'fixtures', 'mini.pptx');

/* ============================================================ */
/* 测试侧的最小 zip 写入（store / deflate 两种，用于验证读取器）    */
/* ============================================================ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 造一个 zip；method 传 'deflate' 时走 method 8 */
function makeZip(entries, method = 'store') {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const useDeflate = method === 'deflate';
    const payload = useDeflate ? zlib.deflateRawSync(raw) : raw;
    const methodId = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(methodId, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(methodId, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += 30 + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

/** 定位 EOCD（测试里改标志位用） */
function findEocd(buf) {
  for (let pos = buf.length - 22; pos >= 0; pos -= 1) {
    if (buf.readUInt32LE(pos) === 0x06054b50) return pos;
  }
  return -1;
}

/* ============================================================ */
/* 夹具                                                          */
/* ============================================================ */

function ensureFixture() {
  if (!fs.existsSync(FIXTURE)) fixtureScript.writeFixture(FIXTURE);
  return fs.readFileSync(FIXTURE);
}

/**
 * 断言用：把「本轮允许发生的字节变化」全部扣掉，再比剩下的骨架。
 *
 * N12（深橙高亮）之后，「去掉所有 <a:t> 文本后字节完全一致」这条**不可能再原样成立**，
 * 因为改写必须往 run 的 a:rPr 里插入 <a:highlight>。所以这里明确扣掉四类差异，
 * 每一类都是可证明的等价变换，而不是笼统地「放松断言」：
 *
 *   ① `<a:highlight>…</a:highlight>` —— 本轮唯一允许新增/替换的元素；
 *   ② `lang="zh-CN"` 的空 rPr（`<a:rPr lang="zh-CN"/>` 与成对写法）——
 *      这是给**裸 run** 插入的最小 rPr；两侧都扣，保证对称，不会把「多插了一个 rPr」漏掉；
 *   ③ 剩下仍为空的 `<a:rPr ...></a:rPr>` → 归一成 `<a:rPr .../>`（XML 等价，
 *      属性文本仍参与比较，所以 sz/b/i/u/color 被误改依然能被抓出来）；
 *   ④ `<a:t>` 的文本内容（改写本身）。
 *
 * 注意 ② 只匹配**恰好只有 lang="zh-CN"** 的 rPr：只要属性多一个（或换了值），
 * 就落到 ③ 正常参与比较，改动不会被掩盖。
 */
function stripForDiff(xml) {
  return xml
    .replace(/<a:highlight>[\s\S]*?<\/a:highlight>/g, '')
    .replace(/<a:rPr lang="zh-CN"\s*\/>|<a:rPr lang="zh-CN"><\/a:rPr>/g, '')
    .replace(/(<a:rPr\b[^>]*?)><\/a:rPr>/g, '$1/>')
    .replace(/<a:t(?:\s[^>]*)?>[\s\S]*?<\/a:t>/g, '<a:t/>');
}

const SLIDE_HEAD = (body) =>
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
  '<p:cSld><p:spTree>' +
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  body +
  '</p:spTree></p:cSld></p:sld>';

const shape = (id, name, paragraphs) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
  '<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>' +
  paragraphs
    .map((text) => `<a:p><a:r><a:rPr lang="zh-CN"/><a:t>${text}</a:t></a:r></a:p>`)
    .join('') +
  '</p:txBody></p:sp>';

/* ============================================================ */
/* ① zip-read                                                    */
/* ============================================================ */

describe('zip-read', () => {
  test('能读 stored（method 0）条目', () => {
    const zip = makeZip([
      { name: 'ppt/slides/slide1.xml', data: '<a/>' },
      { name: 'docProps/app.xml', data: 'hello' },
    ]);
    const files = readZip(zip);
    assert.equal(files.size, 2);
    assert.equal(files.get('ppt/slides/slide1.xml').toString('utf8'), '<a/>');
    assert.equal(files.get('docProps/app.xml').toString('utf8'), 'hello');
  });

  test('能读 deflate（method 8）条目', () => {
    const body = 'x'.repeat(500) + '内容';
    const zip = makeZip([{ name: 'ppt/slides/slide1.xml', data: body }], 'deflate');
    const files = readZip(zip);
    assert.equal(files.get('ppt/slides/slide1.xml').toString('utf8'), body);
  });

  test('坏 zip 抛错而不是返回空 Map', () => {
    const junk = Buffer.from('this is definitely not a zip file, but long enough');
    assert.throws(() => readZip(junk), /zip|pptx/);
  });

  test('截断 zip 抛错', () => {
    const zip = makeZip([{ name: 'a.txt', data: 'hello world' }]);
    const truncated = zip.subarray(0, zip.length - 30);
    assert.throws(() => readZip(truncated), /zip|pptx/);
  });

  test('中央目录签名损坏时抛错', () => {
    const zip = makeZip([{ name: 'a.txt', data: 'hello' }]);
    const eocd = findEocd(zip);
    const cdOffset = zip.readUInt32LE(eocd + 16);
    const broken = Buffer.from(zip);
    broken.writeUInt32LE(0xdeadbeef, cdOffset);
    assert.throws(() => readZip(broken), /中央目录/);
  });

  test('加密条目抛错（flag bit0）', () => {
    const zip = makeZip([{ name: 'a.txt', data: 'hello' }]);
    const eocd = findEocd(zip);
    const cdOffset = zip.readUInt32LE(eocd + 16);
    const encrypted = Buffer.from(zip);
    encrypted.writeUInt16LE(encrypted.readUInt16LE(cdOffset + 8) | 0x0001, cdOffset + 8);
    assert.throws(() => readZip(encrypted), /加密/);
  });
});

/* ============================================================ */
/* ② slide-scan                                                  */
/* ============================================================ */

describe('slide-scan', () => {
  test('XML 实体正确解码（命名实体 + 数字实体）', () => {
    const xml = SLIDE_HEAD(shape(2, '文本框 1', ['A &amp; B &lt; C &gt; D &quot;E&quot; &apos;F&apos; &#65;']));
    const [s] = scanXmlShapes(xml);
    assert.equal(s.paragraphs[0].text, 'A & B < C > D "E" \'F\' A');
  });

  test('只取 <a:t> 内的文本，属性与其它标签不进结果', () => {
    const xml = SLIDE_HEAD(
      '<p:sp><p:nvSpPr><p:cNvPr id="9" name="文本框 9"/></p:nvSpPr><p:spPr/>' +
        '<p:txBody><a:bodyPr/><a:lstStyle/>' +
        '<a:p><a:r><a:rPr lang="zh-CN" descr="不该出现"/><a:t>正文</a:t></a:r></a:p>' +
        '</p:txBody></p:sp>',
    );
    const [s] = scanXmlShapes(xml);
    assert.equal(s.paragraphs[0].text, '正文');
    assert.ok(!s.paragraphs[0].text.includes('zh-CN'));
    assert.ok(!s.paragraphs[0].text.includes('不该出现'));
  });

  test('页序按数值排序：slide9 在 slide10 之前', () => {
    const files = new Map();
    const one = SLIDE_HEAD(shape(2, '文本框 1', ['九']));
    files.set('ppt/slides/slide10.xml', Buffer.from(SLIDE_HEAD(shape(2, '文本框 1', ['十']))));
    files.set('ppt/slides/slide9.xml', Buffer.from(one));
    files.set('ppt/slides/slide1.xml', Buffer.from(SLIDE_HEAD(shape(2, '文本框 1', ['一']))));
    files.set('ppt/presentation.xml', Buffer.from('<p:presentation/>'));
    const scans = scanSlides(files);
    assert.deepEqual(scans.map((s) => s.index), [1, 9, 10]);
  });

  test('shapeId 与 name 取自 p:cNvPr', () => {
    const xml = SLIDE_HEAD(shape(3, '文本框 5', ['一', '二']));
    const shapes = scanXmlShapes(xml);
    assert.equal(shapes.length, 1);
    assert.equal(shapes[0].shapeId, '3');
    assert.equal(shapes[0].name, '文本框 5');
    assert.deepEqual(shapes[0].paragraphs.map((p) => p.paraIndex), [0, 1]);
  });
});

/* ============================================================ */
/* ③ answer-detect                                               */
/* ============================================================ */

describe('answer-detect', () => {
  test('「解得 x=3」判定为答案', () => {
    assert.equal(isAnswer('解得 x=3'), true);
    assert.ok(scoreParagraph('解得 x=3').score >= 80);
  });

  test('「故答案为 B」判定为答案', () => {
    assert.equal(isAnswer('故答案为 B'), true);
  });

  test('【答案】标记判定为答案', () => {
    assert.equal(isAnswer('【答案】x₁=2，x₂=4'), true);
  });

  test('纯知识点段落不算答案', () => {
    assert.equal(isAnswer('二次函数的图像是一条抛物线。'), false);
    assert.equal(scoreParagraph('二次函数的图像是一条抛物线。').score, 0);
  });

  test('含等号的公式陈述不算答案（保护知识点）', () => {
    const r = scoreParagraph('一元二次方程的一般形式是 ax²+bx+c=0。');
    assert.ok(r.score < 60, `期望 <60，实际 ${r.score}`);
    assert.equal(isAnswer('一元二次方程的一般形式是 ax²+bx+c=0。'), false);
  });

  test('分数封顶 100 且带出命中原因', () => {
    const r = scoreParagraph('【答案】正确答案是 A，故选 A，解得 x=3');
    assert.ok(r.score <= 100);
    assert.ok(r.reasons.length >= 2);
  });

  test('整段只有一个赋值式（x=3）也算答案', () => {
    assert.equal(isAnswer('x=3'), true);
    assert.equal(scoreParagraph('x=3').score, 100);
  });

  test('英文答案标记也能识别（英语课件常用）', () => {
    assert.equal(isAnswer('Answer: B'), true);
    assert.equal(isAnswer('The graph of a quadratic function is a parabola.'), false);
  });
});

/* ============================================================ */
/* ④ rewrite-plan                                                */
/* ============================================================ */

describe('rewrite-plan', () => {
  test('不同学科给出不同的幅度/阈值', () => {
    const math = planFor('math', 9, 12);
    const physics = planFor('physics', 9, 12);
    const chinese = planFor('chinese', 9, 12);
    assert.notEqual(math.threshold, physics.threshold);
    assert.notEqual(math.level, chinese.level);
    assert.notEqual(chinese.threshold, math.threshold);
  });

  test('小学阶段整体降一档（低年级页面文字少，挖空过多反而难用）', () => {
    assert.equal(planFor('math', 3, 10).level, 'medium');
    assert.equal(planFor('math', 9, 10).level, 'deep');
  });

  test('标题 / 页码 / 占位符一律受保护', () => {
    assert.equal(isProtectedShapeName('标题 1'), true);
    assert.equal(isProtectedShapeName('SLIDE TITLE'), true);
    assert.equal(isProtectedShapeName('Slide Number Placeholder'), true);
    assert.equal(isProtectedShapeName('页码 2'), true);
    assert.equal(isProtectedShapeName('文本框 5'), false);
    assert.equal(isProtectedShapeName(''), false);
  });
});

/* ============================================================ */
/* ⑤ apply                                                       */
/* ============================================================ */

const sampleXml = () =>
  SLIDE_HEAD(
    shape(2, '标题 1', ['一元二次方程的解法']) +
      shape(3, '文本框 5', ['例题：解方程 x² - 6x + 8 = 0', '解得 x=3 或 x=5']) +
      shape(4, 'Slide Number Placeholder', ['1']),
  );

const sampleScan = () => ({ index: 1, shapes: [], raw: '' });

describe('apply', () => {
  test('去掉文本与高亮后，改写前后剩余字节完全一致', () => {
    const xml = sampleXml();
    const plan = planFor('math', 9, 2);
    const out = applyRewrite(xml, plan, sampleScan());
    assert.notEqual(out.xml, xml, '应当确实发生了改写');
    assert.equal(stripForDiff(out.xml), stripForDiff(xml));
  });

  test('标题形状的文本不被改动', () => {
    const xml = sampleXml();
    const out = applyRewrite(xml, planFor('math', 9, 2), sampleScan());
    assert.ok(out.xml.includes('<a:t>一元二次方程的解法</a:t>'));
    assert.ok(!out.changes.some((c) => c.shapeName === '标题 1'));
  });

  test('改动记录包含页/形状/段落/前后文/原因', () => {
    const out = applyRewrite(sampleXml(), planFor('math', 9, 2), { index: 7, shapes: [], raw: '' });
    assert.equal(out.changes.length, 1);
    const c = out.changes[0];
    assert.equal(c.slide, 7);
    assert.equal(c.shapeId, '3');
    assert.equal(c.shapeName, '文本框 5');
    assert.equal(c.paraIndex, 1);
    assert.equal(c.before, '解得 x=3 或 x=5');
    assert.equal(c.after, '（留白：由学生完成）');
    assert.ok(c.reason.length > 0);
  });

  test('不同幅度写回不同文案（light 更温和）', () => {
    const xml = sampleXml();
    const light = applyRewrite(xml, planFor('chinese', 9, 2), sampleScan());
    const deep = applyRewrite(xml, planFor('math', 9, 2), sampleScan());
    assert.equal(light.changes[0].after, '（此处请学生补充）');
    assert.equal(deep.changes[0].after, '（留白：由学生完成）');
    assert.ok(light.xml.includes('此处请学生补充'));
  });

  test('段落有多个 run 时，文案只放第一个 run（避免重复）', () => {
    const xml = SLIDE_HEAD(
      '<p:sp><p:nvSpPr><p:cNvPr id="5" name="文本框 5"/></p:nvSpPr><p:spPr/>' +
        '<p:txBody><a:bodyPr/><a:lstStyle/>' +
        '<a:p><a:r><a:t>解得 </a:t></a:r><a:r><a:t>x=3</a:t></a:r></a:p>' +
        '</p:txBody></p:sp>',
    );
    const out = applyRewrite(xml, planFor('math', 9, 1), sampleScan());
    assert.equal(out.changes.length, 1);
    const [s] = scanXmlShapes(out.xml);
    assert.equal(s.paragraphs[0].text, '（留白：由学生完成）');
  });
});

/* ============================================================ */
/* ⑥ review                                                      */
/* ============================================================ */

const para = (paraIndex, text) => ({ paraIndex, runs: [text], text });
const oneSlide = (texts) => [{ index: 1, shapes: [{ shapeId: '3', name: '文本框 5', paragraphs: texts.map((t, i) => para(i, t)) }] }];

describe('review', () => {
  test('正常改写后 pass=true', () => {
    const plan = planFor('math', 9, 2);
    const original = oneSlide(['知识点：抛物线开口向上', '解得 x=3']);
    const rewritten = oneSlide(['知识点：抛物线开口向上', '（留白：由学生完成）']);
    assert.deepEqual(review(original, rewritten, plan), { pass: true, issues: [] });
  });

  test('答案残留 → pass=false', () => {
    const plan = planFor('math', 9, 2);
    const original = oneSlide(['知识点：抛物线开口向上', '解得 x=3']);
    const rewritten = oneSlide(['知识点：抛物线开口向上', '解得 x=3']);
    const r = review(original, rewritten, plan);
    assert.equal(r.pass, false);
    assert.ok(r.issues.some((i) => i.kind === 'answer-residue'));
  });

  test('知识点被删空 → knowledge-lost', () => {
    const plan = planFor('math', 9, 2);
    const original = oneSlide(['知识点：抛物线开口向上']);
    const rewritten = oneSlide(['']);
    const r = review(original, rewritten, plan);
    assert.equal(r.pass, false);
    assert.ok(r.issues.some((i) => i.kind === 'knowledge-lost'));
  });

  test('文本超长 / 改成空串 → layout-risk', () => {
    const plan = planFor('math', 9, 2);
    const long = 'A'.repeat(plan.maxCharsPerShape + 10);
    const original = oneSlide(['知识点：抛物线开口向上']);
    const rewritten = oneSlide([long]);
    const r = review(original, rewritten, plan);
    assert.equal(r.pass, false);
    assert.ok(r.issues.some((i) => i.kind === 'layout-risk'));
  });
});

/* ============================================================ */
/* ⑦ verify                                                      */
/* ============================================================ */

describe('verify', () => {
  test('结构完好且无答案残留 → ok=true', () => {
    const files = new Map();
    files.set('ppt/slides/slide1.xml', Buffer.from(SLIDE_HEAD(shape(3, '文本框 5', ['知识点']))));
    const buf = makeZip([...files].map(([name, data]) => ({ name, data })));
    const before = scanSlides(files);
    assert.deepEqual(verifyRoundTrip(before, buf), { ok: true, issues: [] });
  });

  test('页数变少 → ok=false', () => {
    const two = new Map();
    two.set('ppt/slides/slide1.xml', Buffer.from(SLIDE_HEAD(shape(2, '文本框 1', ['一']))));
    two.set('ppt/slides/slide2.xml', Buffer.from(SLIDE_HEAD(shape(2, '文本框 1', ['二']))));
    const before = scanSlides(two);
    const one = makeZip([{ name: 'ppt/slides/slide1.xml', data: two.get('ppt/slides/slide1.xml') }]);
    const r = verifyRoundTrip(before, one);
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => i.detail.includes('页数')));
  });
});

/* ============================================================ */
/* ⑧ report                                                      */
/* ============================================================ */

describe('report', () => {
  test('改动行包含 slide / shape / 原文 / 改后 / 原因，并带合计', () => {
    const changes = [
      {
        slide: 3,
        shapeId: '12',
        shapeName: '文本框 5',
        paraIndex: 1,
        before: '解得 x=3',
        after: '（留白：由学生完成）',
        reason: '含「解得/求得」等求解完成措辞',
      },
    ];
    const md = renderReport(changes, [], 'math');
    assert.ok(md.includes('slide 3 · shape 12「文本框 5」'));
    assert.ok(md.includes('解得 x=3'));
    assert.ok(md.includes('（留白：由学生完成）'));
    assert.ok(md.includes('共改动 1 处，审查问题 0 条'));
  });

  test('审查问题进入报告', () => {
    const md = renderReport([], [{ kind: 'answer-residue', slide: 2, detail: '仍有答案' }], 'chinese');
    assert.ok(md.includes('答案残留'));
    assert.ok(md.includes('共改动 0 处，审查问题 1 条'));
  });
});

/* ============================================================ */
/* ⑨ 端到端                                                      */
/* ============================================================ */

describe('runPptRewrite', () => {
  test('夹具端到端：ok=true，回读无答案，页数仍为 2', () => {
    const buf = ensureFixture();
    const result = runPptRewrite({ buf, subject: 'math', grade: 9 });
    assert.equal(result.ok, true, result.report);
    assert.ok(result.outBuf && result.outBuf.length > 0);
    assert.ok(result.changes.length >= 1);

    const files = readZip(result.outBuf);
    const scans = scanSlides(files);
    assert.equal(scans.length, 2);
    for (const slide of scans) {
      for (const s of slide.shapes) {
        for (const p of s.paragraphs) {
          assert.equal(isAnswer(p.text), false, `仍有答案：${p.text}`);
        }
      }
    }
    // 标题没被动
    assert.ok(files.get('ppt/slides/slide1.xml').toString('utf8').includes('一元二次方程的解法'));
    // 非 slide 部件原样保留
    assert.ok(files.has('[Content_Types].xml'));
    assert.ok(files.has('ppt/presentation.xml'));
  });

  test('坏输入不抛异常，返回 ok=false 与可读原因', () => {
    const result = runPptRewrite({ buf: Buffer.from('nope'), subject: 'math', grade: 9 });
    assert.equal(result.ok, false);
    assert.equal(result.changes.length, 0);
    assert.ok(result.issues.length >= 1);
    assert.ok(result.report.includes('审查问题'));
  });

  test('报告前几行是标题与改动明细', () => {
    const result = runPptRewrite({ buf: ensureFixture(), subject: 'math', grade: 9 });
    const lines = result.report.split('\n');
    assert.equal(lines[0], '# PPT 改写报告（数学）');
    assert.ok(result.report.includes('## 改动明细'));
  });
});

// ---------------- 表格（真实课件最常见版式） ----------------

const { writeTableFixture, TABLE_FIXTURE_PATH } = nodeRequire(path.join(here, '..', 'scripts', 'make-pptx-fixture.cjs'));

function tableBuf() {
  if (!fs.existsSync(TABLE_FIXTURE_PATH)) writeTableFixture();
  return fs.readFileSync(TABLE_FIXTURE_PATH);
}

test('表格：单元格文本能被扫到（<a:txBody> 也算形状的文本体）', () => {
  const files = readZip(tableBuf());
  const slides = scanSlides(files);
  assert.equal(slides.length, 1);
  assert.equal(slides[0].shapes.length, 1, '整张表应被视为一个形状，而不是 0 个');
  const texts = slides[0].shapes[0].paragraphs.map((p) => p.text);
  assert.deepEqual(texts, ['题目：2x+1=7', '答案：x=3']);
});

test('表格：只有含答案的那个单元格被改，题干原样保留', () => {
  const r = runPptRewrite({ buf: tableBuf(), subject: 'math', grade: 8 });
  assert.equal(r.ok, true);
  assert.equal(r.changes.length, 1, `只该改答案那一行，实际 ${r.changes.length} 处`);
  assert.equal(r.changes[0].before, '答案：x=3');
  assert.ok(r.changes[0].after.includes('学生'), '改写后应是引导提示而不是答案');
});

test('表格：改写后表格结构完好（a:tbl / a:tr / a:tc 数量不变）', () => {
  const r = runPptRewrite({ buf: tableBuf(), subject: 'math', grade: 8 });
  // 必须解包后再比：夹具是 store 模式（明文），而输出 zip 会用 deflate 压缩，
  // 直接在字节上正则匹配只会得到 0 个匹配（这条断言第一版就是这么假红的）。
  const beforeXml = readZip(tableBuf()).get('ppt/slides/slide1.xml').toString('utf8');
  const afterXml = readZip(Buffer.from(r.outBuf)).get('ppt/slides/slide1.xml').toString('utf8');
  const count = (s, tag) => (s.match(new RegExp(`<${tag}[\\s>]`, 'g')) || []).length;
  for (const tag of ['a:tbl', 'a:tr', 'a:tc', 'a:txBody']) {
    assert.equal(count(afterXml, tag), count(beforeXml, tag), `<${tag}> 数量必须不变`);
    assert.ok(count(afterXml, tag) > 0, `<${tag}> 在输出里不该消失`);
  }
  // 去掉所有 <a:t> 文本节点（与 N12 允许新增的高亮）后，其余字节必须逐字一致
  assert.equal(
    stripForDiff(afterXml),
    stripForDiff(beforeXml),
    '除文本节点与高亮外，表格 XML 必须原样保留',
  );
});
