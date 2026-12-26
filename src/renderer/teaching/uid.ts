/**
 * 本地 id 生成：不依赖 crypto.randomUUID（部分 WebView 环境缺失），
 * 用「时间戳 + 自增序号」保证同一渲染进程内唯一且可读。
 */
let seq = 0;

/** 生成带前缀的本地唯一 id，如 uid('card') → card-lq3k1x-1 */
export function uid(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`;
}
