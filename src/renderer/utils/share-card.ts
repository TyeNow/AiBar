/**
 * share-card.ts（V1.3 分享卡片）：把一段问答一键生成精美长图，发群 / 发朋友圈。
 *
 * 实现口径：纯 Canvas 手绘，**不引 html2canvas / dom-to-image 等大依赖**
 * （本机代理拉大包极慢，且这些库在透明 / backdrop-filter 场景下经常花屏）。
 * 中文换行按字符断行（CJK）+ 按空格断行（拉丁），保证中英混排不乱。
 */
export interface ShareCardInput {
  /** 提问（可为空） */
  question?: string;
  /** 回答正文 */
  answer: string;
  /** 助手名称 */
  assistant?: string;
}

interface Theme {
  bg: string;
  bgAccent: string;
  text: string;
  textSub: string;
  accent: string;
  hairline: string;
}

const W = 680;
const PAD = 44;
const MAX_W = W - PAD * 2;

function themeFromDocument(): Theme {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string, fb: string): string => {
    const x = cs.getPropertyValue(n).trim();
    return x || fb;
  };
  return {
    bg: v('--surface', '#ffffff'),
    bgAccent: v('--surface-2', '#f7f7f5'),
    text: v('--text-1', '#17181c'),
    textSub: v('--text-3', '#9aa0a8'),
    accent: v('--accent', '#b9893f'),
    hairline: v('--hairline-strong', 'rgba(23,24,28,0.16)'),
  };
}

/** 按像素宽度断行（CJK 逐字、拉丁按词） */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (!para) {
      out.push('');
      continue;
    }
    let line = '';
    // 拉丁词用「词 + 空格」为最小单元，CJK 逐字
    const tokens = para.match(/[A-Za-z0-9._'/-]+\s*|\s+|[^\s]/g) ?? [];
    for (const tk of tokens) {
      const test = line + tk;
      if (ctx.measureText(test).width > maxW && line) {
        out.push(line.replace(/\s+$/, ''));
        line = /^\s+$/.test(tk) ? '' : tk;
      } else {
        line = test;
      }
    }
    if (line.replace(/\s+$/, '')) out.push(line.replace(/\s+$/, ''));
  }
  return out;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * 生成分享卡片 PNG。
 * @returns PNG Blob；失败时抛错（调用方应给可见提示）
 */
export async function renderShareCard(input: ShareCardInput): Promise<Blob> {
  const t = themeFromDocument();
  const measure = document.createElement('canvas').getContext('2d');
  if (!measure) throw new Error('当前环境不支持 Canvas，无法生成分享卡片');

  const FONT_BODY = "15px 'Segoe UI Variable Text','Segoe UI','Microsoft YaHei UI','PingFang SC',system-ui,sans-serif";
  const LINE_H = 25;

  measure.font = FONT_BODY;
  const qLines = input.question ? wrap(measure, input.question, MAX_W - 24) : [];
  const aLines = wrap(measure, input.answer, MAX_W);

  const qH = qLines.length ? qLines.length * LINE_H + 34 : 0;
  const H = 150 + qH + aLines.length * LINE_H + 96;

  const canvas = document.createElement('canvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前环境不支持 Canvas，无法生成分享卡片');
  ctx.scale(dpr, dpr);

  // 底：暖色柔光斑 + 本体
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, t.bg);
  g.addColorStop(1, t.bgAccent);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const halo = ctx.createRadialGradient(W * 0.24, 40, 0, W * 0.24, 40, 260);
  halo.addColorStop(0, t.accent);
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalAlpha = 0.1;
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 1;

  // 卡体
  roundRect(ctx, 18, 18, W - 36, H - 36, 22);
  ctx.fillStyle = t.bg;
  ctx.fill();
  ctx.strokeStyle = t.hairline;
  ctx.lineWidth = 1;
  ctx.stroke();

  let y = 66;

  // 品牌行
  ctx.fillStyle = t.accent;
  ctx.beginPath();
  ctx.arc(PAD + 7, y - 5, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = "600 17px 'Segoe UI Variable Text','Segoe UI','Microsoft YaHei UI',system-ui,sans-serif";
  ctx.fillStyle = t.text;
  ctx.fillText(input.assistant || 'AiBAR', PAD + 24, y);

  y += 18;
  ctx.strokeStyle = t.hairline;
  ctx.beginPath();
  ctx.moveTo(PAD, y);
  ctx.lineTo(W - PAD, y);
  ctx.stroke();
  y += 30;

  // 提问块
  if (qLines.length) {
    ctx.font = "600 13px 'Segoe UI Variable Text','Segoe UI','Microsoft YaHei UI',system-ui,sans-serif";
    ctx.fillStyle = t.accent;
    ctx.fillText('问', PAD, y);
    y += 24;
    ctx.font = FONT_BODY;
    ctx.fillStyle = t.text;
    for (const ln of qLines) {
      ctx.fillText(ln, PAD, y);
      y += LINE_H;
    }
    y += 14;
  }

  // 回答块
  ctx.font = "600 13px 'Segoe UI Variable Text','Segoe UI','Microsoft YaHei UI',system-ui,sans-serif";
  ctx.fillStyle = t.accent;
  ctx.fillText('答', PAD, y);
  y += 24;
  ctx.font = FONT_BODY;
  ctx.fillStyle = t.text;
  for (const ln of aLines) {
    ctx.fillText(ln, PAD, y);
    y += LINE_H;
  }

  // 页脚
  ctx.strokeStyle = t.hairline;
  ctx.beginPath();
  ctx.moveTo(PAD, H - 62);
  ctx.lineTo(W - PAD, H - 62);
  ctx.stroke();
  ctx.font = "12px 'Segoe UI Variable Text','Segoe UI','Microsoft YaHei UI',system-ui,sans-serif";
  ctx.fillStyle = t.textSub;
  ctx.fillText(new Date().toLocaleString('zh-CN'), PAD, H - 40);
  ctx.textAlign = 'right';
  ctx.fillText('由 AiBAR 生成', W - PAD, H - 40);
  ctx.textAlign = 'left';

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('生成图片失败'))), 'image/png');
  });
}

/** 生成并直接触发下载 */
export async function downloadShareCard(input: ShareCardInput): Promise<void> {
  const blob = await renderShareCard(input);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `AiBAR-分享卡片-${Date.now()}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
