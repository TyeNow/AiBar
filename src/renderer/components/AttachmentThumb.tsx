/**
 * AttachmentThumb.tsx：将截图/图片附件渲染为预览缩略图。
 * 通过 window.aibar.attachments.dataUrl 把落盘的附件读回 base64；结果按 path 缓存，避免重复 IPC。
 * 非图片附件（pdf/文档/文件）由调用方决定不渲染缩略图。
 */
import { useEffect, useState } from 'react';
import type { Attachment } from '../../shared/types';

const cache = new Map<string, string>();

export function AttachmentThumb({ att, size = 56 }: { att: Attachment; size?: number }): JSX.Element | null {
  const [url, setUrl] = useState<string | null>(cache.get(att.path) ?? null);
  useEffect(() => {
    let alive = true;
    const cached = cache.get(att.path);
    if (cached) {
      setUrl(cached);
      return;
    }
    window.aibar.attachments
      .dataUrl(att.path)
      .then((u) => {
        if (!alive) return;
        cache.set(att.path, u);
        setUrl(u);
      })
      .catch(() => {
        if (alive) setUrl(null);
      });
    return () => {
      alive = false;
    };
  }, [att.path]);
  if (!url) return null;
  /**
   * V1.0.0-alpha 实机反馈：**不要强制正方形**。
   *
   * 原先写死 `width: size, height: size`，而 `.att-thumb` 在 CSS 里没有任何规则 →
   * 浏览器按默认行为**拉伸填满**。老师截图提问时框的常常是一行文字（实测 615×39），
   * 于是被压成 72×72 的方块，文字变成一片竖条纹 —— 看起来像「截图坏了」，
   * 实际图是好的（我打开原图确认过：内容就是他框的那行清单文字）。
   *
   * 现在按长宽比自适应：高度封顶 `size`，宽度最多 2.5 倍。
   * 一行文字的截图会显示成一条小横条 —— 至少看起来"是它本来的样子"。
   */
  return (
    <img
      className="att-thumb"
      src={url}
      alt={att.name}
      style={{ maxWidth: size * 2.5, maxHeight: size, width: 'auto', height: 'auto' }}
    />
  );
}
