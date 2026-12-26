/**
 * wav.ts（v1.8.1 / D4）：PCM 拼接与 WAV 编码的公共实现。
 *
 * 这三个函数原先埋在 `components/Ball.tsx`（V1.5「文科听声」用），Composer 够不着，
 * 只好另走 Web Speech API —— 而 Electron 里拿不到 SpeechRecognition 构造器，
 * 于是「两条语音路径并存」：球能听、输入框不能听。此处整段搬移（函数体一字未改），
 * 让球听声与输入框语音输入共用同一份编码实现，从此只有一条语音路径。
 *
 * 纯函数、零依赖：只做 Float32 样本 → 16-bit PCM 单声道 WAV 的字节级封装。
 */

/**
 * 把多段音频切片按顺序拼接成单声道 Float32 样本。
 * @param chunks 音频切片（每段长度可变）
 * @param totalLen 所有切片样本数之和（调用方累计，避免二次遍历）
 * @returns 新分配的连续样本数组
 */
export function concatSamples(chunks: Float32Array[], totalLen: number): Float32Array {
  const out = new Float32Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * 写 ASCII 字符串到 DataView（WAV 头部的 FourCC 字段用）。
 * @param view 目标视图
 * @param offset 起始字节偏移
 * @param str 只允许 ASCII 的标记串（RIFF / WAVE / fmt  / data）
 */
export function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
}

/**
 * 16-bit PCM 单声道 WAV 编码 → data URL（`voice.transcribe` 的入参格式）。
 * @param samples Float32 样本（-1..1，越界会被夹取）
 * @param sampleRate 采样率（取自 AudioContext.sampleRate）
 * @returns `data:audio/wav;base64,...`
 */
export function encodeWav(samples: Float32Array, sampleRate: number): string {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const CHUNK = 0x2000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}
