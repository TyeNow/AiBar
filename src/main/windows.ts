/**
 * WindowManager：全部窗口角色总管（8 类：ball / minibar / live / overlay / settings / sticky / toast / board）。
 * V1.8.4：划词气泡（bubble）已整体移除，不再有任何窗口会因选中文字而浮出。
 * V1.8.4 收尾：主动推送建议条（nudge）外壳已整体移除，球不再「游动」去拍肩膀。
 * 球窗常驻；其余懒创建、隐藏不销毁（状态保留）。停靠 morph 由主进程改尺寸 + 广播 dock:changed 驱动。
 * 每屏位置记忆（E7）：ballPositions / liveBounds 按 displayId 存 app-state。
 *
 * V1.9（悬停不再动窗口几何）：
 * - 球窗**从一开始就是大窗**：W = max(BALL_WIN_MIN_W, ballSize)、H = ballSize + DOCK_H。
 *   悬停只切 CSS（渲染层坞显隐），主进程在悬停路径（ballHover / dockPreview）上
 *   **不再调用 setBounds / setSize / setPosition** —— 这是用户反复投诉
 *   「鼠标移上去球就偏离/隐藏」的根因，整条 resize 路径已删除。
 * - 球在大窗里的位置由**坞朝向**决定：朝下 → 球贴窗口左上角；朝上 → 球贴窗口左下角（差一个 DOCK_H）。
 *   朝向只在「创建 / 拖动结束 / 贴边 / 解除停靠 / 显示器变化」时定一次，悬停期间不变。
 * - 几何换算只有一处真源：窗口位置 = 球位置 − ballWinOffset()，反之亦然；
 *   窗口矩形一律经 IPC 回传（DOCK_CHANGED.bounds / move-ball 返回值）告诉渲染层，绝不让渲染层猜。
 * - 贴边细线：窗厚 12px（LINE_HIT_THICK）作为命中/悬停热区，视觉 4px 细条由渲染层画在窗内居中，
 *   贴边位置与旧版像素一致。
 *
 * V1.9.1 球窗点击穿透（补 V1.9 的副作用）：
 * - 球窗固定为「大窗」（W=max(280,ballSize)、H=ballSize+DOCK_H），球只占 96×96，
 *   剩下那圈透明区在「不穿透」时会吞掉桌面点击（老师点桌面图标 / 浏览器标签「点不动」）。
 *   所以球窗**默认穿透**：`setIgnoreMouseEvents(true, { forward: true })`（与 toast / board 同一范式）。
 * - 只有渲染层按 **DOM 命中**（球体 / 展开的坞 / 细线 12px 热区 / 图解面板）判断「指针真的在
 *   可交互物上」时才关穿透；拖拽期间强制关穿透。判定一律在渲染层做，主进程不算屏幕坐标。
 * - 本类只负责「执行 + 状态广播」：`setBallClickThrough` 是唯一改状态的入口，
 *   `resetBallClickThrough` 是**兜底恢复穿透**的统一出口（hide/show、显示器变化、贴边/解除贴边、
 *   拖动结束、改尺寸、窗口 show/hide 事件全部走它）。宁可多发一次穿透，也绝不卡在「不可点」。
 */
import { BrowserWindow, screen, shell } from 'electron';
import path from 'node:path';
import { execFile } from 'node:child_process';
import {
  IPC,
  type BallClickThroughState,
  type BallWinRect,
  type WindowRole,
  type Edge,
  type BallPlacement,
  type QuoteRef,
  type BallStatusState,
  type LessonConsentRequest,
  type LabSession,
} from '../shared/types';
import { LINE_LENGTH, LINE_HIT_THICK, computeLineWindowRect, computeRestoreBallRect, clampToWorkArea, isEdge, LINE_INSET } from '../shared/ball-geometry';
import type { StoreService } from './store';

const PRELOAD_PATH = path.join(__dirname, '../preload/preload.js');
const BALL_SIZE = 96;
/**
 * V1.8.7 贴边细线几何 —— **唯一真源在 shared/ball-geometry.ts**（与渲染层 CSS 同源）。
 * 这里只做转引，避免主进程与渲染层各自写一份数值后悄悄漂移。
 *
 * 口径：视觉细条 8 DIP 厚、长 120 DIP，外沿恒距工作区边 4 DIP；
 * 热区窗口 24 DIP 厚，**多出来的厚度一律向屏幕内侧生长**（向外生长会出界）。
 */
/**
 * V1.9 悬停坞区高度：球窗高 = ballSize + DOCK_H。
 * 坞朝下时这条空间在球下方，朝上时在球上方（渲染层 Ball.tsx 的 DOCK_H 必须与此一致）。
 */
const DOCK_H = 80;
/** V1.9 球窗（大窗）最小宽度：容纳 2×2 技能坞（78px）+ 左右留白 */
const BALL_WIN_MIN_W = 280;
/**
 * 实况窗最小尺寸（V1.6 resize-live 与原生边缘缩放的下限，避免缩到看不见/布局崩坏）。
 * 取值与渲染层 LiveWindow.tsx 的 MIN_W / MIN_H 完全一致（380×480），
 * 保证「渲染层夹一次 + 主进程再夹一次」得到同一个下限，不会出现两层下限打架。
 */
const MIN_LIVE_W = 380;
const MIN_LIVE_H = 480;
/** V1.6 统一通知浮层窗尺寸（右上角常驻，360 宽足够承载单行标题 + 两行正文 + 操作按钮） */
const TOAST_W = 360;
const TOAST_PAD = 16;
/** V1.7 大屏通知条：宽度取「一体机常见 1920 宽的 44%」，底边距留足以免压住任务栏/工具栏 */
const BOARD_W = 860;
const BOARD_PAD = 56;
/**
 * V1.10 本节课许可协议窗尺寸：与 LessonConsent.css 的排版预算严格绑定。
 *
 * 520×340 是产品与设计按「4 处 gap + 三段文案 + 按钮行」逐像素算过的高度（见该 css 顶部注释），
 * 其中预留了 ~25px 余量。因此这个窗口**不可缩放**：一旦被用户拖大/拖小，
 * 排版预算立刻失效（要么出现滚动条，要么文案被裁）。改尺寸必须同时改那份预算。
 */
const CONSENT_W = 520;
const CONSENT_H = 340;
/**
 * Valpha-fix8：实验台改成**右侧边栏**（老师原话：「我想要的效果最好是一个类似于实况窗、边栏，
 * 这种就可以了」「你是直接多了一个弹窗」）。
 *
 * 为什么不是继续用 1100×720 的大窗：
 * - 大窗一开就挡住半块 PPT，老师讲课时要不停挪它；
 * - 它会抢焦点 —— PowerPoint 放映中点一下别处，放映就退到编辑界面，这比挡住更糟。
 *
 * 边栏口径：宽 448（够放 3D 画布 + 一组参数），高 = 工作区高 − 24，贴屏幕右侧。
 * 宽度仍可拖（380–1200）：拖到 900 以上 CSS 会自动切回三栏，想精修时不必换窗口。
 */
const LAB_W = 448;
/** 边栏高度按工作区夹取；这个值只在小工作区兜底，实际优先用 `workArea.height - 24` */
const LAB_H = 900;
/** 边栏离屏幕边缘的留白（视觉上"浮"起来，不是贴死在边上） */
const LAB_DOCK_GAP = 12;

/** 数值夹取到 [min, max]（max 小于 min 时退化为 min） */
function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

export class WindowManager {
  private ball: BrowserWindow | null = null;
  private minibar: BrowserWindow | null = null;
  /** 待下发的引用（贴边拖文字调出快问快答时）：等新迷你条 ready 后再广播，避免广播早于渲染进程订阅而丢失 */
  pendingMinibarQuote: QuoteRef | undefined = undefined;
  pendingStickyText: string | undefined = undefined;
  private live: BrowserWindow | null = null;
  private settings: BrowserWindow | null = null;
  /** Valpha-fix5：3D 实验台（懒创建；关掉后重开会按 pendingLabSpec 恢复上一次实验） */
  private lab: BrowserWindow | null = null;
  /** 最近一次下发的实验规格：供 did-finish-load 补发与 LAB_GET_SPEC 首帧拉取 */
  private pendingLabSpec: LabSession | null = null;
  /** V1.3 桌面便签窗 */
  private sticky: BrowserWindow | null = null;
  /** V1.6 统一通知浮层窗（常驻、默认隐藏；承载所有后台任务的状态/错误/成功反馈，保证必定可见） */
  private toast: BrowserWindow | null = null;
  /**
   * V1.7 大屏通知条（常驻、默认隐藏）：把 AiBAR 变成教室信息的生产者——
   * 下节实验课器材清单、临时调课提醒等反向推到一体机 / 教室大屏。
   */
  private board: BrowserWindow | null = null;
  /**
   * V1.10 本节课许可协议窗（常驻、默认隐藏、懒创建）。
   * 与 toast / board 同范式：**隐藏不销毁**，下次弹同一节课的协议直接复用，
   * 避免每次都重建渲染进程（一次重建 ≈ 200ms 白屏，正好撞在老师开 PPT 的那一刻）。
   */
  private consent: BrowserWindow | null = null;
  /**
   * 「这个窗口欠渲染层的那次提问」。
   *
   * 为什么需要：许可窗懒创建，第一次弹时窗口刚建、渲染层还没订阅 `CONSENT_SHOW`，
   * 立刻 send 必丢（与截图蒙层/命令面板同一个时序坑）。这里留一份，
   * `did-finish-load` 之后再补发一次；渲染层另有 `CONSENT_PENDING` 主动拉一次兜底。
   */
  private pendingConsent: LessonConsentRequest | null = null;
  /** 原始启用状态只记一次；回答后恢复，不能误启用本来已禁用的窗口。 */
  private readonly consentDisabledWindows = new Map<BrowserWindow, boolean>();
  private consentFocusQueued = false;
  /**
   * V1.8.7：许可协议窗等待答复期间收到的「打开聊天窗」请求。
   * 许可窗优先（用户正在做决定，不能被抢断），答复后再兑现这一次请求。
   */
  private livePendingAfterConsent = false;
  private overlays: BrowserWindow[] = [];
  private fgCache = { name: '未知应用', at: 0 };
  private dockedEdge: Edge | null = null;
  /**
   * V1.8.7：停靠时球所在显示器的 id。
   * 解除停靠时据此回到**同一块屏**——旧实现按球中心找最近屏，细线贴在屏幕最边时球中心会落到
   * 邻屏去，于是「点一下细线，球却跳到隔壁显示器」。
   */
  private dockedDisplayId: number | null = null;
  /**
   * 球体视觉位置 = **球在屏幕上的左上角**（V1.9 起这是全局唯一的位置真源）。
   * 窗口位置 = 球位置 − ballWinOffset()；球位置 = 窗口位置 + ballWinOffset()。
   * 停靠细线态下它表示细线窗（= 锚点）的左上角，此时偏移恒为 (0,0)。
   */
  private ballVisual: { x: number; y: number } = { x: 0, y: 0 };
  /** 已落盘的球位置（避免 moved 事件重复写盘） */
  private ballSaved: { x: number; y: number } | null = null;
  /**
   * V1.9 坞朝向：球在屏幕上半部 → 'below'（坞朝下，球贴窗口左上角）；
   * 下半部 → 'above'（坞朝上，球贴窗口左下角）。
   * **只在创建 / 拖动结束 / 贴边 / 解除停靠 / 显示器变化时定一次**，悬停期间绝不改变
   * （否则坞会在鼠标下面上下翻，球也会跟着跳）。
   */
  private ballDockSide: 'below' | 'above' = 'below';
  /** V1.6 实况窗尺寸落盘防抖（拖动缩放期间会连续下发 resize-live，避免每次都写盘） */
  private livePersistTimer: NodeJS.Timeout | null = null;
  /**
   * fix4：最近一次应用到 live 窗口的 skipTaskbar 值。
   * 设置写回（打字/滑块）会高频触发 SETTINGS_CHANGED 广播，用它避免重复下发原生调用。
   */
  private liveSkipTaskbarApplied: boolean | null = null;
  /** 球静止尺寸（滑块 48..160）；窗口创建初始用 BALL_SIZE，用户改尺寸后经 IPC 更新 */
  private ballSize = BALL_SIZE;
  /**
   * V1.9.1 球窗是否处于**穿透**状态（true = 穿透，鼠标事件落到下面的桌面/应用）。
   *
   * 这是穿透状态的唯一真源：只在 `applyBallClickThrough` 里被写，且每次真正改变都广播
   * `IPC.BALL_CLICK_THROUGH` 给渲染层做镜像校正（避免渲染层误以为自己已经发对而不再发）。
   * 初值就是 true —— 球窗从创建第一帧起就不该吞桌面点击。
   */
  private ballThrough = true;
  /**
   * R08 触摸专项：本机是触摸设备 → **永久**不允许球窗穿透（一旦置位不再复位）。
   *
   * 为什么必须这么硬：`setIgnoreMouseEvents(true, {forward:true})` 在 Windows 上等价于
   * `WS_EX_TRANSPARENT`，那是系统命中测试层面的「跳过这个窗口」，**对所有指针类型生效**。
   * `forward: true` 只补投 WM_MOUSEMOVE，补不了 WM_POINTER —— 触摸设备上窗口一旦穿透，
   * 手指按下连 pointerdown 都收不到，渲染层也就永远没有机会把穿透关掉（死循环）。
   * 于是「鼠标能拖、手指拖不动」。渲染层检测到 `navigator.maxTouchPoints > 0` 后
   * 用 reason='touch-device' 调一次，这里把它锁成「永不穿透」。
   */
  private ballTouchPinned = false;

  constructor(private store: StoreService) {}

  init(): void {
    this.createBall();
    this.createToast();
    this.createBoard();
    // E7 多屏跟随：显示器增删 / 分辨率变化时，把球与实况窗重新 clamp 到工作区，
    // 若球所在屏已消失则迁移到当前光标所在屏（沿用每屏位置记忆）。
    screen.on('display-metrics-changed', () => this.reflowOnDisplayChange());
    // V1.8.7：插拔显示器也会让原坐标失效（拔掉副屏后球留在已消失的坐标上）。
    // display-removed / display-added 同样要走一遍重排，否则球会「消失」在黑区里。
    screen.on('display-removed', () => this.reflowOnDisplayChange());
    screen.on('display-added', () => this.reflowOnDisplayChange());
  }

  /** E7：显示器几何变化后的重新布局与迁移 */
  private reflowOnDisplayChange(): void {
    // V1.9.1：几何一变，渲染层的「指针是否在可交互区」结论就失效了（窗口可能整体换了屏），
    // 先回穿透，让渲染层在下一个 mousemove 上重新判定。
    this.resetBallClickThrough('display-change');

    /**
     * 目标屏必须**按窗口自身位置**取，不能按鼠标位置取（V1.0.0-alpha 发售前审查查出的阻塞缺陷）。
     *
     * 旧实现：`const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())`，
     * 然后把这个「鼠标所在屏」当成目标屏，用于球窗、细线、实况窗三者的重排与**落盘**。
     * 后果（双屏 / 投影仪环境，每节课插拔 HDMI 都会触发）：
     * - 聊天窗从投影屏跳回笔记本屏（老师正把窗口摆在投影屏上讲课）；
     * - 停靠细线跨屏搬家，`dockedDisplayId` 跟着变；
     * - **每屏位置记忆写串**：球在副屏、却按鼠标所在的主屏 id 落盘，
     *   下次启动只剩笔记本在线时 `clampBall` 会把球夹到屏幕最右边 ——
     *   用户看到的是「我明明把球摆在中间，重启后它跑到最右边了」。
     *
     * 现在的口径：**谁在哪个屏，就按哪个屏重排**；
     * 只有那个屏已经不存在（拔掉了）时，才回落到鼠标所在屏。
     */
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

    if (this.ball && !this.ball.isDestroyed()) {
      const target = this.displayOfWindow(this.ball) ?? cursorDisplay;
      /**
       * V1.8.7：停靠态也要重排。
       *
       * 旧实现用 `!this.dockedEdge` 把停靠态整个跳过 —— 于是拔掉副屏后，
       * 贴在副屏边缘的细线留在已消失的坐标上，用户看到「球不见了」。
       * 现在停靠态同样按**目标屏的工作区**重摆一条细线（共享几何保证位置合法）。
       */
      if (this.dockedEdge) {
        // 显示器变化后重排：保持细线在边上的**原位置**（不要把用户摆好的位置拉回中点）
        const isHorizontal = this.dockedEdge === 'top' || this.dockedEdge === 'bottom';
        const kept = isHorizontal ? this.ballVisual.x + LINE_LENGTH / 2 : this.ballVisual.y + LINE_LENGTH / 2;
        /**
         * 显示器 / DPI 变化后同样走 dockToEdge：**缩放一变，系统的最小窗口尺寸也跟着变**
         * （100% 下 24 厚能设进去，125% 下会被撑到 38/32）。
         * 若这里仍按期望厚度定位，切到 125% 后底部细线又会被推到屏幕外 ——
         * 这正是老师说的「缩放不固定，要自己做好适配」。
         */
        const rect =
          this.dockToEdge(this.dockedEdge, target.workArea, kept) ??
          computeLineWindowRect(this.dockedEdge, target.workArea, kept);
        this.dockedDisplayId = target.id;
        this.ballVisual = { x: rect.x, y: rect.y };
        this.ballSaved = { x: rect.x, y: rect.y };
        void this.store.saveBallPosition(target.id, { x: rect.x, y: rect.y, edge: this.dockedEdge });
        this.broadcast(IPC.DOCK_CHANGED, {
          edge: this.dockedEdge,
          bounds: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
          side: 'below' as const,
          ball: { x: this.ballVisual.x, y: this.ballVisual.y },
          workArea: {
            x: target.workArea.x,
            y: target.workArea.y,
            width: target.workArea.width,
            height: target.workArea.height,
          },
        });
      } else {
        // V1.9：几何全部按「球位置」算（不再夹窗口尺寸）；朝向顺带重定一次（这是非悬停路径）
        const pos = this.clampBall(this.ballVisual.x, this.ballVisual.y);
        this.ballDockSide = this.resolveDockSide(pos.x, pos.y);
        this.applyBallWindow(pos.x, pos.y);
        this.ballVisual = pos;
        this.ballSaved = { x: pos.x, y: pos.y };
        void this.store.saveBallPosition(target.id, pos);
        this.broadcastBallGeometry(null);
      }
    }
    if (this.live && !this.live.isDestroyed()) {
      const liveTarget = this.displayOfWindow(this.live) ?? cursorDisplay;
      const [lx, ly] = this.live.getPosition();
      const [lw, lh] = this.live.getSize();
      const wa = liveTarget.workArea;
      const nx = clamp(lx, wa.x, Math.max(wa.x, wa.x + wa.width - lw));
      const ny = clamp(ly, wa.y, Math.max(wa.y, wa.y + wa.height - lh));
      this.live.setPosition(nx, ny);
      void this.store.saveLiveBounds(liveTarget.id, { x: nx, y: ny, width: lw, height: lh });
    }
  }

  /**
   * 取「某个窗口当前所在的那块屏」；那块屏已不存在（被拔掉）时返回 null。
   *
   * 为什么不用 `getDisplayNearestPoint(窗口中心)`：窗口跨屏时最近点可能选到邻屏，
   * 而 `getDisplayMatching` 按**重叠面积最大**的屏算，才是「这个窗口主要在哪块屏上」的正解。
   */
  private displayOfWindow(win: Electron.BrowserWindow | null): Electron.Display | null {
    try {
      if (!win || win.isDestroyed()) return null;
      const bounds = win.getBounds();
      const display = screen.getDisplayMatching(bounds);
      // 该屏是否还在（拔掉显示器后 getAllDisplays 里就没有它了）
      const alive = screen.getAllDisplays().some((d) => d.id === display.id);
      return alive ? display : null;
    } catch {
      return null;
    }
  }

  // ============ 通用创建 ============

  private makeWindow(
    role: WindowRole,
    opts: Electron.BrowserWindowConstructorOptions & {
      w: number;
      h: number;
      x?: number;
      y?: number;
      movable?: boolean;
      /** V1.9 球窗专用：把坞朝向带进 URL（渲染层首帧就要知道球贴窗顶还是窗底） */
      dock?: 'below' | 'above';
    },
    group?: string,
  ): BrowserWindow {
    /**
     * Valpha-fix5：实验台是**唯一有原生边框、可缩放、常驻任务栏、不置顶**的窗口。
     * 其余窗口都是无框透明浮层（贴着课件浮着、不抢焦点）；3D 实验要长时间操作、
     * 要拖大看细节、要在 Alt+Tab 里找得到，套无框透明浮层那套参数只会做出一个
     * 「关不掉也拖不动」的怪东西。backgroundThrottling 必须关：窗口失焦时 Chromium
     * 会把 rAF 降频甚至停摆，实验动画就卡住了（球窗早有同款处理）。
     */
    const isLab = role === 'lab';
    const win = new BrowserWindow({
      width: opts.w,
      height: opts.h,
      x: opts.x,
      y: opts.y,
      title: isLab ? 'AiBAR · 图解实验边栏' : undefined,
      /**
       * Valpha-fix8：实验台从"原生边框大窗"改为**无边框透明边栏**。
       *
       * 这不是审美问题：带原生标题栏的窗口在 Windows 上一定会在任务栏留一个条目、
       * 一定会有系统阴影、也一定会被 PPT 全屏放映盖住。老师的场景是"边讲课边看实验"，
       * 它必须像实况窗一样浮在最上面、不占任务栏、看起来就是一张卡片。
       * 拖动改由渲染层的 `-webkit-app-region: drag` 承担（见 LabWindow.css）。
       */
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      movable: opts.movable ?? (role !== 'minibar' && role !== 'overlay'),
      // 实况窗同时要能被最小化：没有这个，任务栏按钮点了不会收起（见 R17）
      minimizable: role === 'live' || isLab,
      maximizable: false,
      /**
       * fix4：只有**实况窗**受「显示在任务栏」开关控制。
       * 老师原话：「不是球显示在任务栏，是实况窗设置要显示在任务栏！」
       * 其余窗口（ball/minibar/sticky/settings/consent/board/toast/overlay）一律
       * skipTaskbar:true，绝不受该设置影响。
       * fix5 追加：实验台**恒显示在任务栏**，且不受该开关影响——它是要被老师
       * 反复切回来的工作窗口，藏在 Alt+Tab 之外等于找不到。
       * liveShowInTaskbar 默认 true，用 === false 兜底（undefined 也按显示处理）：
       * true → 显示在任务栏 → skipTaskbar:false；false → 隐藏 → skipTaskbar:true。
       */
      /*
       * fix5 曾经让实验台**恒显示在任务栏**（「要能 Alt+Tab 找回来」）。
       * 改成边栏之后这条不再成立：边栏是"讲课时的辅助浮层"，占用任务栏条目
       * 反而制造了第二个窗口图标。老师要找回它仍是点球 —— 球的入口一直在。
       */
      skipTaskbar: role === 'lab' ? true : role === 'live' ? this.store.getSettings().liveShowInTaskbar === false : true,
      /*
       * Valpha-fix8：边栏**不做可缩放**。
       *
       * Electron 在 Windows 上有一条硬限制：`transparent: true` 的窗口不能由用户拖边缩放
       * （https://www.electronjs.org/docs/latest/api/browser-window —— "Transparent windows
       * are not resizable on Windows"）。写 `resizable: true` 不会报错，只是拖边没反应，
       * 老师会以为窗口卡死了。边栏本来就是固定宽度容器，内部靠滚动适配，不需要缩放。
       */
      resizable: isLab ? false : (opts.resizable ?? false),
      alwaysOnTop: isLab ? true : (opts.alwaysOnTop ?? true),
      // 透明窗口的系统阴影在 Windows 上会画出一个不透明方框，圆角卡片全靠 CSS 阴影
      hasShadow: false,
      show: false,
      parent: opts.parent,
      modal: opts.modal,
      closable: opts.closable ?? true,
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        /**
         * Valpha-fix2（touch-v2 实测发现）：球窗在**恢复点击穿透后会被 Chromium 判为 occluded**，
         * `document.visibilityState` 变 hidden → rAF 停摆、定时器降频（实测 120ms 的吸附定时器
         * 在 669ms 才跑）。
         *
         * 桌面鼠标设备上"鼠标一动"就会恢复，所以一直没被发现；但**触摸一体机上没有 mousemove**，
         * 抬手后就没有任何事件把窗口唤回可见 → 收尾动作（落定、吸附、收起快捷条）会卡住。
         * 这正是"松手后球像卡住"的另一半成因。
         *
         * 只对球窗关掉节流：它是常驻且需要动画的；其余窗口按需出现，没必要常驻高耗。
         */
        backgroundThrottling: role === 'ball' || isLab ? false : true,
      },
    });
    /**
     * V1.0.0-alpha 实机反馈：**PPT 放映时悬浮球被盖住**。
     *
     * 构造参数里的 `alwaysOnTop: true` 只是**默认层级**（floating），压不住
     * PowerPoint / WPS 的全屏放映窗口。老师的实际感受是「在 PPT 放映界面拖一下，
     * 球就隐藏了」—— 球其实一直都在，只是被压在放映画面下面看不见。
     *
     * 球是 AiBAR 的唯一入口，必须全程可见，所以显式升到 `screen-saver` 层
     * （Electron 在 Windows 上能拿到的最高普通层级）。
     * 许可窗早就这么做了（见 ensureConsent 里的同名调用），球窗当时漏了。
     *
     * 不升的窗口（实况窗/迷你条/便签/通知条）保持默认层级：它们按需出现，
     * 不需要盖住全屏应用，过度置顶反而会挡老师讲课。
     */
    if (role === 'ball') {
      win.setAlwaysOnTop(true, 'screen-saver');
    }
    /**
     * Valpha-fix8：边栏同样要能压在 PowerPoint 全屏放映之上。
     *
     * 构造参数里的 `alwaysOnTop: true` 只是 floating 层，压不住放映窗口 ——
     * 老师点球打开边栏，画面却还在 PPT 底下，"看图解"这件事就无从谈起。
     * 用与球同一层（screen-saver），保证点开就能看见。
     */
    if (role === 'lab') {
      win.setAlwaysOnTop(true, 'screen-saver');
    }
    if (role !== 'consent') {
      // 新窗及晚到的 ready-to-show 同样必须受许可锁约束。
      win.on('show', () => {
        if (this.pendingConsent) {
          this.disableForConsent(win);
          this.refocusConsent();
        }
      });
      win.on('focus', () => {
        if (this.pendingConsent) this.refocusConsent();
      });
      if (this.pendingConsent) this.disableForConsent(win);
    }
    /**
     * V1.0.0-alpha 安全加固：**禁止窗口被导航走**（纵深防御，所有窗口一律生效）。
     *
     * 为什么必须有这一层：`DiagramPanel` 用 `dangerouslySetInnerHTML` 内联模型产出的 SVG，
     * 里面可能有 `<a href="…">`。净化器已经改成「href 白名单」——但净化器是正则，
     * 正则与解析器之间永远有缝隙（每个安全审查都会再找出一种新写法）。
     * 一旦某条缝被穿透，老师**点一下那个链接**，结果就是：
     * 球窗 / 聊天窗被导航到外部页面 → 整个 UI 被顶掉，而且**没有后退入口，回不来**，
     * 只能重启应用。
     *
     * 这一层不依赖任何净化逻辑：只要窗口试图导航到「不是我们自己那个页面」的地址，
     * 直接拦下。外部 http(s) 链接改用系统浏览器打开（老师确实可能想点开资料）。
     */
    const appOrigin = (): string => {
      const dev = process.env.VITE_DEV_SERVER_URL;
      return dev ? dev : 'aibar-file://app';
    };
    win.webContents.on('will-navigate', (event, url) => {
      const target = String(url ?? '');
      if (target.startsWith(appOrigin())) return; // 自己的页面（含 dev 热更新）放行
      event.preventDefault();
      // 外链交给系统浏览器：既满足「想点开」的正当需求，又不让应用内 UI 被顶掉
      if (/^https?:\/\//i.test(target)) {
        try {
          void shell.openExternal(target);
        } catch {
          /* 打不开就算了，绝不能因此崩窗口 */
        }
      }
    });
    // 新窗口一律拒绝（应用内没有任何合法的「开新窗」场景）
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    this.loadRole(win, role, group, opts.dock);
    return win;
  }

  loadRole(win: BrowserWindow, role: WindowRole, group?: string, dock?: 'below' | 'above'): void {
    const dev = process.env.VITE_DEV_SERVER_URL;
    const base = dev ? `${dev}/index.html` : `aibar-file://app/index.html`;
    // V1.8.5：设置窗可选带 ?group=xxx 做**深链**。
    // 为什么走 URL 而不是只靠事件广播：设置窗第一次打开时要先创建窗口、再等渲染层加载完
    // 才订阅得上，这中间的时间差会把广播丢掉（实测 dev 下确实丢）。
    // 写进 URL 是确定性的，窗口一加载就知道该落在哪个分组。
    // 已经存在的窗口（用户第二次点）走 IPC.SETTINGS_NAVIGATE 广播，两条路互补。
    const suffix = group ? `&group=${encodeURIComponent(group)}` : '';
    // V1.9：球窗同理带一个确定性的 &dock=（球贴窗顶还是窗底）。
    // 为什么不能靠窗口位置反推：同一个窗口原点既能解释「坞朝下」，也能解释「坞朝上」，
    // 两者相差 DOCK_H，从坐标上无法区分；首次加载时渲染层也还没收到任何几何广播。
    const dockSuffix = dock ? `&dock=${dock}` : '';
    void win.loadURL(`${base}?role=${role}${suffix}${dockSuffix}`);
  }

  // ============ 球窗（S1 / S1b） ============

  // ---- V1.9 球窗几何：唯一真源与换算（全部非悬停路径才会被调用） ----

  /** 球窗（大窗）尺寸：W = max(280, ballSize)，H = ballSize + DOCK_H */
  private ballWinSize(size: number = this.ballSize): { w: number; h: number } {
    return { w: Math.max(BALL_WIN_MIN_W, size), h: size + DOCK_H };
  }

  /**
   * 球在窗口内的偏移（几何换算的唯一入口）：
   * - 坞朝下 → 球贴窗口**左上角**：(0, 0)
   * - 坞朝上 → 球贴窗口**左下角**：(0, DOCK_H)
   * - 停靠细线态 → 窗口本身就是锚点：(0, 0)
   */
  private ballWinOffset(): { dx: number; dy: number } {
    if (this.dockedEdge) return { dx: 0, dy: 0 };
    return { dx: 0, dy: this.ballDockSide === 'above' ? DOCK_H : 0 };
  }

  /**
   * 坞朝向判定（只在创建/拖动结束/贴边/解除停靠/显示器变化时调用）：球心在上半屏 → 朝下。
   * V1.8.7：找屏改用球的左上角（与 clampBall 一致），避免球贴边时球心落到邻屏导致朝向判错。
   */
  private resolveDockSide(ballX: number, ballY: number, size: number = this.ballSize): 'below' | 'above' {
    const d = screen.getDisplayNearestPoint({ x: ballX, y: ballY });
    const wa = d.workArea;
    return ballY + size / 2 < wa.y + wa.height / 2 ? 'below' : 'above';
  }

  /**
   * 把**球**夹进球所在屏的工作区（只夹球，不夹窗口）。
   * 为什么不夹窗口：球贴右屏边时若把 280 宽的大窗整体推进工作区，
   * 窗左侧会凭空多出一块看不见却吃点击的透明天区；宁可让窗口向屏幕右侧探出
   * （渲染层按可见宽度把坞夹回来），桌面上的点击不被吞。
   *
   * V1.8.7：**按球的左上角**而不是球心找屏。
   * 旧实现按球心（x + size/2）找最近屏，球贴着屏幕右缘时球心会落到隔壁屏去，
   * 于是「把球拖到右边缘」会突然跳到另一块显示器上。球的左上角才是用户拖动的那个点，
   * 按它找屏与用户直觉一致。
   */
  private clampBall(ballX: number, ballY: number, size: number = this.ballSize): { x: number; y: number } {
    const d = screen.getDisplayNearestPoint({ x: ballX, y: ballY });
    const wa = d.workArea;
    return {
      x: clamp(Math.round(ballX), wa.x, Math.max(wa.x, wa.x + wa.width - size)),
      y: clamp(Math.round(ballY), wa.y, Math.max(wa.y, wa.y + wa.height - size)),
    };
  }

  /**
   * 按「球位置 + 当前朝向」把窗口摆到正确的位置与尺寸。
   * **非悬停路径专用**：创建 / 拖动结束 / 贴边 / 解除停靠 / 改尺寸 / 显示器变化。
   * 返回设置后回读的真实窗口矩形。
   */
  private applyBallWindow(ballX: number, ballY: number, size: number = this.ballSize): BallWinRect | null {
    const { w, h } = this.ballWinSize(size);
    const { dx, dy } = this.ballWinOffset();
    return this.setBallBoundsExact(ballX - dx, ballY - dy, w, h);
  }

  /** 把真实窗口矩形 + 停靠态推给渲染层（渲染层据此算球在窗内偏移，不需要猜 window.screenX） */
  private broadcastBallGeometry(edge: Edge | null): void {
    const ball = this.ball;
    if (!ball || ball.isDestroyed()) return;
    const b = ball.getBounds();
    this.broadcast(IPC.DOCK_CHANGED, {
      edge,
      bounds: { x: b.x, y: b.y, w: b.width, h: b.height },
      // 朝向与球位都由主进程下发（渲染层不再靠坐标相减推断）
      side: this.ballDockSide,
      ball: { x: this.ballVisual.x, y: this.ballVisual.y },
      workArea: this.workAreaAt(b.x, b.y),
    });
  }

  /**
   * V1.8.7：取某个屏幕坐标所在显示器的**真实工作区**。
   *
   * 渲染层要用它判定吸附，但渲染层自己只有 `window.screen.avail*`（主屏口径）——
   * 多屏下副屏的屏幕坐标系与主屏不一致，渲染层据此判定必然出错。
   * 主进程是唯一能拿到真值的地方，所以由它下发。
   */
  private workAreaAt(x: number, y: number): { x: number; y: number; width: number; height: number } {
    const wa = screen.getDisplayNearestPoint({ x, y }).workArea;
    return { x: wa.x, y: wa.y, width: wa.width, height: wa.height };
  }

  /**
   * 球所在显示器 id。
   * V1.8.7：改用球的左上角取（与 clampBall / resolveDockSide 一致）。
   * 旧实现按球心取，球贴着屏幕边缘时球心会落到相邻屏，于是「球的位置」被记到了另一块屏上，
   * 下次启动球就出现在别处。
   */
  private displayIdAtBall(pos: { x: number; y: number }): number {
    const d = screen.getDisplayNearestPoint({ x: pos.x, y: pos.y });
    return d.id;
  }

  /** 窗口位置变了（程序化移动 / 系统钳制）：用「窗位 + 球在窗内偏移」回算球位并落盘 */
  private syncBallFromWindow(): void {
    const ball = this.ball;
    if (!ball || ball.isDestroyed()) return;
    const [wx, wy] = ball.getPosition();
    const { dx, dy } = this.ballWinOffset();
    const next = { x: wx + dx, y: dy + wy };
    this.ballVisual = next;
    if (this.ballSaved && this.ballSaved.x === next.x && this.ballSaved.y === next.y) return;
    this.ballSaved = next;
    // V1.8.7：停靠态必须把 edge 一并落盘，否则重启后恢复不出停靠态
    // （落盘的是「自由球位置」时 edge 为空，语义正确）。
    void this.store.saveBallPosition(
      this.displayIdAtBall(next),
      this.dockedEdge ? { x: next.x, y: next.y, edge: this.dockedEdge } : next,
    );
  }

  private createBall(): void {
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    const saved = this.store.getAppState().ballPositions[display.id];
    /**
     * V1.8.7 停靠态恢复。
     *
     * 旧实现只看「有没有记住自由位置」，一旦记住的是**停靠态**（saved.edge != null）
     * 就直接丢弃、退回默认球位 —— 于是用户贴边收起后重启，细线没了、球跑到屏幕中间。
     *
     * 现在：记的是停靠态就按停靠态恢复 —— 在**当前那块屏**的工作区里重新摆一条细线。
     * 为什么重新摆而不是照搬旧坐标：分辨率/工作区可能变了（接了投影仪、拔了扩展屏），
     * 照搬旧坐标会摆到工作区外面。共享几何 computeLineWindowRect 保证摆出来的位置合法。
     */
    /**
     * V1.0.0-alpha 审查查出：`saved.edge` 直接当合法值用。
     *
     * `computeLineWindowRect` 对非法边返回 undefined，下一行 `.width` 直接抛 TypeError →
     * `init()` 失败 → **启动后没有球，而且无法自救**（只能删 app-state 文件）。
     * 触发面很窄（手改配置 / 降级写坏），但一旦撞上老师就完全没法用。
     *
     * 这里先做白名单校验：认不出来的边**当自由球恢复**，宁可位置不对也不能没有球。
     */
    const savedEdge = saved && isEdge(saved.edge) ? saved.edge : null;
    if (savedEdge) {
      this.dockedEdge = savedEdge;
      this.dockedDisplayId = display.id;
      // 停靠态下球没有「窗内偏移」（细线窗本身就是锚点），但仍要定一次朝向，
      // 否则 ballDockSide 残留上一次的值，影响后续解除停靠时的窗口摆放。
      this.ballDockSide = 'below';
      // 恢复时保住原来的沿边位置（saved 里存的是细线窗左上角，+半长即中心）
      const savedIsHorizontal = savedEdge === 'top' || savedEdge === 'bottom';
      const savedAlong = saved
        ? (savedIsHorizontal ? saved.x : saved.y) + LINE_LENGTH / 2
        : undefined;
      const rect = computeLineWindowRect(savedEdge, display.workArea, savedAlong);
      const win = this.makeWindow(
        'ball',
        { w: rect.width, h: rect.height, x: rect.x, y: rect.y, dock: 'below' },
        undefined,
      );
      win.once('ready-to-show', () => {
        this.resetBallClickThrough('ready-to-show');
        win.show();
      });
      win.on('moved', () => this.syncBallFromWindow());
      win.on('show', () => {
        if (this.ball === win) this.resetBallClickThrough('win-show');
      });
      win.on('hide', () => {
        if (this.ball === win) this.resetBallClickThrough('win-hide');
      });
      /**
       * 与下面的自由球态分支**同样的收尾**，缺一不可（QA 在 V1.0 发售前审查时查出）：
       * - `this.ball = win`：不赋值的话，`getBall()` 拿不到窗口 → 拖不动、点细线无反应、
       *   反复叠窗口；所有 `this.ball === win` 的判断也全为 false。
       * - `did-finish-load` 广播几何：渲染层据此知道「自己是细线态、画在窗口哪里」，
       *   缺了它细线画不出来（bounds 收不到）。
       * - `resetBallClickThrough('create')`：创建即穿透，否则第一帧就吞掉桌面点击。
       */
      win.webContents.on('did-finish-load', () => {
        if (win.isDestroyed()) return;
        void win.webContents
          .executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))')
          .catch(() => undefined)
          .then(() => {
            if (win.isDestroyed() || this.ball !== win) return;
            this.broadcastBallGeometry(this.dockedEdge);
          });
      });
      this.ball = win;
      /**
       * V1.0.0-alpha：**建窗时也要按真实尺寸重新锚定**。
       *
       * `makeWindow` 用 `rect`（按期望厚度 24 算）建窗，但 Windows 会把无框窗撑到
       * 38 / 32（最小尺寸）。若不校正，重启恢复后底部细线同样会落到屏幕外 ——
       * 也就是「贴底看不到」不仅发生在拖动时，重启后也会复现。
       */
      const fixed = this.dockToEdge(savedEdge, display.workArea, savedAlong) ?? rect;
      this.ballVisual = { x: fixed.x, y: fixed.y };
      this.ballSaved = { x: fixed.x, y: fixed.y };
      this.resetBallClickThrough('create');
      return;
    }
    let x: number, y: number;
    if (saved && saved.edge == null) {
      x = saved.x;
      y = saved.y;
    } else {
      ({ x, y } = this.defaultBallPos(display));
    }
    // 老版本可能存了越界坐标：先夹进工作区，再按朝向把**大窗**摆到球周围
    const ballPos = this.clampBall(x, y);
    this.ballDockSide = this.resolveDockSide(ballPos.x, ballPos.y);
    const { w, h } = this.ballWinSize();
    const { dx, dy } = this.ballWinOffset();
    const win = this.makeWindow(
      'ball',
      { w, h, x: ballPos.x - dx, y: ballPos.y - dy, dock: this.ballDockSide },
      undefined,
    );
    win.once('ready-to-show', () => {
      // V1.9.1：show 之前先把穿透立起来 —— 否则球窗出现的第一帧就会吞掉桌面点击
      this.resetBallClickThrough('ready-to-show');
      win.show();
    });
    win.on('moved', () => this.syncBallFromWindow());
    // V1.9.1 兜底：窗口自身的 show/hide 一律恢复穿透。
    // 为什么挂事件而不是只靠 showBall/hideBall：hideAll() 这类路径直接调 win.show()/hide()，
    // 不经过这两个方法；挂在这里可以保证「只要窗口可见性变了就一定回到安全态」。
    win.on('show', () => {
      if (this.ball === win) this.resetBallClickThrough('win-show');
    });
    win.on('hide', () => {
      if (this.ball === win) this.resetBallClickThrough('win-hide');
    });
    // 渲染层订阅 IPC 需要确定性时机：did-finish-load 后再等两帧（与本文件其它窗口同一套路），
    // 把真实窗口矩形推下去 —— 渲染层据此把球画在窗内正确的位置（贴顶 / 贴底）。
    win.webContents.on('did-finish-load', () => {
      if (win.isDestroyed()) return;
      void win.webContents
        .executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))')
        .catch(() => undefined)
        .then(() => {
          if (win.isDestroyed() || this.ball !== win) return;
          this.broadcastBallGeometry(this.dockedEdge);
        });
    });
    this.ball = win;
    this.ballVisual = { x: ballPos.x, y: ballPos.y };
    this.ballSaved = { x: ballPos.x, y: ballPos.y };
    // V1.9.1：创建即穿透（默认态）。放在 this.ball 赋值之后，否则 applyBallClickThrough 找不到窗口。
    this.resetBallClickThrough('create');
  }

  private defaultBallPos(display: Electron.Display): { x: number; y: number } {
    const { x, y, width, height } = display.workArea;
    return { x: x + width - BALL_SIZE - 24, y: y + height - BALL_SIZE - 24 };
  }

  getBall(): BrowserWindow | null {
    return this.ball;
  }

  // ---- V1.9.1 球窗点击穿透：唯一执行点 + 兜底恢复 ----

  /**
   * 设置球窗点击穿透（**渲染层按 DOM 命中结果下发**，主进程是唯一执行者）。
   *
   * @param through true = 穿透（默认态，桌面可点）；false = 可交互
   * @param reason  仅为排查记录（谁改的这一状态），不参与判断
   */
  setBallClickThrough(through: boolean, reason = 'renderer'): void {
    /**
     * 触摸设备：把「永不穿透」钉死（只进不退）。
     * 之后渲染层任何一次 `through=true`（mousemove 未命中 / 失焦 / 拖拽结束）都不再生效 ——
     * 它本来就是为了「让桌面可点」而设计的，而在触摸设备上它的代价是「球点不动」。
     */
    if (reason === 'touch-device') this.ballTouchPinned = true;
    this.applyBallClickThrough(through, reason);
  }

  /**
   * 把穿透状态落成真实窗口状态 —— 全部路径的唯一执行点。
   *
   * 两个细节都是为了「不卡在不可点」：
   * 1) `next = through !== false`：任何非 true 的脏输入（undefined / 非法 IPC）一律按**穿透**处理，
   *    穿透是安全态（宁可少吃一次点击，也不能让桌面点不动）。
   * 2) 穿透必须带 `forward: true`：Electron 的 `IgnoreMouseEventsOptions.forward` 明确写着
   *    「forwards mouse move messages to Chromium, enabling mouse related events such as mouseleave」，
   *    渲染层的 DOM 命中判定就是靠这些 mousemove 才拿得到坐标（见 preload/types 的说明）。
   */
  private applyBallClickThrough(through: boolean, reason: string): void {
    const ball = this.ball;
    let next = through !== false;
    // 触摸设备：这一位一旦置位就不再回穿透（原因见 ballTouchPinned 的注释）
    if (this.ballTouchPinned) next = false;
    if (!ball || ball.isDestroyed()) {
      this.ballThrough = next;
      return;
    }
    try {
      ball.setIgnoreMouseEvents(next, next ? { forward: true } : undefined);
    } catch (err) {
      console.warn(
        `[windows] 球窗穿透设置失败（${reason}）`,
        err instanceof Error ? err.message : String(err),
      );
      // 兜底：穿透是安全态，再裸设一次「穿透」；连这一步都失败就只能放弃本次设置，
      // 但**不**把状态记成已生效，以免渲染层镜像被写错。
      try {
        ball.setIgnoreMouseEvents(true);
        next = true;
      } catch {
        return;
      }
    }
    if (this.ballThrough === next) return;
    this.ballThrough = next;
    const payload: BallClickThroughState = { through: next, reason };
    this.broadcast(IPC.BALL_CLICK_THROUGH, payload);
  }

  /**
   * **兜底恢复穿透**：任何时候「可交互」的上下文结束了，都必须回到穿透。
   *
   * 调用点（全部是主进程自己知道「交互上下文已结束」的时刻）：
   * 创建 / 窗口 show / 窗口 hide / 显示器几何变化 / 拖动结束(ballMoved) /
   * 贴边(dockBall) / 解除贴边(undockBall) / 改尺寸(setBallSize)。
   * 这些路径都不依赖渲染层是否还活着、是否发得出来 —— 渲染进程崩溃或 IPC 丢失也能恢复。
   */
  private resetBallClickThrough(reason: string): void {
    this.applyBallClickThrough(true, reason);
  }

  /** 当前穿透状态（诊断 / 自检用；渲染层不该轮询它，改由 BALL_CLICK_THROUGH 广播回流） */
  getBallClickThrough(): boolean {
    return this.ballThrough;
  }

  showBall(): void {
    if (!this.ball || this.ball.isDestroyed()) this.createBall();
    this.ball?.show();
    // V1.9.1：显示前可能处于「可交互」残态（隐藏时没有收起坞），一律先回穿透
    this.resetBallClickThrough('show');
  }

  /** 强制隐藏球（托盘「隐藏悬浮球」用）；ballAlwaysVisible 仅描述默认意图，不阻止手动隐藏 */
  hideBall(): void {
    // V1.9.1：隐藏前先回穿透 —— 隐藏期间窗口仍占着那块矩形，卡在「可交互」就等于桌面死角
    this.resetBallClickThrough('hide');
    this.ball?.hide();
  }

  /**
   * 拖动结束上报（球态）。V1.9 起在这里**一次性**重定坞朝向并把大窗摆正：
   * 拖动期间朝向保持不变（否则坞会在鼠标下方上下翻），松手那一刻才按球心落在
   * 屏幕上半部/下半部决定坞朝下还是朝上。这是唯一的「拖动结束」几何变更点，
   * 与悬停路径完全无关。
   */
  ballMoved(placement: BallPlacement): void {
    const ball = this.ball;
    if (!ball || ball.isDestroyed()) return;
    if (this.dockedEdge) return; // 细线态不走这里（走 dock-ball / undock-ball）
    const pos = this.clampBall(placement.x, placement.y);
    const prevSide = this.ballDockSide;
    this.ballDockSide = this.resolveDockSide(pos.x, pos.y);
    /**
     * 去掉与 moveBall 的「双写入者」：拖动实时路径（move-ball → moveBall）已经把窗口
     * 摆到了 pos，朝向也是 prevSide。若本次球位坐标与朝向都没变，applyBallWindow 只会用
     * 同样的坐标再 setBounds 一次 —— 没有任何收益，却与渲染层在途帧竞争，表现为触摸拖动
     * 「松手回弹 / 不流畅」。只有坐标或朝向真的变了（例如球拖过屏幕中线、坞要翻面）
     * 才需要重摆窗口。
     */
    const unchanged =
      this.ballVisual.x === pos.x &&
      this.ballVisual.y === pos.y &&
      this.ballDockSide === prevSide;
    if (!unchanged) {
      this.applyBallWindow(pos.x, pos.y);
    }
    this.ballVisual = pos;
    this.ballSaved = { x: pos.x, y: pos.y };
    void this.store.saveBallPosition(this.displayIdAtBall(pos), pos);
    this.broadcastBallGeometry(null);
    // V1.9.1：拖动结束 = 「强制可交互」的上下文结束，必须回穿透（哪怕渲染层的 pointerup 丢了）
    this.resetBallClickThrough('ball-moved');
  }

  /**
   * 精确设置球窗位置与尺寸。
   * 背景（v1.0.3 修复）：Electron 对 resizable:false 的 transparent 窗口，setSize 的缩小
   * 不完全生效（贴边细线宽度 4 / 恢复 72×72 实测均被钳制）。这里先解除最小尺寸约束，
   * 临时开启 resizable 后用 setBounds 一次性原子设置位置+尺寸，再恢复原 resizable 状态。
   *
   * V1.8.4：返回**设置后回读的真实矩形**。系统/DPI 可能把窗口夹取到别处，
   * 渲染层拿回读值算「球在窗口内的偏移」才不会画偏（此前用 window.screenX 反推，
   * 窗口 resize 后同帧读到旧原点，把球画到窗外——用户看到的就是「球消失」）。
   */
  private setBallBoundsExact(x: number, y: number, w: number, h: number): BallWinRect | null {
    const ball = this.ball;
    if (!ball || ball.isDestroyed()) return null;
    ball.setMinimumSize(1, 1);
    const resizable = ball.isResizable();
    ball.setResizable(true);
    try {
      ball.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) });
    } finally {
      // 必须保证复位：一旦异常把 resizable 留在 true，球窗就带上了原生缩放边框，
      // 贴边拖动会被系统当成缩放，球会「变形不走」。
      ball.setResizable(resizable);
    }
    const b = ball.getBounds();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  }

  /**
   * 贴边：把窗口摆成细线热区，**以「视觉条外沿」为锚，向内生长**。
   *
   * ## 为什么不能直接用 computeLineWindowRect 的结果（V1.0.0-alpha 实机反馈的真 bug）
   *
   * **Windows 对无框窗有最小尺寸限制**，实测（125% 缩放）：
   *   请求 `120×24` → 实际得到 `120×38`
   *   请求 `24×120` → 实际得到 `32×120`
   * 不传 24 会更好，但低于这个门槛就会被系统撑大。
   *
   * 而 `computeLineWindowRect` 是按「期望厚度 24」算原点的：
   * - 底部：`y = 工作区底 − 4 − 24 = 788`，可实际高 38 → 下沿 826，
   *   工作区只有 816 → **窗口越界 10，视觉条（画在窗内侧）整条落到屏幕外**
   *   → 老师看到的就是「贴到屏幕最底部，细线没出现」。
   * - 右边：`x = 1536 − 4 − 24 = 1508`，实际宽 32 → 右沿 1540 > 1536，
   *   视觉条只剩 4 DIP 露在屏幕内（看起来「很细/似有似无」）。
   * 顶部和左边因为「向内生长」的方向恰好一致，所以一直正常 —— 与实机反馈完全吻合。
   *
   * ## 修法
   *
   * 先按期望尺寸设一次 → **读回真实尺寸** → 按真实尺寸重新算原点，
   * 保证「视觉条外沿恒距工作区边 `LINE_INSET`」。多出来的厚度一律向屏幕内侧生长。
   * 这样无论系统把窗口撑到多少，视觉条都停在正确位置、且完整可见。
   */
  private dockToEdge(
    edge: Edge,
    wa: { x: number; y: number; width: number; height: number },
    alongCenter?: number,
  ): BallWinRect | null {
    const want = computeLineWindowRect(edge, wa, alongCenter);
    const first = this.setBallBoundsExact(want.x, want.y, want.width, want.height);
    if (!first) return null;
    // 系统可能把窗口撑大：按真实尺寸重算，把「外沿」钉住
    const nx =
      edge === 'left'
        ? wa.x + LINE_INSET
        : edge === 'right'
          ? wa.x + wa.width - LINE_INSET - first.width
          : first.x;
    const ny =
      edge === 'top'
        ? wa.y + LINE_INSET
        : edge === 'bottom'
          ? wa.y + wa.height - LINE_INSET - first.height
          : first.y;
    if (nx === first.x && ny === first.y) return first;
    return this.setBallBoundsExact(nx, ny, first.width, first.height) ?? { ...first, x: nx, y: ny };
  }

  /**
   * 渲染进程 JS 拖动时实时移动球窗（替代 CSS app-region，避免吞掉点击/HTML5 拖放）。
   *
   * V1.9：入参是**球**的屏幕坐标；窗口位置 = 球位置 − ballWinOffset()。
   * 全程只调 setPosition（**绝不 resize**）：窗口尺寸恒定（大窗 ballSize+DOCK_H / 细线窗 12×120），
   * 所以「窗口 ≠ 球位置」的锚定偏移永远只有竖直方向那一项，不会随拖动变化。
   * 返回设置后回读的**真实窗口矩形**，渲染层据此把球位修正成「窗位 + 偏移」，不累积漂移。
   */
  moveBall(x: number, y: number): BallWinRect | null {
    const ball = this.ball;
    if (!ball || ball.isDestroyed()) return null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (this.dockedEdge) {
      // 细线态拖动：细线窗本身就是锚点，夹进工作区即可（不换尺寸、不重算坞朝向）
      const [w, h] = ball.getSize();
      const d = screen.getDisplayNearestPoint({ x, y });
      const wa = d.workArea;
      const nx = clamp(Math.round(x), wa.x, Math.max(wa.x, wa.x + wa.width - w));
      const ny = clamp(Math.round(y), wa.y, Math.max(wa.y, wa.y + wa.height - h));
      /**
       * V1.0.0-alpha 实机反馈（真 bug）：**这里原来用 `setPosition`，会让窗口每帧长 1px**。
       *
       * 实测（transparent + resizable:false + 125% 缩放）：
       *   `setPosition` × 20 → 高度 176 → 196（每帧 +1，累积）
       *   `setBounds`（每次都带尺寸）× 20 → 稳定在 176
       * 原因是 Windows 在 DPI 对齐时对「只改位置」的调用把高度向上取整，反复调用就累积。
       *
       * 后果正是老师报的：「拖动过程中某一刻突然跳一下，然后再次拖动球就会往下掉」——
       * 球贴在窗口底边（anchor=above），窗口变高就把球往下推，而且 ballVisual 也跟着错。
       * 修法：改用 setBounds 并把当前尺寸一并钉住，Windows 没有取整空间。
       */
      ball.setBounds({ x: nx, y: ny, width: w, height: h });
      this.ballVisual = { x: nx, y: ny };
      const [ax, ay] = ball.getPosition();
      // 细线态：窗口即锚点，球位 = 窗位；朝向固定 below（细线没有坞）
      return { x: ax, y: ay, width: w, height: h, ballX: ax, ballY: ay, side: 'below' as const };
    }
    const pos = this.clampBall(x, y);
    const { dx, dy } = this.ballWinOffset();
    // 同上：必须带尺寸，否则每帧 +1 累积膨胀，球会一路往下滑
    const { w: winW, h: winH } = this.ballWinSize();
    ball.setBounds({ x: pos.x - dx, y: pos.y - dy, width: winW, height: winH });
    this.ballVisual = pos;
    const b = ball.getBounds();
    return {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      ballX: pos.x,
      ballY: pos.y,
      side: this.ballDockSide,
    };
  }

  /**
   * 设置球静止尺寸（设置里的滑块）。球窗尺寸随之变成
   * W = max(280, size)、H = size + DOCK_H，**球的屏幕位置保持不变**（只调窗口原点 + 尺寸）。
   * 细线态不响应（细线尺寸与球尺寸无关）。
   */
  setBallSize(size: number): void {
    if (!Number.isFinite(size) || size <= 0) return;
    // V1.9.1：改尺寸会重排窗口（图解面板 set-ball-size 420 → 收起时恢复），
    // 几何一变先回穿透；渲染层对「图解面板可见」会立刻再关一次穿透（同一条 IPC 通道，顺序可依赖）。
    this.resetBallClickThrough('ball-size');
    this.ballSize = Math.round(size);
    const ball = this.ball;
    if (!ball || ball.isDestroyed()) return;
    if (this.dockedEdge) return;
    /**
     * V1.0.0-alpha 审查查出：球变大后必须**重新夹进工作区**。
     *
     * 旧实现直接 `applyBallWindow(旧x, 旧y)` —— 球位不动、窗口变大，
     * 于是「全新安装（默认位右下各留 24px）+ 把滑块拖到 160」这一条
     * 完全不需要用户先拖到边角的路径，球会被屏幕右/下沿裁掉 40px。
     * 老师看到的是「球坏了/被切了一块」，而这是默认配置 + 核心设置项就能踩到的。
     *
     * 尺寸变了还会影响「球位于上半屏还是下半屏」的判定，所以 dockSide 一并重定。
     */
    const pos = this.clampBall(this.ballVisual.x, this.ballVisual.y);
    this.ballDockSide = this.resolveDockSide(pos.x, pos.y);
    this.ballVisual = { x: pos.x, y: pos.y };
    this.ballSaved = { x: pos.x, y: pos.y };
    this.applyBallWindow(pos.x, pos.y);
    this.broadcastBallGeometry(null);
  }

  /**
   * 悬停通知（V1.9 起是**纯通知**）：只回传当前窗口矩形，**绝不改窗口几何**。
   *
   * 旧实现在这里把球窗 setBounds 放大到 max(280,ballSize)×(ballSize+80)、移出再缩回，
   * 并顺带重算窗口位置 —— 用户看到的就是「鼠标一移上去球就偏/消失」。
   * 现在球窗从一开始就是大窗，坞的显隐完全由渲染层 CSS 决定；这个命令保留只为
   * 兼容旧的调用方与「顺手取一次真实矩形」的用途，悬停路径上没有任何 setBounds/setSize。
   */
  ballHover(_hovered: boolean): BallWinRect | null {
    const ball = this.ball;
    if (!ball || ball.isDestroyed()) return null;
    const b = ball.getBounds();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  }

  /**
   * 停靠态悬停预览（V1.9 起是**纯通知，不改任何几何**）。
   *
   * 旧实现把细线窗放大成 140×150 的「球脸预览」再缩回：窗口一动，鼠标下的目标就跑，
   * 细线像在躲鼠标。现在细线窗厚 12px（热区）尺寸恒定，悬停只由渲染层切 CSS
   * （细条提亮 + 原生 title 提示），鼠标永远不会被自己触发的 resize「甩掉」。
   */
  dockPreview(_hovered: boolean, _edge?: Edge): void {
    /* 空实现：悬停不改几何 */
  }

  /**
   * 停靠：把球窗换成贴边细线窗 + 广播 morph。
   *
   * V1.8.7：细线窗厚 `LINE_HIT_THICK`(24px) 作为命中/悬停热区，视觉细条 8px 由渲染层画在
   * 窗内**贴外沿**的一侧。窗位由共享几何 `computeLineWindowRect` 计算 ——
   * 视觉条外沿恒距工作区边 4 DIP，多出来的热区厚度一律向内生长，
   * 因此窗口永远完整落在工作区内，且不会被「简单居中」推到屏幕外。
   * 尺寸一次定死，之后悬停/预览都不再改（dockPreview 已改为空实现）。
   */
  dockBall(edge: Edge, placement: BallPlacement): void {
    const ball = this.ball;
    if (!ball || ball.isDestroyed()) return;
    const d = screen.getDisplayNearestPoint({ x: placement.x, y: placement.y });
    /**
     * V1.0.0-alpha 实机反馈：**细线必须出现在球被拖到的那个位置**。
     *
     * 原来 `computeLineWindowRect(edge, workArea)` 的沿边坐标是写死的中点，
     * `placement`（球的落点）只用来判断"在哪块屏"，沿边那一维被整个丢掉 ——
     * 于是球拖到右边靠上，细线仍出现在右边正中。
     * 现在把落点的沿边坐标传下去。
     */
    const alongCenter = edge === 'top' || edge === 'bottom' ? placement.x : placement.y;
    // v1.0.3：setSize 对缩小不生效（resizable:false transparent 窗），改用 setBounds 一次性原子设置
    this.dockedEdge = edge;
    // V1.8.7：记住停靠所在屏，解除停靠时回到同一块屏（不跨屏）
    this.dockedDisplayId = d.id;
    // V1.9.1：贴边后窗口变成细线热区窗，旧的可交互结论（大窗里的球）已失效 → 先回穿透，
    // 之后只有细线热区的 DOM 命中才会重新关穿透。
    this.resetBallClickThrough('dock');
    /**
     * V1.0.0-alpha 实机反馈的关键修复：走 `dockToEdge` 而不是直接 setBounds。
     *
     * Windows 会把 24 厚的无框窗撑到 38/32（实测：请求 120×24 → 得到 120×38；
     * 请求 24×120 → 得到 32×120；**请求 40 才不会被撑大**）。
     * 按期望厚度定位会让底部窗口越过工作区，视觉条整条落到屏幕外 ——
     * 这正是老师报的「贴到屏幕最底部，细线没出现」。
     * `dockToEdge` 会读回真实尺寸并重新锚定外沿（多出来的厚度向内生长）。
     */
    const finalRect =
      this.dockToEdge(edge, d.workArea, alongCenter) ??
      computeLineWindowRect(edge, d.workArea, alongCenter);
    // 细线态：窗口本身即锚点（ballWinOffset 返回 0,0）
    this.ballVisual = { x: finalRect.x, y: finalRect.y };
    this.ballSaved = { x: finalRect.x, y: finalRect.y };
    void this.store.saveBallPosition(d.id, { x: finalRect.x, y: finalRect.y, edge });
    this.broadcast(IPC.DOCK_CHANGED, {
      edge,
      bounds: { x: finalRect.x, y: finalRect.y, w: finalRect.width, h: finalRect.height },
      // 细线态：窗口即锚点；朝向统一 below（细线没有坞）
      side: 'below' as const,
      ball: { x: this.ballVisual.x, y: this.ballVisual.y },
      workArea: { x: d.workArea.x, y: d.workArea.y, width: d.workArea.width, height: d.workArea.height },
    });
  }

  /**
   * 解除停靠：细线 → 球。
   *
   * V1.8.7 恢复口径（同屏、同侧附近、球完整落在工作区内）：
   * - **同一显示器**：旧实现用 `clampBall`（按球**中心**找最近屏），细线贴在屏幕最边上时
   *   球中心可能落到邻屏去，于是「点一下细线，球却跳到隔壁显示器」—— 现在改为按
   *   **停靠时那块屏**的工作区恢复，绝不跨屏。
   * - **同侧附近**：不要求回到停靠前的锚点像素，只要求回到同一侧（贴着那一侧出现），
   *   沿边方向与细线对齐。这符合用户直觉：拖走再拖回来，期待是「回到这一侧」。
   * - **完整可见**：球必须整颗落在工作区内，不能有一半在屏幕外。
   */
  undockBall(placement: BallPlacement, restoreAt?: BallPlacement): void {
    const ball = this.ball;
    if (!ball || ball.isDestroyed()) return;
    const edge = this.dockedEdge;
    this.dockedEdge = null;
    // 停靠时那块屏（dockedDisplayId）优先；取不到才退回按位置找屏
    const d = this.dockedDisplayId != null
      ? screen.getAllDisplays().find((x) => x.id === this.dockedDisplayId)
      : undefined;
    const display = d ?? screen.getDisplayNearestPoint({ x: placement.x, y: placement.y });
    this.dockedDisplayId = null;
    /**
     * Vbeta-fix13：收边拖回的「按下即脱离」会传 restoreAt（触点对应的球位，渲染层已算好）。
     * 此时**直接按它落位**，不再走 computeRestoreBallRect 的「细线左上角 + LINE_LENGTH/2」
     * 反推——那条换算只适合「细线单击恢复」（placement 是细线窗口位置），用于拖动会让球
     * 先跳到沿边偏移 60 的位置、再被渲染层第二次 writeBallPos 拽回，一体机上肉眼可见抖一下。
     * 有 restoreAt 时只做工作区夹取保证整颗可见；无 restoreAt 时保持原细线恢复语义一字未改。
     */
    const pos = restoreAt
      ? clampToWorkArea(restoreAt, this.ballSize, display.workArea)
      : computeRestoreBallRect(edge, { x: placement.x, y: placement.y }, this.ballSize, display.workArea);
    this.ballDockSide = this.resolveDockSide(pos.x, pos.y);
    // V1.9.1：解除贴边的落点是「球」；几何已变，先回穿透，等渲染层下一次命中判定
    this.resetBallClickThrough('undock');
    const rect = this.applyBallWindow(pos.x, pos.y);
    const out = rect ?? {
      x: pos.x,
      y: pos.y - this.ballWinOffset().dy,
      width: this.ballWinSize().w,
      height: this.ballWinSize().h,
    };
    this.ballVisual = pos;
    this.ballSaved = { x: pos.x, y: pos.y };
    void this.store.saveBallPosition(this.displayIdAtBall(pos), pos);
    this.broadcast(IPC.DOCK_CHANGED, {
      edge: null,
      side: this.ballDockSide,
      ball: { x: this.ballVisual.x, y: this.ballVisual.y },
      bounds: { x: out.x, y: out.y, w: out.width, h: out.height },
      workArea: { x: display.workArea.x, y: display.workArea.y, width: display.workArea.width, height: display.workArea.height },
    });
  }

  getDockedEdge(): Edge | null {
    return this.dockedEdge;
  }

  // ============ 迷你条（S2） ============

  showMinibar(near?: { x: number; y: number }): void {
    if (!this.minibar || this.minibar.isDestroyed()) {
      const point = near ?? screen.getCursorScreenPoint();
      const display = screen.getDisplayNearestPoint(point);
      const { x, y, width, height } = display.workArea;
      const wx = Math.min(Math.max(point.x - 180, x), x + width - 360);
      const wy = Math.min(Math.max(point.y + 20, y), y + height - 44);
      this.minibar = this.makeWindow('minibar', { w: 360, h: 44, x: wx, y: wy });
      this.minibar.once('ready-to-show', () => {
        this.minibar?.show();
        this.flushPendingMinibarQuote();
      });
    } else {
      this.minibar.show();
      this.flushPendingMinibarQuote();
    }
  }

  /** 迷你条就绪后补发待下发的引用（避免首开时广播早于订阅而丢失） */
  private flushPendingMinibarQuote(): void {
    if (this.pendingMinibarQuote) {
      this.broadcast(IPC.COMPOSER_QUOTE, this.pendingMinibarQuote);
      this.pendingMinibarQuote = undefined;
    }
  }

  /** 便签就绪后补发待下发的文本（避免首开时广播早于渲染层订阅而丢失） */
  private flushPendingStickyText(): void {
    if (this.pendingStickyText !== undefined) {
      this.broadcast(IPC.STICKY_SHOW, { text: this.pendingStickyText });
      this.pendingStickyText = undefined;
    }
  }

  hideMinibar(): void {
    this.minibar?.hide();
  }

  /** 迷你条向上生长：底边不动，按新高度向上扩（复用 setMinimumSize + setResizable 原子设置手法）。 */
  resizeMinibar(height: number): void {
    const win = this.minibar;
    if (!win || win.isDestroyed()) return;
    const [x, y] = win.getPosition();
    const [w] = win.getSize();
    const d = screen.getDisplayNearestPoint({ x: x + w / 2, y });
    const wa = d.workArea;
    const dy = height - 44;
    let newY = y - dy;
    if (newY < wa.y) newY = wa.y; // 向上扩勿越过工作区顶部
    win.setMinimumSize(1, 1);
    const resizable = win.isResizable();
    win.setResizable(true);
    win.setBounds({ x, y: Math.round(newY), width: w, height: Math.round(height) });
    win.setResizable(resizable);
  }

  expandMinibar(): void {
    this.hideMinibar();
    this.showLive();
  }

  // ============ 实况窗（S3） ============

  /**
   * 确保实况窗存在且已注册 bounds 持久化监听（按需懒创建），但不显示。
   * 命令面板（openCommandPalette）与「引用打开」等场景需要「先建窗、后发事件」，
   * 故把创建逻辑从 showLive 中拆出，避免创建后立刻 show 抢占事件时序。
   */
  private ensureLive(): void {
    if (this.live && !this.live.isDestroyed()) return;
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    const saved = this.store.getAppState().liveBounds[display.id];
    const w = saved?.width ?? 420;
    const h = saved?.height ?? 640;
    const { x, y, width, height } = display.workArea;
    const wx = saved?.x ?? x + Math.round((width - w) / 2);
    const wy = saved?.y ?? y + Math.round((height - h) / 2);
    // V1.6：实况窗可缩放（resizable），配合 resize-live 命令与系统原生边缘缩放；
    // 同时设最小尺寸，避免用户拖到 0 导致布局崩坏。
    this.live = this.makeWindow('live', {
      w,
      h,
      x: wx,
      y: wy,
      alwaysOnTop: true,
      resizable: true,
    });
    this.live.setMinimumSize(MIN_LIVE_W, MIN_LIVE_H);
    // V1.8.7：新建后也要抢焦点 —— 用户点球就是为了立刻打字，焦点留在别的程序里会以为「打字没反应」
    this.live.once('ready-to-show', () => {
      if (!this.live || this.live.isDestroyed()) return;
      if (this.pendingConsent) return;
      this.live.show();
      this.live.focus();
    });
    /**
     * 落盘时**按窗口当前位置取屏**，不能用创建时闭包里的 `display.id`（V1.0.0-alpha 审查查出）。
     *
     * 旧实现 `() => this.persistLiveBounds(display.id)`：老师把聊天窗拖到投影屏后，
     * 闭包里的 id 仍是建窗时那块屏 —— 于是「每屏位置记忆」对聊天窗实际失效
     * （拖到投影屏，重启又回笔记本屏）。这与球窗的 `reflowOnDisplayChange` 是同一类错误。
     */
    const liveWin = this.live;
    const persistLiveCurrent = (): void => {
      this.persistLiveBounds(this.displayOfWindow(liveWin)?.id ?? display.id);
    };
    this.live.on('moved', persistLiveCurrent);
    this.live.on('resized', persistLiveCurrent);
  }

  /**
   * 打开/聚焦实况窗（聊天主窗）。
   *
   * V1.8.7 起球本体左键**任何位置**都走这条路径（原先是「球心=新对话」等三区分流），
   * 所以这条路径的「可见性 + 焦点」必须可靠，否则用户会觉得「点了球没反应」：
   * - 窗口被最小化过时，`show()` 不会把它还原 —— 必须先 `restore()`；
   * - 窗口已可见但不在前台时，`show()` 不会抢焦点 —— 必须 `focus()`，
   *   否则键盘输入仍落在别的程序里（用户会以为「打字没反应」）。
   *
   * **许可锁场景**：许可协议窗弹出期间，其它窗口都被 setEnabled(false) 禁用，
   * 此时既不能抢焦点（会把许可窗的焦点抢走，用户正在做的决定被抢断），
   * 也不该强行显示被禁用的窗口。等许可答复后（restoreConsentWindows）再显示。
   */
  showLive(): void {
    this.ensureLive();
    const win = this.live;
    if (!win || win.isDestroyed()) return;
    // 许可窗正在等答复：实况窗此时是禁用态，抢焦点会打断用户正在做的决定。
    // 记下这次请求，许可答复后（restoreConsentWindows）再兑现 —— 否则这次点击等于没发生。
    if (this.pendingConsent) {
      this.livePendingAfterConsent = true;
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  /**
   * 命令面板宿主为实况窗（球窗仅 96×96 透明，全屏浮层会被裁切，故不能挂在球窗）。
   * 复用截图蒙层「did-finish-load + 2 帧」时序：确保实况窗渲染进程已挂载、订阅
   * IPC.COMMAND_PALETTE 后再 targeted send，否则首次从球窗唤起时事件早于订阅即丢失。
   * 窗口已可见则直接发送（无需再等渲染）；新建窗口则等就绪后再发并显示。
   */
  openCommandPalette(): void {
    // 记录调用前实况窗是否已存在：已存在则页面早已加载，无需等 did-finish-load；
    // 仅新建窗口才需走「就绪后再发事件」时序，避免对隐藏的旧窗注册永不触发的监听
    const existed = this.live != null && !this.live.isDestroyed();
    this.ensureLive();
    const win = this.live;
    if (!win || win.isDestroyed()) return;
    if (existed) {
      // 已存在（可能隐藏）：直接定向下发并拉起，无需再等渲染
      win.webContents.send(IPC.COMMAND_PALETTE);
      win.show();
      return;
    }
    win.webContents.once('did-finish-load', () => {
      if (win.isDestroyed()) return;
      // 再等两帧，确保 React 挂载、ipcRenderer.on 完成订阅后再发事件
      void win.webContents
        .executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))')
        .catch(() => undefined)
        .then(() => {
          if (win.isDestroyed()) return;
          win.webContents.send(IPC.COMMAND_PALETTE);
          win.show();
        });
    });
  }

  private persistLiveBounds(displayId: number): void {
    if (!this.live) return;
    const [x, y] = this.live.getPosition();
    const [w, h] = this.live.getSize();
    void this.store.saveLiveBounds(displayId, { x, y, width: w, height: h });
  }

  /**
   * V1.6 实况窗缩放（渲染层拖动右下角手柄 → resize-live，单位 CSS px = DIP）。
   * 沿用球窗/迷你条那套原子设置手法：透明无框窗 setSize 对缩小不生效，必须先解除最小尺寸
   * 约束并临时开启 resizable，再用 setBounds 一次性设置「位置 + 尺寸」，最后恢复 resizable
   * 与最小尺寸。
   * 尺寸夹到 [MIN_LIVE_W/H, 工作区尺寸]，位置夹在工作区内，避免缩出屏幕后被系统悄悄拉回。
   * setBounds 触发的 resize/resized 事件会走 persistLiveBounds，尺寸记忆天然可用。
   */
  resizeLive(width: number, height: number): void {
    const win = this.live;
    if (!win || win.isDestroyed()) return;
    if (!Number.isFinite(width) || !Number.isFinite(height)) return;
    const [x, y] = win.getPosition();
    const d = screen.getDisplayNearestPoint({ x, y });
    const wa = d.workArea;
    const w = Math.round(clamp(width, MIN_LIVE_W, Math.max(MIN_LIVE_W, wa.width)));
    const h = Math.round(clamp(height, MIN_LIVE_H, Math.max(MIN_LIVE_H, wa.height)));
    const nx = Math.round(clamp(x, wa.x, Math.max(wa.x, wa.x + wa.width - w)));
    const ny = Math.round(clamp(y, wa.y, Math.max(wa.y, wa.y + wa.height - h)));
    win.setMinimumSize(1, 1);
    const resizable = win.isResizable();
    win.setResizable(true);
    win.setBounds({ x: nx, y: ny, width: w, height: h });
    win.setResizable(resizable);
    win.setMinimumSize(MIN_LIVE_W, MIN_LIVE_H);
    this.scheduleLivePersist();
  }

  /**
   * 实况窗尺寸落盘防抖（V1.6）：程序化 setBounds 不一定触发 'resized' 事件，
   * 而拖动期间会连续下发 resize-live，故统一在停手 ~400ms 后写一次 liveBounds。
   */
  private scheduleLivePersist(): void {
    if (this.livePersistTimer) clearTimeout(this.livePersistTimer);
    this.livePersistTimer = setTimeout(() => {
      this.livePersistTimer = null;
      const win = this.live;
      if (!win || win.isDestroyed()) return;
      const [px, py] = win.getPosition();
      const display = screen.getDisplayNearestPoint({ x: px, y: py });
      this.persistLiveBounds(display.id);
    }, 400);
  }

  closeLive(): void {
    this.live?.hide();
  }

  toggleAlwaysOnTop(): void {
    if (!this.live) return;
    const next = !this.live.isAlwaysOnTop();
    this.live.setAlwaysOnTop(next);
  }

  openLiveWithQuote(quote: QuoteRef): void {
    this.showLive();
    this.broadcast(IPC.COMPOSER_QUOTE, quote);
  }

  // ============ 设置窗 ============

  showSettings(group?: string): void {
    if (!this.settings || this.settings.isDestroyed()) {
      const point = screen.getCursorScreenPoint();
      const display = screen.getDisplayNearestPoint(point);
      const { x, y, width, height } = display.workArea;
      this.settings = this.makeWindow('settings', {
        w: 540,
        h: 660,
        x: x + Math.round((width - 540) / 2),
        y: y + Math.round((height - 660) / 2),
        alwaysOnTop: false,
        resizable: true,
      }, group);
      this.settings.setMinimumSize(460, 440);
      this.settings.once('ready-to-show', () => this.settings?.show());
    } else {
      this.settings.show();
    }
  }

  closeSettings(): void {
    this.settings?.close();
  }

  // ============ 桌面便签（V1.3） ============

  /** 在当前鼠标附近开一张常驻便签；重复调用复用同一张窗（内容刷新） */
  showSticky(text: string): void {
    if (!this.sticky || this.sticky.isDestroyed()) {
      const w = 300;
      const h = 220;
      const p = screen.getCursorScreenPoint();
      const d = screen.getDisplayNearestPoint(p);
      const wa = d.workArea;
      const x = Math.min(Math.max(p.x, wa.x), wa.x + wa.width - w);
      const y = Math.min(Math.max(p.y, wa.y), wa.y + wa.height - h);
      this.sticky = this.makeWindow('sticky', { w, h, x, y, alwaysOnTop: true });
      this.pendingStickyText = text;
      this.sticky.once('ready-to-show', () => {
        this.sticky?.show();
        // 稍延迟补发，确保渲染层 useEffect 已订阅 STICKY_SHOW（避免广播先于订阅丢失）
        setTimeout(() => this.flushPendingStickyText(), 80);
      });
      this.sticky.on('closed', () => {
        this.sticky = null;
        this.pendingStickyText = undefined;
      });
    } else {
      this.sticky.show();
      this.broadcast(IPC.STICKY_SHOW, { text });
    }
  }

  closeSticky(): void {
    this.sticky?.hide();
  }

  /**
   * V1.6 便签拖动：把便签窗移动到屏幕坐标 (x, y)。
   * 渲染层上报的是「窗口左上角目标屏幕坐标」，这里沿用球窗那套取整 + 工作区夹取风格，
   * 保证便签不会被拖到屏幕外；窗口不存在（未开便签）时静默忽略。
   */
  moveSticky(x: number, y: number): void {
    const win = this.sticky;
    if (!win || win.isDestroyed()) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const [w, h] = win.getSize();
    const d = screen.getDisplayNearestPoint({ x, y });
    const wa = d.workArea;
    const nx = clamp(Math.round(x), wa.x, Math.max(wa.x, wa.x + wa.width - w));
    const ny = clamp(Math.round(y), wa.y, Math.max(wa.y, wa.y + wa.height - h));
    win.setPosition(nx, ny);
  }

  // ============ 统一通知浮层（V1.6 Toast） ============

  /**
   * 常驻 Toast 浮层窗（启动即创建、默认隐藏）：承载所有后台任务的状态/错误/成功反馈，
   * 保证即便实况窗/设置窗未开，视频识别报错、备份失败等也必定可见。
   *
   * 窗口本身透明、无框、置顶、不可移动；内容高度由渲染层经 resize-toast 回报，主进程把窗裁剪到刚好包住列表，
   * 避免透明空白区拦截点击；列表清空后渲染层下发 hide-toast，窗彻底隐藏不再挡点击。
   * 启动即创建（而非懒创建）是为了让渲染进程尽早订阅 TOAST_SHOW，规避「首条 toast 早于订阅丢失」的竞态。
   */
  private createToast(): void {
    const display = screen.getPrimaryDisplay();
    const wa = display.workArea;
    const w = TOAST_W;
    const h = 10;
    const x = wa.x + wa.width - w - TOAST_PAD;
    const y = wa.y + TOAST_PAD;
    this.toast = this.makeWindow('toast', { w, h, x, y, alwaysOnTop: true, movable: false });
    // 初始极小 + 穿透点击：未被 resize-toast 撑开前不拦截任何点击
    this.toast.setIgnoreMouseEvents(true, { forward: true });
    this.toast.on('closed', () => {
      this.toast = null;
    });
    this.toast.hide();
  }

  /** 有 toast 要展示：唤醒（显示）常驻浮层窗；窗已被销毁则重建 */
  showToast(): void {
    if (!this.toast || this.toast.isDestroyed()) this.createToast();
    this.toast?.setIgnoreMouseEvents(false);
    this.toast?.show();
  }

  /** 列表清空：隐藏浮层窗，彻底不挡点击 */
  hideToast(): void {
    this.toast?.hide();
  }

  /* ================================================================
   * V1.7 大屏通知条（board）
   * ================================================================
   * 与 toast 同范式：透明无框置顶、启动即创建（保证渲染层先订阅再收得到广播）、
   * 高度由渲染层回报后裁剪，未撑开前穿透点击。
   * 不同点：横向居中贴在屏幕偏下——一体机/教室大屏的视觉重心在下半屏，
   * 且不会挡住正在放映的课件顶部标题。
   */

  private createBoard(): void {
    const display = screen.getPrimaryDisplay();
    const wa = display.workArea;
    const w = Math.min(BOARD_W, Math.max(320, wa.width - BOARD_PAD * 2));
    const h = 10;
    const x = wa.x + Math.round((wa.width - w) / 2);
    const y = wa.y + wa.height - h - BOARD_PAD;
    this.board = this.makeWindow('board', { w, h, x, y, alwaysOnTop: true, movable: false });
    this.board.setIgnoreMouseEvents(true, { forward: true });
    this.board.on('closed', () => {
      this.board = null;
    });
    this.board.hide();
  }

  /** 推一条大屏通知：唤醒窗口并广播内容（由渲染层渲染后回报高度） */
  showBoard(): void {
    if (!this.board || this.board.isDestroyed()) this.createBoard();
    this.board?.setIgnoreMouseEvents(false);
    this.board?.show();
  }

  hideBoard(): void {
    this.board?.setIgnoreMouseEvents(true, { forward: true });
    this.board?.hide();
  }

  /** 渲染层按内容高度回报：把透明窗裁剪到刚好包住通知条，且始终贴屏幕偏下 */
  resizeBoard(height: number): void {
    const win = this.board;
    if (!win || win.isDestroyed()) return;
    if (!Number.isFinite(height) || height < 0) return;
    const display = screen.getPrimaryDisplay();
    const wa = display.workArea;
    const w = Math.min(BOARD_W, Math.max(320, wa.width - BOARD_PAD * 2));
    const h = Math.round(clamp(height, 1, Math.max(1, wa.height - BOARD_PAD * 2)));
    const x = wa.x + Math.round((wa.width - w) / 2);
    const y = wa.y + wa.height - h - BOARD_PAD;
    win.setMinimumSize(1, 1);
    const resizable = win.isResizable();
    win.setResizable(true);
    win.setBounds({ x, y, width: w, height: h });
    win.setResizable(resizable);
    // 空内容恢复穿透，避免透明区拦截大屏上的点击
    win.setIgnoreMouseEvents(h <= 4, { forward: true });
  }

  /**
   * 渲染层按内容高度回报，把透明窗裁剪到刚好包住 toast 列表（避免透明空白区拦截点击）。
   * 高度 ≤4 视为空，恢复穿透；否则可点击（按钮/关闭）。
   */
  resizeToast(height: number): void {
    const win = this.toast;
    if (!win || win.isDestroyed()) return;
    if (!Number.isFinite(height) || height < 0) return;
    const display = screen.getPrimaryDisplay();
    const wa = display.workArea;
    const w = TOAST_W;
    const h = Math.round(clamp(height, 1, Math.max(1, wa.height - TOAST_PAD * 2)));
    const x = wa.x + wa.width - w - TOAST_PAD;
    const y = wa.y + TOAST_PAD;
    win.setMinimumSize(1, 1);
    const resizable = win.isResizable();
    win.setResizable(true);
    win.setBounds({ x, y, width: w, height: h });
    win.setResizable(resizable);
    win.setIgnoreMouseEvents(h <= 4, { forward: true });
  }

  /* ================================================================
   * V1.10 本节课许可协议窗（consent）
   * ================================================================
   * 产品口径：课前老师可能正全屏放着 PPT，「要读/改写这份 PPT」这件事必须被告知，
   * 所以这个窗口与 toast / board 的意图相反——它要**最高置顶 + 抢焦点 + 不可忽略**：
   * - `alwaysOnTop(true, 'screen-saver')`：Windows 上普通 alwaysOnTop 会被全屏窗口盖住，
   *   'screen-saver' 是能压在独占全屏之上的那一档；
   * - `show()` + `focus()` + `moveTop()`：抢焦点（老师下一步就要点按钮）；
   * - `skipTaskbar`（makeWindow 统一设置）：不占任务栏，不在 Alt+Tab 里留一个幽灵条目。
   * 窗口本身仍是无框透明的「卡片贴满窗口」形态（样式见 LessonConsent.css），
   * 因此 show 出来的第一帧不会有白底闪光。
   */

  /**
   * 确保许可窗存在（懒创建 + 居中）。
   *
   * @returns 许可窗实例（可能是刚创建的，此时内容还没加载完）
   */
  private ensureConsent(): BrowserWindow {
    if (this.consent && !this.consent.isDestroyed()) return this.consent;
    const wa = screen.getPrimaryDisplay().workArea;
    const x = wa.x + Math.round((wa.width - CONSENT_W) / 2);
    const y = wa.y + Math.round((wa.height - CONSENT_H) / 2);
    const win = this.makeWindow('consent', {
      w: CONSENT_W,
      h: CONSENT_H,
      x,
      y,
      alwaysOnTop: true,
      parent: this.ball && !this.ball.isDestroyed() ? this.ball : undefined,
      modal: true,
      closable: false,
      // 尺寸与排版预算绑定（见 CONSENT_W/H 注释），锁死缩放
      resizable: false,
      // 不可拖动：这是「必须作答的弹窗」，被拖到屏幕角落只会让老师找不到它
      movable: false,
    });
    // 全屏必须也弹：构造参数里的 alwaysOnTop 只是 true（默认层级），压不住独占全屏，
    // 这里显式升到 'screen-saver' 层。
    win.setAlwaysOnTop(true, 'screen-saver');
    win.on('close', (event) => {
      if (!this.pendingConsent) return;
      event.preventDefault();
      this.refocusConsent();
    });
    win.on('hide', () => this.refocusConsent());
    win.on('blur', () => this.refocusConsent());
    win.on('minimize', () => {
      if (!this.pendingConsent) return;
      win.restore();
      this.refocusConsent();
    });
    win.webContents.on('before-input-event', (event, input) => {
      if (this.pendingConsent && (input.key === 'Escape' || (input.alt && input.key === 'F4'))) {
        event.preventDefault();
      }
    });
    win.on('closed', () => {
      this.consent = null;
      this.pendingConsent = null;
      this.restoreConsentWindows();
    });
    // 首次加载：加载完再补发一次提问（此刻渲染层已挂载）
    win.webContents.on('did-finish-load', () => {
      if (win.isDestroyed() || !this.pendingConsent) return;
      win.webContents.send(IPC.CONSENT_SHOW, this.pendingConsent);
    });
    this.consent = win;
    return win;
  }

  /**
   * 弹「本节课许可协议」。
   *
   * 时序（三条路互补，任一条通就够）：
   * ① 立即 `show + focus`：窗口是透明的，未画内容时只是一块看不见的区域，不会闪；
   * ② 已加载完 → 直接定向 send；
   * ③ 正在加载 → 交给 `did-finish-load`（见 ensureConsent），另外渲染层挂载后还会
   *    主动 `CONSENT_PENDING` 拉一次——这是首次弹窗不丢事件的最终兜底。
   *
   * @param request 本轮提问（含 requestId，渲染层原样带回）
   */
  showConsent(request: LessonConsentRequest): void {
    const win = this.ensureConsent();
    this.pendingConsent = { ...request };
    for (const other of BrowserWindow.getAllWindows()) {
      if (other !== win) this.disableForConsent(other);
    }
    win.setAlwaysOnTop(true, 'screen-saver');
    win.show();
    win.focus();
    win.moveTop();
    if (!win.webContents.isLoading()) {
      win.webContents.send(IPC.CONSENT_SHOW, request);
    }
  }

  /**
   * 收起许可窗。
   *
   * **只 hide，不 close**：下次同一节课或下一节课再问时直接复用同一个渲染进程，
   * 弹窗是「瞬间出现」而不是「先白屏 200ms」。同时清掉待发提问，
   * 避免下一次 `did-finish-load` 把旧提问又补发一遍。
   */
  hideConsent(): void {
    this.pendingConsent = null;
    const win = this.consent;
    if (win && !win.isDestroyed()) win.hide();
    this.restoreConsentWindows();
  }

  /** 禁用原生鼠标/键盘输入，不改变可见性与球的点击穿透状态。 */
  private disableForConsent(win: BrowserWindow): void {
    if (win.isDestroyed()) return;
    if (!this.consentDisabledWindows.has(win)) {
      this.consentDisabledWindows.set(win, win.isEnabled());
    }
    win.setEnabled(false);
  }

  private restoreConsentWindows(): void {
    for (const [win, enabled] of this.consentDisabledWindows) {
      if (!win.isDestroyed()) win.setEnabled(enabled);
    }
    this.consentDisabledWindows.clear();
    // V1.8.7：许可答复后，若期间有人点过球（请求打开聊天窗），此刻窗口已重新可用 —— 兑现它。
    // 否则那一次点击会「什么都没发生」，用户只会觉得球坏了。
    if (this.livePendingAfterConsent) {
      this.livePendingAfterConsent = false;
      this.showLive();
    }
  }

  /** 合并失焦/隐藏事件；延后回拉避免在原生 focus 事件里递归。 */
  private refocusConsent(): void {
    if (!this.pendingConsent || this.consentFocusQueued) return;
    this.consentFocusQueued = true;
    setImmediate(() => {
      this.consentFocusQueued = false;
      const win = this.getConsentWindow();
      if (!this.pendingConsent || !win) return;
      win.setAlwaysOnTop(true, 'screen-saver');
      if (!win.isVisible()) win.show();
      win.moveTop();
      win.focus();
    });
  }

  /** 许可窗实体的只读访问（ipc 层用它校验「答复确实来自许可窗」） */
  getConsentWindow(): BrowserWindow | null {
    const win = this.consent;
    return win && !win.isDestroyed() ? win : null;
  }

  // ============ 截图蒙层（每屏） ============

  startScreenshot(): void {
    this.cancelScreenshot();
    for (const display of screen.getAllDisplays()) {
      const win = this.makeWindow('overlay', {
        w: display.bounds.width,
        h: display.bounds.height,
        x: display.bounds.x,
        y: display.bounds.y,
        alwaysOnTop: true,
      });
      this.overlays.push(win);
      const payload = { displayId: display.id, bounds: display.bounds };
      // v1.0.3 修复「点击截图无响应」：旧实现建窗后立即 broadcast OVERLAY_BEGIN，
      // 事件早于蒙层渲染进程 useEffect 订阅注册即丢失（稳定复现）；且广播到全部窗口，
      // 多屏时每个蒙层都会收到其他屏 payload。改为等本窗渲染就绪后 targeted send 再 show。
      win.webContents.once('did-finish-load', () => {
        if (win.isDestroyed()) return;
        // 再等两帧，确保 React 挂载、ipcRenderer.on 完成订阅后再发事件
        void win.webContents
          .executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))')
          .catch(() => undefined)
          .then(() => {
            if (win.isDestroyed()) return;
            win.webContents.send(IPC.OVERLAY_BEGIN, payload);
            win.show();
          });
      });
    }
  }

  cancelScreenshot(): void {
    for (const win of this.overlays) {
      if (!win.isDestroyed()) win.close();
    }
    this.overlays = [];
    this.broadcast(IPC.OVERLAY_END, undefined);
  }

  /** 框选完成：取对应屏蒙层关闭其余，结果由 ipc 调用 ScreenshotService 后回传 live */
  finishScreenshot(): void {
    // 实际截图在 ipc 层调用 ScreenshotService.capture，这里仅收尾蒙层
    this.cancelScreenshot();
  }

  // ============ 球状态广播 ============

  /** v1.2：状态已拓宽为含情绪态（listening / thinking / confident / uncertain），故用 BallStatusState */
  setBallStatus(state: BallStatusState, message?: string): void {
    this.broadcast(IPC.BALL_STATUS, { state, message });
  }

  // ============ 前台应用名（M4 引用卡来源，3s 缓存） ============

  async getForegroundApp(): Promise<string> {
    const now = Date.now();
    if (now - this.fgCache.at < 3000) return this.fgCache.name;
    return new Promise<string>((resolve) => {
      const script = `
        Add-Type @"
        using System; using System.Runtime.InteropServices;
        public class W { [DllImport(\\"user32.dll\\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\\"user32.dll\\")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid); }
        "@
        $hw = [W]::GetForegroundWindow(); $pid=0; [W]::GetWindowThreadProcessId($hw, [ref]$pid) | Out-Null;
        $p = Get-Process -Id $pid -ErrorAction SilentlyContinue; if($p){$p.MainWindowTitle+'|'+$p.ProcessName} else {'未知应用'}
      `;
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: 3000 },
        (err, stdout) => {
          const name = err
            ? '未知应用'
            : (stdout.split('|')[1] || stdout.split('|')[0] || '未知应用').trim();
          this.fgCache = { name, at: Date.now() };
          resolve(name);
        },
      );
    });
  }

  // ============ 广播 + 隐藏 ============

  /**
   * fix4：按设置即时把「实况窗是否显示在任务栏」应用到已存在的 live 窗口。
   *
   * 只有 role='live' 受控，其余窗口创建时恒 skipTaskbar:true，不在这里动。
   * setSkipTaskbar(!value)：value=true（默认）→ 显示 → skipTaskbar:false；
   * value=false → 隐藏 → skipTaskbar:true。用 === false 兜底，字段缺失按显示处理。
   * 做成 public 是为了让 ipc.ts 的 SETTINGS_SET 也能显式调用（与 broadcast 钩子二选一即可，
   * 两处都调也没问题：liveSkipTaskbarApplied 会挡掉重复的原生调用）。
   */
  applyLiveTaskbarSetting(): void {
    const skip = this.store.getSettings().liveShowInTaskbar === false;
    if (this.liveSkipTaskbarApplied === skip) return;
    this.liveSkipTaskbarApplied = skip;
    const live = this.live;
    if (live && !live.isDestroyed()) live.setSkipTaskbar(skip);
  }

  /** Valpha-fix5：窗口首帧拉「当前实验」，也供 ipc.ts 判空 */
  currentLabSpec(): LabSession | null {
    return this.pendingLabSpec;
  }

  /**
   * Valpha-fix5：打开 3D 实验台并下发实验规格。
   *
   * 时序三保险（与许可窗同款，任何一条通就够，杜绝首开白屏）：
   *  ① show 之后若已加载完 → 直接定向 send；
   *  ② 正在加载 → did-finish-load 补发；
   *  ③ 渲染层挂载后主动 `lab.current()` 再拉一次。
   */
  showLab(spec: LabSession): void {
    this.pendingLabSpec = spec;
    const win = this.ensureLab();
    if (win.isMinimized()) win.restore();
    /**
     * Valpha-fix8：`showInactive()` 而不是 `show() + focus()`。
     *
     * 边栏是老师在 PPT 放映中唤出的辅助窗。`show()` 会把焦点从放映窗口抢走，
     * Windows 上 PowerPoint 一旦失焦就会把全屏放映退回编辑视图 —— 老师点一次球，
     * 课就断一次。`showInactive` 只显示不抢焦点；老师要拖滑块时点一下自然获得焦点。
     */
    win.showInactive();
    this.sendLabSpec(spec);
  }

  /**
   * Valpha-fix16：**叉掉题解并停止**（`close-lab` 命令走这里）。
   *
   * 三件事一次做完：
   *  ① 清掉 `pendingLabSpec` —— 下次点球是一份全新的题解，不复原刚被叉掉的那一份；
   *  ② 广播 `LAB_STOP` —— 渲染层停播放 / 停 rAF / 停动画，隐藏窗口不再空转 WebGL；
   *  ③ `hide()` 而不是 `close()`：窗口留着，下次点球"秒开"，不必重建 WebGL 上下文
   *     （重建一次要 300–600ms）。真正的销毁统一由 `destroyAll()` 在退出时处理。
   *
   * 后台生成的取消在 ipc 层的 `cancelLabGeneration()`（先于本方法调用）。
   * 两层配合才不会「叉掉之后几秒模型返回、又自己弹回来」。
   */
  closeLab(): void {
    this.pendingLabSpec = null;
    const win = this.lab;
    if (!win || win.isDestroyed()) return;
    win.webContents.send(IPC.LAB_STOP);
    win.hide();
  }

  /**
   * Valpha-fix12：实验台是否已经显示着。
   *
   * 点球分流要用它来避免「重复点球 = 重复截屏 + 重复烧一次视觉模型」：
   * 窗已经在，就只把它重新显示出来，不重跑按题生成。
   */
  isLabVisible(): boolean {
    const win = this.lab;
    return Boolean(win && !win.isDestroyed() && win.isVisible());
  }

  /** 规格变更（AI 选题返回 / 设置里换默认实验）时只推事件，不抢焦点 */
  sendLabSpec(spec: LabSession): void {
    this.pendingLabSpec = spec;
    const win = this.lab;
    if (!win || win.isDestroyed()) return;
    if (!win.webContents.isLoading()) win.webContents.send(IPC.LAB_SPEC, spec);
  }

  private ensureLab(): BrowserWindow {
    if (this.lab && !this.lab.isDestroyed()) return this.lab;
    const wa = screen.getPrimaryDisplay().workArea;
    /**
     * 贴右侧：`x = 工作区右边 - 宽 - 留白`。
     *
     * 小屏夹取：宽不低于 380（再窄参数滑块就没法拖了），高不低于 480。
     * 用 `Math.min(LAB_W, ...)` 而不是固定值 —— 1280×720 的投影仪笔记本上，
     * 448 的边栏会占掉三分之一屏宽，夹到 380 仍能塞下画布与读数。
     */
    const w = Math.min(LAB_W, Math.max(380, Math.round(wa.width * 0.42)));
    const h = Math.max(480, wa.height - LAB_DOCK_GAP * 2);
    const x = wa.x + wa.width - w - LAB_DOCK_GAP;
    const y = wa.y + LAB_DOCK_GAP;
    const win = this.makeWindow('lab', { w, h, x, y, resizable: false, alwaysOnTop: true });
    win.webContents.on('did-finish-load', () => {
      if (!win.isDestroyed() && this.pendingLabSpec) {
        win.webContents.send(IPC.LAB_SPEC, this.pendingLabSpec);
      }
    });
    win.on('closed', () => {
      this.lab = null;
    });
    this.lab = win;
    return win;
  }

  broadcast(channel: string, payload?: unknown): void {
    // fix4：设置变更的 IPC 广播（SETTINGS_SET 等）统一从这里经过，借这个漏斗让
    // 「实况窗显示在任务栏」开关即时生效，不必重启，也不依赖渲染层再来一次 IPC。
    if (channel === IPC.SETTINGS_CHANGED) this.applyLiveTaskbarSetting();
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    }
  }

  hideAll(): void {
    if (this.pendingConsent) {
      this.refocusConsent();
      return;
    }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && win !== this.ball) win.hide();
    }
    this.ball?.show();
  }

  /** 退出：关闭全部（保留托盘由托盘逻辑决定） */
  destroyAll(): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.destroy();
    }
  }
}

// 避免未用变量告警（shell 预留给未来打开外部链接）
void shell;
