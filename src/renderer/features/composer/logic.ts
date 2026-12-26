/**
 * 输入坞（Composer）的纯逻辑（渲染层测试补强）。
 *
 * 覆盖三处：
 * ① 附件 chip 的渲染数据（图标、截断后的名字、要不要出缩略图）；
 * ② 发送按钮的禁用条件（有输入 / 有附件 / 有引用，三者任一即可发）；
 * ③ 语音识别错误的人话收敛（IPC 会把真实信息包在
 *    "Error invoking remote method 'x': Error: <真实信息>" 里，只留最后一段）。
 *
 * 纪律：本文件只 import 类型，不碰 window / store / DOM。
 */
import type { Attachment } from '../../../shared/types';

/** 附件 chip 的渲染数据 */
export interface AttachmentChip {
  id: string;
  kind: Attachment['kind'];
  /** chip 前面的图标：截图是 📷，其它都是 📎 */
  icon: string;
  /** chip 上的文字（图标 + 名字前 12 个字符） */
  text: string;
  /** 要不要出缩略图（截图 / 图片出，文档与文件不出） */
  showThumb: boolean;
}

/** 附件 → chip 渲染数据 */
export function attachmentChip(att: Attachment): AttachmentChip {
  const icon = att.kind === 'screenshot' ? '📷' : '📎';
  return {
    id: att.id,
    kind: att.kind,
    icon,
    text: `${icon} ${att.name.slice(0, 12)}`,
    showThumb: att.kind === 'screenshot' || att.kind === 'image',
  };
}

/**
 * 发送按钮的禁用条件。
 *
 * 有输入 / 有附件 / 有引用，三者任一即可发送；
 * 全都没有时按钮禁用（避免空发）。
 */
export function sendDisabled(input: string, attachmentCount: number, hasQuote: boolean): boolean {
  return !input.trim() && attachmentCount === 0 && !hasQuote;
}

/**
 * 把 IPC / DOM 抛出的异常收敛成一句可读中文。
 * Electron 的 ipcRenderer.invoke 会把主进程错误包成
 * `Error invoking remote method 'x': Error: <真实信息>`，这里只保留最后一段真实信息。
 */
export function readableVoiceError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '未知错误';
  const marker = 'Error: ';
  const idx = raw.lastIndexOf(marker);
  const tail = idx >= 0 ? raw.slice(idx + marker.length) : raw;
  return tail.trim() || '语音识别失败';
}

/** 语音错误的分类（决定弹哪种 toast） */
export type VoiceErrorKind = 'auth' | 'unconfigured' | 'timeout' | 'generic';

/**
 * 语音识别错误的分类：
 * - 鉴权类（API Key / 401 / 403 …）→ 引导去「设置 → 模型与 API → 语音识别」改 Key；
 * - 未配置 → 引导去填接口地址；
 * - 超时 → 让用户稍后重试；
 * - 其它 → 直接把可读信息抛给用户。
 */
export function classifyVoiceError(message: string): VoiceErrorKind {
  if (/API Key|401|403|鉴权|无效或缺失|unauthor/i.test(message)) return 'auth';
  if (/未配置/.test(message)) return 'unconfigured';
  if (/超时/.test(message)) return 'timeout';
  return 'generic';
}
