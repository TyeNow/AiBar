/**
 * fix22：实验台截图合成（3D 画面 + 标题 + 实时读数 → 一张 PNG）。
 *
 * ## 为什么需要它
 *
 * 实验台的「实时读数」是**叠在画布上的 DOM 覆盖层**（`.lab-hud`），不是画布内容。
 * 旧版导出的截图只走 `canvas.toBlob()`，因此图片里只有 3D 画面，读数全丢——
 * 老师把截图发到学习群，学生看到的是一根摆动的线，却看不到
 * 「周期 T = 2.01 s」「机械能 E = 0.49 J/kg」这些真正要讲的东西。
 *
 * 这里把两者合成到一张离屏 2D 画布上：
 *  - 左边原样贴 3D 渲染结果（按 devicePixelRatio，不放大不糊）；
 *  - 右上角画一张半透明读数卡（标题 / 学科 / 每条读数 / 当前时刻 t）。
 *
 * ## 为什么单独成文件
 *
 * 合成逻辑里有**纯计算**部分（读数排版、卡片高度、行位置），
 * 把它们抽成可测的纯函数，测试就不必真的开一个浏览器：
 *  - `layoutSnapshot()`：算出卡片宽高与每一行的 y 坐标（纯函数）；
 *  - `composeSnapshotBlob()`：真正画到 canvas（需要 DOM，浏览器里跑）。
 *
 * ## 尺寸约定
 *
 * WebGL 画布的 `width/height` 已经是**设备像素**（乘过 devicePixelRatio），
 * 所以一切排版都在「画布像素」这一层做，不做二次缩放；
 * 只有字号/圆角这类绝对长度按 `scale = width / 1200` 微调，
 * 保证 800px 的小窗和 2400px 的 4K 屏看起来一样协调。
 *
 * 颜色是硬编码十六进制（不读 CSS 变量）：canvas 2D 上下文读不到页面 CSS 变量，
 * 而且截图要脱离主题独立可读——深底白字在投影上最稳。
 */

import type { LabReadout } from '../../shared/lab-physics';

/** 合成截图需要的全部信息 */
export interface SnapshotInput {
  /** 实验标题 */
  title: string;
  /** 副标题：学科 · 来源 */
  subtitle: string;
  /** 实时读数（可为空：静态实验或模型没给读数） */
  readouts: readonly LabReadout[];
  /** 当前仿真时刻（秒） */
  t: number;
  /** 该实验是否随时间演化 */
  dynamic: boolean;
}

/** 读数卡的排版结果（纯计算，可单测） */
export interface SnapshotLayout {
  /** 卡片宽度（画布像素） */
  cardWidth: number;
  /** 卡片高度 */
  cardHeight: number;
  /** 卡片左上角 x / y */
  cardX: number;
  cardY: number;
  /** 每行读数的基线 y */
  rowY: readonly number[];
  /** 标题基线 y */
  titleY: number;
  /** 副标题基线 y */
  subtitleY: number;
  /** 底部时刻行的基线 y */
  timeY: number;
  /** 字号缩放系数（画布宽 / 1200） */
  scale: number;
}

/** 设计基准宽度：低于此宽度按 1 倍算，避免小窗里字号反而变大 */
const REF_WIDTH = 1200;

/** 读数卡的排版参数（克制，别把截图做成海报） */
const PAD = 14;
const TITLE_SIZE = 17;
const SUB_SIZE = 12;
const ROW_SIZE = 12.5;
const ROW_GAP = 19;
const CARD_MIN_W = 230;
const CARD_MAX_W = 340;

/** 把读数格式化成人读得懂的字符串（与 HUD 上的显示保持一致） */
export function formatSnapshotReadout(r: LabReadout): string {
  if (typeof r.value !== 'number') return String(r.value);
  if (!Number.isFinite(r.value)) return '—';
  return `${r.value.toFixed(r.digits ?? 2)}${r.unit ? ` ${r.unit}` : ''}`;
}

/** 估算一段中文/英文混排的像素宽度（中文按全角算） */
function measureText(s: string, fontSize: number): number {
  let units = 0;
  for (const ch of s) units += ch.charCodeAt(0) > 0x2e80 ? 1 : 0.55;
  return units * fontSize;
}

/**
 * 算出读数卡的位置与每行 y 坐标（纯函数，无 DOM 依赖）。
 *
 * 卡片宽度按最长的一行文案估算，并夹在 [CARD_MIN_W, CARD_MAX_W] 之间，
 * 避免一行短标题把卡片撑成半张图。
 */
export function layoutSnapshot(
  input: SnapshotInput,
  canvasWidth: number,
  canvasHeight: number,
): SnapshotLayout {
  const scale = canvasWidth >= REF_WIDTH ? canvasWidth / REF_WIDTH : 1;
  const pad = PAD * scale;
  const titleSize = TITLE_SIZE * scale;
  const subSize = SUB_SIZE * scale;
  const rowSize = ROW_SIZE * scale;
  const rowGap = ROW_GAP * scale;

  const rows = input.readouts.map(formatSnapshotReadout);
  const labels = input.readouts.map((r) => r.label);
  const widest = Math.max(
    measureText(input.title, titleSize),
    measureText(input.subtitle, subSize),
    ...rows.map((v, i) => measureText(`${labels[i] ?? ''}  ${v}`, rowSize)),
    120 * scale,
  );
  const cardWidth = Math.min(CARD_MAX_W * scale, Math.max(CARD_MIN_W * scale, Math.ceil(widest + pad * 2)));
  const cardHeight = Math.min(
    canvasHeight - 24,
    pad * 2 + titleSize + 6 * scale + subSize + (rows.length ? 10 * scale + rows.length * rowGap : 0) + 22 * scale,
  );
  const cardX = Math.max(8, canvasWidth - cardWidth - 12);
  const cardY = 12;

  let cursor = cardY + pad + titleSize;
  const titleY = cursor;
  const subtitleY = cursor + 6 * scale + subSize;
  cursor = subtitleY + (rows.length ? 10 * scale : 0);
  const rowY: number[] = [];
  for (const _ of rows) {
    cursor += rowGap;
    rowY.push(cursor);
  }
  const timeY = cursor + 6 * scale + rowSize;

  return { cardWidth, cardHeight, cardX, cardY, rowY, titleY, subtitleY, timeY, scale };
}

/**
 * 真正合成一张 PNG。
 *
 * 返回 null 表示「拿不到画布像素」（例如 WebGL 上下文丢失），
 * 调用方应给出可见的失败提示，而不是静默导出一张空白图。
 */
export async function composeSnapshotBlob(
  source: HTMLCanvasElement,
  input: SnapshotInput,
): Promise<Blob | null> {
  const w = source.width;
  const h = source.height;
  if (!w || !h) return null;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  if (!ctx) return null;

  // 1) 贴 3D 画面
  try {
    ctx.drawImage(source, 0, 0, w, h);
  } catch {
    return null;
  }

  const L = layoutSnapshot(input, w, h);
  const pad = PAD * L.scale;
  const font = (size: number, weight = ''): string =>
    `${weight} ${Math.round(size)}px "Microsoft YaHei", "PingFang SC", sans-serif`;

  // 2) 读数卡：半透明深底 + 细边（投影时白字压得住）
  ctx.save();
  ctx.fillStyle = 'rgba(8, 14, 28, 0.78)';
  ctx.strokeStyle = 'rgba(106, 169, 255, 0.45)';
  ctx.lineWidth = Math.max(1, Math.round(w / 900));
  const r = 10 * L.scale;
  const x = L.cardX;
  const y = L.cardY;
  const cw = L.cardWidth;
  const ch = L.cardHeight;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + cw, y, x + cw, y + ch, r);
  ctx.arcTo(x + cw, y + ch, x, y + ch, r);
  ctx.arcTo(x, y + ch, x, y, r);
  ctx.arcTo(x, y, x + cw, y, r);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // 3) 标题 / 副标题
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = font(TITLE_SIZE * L.scale, '700');
  ctx.fillText(input.title.slice(0, 40), x + pad, L.titleY);

  ctx.fillStyle = '#8ea4c4';
  ctx.font = font(SUB_SIZE * L.scale);
  ctx.fillText(input.subtitle.slice(0, 60), x + pad, L.subtitleY);

  // 4) 读数：标签左对齐，数值右对齐（对齐后一列数字，学生扫一眼就能比大小）
  ctx.font = font(ROW_SIZE * L.scale);
  input.readouts.forEach((row, i) => {
    const yRow = L.rowY[i] ?? 0;
    ctx.fillStyle = '#9fb4d4';
    ctx.fillText(row.label, x + pad, yRow);
    ctx.fillStyle = '#ffffff';
    ctx.font = font(ROW_SIZE * L.scale, '600');
    const v = formatSnapshotReadout(row);
    const vw = measureText(v, ROW_SIZE * L.scale);
    ctx.fillText(v, x + cw - pad - vw, yRow);
    ctx.font = font(ROW_SIZE * L.scale);
  });

  // 5) 当前时刻
  ctx.fillStyle = '#ffc46b';
  ctx.font = font(ROW_SIZE * L.scale);
  const timeText = input.dynamic ? `t = ${input.t.toFixed(2)} s` : '静态实验 · 拖动可自由旋转';
  ctx.fillText(timeText, x + pad, L.timeY);
  ctx.restore();

  return await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
}
