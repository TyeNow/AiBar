/**
 * ppt-v3 的三项增强（N12 深橙高亮 / N11 改写回执 / N11 希沃探测）。
 *
 * 这里最硬的一条依然是「结构不变式」：去掉**本轮唯一允许新增的字节**
 * （`<a:highlight>`、给裸 run 补的最小 rPr、自闭合↔成对这对等价写法）之后，
 * 改写前后的 xml 必须逐字节一致。放松的地方一条条写在 stripForDiff 的注释里，
 * 而不是笼统地「把断言改宽」。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const DIST = path.join(here, '..', 'dist-electron', 'main', 'ppt-rewrite');

const { applyRewrite, replaceRunSpan, HIGHLIGHT_COLOR } = nodeRequire(path.join(DIST, 'apply.js'));
const { planFor } = nodeRequire(path.join(DIST, 'rewrite-plan.js'));
const { scanXmlShapes } = nodeRequire(path.join(DIST, 'slide-scan.js'));
const { readZip } = nodeRequire(path.join(DIST, 'zip-read.js'));
const { runPptRewrite } = nodeRequire(path.join(DIST, 'index.js'));
const { buildReceipt, summarizeReceipt, receiptToMarkdown } = nodeRequire(path.join(DIST, 'receipt.js'));
const { probeSeewo, SUPPORT_MATRIX, renderSupportMatrix } = nodeRequire(
  path.join(DIST, 'seewo-probe.js'),
);
const { zipStore, buildFixture } = nodeRequire(path.join(here, '..', 'scripts', 'make-pptx-fixture.cjs'));

/* ============================================================ */
/* 夹具                                                          */
/* ============================================================ */

const SLIDE_HEAD = (body) =>
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
  '<p:cSld><p:spTree>' +
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  body +
  '</p:spTree></p:cSld></p:sld>';

/** 一个形状；rPr 可传空串表示裸 run */
const shapeWith = (id, name, runs, rPr = '<a:rPr lang="zh-CN"/>') =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
  '<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>' +
  `<a:p>${runs.map((t) => `<a:r>${rPr}<a:t>${t}</a:t></a:r>`).join('')}</a:p>` +
  '</p:txBody></p:sp>';

const TABLE = (rows) =>
  SLIDE_HEAD(
    '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="表格 1"/>' +
      '<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>' +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>' +
      rows
        .map(
          (text) =>
            `<a:tr><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody></a:tc></a:tr>`,
        )
        .join('') +
      '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>',
  );

/** 页序号固定为 1 的扫描上下文 */
const page = () => ({ index: 1, shapes: [], raw: '' });
/** planFor 的简写 */
const plan = (subject = 'math', grade = 9) => planFor(subject, grade, 1);

/**
 * 扣掉「允许新增的字节」后再比。
 *
 * ① `<a:highlight>…</a:highlight>`：N12 唯一允许新增/替换的元素；
 * ② 恰好只有 `lang="zh-CN"` 的空 rPr：给裸 run 插入的最小 rPr，两侧对称扣掉；
 * ③ 其余空 `<a:rPr ...></a:rPr>` 归一为自闭合（属性文本仍参与比较）；
 * ④ `<a:t>` 的文本内容。
 *
 * ②「恰好只有 lang」是关键：属性多一个或换一个值就不匹配，改动照样被抓出来。
 */
function stripForDiff(xml) {
  return xml
    .replace(/<a:highlight>[\s\S]*?<\/a:highlight>/g, '')
    .replace(/<a:rPr lang="zh-CN"\s*\/>|<a:rPr lang="zh-CN"><\/a:rPr>/g, '')
    .replace(/(<a:rPr\b[^>]*?)><\/a:rPr>/g, '$1/>')
    .replace(/<a:t(?:\s[^>]*)?>[\s\S]*?<\/a:t>/g, '<a:t/>');
}

/** 数一条 xml 里出现次数 */
const count = (s, sub) => (s.match(new RegExp(sub, 'g')) || []).length;

/* ============================================================ */
/* ① N12 深橙高光                                                */
/* ============================================================ */

describe('N12 深橙高光', () => {
  test('普通文本框：被改的 run 里出现 D2691E 高亮', () => {
    const xml = SLIDE_HEAD(shapeWith(3, '文本框 5', ['解得 x=3']));
    const r = applyRewrite(xml, plan(), page());

    assert.equal(r.changes.length, 1);
    assert.equal(r.changes[0].highlight, true);
    assert.equal(HIGHLIGHT_COLOR, 'D2691E');
    assert.ok(r.xml.includes('<a:highlight><a:srgbClr val="D2691E"/></a:highlight>'));
    // 只加了一处，不是整形状/整段刷
    assert.equal(count(r.xml, '<a:highlight>'), 1);
  });

  test('表格：高亮只落在含答案的那一个单元格里', () => {
    const xml = TABLE(['题目：2x+1=7', '答案：x=3']);
    const r = applyRewrite(xml, plan('math', 8), page());
    assert.equal(r.changes.length, 1);

    const cells = r.xml.split('<a:tc>').slice(1); // 每个单元格一段
    const hit = cells.filter((c) => c.includes('<a:highlight>'));
    assert.equal(hit.length, 1, '只该有一个单元格带高亮');
    assert.ok(hit[0].includes('留白'), '带高亮的应该是被改的那一格');
    // 题干单元格完全没被动
    assert.ok(cells[0].includes('<a:t>题目：2x+1=7</a:t>'));
    assert.ok(!cells[0].includes('a:highlight'));
  });

  test('highlight:false 时输出里没有 a:highlight', () => {
    const xml = SLIDE_HEAD(shapeWith(3, '文本框 5', ['解得 x=3']));
    const r = applyRewrite(xml, plan(), page(), { highlight: false });
    assert.equal(r.changes.length, 1);
    assert.equal(r.changes[0].highlight, false);
    assert.ok(!r.xml.includes('a:highlight'));
    assert.ok(!r.xml.includes('D2691E'));
    // 文本仍然改了
    assert.ok(r.xml.includes('留白'));
  });

  test('裸 run（没有 a:rPr）：插入的 a:rPr 是 a:r 的第一个子元素', () => {
    const xml = TABLE(['答案：x=3']);
    const r = applyRewrite(xml, plan('math', 8), page());
    // 结构合法：<a:r> 后面紧跟 <a:rPr …>，再才是 <a:t>
    assert.ok(
      /<a:r><a:rPr lang="zh-CN"><a:highlight><a:srgbClr val="D2691E"\/><\/a:highlight><\/a:rPr><a:t>/.test(
        r.xml,
      ),
      `rPr 必须是 a:r 的第一个子元素，实际：${r.xml}`,
    );
    // 原来的裸写法不该残留
    assert.ok(!/<a:r><a:t>（留白/.test(r.xml));
  });

  test('部分字符替换：run 被拆成 3 段，拼接文本正确', () => {
    const xml = SLIDE_HEAD(shapeWith(4, '正文', ['答案：x=3，解得']));
    const [s] = scanXmlShapes(xml);
    const run = s.paragraphs[0].runs[0];

    const out = replaceRunSpan(xml, run, 3, 6, '（留白）', { highlight: true });
    assert.equal(out.runs, 3);

    const [after] = scanXmlShapes(out.xml);
    assert.equal(after.paragraphs[0].runs.length, 3);
    assert.equal(after.paragraphs[0].text, '答案：（留白），解得');
    // 只有中间那段带高亮
    assert.equal(count(out.xml, '<a:highlight>'), 1);
    assert.ok(/答案：<\/a:t><\/a:r><a:r><a:rPr lang="zh-CN"><a:highlight>/.test(out.xml));
  });

  test('结构不变式：扣掉高亮后其余字节完全一致', () => {
    const xml = SLIDE_HEAD(
      shapeWith(2, '标题 1', ['一元二次方程的解法']) +
        shapeWith(3, '文本框 5', ['例题：解方程 x² - 6x + 8 = 0', '解得 x=3 或 x=5']),
    );
    const r = applyRewrite(xml, plan(), page());
    assert.notEqual(r.xml, xml);
    assert.equal(stripForDiff(r.xml), stripForDiff(xml));
  });

  test('已有高亮：originalHighlight 记录原色，新色覆盖为深橙', () => {
    const rPr = '<a:rPr lang="zh-CN"><a:highlight><a:srgbClr val="FFFF00"/></a:highlight><a:latin typeface="宋体"/></a:rPr>';
    const xml = SLIDE_HEAD(shapeWith(3, '正文', ['故答案为 B'], rPr));
    const r = applyRewrite(xml, plan(), page());

    assert.equal(r.changes[0].originalHighlight, 'FFFF00');
    assert.ok(r.xml.includes('val="D2691E"'));
    assert.ok(!r.xml.includes('FFFF00'), '旧高亮应被深橙替换，而不是叠两层');
    assert.equal(count(r.xml, '<a:highlight>'), 1);
  });

  test('不动排版：sz / b / 颜色 / 字体一个都不变', () => {
    const rPr =
      '<a:rPr lang="zh-CN" sz="2400" b="1"><a:solidFill><a:srgbClr val="3366CC"/></a:solidFill>' +
      '<a:latin typeface="微软雅黑"/><a:ea typeface="微软雅黑"/></a:rPr>';
    const xml = SLIDE_HEAD(shapeWith(3, '正文', ['解得 x=3'], rPr));
    const r = applyRewrite(xml, plan(), page());

    assert.ok(r.xml.includes('sz="2400"'));
    assert.ok(r.xml.includes('b="1"'));
    assert.ok(r.xml.includes('val="3366CC"'));
    assert.ok(r.xml.includes('typeface="微软雅黑"'));
    assert.ok(!r.xml.includes('sz="1800"'));
    // 顺序：fill → highlight → latin（DrawingML 的 schema 顺序）
    assert.ok(
      /<a:solidFill>[\s\S]*?<\/a:solidFill><a:highlight>[\s\S]*?<\/a:highlight><a:latin /.test(r.xml),
      'a:highlight 必须排在填充之后、latin 之前',
    );
  });

  test('不传 opts 时默认加高亮', () => {
    const xml = SLIDE_HEAD(shapeWith(3, '文本框 5', ['解得 x=3']));
    const r = applyRewrite(xml, plan(), page());
    assert.ok(r.xml.includes('D2691E'));
  });

  test('页码域（a:fld）里没有 a:r：只改文字，不硬插 rPr', () => {
    // a:fld 的子元素顺序是 rPr → pPr → t，硬插 rPr 有把 xml 写坏的风险，
    // 所以这里必须退化成「只改文本、不加高亮」。
    const xml = SLIDE_HEAD(
      '<p:sp><p:nvSpPr><p:cNvPr id="5" name="正文 5"/></p:nvSpPr><p:txBody><a:p>' +
        '<a:fld id="{11111111-1111-1111-1111-111111111111}" type="slidenum">' +
        '<a:t>解得 x=3</a:t></a:fld></a:p></p:txBody></p:sp>',
    );
    const r = applyRewrite(xml, plan(), page());
    assert.equal(r.changes.length, 1);
    assert.equal(r.changes[0].highlight, false);
    assert.ok(r.xml.includes('留白'), '文本仍应被改写');
    assert.ok(!r.xml.includes('a:highlight'));
    assert.ok(!r.xml.includes('<a:rPr'), '不能往 a:fld 里塞 rPr');
  });
});

/* ============================================================ */
/* ② N11 改写回执                                                */
/* ============================================================ */

const change = (slide, i = 0) => ({
  slide,
  shapeId: String(10 + i),
  shapeName: `文本框 ${i + 1}`,
  before: '解得 x=3',
  after: '（留白：由学生完成）',
  highlight: true,
});

const receipt = (over = {}) =>
  buildReceipt({
    file: 'C:/课件/二次函数.pptx',
    source: Buffer.from('source-bytes'),
    output: Buffer.from('output-bytes'),
    pages: 12,
    changes: [],
    skipped: [],
    level: 'minor',
    at: '2026-11-04T08:00:00.000Z',
    ...over,
  });

describe('N11 改写回执', () => {
  test('有改动 → 「已改写 N 页 M 处」', () => {
    const r = receipt({
      changes: [change(1, 0), change(1, 1), change(2, 2), change(3, 3), change(3, 4)],
    });
    assert.equal(summarizeReceipt(r), '已改写 3 页 5 处');
  });

  test('无改动但有跳过 → 「未改动，跳过 N 页（未定位到答案块）」', () => {
    const r = receipt({
      skipped: [
        { slide: 4, shapeId: '', reason: 'no-answer-shape' },
        { slide: 7, shapeId: '', reason: 'no-answer-shape' },
      ],
    });
    assert.equal(summarizeReceipt(r), '未改动，跳过 2 页（未定位到答案块）');
  });

  test('完全无内容 → 提示「文字可能是图片」', () => {
    assert.equal(summarizeReceipt(receipt()), '未发现可改写内容（这份课件的文字可能是图片）');
  });

  test('sha256 / ISO 时间 / 字段映射都对', () => {
    const r = receipt({ changes: [{ ...change(2), originalHighlight: 'FFFF00' }] });
    assert.match(r.sourceHash, /^[0-9a-f]{64}$/);
    assert.match(r.outputHash, /^[0-9a-f]{64}$/);
    assert.notEqual(r.sourceHash, r.outputHash);
    assert.equal(r.at, '2026-11-04T08:00:00.000Z');
    assert.equal(r.changes[0].highlight, true);
    assert.equal(r.changes[0].originalHighlight, 'FFFF00');
    assert.equal(r.level, 'minor');
  });

  test('Markdown 回执含结论、指纹与逐条明细', () => {
    const md = receiptToMarkdown(receipt({ changes: [change(1, 0)] }));
    assert.ok(md.includes('已改写 1 页 1 处'));
    assert.ok(md.includes('原文件指纹'));
    assert.ok(md.includes('已加深橙高亮'));
  });
});

/* ============================================================ */
/* ③ 跳过清单（回执的数据来源）                                   */
/* ============================================================ */

describe('skipped 记录', () => {
  test('纯图片形状记 image-text（文字在图里，改不了）', () => {
    const xml = SLIDE_HEAD(
      '<p:pic><p:nvPicPr><p:cNvPr id="7" name="图片 3"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>' +
        '<p:blipFill/></p:pic>',
    );
    const r = applyRewrite(xml, plan(), page());
    const image = r.skipped.filter((s) => s.reason === 'image-text');
    assert.equal(image.length, 1);
    assert.equal(image[0].shapeId, '7');
    assert.equal(image[0].shapeName, '图片 3');
    assert.equal(r.xml, xml, '纯图片页不该改任何字节');
  });

  test('整页没命中答案记一条 no-answer-shape（每页只一条）', () => {
    const xml = SLIDE_HEAD(
      shapeWith(2, '正文', ['二次函数的图像是一条抛物线。']) +
        shapeWith(3, '正文 2', ['一元二次方程的一般形式是 ax²+bx+c=0。']),
    );
    const r = applyRewrite(xml, plan(), page());
    const noAnswer = r.skipped.filter((s) => s.reason === 'no-answer-shape');
    assert.equal(noAnswer.length, 1);
    assert.equal(noAnswer[0].slide, 1);
  });

  test('有改动的页不记 no-answer-shape', () => {
    const xml = SLIDE_HEAD(shapeWith(3, '文本框 5', ['解得 x=3']));
    const r = applyRewrite(xml, plan(), page());
    assert.equal(r.changes.length, 1);
    assert.ok(!r.skipped.some((s) => s.reason === 'no-answer-shape'));
  });
});

/* ============================================================ */
/* ④ N11 希沃课件探测                                             */
/* ============================================================ */

describe('希沃探测', () => {
  test('标准 pptx 换个后缀 → pptx-like-zip，可读不可改', () => {
    const r = probeSeewo(buildFixture());
    assert.equal(r.kind, 'pptx-like-zip');
    assert.equal(r.canRead, true);
    assert.equal(r.canRewrite, false);
    assert.ok(r.entries >= 5);
    assert.ok((r.sampleTexts ?? []).some((t) => t.includes('一元二次方程')));
  });

  test('私有结构的 zip 但有 xml 文字 → zip-with-xml', () => {
    const zip = zipStore([
      { name: 'course/page1.xml', data: '<root><item>第一课 三角形的内角和</item></root>' },
      { name: 'course/meta.json', data: '{"name":"认识分数"}' },
    ]);
    const r = probeSeewo(zip);
    assert.equal(r.kind, 'zip-with-xml');
    assert.equal(r.canRead, true);
    assert.equal(r.canRewrite, false);
    assert.ok((r.sampleTexts ?? []).length > 0);
    assert.ok(r.sampleTexts.every((t) => !t.includes('<')), '样例里不能带标签');
    assert.ok(r.sampleTexts.every((t) => t.length <= 81));
  });

  test('不是 zip → not-zip，且给出人话原因', () => {
    const r = probeSeewo(Buffer.from('seewo private container without any zip magic here'));
    assert.equal(r.kind, 'not-zip');
    assert.equal(r.canRead, false);
    assert.equal(r.canRewrite, false);
    assert.ok(r.reason.includes('不是标准压缩包'));
  });

  test('zip 里只有图片 → encrypted-or-proprietary', () => {
    const zip = zipStore([
      { name: 'media/image1.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]) },
      { name: 'media/image2.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]) },
      { name: 'media/meta.bin', data: Buffer.from([1, 2, 3, 4]) },
    ]);
    const r = probeSeewo(zip);
    assert.equal(r.kind, 'encrypted-or-proprietary');
    assert.equal(r.canRead, false);
    assert.equal(r.canRewrite, false);
    assert.equal(r.entries, 3);
  });

  test('空 zip 也不抛异常，落到 encrypted-or-proprietary', () => {
    const r = probeSeewo(zipStore([]));
    assert.equal(r.kind, 'encrypted-or-proprietary');
    assert.equal(r.canRead, false);
    assert.equal(r.canRewrite, false);
    assert.equal(r.entries, 0);
  });

  test('任何分支的 canRewrite 恒为 false', () => {
    const cases = [
      buildFixture(),
      zipStore([{ name: 'a.xml', data: '<x>中文内容</x>' }]),
      zipStore([]),
      Buffer.from('not a zip'),
      Buffer.alloc(0),
    ];
    for (const buf of cases) assert.equal(probeSeewo(buf).canRewrite, false);
  });

  test('能力矩阵：四行，pptx 可改、希沃不可改', () => {
    assert.equal(SUPPORT_MATRIX.length, 4);
    const byType = new Map(SUPPORT_MATRIX.map((r) => [r.type, r]));
    assert.equal(byType.get('.pptx').rewrite, 'yes');
    assert.equal(byType.get('.pptx').read, 'yes');
    const seewo = SUPPORT_MATRIX.find((r) => r.type.includes('希沃'));
    assert.equal(seewo.rewrite, 'no');
    assert.equal(seewo.read, 'partial');
    assert.equal(byType.get('.ppt').read, 'no');
    // 渲染文本可读（设置页直接用）
    const text = renderSupportMatrix();
    assert.ok(text.includes('.pptx：读取支持 · 改写支持'));
    assert.ok(text.includes('改写不支持'));
  });
});

/* ============================================================ */
/* ⑤ 端到端开关                                                  */
/* ============================================================ */

describe('runPptRewrite 的 highlight 开关', () => {
  const slide1 = (outBuf) => readZip(outBuf).get('ppt/slides/slide1.xml').toString('utf8');

  test('默认（true）端到端输出带深橙高亮', () => {
    const r = runPptRewrite({ buf: buildFixture(), subject: 'math', grade: 9 });
    assert.equal(r.ok, true, r.report);
    assert.ok(r.changes.length >= 1);
    assert.ok(slide1(r.outBuf).includes('<a:srgbClr val="D2691E"/>'));
    assert.ok(r.changes.every((c) => c.highlight === true));
  });

  test('highlight:false 端到端无任何高亮，其余行为不变', () => {
    const on = runPptRewrite({ buf: buildFixture(), subject: 'math', grade: 9 });
    const off = runPptRewrite({ buf: buildFixture(), subject: 'math', grade: 9, highlight: false });

    assert.equal(off.ok, true, off.report);
    assert.ok(!slide1(off.outBuf).includes('a:highlight'));
    // 改动条数与文案与开启时一致：高亮只是装饰，不影响判定
    assert.equal(off.changes.length, on.changes.length);
    assert.deepEqual(
      off.changes.map((c) => [c.slide, c.before, c.after]),
      on.changes.map((c) => [c.slide, c.before, c.after]),
    );
    assert.ok(off.changes.every((c) => c.highlight === false));
  });

  test('端到端带出 pages / level / skipped 供回执使用', () => {
    const r = runPptRewrite({ buf: buildFixture(), subject: 'math', grade: 9 });
    assert.equal(r.pages, 2);
    assert.equal(r.level, 'deep');
    assert.ok(r.skipped.some((s) => s.reason === 'no-answer-shape' && s.slide === 2));

    const rc = buildReceipt({
      file: 'C:/课件/mini.pptx',
      source: buildFixture(),
      output: r.outBuf,
      pages: r.pages,
      changes: r.changes,
      skipped: r.skipped,
      level: 'major',
      at: '2026-11-04T09:30:00.000Z',
    });
    assert.equal(summarizeReceipt(rc), `已改写 ${new Set(r.changes.map((c) => c.slide)).size} 页 ${r.changes.length} 处`);
  });
});
