/**
 * question-key.ts —— 从屏幕截图算一个**稳定的题目键**（fix23）。
 *
 * ## 为什么不能用截图字节
 * 线上 scene_cache 4 条记录 hit_count 全 0：旧口径把 `imageBase64` 的 SHA-256
 * 直接塞进同题指纹。同一张 PPT、同一道题，只要光标位置 / 时钟 / JPEG 压缩差一点，
 * 字节就完全不同 → 缓存 100% miss → 每次都重新调视觉模型（又慢又花钱）。
 *
 * ## 感知哈希（dHash）为什么够用
 * 把整屏缩到 9×8 灰度，只比较**相邻像素的明暗变化**（低频结构），
 * 光标、时钟、压缩噪点这类局部高频变化翻不动几位。老师对着同一页 PPT 反复点
 * 「重新生成」时，键基本一致；换一道题 / 翻到下一页则会明显不同。
 * 这里输出 64 bit 的十六进制，纯本地计算、不上传图片。
 *
 * 边界：算不出来（文件损坏 / 平台不支持）就返回空串，调用方退化为「不查社区、
 * 缓存沿用旧口径」，绝不因此让生成失败。
 */
import { nativeImage } from 'electron';

const W = 9;
const H = 8;

/** 把 BGRA 位图降采样成 (W+1)×H 灰度，再算 dHash */
export function dHashFromBitmap(bmp: Buffer, width: number, height: number): string {
  if (!bmp?.length || width <= 0 || height <= 0) return '';
  const gray = new Float64Array((W + 1) * H);
  const at = (x: number, y: number): number => {
    // 采样点映射到原图中心，避免边界取整偏差
    const sx = Math.min(width - 1, Math.max(0, Math.floor(((x + 0.5) / (W + 1)) * width)));
    const sy = Math.min(height - 1, Math.max(0, Math.floor(((y + 0.5) / H) * height)));
    const i = (sy * width + sx) * 4;
    const b = bmp[i] ?? 0;
    const g = bmp[i + 1] ?? 0;
    const r = bmp[i + 2] ?? 0;
    return 0.299 * r + 0.587 * g + 0.114 * b;
  };
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x <= W; x += 1) gray[y * (W + 1) + x] = at(x, y);
  }
  let hex = '';
  for (let y = 0; y < H; y += 1) {
    let nibble = 0;
    for (let x = 0; x < W; x += 1) {
      // 每行 9 个采样点产出 8 位；分成两组 4 位写成一个 nibble
      const bit = gray[y * (W + 1) + x] < gray[y * (W + 1) + x + 1] ? 1 : 0;
      nibble = (nibble << 1) | bit;
      if (x === 3 || x === 7) {
        hex += nibble.toString(16);
        nibble = 0;
      }
    }
  }
  return hex;
}

/** 从截图文件算题目键；失败返回空串 */
export function questionKeyFromScreenshot(filePath: string): string {
  try {
    const src = nativeImage.createFromPath(filePath);
    if (src.isEmpty()) return '';
    const size = src.getSize();
    const small = src.resize({ width: W + 1, height: H });
    const bmp = small.toBitmap();
    const hash = dHashFromBitmap(bmp, W + 1, H);
    return hash ? `dh:${hash}` : '';
  } catch {
    return '';
  }
}
