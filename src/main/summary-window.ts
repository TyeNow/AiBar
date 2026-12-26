/**
 * summary-window.ts —— N13 摘要浮窗（独立窗口，**不复用实况窗**）。
 *
 * ## 为什么必须是新窗口（用户明确要求「重构，不是实况窗」）
 *
 * 实况窗的生命周期是「打开就一直在」，它承担会话管理、侧栏、历史抽屉；
 * 摘要是「有内容才冒出来、4 秒后自己消失」的一次性提示。
 * 两者在焦点策略（实况窗要能输入 / 摘要绝不能抢焦点）、生命周期、store 上都相反，
 * 硬塞进同一个窗口，结果只会是两边都变难改。
 *
 * ## 三条实现原则（都是「不打扰课堂」的直接推论）
 *
 * 1. **`focusable: false` + `showInactive()`**：老师正在放映 PPT，弹一条摘要把焦点抢走，
 *    等于他的翻页笔/键盘操作全失效——这是最不能犯的错。
 * 2. **不占任务栏、不进 Alt+Tab**：`skipTaskbar: true`。
 * 3. **`alwaysOnTop` 用 'floating' 而不是 'screen-saver'**：许可弹窗必须永远压在摘要之上，
 *    摘要一旦用了最高层级，老师可能看不到"要不要授权"那个必须回答的问题。
 *
 * ## 单例 + 更新而非新建
 *
 * 同一时刻只允许一个摘要窗。重复 show 只更新内容并重置自动收起计时，
 * 不新开窗口——否则改写一次课件可能冒出三四个浮窗叠在一起。
 */
import { BrowserWindow, screen } from 'electron';
import type { SummaryPayload } from '../shared/types';

const WIDTH = 360;
/** 高度按内容自适应，但夹在 [120, 420]：再矮会裁字，再高就盖住板书 */
const MIN_H = 120;
const MAX_H = 420;
const GAP = 12;
const EDGE = 16;
const DEFAULT_AUTO_HIDE_MS = 4000;

export interface SummaryWindowDeps {
  preloadPath: string;
  /** 复用 WindowManager 的 loadRole（它统一处理 dev/prod 两种 URL 形态） */
  loadRole(win: BrowserWindow): void;
  /** 球的真实矩形（用于贴球定位）；拿不到时退到屏幕右下角 */
  ballRect(): { x: number; y: number; width: number; height: number } | null;
  /** 摘要窗里的动作回调（看明细 / 撤销这次 / 知道了） */
  onAction(action: SummaryAction): void;
}

export type SummaryAction = 'detail' | 'undo' | 'dismiss';

export class SummaryWindowManager {
  private win: BrowserWindow | null = null;
  private hideTimer: NodeJS.Timeout | null = null;
  /** 当前内容的指纹：相同内容重复 show 不重置计时，避免"永远收不起来" */
  private lastFingerprint = '';
  private payload: SummaryPayload | null = null;

  constructor(private readonly deps: SummaryWindowDeps) {}

  /** 当前是否开着（供 ipc 判断要不要新建） */
  isOpen(): boolean {
    return this.win !== null && !this.win.isDestroyed();
  }

  getPayload(): SummaryPayload | null {
    return this.payload;
  }

  /**
   * 显示/更新一条摘要。
   *
   * @param payload 内容；`lines` 为空时**直接不弹**（用户明确要求"无内容不弹"）
   */
  show(payload: SummaryPayload): void {
    if (!payload || !Array.isArray(payload.lines) || payload.lines.length === 0) {
      this.hide();
      return;
    }
    this.payload = payload;
    const win = this.ensureWindow();
    this.positionNearBall(win);
    win.setSize(WIDTH, this.estimateHeight(payload), false);
    try {
      win.webContents.send('aibar:summary:show', payload);
    } catch {
      // 窗口刚建、渲染层还没订阅：等 did-finish-load 后再补一次
      win.webContents.once('did-finish-load', () => {
        try {
          win.webContents.send('aibar:summary:show', payload);
        } catch {
          /* 忽略 */
        }
      });
    }
    if (!win.isVisible()) win.showInactive();
    this.scheduleHide(payload, false);
  }

  /** 渲染层上报真实高度后重排窗口（高度夹在 [120,420]） */
  resize(height: number): void {
    if (!this.isOpen()) return;
    const h = Math.min(MAX_H, Math.max(MIN_H, Math.round(Number(height) || MIN_H)));
    const win = this.win as BrowserWindow;
    const b = win.getBounds();
    if (b.height === h) return;
    win.setBounds({ x: b.x, y: b.y, width: WIDTH, height: h });
  }

  hide(): void {
    this.clearTimer();
    this.payload = null;
    this.lastFingerprint = '';
    if (this.win && !this.win.isDestroyed()) {
      try {
        this.win.hide();
      } catch {
        /* 忽略 */
      }
    }
  }

  destroy(): void {
    this.clearTimer();
    if (this.win && !this.win.isDestroyed()) {
      try {
        this.win.destroy();
      } catch {
        /* 忽略 */
      }
    }
    this.win = null;
  }

  private clearTimer(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  /**
   * 自动收起。
   *
   * 两个细节：
   * - 同一份内容（指纹相同）再次 show **不重置计时**——否则状态广播每来一次就续命一次，
   *   窗口永远收不起来；
   * - `autoHideMs === 0` 表示常驻（设置里可选），此时不起定时器。
   */
  private scheduleHide(payload: SummaryPayload, force: boolean): void {
    const fp = JSON.stringify({ t: payload.title, l: payload.lines, r: payload.recommendation ?? '' });
    const same = fp === this.lastFingerprint;
    this.lastFingerprint = fp;
    if (!force && same && this.hideTimer) return;
    this.clearTimer();
    const ms = typeof payload.autoHideMs === 'number' ? payload.autoHideMs : DEFAULT_AUTO_HIDE_MS;
    if (ms <= 0) return; // 常驻
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      if (this.win && !this.win.isDestroyed()) this.win.hide();
    }, Math.min(10000, Math.max(2000, ms)));
  }

  /** 高度估算：标题 32 + 每行 22 + 推荐 40 + 动作栏 44 + 内边距 24 */
  private estimateHeight(p: SummaryPayload): number {
    const lines = Math.min(3, p.lines.length);
    let h = 32 + lines * 22 + 44 + 24;
    if (p.recommendation) h += 40;
    if (p.footnote) h += 18;
    return Math.min(MAX_H, Math.max(MIN_H, h));
  }

  private ensureWindow(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      width: WIDTH,
      height: MIN_H,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      // 不占任务栏、不进 Alt+Tab（它是"看一眼就走"的浮层，不是可以切回来的界面）
      skipTaskbar: true,
      // 关键：不抢焦点
      focusable: false,
      alwaysOnTop: true,
      show: false,
      hasShadow: false,
      webPreferences: {
        preload: this.deps.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        // 窗口可能长时间隐藏，别让渲染层被节流到收不到内容更新
        backgroundThrottling: false,
      },
    });
    // 'floating' 而非 'screen-saver'：许可弹窗必须压在摘要之上（见文件头）
    win.setAlwaysOnTop(true, 'floating');
    win.on('closed', () => {
      this.win = null;
    });
    this.deps.loadRole(win);
    this.win = win;
    return win;
  }

  /**
   * 贴球定位：优先球的右下，放不下改左下，再不行改上方，最后退回屏幕右下角。
   *
   * 为什么要四步兜底：球可以被拖到任意角落，且用户的屏幕尺寸/任务栏位置各不相同。
   * 只做"右下"会在球贴右下角时把摘要推出屏幕外——那时老师看到的是"弹了一下就没了"。
   */
  private positionNearBall(win: BrowserWindow): void {
    const ball = this.deps.ballRect();
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const wa = display.workArea;
    const h = this.estimateHeight(this.payload ?? { title: '', lines: [''] } as SummaryPayload);
    const w = WIDTH;

    if (!ball) {
      const x = Math.round(wa.x + wa.width - w - EDGE);
      const y = Math.round(wa.y + wa.height - h - EDGE);
      win.setBounds({ x, y, width: w, height: h });
      return;
    }

    const clampX = (v: number): number => Math.min(wa.x + wa.width - w - EDGE, Math.max(wa.x + EDGE, v));
    const clampY = (v: number): number => Math.min(wa.y + wa.height - h - EDGE, Math.max(wa.y + EDGE, v));

    let x = ball.x + ball.width + GAP;
    let y = ball.y + ball.height + GAP;
    // 右边放不下 → 左边
    if (x + w > wa.x + wa.width - EDGE) x = ball.x - w - GAP;
    // 下面放不下 → 上面
    if (y + h > wa.y + wa.height - EDGE) y = ball.y - h - GAP;
    win.setBounds({ x: clampX(x), y: clampY(y), width: w, height: h });
  }
}
