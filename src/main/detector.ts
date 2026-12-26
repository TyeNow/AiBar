/**
 * DetectorService（V1.5 / R13 → Valpha-fix14 纠偏）：判定 PPT / 希沃白板 / 展台是否在用。
 *
 * ## fix14 改了什么（老师两轮真机反馈的根因）
 *
 * R13 把 `ppt` 定义成 `进程在 && 有铺满显示器的放映窗口`，窗口层用
 * `findSlideshow()` 按类名 / 几何裁决。真机上 WPS 放映窗口标题明明写着
 * `WPS Presentation Slide Show - [...]`，却因为类名 / DPI / 几何匹配不稳被判成 false，
 * 结果「PPT 放映中点球只弹实况窗」。老师原话：「你就检测一个进程就这么难？去修！」
 *
 * 现口径：**放映类进程在即判演示**。窗口枚举仍跑，但只做诊断增强
 * （`slideshow` / `probeOk` / `lastSlideshow`），**绝不否决进程信号**；
 * 并新增「标题含 Slide Show / 放映 / 演示」判据。进程整个消失是唯一的退出信号。
 *
 * `sampleNow()`（点球）与 `tick()`（自动门控）用同一口径，避免状态漂移。
 *
 * ## 为什么不保留旧的退出去抖
 *
 * 去抖原本用来区分「放映窗口」和「编辑窗口」，防止老师备课开着 PPT 就一直挂图解。
 * 但它建立在「窗口枚举可信」这个前提上——WPS 上这个前提不成立，代价是**真放映被漏判**。
 * 两害相权：漏判会让老师点球打不开实验台（功能不可用），误判只是多开一个窗口（可关闭）。
 */
import { execFile } from 'node:child_process';
import type { DetectionState } from '../shared/types';
import { findSlideshow, probeWindows, titleLooksLikeSlideshow, WindowProbeService } from './window-probe';
import type { ProbeResult, WindowInfo } from './window-probe';

const POLL_MS = 3000;
const EXEC_TIMEOUT_MS = 3000;

/**
 * Valpha-fix13：点球即时采样的两段硬超时。
 *
 * 点球是老师的显式动作，宁可多花 1–2s 拿真事实，也不能读几秒前的旧状态；
 * 但绝不能让「点一下球」被一个卡死的 PowerShell 无限拖住，所以两段都设上限，
 * 超时就按下面的兜底口径回退。
 */
const SAMPLE_PROC_TIMEOUT_MS = 1200;
const SAMPLE_WIN_TIMEOUT_MS = 3500;

/** 给一次性采样套硬超时；超时返回 fallback，不让点球等待卡死的子进程 */
async function withSampleTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type ChangeCallback = (state: DetectionState) => void;

/** 通过 tasklist 取进程镜像名（首列），统一转大写；非 Windows 直接返回空列表（不 spawn） */
function listSystemProcessNames(): Promise<string[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise<string[]>((resolve, reject) => {
    execFile(
      'tasklist',
      ['/FO', 'CSV', '/NH'],
      { timeout: EXEC_TIMEOUT_MS, windowsHide: true },
      (err, stdout) => {
        if (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        const names: string[] = [];
        // 兜底：stdout 非字符串（被杀进程/编码异常）时按空列表处理，不抛类型错误
        if (typeof stdout !== 'string' || !stdout) {
          resolve(names);
          return;
        }
        for (const line of stdout.split(/\r?\n/)) {
          const m = /^"([^"]+)"/.exec(line.trim());
          if (m && m[1]) names.push(m[1].toUpperCase());
        }
        resolve(names);
      },
    );
  });
}

/**
 * Valpha-fix13：采样源。
 *
 * 把「读进程名单」和「枚举窗口」抽成可替换的依赖，不是为了写而写：
 * 老师反馈的两个 bug 都只发生在 Windows 现场（PPT 放映中点球、退出放映后点球），
 * 而自动化环境是 Linux，真实采样恒为空。有了这一层，单测能精确模拟
 * 「进程在 + 放映窗口在」和「进程还在但放映窗口已关」两种状态，
 * 把真机逻辑钉死，而不是只验源码里有没有某个字符串。
 */
export interface DetectorSamplers {
  listProcessNames(): Promise<string[]>;
  probeWindows(): Promise<ProbeResult>;
}

const DEFAULT_SAMPLERS: DetectorSamplers = {
  listProcessNames: listSystemProcessNames,
  probeWindows: () => probeWindows(),
};

/**
 * 目标进程名（统一大写比较）。
 *
 * V1.9 R23：改为 export——诊断包在导出瞬间会用同一份名单现采一次 tasklist，
 * 名单只能有一处，否则两边漂移会出现「检测说有 PPT、诊断包说没有」的怪事。
 */
/**
 * Valpha-fix14：放映类进程名单。
 *
 * 老师给的现场截图是 WPS 放映窗口：「WPS Presentation Slide Show - [第三章 2 磁感应强度 磁通量.pptx]」。
 * 上一版把 `ppt` 交给一次性窗口枚举 `findSlideshow()` 裁决，WPS 的窗口类名 / 几何一旦对不上，
 * 进程明明在放映却被否决回「没演示」，点球就只弹实况窗。老师原话：
 * 「你就检测一个进程就这么难？去修！」
 *
 * 按这个口径把判定收回进程层：**放映类进程在，就认为在演示**。
 * 窗口枚举降级为纯诊断（`slideshow` 字段），只增强、不否决；WPS 的进程名补齐，
 * 并额外认「标题里带 Slide Show / 放映 / 演示」的窗口（见 window-probe.ts）。
 *
 * WPS 演示的实际进程名随版本不同：wpp.exe（演示主程序）、wps.exe（整合版里也可能承载
 * 演示）、wpspresentation.exe。全部列入，宁可多认一个 WPS 进程，也不能漏掉真放映。
 */
export const PPT_NAMES = new Set([
  'POWERPNT.EXE',
  'WPP.EXE',
  'WPSPRESENTATION.EXE',
  'WPS.EXE',
]);
export const WHITEBOARD_NAMES = new Set(['EASINOTE.EXE', 'SEEWOBOARD.EXE']);
export const VISUALIZER_NAMES = new Set([
  'SEEWOLINK.EXE', 'EASIPRESENTER.EXE', 'SEEWOPRESENTER.EXE', 'SEEWOVISUALIZER.EXE',
]);

/**
 * 把「放映类进程在不在」合成最终的 `ppt` 布尔值。
 *
 * Valpha-fix14：口径统一为**进程在即演示**（老师：「你就检测一个进程就这么难？」）。
 * 旧实现让窗口枚举决定 `ppt`，还叠了一层「连续两次没看到放映窗口就退」的去抖；
 * WPS 放映窗口的类名 / 几何一旦匹配不上，进程明明在放映也会被判 false，
 * 于是点球只弹实况窗。这是两轮真机反馈的根因，不是哪个词没补上。
 *
 * 现在：
 * - 进程不在 → 立即 false（唯一确定信号，不等）
 * - 进程在   → 立即 true，去抖计数清零
 *
 * `slideshow` 仅作诊断字段保留在参数里（调用方仍传，便于诊断包看窗口状态），
 * 但**不参与裁决**。exitStreak 也一并归零，避免两条时间线积累无用状态。
 *
 * 抽出纯函数仍是为了单测：进程名单解析、WPS 多进程名、退出/关闭两态都能脱离
 * Windows 钉死，不必靠真机复现「球不动了」这类难查问题。
 */
export function nextPptState(
  prev: { ppt: boolean; exitStreak: number },
  pptProc: boolean,
  slideshow: boolean | undefined,
): { ppt: boolean; exitStreak: number } {
  void prev;
  void slideshow;
  return { ppt: pptProc, exitStreak: 0 };
}

export class DetectorService {
  /** 默认走真实系统采样；自动化验收可注入模拟的 Windows 现场 */
  constructor(private readonly samplers: DetectorSamplers = DEFAULT_SAMPLERS) {}

  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  /** 运行标记：stop() 之后仍在途的那次采样结果不再落地/广播，避免「停止后残留一次状态变化」 */
  private running = false;
  private state: DetectionState = { ppt: false, seewoWhiteboard: false, seewoVisualizer: false };
  private readonly listeners = new Set<ChangeCallback>();
  /** R13：常驻窗口探针（只在有放映类进程时才活着） */
  private readonly probe = new WindowProbeService();
  /** 连续多少次采样没看到放映窗口（用于退出确认） */
  private exitStreak = 0;
  /** N06：有「程序隐藏规则」时探针必须常驻（见 setProbeAlwaysOn） */
  private probeAlwaysOn = false;
  /** 上一次采样时报出的放映窗口（诊断用） */
  private lastSlideshow: string | null = null;

  /** 返回当前检测快照（拷贝，避免调用方改内部状态） */
  getDetection(): DetectionState {
    return { ...this.state };
  }

  /**
   * Valpha-fix13：点球专用的「即时现场事实」。
   *
   * ## 为什么不能继续用 getDetection()
   *
   * `getDetection()` 是 3s 轮询的状态缓存，还叠了两层时间滞后：
   *  - 退出放映要连续 2 次采样确认（`EXIT_CONFIRM_SAMPLES`，约 6s）；
   *  - 常驻探针的窗口帧 12s 后才判过期（`SNAPSHOT_STALE_MS`）。
   *
   * 于是老师「按 F5 立刻点球」或「关掉 PPT 立刻点球」，主进程读到的都是几秒前的旧事实。
   * 这就是两轮真机反馈里「PPT 开着却进实况窗 / 关了 PPT 却还进实验台」的根因——
   * 不是分流规则写错，而是**喂给规则的事实是陈旧的**。修规则只会继续打地鼠。
   *
   * ## 改法
   *
   * 点球是低频、显式的动作，值得现采一次：
   *  1. 现跑一次 tasklist 拿进程名单（硬信号：进程没了就是没了）；
   *  2. PPT 进程在时，再跑一次**一次性**窗口枚举（`probeWindows()` 的 `-Once`），
   *     直接判此刻有没有铺满显示器的放映窗口——不读常驻探针的轮询帧，不受 12s 过期影响；
   *  3. **不套 hysteresis**：去抖是给「自动弹窗」防闪烁用的，不该拦老师手动点球；
   *  4. 全程硬超时，探针不可用就回退进程判定（与 tick() 的兜底口径一致）。
   *
   * ## 边界
   *
   * 只返回结果，**不写 this.state**：轮询状态机与 `exitStreak` 仍由 tick() 独自维护，
   * 一次性事实不参与去抖计数，免得两条时间线互相打架。自动门控继续用缓存即可。
   */
  async sampleNow(): Promise<DetectionState> {
    const names = await withSampleTimeout<string[] | null>(
      this.samplers.listProcessNames().catch(() => null),
      SAMPLE_PROC_TIMEOUT_MS,
      null,
    );
    // tasklist 超时/失败：没有任何可信事实，退回缓存而不是臆断
    if (!names) return this.getDetection();

    /**
     * Valpha-fix14：**进程在即判演示**。
     *
     * 这是老师明确要的口径（「你就检测一个进程就这么难？」）。fix13 在这里让
     * `findSlideshow()` 的一次性窗口枚举把进程信号否决掉：WPS 放映窗口标题明明写着
     * `Slide Show`，却因为类名 / 几何匹配不稳被判成 false，点球只弹实况窗。
     *
     * 现在窗口枚举只做两件事：① 给诊断包填 `slideshow` / `probeOk`；
     * ② 用「放映窗口标题」增强识别（见 window-probe.ts 的 `titleLooksLikeSlideshow`）。
     * **它绝不再改写 `ppt`** —— 进程在，`ppt` 就是 true。
     */
    const pptProc = names.some((n) => PPT_NAMES.has(n));
    let slideshow: boolean | undefined;
    let probeOk: boolean | undefined;

    if (pptProc) {
      const result = await withSampleTimeout<ProbeResult | null>(
        this.samplers.probeWindows().catch(() => null),
        SAMPLE_WIN_TIMEOUT_MS,
        null,
      );
      if (result?.ok) {
        probeOk = true;
        const hit = findSlideshow(result.windows, result.monitors, {
          processNames: new Set([...PPT_NAMES, ...WHITEBOARD_NAMES, ...VISUALIZER_NAMES]),
          selfPids: new Set([process.pid]),
        });
        // 诊断增强：几何/类名命中，或任一可见窗口标题带 Slide Show / 放映 / 演示
        slideshow = hit !== null || result.windows.some(titleLooksLikeSlideshow);
      } else {
        probeOk = result ? false : undefined;
        slideshow = undefined;
      }
    } else {
      // 进程整个不在：确定信号，立即判 false，也不必跑窗口枚举
      slideshow = false;
    }

    return {
      ppt: pptProc,
      seewoWhiteboard: names.some((n) => WHITEBOARD_NAMES.has(n)),
      seewoVisualizer: names.some((n) => VISUALIZER_NAMES.has(n)),
      slideshow,
      probeOk,
    };
  }

  /** 最近一次看到的放映窗口描述（如 `POWERPONT.EXE#1234 screenClass`），无则为 null */
  getLastSlideshow(): string | null {
    return this.lastSlideshow;
  }

  /**
   * N06：把最近一帧窗口快照借给「隐藏规则」用。
   *
   * 为什么不另起一个 `WindowProbeService`：探针是**常驻 PowerShell 子进程**，
   * 起第二个等于让老师的机器上同时跑两个 powershell.exe（各占几十 MB 与该核 CPU）。
   * 快照本来就是只读数据，共享一份即可。
   *
   * 返回空数组的两种情形要分清：
   * - 探针没在跑（没有放映类进程，且 `setProbeAlwaysOn(false)`）→ 调用方应视为「不可判定」；
   * - 探针在跑但这一帧还没到 → 同上。
   * 两种情况都不该被当成「没有任何窗口」，否则隐藏规则会误判为「未命中」。
   */
  getWindows(): { windows: readonly WindowInfo[]; at: number } | null {
    const snap = this.probe.latest();
    if (!snap) return null;
    return { windows: snap.windows, at: snap.at };
  }

  /**
   * N06：让探针常驻。
   *
   * 有「运行时隐藏球」的程序名单时，探针不能只在放映时才活着——
   * 用户可能加的是 `notepad.exe`，那跟 PPT 一点关系都没有。
   * 关闭名单后必须调回 false，否则老师整天不开 PPT 也会有一个 powershell 常驻。
   */
  setProbeAlwaysOn(on: boolean): void {
    this.probeAlwaysOn = on;
    if (on && !this.probe.isRunning()) this.probe.start();
    if (!on && !this.state.ppt && this.probe.isRunning()) this.probe.stop();
  }

  start(): void {
    if (this.timer) return;
    this.running = true;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    void this.tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    // 探针是常驻子进程，必须跟着停，否则退出应用后会留一个孤儿 PowerShell
    this.probe.stop();
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  /** 订阅状态变化，返回退订函数 */
  on(event: 'change', cb: ChangeCallback): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private async tick(): Promise<void> {
    if (this.busy) return; // 防止上一次 tasklist 未返回时重叠轮询
    this.busy = true;
    try {
      const names = await this.samplers.listProcessNames();
      // stop() 期间在途采样：丢弃结果，不落地也不广播
      if (!this.running) return;

      const pptProc = names.some((n) => PPT_NAMES.has(n));
      let slideshow: boolean | undefined;
      let probeOk: boolean | undefined;

      // 只在「放映类进程已经在跑」时才启动常驻探针，空闲时不为这颗球留一个 PowerShell
      if (pptProc) {
        if (!this.probe.isRunning()) this.probe.start();
        const snap = this.probe.latest();
        if (snap) {
          probeOk = true;
          const hit = findSlideshow(snap.windows, snap.monitors, {
            processNames: new Set([...PPT_NAMES, ...WHITEBOARD_NAMES, ...VISUALIZER_NAMES]),
            selfPids: new Set([process.pid]),
          });
          // fix14：标题判据也是增强项，但同样不否决进程（ppt 由 nextPptState 只按进程定）
          slideshow = hit !== null || snap.windows.some(titleLooksLikeSlideshow);
          const titled = snap.windows.find(titleLooksLikeSlideshow);
          this.lastSlideshow = hit
            ? `${hit.process}#${hit.pid} ${hit.className}`
            : titled
              ? `${titled.process}#${titled.pid} ${titled.title.slice(0, 60)}`
              : null;
        } else {
          // 还没拿到第一帧（探针冷启动约 1–2s）或帧已过期：
          // slideshow 留 undefined，让 nextPptState 回退到进程判定，而不是判成"没放映"
          probeOk = this.probe.hasGivenUp() ? false : undefined;
          this.lastSlideshow = null;
        }
      } else {
        // N06：有程序隐藏规则时探针要常驻，不能因为没在放映就停掉
        if (!this.probeAlwaysOn && this.probe.isRunning()) this.probe.stop();
        this.lastSlideshow = null;
      }

      const next: DetectionState = {
        ppt: this.applyHysteresis(pptProc, slideshow),
        seewoWhiteboard: names.some((n) => WHITEBOARD_NAMES.has(n)),
        seewoVisualizer: names.some((n) => VISUALIZER_NAMES.has(n)),
        slideshow,
        probeOk,
      };
      if (!this.sameState(next)) {
        this.state = next;
        this.emit(this.getDetection()); // 广播快照拷贝，避免监听方改动内部状态
      }
    } catch {
      // 采样失败：保留上次状态，绝不 throw（任务要求）
    } finally {
      this.busy = false;
    }
  }

  /** 薄包装：把类内的计数器交给纯函数算，算完再写回 */
  private applyHysteresis(pptProc: boolean, slideshow: boolean | undefined): boolean {
    const r = nextPptState({ ppt: this.state.ppt, exitStreak: this.exitStreak }, pptProc, slideshow);
    this.exitStreak = r.exitStreak;
    return r.ppt;
  }

  private sameState(next: DetectionState): boolean {
    return (
      next.ppt === this.state.ppt &&
      next.seewoWhiteboard === this.state.seewoWhiteboard &&
      next.seewoVisualizer === this.state.seewoVisualizer &&
      // R13：`slideshow` / `probeOk` 也进比较——诊断包要能看出
      // 「这次是窗口判的还是回退成进程判的」，状态翻了就得广播
      next.slideshow === this.state.slideshow &&
      next.probeOk === this.state.probeOk
    );
  }

  private emit(state: DetectionState): void {
    for (const cb of this.listeners) {
      try {
        cb(state);
      } catch (err) {
        console.error('[detector] 状态回调异常', err);
      }
    }
  }
}
