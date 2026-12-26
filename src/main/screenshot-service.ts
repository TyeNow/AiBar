/**
 * ScreenshotService（M3）：框选/整屏截图。
 * desktopCapturer 按屏取源 → NativeImage.crop（按 thumbnail 实际尺寸比例换算）→ 存 PNG。
 * 受保护 / 纯色画面启发式：不再直接抛错判失败，改为仍返回截图并做诊断标注（老师高频的
 * 白底 PPT / 纯色背景不该被当成「受保护，无法截取」而静默失败）。
 */
import { desktopCapturer, screen } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import { IPC } from '../shared/types';
import type { Attachment, Rect } from '../shared/types';

export class ScreenshotService {
  private filesDir = '';

  init(): void {
    this.filesDir = path.join(app.getPath('userData'), 'aibar-files');
    fs.mkdirSync(this.filesDir, { recursive: true });
  }

  async capture(displayId: number, rect: Rect | null): Promise<Attachment> {
    const display = screen.getAllDisplays().find((d) => d.id === displayId) ?? screen.getPrimaryDisplay();
    const { x, y, width, height } = display.bounds;
    let sources: Awaited<ReturnType<typeof desktopCapturer.getSources>>;
    try {
      sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: Math.round(width * display.scaleFactor), height: Math.round(height * display.scaleFactor) },
      });
    } catch (err) {
      // 无源 / 权限被拒时给出可读中文原因，别把底层英文异常直接抛给老师
      throw new Error(
        `屏幕截图失败：无法枚举屏幕源（${err instanceof Error ? err.message : String(err)}）。请检查系统是否授予 AiBAR「屏幕录制 / 截屏」权限。`,
      );
    }
    if (!sources || sources.length === 0) {
      throw new Error('屏幕截图失败：系统未返回任何可捕获的屏幕源，请检查屏幕录制 / 截屏权限，或显示器是否已连接。');
    }
    // 按 display_id 匹配；匹配不到则取第一屏
    const source = sources.find((s) => String(s.display_id) === String(display.id)) ?? sources[0];
    let image = source.thumbnail;
    const srcSize = image.getSize();
    if (srcSize.width < 1 || srcSize.height < 1) {
      throw new Error('屏幕截图失败：捕获到的屏幕源没有可用的画面数据（缩略图为空）。');
    }
    if (rect) {
      /**
       * crop 不能再用 `display.bounds × scaleFactor` 直接换算：desktopCapturer 返回的 thumbnail
       * 实际尺寸未必等于请求值（缩放取整 / 系统夹取 / 高分屏 DPI 都会让它偏几像素），
       * 用假定的 scale 去 crop 会整体错位。改按「thumbnail 真实尺寸 : bounds」的比例换算，
       * 并把 crop 矩形夹进图片范围内，避免越界抛错。
       */
      const sx = width > 0 ? srcSize.width / width : 1;
      const sy = height > 0 ? srcSize.height / height : 1;
      let cx = Math.round((rect.x - x) * sx);
      let cy = Math.round((rect.y - y) * sy);
      let cw = Math.round(rect.width * sx);
      let ch = Math.round(rect.height * sy);
      cx = Math.max(0, Math.min(cx, Math.max(0, srcSize.width - 1)));
      cy = Math.max(0, Math.min(cy, Math.max(0, srcSize.height - 1)));
      cw = Math.max(1, Math.min(cw, srcSize.width - cx));
      ch = Math.max(1, Math.min(ch, srcSize.height - cy));
      image = image.crop({ x: cx, y: cy, width: cw, height: ch });
    }
    // 受保护 / 纯色画面：不再直接判失败。白底 PPT、纯色背景图、大面积留白都是老师高频场景，
    // 过去被误判成「该区域受保护，无法截取」而静默失败。现在仍返回截图，只做诊断标注。
    if (this.isSolidColor(image)) {
      console.warn('[ScreenshotService] 截图疑似纯色 / 近黑画面（可能为受保护内容），已按正常截图返回并标注');
    }
    const png = image.toPNG();
    const id = randomUUID();
    const fileName = `${id}_screenshot.png`;
    const filePath = path.join(this.filesDir, fileName);
    await fs.promises.writeFile(filePath, png);
    const att: Attachment = {
      id,
      kind: 'screenshot',
      name: `截图_${this.stamp()}.png`,
      path: filePath,
      size: png.length,
      width: image.getSize().width,
      height: image.getSize().height,
      createdAt: Date.now(),
    };
    return att;
  }

  /**
   * 受保护画面启发式：**只把「近全黑且几乎完全一致」当疑似受保护**，且仅用于诊断标注。
   *
   * V1.0.0-alpha 审查查出的**阻塞缺陷**：原实现是「抽样 5 点颜色完全相同 → 判定受保护」，
   * 而它不区分是什么颜色 —— 于是**纯白的 PPT 幻灯片页**（白底、无图，抽 5 点全白）
   * 会被判成「该区域受保护，无法截取」。
   *
   * 老师最高频的场景恰恰是「一页白底幻灯片 → 点提问」，而这条路径上的失败还被渲染层
   * 空 catch 吞掉了（见 ScreenshotOverlay），表现就是：点「提问」什么都没发生。
   *
   * 现在 call site 不再因纯色抛错（仍返回截图）。这里进一步把判据收紧到只有
   * **近全黑（每通道 ≤ 12）且彼此几乎一致（≤ 4）** 才报警，最大限度减少误报：
   * 白底 / 彩色 / 灰底 / 近黑但有内容（黑底白字）一律当正常画面。
   */
  private isSolidColor(image: Electron.NativeImage): boolean {
    const size = image.getSize();
    if (size.width < 4 || size.height < 4) return false;
    const buf = image.toBitmap(); // RGBA/BGRA 行优先
    const stride = size.width * 4;
    const sample = (sx: number, sy: number): [number, number, number] => {
      const i = sy * stride + sx * 4;
      return [buf[i], buf[i + 1], buf[i + 2]];
    };
    const points: Array<[number, number]> = [
      [0, 0],
      [Math.floor(size.width / 2), Math.floor(size.height / 2)],
      [size.width - 1, size.height - 1],
      [Math.floor(size.width / 3), Math.floor(size.height / 3)],
      [Math.floor((size.width * 2) / 3), Math.floor((size.height * 2) / 3)],
    ];
    const colors = points.map(([sx, sy]) => sample(sx, sy));
    /** 近黑阈值：比旧值 24 更严，避免深灰 / 暗色主题界面被误判 */
    const NEAR_BLACK = 12;
    const allDark = colors.every(([r, g, b]) => r <= NEAR_BLACK && g <= NEAR_BLACK && b <= NEAR_BLACK);
    if (!allDark) return false; // 白底 / 彩色 / 灰底 一律当正常画面
    /** 还要彼此几乎一致（阈值比旧值 8 更严），避免「黑底上有一个亮点」被当成疑似受保护 */
    const [r0, g0, b0] = colors[0];
    return colors.every(([r, g, b]) => Math.abs(r - r0) <= 4 && Math.abs(g - g0) <= 4 && Math.abs(b - b0) <= 4);
  }

  private stamp(): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }
}
