/**
 * 主进程错误日志（V1.8.5）。
 *
 * 为什么需要这一层：
 * - 打包成 exe 之后 console.error 的输出对用户**不可见**（Windows 上没有终端）；
 * - 主进程此前又没有任何 unhandledRejection / uncaughtException 兜底，
 *   任何漏接的报错都会静默消失——用户只看到「功能点了没反应」，我们这边也查不到原因。
 *
 * 所以把未处理的异常落到 userData/aibar-error.log：
 * 用户反馈「某个功能没反应」时，让 TA 把这个文件发过来即可定位。
 * 写日志本身绝不能抛错（记不上日志不该再炸一次）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

/** 日志上限 512KB：超了从头写，避免无限增长 */
const MAX_LOG_BYTES = 512 * 1024;

let logFile = '';

/** 把任意值转成能安全写进日志的文本 */
function safeText(detail: unknown): string {
  if (typeof detail === 'string') return detail;
  if (detail instanceof Error) return detail.stack ?? `${detail.name}: ${detail.message}`;
  try {
    return JSON.stringify(detail) ?? String(detail);
  } catch {
    return String(detail);
  }
}

/** 追加一条错误记录。永不抛错。 */
export function appendErrorLog(kind: string, detail: unknown): void {
  try {
    if (!logFile) {
      logFile = path.join(app.getPath('userData'), 'aibar-error.log');
    }
    // 超上限就清空重写
    try {
      if (fs.statSync(logFile).size > MAX_LOG_BYTES) fs.writeFileSync(logFile, '', 'utf-8');
    } catch {
      /* 文件还不存在，正常 */
    }
    const stamp = new Date().toISOString();
    fs.appendFileSync(logFile, `\n[${stamp}] ${kind}\n${safeText(detail)}\n`, 'utf-8');
  } catch {
    /* 记不上就算了，绝不能因此再抛一次 */
  }
}

/** 错误日志的完整路径（设置页「关于」里要给用户看，方便 TA 找文件） */
export function errorLogPath(): string {
  if (!logFile) {
    try {
      logFile = path.join(app.getPath('userData'), 'aibar-error.log');
    } catch {
      return '';
    }
  }
  return logFile;
}
