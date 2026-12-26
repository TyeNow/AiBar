/**
 * AiBAR 主进程入口：单实例锁、生命周期、aibar-file:// 协议、全局快捷键、系统托盘、开机自启、截图服务。
 * 窗口/IPC 的完整实现见 windows.ts / ipc.ts / screenshot-service.ts。
 * V1.8.4：全局划词监听与划词气泡窗已整体移除，选中文字不再触发任何 UI。
 */
import { Tray, app, globalShortcut, nativeImage, net, protocol } from 'electron';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { IPC, type Settings } from '../shared/types';
import { WindowManager } from './windows';
import { StoreService } from './store';
import { ScreenshotService } from './screenshot-service';
import { AiService } from './ai-service';
import { DetectorService } from './detector';
import { ClassIslandClient } from './classisland';
import { ActiveModeService } from './active-mode';
import { BackupService } from './backup-service';
import { ScheduleService } from './schedule-service';
import { createLiveScheduleReader } from './schedule-live';
import { makeScheduleFallback } from './schedule-fallback';
import { buildAppMenu, registerIpc, syncShortcuts, type IpcDeps } from './ipc';
import { appendErrorLog } from './error-log';
import { reportFailure, setFailureReporter } from './failure-report-bus';

/**
 * 全局异常兜底（V1.8.5）。
 *
 * 主进程此前**没有任何** unhandledRejection / uncaughtException 兜底：
 * 任何漏接的报错都会静默消失——用户只看到「功能点了没反应」，
 * 我们这边也查不到原因（打包成 exe 之后 console 输出对用户不可见，没有终端）。
 * 现在统一做两件事：
 * ① 落进 userData/aibar-error.log（用户反馈时把这个文件发来即可定位）；
 * ② 未捕获异常额外弹一条 toast —— 至少让用户知道「出事了」，而不是默默失灵。
 *
 * 之所以「记下但不退出」：这是上课时用的工具，崩了整个窗口就没了；
 * 降级运行（某个功能失灵）比整个 App 死掉更可接受。
 */
function installGlobalErrorGuard(): void {
  process.on('unhandledRejection', (reason) => {
    console.error('[main] 未处理的 Promise 拒绝：', reason);
    appendErrorLog('unhandledRejection', reason);
    // fix24：只上报事件类型，reason 原文一个字都不出本机
    reportFailure({ kind: 'app_crash', stage: 'main_process', errorCode: 'unhandled_rejection' });
  });
  process.on('uncaughtException', (err) => {
    console.error('[main] 未捕获异常：', err);
    appendErrorLog('uncaughtException', err);
    // fix24：错误堆栈只写本地日志，上报的只有一个枚举码
    reportFailure({ kind: 'app_crash', stage: 'main_process', errorCode: 'uncaught_exception' });
    try {
      windows.showToast();
      windows.broadcast(IPC.TOAST_SHOW, {
        id: 'main-uncaught-exception',
        kind: 'error',
        title: 'AiBAR 遇到一个错误',
        message: '某个功能可能没有完全生效。详情见「关于」页里的错误日志。',
      });
    } catch {
      /* toast 弹不出去就算了，日志已经记下了 */
    }
  });
}

// 自定义 scheme 必须在 app ready 之前注册为 standard，否则 aibar-file:// 的 URL 解析错误导致白屏
protocol.registerSchemesAsPrivileged([
  { scheme: 'aibar-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// Vbeta：云端登录改为「账号密码」在应用内完成，不再注册 aibar:// 自定义协议、
// 不再有 Gitee 设备流与 deep link 回跳。上面只保留本地文件用的 aibar-file:// 注册。

// 全局异常兜底必须最先装上：连 bootstrap 自身的失败也要留下痕迹
installGlobalErrorGuard();

// 单实例锁：第二个实例直接退出，首个实例收到 second-instance 事件
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void bootstrap().catch((err) => console.error('[main] 启动失败：', err));
}

const isDev = !!process.env.VITE_DEV_SERVER_URL;
const store = new StoreService();
const windows = new WindowManager(store);
const screenshot = new ScreenshotService();
const aiService = new AiService(store);
/** fix24：全局错误守卫比 AiService 先装，这里把真正的发送器补注册上去 */
setFailureReporter((r) => void aiService.cloudFailureReport(r));
// V1.5：classisland 兼容模式 + 主动模式三件套（detector / classisland / activeMode）
const detector = new DetectorService();
const classisland = new ClassIslandClient(() => store.getSettings());
const activeMode = new ActiveModeService(() => store.getSettings(), classisland, detector);
// V1.6：自动备份（定时全量备份 + 状态广播 + 旧备份清理）
const backup = new BackupService(store, windows);
/**
 * V1.7 课表引擎（课前备课 / 课间复盘的时机判定）。
 * 主动推送（nudge）外壳已在 V1.8.4 收尾阶段整体移除，这里只保留课表引擎本身。
 *
 * V1.12：注入「每次重算都重读 ClassIsland 档案」的读取器。
 * 课表来源（`settings.scheduleSource`）决定走哪条路：
 * - `imported`（默认/老配置）：只用导入快照，行为与 V1.8 一字不差；
 * - `classisland`：每次重算都重读档案，ClassIsland 里改了课 / 临时调课，AIBAR 立刻跟上。
 * 读取器读不到档案时返回 null，ScheduleService 自动回落到导入快照（不抛异常、不失效）。
 */
const schedule = new ScheduleService(
  () => store.getSettings(),
  createLiveScheduleReader(() => store.getSettings().classIslandDirPath ?? ''),
);
let tray: Tray | null = null;
/**
 * 上一次已应用过的 `ballAlwaysVisible`。
 *
 * 用来避免「每次设置写盘都 showBall()」把老师手动隐藏的球顶回来 ——
 * 只有这个值真的变了才需要应用（详见 afterSettings 里的注释）。
 * 初值取 null 而非当前设置值：启动时的首轮写盘仍会应用一次，与旧行为一致。
 */
let lastAppliedBallAlwaysVisible: boolean | null = null;

async function bootstrap(): Promise<void> {
  await app.whenReady();

  registerFileProtocol();
  await store.init();
  screenshot.init();
  windows.init();
  // V1.6 需求 7：启动即应用一次运行优先级（持久化值已由 store 恢复）
  applyRunPriority(store.getSettings().runPriority);
  // V1.6 需求 3：按 settings.autoBackup.enabled 启动/不启动自动备份
  backup.start();
  // V1.7：课表引擎（课前备课 / 课间复盘的时机判定）
  schedule.start();
  schedule.on('change', (state) => {
    windows.broadcast(IPC.SCHEDULE_CHANGED, state);
    // V1.12：课表变了（ClassIsland 改了课 / 临时调课生效 / 跨了一节），
    // 主动模式的课表兜底值也要跟着重算 —— 否则它会停在上一节的信息上，
    // 直到下一次 ClassIsland 状态变化（便携版根本不会有）才更新。
    activeMode.refresh();
  });

  // V1.5：启动三服务并广播各自状态变化（classisland / detection / active-mode）
  detector.start();
  classisland.start();
  detector.on('change', (state) => windows.broadcast(IPC.DETECTION_CHANGED, state));
  classisland.on('change', (status) => windows.broadcast(IPC.CLASSISLAND_CHANGED, status));
  activeMode.on('change', (state) => windows.broadcast(IPC.ACTIVE_MODE_CHANGED, state));
  /**
   * V1.12 课表兜底：ClassIsland 进程连不上时，用**课表推导**的相位与科目顶上。
   *
   * 为什么需要（便携版的最后一环）：Windows 上只有 zip 便携版，ClassIsland 本机
   * 不提供 HTTP 接口，所以便携版用户的实时状态永远拿不到 —— 而按科目触发正需要它。
   * 课表服务已能从档案实时算出（临时调课、多周轮换都算得对），这里把它接上。
   *
   * 读的是课表服务的**当前快照**（它自己每 30s 重读档案），不额外读盘。
   */
  /**
   * V1.12 课表兜底：ClassIsland 进程连不上时，用**课表推导**的相位与科目顶上。
   *
   * 为什么需要（便携版的最后一环）：Windows 上只有 zip 便携版，ClassIsland 本机
   * 不提供 HTTP 接口，所以便携版用户的实时状态永远拿不到 —— 而按科目触发正需要它。
   *
   * 读的是课表服务的**当前快照**（它自己每 30s 重读档案），不额外读盘。
   *
   * 取科目与三档判定的逻辑全在 `schedule-fallback.ts`（纯函数 + 工厂，被测试直接 require
   * 并断言返回值）。这里只做一件事：把兜底读值器挂上去。
   * 上一版在这里就地写逻辑，测试只能对源码做正则，挡不住「代码在、结果丢」。
   */
  activeMode.setScheduleFallback(makeScheduleFallback(schedule));
  activeMode.refresh(); // 依据初始 settings / classisland / detection 计算初始主动模式状态

  const deps: IpcDeps = {
    store,
    windows,
    screenshot,
    ai: aiService,
    detector,
    classisland,
    activeMode,
    backup,
    schedule,
    afterSettings: (s: Settings) => {
      app.setLoginItemSettings({ openAtLogin: s.autoStart });
      /**
       * V1.0.0-alpha 审查查出的缺陷：这里原先是 `if (s.ballAlwaysVisible) windows.showBall();`
       * —— **每一次设置写盘**都会把球显示出来。
       *
       * 后果（100% 复现）：老师从托盘菜单「隐藏悬浮球」把球收起来，然后在设置里打一个字
       * （提示词、称呼、翻译语言……这些都是每字符写盘），球就自己回到桌面了。
       * 而 `windows.ts` 的注释明确写着「ballAlwaysVisible 不阻止手动隐藏」——
       * 手动隐藏不是设置项，却被下一次写盘无条件顶回来。
       *
       * 现在只在**这个值真的变了**时才应用：记录上一次的值，相同就跳过。
       * 这样「手动隐藏 + 改别的设置」不会再让球冒出来，
       * 而「把常显开关打开」仍然立刻生效。
       */
      if (s.ballAlwaysVisible !== lastAppliedBallAlwaysVisible) {
        lastAppliedBallAlwaysVisible = s.ballAlwaysVisible;
        if (s.ballAlwaysVisible) windows.showBall();
      }
      // V1.6 需求 7：设置变更即应用运行优先级（值本身由 store 持久化）
      applyRunPriority(s.runPriority);
      // V1.6 需求 3：设置变更同步自动备份启停与间隔/保留份数
      backup.sync(s);
      // V1.7：课表变更后立即重算（时间轴要马上反映新录入的节次）
      schedule.refresh();
      // V1.5：设置变更后重读 settings 并重算主动模式；classisland 手动/HTTP 配置下轮生效
      classisland.refresh();
      activeMode.refresh();
      // D18 + 决策 #49：设置变更后热重绑全局快捷键（无需重启）。
      // 必须走 ipc.ts 的 syncShortcuts：它先 unregisterAll 再逐条注册，最后把**真实注册结果**
      // 广播给渲染层（设置页据此把冲突项标红）。本文件旧的那份注册逻辑只管注册、不广播——
      // 注册失败只在 console warn 一行，设置页会一直显示「已生效」。
      syncShortcuts(deps);
    },
  };
  /**
   * 启动路径上**只注册这一次**（在 registerIpc 内部的 setImmediate 里，见 ipc.ts）。
   *
   * 这里曾经还有一句 `registerShortcuts(deps)`，与 ipc.ts 的 `syncShortcuts(deps)` 做同一件事，
   * 于是启动时出现两轮 `unregisterAll` + 注册。危险之处在于两份逻辑都不广播：
   * 一旦调用顺序变成「广播的那次在前、不广播的那次在后」，设置页拿到的就是**上一个版本**的
   * 注册结果——显示「已生效」，实际按下去没反应。删掉本文件那份后，注册路径只剩一处，
   * 「广播到的状态 == 最终生效的注册」变成结构性成立，而不是靠调用顺序自觉。
   */
  registerIpc(deps);
  createTray(deps);

  // 开机自启（D18）：以 settings.autoStart 为准
  app.setLoginItemSettings({ openAtLogin: store.getSettings().autoStart });

  app.on('second-instance', () => {
    windows.showBall();
  });
  // Vbeta：不再需要 aibar:// OAuth 回跳，open-url 监听一并移除

  // 托盘常驻：关闭全部窗口不退出（E3）
  app.on('window-all-closed', () => undefined);

  app.on('before-quit', () => {
    globalShortcut.unregisterAll();
    detector.stop();
    classisland.stop();
    backup.stop();
  schedule.stop(); // V1.7：停掉课表轮询定时器，杜绝定时器泄漏导致无法退出
    activeMode.dispose(); // V1.6：解绑 classisland / detector 订阅并清空监听
    tray?.destroy();
    tray = null;
  });
}

/**
 * 运行优先级 → Windows 进程优先级类（V1.6 需求 7）。
 * low 用 BelowNormal 而非 Idle：Idle 会让 AiBAR 在系统稍有负载时几乎不被调度，悬浮球会「卡死」。
 */
const PRIORITY_CLASS: Record<Settings['runPriority'], string> = {
  low: 'BelowNormal',
  normal: 'Normal',
  high: 'AboveNormal',
};

/**
 * 应用运行优先级：用 PowerShell 把当前 AiBAR 进程的 PriorityClass 设为目标值。
 * 全程 try/catch + 回调内守卫：PowerShell 缺失/受策略限制/权限不足时只 console.warn，
 * 绝不影响启动与运行（失败即保持系统默认 Normal）。
 */
function applyRunPriority(priority: Settings['runPriority'] | undefined): void {
  try {
    if (process.platform !== 'win32') return;
    const level: Settings['runPriority'] =
      priority === 'low' || priority === 'high' ? priority : 'normal';
    const cls = PRIORITY_CLASS[level];
    // 换行拼接（不能用 ';' 拼 try / catch：PowerShell 要求 catch 紧跟 try 块）
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      '$ProgressPreference = "SilentlyContinue"',
      'try {',
      `  $p = Get-Process -Id ${process.pid} -ErrorAction Stop`,
      `  $p.PriorityClass = '${cls}'`,
      "  Write-Output 'OK'",
      '} catch {',
      "  Write-Output 'FAIL'",
      '}',
    ].join('\n');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 8000, windowsHide: true },
      (err, stdout) => {
        const out = (stdout || '').trim();
        if (!out.includes('OK')) {
          console.warn(`[main] 运行优先级（${level}/${cls}）未生效${err ? `：${err.message}` : ''}`);
          return;
        }
        console.log(`[main] 运行优先级已应用：${level}（${cls}）`);
      },
    );
  } catch (err) {
    console.warn('[main] 运行优先级应用失败（忽略）', err);
  }
}

/** aibar-file:// 协议：把 dist/renderer 作为应用根提供（附录 B：base './' 相对资源） */
function registerFileProtocol(): void {
  const rendererDir = path.join(__dirname, '..', '..', 'dist', 'renderer');
  protocol.handle('aibar-file', (request) => {
    const url = new URL(request.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const filePath = path.normalize(path.join(rendererDir, rel));
    // 防路径穿越：解析后必须仍在 rendererDir 内
    if (!filePath.startsWith(rendererDir)) {
      return new Response('Forbidden', { status: 403 });
    }
    return net.fetch(pathToFileURL(filePath).toString());
  });
}

/** 系统托盘（E3）：左键显示球，右键菜单（V1.6：与悬浮球右键菜单同源，均来自 buildAppMenu） */
function createTray(deps: IpcDeps): void {
  const iconPath = path.join(__dirname, '..', '..', 'build', 'tray.png');
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.setToolTip('AiBAR — 选中即提问，截图即提问');

  tray.setContextMenu(buildAppMenu(deps));
  tray.on('click', () => windows.showBall());
}

// dev 环境标记（供排查）
if (isDev) {
  console.log('[main] dev 模式：渲染层走 vite dev server，IPC =', IPC.WINDOW_COMMAND);
}
