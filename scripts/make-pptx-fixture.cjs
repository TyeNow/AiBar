/**
 * make-pptx-fixture.cjs —— 造一个最小但「结构自洽」的 pptx 测试夹具。
 *
 * 为什么需要它：本机没有真实课件样本，而单元测试又必须有一个能走完整条
 * 流水线（读包 → 改 xml → 重打包 → 回读）的输入。手写二进制不现实，
 * 所以这里用 Node 生成。
 *
 * 为什么自己写 zip 而不是用 src/main/zip.ts：那是 TS，测试在 mjs 里引编译产物
 * 会多一层耦合；而 store-only（method 0，不压缩）的写入只需要 40 行，
 * 顺便还能验证读取器对 stored 分支的处理。
 *
 * 注意：这是**测试夹具**，不是「PowerPoint 一定能打开的最小文件」。
 * 它满足了 OPC 的部件与关系，但缺少 theme / layout / master，
 * 真实 PowerPoint 很可能会报「需要修复」。测试只关心本模块自己的读写闭环。
 */
const fs = require('node:fs');
const path = require('node:path');

/** ZIP 本地文件头签名 */
const LOCAL_SIG = 0x04034b50;
/** ZIP 中央目录项签名 */
const CENTRAL_SIG = 0x02014b50;
/** ZIP 中央目录结束记录签名 */
const EOCD_SIG = 0x06054b50;
/** 标志位 bit11：文件名 UTF-8（夹具里全是 ASCII 路径，置位只是为了贴近真实产物） */
const FLAG_UTF8 = 0x0800;

/** CRC-32 查表 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

/** 标准 CRC-32（ZIP 必需） */
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 打一个 store-only 的 zip。
 * @param {Array<{name: string, data: string|Buffer}>} entries
 * @returns {Buffer}
 */
function zipStore(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  // DOS 时间固定为 1980-01-01 00:00，避免夹具内容随运行时间变化（测试可比对字节）
  const dosTime = 0;
  const dosDate = (0 << 9) | (1 << 5) | 1;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIG, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAG_UTF8, 6);
    local.writeUInt16LE(0, 8); // method 0 = stored
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_SIG, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(FLAG_UTF8, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += 30 + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

/** 幻灯片 xml 头部（命名空间齐全即可，主题/母版从略） */
const SLIDE_HEAD = (body) =>
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
  '<p:cSld><p:spTree>' +
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
  '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>' +
  body +
  '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

/** 一个带标题占位符的文本框形状 */
const shape = (id, name, paragraphs) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
  '<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>' +
  paragraphs
    .map((text) => `<a:p><a:r><a:rPr lang="zh-CN"/><a:t>${text}</a:t></a:r></a:p>`)
    .join('') +
  '</p:txBody></p:sp>';

/** slide1：一道带答案的数学题（含标题形状与页码形状） */
const SLIDE1 = SLIDE_HEAD(
  shape(2, '标题 1', ['一元二次方程的解法']) +
    // 题干里的 & 与 < 用来顺带验证实体解码；PowerPoint 里请写成 &amp; / &lt;
    shape(3, '文本框 5', ['例题：解方程 x² - 6x + 8 = 0 &amp; 检验', '解得 x=3 或 x=5']) +
    shape(4, 'Slide Number Placeholder', ['1']),
);

/** slide2：纯知识点，没有任何答案句 */
const SLIDE2 = SLIDE_HEAD(
  shape(2, '标题 1', ['二次函数的图像']) +
    shape(3, '文本框 2', ['二次函数的图像是一条抛物线。', '一元二次方程的一般形式是 ax²+bx+c=0。']),
);

/** 组装整份 pptx 的部件列表 */
function buildEntries() {
  return [
    {
      name: '[Content_Types].xml',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
        '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
        '<Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'ppt/presentation.xml',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst>' +
        '<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/>' +
        '</p:presentation>',
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>' +
        '</Relationships>',
    },
    { name: 'ppt/slides/slide1.xml', data: SLIDE1 },
    { name: 'ppt/slides/slide2.xml', data: SLIDE2 },
  ];
}

/** 生成字节 */
function buildFixture() {
  return zipStore(buildEntries());
}

/* ============================================================
 * 第二份夹具：答案写在表格里（table.pptx）
 *
 * 为什么要单独一份：真实课件最常见的版式就是「题目 | 答案」两行表格，
 * 而表格单元格用的是 <a:txBody> 而不是 <p:txBody>。
 * 只用 mini.pptx 测，永远发现不了「表格被整张跳过」这个缺陷。
 * ============================================================ */

const TABLE_SLIDE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>
<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="表格 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>
<a:tr><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>题目：2x+1=7</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
<a:tr><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>答案：x=3</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
</a:tbl></a:graphicData></a:graphic></p:graphicFrame>
</p:spTree></p:cSld></p:sld>`;

function buildTableEntries() {
  return [
    {
      name: '[Content_Types].xml',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
        '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'ppt/presentation.xml',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>' +
        '<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/>' +
        '</p:presentation>',
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>' +
        '</Relationships>',
    },
    { name: 'ppt/slides/slide1.xml', data: TABLE_SLIDE },
  ];
}

function buildTableFixture() {
  return zipStore(buildTableEntries());
}

// 注意：这里不能引用 FIXTURE_DIR —— 它在文件更下面才声明（const 有暂时性死区）。
// 直接用 __dirname 拼，顺序上永远是安全的。
const TABLE_FIXTURE_PATH = path.join(__dirname, '..', 'tests', 'fixtures', 'table.pptx');

function writeTableFixture(target = TABLE_FIXTURE_PATH) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buildTableFixture());
  return target;
}

const FIXTURE_DIR = path.join(__dirname, '..', 'tests', 'fixtures');
const FIXTURE_PATH = path.join(FIXTURE_DIR, 'mini.pptx');

/** 落盘（测试发现文件不存在时调用） */
function writeFixture(target = FIXTURE_PATH) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buildFixture());
  return target;
}

module.exports = {
  buildFixture,
  buildEntries,
  writeFixture,
  buildTableFixture,
  writeTableFixture,
  zipStore,
  FIXTURE_PATH,
  TABLE_FIXTURE_PATH,
};

if (require.main === module) {
  const out = writeFixture();
  const outTable = writeTableFixture();
  process.stdout.write(`已生成夹具：${out}\n已生成夹具：${outTable}\n`);
}
