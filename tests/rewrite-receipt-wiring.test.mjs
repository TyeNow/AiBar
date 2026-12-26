/**
 * N11 + N05 回归（Valpha-fix3）：改写回执必须落盘、幅度档位必须真的影响改写。
 *
 * ## 两个缺陷
 *
 * 1. `ppt-rewrite/receipt.ts` 的 `buildReceipt` / `summarizeReceipt` /
 *    `receiptToMarkdown` 上一轮**只在测试里被调用**，生产改写链路一次都没接，
 *    更没有写进 `文档/AiBAR/rewrite-log/`。报告写的是「未落盘」，实际更严重：
 *    连一句话凭证都没给老师。
 * 2. 设置页「每科课件改动幅度」的 `小改 / 大改` 从未传给 `planFor`
 *    ——策略只由学科 / 学段 / 页数决定，切档位等于没切。
 *
 * 本文件同时钉住：静态接线（五环）、真实落盘（临时目录）、档位封顶（纯函数）。
 *
 * 运行：npm run build 后 node --test tests/rewrite-receipt-wiring.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
const dist = (rel) => require(path.join(root, 'dist-electron', ...rel.split('/')));

const { buildReceipt, receiptToMarkdown } = dist('main/ppt-rewrite/receipt.js');
const { writeReceipt, receiptLogDir, listReceiptFiles, buildReceiptMarkdown } = dist('main/ppt-rewrite/receipt-store.js');
const { planFor, capPlanBySetting } = dist('main/ppt-rewrite/rewrite-plan.js');

const ipcSrc = read('src/main/ipc.ts');
const typesSrc = read('src/shared/types.ts');
const preloadSrc = read('src/preload/preload.ts');
const uiSrc = read('src/renderer/components/settings/CoursewareGroup.tsx');
const indexSrc = read('src/main/ppt-rewrite/index.ts');

/** 一份最小回执 */
function receipt(over = {}) {
  return buildReceipt({
    file: 'D:/课件/第3章.pptx',
    source: Buffer.from('source-bytes'),
    output: Buffer.from('output-bytes'),
    pages: 3,
    changes: [{ slide: 2, shapeId: 'sp2', shapeName: '答案', before: 'x=3', after: '（此处请学生补充）', highlight: true }],
    skipped: [{ slide: 7, shapeId: 'sp7', reason: 'image-text' }],
    level: 'minor',
    at: '2026-11-05T06:12:33.000Z',
    ...over,
  });
}

/* ================= 静态接线 ================= */

test('接线：改写链路真的调用 buildReceipt / writeReceipt / summarizeReceipt', () => {
  assert.match(ipcSrc, /import \{ buildReceipt, summarizeReceipt \} from '\.\/ppt-rewrite\/receipt'/);
  assert.match(ipcSrc, /buildReceipt\(\{/, '回执必须真组装，不能只写注释');
  assert.match(ipcSrc, /writeReceipt\(receipt, app\.getPath\('documents'\)\)/);
  assert.match(ipcSrc, /summarizeReceipt\(receipt\)/, '一句话凭证要进贴边条');
  assert.match(ipcSrc, /receiptShort/, '摘要浮窗要标出回执是否存档成功');
});

test('接线：回执失败不阻断改写（全部收敛成日志，不 throw 到 IPC）', () => {
  const start = ipcSrc.indexOf('let receiptHead');
  const body = ipcSrc.slice(start, ipcSrc.indexOf('windows.showSticky(', start));
  assert.match(body, /catch \(err\)/);
  assert.match(body, /console\.warn/);
  assert.doesNotMatch(body, /throw /);
});

test('接线：RECEIPT_LOG_OPEN 五环齐全', () => {
  assert.match(typesSrc, /RECEIPT_LOG_OPEN:\s*'aibar:receipt:open-log'/);
  const inv = typesSrc.slice(typesSrc.indexOf('export const INVOKE_CHANNELS'), typesSrc.indexOf('] as const', typesSrc.indexOf('export const INVOKE_CHANNELS')));
  assert.match(inv, /IPC\.RECEIPT_LOG_OPEN/);
  assert.match(typesSrc, /openReceiptLog\(\):\s*Promise<string>/);
  assert.match(ipcSrc, /ipcMain\.handle\(IPC\.RECEIPT_LOG_OPEN/);
  assert.match(preloadSrc, /ipcRenderer\.invoke\(IPC\.RECEIPT_LOG_OPEN\)/);
  assert.match(uiSrc, /window\.aibar\.app\.openReceiptLog\(\)/);
  assert.match(uiSrc, /data-setting-id="pptRewrite\.receiptLog"/, '入口要登记进可见性审计');
});

test('接线：设置档位透传进改写与回读，且确认框显示档位', () => {
  assert.match(indexSrc, /planFor\(subject, grade, original\.length, input\.settingLevel\)/);
  assert.match(ipcSrc, /const settingLevel = rewriteCfg\?\.bySubject\?\.\[subject\]/);
  assert.match(ipcSrc, /runPptRewrite\(\{ buf, subject, grade: 8, highlight, settingLevel \}\)/);
  assert.match(ipcSrc, /levelText/, '确认框要写明当前档位');
  assert.match(ipcSrc, /settingLevel,\n\s*\}\);/, '回读必须用同一档位，否则「小改」会被误报成仍有可改写内容');
});

test('接线：设置页文案不再声称「不改＝一个字节都不动」', () => {
  assert.doesNotMatch(uiSrc, /不改＝只看不改，课件一个字节都不动/);
  assert.match(uiSrc, /手动从菜单或托盘发起的「改写课件」不受档位限制/);
  assert.match(uiSrc, /希沃 \.enbx 或旧版 \.ppt/, '不支持的格式要在页面上先说清');
  // fix3：静默改写开启后，写盘前文案必须跟着变，否则又在页面上说假话
  assert.match(uiSrc, /silent\s*\?\s*'静默改写已开启/, '逐次确认不能写死，要随静默设置变化');
  assert.match(uiSrc, /settingId="pptRewrite\.silent"/);
});

test('接线：希沃探测接进文件选择链路，选中非 pptx 只告知不写盘', () => {
  assert.match(ipcSrc, /import \{ probeSeewo, renderSupportMatrix \} from '\.\/ppt-rewrite\/seewo-probe'/);
  assert.match(ipcSrc, /extensions: \['pptx', 'enbx', 'ppt'\]/, '文件框要能选到希沃课件');
  assert.match(ipcSrc, /probeSeewo\(await fs\.promises\.readFile\(file\)\)/);
  assert.match(ipcSrc, /renderSupportMatrix\(\)/, '要把能力矩阵摆给老师看');
  assert.match(ipcSrc, /这份课件暂不能改写/);
  // 非 pptx 分支必须 return，不能落到后面的 writeFile
  const start = ipcSrc.indexOf("if (!file.toLowerCase().endsWith('.pptx'))");
  const branch = ipcSrc.slice(start, ipcSrc.indexOf('const buf = await fs.promises.readFile(file);', start));
  assert.ok(start > 0, '应能定位非 pptx 分支');
  assert.match(branch, /\n      return;\n/);
  assert.doesNotMatch(branch, /writeFile|writeReceipt|runPptRewrite\(/, '希沃分支一个字节都不该写');
});

/* ================= 真实落盘 ================= */

test('落盘：写到 文档/AiBAR/rewrite-log/，回读含完整输出指纹', () => {
  const docs = mkdtempSync(path.join(os.tmpdir(), 'aibar-receipt-'));
  try {
    const r = receipt();
    const saved = writeReceipt(r, docs);
    assert.equal(saved.ok, true, saved.error);
    assert.equal(saved.dir, path.join(docs, 'AiBAR', 'rewrite-log'));
    assert.ok(existsSync(saved.mdPath));
    const text = readFileSync(saved.mdPath, 'utf8');
    assert.ok(text.includes(r.outputHash), '要能用指纹确认「这份是那次改的」');
    assert.ok(text.includes(r.sourceHash));
    assert.ok(text.includes('改写回执'));
    assert.ok(text.includes('未改动的地方'), '要交代「为什么第 7 页没动」');
    assert.ok(text.includes('文字在图里'), '跳过原因要说人话，不甩内部枚举');
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

test('落盘：同一份课件改两次留得下两条，最新在前', () => {
  const docs = mkdtempSync(path.join(os.tmpdir(), 'aibar-receipt-'));
  try {
    const a = writeReceipt(receipt({ at: '2026-11-05T06:00:00.000Z' }), docs);
    const b = writeReceipt(receipt({ at: '2026-11-05T07:00:00.000Z', output: Buffer.from('output-bytes-2') }), docs);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.notEqual(a.mdPath, b.mdPath, '文件名必须含时间与输出指纹，不能互相覆盖');
    const files = listReceiptFiles(docs);
    assert.equal(files.length, 2);
    assert.ok(files[0].includes('receipt-'));
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

test('落盘：目录还没建立 / 没改写过时，列表返回空而不是抛错', () => {
  const docs = mkdtempSync(path.join(os.tmpdir(), 'aibar-receipt-'));
  try {
    assert.deepEqual(listReceiptFiles(docs), []);
    assert.equal(receiptLogDir(docs), path.join(docs, 'AiBAR', 'rewrite-log'));
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

test('落盘：路径不可写时收敛成 ok:false + 人话错误，不抛异常', () => {
  // 用一个「文件」当 documentsDir，mkdir 必然失败
  const docs = mkdtempSync(path.join(os.tmpdir(), 'aibar-receipt-'));
  try {
    const blocker = path.join(docs, 'not-a-dir');
    const { writeFileSync } = require('node:fs');
    writeFileSync(blocker, 'x', 'utf8');
    const saved = writeReceipt(receipt(), blocker);
    assert.equal(saved.ok, false);
    assert.match(saved.error || '', /.+/, '要有可记录的原因');
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

test('回执 Markdown：三种结论互斥，且保留 sha256', () => {
  const md = buildReceiptMarkdown(receipt());
  assert.match(md, /已改写 1 页 1 处/);
  assert.match(md, /原文件指纹/);
  assert.match(md, /改写后指纹/);
  assert.match(md, /撤销这次/);
  const empty = receipt({ changes: [], skipped: [] });
  assert.match(receiptToMarkdown(empty), /未发现可改写内容/);
});

/* ================= 幅度档位 ================= */

test('档位：1 档最保守（阈值 88、封顶 light、知识点段落保留）', () => {
  const base = planFor('math', 8, 12);
  assert.equal(base.level, 'deep', '数学基准是 deep');
  const lightest = planFor('math', 8, 12, 1);
  assert.equal(lightest.level, 'light');
  assert.equal(lightest.threshold, 88, '1 档顶到阈值轴顶端');
  // 知识点段落由学科口径决定（数学 = 允许留白），档位不改这条
  assert.equal(lightest.keepKnowledgePoints, base.keepKnowledgePoints);
  assert.ok(lightest.maxCharsPerShape >= base.maxCharsPerShape);
});

test('档位：不传 / 0 保持学科基准（存量调用方与「不改」都不被改变）', () => {
  const base = planFor('physics', 8, 12);
  for (const lv of [undefined, 0]) {
    assert.deepEqual(planFor('physics', 8, 12, lv), base, `档位 ${lv} 不该改变基准策略`);
  }
  // 3 档 = 学科基准：老配置 major→3 升级后行为逐字一致
  assert.deepEqual(planFor('physics', 8, 12, 3), base, '3 档必须等于学科基准');
  assert.equal(planFor('chinese', 8, 12).level, 'light', '文科仍按学科保守');
});

test('档位：脏值不崩，回落基准策略', () => {
  const base = planFor('math', 8, 12);
  assert.deepEqual(capPlanBySetting(base, 'garbage'), base);
  assert.deepEqual(capPlanBySetting(base, null), base);
});

test('档位：小学降档与设置封顶可叠加，结果仍是最保守的 light', () => {
  const p = planFor('math', 3, 12, 2);
  assert.equal(p.level, 'light');
  assert.ok(p.threshold >= 75, `小学 + 2 档应非常保守，实际阈值 ${p.threshold}`);
  // 「是否允许动知识点段落」由学科口径决定，档位不参与 —— 小学数学仍是 true（见 planFor）
  assert.equal(p.keepKnowledgePoints, planFor('math', 3, 12).keepKnowledgePoints);
});
