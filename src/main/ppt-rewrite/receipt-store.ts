/**
 * receipt-store.ts —— N11 后半：把改写回执**真的写到磁盘**。
 *
 * ## 为什么单独一个文件
 *
 * `receipt.ts` 是纯函数（只组装数据、算哈希），这一轮之前它连调用方都没有：
 * 全仓 grep 只能在测试里找到 `buildReceipt`。补落盘时若把 fs 塞进 receipt.ts，
 * 会毁掉它「在 IPC / 测试 / 离线脚本里行为完全一致」的性质。所以 IO 全部放这里，
 * 且入参是**传入的 documentsDir** 而不是 `app.getPath()` —— 测试可以给临时目录，
 * 不需要起 Electron。
 *
 * ## 三条纪律
 *
 * 1. **失败不阻断改写**：回执是留档能力，写不进去只记日志，绝不让已经写好的课件回滚失败；
 * 2. **落盘后回读校验**：写进去还要确认磁盘上真有输出指纹，避免"写了但写空了"；
 * 3. **文件名不覆盖**：时间 + 输出哈希前 8 位，同一份课件改两次也留得下两条。
 */
import fs from 'node:fs';
import path from 'node:path';
import { receiptToMarkdown, type RewriteReceipt } from './receipt';

export interface ReceiptSaveResult {
  ok: boolean;
  /** 回执目录（设置页「打开回执文件夹」用同一个函数算，避免两处口径分叉） */
  dir: string;
  mdPath: string;
  error?: string;
}

/** 文档/AiBAR/rewrite-log —— 与安装说明、报告里承诺的路径一致 */
export function receiptLogDir(documentsDir: string): string {
  return path.join(documentsDir, 'AiBAR', 'rewrite-log');
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** ISO → 本地时间的紧凑时间戳（老师按文件名就能排序） */
function stamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '19700101-000000';
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

export function receiptBaseName(r: RewriteReceipt): string {
  return `receipt-${stamp(r.at)}-${r.outputHash.slice(0, 8)}`;
}

/** 给 Markdown 补一句撤销说明：老师看到回执时不一定还记得备份叫什麼 */
export function buildReceiptMarkdown(r: RewriteReceipt): string {
  return `${receiptToMarkdown(r)}\n\n> 原文件已备份为同目录下的 \`.aibar-bak\`，可在摘要浮窗点「撤销这次」回滚。\n`;
}

/**
 * 写一份回执并回读确认。任何异常都收敛成 `{ ok:false, error }`，不往上抛。
 */
export function writeReceipt(r: RewriteReceipt, documentsDir: string): ReceiptSaveResult {
  const dir = receiptLogDir(documentsDir);
  const mdPath = path.join(dir, `${receiptBaseName(r)}.md`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(mdPath, buildReceiptMarkdown(r), 'utf8');
    const back = fs.readFileSync(mdPath, 'utf8');
    if (!back.includes(r.outputHash)) {
      return { ok: false, dir, mdPath, error: '回执回读未找到改写后指纹' };
    }
    return { ok: true, dir, mdPath };
  } catch (err) {
    return { ok: false, dir, mdPath, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 已存档的回执（按文件名倒序，最新的在前）；目录不存在时返回空数组 */
export function listReceiptFiles(documentsDir: string): string[] {
  const dir = receiptLogDir(documentsDir);
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => /^receipt-.*\.md$/.test(f))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}
