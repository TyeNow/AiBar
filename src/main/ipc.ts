/**
 * IPC 接线：invoke handler 与事件广播按 shared/types 的 INVOKE_CHANNELS / EVENT_CHANNELS 批量注册（§5 契约表）。
 * 渲染进程所有系统请求的唯一入口；handler 内 try/catch 记录日志，单路失败不影响主进程。
 */
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, screen, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  IPC,
  type ApiConfig,
  type BallWinRect,
  type ChatRequest,
  type ContentPart,
  type CloudAccountInfo,
  type CloudLoginResult,
  type CloudRuntimeConfig,
  type CloudSyncResult,
  type CloudReportPayload,
  type CloudKnowledgeList,
  type CloudSceneList,
  type UpdateManifest,
  type UpdateProgress,
  type CloudUsage,
  type BallDiagPayload,
  type WindowCommand,
  type QuoteRef,
  type Settings,
  type Message,
  type Rect,
  type Session,
  type SessionExportFormat,
  type ExportCard,
  type SubjectKey,
  type ToastPayload,
  // —— V1.7 ——
  type ScheduleLesson,
  type BoardNotice,
  type BackupEntry,
  // —— V1.10 ——
  type ClassIslandStatus,
  type LessonConsentDecision,
  // —— V1.11 快捷键注册结果（决策 #49：冲突只提示，不自动改键） ——
  type ShortcutsStatus,
  // —— V1.9 课表骨架（读 ClassIsland TimeLayout） ——
  type ScheduleTimePoint,
  type ScheduleTimeLayoutResult,
  type HideRuleProbeResult,
  type LabSession,
} from '../shared/types';
import { AiService } from './ai-service';
import type { StoreService } from './store';
import type { WindowManager } from './windows';
import { readBackupMetaFromText, type BackupMeta } from './backup-meta';
import type { ScreenshotService } from './screenshot-service';
import type { DetectorService } from './detector';
import type { ClassIslandClient } from './classisland';
import type { ActiveModeService } from './active-mode';
import type { BackupService } from './backup-service';
import { writeBackupFile } from './backup-service';
import { downloadUpdate } from './updater';
import { questionKeyFromScreenshot } from './question-key';
import { classifyError, gapCodesFromReason } from './failure-codes';
import type { ScheduleService } from './schedule-service';
// V1.10 本节课许可协议：判定「该不该弹 / 按天记忆 / 迟到答复校验」全在纯逻辑模块里，
// 这里只做接线（读设置、落盘、开窗、触发主动模式重算）。
// `resolveClassEnd` 是同模块的纯函数：把 ClassIsland 的作息时间点 + 当前时刻 → 「距下课几分钟」。
import { LessonConsentGate, consumeWriteToken, issueWriteToken, resolveClassEnd, resolveClassStart, type ClassEndInfo } from './lesson-consent';
// Valpha-fix7：档位 0–5 的统一文案（确认弹窗与回执共用，避免两处各写一套）
import { rewriteLevelLabel } from './ppt-rewrite/rewrite-plan';
import { runPptRewrite } from './ppt-rewrite';
/** N11：改写回执。上一轮 receipt.ts 只有测试调用它，生产链路一次都没接。 */
import { buildReceipt, summarizeReceipt } from './ppt-rewrite/receipt';
import { receiptLogDir, writeReceipt } from './ppt-rewrite/receipt-store';
/** N11 希沃：`probeSeewo` 上一轮同样只有测试调用，补进文件选择链路 */
import { probeSeewo, renderSupportMatrix } from './ppt-rewrite/seewo-probe';
/**
 * fix3：课前时间/科目的课表兜底。上一轮 readLessonStart 只认 ClassIsland 档案作息，
 * 老师「一键导入课表」成功却照样课前不弹协议——两套房各读各的。
 */
import { deriveNextLessonFromState } from './preclass-from-schedule';
import { buildDiag } from '../shared/active-mode-diag';
/**
 * N08：动作路由接线层。
 * 上一轮这个纯函数造好了、12 组测试全绿，却没有任何生产代码调用它
 * （解包 app.asar 实测：routeAction 只出现在自己文件里）。这一轮把它真正接进
 * 图解 / 改写两条链路，并把 reasons 送进诊断面板，让老师看得到「为什么这一下这样做」。
 */
import { buildActiveAction } from '../shared/active-action';
/**
 * Valpha-fix11：点球分流（主动模式开 → 实验台；关 → 实况窗）。
 * 判定只有这一份，渲染层只发语义命令 `ball-tap`，不再自己猜该弹哪个窗。
 */
import { ballTapTarget, programDetectedForTap } from '../shared/ball-action';
/** fix16：题解生成的代次闸门（叉掉 = 停止生成 + 结果不回弹），纯逻辑在 shared 层可单测 */
import { LabGenerationGate } from '../shared/lab-generation';
import type { LabGenerationTicket } from '../shared/lab-generation';
import { isPrimarySubject, SUBJECT_LABELS } from './lesson-consent';
import { clampAutoHideMs, resolveSubjectTriggers } from '../shared/settings-migrate';
import { HideRuleService } from './hide-rules';
import { SummaryWindowManager } from './summary-window';
import type { SummaryAction } from './summary-window';
/**
 * Valpha-fix5：3D 可互动实验台。
 * 旧 SVG 图解链路（generateDiagramSvg / saveDiagramSvg / DiagramPanel）自本版起
 * **不再接任何生产入口**：420px 的静态 SVG 浮层不满足「3D 可互动实验」，
 * 保留函数体仅为回滚比对，不打包、不调用、不出现在菜单里。
 */
import { makeLabSession, LAB_DEFAULT_BY_SUBJECT } from '../shared/lab-spec';
import { localExperimentFor, mergedLabParams } from '../shared/lab-physics';
import {
  buildSceneSystemPrompt,
  buildSceneUserPrompt,
  parseLabSceneSpec,
  validateLabSceneSpec,
} from '../shared/lab-scene';
/** Vbeta-fix1：2D 平面实验的提示词单一真源，桌面端本地链路与云端补充共用 */
import { planePromptSection } from '../shared/lab-plane';
import { drag3DPromptSection } from '../shared/lab-drag3d';
// Valpha-fix14：删掉 fix13 的「格式 A 选实验 / lab-rich / overrides」主路径。
// 模型每道题实时写一份 DSL 场景，本地校验 + 解释执行；内置实验库只作左侧手动可玩实验。

/**
 * Vbeta-fix1：云端网关的 scene system prompt 仍是**纯 3D 规范**，而服务端代码不在这个
 * EXE 里——线上没部署新版之前，我们改不到它。桌面端于是把「按题判断 2D/3D + 平面
 * DSL 写法 + 3D 可拖手柄写法」作为一段**固定**补充文本随 scene 请求下发，云端
 * buildMessages 会把它拼进 user prompt（fix23 起 text 只作为题目补充，不再重复整段
 * 生成指令，所以这里不冲突）。
 *
 * 结果：只装这个 EXE 就能按题出 2D 电路图 / 动点 / 滑片，以及 3D 可拖的化学键 /
 * 原子间距，不必等服务端升级；文本对每个请求都相同 → 同题缓存指纹稳定；
 * 3D 静态细则仍由云端 system 提供，不重复搬运。
 *
 * Vbeta-fix2 真机补充：模型仍可能优先听 system 的 3D 硬规范，把电路题画成
 * 「网格 + 几根坐标轴」的空壳（读数算对、画面没东西）。所以生成链路另外显式开启
 * rescuePlane（见 parseLabSceneSpec 的 opts.rescuePlane），本地把这类场景按题意
 * 重解释成可拖 2D 图；本段文本同时改了首行，云端 fingerprintOf 含 text，
 * 因此旧的 3D 空壳同题缓存不会再被命中，老师装上新 EXE 第一次点就能看到变化。
 *
 * Vbeta-fix3 真机补充：老师指出「没有滑动变阻器的题目竟然硬加上」—— 除了本地
 * 救援层改成按题取元件，下发给模型的规范也必须禁止凭空造元件，否则模型照样
 * 会给一道只有电源 / 表头 / 电阻的题塞 rheostat、开关和滑片。首行同步递增，
 * 刷新云端同题缓存指纹。
 *
 * Vbeta-fix5 全面功能检查补充：自建题库里「没有滑动变阻器，也没有开关」「电路中
 * 不用电压表，改用电流表」这类**否定句**仍会被模型读成肯定语境。本地救援层虽然已
 * 用 negatedOnly() 把错误元件纠正掉，但上游若继续吐错元件，老师看到的第一帧就是
 * 错的、还得等一轮本地重解释。所以把「否定句按否定处理」显式写进本节与
 * planePromptSection()。首行再递增一次，刷新云端 fingerprintOf（含 text）里的同题
 * 缓存，避免装上新 EXE 还吃到旧的错误 JSON。
 *
 * Vbeta-fix6 真机补充：一道「平行板电场中带电粒子运动」的原题是上下两条极板 +
 * 两条虚线抛物线的**平面示意图**，却被生成成 3D，画面只剩一块棕色板和几根彩线；
 * 题目明写「不计…重力」「沿垂直于电场方向射入」，参数区却冒出「重力 g 9.80」和
 * 「初始角 θp 35°」。前者是 2D 判定表没覆盖运动轨迹题，后者是只约束了元件没约束
 * 参数。本节同时补这两条，首行递增刷新同题缓存。
 */
const SCENE_VIEW_HINT = [
  '【Vbeta-fix11 场景规范补充 · 这是规则不是题目；与 system 里只描述 3D 的部分冲突时，以本节为准】',
  '第一原则：先看清屏幕上的题，**再决定 view**。电路图、平面几何、光路图、受力图、函数图像一律写 "view":"2d"；**平行板电场 / 带电粒子偏转轨迹 / 抛体运动 / 打在极板上的示意图 / 运动轨迹图也一律 "view":"2d"** —— 这类原题就是上下两条极板加两条虚线轨迹，压成 3D 只会剩一块板和几根彩线。只有真正立体结构（立体几何、分子构型、晶胞、空间磁场）才写 "view":"3d"。',
  '2D 必须给 plane（elements / wires / draggables / params / readouts / animation）。只画题目图上真实存在的元件：题目没写滑动变阻器就不要画 rheostat，没写开关就不要画 switch，没写电压表就不要画 voltmeter；「电流表改装为电压表」说的是改装目标，不是另有一只表。平行板电场题要画**两块极板**、P/Q 两个粒子和两条打到同一点的轨迹，别只画一块板。',
  '**参数必须按题取，严禁造题干里没有或被明确排除的量**：题目写「不计…重力」就不要给重力加速度 g / 重力参数；写「沿垂直于电场方向射入 / 水平射入」就不要给初始角 θ；题目没提到的角度、摩擦系数、阻力系数一律不造。题目给的量（板长、板间距、初速度、电荷量之比等）才写进 params。本地校验层会剔除凭空造的参数。',
  '**否定句按否定处理**：题干写「没有滑动变阻器」「没有开关」「不用电压表」「电路中不含电流表」时，该元件一律不画、也不写进 draggables / params；不要因为示例里有就顺手抄进去。反之「无论开关是否闭合」「内阻不计」不是否定元件，开关照画。本地校验层还会按否定语境复核，输出错误元件会被纠正。',
  '只有题目本身有滑片、动点、开关、可调量时，才在 draggables 里声明对应手柄；题目没有可拖量就不要凭空造手柄或 x/sw 参数，把数值放进 params 让老师在下方调即可。',
  planePromptSection(),
  '',
  // 3D 拖动规范同样随请求下发：未升级云端只会给纯 3D 静态规范，
  // 没有这段就永远生成不出 drags，化学键 / 动点只能靠下面拉滑块。
  drag3DPromptSection(),
  '',
  '【3D 场景输出前自检（仅 view:"3d" 时核对，能避免"空壳被打回重做"）】',
  '写 3D 前按这份清单核对，任一条不满足就补到满足：',
  '  · 物体（objects）至少 4 个实体（box / sphere / cylinder / plane / polyhedron / lattice / curve / surface / field / glyph / ring / arc / measure 等），且其中至少 1 个是体/面类（sphere / cylinder / box / plane），不能只画线和箭头当"实验"。',
  '  · 组件种类（kind）至少 3 种，让每道题看起来不一样，别所有题都用同一堆同类物体。',
  '  · readouts 至少 2 条，且其中至少 1 条的表达式引用了题目 params（不能写常数冒充计算，否则界面一直显示同一个数，学生看不出规律）。',
  '  · 每个 drags 里的 param 都已声明；drags 与 readouts 引用同一个参数，拖动手柄读数才联动。',
  '  · 复合原语（polyhedron / lattice / curve / surface / field / glyph / ring / arc / measure）可用来拼出题目真实几何，不要为了凑数硬堆无关物体。',
  '',
  '【生成前最后一道自检】输出 JSON 前逐条核对：① params 里每个量要么被某条读数表达式引用、要么被某元件 at/points 引用、要么题干明确提到，其余一律删掉（死控件会让老师拖动无反应）；② 每条读数表达式里的变量都必须已在 params 声明，且读数要写成"含参数的公式"而不是写死的数字；③ 每个 element 都对应题图真实元件，不照抄示例；④ 每个 draggable / drag 的 param 都已声明；⑤ 3D 场景另需满足上面"3D 场景输出前自检"的实体数 / 种类 / 读数门槛；⑥ 若写了 motion 动态仿真：导数必须用示意归一化参数（别把电子电荷 e、电子质量 m 这类真实极端常量直接塞进导数，否则加速度到 1e11、速度超光速、位移飞出宇宙），且周期 / 交变驱动必须依赖 t（如 a0*cos(2*pi*t/T)），漏写 t 会变成单向匀加速一去不回；⑦ 参数名不要与内置常量（pi e mu0 eps0 c G k h）重名——电子电荷用 e0/q、弹簧劲度用 kk/stiff、万有引力常量用 G0，否则会被同名常量覆盖导致物理静默错乱。',
].join('\n');

/**
 * N13 摘要浮窗的单例（由 registerIpc 创建）。
 *
 * 为什么放在模块级而不是塞进 IpcDeps：它只被「改写回执」这一个内部流程使用，
 * 塞进 deps 会让 main.ts 多一个纯转手的构造参数；放这里则 registerIpc 一次装好即可。
 * 代价是测试环境没有它（`null`），所有调用点都必须判空——这也是它被写成可选的原因。
 */
let summaryWindow: SummaryWindowManager | null = null;

/**
 * 最近一次改写的撤销信息（N13 的「撤销这次」用）。
 *
 * 只记一条：老师不可能同时撤销两次改写；记多条只会让"撤销"变得有歧义
 * （撤销哪一次？）。真要回退更早的版本，走备份时间轴（既有的 backup 能力）。
 */
let lastRewriteUndo: { file: string; backup: string; at: number } | null = null;

/**
 * N10：最近一次「本节课许可」结论（供诊断面板第 8 行用）。
 *
 * 为什么存一份而不是让面板现算：许可结论由闸门内部状态决定（待答 / 今天问过 / 本节拒绝），
 * 面板拿不到那些内部状态。每轮 evaluateConsent 顺手记一份，面板读到的是**真实值**，
 * 而不是"猜一个 none 画上去"——后者比没有面板更糟。
 */
let lastConsentVerdict: 'none' | 'readonly' | 'rewrite' = 'none';
/** fix4：课堂状态结论只在变化时打一条日志，避免 30s tick 把控制台刷爆 */
let lastClassroomLabel = '';

/**
 * fix4：会话创建防抖 + 幂等兜底。
 *
 * 老师原话：「未知原因新增大量新会话，似乎和点击球有关」。
 * 根因：`Ball.tsx` 的「摇一甩」手势在 `pointermove` 里判定，触摸抖动可在 600ms 内
 * 反复命中并发 `new-session`；而 `store.createSession()` 无条件 `unshift` 一条新会话
 * （`getOrCreateSession` 的幂等键只被 `ensureActiveSession` 用，显式新建整条绕过了它）。
 *
 * 渲染层已加 2s 冷却，但手势与 `SESSION_CREATE` 是两条独立 IPC，主进程必须再兜一层：
 * 冷却期内的重复请求一律走幂等的 `getOrCreateSession()`，绝不新建第二条。
 * 老师真的连点两次「新建对话」时第二次会被合并——这正是防手抖想要的。
 */
const SESSION_CREATE_COOLDOWN_MS = 2000;
let lastSessionCreateAt = 0;
function guardedCreateSession(store: StoreService, title?: string): Session {
  const now = Date.now();
  if (now - lastSessionCreateAt < SESSION_CREATE_COOLDOWN_MS) {
    return store.getOrCreateSession();
  }
  lastSessionCreateAt = now;
  return store.createSession(title);
}
import {
  dayKey,
  // V1.9 课表骨架（读 ClassIsland TimeLayout），纯函数（见 ./schedule-service）
  extractTeachingTimePoints,
  // fix4：官方 TimeType=1 课间区间的解析与判定（见 ./classroom-state 的文档依据）
  isNowInOfficialBreak,
  type OfficialBreakInterval,
} from './schedule-service';
import {
  resolveUnifiedPhase,
  classroomConnectionLabel,
  type UnifiedPhase,
} from './classroom-state';
// V1.8.5 一键导出诊断包：采集在 diagnostics.ts，脱敏在 diagnostics-report.ts
import { writeDiagnosticsArchive } from './diagnostics';
// V1.8.4：本机已安装 ClassIsland 的探测与课表导入（纯文件系统读取，不依赖 ClassIsland 运行）
import { detectClassIsland, explainClassIsland } from './classisland-schedule';
// V1.8.4：理科主动模式的 SVG 演示提示词（见 ./diagram-prompt）与两端共用的净化规则（见 ../shared/diagram-svg）
import {
  buildDiagramSvgSystemPrompt,
  buildDiagramSvgUserPrompt,
  buildDiagramSvgRetryHint,
  parseSvgFromModelReply,
} from './diagram-prompt';
import { describeDiagramKind } from '../shared/diagram-svg';

export interface IpcDeps {
  store: StoreService;
  windows: WindowManager;
  screenshot: ScreenshotService;
  ai: AiService;
  detector: DetectorService;
  classisland: ClassIslandClient;
  activeMode: ActiveModeService;
  /** V1.6 自动备份服务（定时全量备份 + 状态广播） */
  backup?: BackupService;
  /** V1.7 课表 + 主动推送服务 */
  schedule?: ScheduleService;
  afterSettings?: (s: Settings) => void;
}

/**
 * N10：主动模式诊断（托盘 / 球右键菜单入口）。
 *
 * 八行门控全部读**真实运行时状态**（activeMode.getState() + detector.getDetection()），
 * 不另算一套——否则面板会说"一切正常"而功能不触发，那比没有面板更糟。
 *
 * 为什么用 messageBox：自绘面板需要一个常驻宿主窗口，本轮来不及建；
 * 而诊断的核心价值是「老师能一眼看到哪一项是红的」，弹窗足够。
 * 形态是 PARTIAL，判定逻辑是完整的（`buildDiag` 有 15 项单测）。
 */
async function showActiveModeDiag(deps: IpcDeps): Promise<void> {
  const { store, activeMode, detector, classisland, schedule } = deps;
  try {
    const s = store.getSettings();
    const st = activeMode.getState();
    const det = detector.getDetection();
    const cs = classisland.getStatus();
    const subject = st.subject;
    const triggers = subject
      ? resolveSubjectTriggers(s as unknown as Parameters<typeof resolveSubjectTriggers>[0], subject)
      : [];
    const detectedSource: 'ppt-slideshow' | 'seewo-courseware' | 'seewo-visualizer' | null = det.seewoWhiteboard
      ? 'seewo-courseware'
      : det.ppt
        ? 'ppt-slideshow'
        : det.seewoVisualizer
          ? 'seewo-visualizer'
          : null;
    const rows = buildDiag(
      {
        activeModeOn: s.activeMode === true,
        classIslandOk: cs.phase !== 'disconnected',
        inClass: st.phase === 'on-class',
        triggers,
        detectedSource,
        slideshow: det.slideshow === true,
        probeOk: det.probeOk,
        compatMode: st.phase === 'disconnected',
        voiceOk: activeMode.canListenNow(s.voiceRecognition?.enabled === true),
        consent: lastConsentVerdict,
      },
      Date.now(),
    );
    const okCount = rows.filter((r) => r.ok).length;
    const detail = rows
      .map((r) => `${r.ok ? '✅' : '❌'} ${r.label}：${r.value}${r.ok ? '' : `\n     → ${r.hint}`}`)
      .join('\n');

    /**
     * N08：把「这一下为什么这样做」摆到老师面前。
     *
     * 路由读的是**同一份真实运行时状态**（诊断面板用 st/det/s，这里也用 st/det/s），
     * 不另算一套。当前工程没有屏幕内容视觉分类器，所以 `hasRewriteTarget` 恒为 false、
     * 置信度走保守分支；理由里会明说「没认出这一屏是什么内容，先给摘要」——
     * 这正是老师该看到的实话，而不是把 unknown 包装成「智能识别中」。
     */
    const route = buildActiveAction({
      inClass: st.phase === 'on-class',
      subject,
      trigger: st.trigger,
      questionDetected: st.questionDetected,
      rewriteLevel: subject ? s.pptRewrite?.bySubject?.[subject] : undefined,
      consent: lastConsentVerdict,
      // 诊断面板没有跑过 PPT 结构解析，绝不能声称定位到了答案块
      hasRewriteTarget: false,
    });
    const routeDetail = `为什么这一下这样做：${route.result.action}\n理由：${route.result.reasons.join('；')}`;

    /**
     * fix4b：课前协议「为什么没弹」自查。
     *
     * 老师 2026-11-06 明确：产品口径是**只有主课弹、且必须打开主动模式**，不能改。
     * 所以不能靠放宽闸门让弹窗出现；能做的是把「卡在哪一项」摆到老师面前 ——
     * 让他自己知道该去开主动模式、还是该导入课表、还是这一节本来就不是主科。
     * 这里全部读真实运行时状态，**只解释、不判定**，shouldAskLessonConsent 一字不动。
     */
    const pre = s.preclassConsent;
    const preEnabled = pre?.enabled !== false;
    const leadMin = typeof pre?.leadSeconds === 'number' ? Math.max(1, Math.round(pre.leadSeconds / 60)) : 2;
    const next = deriveNextLessonFromState(schedule?.getState(), new Date());
    const isMain = isPrimarySubject(next.subject);
    const inLead = next.minutesToClassStart !== null && next.minutesToClassStart <= leadMin;
    const checkRows: ReadonlyArray<readonly [boolean, string, string]> = [
      [
        s.activeMode === true,
        '主动模式',
        s.activeMode === true ? '已开启' : '未开启 → 到「设置 → 课堂模式 → 主动模式」打开',
      ],
      [preEnabled, '课前提醒', preEnabled ? '已开启' : '已关闭 → 打开「课前 2 分钟提醒」'],
      [
        next.minutesToClassStart !== null,
        '今日课表',
        next.minutesToClassStart !== null
          ? `有下一节（第 ${next.lessonIndex} 节，距上课 ${next.minutesToClassStart} 分钟）`
          : '没读到下一节 → 检查课表是否已导入 / 今天是否还有课',
      ],
      [
        isMain,
        '下一节科目',
        isMain
          ? `${SUBJECT_LABELS[next.subject as SubjectKey]}（主科，符合口径）`
          : '非主科或读不到 → 按产品口径不弹',
      ],
      [inLead, '提前量', inLead ? `在课前 ${leadMin} 分钟内` : `还没到课前 ${leadMin} 分钟`],
    ];
    const preclassDetail =
      '课前协议自查（口径：只主课 + 必须开主动模式；这里只解释，不改判定）\n' +
      checkRows.map(([ok, label, text]) => `${ok ? '✅' : '❌'} ${label}：${text}`).join('\n');

    await dialog.showMessageBox({
      type: okCount === rows.length ? 'info' : 'warning',
      title: '主动模式诊断',
      message: `八项门控：${okCount} 项正常、${rows.length - okCount} 项需要注意`,
      detail: `${detail}\n\n────────\n${routeDetail}\n\n────────\n${preclassDetail}`,
      buttons: ['知道了'],
      noLink: true,
    });
  } catch (err) {
    console.error('[ipc] 主动模式诊断失败', errMessage(err));
    deps.windows.showSticky(`诊断失败：${errMessage(err)}`);
  }
}

/**
 * 应用菜单唯一构造入口（V1.6 需求 5）：系统托盘菜单与悬浮球右键菜单「同源同构」——
 * 两者都调用本函数，菜单项集合、顺序与行为完全由这一份模板决定，从根上保证一致。
 * 所有菜单项统一走 handleWindowCommand，不再各写一套。
 */
export function buildAppMenu(deps: IpcDeps): Menu {
  const run = (cmd: WindowCommand): (() => void) => () => {
    void handleWindowCommand(cmd, deps);
  };
  return Menu.buildFromTemplate([
    { label: '打开实况窗（Alt+Space）', click: run({ cmd: 'show-live' }) },
    /** Valpha-fix5：3D 实验台的第二条可见入口（托盘 + 球右键同源）；第一条是点整个球 */
    { label: '打开 3D 可互动实验台', click: run({ cmd: 'open-lab' }) },
    { label: '截图提问（Alt+S）', click: run({ cmd: 'start-screenshot' }) },
    { label: '快问快答（Alt+Q）', click: run({ cmd: 'show-minibar' }) },
    { label: '设置', click: run({ cmd: 'show-settings' }) },
    { type: 'separator' },
    /**
     * R18 的入口。
     *
     * 为什么放在这条菜单里就够：托盘菜单与球右键菜单**同源**（见本函数上方注释），
     * 一处新增两处可用。文档里也写明入口位置，避免老师找不到。
     */
    /**
     * fix3：文案不再写死「逐次确认」——设置里开了「静默改写」后会跳过确认弹窗，
     * 写死就成了假话。这条菜单同时是**球隐藏时仍可改写**的入口：
     * 托盘菜单独立于悬浮球，球被藏起来照样点得到。
     */
    { label: '改写课件里的答案（本地）', click: run({ cmd: 'rewrite-ppt' }) },
    /**
     * N10：主动模式诊断。
     *
     * 用系统 messageBox 承载八行门控：自绘面板需要一个宿主窗口（渲染层组件已备好
     * `ActiveModeDiagPanel`，但窗口工厂这轮来不及），而诊断的价值在于**老师能立刻看到
     * 卡在哪一项**，弹窗完全满足。这条在报告里标 PARTIAL（形态未做自绘卡片）。
     */
    { label: '主动模式诊断（为什么不触发）', click: () => void showActiveModeDiag(deps) },
    { type: 'separator' },
    { label: '显示悬浮球', click: run({ cmd: 'show-ball' }) },
    { label: '隐藏悬浮球', click: run({ cmd: 'hide-ball' }) },
    { label: '重启 AiBAR', click: run({ cmd: 'restart' }) },
    { type: 'separator' },
    { label: '退出', click: run({ cmd: 'quit' }) },
  ]);
}

/**
 * V1.8.5 设置窗深链的补发延时（ms）。
 *
 * 设置窗是常驻窗，但「第一次打开设置」这一步往往就带着深链（报错条「去填写」/ 托盘菜单）：
 * 此刻窗口刚被创建，渲染进程还在加载，渲染层的 `window.on(IPC.SETTINGS_NAVIGATE, …)` 订阅尚未挂上。
 * 这时候广播出去的事件没人接——用户看到的就是「点了『去填写』，设置却停在通用」。
 *
 * 所以深链一律发两次：立即发一次（命中已经存在的设置窗），延时再发一次（覆盖刚创建、刚订阅上的窗）。
 * 同一个 group 下发两次是幂等的（渲染层只是再 setGroup 一次同一个值），没有可见副作用；
 * 反过来只发一次则有一半场景会静默丢失，且丢失后完全无提示。
 */
const SETTINGS_NAVIGATE_REPLAY_MS = 300;

/** 窗口命令处理（IPC 与托盘菜单共用同一入口） */
export async function handleWindowCommand(
  cmd: WindowCommand,
  deps: IpcDeps,
): Promise<BallWinRect | void> {
  const { store, windows } = deps;
  switch (cmd.cmd) {
    case 'quit': {
      // E3 退出询问：默认最小化到托盘（安全默认），用户显式选择才退出
      const { response } = await dialog.showMessageBox({
        type: 'question',
        buttons: ['最小化到托盘', '退出'],
        defaultId: 0,
        cancelId: 0,
        message: 'AiBAR 要退出吗？',
        detail: '选择「最小化到托盘」后 AiBAR 仍驻留后台，可从托盘图标恢复。',
      });
      if (response === 1) {
        await store.onQuit();
        app.quit();
      } else {
        windows.hideAll();
      }
      return;
    }
    case 'minimize-to-tray':
      windows.hideAll();
      return;
    case 'show-live':
      windows.showLive();
      return;
    case 'close-live':
      windows.closeLive();
      return;
    case 'resize-live':
      // V1.6 实况窗拖动缩放（渲染层右下角手柄，单位 CSS px = DIP）
      windows.resizeLive(cmd.width, cmd.height);
      return;
    case 'toggle-always-on-top':
      windows.toggleAlwaysOnTop();
      return;
    case 'open-live-with-quote': {
      const quote: QuoteRef = cmd.quote;
      store.ensureActiveSession();
      windows.openLiveWithQuote(quote);
      return;
    }
    case 'show-minibar':
      windows.showMinibar(cmd.near);
      return;
    case 'minibar-with-quote': {
      // 贴边态拖文字：调出快问快答（minibar）并接上引用（仅挂载，不自动发送）
      const quote: QuoteRef = cmd.quote;
      store.ensureActiveSession();
      // 先暂存引用，待迷你条渲染进程就绪后再广播，避免首开时广播早于订阅而丢失
      windows.pendingMinibarQuote = quote;
      windows.showMinibar();
      return;
    }
    case 'hide-minibar':
      windows.hideMinibar();
      return;
    case 'expand-minibar':
      windows.expandMinibar();
      return;
    case 'show-settings': {
      const group = typeof cmd.group === 'string' ? cmd.group.trim() : '';
      // 两条路互补：首次创建窗口时靠 URL 的 ?group= 确定性生效（广播来不及订阅，实测会丢）；
      // 窗口已存在时 URL 不会再走一遍，靠下面的广播切分组。
      windows.showSettings(group || undefined);
      // V1.8.5 深链：设置窗是常驻窗，但可能刚被 showSettings 创建出来（渲染层还没订阅事件），
      // 于是「先发一次 + 300ms 补发一次」保证窗口刚创建也能收到（理由见 SETTINGS_NAVIGATE_REPLAY_MS）。
      // group 是宽松字符串，合法性由渲染层按自己的分组键校验（非法值回落「通用」），主进程不做白名单。
      if (group) {
        const payload = { group };
        windows.broadcast(IPC.SETTINGS_NAVIGATE, payload);
        setTimeout(() => {
          try {
            windows.broadcast(IPC.SETTINGS_NAVIGATE, payload);
          } catch (err) {
            // 补发失败不影响「设置窗已打开」这件事，只记日志
            console.warn('[ipc] 设置窗深链补发失败（忽略）', errMessage(err));
          }
        }, SETTINGS_NAVIGATE_REPLAY_MS);
      }
      return;
    }
    case 'close-settings':
      windows.closeSettings();
      return;
    case 'start-screenshot':
      windows.startScreenshot();
      return;
    case 'cancel-screenshot':
      windows.cancelScreenshot();
      return;
    case 'new-session': {
      guardedCreateSession(store);
      windows.broadcast(IPC.SESSIONS_CHANGED, store.listSessions());
      return;
    }
    case 'toggle-pin': {
      store.togglePin(cmd.id);
      windows.broadcast(IPC.SESSIONS_CHANGED, store.listSessions());
      return;
    }
    case 'quick-ask': {
      // F3：确保活跃会话 → 迷你条就近出现 → 分发动作
      store.ensureActiveSession();
      windows.showMinibar();
      windows.broadcast(IPC.MINIBAR_ASK, {
        action: cmd.action,
        text: cmd.text,
        quote: cmd.quote,
      });
      return;
    }
    case 'dock-ball':
      windows.dockBall(cmd.edge, cmd.placement);
      return;
    case 'undock-ball':
      windows.undockBall(cmd.placement, cmd.restoreAt);
      return;
    case 'ball-moved':
      windows.ballMoved(cmd.placement);
      return;
    case 'move-ball':
      // V1.9：入参是「球」的屏幕坐标，回传的是**真实窗口矩形**（窗口 = 球位置 − 球在窗内偏移）。
      // 渲染层据此把球位修正成「窗位 + 偏移」，贴边钳制后也不会累积漂移。
      return windows.moveBall(cmd.x, cmd.y) ?? undefined;
    case 'ball-hover':
      // V1.9：**纯通知**，只回传当前窗口矩形。悬停不再 resize 球窗（球窗从一开始就是大窗），
      // 坞的显隐完全由渲染层 CSS 决定。
      return windows.ballHover(cmd.hovered) ?? undefined;
    case 'ball-typing':
      // 打字同步呼吸：Composer 输入时广播给球窗，球做极轻缩放（见 Ball.tsx .aibar-typing-breathe）
      windows.broadcast(IPC.BALL_TYPING, { typing: cmd.typing });
      return;
    case 'set-click-through':
      /**
       * V1.9.1 球窗点击穿透。发起方只有球窗渲染层，判定依据是**DOM 命中**
       * （球体 / 展开的坞 / 细线 12px 热区 / 图解面板），主进程不再算任何屏幕坐标。
       *
       * 为什么不在这里复核「指针是否真在球上」：渲染层与窗口同处一个坐标系，DOM 命中是唯一
       * 不会因 DPI 缩放 / 多屏偏移 / 窗口回读延迟而算错的判据；主进程再算一遍只会让两套判据
       * 互相把状态改回去（表现为球一悬停就抖）。主进程的职责是「执行 + 在交互上下文确定结束时
       * 兜底恢复穿透」（见 windows.ts 的 resetBallClickThrough）。
       */
      windows.setBallClickThrough(cmd.through, cmd.reason);
      return;
    case 'show-sticky':
      windows.showSticky(cmd.text);
      return;
    case 'close-sticky':
      windows.closeSticky();
      return;
    case 'move-sticky':
      // V1.6 便签拖动：渲染层按屏幕坐标上报窗口左上角目标位置，主进程夹取工作区后移动
      windows.moveSticky(cmd.x, cmd.y);
      return;
    case 'open-wallpapers':
      // V1.3 配套壁纸：随安装包落在 resources/wallpapers（见 electron-builder.yml extraResources）
      void shell.openPath(path.join(process.resourcesPath, 'wallpapers'));
      return;
    case 'dock-preview':
      // V1.9：**纯通知，不改几何**（细线窗尺寸恒定，悬停只切 CSS）
      windows.dockPreview(cmd.hovered, cmd.edge);
      return;
    case 'resize-minibar':
      windows.resizeMinibar(cmd.height);
      return;
    case 'set-ball-status':
      windows.setBallStatus(cmd.state, cmd.message);
      return;
    case 'set-ball-size':
      windows.setBallSize(cmd.size);
      return;
    case 'show-ball':
      windows.showBall();
      return;
    case 'hide-ball':
      windows.hideBall();
      return;
    case 'hide-toast':
      windows.hideToast();
      return;
    case 'resize-toast':
      windows.resizeToast(cmd.height);
      return;
    case 'resize-board':
      windows.resizeBoard(cmd.height);
      return;
    case 'toggle-command-palette':
      // 保证实况窗（命令面板宿主）存在且可见后再下发事件（首次从球窗唤起时窗口尚在创建）
      windows.openCommandPalette();
      return;
    /**
     * Valpha-fix11：**点球的唯一分流点**。
     *
     * 老师原话：「非主动模式下面点击球应该弹出实况窗，你怎么弹出的是实验台？」
     * 以前渲染层一律发 open-lab，等于把「聊天」这个最高频的意图彻底吞掉了。
     *
     * 现在按主动模式的**实时状态**分流：
     * - 开着（老师正在用主动模式答疑）→ 实验台 + 按题生成；
     * - 关着（平时只想问一句）→ 实况窗（聊天主窗），并且**不碰** activeMode 开关。
     *
     * 判定用 `ballTapTarget()`（shared/ball-action.ts）而不是在这里写 if：
     * 渲染层、主进程、测试三处引用同一份规则，后面要加「第三态」也只需改一处。
     */
    case 'ball-tap': {
      /**
       * Valpha-fix16：分流改成「**认证程序 + 在上课**」两个独立事实都成立。
       *
       * fix12 的 `active || demoDetected` 太松：只要屏上在放东西就进实验台，
       * 课间 / 放学 / 自习时老师随手开一页 PPT，点球也被劫持去截屏烧模型。
       * 老师要求：没上课、或没检测到对应程序 → 只开实况窗；
       * 只有「对应模式检测到对应程序 + 在上课」才生成题解。
       * 调试模式独立判断，只认程序（不看课表）。规则在 shared/ball-action.ts。
       *
       * Valpha-fix13 的结论继续有效：**程序事实必须现采**。`sampleNow()` 现跑一次
       * tasklist + 一次性窗口枚举，不经 hysteresis，拿的是点球这一刻的真实现场；
       * 读 `getDetection()` 会拿到 3s 缓存 + 6s 退出去抖的旧事实。
       *
       * 「在上课」的口径分两层（避免把没有课表的便携版打死）：
       *  - 有课堂状态源（ClassIsland 实时 / 课表兜底算出有效相位）→ 以 `phase === 'on-class'` 为准；
       *  - 完全没有状态源（`phase === 'disconnected'`）→ 没有课表可判，
       *    「检测到对应程序」本身就代表老师正在讲课（沿用兼容模式既有口径）。
       */
      const det = await deps.detector.sampleNow();
      const s = deps.store.getSettings();
      const am = deps.activeMode.getState();
      const debugOn = s.debugMode?.enabled === true;
      const allowed = am.subject ? resolveSubjectTriggers(s, am.subject) : [];
      const programDetected = programDetectedForTap({
        det,
        allowed,
        debugMode: debugOn,
        debugIncludeWhiteboard: s.debugMode?.includeWhiteboard === true,
        detectBoardEnabled: s.detectBoardEnabled === true,
      });
      /**
       * fix17：「在上课」只认课表明确给出的 on-class。
       *
       * fix16 在「没有课堂状态源」时用 `programDetected` 兜底，等于把「检测到程序」
       * 直接当成「在上课」——而程序检测本身是「进程在即判演示」，两条放宽叠起来，
       * 点球几乎必然进实验台。没有课表就是没有「在上课」这个事实，一律回实况窗；
       * 真要生成题解，老师可以从球面徽标 / 托盘显式打开实验台。
       */
      const inClass = am.phase === 'on-class';
      const target = ballTapTarget({
        activeModeOn: s.activeMode === true,
        debugMode: debugOn,
        inClass,
        programDetected,
      });
      if (target === 'live') {
        windows.showLive();
        return;
      }
      /**
       * 实验台已经开着：只把它重新显示出来，**不重跑按题生成**。
       * 否则老师每点一次球就截一次屏、烧一次视觉模型调用，同一道题生成三遍。
       */
      if (windows.isLabVisible()) {
        windows.showLab(labSession ?? localLabSession(deps));
        return;
      }
      await handleOpenLab(deps);
      return;
    }
    // 显式入口（托盘菜单 / 设置页 / 球面徽标）：直接开实验台，不看主动模式。
    case 'request-diagram':
    case 'open-lab': {
      // 「重新读题」/ 显式打开：强制绕过同题秒回缓存，让老师拿到当前屏幕的新结果
      await handleOpenLab(deps, true);
      return;
    }
    /**
     * Vbeta-fix4：不生成、直接给可玩实验。
     * 生成失败 / 取消后的小窗按钮走这里；老师也可以用它在没网、没 Key 的情况下
     * 单独验收实验台 UI，不必陪着一次注定失败的按题生成再等一轮。
     */
    case 'open-lab-local': {
      labGeneratingPending = false;
      const base = localLabSession(deps);
      labSession = base;
      windows.showLab(base);
      return;
    }
    case 'close-lab': {
      /**
       * Valpha-fix16：× 是「**叉掉题解并停止**」，不是「收起边栏等会儿再说」。
       *
       * 以前这里只有 `windows.closeLab()`（纯 hide），后台的 `runAiScene` 照样跑完，
       * 几秒后 `sendLabSpec` 把结果推回来，老师刚叉掉的题解又自己弹回来。
       * 现在先 `cancelLabGeneration()`：abort 在途的模型请求 + 让这一代的所有
       * 结果推送失效；`windows.closeLab()` 再广播 LAB_STOP 停播放并收起窗口。
       */
      const wasGenerating = labGeneratingPending;
      cancelLabGeneration();
      labGeneratingPending = false;
      // 生成中小窗的点「× / 取消」也走这里：不弹主窗口，但留一条常驻、
      // 带「打开内置实验」按钮的结果条，绝不让老师点完取消后满屏空白。
      if (wasGenerating) dismissLabProgress(deps.windows);
      deps.windows.closeLab();
      return;
    }
    case 'rewrite-ppt': {
      await handleRewritePpt(deps);
      return;
    }
    case 'modify-ppt-answer': {
      await handleModifyPptAnswer(cmd.insight, deps);
      return;
    }
    case 'restart': {
      // 标准 Electron 重启：安排新实例启动后退出当前实例（单实例锁在 quit 后释放，新实例接管）
      app.relaunch();
      app.quit();
      return;
    }
    default:
      console.log(`[ipc] 未知 window:command`);
  }
}

// ============ V1.5 主动模式：request-diagram / modify-ppt-answer ============

/** 理科科目集合（request-diagram 守卫） */
const SCIENCE_SUBJECTS: readonly SubjectKey[] = ['math', 'physics', 'chemistry', 'biology'];

const SUBJECT_LABEL: Record<SubjectKey, string> = {
  chinese: '语文',
  math: '数学',
  english: '英语',
  physics: '物理',
  chemistry: '化学',
  biology: '生物',
  politics: '政治',
  history: '历史',
  geography: '地理',
};

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** V1.6 备份状态广播（手动备份用；自动备份由 BackupService 自己广播 auto=true） */
function emitBackupStatus(
  windows: WindowManager,
  status: {
    phase: 'idle' | 'running' | 'ok' | 'error';
    message?: string;
    path?: string;
    ts: number;
    auto?: boolean;
  },
): void {
  try {
    windows.broadcast(IPC.BACKUP_STATUS, status);
  } catch (err) {
    console.error('[ipc] 备份状态广播失败', errMessage(err));
  }
}

/**
 * 按科目生成图解图片的 prompt。
 * V1.8.4：图解的主产出已改成「可用于演示的 SVG」（见 buildDiagramSvg*Prompt），
 * 本函数只服务于「开了文生图、且模型没吐出合法 SVG」时的静态图兜底，不再走主线。
 */
function buildDiagramPrompt(subject: SubjectKey): string {
  const label = SUBJECT_LABEL[subject];
  return `请针对当前屏幕上的${label}题目生成一份适合课堂投屏的知识图解。要求：突出核心知识点与解题思路，用清晰的中文标注关键步骤、公式与关系，风格简洁、白底、适合投影展示；若图中有具体题目，请围绕该题目绘制图解。`;
}

/** 生成 SVG 的超时：产出比普通回答长得多，30s 默认超时必超时，这里放宽到 90s */
const DIAGRAM_TIMEOUT_MS = 90_000;
/** SVG 生成最多尝试轮数（第二轮追加「重试约束」，专门治「写成说明文字 / 标签不闭合」） */
const DIAGRAM_MAX_ATTEMPTS = 2;

/**
 * 许可协议周期性复查间隔（ms）。
 *
 * 新口径是**时间驱动**的（下课前 2 分钟才弹），光靠 classisland 的 `change` 事件会漏掉
 * 「时间走到了、但状态没变」的那一次——所以必须有一轮周期复查。
 * 30s 的含义：最坏情况下弹窗比预定时刻晚 30 秒，而「距下课 2 分钟」这个窗口还有 90 秒富余，
 * 不会错过；再快就是无谓地读盘。
 */
const CONSENT_TICK_MS = 30_000;

/** ClassIsland 作息时间点的缓存有效期（ms）：作息一天不变，没必要每 30s 读一次档案 */
const TIME_POINTS_TTL_MS = 60_000;

/**
 * 让模型产出「可用于演示的 SVG」。
 *
 * 两轮机会不是简单的重试：第二轮会追加 buildDiagramSvgRetryHint()，
 * 因为首轮失败绝大多数是「模型写成了 Markdown 说明」或「尖括号被转义」这类格式问题，
 * 原样重问会犯同一个错。任一轮拿到合法 SVG 就立刻返回。
 */
async function generateDiagramSvg(
  ai: AiService,
  imageDataUrl: string,
  subject: SubjectKey | null,
  model: string | undefined,
): Promise<{ svg: string | null; reason: string }> {
  const system = buildDiagramSvgSystemPrompt(subject);
  const baseUser = buildDiagramSvgUserPrompt(subject);
  let reason = '模型未返回可渲染的 SVG';

  for (let attempt = 0; attempt < DIAGRAM_MAX_ATTEMPTS; attempt += 1) {
    const text = attempt === 0 ? baseUser : `${baseUser}\n\n${buildDiagramSvgRetryHint()}`;
    let raw = '';
    try {
      raw = await ai.complete(
        [
          { role: 'system', content: system },
          {
            role: 'user',
            content: [
              { type: 'text', text },
              { type: 'image_url', image_url: { url: imageDataUrl } },
            ],
          },
        ],
        model,
        DIAGRAM_TIMEOUT_MS,
        // fix4：图解走独立的 diagram 模态，读 settings.diagramApi；不再借视觉模型那套。
        'diagram',
      );
    } catch (err) {
      reason = errMessage(err);
      continue;
    }
    const parsed = parseSvgFromModelReply(raw);
    if (parsed.svg) return { svg: parsed.svg, reason: '' };
    reason = parsed.reason;
  }
  return { svg: null, reason };
}

// ============ Valpha-fix5：3D 可互动实验台（生产主链路）============

/**
 * 模型读题超时（Valpha-fix11：90s → 180s）。
 *
 * 90s 在慢模型 / 大图下仍会超时：老师截图给的是整屏（含 PPT、任务栏、多个窗口），
 * 视觉模型要先定位题干、再吐一份带 objects / motion / readouts 的 JSON。
 * Qwen3-VL-8B 这类小模型读整屏实测偶尔要 60–120s，给 90s 就是「每次都在这里翻车」。
 * 两处一起治：① 超时抬到 180s；② 截图缩到 1024 且转 JPEG（体积 ≈ PNG 的 1/5），
 * 砍掉「上传 + 视觉编码」这段最耗时的开销，正常 20–40s 返回。
 */
const LAB_AI_TIMEOUT_MS = 180_000;

/**
 * 送给视觉模型的截图最长边（Valpha-fix11：1600 → 1024）。
 *
 * 屏幕原图按物理像素存 PNG，4K 屏一张能到 8–12MB，base64 之后还要再涨 33%；
 * 上传 + 视觉编码这两段加起来就能吃掉大半超时预算。缩到 1024 并转 JPEG 后，
 * PPT 上的题干、公式、坐标轴标注仍清晰可读，体积降到原来的 1/6 左右。
 * 只影响"发给模型的那一份"，落盘的原图不动（老师自己截图提问仍要原分辨率）。
 */
const VISION_SHOT_MAX_EDGE = 1024;

/**
 * 把截图压到最长边 `maxEdge`（默认 1024）再转 **JPEG** data URL。
 * JPEG 比 PNG 小一个数量级：同样的题图，PNG 可能 1.5MB、JPEG 只有 200KB，
 * 上传与视觉编码都更快（这是超时的主要来源）。
 * 读不到文件时退回原图路径的 data URL（宁可慢，也不能因为缩放失败就不发图）。
 */
function visionSizedDataUrl(filePath: string, maxEdge: number = VISION_SHOT_MAX_EDGE): string {
  try {
    const full = nativeImage.createFromPath(filePath);
    const size = full.getSize();
    const longest = Math.max(size.width, size.height);
    const scaled =
      longest <= maxEdge
        ? full
        : size.width >= size.height
          ? full.resize({ width: maxEdge, quality: 'good' })
          : full.resize({ height: maxEdge, quality: 'good' });
    return `data:image/jpeg;base64,${scaled.toJPEG(85).toString('base64')}`;
  } catch (err) {
    console.warn('[ipc] 截图缩放失败，改用原图', errMessage(err));
    const buf = fs.readFileSync(filePath);
    return `data:image/png;base64,${buf.toString('base64')}`;
  }
}

/** 主进程持有当前实验会话；窗口关掉重开按它恢复，不丢老师调过的参数 */
let labSession: LabSession | null = null;

/* ============================================================ */
/* Valpha-fix16：题解生成的代次（叉掉题解 = 停止生成 + 不回弹）    */
/* ============================================================ */

/**
 * 一次「按题生成」对应一个代次。
 *
 * 为什么不只用一个 `AbortController`：abort 只能掐断网络请求，掐不断
 * 「请求已经返回、结果正在本地校验 / 组装 LabSession」这段同步代码，
 * 更挡不住 `windows.sendLabSpec()` 把结果推给已经隐藏的窗口。
 * 所以还要一个单调递增的 `gen`：任何结果在推送前都要对一次代次，
 * 对不上就整包丢弃。两道闸合起来才是「叉掉并停止」。
 */
const labGate = new LabGenerationGate();

/**
 * Vbeta-fix3：一次「按题生成」等待结果期间，主实验台窗口**不弹出**。
 *
 * 老师原话：「在以前的版本我说过在点击球后会只弹出一个小窗显示生成中
 * 而不是弹出这个主窗口」。以前 handleOpenLab 先 showLab(pending) 把内置单摆
 * 大窗推上来再后台生成 —— 点完球半屏被一个不相干的实验盖住，等模型返回
 * 才换成题解。现在生成期间只有一条常驻小窗（带「取消」），生成成功才
 * showLab；失败 / 取消都不弹主窗口。
 */
let labGeneratingPending = false;

/**
 * Vbeta-fix6：同题场景秒回缓存。
 *
 * 老师讲一道题会反复点球 / 切窗口 / 重开实验台，原来每次都要重截屏、重编码
 * JPEG、再跑一整轮视觉模型（35~55 秒）。这里用 questionKey（截图感知哈希）
 * 做键，命中就直接把上次成功生成的场景推给实验台：0 网络、0 模型调用，
 * 首帧从几十秒降到「截个图」的量级。
 *
 * TTL 5 分钟：同一节课里同一题稳定秒回，换页讲新题自然过期；「重新读题」
 * 走 forceRefresh 强制绕过，老师想重新生成时不会被旧结果卡住。
 */
const SCENE_CACHE_TTL_MS = 5 * 60_000;
/** 一节课最多留 24 道题的秒回结果；超出淘汰最旧，避免场景对象常驻内存 */
const SCENE_CACHE_MAX = 24;
type SceneCacheEntry = { session: LabSession; at: number; sig: string };
const sceneResultCache = new Map<string, SceneCacheEntry>();

/**
 * 生成配置指纹：老师在设置里换了网关 / 凭据 / 本地 Key 后，同一道题不能继续
 * 秒回旧结果。取舍：不监听设置变更事件去清缓存（链路长、容易漏），而是在命中
 * 时比对指纹 —— 改动面最小，且不影响正常同题秒回。
 */
function sceneConfigSignature(s: Settings): string {
  try {
    return JSON.stringify({
      cloudEnabled: s.cloud?.enabled === true,
      cloudBase: s.cloud?.baseUrl ?? '',
      cloudToken: s.cloud?.token ?? '',
      cloudConfig: s.cloud?.config ?? null,
      apiKey: s.apiKey ?? '',
      visionKey: s.visionApi?.apiKey ?? '',
      diagramKey: s.diagramApi?.apiKey ?? '',
    });
  } catch {
    return '';
  }
}

/** 统一写入口：写入时清掉不再访问的过期项，并限制条目总数（Map 保持插入顺序） */
function cacheSceneResult(key: string, session: LabSession, sig: string): void {
  const now = Date.now();
  for (const [k, v] of sceneResultCache) {
    if (now - v.at >= SCENE_CACHE_TTL_MS) sceneResultCache.delete(k);
  }
  if (sceneResultCache.size >= SCENE_CACHE_MAX) {
    const oldest = sceneResultCache.keys().next().value;
    if (oldest !== undefined) sceneResultCache.delete(oldest);
  }
  sceneResultCache.set(key, { session, at: now, sig });
}
const LAB_PROGRESS_TOAST_ID = 'lab-generating';

/** 生成中小窗：durationMs: 0 常驻，「取消」走已有的 close-lab 命令中止整代 */
function showLabProgress(windows: WindowManager, message: string): void {
  const payload: ToastPayload = {
    id: LAB_PROGRESS_TOAST_ID,
    kind: 'info',
    title: 'AI 按题生成实验',
    message,
    durationMs: 0,
    action: { label: '取消', cmd: { cmd: 'close-lab' } },
  };
  windows.showToast();
  windows.broadcast(IPC.TOAST_SHOW, payload);
}

/**
 * 结束小窗：用同一个 id 覆盖常驻条，换成结果条。
 * ToastWindow 的 addToast 按 id 去重，所以不需要新增 dismiss 通道。
 *
 * Vbeta-fix4：失败条带「重新读题」动作并留出 9 秒（原 7 秒 + 自动消失，
 * 老师还没看清原因整屏就没了）。更关键的是失败时主流程会**打开内置实验台**，
 * 这条只负责说清楚「为什么不是按题生成的实验」，不再是唯一的可见反馈。
 */
function finishLabProgress(windows: WindowManager, ok: boolean, message: string): void {
  const payload: ToastPayload = {
    id: LAB_PROGRESS_TOAST_ID,
    kind: ok ? 'success' : 'error',
    title: ok ? '生成完成' : '生成未成功，已打开内置实验',
    message: (message || (ok ? '实验已生成' : '请稍后重试或检查模型配置')).slice(0, 120),
    durationMs: ok ? 3000 : 9000,
    ...(ok ? {} : { action: { label: '重新读题', cmd: { cmd: 'open-lab' as const } } }),
  };
  windows.broadcast(IPC.TOAST_SHOW, payload);
}

/**
 * 老师点「取消 / ×」：不弹主窗口，但结果条**常驻**且带「打开内置实验」按钮。
 * fix3 这里给的是 1.5 秒自动消失的「已取消」，于是取消后同样满屏空白、
 * 连实验台都打不开 —— 正是老师说的「窗口都消失了，我验证都没法」。
 */
function dismissLabProgress(windows: WindowManager): void {
  const payload: ToastPayload = {
    id: LAB_PROGRESS_TOAST_ID,
    kind: 'info',
    title: '已取消',
    message: '已停止按题生成。想直接验收实验台，点右边按钮。',
    durationMs: 0,
    action: { label: '打开内置实验', cmd: { cmd: 'open-lab-local' } },
  };
  windows.broadcast(IPC.TOAST_SHOW, payload);
}

/** 开新的一代：先叫停上一代（连点球 / 连点「重新读题」不会叠两次生成） */
function beginLabGeneration(): LabGenerationTicket {
  return labGate.begin();
}

/** 老师叉掉题解：让当前代失效、掐断在途请求、清掉残留会话 */
function cancelLabGeneration(): void {
  labGate.cancel();
  labSession = null;
}

function labCancelled(): { ok: boolean; message: string } {
  return { ok: false, message: '已停止按题生成（老师关掉了题解）' };
}

/**
 * 唯一的结果出口。
 *
 * 代次失效时返回 false，调用方立刻收工 —— 被叉掉的题解绝不会
 * 因为「模型刚好在那一刻返回」而重新出现在屏幕上。
 */
function pushLabSpec(
  deps: IpcDeps,
  gen: number,
  signal: AbortSignal,
  next: LabSession,
): boolean {
  if (!labGate.isLive({ gen, signal })) return false;
  labSession = next;
  deps.windows.sendLabSpec(next);
  return true;
}

function labSubject(deps: IpcDeps): SubjectKey | null {
  return deps.activeMode.getState().subject;
}

/**
 * 本地确定性规格：任何情况下都能立刻产出一个可玩的实验。
 * 学科来自课表，默认实验来自设置（'auto' 或直接指定 id），参数全部取目录默认值并钳制。
 * 刻意不在这里读 AI 配置：点球是最高频动作，不该每次都截屏 + 花一次模型调用。
 */
function localLabSession(deps: IpcDeps): LabSession {
  const subject = labSubject(deps);
  const preferred = deps.store.getSettings().labDefaultExperiment;
  const id = localExperimentFor(subject, preferred, LAB_DEFAULT_BY_SUBJECT);
  return makeLabSession(
    id,
    mergedLabParams(id),
    'local',
    '内置确定性实验：拖滑块、转视角、看读数都不依赖网络。想按当前屏幕自动选，点右上角「让 AI 按屏幕选题」。',
    subject,
  );
}

/**
 * 老师点球 / 托盘 / 设置页：生成期间只弹「生成中」小窗，**生成结束后必有落点**。
 *
 * Vbeta-fix3 不再「先立刻开窗给一个可玩的内置实验」——那个大窗才是老师
 * 说的「不应该弹出来的主窗口」。但 fix3 走过头了：失败 / 取消 / 异常三条路径
 * 也一并不开窗，而底层 runAiScene 仍按「窗口已开」的假设把内置实验 push 进来，
 * 结果老师看到「正在生成实验」→ 错误条几秒后消失 → 满屏空白、连实验台都打不开。
 *
 * Vbeta-fix4 的边界：
 *  - 生成**中**：只有小窗，主实验台一次都不 show（老师的要求原样保留）；
 *  - 生成**成功**：开实验台，带 AI 场景；
 *  - 生成**失败 / 异常**：开实验台，带可玩的内置实验 + 如实说明原因，
 *    老师立刻能拖参数、看动画、验证 UI，绝不会被晾在空桌面上；
 *  - 老师**取消**：不抢屏开大窗，但留一条常驻、带「打开内置实验」按钮的小窗；
 *  - 任何路径 `labGeneratingPending` 都无条件复位，状态机不会卡在「生成中」。
 */
async function handleOpenLab(deps: IpcDeps, forceRefresh = false): Promise<void> {
  const { store, windows } = deps;
  /** 生成中重复点球：只把小窗重新显示，不重复截屏 / 烧一次模型 */
  if (labGeneratingPending) {
    showLabProgress(windows, '正在读屏幕上的题目生成实验…（可点「取消」停止）');
    return;
  }
  /**
   * Valpha-fix11：**这里不再顺手把 activeMode 打开**。
   *
   * fix4 为了修「点球没有任何反应」，让点球顺带把 `activeMode` 写成 true；fix5 把点球改成
   * 开实验台后这段还在，于是「点球」这个动作同时承担了三件事：开开关、开实验台、烧一次视觉模型。
   * 老师只是想问一句话，却发现自己被切进了「上课态」，实验台还盖住了半个屏幕。
   *
   * 现在的边界：
   * - 点球分流在 `case 'ball-tap'`，非主动模式直接去实况窗，压根不会走到这里；
   * - 托盘「3D 实验台」/ 设置页 / 球面徽标这些**显式**入口照常开实验台，
   *   但它们也不该改老师的全局开关 —— 打开一个工具不等于打开一种教学模式。
   */
  const base = localLabSession(deps);
  const s = store.getSettings();
  const hasKey = Boolean(s.diagramApi?.apiKey || s.apiKey || s.visionApi?.apiKey);
  const auto = s.labAutoAi !== false;
  if (!auto) {
    // 没开「按题生成」就没有等待过程，直接给内置实验（老师主动开的工具，不算抢屏）
    labSession = base;
    windows.showLab(base);
    return;
  }

  /**
   * 生成期间**只**显示一条常驻小窗，主实验台一次都不 show。
   * labSession 先放兜底数据但不推送到窗口；runAiScene 结束（成功或失败）时
   * pushLabSpec 都会把可玩的规格写进 labSession，届时 showLab 即可带出画面。
   */
  labSession = base;
  labGeneratingPending = true;
  const cloudReady = Boolean(s.cloud?.enabled && s.cloud?.token?.trim() && s.cloud?.config);
  showLabProgress(
    windows,
    hasKey || cloudReady
      ? '正在读屏幕上的题目生成实验…（可点「取消」停止）'
      : '正在尝试按题生成…（未配置模型时会保留内置实验）',
  );

  // fix16：给它一个可被「叉掉题解」中止的代次；取消后不再打印误导性的失败日志。
  const { gen, signal } = beginLabGeneration();
  /**
   * 唯一的收尾出口：先把「生成中」标志无条件复位（否则一旦某条分支提前 return，
   * 之后每次点球都只会重新显示进度条，状态机永久卡死），再判代次是否还有效。
   */
  const settle = (r: { ok: boolean; message: string }): void => {
    labGeneratingPending = false;
    // 已被取消 / 被「重新读题」的新一代接管：整包丢弃，保留取消条，不弹窗
    if (!labGate.isLive({ gen, signal }) || signal.aborted) return;
    finishLabProgress(windows, r.ok, r.message);
    /**
     * fix4：**失败也开窗**。runAiScene 的所有失败路径都会 push 一份
     * 「保留当前实验」的可玩规格（note 里写清失败原因），这里把它显示出来。
     * 老师点球是为了看实验，AI 没成功就给内置的可玩实验，而不是什么都不给。
     */
    if (labSession) windows.showLab(labSession);
    if (!r.ok) console.info('[ipc][fix4] 按题生成未成功，已打开内置实验：', r.message);
  };
  void runAiScene(deps, gen, signal, forceRefresh).then(settle).catch((err) => {
    settle({ ok: false, message: errMessage(err) });
  });
}

/**
 * 老师**主动**点「让 AI 读题生成实验」或点球自动触发：
 * 截屏 → 模型按题目写一份声明式场景 JSON → 本地校验 → 覆盖当前实验。
 *
 * 与 fix5 / fix13 的关键差别：**不让模型从内置实验里挑 id，也不切本地模板兜底**。
 * 老师原话：「不是选内置可视化实验，而是 ai 读取屏幕内容根据题目上的内容生成实验」；
 * fix13 曾改成「从 11 个模板里挑一个 + 换标题」，被驳回：「你所谓让 AI 生成的实验都是一样的？！」
 * 「我说了是让 AI 实时生成！不是你搞一个示例实验！」。
 *
 * fix14 只有一条路径：模型每道题实时写 objects / motion / readouts（含 9 种跨学科
 * 复合原语），本地 `parseLabSceneSpec({ requireRich: true })` 校验后由 Three.js 解释执行。
 * 两轮都不过就**如实保留当前实验**并告知原因，绝不拿一个不相干的模板冒充「按题生成」。
 * 安全边界：结构/数量/数值/表达式编译/变量白名单 + 无 eval 的表达式解释器。
 *
 * Valpha-fix16：`gen` + `signal` 是「题解可叉掉并停止」的接线。老师点 × 时
 * `cancelLabGeneration()` 会 abort 这个 signal 并让 gen 失效：底层 net.fetch 被真中止、
 * 每个 await 之后立刻检查（不再做第二轮重试）、所有结果走 `push` 对代次，
 * 对不上就整包丢弃 —— 绝不出现「题解关掉了，几秒后又自己弹回来」。
 */
async function runAiScene(
  deps: IpcDeps,
  gen: number,
  signal: AbortSignal,
  forceRefresh = false,
): Promise<{ ok: boolean; message: string }> {
  const { store, ai, screenshot } = deps;
  const base = labSession ?? localLabSession(deps);
  const s = store.getSettings();
  const hasKey = Boolean(s.diagramApi?.apiKey || s.apiKey || s.visionApi?.apiKey);
  /** 所有结果推送统一走这里：叉掉题解后，在途结果一律丢弃，不回弹 */
  const push = (next: LabSession): boolean => pushLabSpec(deps, gen, signal, next);
  // Vbeta：云端网关优先（开启 + 已登录 + 后台已下发只读配置）。
  // 用哪条模型路由由服务端按「学科策略 → 账号默认 → 平台兜底」决定，
  // 桌面端不传模型名、不传任何 Key；本地 diagramApi 没配 Key 也能走云端。
  const cloudReady = Boolean(s.cloud?.enabled && s.cloud?.token?.trim() && s.cloud?.config);
  if (cloudReady) {
    /** 提到 try 外：链路级异常在 catch 里也要算耗时（fix24 失败报告） */
    const startedAt = Date.now();
    try {
      const display = screen.getPrimaryDisplay();
      const shot = await screenshot.capture(display.id, null);
      if (signal.aborted) return labCancelled();
      const subject = base.subject;
      /**
       * fix23：稳定的题目键。用截图的 9×8 dHash，而不是「截图 base64 的 SHA-256」——
       * 后者只要光标/时钟动一下就变，线上实测 4 次生成 4 个不同指纹、缓存命中 0 次。
       * 这个键同时用于：① 社区优先查询 ② 云端同题缓存 ③ 样本上报 ④ fix6 本地秒回缓存。
       */
      const questionKey = questionKeyFromScreenshot(shot.path);
      /**
       * Vbeta-fix6：同题秒回。命中时连 JPEG 编码都省掉（只有未命中才需要给模型发图），
       * 直接把上次成功生成的场景推回实验台。
       */
      const cached = forceRefresh || !questionKey ? undefined : sceneResultCache.get(questionKey);
      if (cached && cached.sig === sceneConfigSignature(s) && Date.now() - cached.at < SCENE_CACHE_TTL_MS) {
        const next: LabSession = {
          ...cached.session,
          note: `${cached.session.note}（同题秒回，本次未调用模型）`,
          ts: Date.now(),
        };
        if (!push(next)) return labCancelled();
        return { ok: true, message: '已从同题缓存秒回（未调用模型）' };
      }
      if (cached) sceneResultCache.delete(questionKey);
      // 发给云端模型的图缩到 1024 并转 JPEG（与本地同口径，体积与编码时间都大幅下降）
      const imageUrl = visionSizedDataUrl(shot.path);
      /**
       * Vbeta-fix6：总预算 90 秒 → 55 秒，单轮上限 60 秒 → 35 秒。
       * 老师感知的「点球到出图」最坏要等 90 秒以上，是这次提速的主要抱怨点。
       * 视觉模型本身的推理时间压缩不了，但「失败后再白等一整轮」和「单次给到
       * 60 秒」是纯本地策略 —— 失败路径 fix4 已保证一定落到可玩实验台，不会白屏。
       */
      const MAX_TOTAL_MS = 55_000;
      const MAX_SCENE_TRIES = 2;
      let parsed: ReturnType<typeof parseLabSceneSpec> | null = null;
      let lastReason = '模型没有返回内容';
      let communityHit = false;
      /** fix24：失败报告的本地累积量。只记枚举与数字，错误原文一个字都不出本机 */
      let firstError = '';
      let lastStage: 'cloud_generate' | 'parse_scene' = 'cloud_generate';
      let failGaps: string[] = [];
      for (let attempt = 1; attempt <= MAX_SCENE_TRIES; attempt += 1) {
        if (signal.aborted) return labCancelled();
        /**
         * Vbeta / #69：把总预算真正摊到每一轮的「单次超时」上。以前单次写死 60 秒，
         * 第一轮耗掉 55 秒后第二轮还能再等 60 秒，MAX_TOTAL_MS=90 秒根本兜不住，
         * 老师实际最坏要等 115 秒。现在剩余多少就只给多少。
         */
        const remainingMs = MAX_TOTAL_MS - (Date.now() - startedAt);
        if (attempt > 1 && remainingMs < 5_000) {
          lastReason = `上一次生成耗时过长（已用 ${Math.round((Date.now() - startedAt) / 1000)} 秒），不再自动重试`;
          break;
        }
        const attemptTimeoutMs = Math.max(5_000, Math.min(35_000, remainingMs));
        /**
         * fix23：`text` 必须是**稳定的题目补充**，不再把整段生成指令发给云端。
         * 云端 buildMessages 会自己拼 buildSceneUserPrompt；以前桌面端发一整段指令，
         * 云端又把它当 extra 塞进同一个函数 → 同一份指令出现两遍，第二轮还夹着
         * 上一轮的失败原因，模型看到的是自相矛盾的两套要求。
         * 重试的具体缺口走独立的 retryHint（只进提示词、不进缓存指纹）。
         */
        // Vbeta-fix1：重试提示按 view 分档。以前一律拿 3D 的「≥4 实体 / ≥3 组件」
        // 去骂 2D 平面图，模型改对了 2D 也会被这句话劝回 3D，两轮全废。
        const retryHint = attempt === 1 ? '' : [
          `上一轮被本地校验打回：${lastReason}`,
          '请沿用上一轮自己选的 view 重新输出完整 JSON，不要中途换视图：',
          '· view:"2d"：写 plane（elements / wires / draggables / params / readouts / animation），至少 1 个元件 + 1 个可拖对象 + 1 条读数；不写 objects，也不适用 3D 的实体数规则；',
          '· view:"3d"：≥4 实体、≥3 种组件、≥2 条可计算读数且引用 params 里的参数；',
          '  有可动结构（键长 / 键角 / 原子间距 / 动点）就在顶层写 drags 绑定该参数，让老师能在 3D 图上拖黄色手柄；',
          '读数用数值表达式（如 2*pi*sqrt(L/g)），不要写方程、等式或选项列表；',
          '复合原语按约定字段名写，label 只保留 4 个以内。只输出 JSON 对象，不要代码块。',
        ].join('\n');
        let scene: unknown = null;
        let hit = false;
        try {
          const r = await ai.cloudComplete({
            task: 'scene',
            subject: subject ?? undefined,
            // Vbeta-fix1：固定的 2D/3D 规范补充（见 SCENE_VIEW_HINT），
            // 让未升级的云端也能按题生成 2D；不要再改回整段生成指令。
            text: SCENE_VIEW_HINT,
            imageBase64: imageUrl,
            questionKey,
            retryHint: retryHint || undefined,
            signal,
            timeoutMs: attemptTimeoutMs,
          });
          if (signal.aborted) return labCancelled();
          scene = r.scene;
          hit = r.communityHit === true;
        } catch (err) {
          if (signal.aborted) return labCancelled();
          lastReason = errMessage(err);
          lastStage = 'cloud_generate';
          if (!firstError) firstError = lastReason;
          /**
           * Vbeta / #69：不是所有失败都值得再等一整轮。登录失效、超时、输出被截断、
           * 主动取消这四类，第二轮的条件和第一轮完全一样，几乎必然同样失败 —— 以前
           * 无条件 continue，老师要白等第二个 60 秒才知道结果。只有网络抖动
           * （upstream_error）和「内容不合格走解析回灌」才给第二次机会。
           */
          const code = classifyError(lastReason);
          if (
            code === 'upstream_auth' || code === 'upstream_timeout' ||
            code === 'upstream_truncated' || code === 'cancelled'
          ) {
            break;
          }
          continue;
        }
        // 云端已把 JSON 解析成对象；本地再跑一遍「富校验」（≥4 实体 / ≥3 组件 / ≥2 读数引用题目参数）
        const validated =
          scene && typeof scene === 'object'
            ? parseLabSceneSpec(JSON.stringify(scene), { requireRich: true, rescuePlane: true })
            : null;
        if (validated && validated.ok) {
          parsed = validated;
          communityHit = hit;
          break;
        }
        // fix23：把**解析层丢弃了什么**也带回给模型，而不只是笼统的一句「不够像实验」。
        // 线上实测：arc 展开失败、方程被当成非法读数丢掉，模型完全不知道自己错在哪。
        // 失败结果类型里没有 warnings，所以再做一次宽容解析专门收集丢弃明细（纯本地、无网络）。
        const lenient = parseLabSceneSpec(JSON.stringify(scene));
        const dropped = (lenient.ok ? lenient.warnings : [])
          .filter((w) => /已忽略|丢弃|无法识别|不是数值表达式/.test(w)).slice(0, 3);
        lastReason = [
          validated ? validated.reason.slice(0, 260) : '云端未返回可解析的场景 JSON',
          ...dropped,
        ].join('；');
        lastStage = 'parse_scene';
        failGaps = gapCodesFromReason(lastReason);
      }
      if (signal.aborted) return labCancelled();
      if (!parsed || !parsed.ok) {
        /** fix24：上报一次结构化失败报告（选通、只含枚举与数字） */
        void ai.cloudFailureReport({
          kind: 'scene_generation_failed',
          stage: lastStage,
          errorCode: lastStage === 'cloud_generate'
            ? classifyError(firstError || lastReason)
            : 'parse_rejected',
          gapCodes: failGaps,
          elapsedMs: Date.now() - startedAt,
          attempt: MAX_SCENE_TRIES,
          subject: subject ?? undefined,
        });

        /**
         * fix25（老师纠正）：**绝不**从共享库抓一份「看起来像 / 同学科」的实验顶替当前题。
         * 题目的数值、条件、设问可以完全不一样，50% 匹配就替换等于张冠李戴。
         * 共享库（scene_library 里 visibility=shared 的官方实验）只由老师在场景库里
         * 主动浏览、手动载入；自动「按题引用」只发生在 communityLookup 的题目指纹
         * 100% 精确等值命中时（见 ai-service.cloudComplete）。
         * 生成没成功就如实告知、保留当前实验，明细已由上面的匿名结构化报告留痕。
         */
        const message = `云端按题生成没成功，已保留当前实验：${lastReason.slice(0, 160)}`;
        if (!push({ ...base, source: 'local', note: message, ts: Date.now() })) return labCancelled();
        return { ok: false, message };
      }
      const spec = parsed.spec;
      const recheck = validateLabSceneSpec(spec);
      if (!recheck.ok) throw new Error(recheck.reason);
      const params: Record<string, number> = {};
      for (const p of spec.params) params[p.key] = p.def;
      const next: LabSession = {
        version: 1,
        experiment: base.experiment,
        params,
        source: 'ai',
        note: communityHit
          ? `社区里已有这道题的实验「${spec.title}」，直接复用，本次没有调用模型：${spec.brief}`
          : `云端 AI 按屏幕题目生成了「${spec.title}」：${spec.brief}${parsed.warnings.length ? `（${parsed.warnings.join('；')}）` : ''}`,
        subject: base.subject,
        ts: Date.now(),
        scene: spec,
      };
      // Vbeta-fix6：成功场景按题目指纹缓存，下次同题秒回（缓存只收成功结果）
      if (questionKey) cacheSceneResult(questionKey, next, sceneConfigSignature(s));
      if (!push(next)) return labCancelled();
      return { ok: true, message: communityHit ? `已从社区复用「${spec.title}」（未调用模型）` : `云端已按题目生成「${spec.title}」` };
    } catch (err) {
      if (signal.aborted) return labCancelled();
      /** fix24：链路级异常（截图 / 校验 / 开窗）也留一条匿名结构化报告 */
      void ai.cloudFailureReport({
        kind: 'scene_generation_failed',
        stage: 'open_lab',
        errorCode: classifyError(errMessage(err)),
        elapsedMs: Date.now() - startedAt,
        attempt: 0,
        subject: base.subject ?? undefined,
      });
      // 云端真出错了：如实告知，不静默冒充本地（避免「白屏 + 无任何反馈」）
      const message = `云端按题生成失败：${errMessage(err)}（可关闭云端网关改用本地模型）`;
      if (!push({ ...base, source: 'local', note: message, ts: Date.now() })) return labCancelled();
      return { ok: false, message };
    }
  }
  if (!hasKey) {
    const message = '没填 API Key，已保留内置实验（到「设置 → 模型与 API」填好后可再试）';
    if (!push({ ...base, source: 'local', note: message, ts: Date.now() })) return labCancelled();
    return { ok: false, message };
  }
  try {
    const display = screen.getPrimaryDisplay();
    const shot = await screenshot.capture(display.id, null);
    if (signal.aborted) return labCancelled();
    // Valpha-fix11：发给模型的图缩到 1024 并转 JPEG —— 体积与视觉编码时间都大幅下降
    const subject = base.subject;
    // 带错误反馈的重试：模型第一次输出若校验不过（吐纯文本 / 漏引号 / 未声明变量 / 截断），
    // 把确切原因回灌给它再生成一次；若是「超时」这类调用层失败，第二轮换 768 小图再试。
    // 这层与 lab-scene.ts 的「同义词容错 + 丢坏物体 + 自动补参 + 截断补齐」配合，
    // 从根上消灭「三道题三个不同错误」。
    const MAX_SCENE_TRIES = 2;
    let parsed: ReturnType<typeof parseLabSceneSpec> | null = null;
    let lastReason = '模型没有返回内容';
    let imageUrl = visionSizedDataUrl(shot.path);
    for (let attempt = 1; attempt <= MAX_SCENE_TRIES; attempt += 1) {
      if (signal.aborted) return labCancelled();
      const userText =
        attempt === 1
          ? buildSceneUserPrompt(subject ? SUBJECT_LABEL[subject] : null, '')
          : [
              `上一轮没有成功：${lastReason}`,
              '请按屏幕上的这道题重新组织场景：换用/补上能表现它独有结构的组件（polyhedron / lattice / curve / surface / field / glyph / ring / arc / measure 任选），',
              '满足「≥4 实体、≥3 种组件、≥2 条读数且引用题目参数」，读数按题目所求的量写。',
              '不要输出实验 id、不要选内置实验、不要套用上一轮的结构。只输出一个 JSON 对象，不要解释文字、不要代码块。',
            ].join('\n');
      let raw = '';
      try {
        raw = await ai.complete(
          [
            { role: 'system', content: buildSceneSystemPrompt() },
            {
              role: 'user',
              content: [
                { type: 'text', text: userText },
                { type: 'image_url', image_url: { url: imageUrl } },
              ],
            },
          ],
          undefined,
          LAB_AI_TIMEOUT_MS,
          // fix4：图解 / 实验生成走独立的 diagram 模态（设置页可单独填 Key 与模型）
          'diagram',
          signal,
        );
        if (signal.aborted) return labCancelled();
      } catch (err) {
        if (signal.aborted) return labCancelled();
        // 超时 / 网络等调用层失败：记录原因；第二轮换更小的 768 图重试，而不是直接甩错
        lastReason = errMessage(err);
        if (attempt < MAX_SCENE_TRIES) imageUrl = visionSizedDataUrl(shot.path, 768);
        continue;
      }

      // fix14：唯一路径 —— 模型实时写的 DSL 场景，校验与「真实验」验收一次做完。
      // requireRich 把「≥4 实体 / ≥3 种组件 / ≥2 读数 / 读数引用题目参数」钉在校验层，
      // 不再放在主进程里手数 solids，也不会再因为「只有一个实体」就悄悄切模板。
      const scene = parseLabSceneSpec(raw, { requireRich: true, rescuePlane: true });
      if (scene.ok) {
        parsed = scene;
        break;
      }
      lastReason = scene.reason.slice(0, 400);
    }

    // 两轮都没生成出合格场景：**如实保留当前可玩实验**，不切模板、不冒充按题生成。
    // 老师看到的是「没成功 + 确切原因」，而不是一个换了标题的不相干实验。
    if (signal.aborted) return labCancelled();
    if (!parsed || !parsed.ok) {
      const message = `按题生成没成功，已保留当前实验：${lastReason.slice(0, 160)}`;
      if (!push({ ...base, source: 'local', note: message, ts: Date.now() })) return labCancelled();
      return { ok: false, message };
    }
    const spec = parsed.spec;
    // 主进程再校验一次（parse 已校验过，这里挡的是未来有人绕过 parse 直接构造 spec）
    const recheck = validateLabSceneSpec(spec);
    if (!recheck.ok) throw new Error(recheck.reason);
    const params: Record<string, number> = {};
    for (const p of spec.params) params[p.key] = p.def;
    const next: LabSession = {
      version: 1,
      experiment: base.experiment,
      params,
      source: 'ai',
      note: `AI 按屏幕题目生成了「${spec.title}」：${spec.brief}${parsed.warnings.length ? `（${parsed.warnings.join('；')}）` : ''}`,
      subject: base.subject,
      ts: Date.now(),
      scene: spec,
    };
    if (!push(next)) return labCancelled();
    return { ok: true, message: `已按题目生成「${spec.title}」` };
  } catch (err) {
    if (signal.aborted) return labCancelled();
    const message = `按题生成没成功，已保留当前实验：${errMessage(err)}`;
    if (!push({ ...base, source: 'local', note: message, ts: Date.now() })) return labCancelled();
    return { ok: false, message };
  }
}

/**
 * 处理 request-diagram：守卫（主动模式 + 理科）→ 截屏 → 生成**可用于演示的 SVG** → 广播 DIAGRAM_READY。
 *
 * @deprecated Valpha-fix5 起**不再接任何生产入口**。点球 / 托盘 / 设置页统一走 `handleOpenLab`，
 * 打开独立的 3D 可互动实验台；本函数与 generateDiagramSvg / saveDiagramSvg 仅作回滚比对保留，
 * 不打包进渲染层、不出现在菜单、不被任何 IPC 调用。旧命令名 `request-diagram` 已改为 open-lab 别名。
 *
 * V1.8.4 的产出形态变化（这是当时那次改动的核心，保留作历史说明）：
 *  - 老师 PPT 上本来就有答案，理科主动模式的价值是「把思路演出来」，所以主线只做图解 / 动态演示，
 *    并且把「不许给答案」写死在提示词里；模型一旦给出非 SVG 内容，绝不能把原文透给用户
 *    （原文大概率就是一份被逐字写出来的答案），宁可明确告知「这次没生成出演示」。
 *  - 失败通道保持不变：全流程 try/catch，任何失败广播 text='图解生成失败：<原因>'，
 *    渲染层据此走既有提示（与 V1.5 一致），不会出现白屏静默。
 */
async function handleRequestDiagram(deps: IpcDeps): Promise<void> {
  const { store, windows, screenshot, ai, activeMode } = deps;
  const state = activeMode.getState();
  const subject = state.subject;
  try {
    /**
     * 守卫（V1.8.7 放宽）：必须处于主动模式。
     *
     * 旧守卫还要求「科目存在且属理科」。但**图解本来就不依赖课表** ——
     * 屏幕上的 PPT / 希沃白板里已经写着是什么题、什么知识点，视觉模型自己看得懂。
     * 课表科目只是「少猜一次」的先验，没有它不该阻断功能：否则没装 ClassIsland 的老师
     * （也就是主动模式靠检测触发的那些人）完全用不了图解。
     *
     * 现在的口径：
     * - 主动模式没开 → 仍然拒绝（图解是主动模式的专属能力）；
     * - 有课表科目但属文科 → 拒绝（文科走听声那条线，不画理科图解）；
     * - 无课表科目 → 放行，交给视觉模型自己判断学科（提示词已相应放宽）。
     */
    /**
     * Valpha-fix11：这里的「点球就替老师打开 activeMode」整段**删除**。
     *
     * fix4 写这段的前提是「点球没有任何反应」，所以拿「顺手开开关」当兜底。
     * 但点球的语义在 fix11 已经改了：非主动模式点球 = 实况窗，主动模式点球 = 实验台；
     * 也就是说「点球」不再隐含「我要进入教学模式」。这段即使在本函数（已废弃、无生产入口）
     * 里留着，也会成为下次有人复活旧链路时的一颗雷：点一下聊天，全局开关被改。
     */
    if (subject && !SCIENCE_SUBJECTS.includes(subject)) {
      windows.broadcast(IPC.DIAGRAM_READY, {
        subject,
        text: '当前科目不是理科，不生成理科图解',
      });
      return;
    }
    /**
     * N08 接线：动作路由真正参与运行时决策。
     *
     * 这里刻意**不**用路由结果去阻断图解主链路——当前没有屏幕内容视觉分类器，
     * 路由在没有 screenKind 时只会给保守的 summary，若据此拦掉图解，等于把老师
     * 手动点球也废了（用户明确说「除了拖动其他没问题」，不能制造新回归）。
     *
     * 路由在这里承担两件真实的事：
     *  ① 未上课（action==='none'）→ 明确不动作，理由给人话，不再生成图解；
     *  ② 把 action + reasons 广播给渲染层，让「为什么这一下给图解」可见。
     * 等将来接上视觉分类器（screenKind/confidence 从 toRouteInput 注入），
     * 这份决策就能自然升级为完整的动作分流，不用改调用点。
     */
    const route = buildActiveAction({
      inClass: state.phase === 'on-class' || state.active,
      subject,
      trigger: state.trigger,
      questionDetected: state.questionDetected,
      rewriteLevel: subject ? store.getSettings().pptRewrite?.bySubject?.[subject] : undefined,
      consent: lastConsentVerdict,
      hasRewriteTarget: false,
    });
    console.info('[ipc][N08] 动作路由', route.result.action, route.result.reasons.join('；'));
    /**
     * fix4：路由结论只用于**展示理由**，不再拦老师手动点球。
     * 「未上课不动作」这条自动分流适用于自动触发；老师主动点整球是显式意图，
     * 被 `action === 'none'` 挡掉就等于「点了没反应」——正是本轮要修的体验。
     */
    if (route.result.action === 'none') {
      console.info(`[ipc][fix4] 老师手动点球，跳过自动守卫：${route.result.reasons.join('；')}`);
    }
    // 新一轮请求：先复位「题目检测」标记
    activeMode.markQuestionDetected(false);
    /**
     * R12：把「老师点了球」这件事告诉状态机。
     *
     * 状态机会按当前相位决定要不要接管：READY/DISMISSED 之外（比如已经在 CAPTURING）
     * 会被 ignore，这样连点两下不会发起两次截屏 —— 旧代码里这层保护是靠按钮 disabled，
     * 但快速双击时 disabled 有渲染延迟，挡不住。
     */
    activeMode.dispatch({ type: 'teacherTap' });

    const finishOk = (): void => {
      activeMode.dispatch({ type: 'analysisDone', artifact: { kind: 'diagram', sourceAt: Date.now() } });
    };
    const finishFail = (reason: string): void => {
      activeMode.dispatch({ type: 'analysisFail', reason });
    };

    // 截屏（复用 CAPTURE_SCREENSHOT 的 ScreenshotService，整屏主屏）
    const display = screen.getPrimaryDisplay();
    const attachment = await screenshot.capture(display.id, null);
    activeMode.dispatch({ type: 'captureDone', imagePath: attachment.path });

    // 理科题检测（best-effort，不影响图解主流程）：OCR/视觉识别屏幕是否含题目
    // 无课表科目时跳过这道检测：它靠「学科专属措辞」判断题目，缺了科目无从判断，
    // 而它本来就是 best-effort（只是给球面加个脉冲光环），不值得为它引入猜测。
    if (store.getSettings().ocrEnabled && subject) {
      void detectScreenQuestion(deps, attachment.path, subject).catch((err) =>
        console.error('[ipc] 题目检测失败（忽略）', err),
      );
    }

    const settings = store.getSettings();
    const imageDataUrl = await store.readFileDataUrl(attachment.path);

    /**
     * V1.8.7：广播用的 subject 与标签。
     * 无课表科目时（主动模式靠检测触发），subject 为 null：
     * 广播契约要求一个具体科目，这里兜底为「数学」——它只用于面板上的一行标签与
     * 后续按科目取色的样式，不代表「我们认定这题是数学」（真实学科由视觉模型自行判断）。
     */
    const outSubject: SubjectKey = subject ?? 'math';
    const subjectLabel = subject ? SUBJECT_LABEL[subject] : '图解';

    // —— 主线：产出可演示的 SVG（提示词已明确禁止答案） ——
    // fix4：model 传 undefined，让 AiService 按 'diagram' 模态逐字段回落
    // diagramApi.model → visionApi.model → s.model。老师现在可以在「设置 → 模型与 API → 图解模型」
    // 单独填接口地址 / API Key / 模型，不必再跟视觉模型共用一套。
    const made = await generateDiagramSvg(ai, imageDataUrl, subject, undefined);
    if (made.svg) {
      const imagePath = await saveDiagramSvg(made.svg);
      windows.broadcast(IPC.DIAGRAM_READY, {
        subject: outSubject,
        text: `${subjectLabel}·${describeDiagramKind(made.svg)}`,
        imagePath,
        routeAction: route.result.action,
        routeReasons: route.result.reasons,
      });
      finishOk();
      return;
    }
    console.warn(`[ipc] 本轮未取得可用 SVG 图解：${made.reason}`);

    // —— 兜底：开了文生图就用静态图，否则明确告知「这次没产出演示」 ——
    if (settings.imageGen.enabled) {
      try {
        const img = await ai.generateImage(
          buildDiagramPrompt(outSubject),
          settings.imageGen.model,
          settings.imageGen.size,
        );
        windows.broadcast(IPC.DIAGRAM_READY, {
          subject: outSubject,
          text: `本次没拿到 SVG 演示，已退回静态${subjectLabel}图解`,
          imagePath: await saveDiagramImage(img),
        });
        finishOk();
      } catch (err) {
        windows.broadcast(IPC.DIAGRAM_READY, {
          subject: outSubject,
          text: `图解生成失败：${errMessage(err)}`,
        });
        finishFail(errMessage(err));
      }
      return;
    }
    windows.broadcast(IPC.DIAGRAM_READY, {
      subject,
      text: made.reason
        ? `暂时生成不了演示，可以换种问法或再点一次。（${made.reason}）`
        : '暂时生成不了演示，可以换种问法或再点一次。',
    });
    finishFail(made.reason || '未取得可用图解');
  } catch (err) {
    windows.broadcast(IPC.DIAGRAM_READY, {
      subject: subject ?? 'math',
      text: `图解生成失败：${errMessage(err)}`,
    });
    activeMode.dispatch({ type: 'analysisFail', reason: errMessage(err) });
  }
}

/**
 * N13：摘要浮窗的三种动作。
 *
 * 全部 try/catch —— 浮窗是"顺手看一眼"的东西，它上面的按钮点坏了
 * 不该影响老师正在进行的任何操作。
 */
async function handleSummaryAction(action: SummaryAction, deps: IpcDeps): Promise<void> {
  const { windows, store } = deps;
  try {
    if (action === 'dismiss') {
      summaryWindow?.hide();
      return;
    }
    if (action === 'detail') {
      windows.showLive();
      summaryWindow?.hide();
      return;
    }
    // undo：把备份盖回原文件。这是**不可撤销的撤销**，所以先确认备份还在。
    const undo = lastRewriteUndo;
    if (!undo) {
      windows.showSticky('没有可撤销的改写记录');
      return;
    }
    if (Date.now() - undo.at > 30 * 60_000) {
      windows.showSticky('这次改写已超过 30 分钟，请从「备份」里恢复');
      return;
    }
    try {
      await fs.promises.access(undo.backup);
    } catch {
      windows.showSticky(`找不到备份文件，无法撤销：${path.basename(undo.backup)}`);
      summaryWindow?.hide();
      return;
    }
    await fs.promises.copyFile(undo.backup, undo.file);
    lastRewriteUndo = null;
    summaryWindow?.hide();
    windows.showSticky(`已撤销这次改写：${path.basename(undo.file)}`);
    console.info('[ipc] 已按摘要浮窗的「撤销这次」还原课件', undo.file);
    void store;
  } catch (err) {
    console.error('[ipc] 摘要浮窗动作处理失败', errMessage(err));
    deps.windows.showSticky(`操作失败：${errMessage(err)}`);
  }
}

/**
 * 处理 rewrite-ppt（R18 + R09）：选文件 → 本地改写 → **结构化 diff 逐次授权** → 备份 → 写入 → 回读校验。
 *
 * ## 为什么用系统弹窗而不是自绘面板
 *
 * 这是**不可撤销操作**（动老师的原始课件），弹窗必须①挡住焦点②有明确的"取消"③
 * 不依赖渲染层是否健康。系统 messageBox 天然满足三条；自绘面板在渲染进程卡死时
 * 反而会让老师以为没弹出来。
 *
 * ## 为什么"每次都要确认"（R09 的硬要求）
 *
 * 即便设置里开了「教师已授权修改 PPT」，这里也**没有**任何"记住我的选择"分支。
 * 每一次写入都重新弹、重新点。代价是老师多点一下，收益是他永远知道
 * "哪一次改动是我同意的"——错改一次课件可能毁掉一整节课。
 *
 * ## 写入顺序（顺序本身就是安全设计）
 *
 * 先备份 → 再签发一次性令牌 → 立刻消费令牌 → 才落盘。
 * 令牌在 `lesson-consent.ts` 里，绑定「文件路径 + 本次改动的摘要」，换文件/换内容都失效。
 */
async function handleRewritePpt(deps: IpcDeps): Promise<void> {
  const { store, windows, activeMode } = deps;
  try {
    /** fix3：改写设置只读一次，球隐藏判定与静默判定共用同一份快照 */
    const rewriteCfg = store.getSettings().pptRewrite;
    const picked = await dialog.showOpenDialog({
      title: '选择要改写的课件',
      properties: ['openFile'],
      /**
       * N11：把希沃 .enbx / 旧版 .ppt 也放进来，不是为了改写它们，
       * 而是让老师选到时能**一次性讲清**「能读不能改、下一步该怎么办」。
       * 上一轮只放行 .pptx，验收标准里「选希沃课件→明确告知不支持」根本触发不了。
       */
      filters: [{ name: '课件文件', extensions: ['pptx', 'enbx', 'ppt'] }],
    });
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (!file) return;

    /** N11 希沃 / 旧版格式：先探测、再明确告知，绝不写回一个字节 */
    if (!file.toLowerCase().endsWith('.pptx')) {
      let reason = '不是 .pptx 课件，本工具只改写 .pptx';
      let samples = '';
      if (file.toLowerCase().endsWith('.ppt')) {
        reason = '旧版 .ppt 是二进制格式，请先用 PowerPoint 或 WPS「另存为 .pptx」再回来改写';
      } else {
        try {
          const probe = probeSeewo(await fs.promises.readFile(file));
          reason = probe.reason;
          if (probe.sampleTexts?.length) {
            samples = `\n\n读到的文字示例（仅供检查，不会写回）：\n${probe.sampleTexts.map((t) => `· ${t}`).join('\n')}`;
          }
        } catch (err) {
          reason = `读取失败：${errMessage(err)}`;
        }
      }
      await dialog.showMessageBox({
        type: 'info',
        title: '这份课件暂不能改写',
        message: `${path.basename(file)}：${reason}`,
        detail: `${renderSupportMatrix()}${samples}\n\n原文件没有被改动。`,
        buttons: ['知道了'],
        noLink: true,
      });
      return;
    }

    /**
     * fix3（用户：「在球隐藏状态下可以修改PPT」）：改写走托盘/菜单命令，本来就不依赖球可见。
     * 这里补一个**显式开关**：默认允许（改写不受球状态限制）；老师若关掉，
     * 球隐藏时会明确拦下并说明原因，而不是让它静默什么都不做。
     * 用 getBall() 的真实可见性判断，不猜状态标志。
     */
    if (rewriteCfg?.allowWhenBallHidden === false) {
      const ball = windows.getBall();
      if (!ball || !ball.isVisible()) {
        await dialog.showMessageBox({
          type: 'info',
          title: '悬浮球隐藏时已禁用改写',
          message: '当前悬浮球处于隐藏状态，按设置里的「球隐藏时仍可改写」为关，本次不改写。',
          detail: '到「设置 → 课件 → 球隐藏时仍可改写」打开，或用托盘菜单「显示悬浮球」后再试。',
          buttons: ['知道了'],
          noLink: true,
        });
        return;
      }
    }

    const buf = await fs.promises.readFile(file);
    const subject = activeMode.getState().subject ?? 'math';
    /**
     * 学段暂时固定初二口径（8）。
     *
     * 为什么先不接设置：改写幅度（`planFor`）要的是"这个学段的学生能自己补多少"，
     * 而设置里目前没有学段字段；临时从课表推会引入"老师同时教初二初三"的歧义。
     * 先给一个保守的中间值，等设置页加了「任教年级」再一行替换。
     */
    const highlight = rewriteCfg?.highlight !== false;
    /**
     * N05 / Valpha-fix7：把设置页的 0–5 档真正传进改写引擎。
     * 上一轮（fix3）planFor 只认 `'minor'`，三档里的「大改」等于没接线；
     * 现在每档都对应一组具体参数（见 rewrite-plan.ts 的 SETTING_TIERS）。
     * `?? 0` 而不是 `?? 'off'`：档位类型已从枚举字符串换成 0–5 数字。
     */
    const settingLevel = rewriteCfg?.bySubject?.[subject] ?? 0;
    const result = runPptRewrite({ buf, subject, grade: 8, highlight, settingLevel });

    if (!result.ok) {
      const detail = result.issues
        .slice(0, 12)
        .map((i) => `· 第 ${i.slide} 页：${i.detail}`)
        .join('\n');
      await dialog.showMessageBox({
        type: 'warning',
        title: '这份课件没有改',
        message: '改写没有通过自检，原文件一个字节都没动。',
        detail: detail || '未检出可改写的段落。',
        buttons: ['知道了'],
      });
      return;
    }

    /**
     * 结构化 diff：每一行都是「第几页 · 哪个形状 · 原文 → 改后 · 为什么」。
     *
     * 为什么不用 diff 的 +/- 形式：老师不是程序员，他要判断的是
     * "这处改动会不会把我讲题的关键步骤删掉"，那需要看到**上下文里的形状名**，
     * 而不是行号。超过 12 处只列前 12 条并在末尾说明，避免弹窗高过屏幕。
     */
    const shown = result.changes.slice(0, 12).map(
      (c) => `· 第 ${c.slide ?? '?'} 页「${c.shapeName}」：${c.before} → ${c.after}`,
    );
    const more = result.changes.length > shown.length ? `\n… 另有 ${result.changes.length - shown.length} 处` : '';
    /**
     * fix7：档位文案改成「N 档 · 名称」。
     * 0 档的说辞要保留「本次为手动发起」——手动改写不受档位限制，
     * 直接写"不改"会让老师以为这次没动手（其实下面列着改动）。
     */
    const levelText = rewriteLevelLabel(settingLevel).replace(
      /^不改$/,
      '不改（本次为手动发起，档位不限）',
    );
    const detail =
      `当前科目的课件改动幅度：${levelText}\n\n` +
      `${shown.join('\n')}${more}\n\n` +
      `共 ${result.changes.length} 处改动，三道自检（答案残留 / 知识点完整 / 版面长度）全部通过。\n` +
      `原文件会先备份为「${path.basename(file)}.aibar-bak」，写入后还会再读一遍确认。`;

    /**
     * fix3（用户：「在设置中支持打开静默修改PPT」）：开启静默后跳过逐条确认弹窗，
     * 直接往下走备份 → 一次性令牌 → 写盘 → 回读 → 留回执。
     *
     * 安全底线一条不减：备份、令牌、回读、回执全部照旧，
     * 只是把「这一次要不要写」交给老师事先在设置里授权，不再每份课件问一遍。
     * 默认关（逐次确认），装完不会悄悄改老师课件。
     */
    const silent = rewriteCfg?.silent === true;
    if (!silent) {
      const confirm = await dialog.showMessageBox({
        type: 'question',
        title: '确认改写这份课件？',
        message: `将改动 ${result.changes.length} 处，请逐条看一眼再决定`,
        detail,
        buttons: ['取消', '确认写入'],
        defaultId: 1,
        cancelId: 0,
        noLink: true,
      });
      if (confirm.response !== 1) {
        windows.showSticky('已取消，课件未改动');
        return;
      }
    } else {
      console.info(`[ipc][fix3] 静默改写：跳过确认弹窗，写入 ${result.changes.length} 处（备份/回读/回执照旧）`);
    }

    // 备份（覆盖上一次备份；老师只需要"改之前那一版"）
    const backup = `${file}.aibar-bak`;
    await fs.promises.copyFile(file, backup);

    // R09：一次性令牌绑定「文件 + 本次改动摘要」，签发后立刻消费
    const diffHash = createHash('sha256').update(JSON.stringify(result.changes)).digest('hex').slice(0, 16);
    const now = Date.now();
    const token = issueWriteToken(file, diffHash, now, randomUUID());
    const used = consumeWriteToken(token, file, diffHash, now);
    if (!used.ok) {
      windows.showSticky(`授权校验失败（${used.reason}），课件未改动`);
      return;
    }

    if (!result.outBuf) {
      windows.showSticky('改写结果为空，课件未改动');
      return;
    }
    await fs.promises.writeFile(file, result.outBuf);

    // 回读校验：拿磁盘上的真实字节再跑一遍结构检查，而不是相信内存里的结果。
    // 必须传同一个 settingLevel，否则「小改」封顶过的文件会被基准策略回读出
    // 一堆「仍可改写」，变成老师看不懂的假故障。
    const after = runPptRewrite({
      buf: await fs.promises.readFile(file),
      subject,
      grade: 8,
      highlight,
      settingLevel,
    });

    /**
     * N11：组装改写回执并落盘到「文档/AiBAR/rewrite-log/」。
     *
     * 上一轮 receipt.ts 只有测试调用，生产链路一次都没接 —— 老师拿到课件
     * 却没有任何可留档、可对照的凭证。这里放在写盘成功之后，且全程收敛异常：
     * 回执是留档能力，写不进去只记日志，绝不因为留档失败把已改好的课件回滚。
     */
    let receiptHead = '';
    let receiptNote = '回执这次没存上（课件已改好）';
    let receiptShort = '回执未存档';
    try {
      const receipt = buildReceipt({
        file,
        source: buf,
        output: result.outBuf as Buffer,
        pages: result.pages,
        changes: result.changes,
        skipped: result.skipped,
        // fix7：回执的 level 从三档枚举改成 0–5（旧回执仍可读，见 receipt.ts 的类型注释）
        level: settingLevel,
      });
      receiptHead = summarizeReceipt(receipt);
      const saved = writeReceipt(receipt, app.getPath('documents'));
      if (saved.ok) {
        receiptNote = `回执已存：${path.basename(saved.mdPath)}`;
        receiptShort = '回执已存档';
        console.info('[ipc][N11] 改写回执已落盘', saved.mdPath);
      } else {
        console.warn('[ipc][N11] 改写回执落盘失败（不影响课件）', saved.error);
      }
    } catch (err) {
      console.warn('[ipc][N11] 组装回执失败（不影响课件）', errMessage(err));
    }

    windows.showSticky(
      `${receiptHead ? `${receiptHead}；` : ''}` +
        (after.changes.length === 0
          ? `已写入并回读确认，备份在 ${path.basename(backup)}`
          : `已写入，但回读仍发现 ${after.changes.length} 处可改写内容，请打开课件确认`) +
        `。${receiptNote}`,
    );

    /**
     * N13：改写完成后弹摘要浮窗（有内容才弹，无内容不打扰）。
     *
     * 摘要行只写「老师能一眼看懂」的信息：改了几页几处、哪些地方被跳过。
     * 技术细节（shapeId / 原文全文）留给「看明细」——浮窗只有 360px 宽，塞不下。
     */
    lastRewriteUndo = { file, backup, at: Date.now() };
    const pages = new Set(result.changes.map((c) => c.slide));
    const lines: string[] = [`共改写 ${pages.size} 页 ${result.changes.length} 处`];
    if (result.changes.length > 0) {
      const sample = result.changes
        .slice(0, 2)
        .map((c) => `第 ${c.slide} 页「${c.shapeName}」`)
        .join('、');
      lines.push(`涉及：${sample}${result.changes.length > 2 ? ' 等' : ''}`);
    }
    if (after.changes.length > 0) lines.push(`回读仍发现 ${after.changes.length} 处可改写内容`);

    /**
     * N13 修复（Valpha-fix3）：收起时长来自设置，不再写死。
     *
     * 旧版这里把收起时长写死成常驻值，于是设置页「自动收起」控件
     * 看得见、点得动、却对改写回执完全无效；`enabled=false` 时也照样弹窗。
     * 现在两件事都按设置来：总开关关掉就整个跳过，时长经 clamp 后传入。
     * 仍用 `windows.showSticky` 报结果，所以关掉浮窗不会让老师看不到改写结论。
     */
    const popoverSettings = store.getSettings();
    if (popoverSettings.summaryPopover?.enabled !== false) {
      summaryWindow?.show({
        title: '课件已改写',
        lines,
        recommendation: `原文件备份在「${path.basename(backup)}」，可随时撤销。`,
        footnote: `${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} · ${receiptShort} · 仅本地处理`,
        undoable: true,
        autoHideMs: clampAutoHideMs(popoverSettings.summaryPopover?.autoHideMs),
      });
    } else {
      console.info('[ipc][N13] 摘要浮窗已在设置中关闭，改写结果改由贴边条告知');
    }
  } catch (err) {
    const msg = `改写课件失败：${errMessage(err)}`;
    console.error('[ipc]', msg);
    windows.showSticky(msg);
  }
}

/** 把净化后的 SVG 源码落盘为 .svg 文件，返回绝对路径（渲染进程据此内联渲染） */
async function saveDiagramSvg(svg: string): Promise<string> {
  const dir = path.join(app.getPath('userData'), 'aibar-files');
  await fs.promises.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `diagram-${Date.now()}-${randomUUID()}.svg`);
  await fs.promises.writeFile(filePath, svg, 'utf8');
  return filePath;
}

/** 把 generateImage 的返回（buffer 或 url）落盘为本地 PNG，返回绝对路径 */
async function saveDiagramImage(img: { buffer?: Buffer; url?: string }): Promise<string> {
  let bytes: Buffer;
  if (img.buffer) {
    bytes = img.buffer;
  } else if (img.url) {
    const response = await net.fetch(img.url);
    if (!response.ok) throw new Error('图片下载失败');
    bytes = Buffer.from(await response.arrayBuffer());
  } else {
    throw new Error('图像生成未返回图片');
  }
  const dir = path.join(app.getPath('userData'), 'aibar-files');
  await fs.promises.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `diagram-${Date.now()}-${randomUUID()}.png`);
  await fs.promises.writeFile(filePath, bytes);
  return filePath;
}

/**
 * 理科题检测（best-effort）：用视觉模型判断截图中是否含一道学科题目，
 * 识别到题目则 activeMode.markQuestionDetected(true)。
 */
async function detectScreenQuestion(deps: IpcDeps, imagePath: string, subject: SubjectKey): Promise<void> {
  const { store, ai, activeMode } = deps;
  const imageDataUrl = await store.readFileDataUrl(imagePath);
  const messages: Array<{ role: 'user'; content: ContentPart[] }> = [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: `判断这张截图中是否包含一道${SUBJECT_LABEL[subject]}题（选择/填空/解答题均可）。只回答"是"或"否"。`,
        },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ],
    },
  ];
  const answer = await ai.complete(messages, store.getSettings().model);
  if (/^是|有题目|包含题目|yes/i.test(answer.trim())) {
    activeMode.markQuestionDetected(true);
  }
}

/**
 * 处理 modify-ppt-answer（文科高见 → 改 PPT）：
 * 守卫 settings.pptAuthorized；未授权走 sticky 提示。实现为「尽力而为」，
 * 用 PowerShell COM 把 insight 追加到活动 PowerPoint 当前页备注/文本框；失败走 sticky 可见错误。
 */
async function handleModifyPptAnswer(insight: string, deps: IpcDeps): Promise<void> {
  const { store, windows } = deps;
  if (!store.getSettings().pptAuthorized) {
    const msg = '未授权修改 PPT：请先在设置中开启「教师已授权修改 PPT 答案」';
    console.warn('[ipc]', msg);
    windows.showSticky(msg);
    return;
  }
  try {
    await appendPptComment(insight);
    windows.showSticky('已把高见追加到 PowerPoint 当前页');
  } catch (err) {
    const msg = `修改 PPT 失败：${errMessage(err)}`;
    console.error('[ipc]', msg);
    windows.showSticky(msg);
  }
}

/** 构造 PowerShell COM 脚本：把 insight 追加到活动 PowerPoint 当前页（备注 + 兜底文本框）。
 *  顶层 try/catch 把所有异常转成干净的 `ERROR: <中文>` 输出到 stdout（并强制 UTF8），
 *  避免 stderr 的 CLIXML 序列化错误与 GBK 乱码透传给用户。 */
function buildPptScript(insight: string): string {
  const safe = insight.replace(/'/g, "''"); // PowerShell 单引号串内转义单引号
  return [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'try {',
    `  $insight = '${safe}'`,
    '  $app = $null',
    '  try { $app = New-Object -ComObject PowerPoint.Application }',
    "  catch { $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application') }",
    '  try { $app.Visible = -1 } catch { }',
    '  $pres = $app.ActivePresentation',
    "  if ($null -eq $pres) { throw '没有打开的演示文稿' }",
    '  $slide = $null',
    '  try { $slide = $app.ActiveWindow.View.Slide } catch { }',
    '  if ($null -eq $slide) { $slide = $pres.Slides.Item(1) }',
    '  $added = $false',
    '  try {',
    '    $notes = $slide.NotesPage.Shapes.Item(2).TextFrame.TextRange',
    "    $notes.Text = $notes.Text + [Environment]::NewLine + '[AiBAR] ' + $insight",
    '    $added = $true',
    '  } catch { }',
    '  if (-not $added) {',
    '    $shape = $slide.Shapes.AddTextbox(1, 10, 300, 320, 120)',
    "    $shape.TextFrame.TextRange.Text = '[AiBAR] ' + $insight",
    '  }',
    '  try { $pres.Save() } catch { }',
    "  Write-Output 'OK'",
    '} catch {',
    "  $msg = '' + $_.Exception.Message",
    "  if ($msg -like '*没有打开的演示文稿*') { $msg = '没有打开的演示文稿' }",
    "  elseif ($msg -like '*PowerPoint 未运行或未安装*') { $msg = 'PowerPoint 未运行或未安装' }",
    "  elseif ($msg -like '*COM class factory*' -or $msg -like '*GetActiveObject*') { $msg = 'PowerPoint 未运行或未安装' }",
    "  elseif (-not $msg) { $msg = 'PowerPoint 操作失败' }",
    "  Write-Output ('ERROR: ' + $msg)",
    '}',
  ].join('\n');
}

/** 用 PowerShell COM 追加备注（EncodedCommand 避免中文/引号转义问题；错误走干净 stdout，不读 stderr CLIXML） */
function appendPptComment(insight: string): Promise<string> {
  const script = buildPptScript(insight);
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise<string>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { timeout: 15_000, windowsHide: true },
      (err, stdout) => {
        const out = (stdout || '').trim();
        if (out.startsWith('ERROR:')) {
          reject(new Error(out.slice('ERROR:'.length).trim() || 'PowerPoint 操作失败'));
        } else if (err) {
          reject(new Error('PowerPoint 操作失败'));
        } else {
          resolve(out);
        }
      },
    );
  });
}

// ============ 会话导出：PDF / DOCX 构建 ============

/** HTML 转义（PDF 渲染用的 HTML 与 DOCX 文本均需转义） */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** XML 转义（含单引号，OOXML 属性/文本使用） */
function xmlEscape(s: string): string {
  return escapeHtml(s).replace(/'/g, '&apos;');
}

/** 讲解卡片环节标签（三种导出格式共用，保证 md / pdf / docx 文案一致） */
const CARD_STEP_LABEL: Record<ExportCard['steps'][number]['kind'], string> = {
  question: '题目',
  explanation: '讲解',
  followup: '追问',
  conclusion: '结论',
};

/** 卡片环节文本：按标签格式化，空卡片返回 null 表示该环节不参与导出 */
function cardStepText(step: ExportCard['steps'][number]): string | null {
  const text = step.text.trim();
  if (!text) return null;
  return `${CARD_STEP_LABEL[step.kind] ?? '要点'}：${text}`;
}

/** CRC32（IEEE），用于 ZIP 本地/中央目录校验 */
function crc32(buf: Buffer): number {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 生成不压缩（store method）的 ZIP：CRC32 + 原始数据，无需 zlib。
 * 修正了朴素实现的缺陷：中央目录里每个文件的「本地头偏移」须指向各自真实位置（而非恒为 0），
 * 文件名字段写在正确偏移（移除越界的 46 字节写入）。多文件（docx 含 4 个 part）亦可被正确解析。
 */
function makeZip(files: { name: string; data: Buffer }[]): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const nameB = Buffer.from(f.name, 'utf8');
    const data = f.data;
    const crc = crc32(data);
    const localHeaderOffset = offset;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // 本地文件头签名
    local.writeUInt16LE(20, 4); // 解压所需版本
    local.writeUInt16LE(0, 6); // 通用标志位
    local.writeUInt16LE(0, 8); // 压缩方式：0 = 不压缩
    local.writeUInt16LE(0, 10); // 最后修改时间
    local.writeUInt16LE(0, 12); // 最后修改日期
    local.writeUInt32LE(crc, 14); // CRC32
    local.writeUInt32LE(data.length, 18); // 压缩后大小
    local.writeUInt32LE(data.length, 22); // 未压缩大小
    local.writeUInt16LE(nameB.length, 26); // 文件名长度
    local.writeUInt16LE(0, 28); // 扩展字段长度
    chunks.push(local, nameB, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); // 中央目录文件头签名
    cd.writeUInt16LE(20, 4); // 版本
    cd.writeUInt16LE(20, 6); // 解压所需版本
    cd.writeUInt16LE(0, 8); // 标志位
    cd.writeUInt16LE(0, 10); // 压缩方式
    cd.writeUInt16LE(0, 12); // 时间
    cd.writeUInt16LE(0, 14); // 日期
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameB.length, 28); // 文件名长度
    cd.writeUInt16LE(0, 30); // 扩展字段长度
    cd.writeUInt16LE(0, 32); // 注释长度
    cd.writeUInt32LE(0, 34); // 磁盘号起始 + 内部属性（4 字节，恒为 0）
    cd.writeUInt32LE(0, 38); // 外部属性
    cd.writeUInt32LE(localHeaderOffset, 42); // 本地文件头偏移（关键：指向各自真实位置）
    central.push(Buffer.concat([cd, nameB]));

    offset += local.length + nameB.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // 中央目录结束签名
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

/** 把讲解卡片拼成 OOXML 段落，追加到 docx 的段落数组（无卡片则不产生任何节点） */
function appendCardParas(paras: string[], redact: (t: string) => string, cards?: ExportCard[]): void {
  if (!cards || cards.length === 0) return;
  paras.push(
    `<w:p><w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t xml:space="preserve">讲解卡片</w:t></w:r></w:p>`,
  );
  for (const card of cards) {
    paras.push(
      `<w:p><w:pPr><w:spacing w:before="120" w:after="80"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${xmlEscape(`《${card.title}》`)}</w:t></w:r></w:p>`,
    );
    for (const step of card.steps) {
      const line = cardStepText(step);
      if (!line) continue;
      paras.push(
        `<w:p><w:pPr><w:spacing w:after="60"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEscape(redact(line))}</w:t></w:r></w:p>`,
      );
    }
    if (card.conclusion.trim()) {
      paras.push(
        `<w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEscape(`结论：${redact(card.conclusion.trim())}`)}</w:t></w:r></w:p>`,
      );
    }
  }
}

/**
 * 构建最小合法 .docx：ZIP 包含 [Content_Types].xml / _rels/.rels / word/document.xml / word/_rels/document.xml.rels
 * cards 为可选讲解卡片：追加「讲解卡片」小节（标题 / 环节 / 结论），同样过脱敏。
 */
function buildDocx(
  session: Session,
  redact: (t: string) => string,
  cards?: ExportCard[],
): Buffer {
  const paras: string[] = [
    `<w:p><w:pPr><w:spacing w:after="200"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">${xmlEscape(session.title)}</w:t></w:r></w:p>`,
    `<w:p><w:r><w:t xml:space="preserve">导出时间：${xmlEscape(new Date().toLocaleString('zh-CN'))}</w:t></w:r></w:p>`,
  ];
  for (const m of session.messages) {
    const label = m.role === 'user' ? '用户：' : '助手：';
    const full = label + redact(m.content);
    // 按换行拆分，逐行用 <w:br/> 衔接，保留多行排版
    const runs = full
      .split('\n')
      .map((line, i) =>
        i === 0
          ? `<w:t xml:space="preserve">${xmlEscape(line)}</w:t>`
          : `<w:br/><w:t xml:space="preserve">${xmlEscape(line)}</w:t>`,
      )
      .join('');
    paras.push(`<w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r>${runs}</w:r></w:p>`);
  }
  appendCardParas(paras, redact, cards);
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:body>' +
    paras.join('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
    '</w:body></w:document>';

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '</Types>';

  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>';

  const docRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';

  return makeZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf-8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf-8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf-8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(docRels, 'utf-8') },
  ]);
}

/** 生成干净、可打印的 HTML（含内联 CSS），供隐藏窗口 printToPDF 使用；cards 追加讲解卡片小节 */
function renderSessionHtml(
  session: Session,
  redact: (t: string) => string,
  cards?: ExportCard[],
): string {
  const rows = session.messages
    .map((m) => {
      const role = m.role === 'user' ? '用户' : '助手';
      const content = escapeHtml(redact(m.content));
      return `<div class="msg"><div class="role">${role}</div><div class="content">${content}</div></div>`;
    })
    .join('\n');
  // 卡片文本先脱敏再转义：与消息正文同一条脱敏链路
  const escapeRedacted = (s: string) => escapeHtml(redact(s));
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(session.title)}</title>
<style>
  * { box-sizing: border-box; }
  /* 中文字体栈兜底：YaHei（Win）→ PingFang（Mac）→ Noto CJK（Linux），避免导出 PDF 出现方块/乱码 */
  body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif; margin: 24px; color: #1a1a1a; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .meta { color: #888; font-size: 12px; margin-bottom: 16px; }
  .msg { margin-bottom: 14px; padding-bottom: 10px; border-bottom: 1px solid #eee; }
  .role { font-weight: 600; margin-bottom: 4px; }
  .content { white-space: pre-wrap; word-break: break-word; font-size: 14px; line-height: 1.6; }
  .card { margin: 18px 0; padding: 12px 14px; border: 1px solid #e2e2e2; border-radius: 8px; page-break-inside: avoid; }
  .card-title { font-size: 15px; font-weight: 700; margin-bottom: 6px; }
  .card-step { font-size: 13px; line-height: 1.6; margin: 3px 0; white-space: pre-wrap; word-break: break-word; }
  .card-conclusion { margin-top: 6px; font-size: 13px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
</style>
</head>
<body>
  <h1>${escapeHtml(session.title)}</h1>
  <div class="meta">导出时间：${new Date().toLocaleString('zh-CN')}</div>
${rows}
${renderCardHtml(cards, escapeRedacted)}
</body>
</html>`;
}

/**
 * 讲解卡片 → HTML 小节（如 outline 等教学资产接入，可在此扩展）。
 * 注意：此处传入的 escape 必须已绑定 redact（脱敏优先，避免敏感原文进入 HTML）。
 */
function renderCardHtml(cards: ExportCard[] | undefined, escapeAndRedact: (s: string) => string): string {
  if (!cards || cards.length === 0) return '';
  return cards
    .map((card) => {
      const steps = card.steps
        .map((step) => {
          const line = cardStepText(step);
          return line ? `<div class="card-step">${escapeAndRedact(line)}</div>` : '';
        })
        .join('');
      const conclusion = card.conclusion.trim()
        ? `<div class="card-conclusion">${escapeAndRedact(`结论：${card.conclusion.trim()}`)}</div>`
        : '';
      return `<div class="card"><div class="card-title">讲解卡片《${escapeAndRedact(card.title)}》</div>${steps}${conclusion}</div>`;
    })
    .join('\n');
}

/**
 * 通过隐藏 BrowserWindow 渲染 HTML 后 printToPDF 生成 PDF。
 * Electron 44 的 printToPDF 返回 Buffer 或 Uint8Array，二者均兼容处理。
 */
async function buildPdf(
  session: Session,
  redact: (t: string) => string,
  cards?: ExportCard[],
): Promise<Buffer> {
  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 1000,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  let tmpFile = '';
  try {
    const html = renderSessionHtml(session, redact, cards);
    tmpFile = path.join(app.getPath('temp'), `aibar-export-${Date.now()}.html`);
    await fs.promises.writeFile(tmpFile, html, 'utf-8');
    await win.loadFile(tmpFile);
    const data = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    return buf;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`PDF 导出失败：${message}`);
  } finally {
    win.destroy();
    if (tmpFile) await fs.promises.unlink(tmpFile).catch(() => undefined);
  }
}

/* ============================================================ */
/* V1.9 读 ClassIsland 作息时间点（内部函数，不注册 IPC）          */
/* ============================================================ */

/**
 * 读 ClassIsland 的「作息时间点」（TimeLayout 里 `TimeType == 0` 的条目）。
 *
 * 这是**内部函数，不走 IPC**：渲染层不再需要这份数据，但主进程要靠它反推
 * 「距本节课下课还有几分钟」（许可协议的触发时刻）。
 *
 * 口径仍是「课表与时间的读取一律以 ClassIsland 为准」——这里不内置任何默认作息，
 * 读不到就返回空数组（上游按「不知道下课时间 → 不弹」处理）。
 *
 * @param store 设置源（取 classIslandDirPath；留空则由 explainClassIsland 自动探测）
 * @returns 今天的教学时间点（按开始时间排序，1 起编号）；读不到时为空数组
 */
function readTeachingTimePoints(store: StoreService): ScheduleTimePoint[] {
  try {
    const wanted: string = (store.getSettings().classIslandDirPath ?? '').trim();
    // 用 explain 而不是 detect：这里要的是「档案文件路径」，哪怕本周一节都没排上也照样能读到作息。
    const reading = explainClassIsland(wanted);
    const file: string | null = reading.profileFile ?? reading.profileFiles[0]?.file ?? null;
    if (!file) return [];
    const text: string = fs.readFileSync(file, 'utf8');
    const made = extractTeachingTimePoints(text);
    if (!made.ok || made.points.length === 0) return [];
    return made.points;
  } catch (err) {
    // 读不到作息只是「这一轮不知道几点下课」，不该在控制台刷成故障
    console.warn('[ipc] 读 ClassIsland 作息失败（本轮不弹许可协议）', errMessage(err));
    return [];
  }
}

/**
 * fix4：读官方 `TimeLayoutItem.TimeType === 1` 的课间区间（带与时间点同 TTL 的缓存）。
 *
 * 文档依据见 `classroom-state.ts` 顶部。过去解析档案时把课间条目整段丢弃，
 * phase 只能靠 `currentIndex > 0` 反推，于是「上课 / 课间」在不同窗口里各说各话。
 * 这份权威区间是 `resolveUnifiedPhase` 的第二优先级依据，优先级高于课表引擎的猜测。
 */
let breakIntervalCache: { key: string; at: number; breaks: OfficialBreakInterval[] } | null = null;
function readOfficialBreakIntervals(store: StoreService): OfficialBreakInterval[] {
  const wanted: string = (store.getSettings().classIslandDirPath ?? '').trim();
  const now: number = Date.now();
  if (
    breakIntervalCache &&
    breakIntervalCache.key === wanted &&
    now - breakIntervalCache.at < TIME_POINTS_TTL_MS
  ) {
    return breakIntervalCache.breaks;
  }
  let breaks: OfficialBreakInterval[] = [];
  try {
    const reading = explainClassIsland(wanted);
    const file: string | null = reading.profileFile ?? reading.profileFiles[0]?.file ?? null;
    if (file) breaks = extractTeachingTimePoints(fs.readFileSync(file, 'utf8')).breakIntervals;
  } catch (err) {
    console.warn('[ipc][fix4] 读官方课间区间失败（回落到课表相位）', errMessage(err));
  }
  breakIntervalCache = { key: wanted, at: now, breaks };
  return breaks;
}

/* ============================================================ */
/* V1.11 快捷键注册 + 结果广播（决策 #49）                        */
/* ============================================================ */

/** 四条快捷键 → 各自的窗口命令（与 buildAppMenu 里的菜单项同源） */
const SHORTCUT_COMMANDS: ReadonlyArray<readonly [keyof ShortcutsStatus, WindowCommand]> = [
  ['live', { cmd: 'show-live' }],
  ['screenshot', { cmd: 'start-screenshot' }],
  ['quickAsk', { cmd: 'show-minibar' }],
  ['command', { cmd: 'toggle-command-palette' }],
];

/**
 * 重绑全局快捷键，并把**注册结果**广播给渲染层（决策 #49 的主进程侧）。
 *
 * 为什么必须广播：注册失败（被其它软件占用 / 加速键格式无效）此前只在主进程 console 里留一行
 * warn，老师看到的却是「按了没反应」。设置页的红字提示要的是真实结果，所以每次重绑完
 * 就把 `ShortcutsStatus` 推一次——`false` 的那一项由设置页标红，提示老师自己换一个组合。
 *
 * 留空（「未设置」）的快捷键**不算失败**：那是老师主动关掉的功能，标红是假报警。
 *
 * @param deps IPC 依赖（用 store 读加速键、用 windows 广播）
 * @returns 注册结果（true = 成功）
 */
export function syncShortcuts(deps: IpcDeps): ShortcutsStatus {
  const status: ShortcutsStatus = { live: true, screenshot: true, quickAsk: true, command: true };
  const settings: Settings = deps.store.getSettings();
  try {
    globalShortcut.unregisterAll();
  } catch (err) {
    console.warn('[ipc] 清空全局快捷键失败（继续逐个注册）', errMessage(err));
  }
  for (const [key, cmd] of SHORTCUT_COMMANDS) {
    const raw: unknown = settings.shortcuts ? settings.shortcuts[key] : undefined;
    const accel: string = typeof raw === 'string' ? raw.trim() : '';
    if (!accel) continue; // 留空 = 老师主动不启用，不算冲突
    let ok = false;
    try {
      ok = globalShortcut.register(accel, () => {
        void handleWindowCommand(cmd, deps);
      });
    } catch (err) {
      console.warn(`[ipc] 快捷键 ${accel} 注册异常`, errMessage(err));
    }
    status[key] = ok;
    if (!ok) {
      console.warn(`[ipc] 快捷键 ${accel} 注册失败（可能被其他应用占用或格式无效）`);
    }
  }
  /**
   * N03：球的**固定唤回键** Ctrl+Alt+B（点「隐藏」把球藏起来之后要有路回来）。
   *
   * 为什么写死而不做成可配置：可配置快捷键是四位的数组契约（ShortcutsStatus/ settings.shortcuts），
   * 加第五位会牵动设置页、状态广播与旧配置合并；而唤回键**必须永远可用**——
   * 一旦用户把它改成一个被占用的组合，球就再也找不回来了。固定键 + 托盘菜单双通道更安全。
   *
   * 为什么注册在这里而不是 main.ts：本函数开头会 `globalShortcut.unregisterAll()`，
   * 放在别处的话，用户只要改任意一个快捷键，这个唤回键就被顺手清掉了。
   */
  try {
    const okBall = globalShortcut.register('Control+Alt+B', () => {
      void handleWindowCommand({ cmd: 'show-ball' }, deps);
    });
    if (!okBall) console.warn('[ipc] 唤回键 Ctrl+Alt+B 注册失败（被占用），请用托盘菜单「显示悬浮球」');
  } catch (err) {
    console.warn('[ipc] 唤回键 Ctrl+Alt+B 注册异常', errMessage(err));
  }
  try {
    deps.windows.broadcast(IPC.SHORTCUTS_STATUS, status);
  } catch (err) {
    console.warn('[ipc] 快捷键状态广播失败（忽略）', errMessage(err));
  }
  return status;
}

export function registerIpc(deps: IpcDeps): void {
  const {
    store,
    windows,
    screenshot,
    ai: aiService,
    detector,
    classisland,
    activeMode,
    schedule,
  } = deps;

  /* ============================================================ */
  /* V1.10 本节课许可协议：接线（判定逻辑见 ./lesson-consent.ts）    */
  /* ============================================================ */

  /**
   * 许可闸门实例。
   *
   * 这里**只注入副作用**，一条产品口径都不写在这里：
   * - readSettings / readMemory：每次判定都现读，老师刚在设置里关掉主动模式、或刚跨天，都能立刻反映；
   * - writeMemory：写 app-state（跨重启保留「今天问过哪几科」）；
   * - show / hide：许可窗（隐藏不销毁，下次复用）；
   * - onGranted：老师点了「允许」→ 重算主动模式，本节立刻生效。
   *
   * 「当前节次」优先由 `readLessonTiming()` 从 ClassIsland 作息反推（evaluate 里显式传入）；
   * 读不到作息时才回落到这里的 `schedule.currentIndex`（0 = 未知，弹窗据此不显示「第 N 节」）。
   */
  const consentGate = new LessonConsentGate({
    readSettings: () => store.getSettings(),
    readMemory: () => store.getLessonConsent(),
    writeMemory: (memory) => {
      void store.saveLessonConsent(memory);
    },
    show: (request) => windows.showConsent(request),
    hide: () => windows.hideConsent(),
    onGranted: () => activeMode.refresh(),
    readLessonIndex: () => schedule?.getState().currentIndex ?? 0,
    log: (message) => console.log('[lesson-consent]', message),
  });

  // 许可具有最高交互优先级：其他功能窗有焦点也立即弹出，不能无限排队。
  // WindowManager 的原生模态与输入锁负责在答复前禁止其他 AiBAR 窗口操作。
  consentGate.setBusyReader(null);

  /**
   * 主动模式的「本节许可」读值器：问过但没确认 → 本节不启用（见 active-mode.ts）。
   * 默认 null（= 旧行为），所以这一行是唯一的接线点，摘掉即完全回退。
   */
  activeMode.setLessonConsentReader((subject) => consentGate.getVerdict(subject));

  /** 时间点缓存：作息一天不变，没必要每 30s 读一次 ClassIsland 档案 */
  let timePointCache: { key: string; at: number; points: ScheduleTimePoint[] } | null = null;

  /**
   * 读「现在是第几节 + 距下课还有几分钟」，时间全部来自 ClassIsland 的作息时间点。
   *
   * 读不到（没装 / 没录档案 / 档案里没有上课时段）→ `minutesToClassEnd: null`，
   * 闸门据此判 `no-class-end` 不弹：**绝不**用固定作息兜底，猜出来的下课时间会跟铃声对不上。
   */
  const readLessonTiming = (): ClassEndInfo => {
    const dir: string = (store.getSettings().classIslandDirPath ?? '').trim();
    const now: number = Date.now();
    if (
      !timePointCache ||
      timePointCache.key !== dir ||
      now - timePointCache.at > TIME_POINTS_TTL_MS
    ) {
      timePointCache = { key: dir, at: now, points: readTeachingTimePoints(store) };
    }
    return resolveClassEnd(timePointCache.points, new Date(now));
  };

  /**
   * N09 / fix3：读「距下一节开始还有几分钟 + 下一节科目」。
   *
   * fix3 关键修复（用户：「课表读取成功但是显示没有找到、课前没有弹出协议」）：
   * 原实现**只**走 `readTeachingTimePoints`（从 ClassIsland 档案抽作息时间点），
   * 与「一键导入课表」写入的 `settings.schedule.lessons` 是两条互不相干的路径。
   * 档案抽不出时间点时 `minutesToClassStart` 恒为 null，课前分支整段跳过，
   * 于是「今日课表明明有课」却永远不弹协议。
   *
   * 现在改为**课表优先、档案兜底**：课表是老师导入后真正在用的数据（且带科目），
   * 只有课表没启用 / 今天没有下一节时，才回落到 ClassIsland 档案作息。
   */
  const readLessonStart = (): {
    minutesToClassStart: number | null;
    lessonIndex: number;
    subject: SubjectKey | null;
    /**
     * 课表是否**明确给出了「下一节」**。
     * true 且 subject=null 的含义是「下一节不是九门主科」，不是「科目读不到」——
     * 这两件事在课前许可上完全相反，绝不能混成一种。
     */
    scheduleHasNext: boolean;
  } => {
    const nowDate = new Date();
    // ① 课表优先：一键导入成功后这里必定有值，且能给出「下一节什么科目」
    const fromSchedule = deriveNextLessonFromState(schedule?.getState(), nowDate);
    if (fromSchedule.minutesToClassStart !== null) {
      return { ...fromSchedule, scheduleHasNext: true };
    }

    // ② 课表没数据 → 再走 ClassIsland 档案作息时间点（与 readLessonTiming 共享缓存）
    const now: number = nowDate.getTime();
    const dir: string = (store.getSettings().classIslandDirPath ?? '').trim();
    if (!timePointCache || timePointCache.key !== dir || now - timePointCache.at > TIME_POINTS_TTL_MS) {
      timePointCache = { key: dir, at: now, points: readTeachingTimePoints(store) };
    }
    const fromArchive = resolveClassStart(timePointCache.points, nowDate);
    // 档案只给「第几节几点」，科目仍回落到课表（可能同为 null，此时课前分支如实不弹）
    return {
      minutesToClassStart: fromArchive.minutesToClassStart,
      lessonIndex: fromArchive.lessonIndex,
      subject: fromSchedule.subject,
      scheduleHasNext: false,
    };
  };

  /** 「课前提醒已关闭」只记一次日志，别让 30s 的 tick 把控制台刷爆 */
  let preEnabledLogged = false;

  /**
   * 按 ClassIsland 当前状态 + 「距上课/距下课几分钟」判定一次「该不该弹」。
   *
   * 触发时机三条：ClassIsland 状态变化、设置变更后补判一次（老师可能课中才打开主动模式）、
   * 以及**每 30s 的周期复查**——新口径是时间驱动的（下课前 2 分钟才弹），
   * 光靠事件会漏掉「时间走到了但状态没变」的那一次。
   *
   * 重复调用不会重复弹：闸门按「日期 + 节次」指纹去重（已在等答复 / 今天问过 / 本节已拒绝 / 迟到进入
   * 都会直接返回不弹），所以事件触发与定时触发叠加是安全的。
   */
  const evaluateConsent = (): void => {
    try {
      const status: ClassIslandStatus = classisland.getStatus();
      const timing: ClassEndInfo = readLessonTiming();
      const pre = store.getSettings().preclassConsent;
      /**
       * fix4：上下课相位的**单一真源**。
       * 便携版 `status.phase` 恒为 disconnected，过去它却被许可链路直接采用，
       * 而界面读课表相位、主动模式读 effectivePhase —— 三处口径打架就是「上下课逻辑混乱」。
       * 现在统一走 resolveUnifiedPhase：官方课间区间 > 非 disconnected 的 ClassIsland > 课表引擎。
       */
      const unified: UnifiedPhase = resolveUnifiedPhase({
        classIslandPhase: status.phase,
        schedulePhase: schedule?.getState().phase ?? null,
        inOfficialBreak: isNowInOfficialBreak(readOfficialBreakIntervals(store), new Date()),
      });
      const conn = classroomConnectionLabel({
        programRunning: status.presence === true,
        scheduleLoaded:
          (schedule?.getState().today?.length ?? 0) > 0 || readTeachingTimePoints(store).length > 0,
      });
      if (conn.title !== lastClassroomLabel) {
        lastClassroomLabel = conn.title;
        console.info(
          `[ipc][fix4] 课堂状态：${conn.title}；相位=${unified.phase}（依据 ${unified.source}）`,
        );
      }
      /**
       * N09：课前口径。
       *
       * 关键点（用户反复强调的三条）：
       * 1. **不看有没有检测到 PPT** —— 这里只读课表时间点，与 detector 完全无关；
       * 2. **全局 pptAuthorized 不豁免** —— 预授权只回答"能不能尝试改写"，不回答"要不要问"；
       * 3. 关掉「课前提醒」就真的不弹，并留一条日志（可追溯）。
       */
      const preEnabled = pre?.enabled !== false;
      const leadSeconds = typeof pre?.leadSeconds === 'number' ? pre.leadSeconds : 120;
      const startInfo = preEnabled
        ? readLessonStart()
        : { minutesToClassStart: null, lessonIndex: 0, subject: null, scheduleHasNext: false };
      /**
       * fix4b：科目数据源不能反手绕过「只主课弹」这道闸。
       *
       * fix3 用「课表下一节科目」兜底 `status.subject`，修好了「课表读到了却不弹」。
       * 但原来的 `startInfo.subject ?? status.subject` 有个漏洞：课表**明确说下一节是自习/
       * 班会**（subject=null）时，它会拿 `status.subject` 顶上——而 ClassIsland 在课前
       * 往往还停在上一节，那个值恰好是数学、物理这类主科。结果就是「下一节非主课，
       * 却因为上一节是主科弹了协议」，等于绕过了 `isPrimarySubject`。
       *
       * 现在按「课表有没有真的给出下一节」分两种：
       *  - 课表给出了 → 只认课表的 subject，null 就是 null，如实不弹；
       *  - 课表没数据、只靠档案作息时间点推算 → 档案本身不带科目，才允许用当前科目兜底。
       *
       * 宁可漏弹一次，也不能对自习课弹「我会看你的屏幕」——与 `isPrimarySubject`
       * 注释里的既有口径一致。卡在哪一项由托盘「主动模式诊断 → 课前协议自查」可见。
       */
      const scheduleKnowsNext = preEnabled && startInfo.scheduleHasNext === true;
      const askSubject = scheduleKnowsNext
        ? startInfo.subject
        : (startInfo.subject ?? status.subject);
      /**
       * Valpha-fix7：老师要求在设置里能控制「点拒绝后，下一节是否继续弹」。
       * 透传给闸门（`askAgainAfterDecline`）；缺省 false = 历史口径一字未改。
       */
      const askAgainAfterDecline = pre?.askAgainNextLesson === true;
      consentGate.evaluate({
        // fix4：许可判定与界面、主动模式读同一份相位，不再各用各的
        phase: unified.phase,
        subject: askSubject,
        minutesToClassEnd: timing.minutesToClassEnd,
        // 课前分支：只有开着课前提醒时才把这三个字段传下去（不传 = 完全走旧口径）
        ...(preEnabled
          ? {
              minutesToClassStart: startInfo.minutesToClassStart,
              leadMinutes: Math.max(1, Math.round(leadSeconds / 60)),
              allowPreclass: true,
            }
          : {}),
        // 节次以 ClassIsland 作息为准；读不到作息时退到课表引擎的 currentIndex
        lessonIndex:
          startInfo.lessonIndex > 0
            ? startInfo.lessonIndex
            : timing.lessonIndex > 0
              ? timing.lessonIndex
              : (schedule?.getState().currentIndex ?? 0),
        // Valpha-fix7：拒绝后下一节是否继续弹
        askAgainAfterDecline,
      });
      if (!preEnabled) {
        // 只在第一次判定时写一条，避免 30s 刷一次
        if (!preEnabledLogged) {
          preEnabledLogged = true;
          console.info('[ipc] 课前提醒已被老师关闭，不弹预授权窗');
        }
      }
      // N10：把本轮的真实许可结论记下来给诊断面板（第 8 行）
      try {
        const v = consentGate.getVerdict(isPrimarySubject(status.subject) ? status.subject : null);
        lastConsentVerdict = v === 'granted' ? 'rewrite' : v === 'denied' ? 'readonly' : 'none';
      } catch {
        lastConsentVerdict = 'none';
      }
    } catch (err) {
      // 许可链路任何异常都不能影响主进程其它功能（最坏退化成「这节课不弹」= 不启用主动模式）
      console.error('[ipc] 本节课许可协议判定失败（忽略）', errMessage(err));
    }
  };
  // 进程级订阅：随主进程退出释放（classisland.stop() 之后不再有事件）
  classisland.on('change', evaluateConsent);
  // 时间驱动的周期复查（新口径）：unref 掉，别让这个探针把进程挂住
  const consentTick: NodeJS.Timeout = setInterval(evaluateConsent, CONSENT_TICK_MS);
  if (typeof consentTick.unref === 'function') consentTick.unref();

  /**
   * fix20 / F：点球判据诊断带。
   *
   * 只读同一份运行时真值（sampleNow + activeMode.getState + ballTapTarget），
   * 与「点球那一刻」用的是完全相同的一套判定，绝不另算一套导致诊断带撒谎。
   * 开关默认关闭 → 回调第一行就 return，平时零采样、零广播、不打扰课堂。
   */
  const ballDiagTick: NodeJS.Timeout = setInterval(() => {
    if (deps.store.getSettings().ballDiagStrip !== true) return;
    void (async () => {
      try {
        const det = await deps.detector.sampleNow();
        const s = deps.store.getSettings();
        const am = deps.activeMode.getState();
        const debugOn = s.debugMode?.enabled === true;
        const allowed = am.subject ? resolveSubjectTriggers(s, am.subject) : [];
        const programDetected = programDetectedForTap({
          det,
          allowed,
          debugMode: debugOn,
          debugIncludeWhiteboard: s.debugMode?.includeWhiteboard === true,
          detectBoardEnabled: s.detectBoardEnabled === true,
        });
        const inClass = am.phase === 'on-class';
        const target = ballTapTarget({
          activeModeOn: s.activeMode === true,
          debugMode: debugOn,
          inClass,
          programDetected,
        });
        const payload: BallDiagPayload = {
          slideshow: det.slideshow === true,
          inClass,
          probeOk: typeof det.probeOk === 'boolean' ? det.probeOk : null,
          programDetected,
          activeModeOn: s.activeMode === true,
          debugMode: debugOn,
          target,
          at: Date.now(),
        };
        windows.broadcast(IPC.BALL_DIAG, payload);
      } catch {
        // 诊断带读不到就算了，绝不因为一次采样失败影响任何主流程
      }
    })();
  }, 2_000);
  if (typeof ballDiagTick.unref === 'function') ballDiagTick.unref();

  // —— 快捷键：启动路径上**唯一**一次注册 + 结果广播（决策 #49）——
  // 用 setImmediate 落到本轮启动之后：此时 store 已完成 init、settings 已是盘上的真值。
  // main.ts 那份重复的 registerShortcuts 已删除，所以「unregisterAll → 注册四条 → 广播」
  // 在整个启动流程里只发生这一次，广播出去的 status 就是最终生效的结果。
  setImmediate(() => {
    try {
      syncShortcuts(deps);
    } catch (err) {
      console.warn('[ipc] 启动快捷键注册失败（忽略）', errMessage(err));
    }
  });

  // —— settings ——
  ipcMain.handle(IPC.SETTINGS_GET, () => store.getSettings());
  /**
   * N06：隐藏球规则服务。
   *
   * 依赖全部走现有的只读口：窗口快照借 detector 的探针（不另起子进程），
   * 上课状态借 activeMode（它已经把课表/兼容模式算好了）。
   */
  const hideRules = new HideRuleService({
    readSettings: () => {
      const s = store.getSettings();
      return { hideRules: { duringClass: s.hideRules?.duringClass === true, programs: s.hideRules?.programs ?? [] } };
    },
    inClass: () => activeMode.getState().phase === 'on-class',
    windows: () => (typeof detector.getWindows === 'function' ? detector.getWindows() : null),
    hideBall: () => windows.hideBall(),
    showBall: () => windows.showBall(),
    log: (m) => console.info(m),
  });
  /**
   * 有程序名单时探针必须常驻（名单里可能是 notepad，跟 PPT 毫无关系）。
   * 这里在启动和每次设置变更时同步一次开关，避免「加了规则却永远不命中」。
   *
   * 防御：`setProbeAlwaysOn` 是本轮新加的能力，测试替身/老实现可能没有——
   * 一个可选能力缺失不该让整个 IPC 注册流程抛错（那会让应用启动即挂）。
   */
  const syncProbeNeed = (): void => {
    const programs = store.getSettings().hideRules?.programs ?? [];
    if (typeof detector.setProbeAlwaysOn === 'function') detector.setProbeAlwaysOn(programs.length > 0);
  };
  syncProbeNeed();
  hideRules.start();

  /**
   * N06：设置页「立即测试」的真实接线。
   *
   * 上一轮 `HideRuleService.probeNow()` 是全仓零引用（产物里也只有定义），
   * 设置页只能做输入格式的表面校验，还明说读不到当前窗口——典型的
   * 「控件看得见、点了没反应」。这里把那一层补上：现读设置 + 现读上课状态 +
   * 现读窗口快照，交回 hide / rule / detail 和四个诊断字段。
   *
   * 两条纪律：
   * 1. **只读不改球**：probeNow() 不碰 hideBall/showBall，测试按钮不该把球变没；
   * 2. **不可判定就如实说**：探针没出帧时 windowsAvailable=false，UI 不得
   *    把它显示成「未命中」。
   */
  ipcMain.handle(IPC.HIDE_RULES_PROBE, (): HideRuleProbeResult => {
    const s = store.getSettings();
    const snap = typeof detector.getWindows === 'function' ? detector.getWindows() : null;
    const decision = hideRules.probeNow();
    return {
      hide: decision.hide,
      rule: decision.rule,
      detail: decision.detail,
      programCount: s.hideRules?.programs?.length ?? 0,
      inClass: activeMode.getState().phase === 'on-class',
      windowsAvailable: snap !== null,
      windowCount: snap?.windows?.length ?? 0,
    };
  });

  /**
   * N11：设置页「课件」→「打开回执文件夹」。
   * 目录不存在也先建出来：老师第一次改写前点这个按钮，不该看到资源管理器报错，
   * 更不该以为「回执功能坏了」。返回真实路径，设置页会把它显示出来。
   */
  ipcMain.handle(IPC.RECEIPT_LOG_OPEN, async (): Promise<string> => {
    const dir = receiptLogDir(app.getPath('documents'));
    await fs.promises.mkdir(dir, { recursive: true });
    const err = await shell.openPath(dir);
    if (err) console.warn('[ipc][N11] 打开回执目录失败', err);
    return dir;
  });

  /**
   * Valpha-fix5：实验台首帧拉当前规格。
   * 窗口是懒创建的，主进程 showLab 那次推送可能早于渲染层订阅；拉一次是最终兜底。
   * 即使实验室窗口从未被打开过，也现场造一个本地确定性规格，绝不返回 null 让页面白屏。
   */
  ipcMain.handle(IPC.LAB_GET_SPEC, (): LabSession => {
    const existing = labSession ?? windows.currentLabSpec();
    if (existing) return existing;
    const fresh = localLabSession(deps);
    labSession = fresh;
    return fresh;
  });

  /** Valpha-fix6：老师在实验台里主动点「让 AI 读题生成实验」，才截屏 + 调模型（与点球的自动生成共用 runAiScene） */
  ipcMain.handle(IPC.LAB_AI_PICK, async (): Promise<{ ok: boolean; message: string }> => {
    // fix16：「重新读题」也开新代，同样能被 × 中止，且不叠加在自动生成之上
    // Vbeta-fix3：清掉「生成中等待」标记，避免上一代的 .then 再弹一次主窗口
    labGeneratingPending = false;
    const { gen, signal } = beginLabGeneration();
    return runAiScene(deps, gen, signal);
  });

  /** Vbeta/fix19 云端：账号密码登录 / 后台只读配置 / 登录态 / 用量快照 / 登出（令牌只存在主进程 settings.cloud.token） */
  ipcMain.handle(IPC.CLOUD_LOGIN, (_e, args: { username: string; password: string }): Promise<CloudLoginResult> =>
    deps.ai.cloudLogin(args ?? { username: '', password: '' }),
  );
  ipcMain.handle(IPC.CLOUD_REGISTER, (
    _e,
    args: { username: string; password: string; displayName?: string },
  ): Promise<CloudLoginResult> =>
    deps.ai.cloudRegister(args ?? { username: '', password: '' }),
  );
  ipcMain.handle(IPC.CLOUD_CONFIG, (): Promise<CloudRuntimeConfig | null> => deps.ai.cloudConfig());
  ipcMain.handle(IPC.CLOUD_STATUS, (): Promise<CloudAccountInfo> => deps.ai.cloudStatus());
  /** fix19：只读用量快照，主进程带令牌请求，渲染层拿不到 JWT，也不落盘 */
  ipcMain.handle(IPC.CLOUD_USAGE, (): Promise<CloudUsage | null> => deps.ai.cloudUsage());
  /** fix20：跨设备同步（主进程组装载荷）与选通遥测，令牌同样不出主进程 */
  ipcMain.handle(
    IPC.CLOUD_SYNC,
    (_e, args: { action?: string; payload?: unknown }): Promise<CloudSyncResult> =>
      deps.ai.cloudSync(args?.action === 'pull' ? 'pull' : 'push', args?.payload),
  );
  ipcMain.handle(
    IPC.CLOUD_REPORT,
    (_e, payload: CloudReportPayload): Promise<{ ok: boolean }> => deps.ai.cloudReport(payload),
  );
  /** fix23：撤回社区贡献。匿名 ID 只在主进程生成/保存，渲染层只拿到删除条数 */
  ipcMain.handle(
    IPC.CLOUD_COMMUNITY_WITHDRAW,
    (): Promise<number> => deps.ai.communityWithdraw(),
  );
  /** fix20 / B：云端场景库列表（只读摘要，令牌不出主进程） */
  ipcMain.handle(IPC.CLOUD_SCENES, (): Promise<CloudSceneList> => deps.ai.cloudScenes());
  /** fix21 / 校本知识库：我的资料列表（只读摘要，令牌不出主进程） */
  ipcMain.handle(IPC.CLOUD_KNOWLEDGE, (): Promise<CloudKnowledgeList> => deps.ai.cloudKnowledge());
  /**
   * fix21 / D：下载更新包。
   *
   * 三条边界（与 updater.ts 一致）：
   * ① **不静默安装** —— 只下载到「下载/AiBAR-更新」，然后提示老师自己双击；
   * ② **必须校验 sha256** —— 对不上就删掉，绝不把来路不明的 exe 留在电脑上；
   * ③ 进度通过 IPC.UPDATE_PROGRESS 广播给所有窗口。
   */
  ipcMain.handle(
    IPC.UPDATE_DOWNLOAD,
    async (_e, manifest: UpdateManifest): Promise<{ ok: boolean; path?: string; message: string }> => {
      const token = deps.store.getSettings().cloud?.token?.trim() ?? '';
      const baseUrl = deps.store.getSettings().cloud?.baseUrl?.trim() || undefined;
      const onProgress = (p: UpdateProgress): void => {
        windows.broadcast(IPC.UPDATE_PROGRESS, p);
      };
      try {
        return await downloadUpdate(manifest, onProgress, baseUrl || (token ? undefined : undefined));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err ?? '下载失败');
        onProgress({ state: 'error', received: 0, total: 0, percent: 0, error: 'unknown', message });
        return { ok: false, message };
      }
    },
  );
  /**
   * fix20 / B：把云库里的一个场景载入实验台。
   *
   * 渲染层只传 id；主进程去云端取正文 → 本地跑一遍富校验（与「AI 按题生成」同一套
   * validateLabSceneSpec，不另写一套判断）→ 组装 LabSession → 打开实验台。
   * 校验不过就如实报错，绝不把一份坏场景塞进窗口里白屏。
   */
  ipcMain.handle(IPC.LAB_OPEN_SCENE, async (_e, id: number): Promise<{ ok: boolean; message: string }> => {
    const sceneId = Number(id);
    if (!Number.isFinite(sceneId) || sceneId <= 0) {
      return { ok: false, message: '场景编号不对' };
    }
    const raw = await deps.ai.cloudSceneBody(sceneId);
    if (!raw || typeof raw !== 'object') {
      return { ok: false, message: '这个场景取不到了（可能已被删除，或云端没登录）' };
    }
    const checked = validateLabSceneSpec(raw);
    if (!checked.ok) return { ok: false, message: `这个场景存的是坏的：${checked.reason}` };
    const spec = checked.spec;
    const params: Record<string, number> = {};
    for (const p of spec.params) params[p.key] = p.def;
    const subject = deps.activeMode.getState().subject;
    const next: LabSession = {
      version: 1,
      experiment: 'ai',
      params,
      source: 'ai',
      note: `从云端场景库载入「${spec.title}」：${spec.brief}`,
      subject: subject ?? (spec.subject as SubjectKey | null),
      ts: Date.now(),
      scene: spec,
    };
    labSession = next;
    deps.windows.showLab(next);
    return { ok: true, message: `已载入「${spec.title}」` };
  });
  ipcMain.handle(IPC.CLOUD_LOGOUT, (): Promise<void> => deps.ai.cloudLogout());

  ipcMain.handle(IPC.SETTINGS_SET, async (_e, patch: Record<string, unknown>) => {
    const next = await store.updateSettings(patch as never);
    windows.broadcast(IPC.SETTINGS_CHANGED, next);
    deps.afterSettings?.(next);
    // N06：规则变了立刻生效（不等下一次 1s 轮询），并把探针常驻开关同步过去
    try {
      syncProbeNeed();
      hideRules.refresh();
    } catch (err) {
      console.warn('[ipc] 同步隐藏规则失败（忽略）', errMessage(err));
    }
    // V1.10：老师可能刚在设置里打开主动模式（或改了当前科目的触发方式）——
    // 课中改设置必须立刻按当前 phase 补判一次，否则要等到下一次 ClassIsland 状态变化才弹。
    // 这里不会导致「设置一打开就弹」：已问过同一科时闸门返回 asked-today，直接不弹；
    // 没到下课前 2 分钟时返回 too-early，同样不弹。
    evaluateConsent();
    /**
     * V1.0.0-alpha 审查查出的回潮：这里原先又调了一次 `syncShortcuts(deps)`。
     *
     * 上面的 `deps.afterSettings?.(next)` 已经调过它（`main.ts` 的 afterSettings 末尾），
     * 而 `main.ts` 的注释还专门写明「启动路径上只注册这一次…注册路径只剩一处」——
     * 结果每敲一个字符（设置页的 TextField / 滑块每档）都会 `unregisterAll` 两遍、
     * `globalShortcut.register` 八次、广播两次 SHORTCUTS_STATUS。
     * 后果：老师在设置里打字时按 Alt+Space / Alt+S **无响应**（快捷键在那几毫秒里被注销），
     * 这是真实可见的，不是理论问题。删掉这一份，注册路径回到一处。
     */
    return next;
  });

  // —— sessions ——
  ipcMain.handle(IPC.SESSIONS_LIST, () => store.listSessions());
  ipcMain.handle(IPC.SESSION_GET, (_e, id: string) => store.getSession(id));
  ipcMain.handle(IPC.SESSION_CREATE, async (_e, title?: string) => {
    const s = guardedCreateSession(store, title);
    windows.broadcast(IPC.SESSIONS_CHANGED, store.listSessions());
    return s;
  });
  ipcMain.handle(IPC.SESSION_RENAME, async (_e, id: string, title: string) => {
    const s = store.renameSession(id, title);
    windows.broadcast(IPC.SESSIONS_CHANGED, store.listSessions());
    return s;
  });
  ipcMain.handle(IPC.SESSION_REMOVE, (_e, id: string) => {
    store.removeSession(id);
    windows.broadcast(IPC.SESSIONS_CHANGED, store.listSessions());
  });
  ipcMain.handle(IPC.SESSION_RESTORE, (_e, id: string) => {
    const s = store.restoreSession(id);
    windows.broadcast(IPC.SESSIONS_CHANGED, store.listSessions());
    return s;
  });
  ipcMain.handle(IPC.SESSION_SET_ACTIVE, (_e, id: string) => store.setActiveSession(id));
  // 会话导出：md 复用既有 store 实现；pdf / docx 在主进程构建字节后弹窗落盘。
  // 【导出契约】三条分支统一返回「落盘后的绝对路径」；用户取消保存对话框时返回 null。
  // 修复前 pdf / docx 分支落盘后漏了 return，返回值被抹成 undefined——
  // preload 的类型断言也跟着写成了 Promise<void>，调用方永远拿不到「文件存到哪了」。
  ipcMain.handle(
    IPC.SESSION_EXPORT,
    async (_e, id: string, format: SessionExportFormat = 'md', cards?: ExportCard[]) => {
      if (format !== 'md' && format !== 'pdf' && format !== 'docx') {
        throw new Error(`不支持的导出格式：${String(format)}`);
      }
      const list = Array.isArray(cards) ? cards : undefined;
      // md：沿用 store.exportSessionMd（含 dialog + 落盘 + 脱敏），保持既有行为
      if (format === 'md') {
        return store.exportSessionMd(id, list);
      }
      const session = store.getSession(id);
      // 会话不存在 → 与 md 分支一致地返回 null（没有文件被写出）
      if (!session) return null;
      const redact = (t: string) => store.redact(t);
      let bytes: Buffer;
      let ext: string;
      let filterName: string;
      if (format === 'docx') {
        bytes = buildDocx(session, redact, list);
        ext = 'docx';
        filterName = 'Word 文档';
      } else {
        bytes = await buildPdf(session, redact, list);
        ext = 'pdf';
        filterName = 'PDF 文档';
      }
      const { filePath } = await dialog.showSaveDialog({
        title: '导出会话',
        defaultPath: `${session.title}.${ext}`,
        filters: [{ name: filterName, extensions: [ext] }],
      });
      // 用户取消保存对话框 → 没有文件被写出，返回 null（不是 undefined）
      if (!filePath) return null;
      fs.writeFileSync(filePath, bytes);
      // 返回落盘路径：调用方据此告诉用户「存到哪了」
      return filePath;
    },
  );
  // F5 全文搜索：标题 + 消息正文
  ipcMain.handle(IPC.SESSIONS_SEARCH, (_e, q: string) => store.searchSessions(q));

  // —— messages ——
  ipcMain.handle(IPC.MESSAGE_APPEND, async (_e, sessionId: string, msg: unknown) => {
    const m = store.appendMessage(sessionId, msg as Omit<Message, 'id' | 'createdAt'>);
    windows.broadcast(IPC.SESSIONS_CHANGED, store.listSessions());
    windows.setBallStatus('pulse');
    return m;
  });
  ipcMain.handle(IPC.MESSAGE_UPDATE, (_e, sessionId: string, msgId: string, patch: unknown) => {
    store.updateMessage(sessionId, msgId, patch as Partial<Message>);
  });

  // —— attachments ——
  ipcMain.handle(IPC.ATTACHMENT_SAVE, (_e, name: string, size: number, bytes: ArrayBuffer) =>
    store.saveAttachment(name, size, bytes),
  );
  ipcMain.handle(IPC.ATTACHMENT_DATA_URL, (_e, p: string) => store.readFileDataUrl(p));

  // —— capture ——
  ipcMain.handle(IPC.CAPTURE_SCREENSHOT, async (_e, displayId: number, rect: unknown) => {
    const att = await screenshot.capture(displayId, rect as Rect | null);
    windows.cancelScreenshot();
    windows.showLive();
    windows.broadcast(IPC.SHOT_READY, att);
    return att;
  });

  // —— app ——
  ipcMain.handle(IPC.APP_FOREGROUND_APP, () => windows.getForegroundApp());
  ipcMain.handle(IPC.APP_QUIT, () => handleWindowCommand({ cmd: 'quit' }, deps));
  ipcMain.handle(IPC.APP_MINIMIZE_TO_TRAY, () => windows.hideAll());
  // 整屏引用截图：复用 ScreenshotService 捕获主屏全屏 → 落盘 PNG → 返回绝对路径；
  // 捕获失败（如无屏幕源、受保护黑屏）时返回 null，绝不向渲染层抛错。
  ipcMain.handle(IPC.APP_QUOTE_SCREEN, async () => {
    try {
      const display = screen.getPrimaryDisplay();
      const att = await screenshot.capture(display.id, null);
      // 必须广播 SHOT_READY：composer 是靠 session-store 订阅这个事件把附件挂上去的
      // （session-store.ts: `window.aibar.window.on(IPC.SHOT_READY, (att) => addAttachment(att))`）。
      // 只 return 路径的话，调用方拿到的是一条没人消费的字符串 —— 用户视角就是「点了没反应」。
      windows.broadcast(IPC.SHOT_READY, att);
      return att.path;
    } catch (err) {
      console.error('[ipc] APP_QUOTE_SCREEN 捕获失败，返回 null', err);
      return null;
    }
  });
  // 数据备份 / 迁移（V1.6：手动备份同样广播 BACKUP_STATUS，auto=false，设置页据此给反馈）
  ipcMain.handle(IPC.APP_EXPORT_BACKUP, async () => {
    emitBackupStatus(windows, { phase: 'running', ts: Date.now(), auto: false });
    const { filePath } = await dialog.showSaveDialog({
      title: '导出备份',
      // 文件名用**本地时区**日期：原来用 toISOString().slice(0,10) 是 UTC，
      // 在 UTC+8 的 00:00–08:00 之间导出会得到「昨天」的文件名，按日期回溯备份时错位一天。
      // dayKey() 是本地时区的 YYYY-MM-DD（与课表链路同一套口径）。
      defaultPath: `aibar-backup-${dayKey(new Date())}.json`,
      filters: [{ name: 'AiBAR 备份', extensions: ['json'] }],
    });
    if (!filePath) {
      emitBackupStatus(windows, { phase: 'idle', message: '已取消备份', ts: Date.now(), auto: false });
      return null;
    }
    try {
      // 与自动备份共用同一份导出逻辑（writeBackupFile → store.exportAll）
      await writeBackupFile(filePath, store);
      emitBackupStatus(windows, { phase: 'ok', path: filePath, ts: Date.now(), auto: false });
      // 返回路径：设置页据此展示「备份已保存：…」（沿用既有返回契约）
      return filePath;
    } catch (err) {
      const message = errMessage(err);
      console.error('[ipc] 手动备份失败：', message);
      emitBackupStatus(windows, { phase: 'error', message, ts: Date.now(), auto: false });
      return null;
    }
  });
  ipcMain.handle(IPC.APP_IMPORT_BACKUP, async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: '导入备份',
      properties: ['openFile'],
      filters: [{ name: 'AiBAR 备份', extensions: ['json'] }],
    });
    if (canceled || !filePaths[0]) return null;
    const raw = await fs.promises.readFile(filePaths[0], 'utf-8');
    // V1.8.5：importAll 会回报这份备份里的 Key 是否被打码过。
    // 手动导出件必然打码——恢复后设置里的 Key 是空的，渲染层必须明确告知用户去重填，
    // 否则用户会以为「导入失败 / Key 丢了」。
    const outcome = await store.importAll(raw);
    windows.broadcast(IPC.SESSIONS_CHANGED, store.listSessions());
    windows.broadcast(IPC.SETTINGS_CHANGED, store.getSettings());
    deps.afterSettings?.(store.getSettings());
    return { path: filePaths[0], secretsRedacted: outcome.secretsRedacted };
  });

  /**
   * V1.8.5 一键导出诊断包。
   *
   * 流程：弹保存对话框（默认文件名带本地日期）→ 采集环境/配置/错误日志 → 打成 zip 落盘 → 返回路径。
   *
   * 三条实现约束：
   * ① 用户取消 → 返回 null（渲染层据此提示「已取消」，不算失败）；
   * ② 失败**必须**在主进程捕获并返回 null——绝不让渲染层收到 unhandled rejection
   *    （那会让设置窗直接白屏，用户连「为什么没导出」都看不到）；
   * ③ 包内不含任何 API Key（脱敏在 diagnostics-report.ts 里做，有单测兜底）。
   *
   * 关于「失败原因怎么告诉用户」：契约规定本方法只返回 `string | null`，
   * 而「取消」与「失败」都对应 null，渲染层分不出来。
   * 所以失败原因由**主进程**用既有的统一 Toast 通道（IPC.TOAST_SHOW）投递出去——
   * 复用现成通道，不新增契约条目，也不违背返回类型。
   */
  ipcMain.handle(IPC.APP_DIAGNOSTICS_EXPORT, async () => {
    try {
      const { filePath } = await dialog.showSaveDialog({
        title: '导出诊断包',
        // 文件名用本地时区日期（dayKey 与备份/课表链路同一口径，避免 UTC 偏移差一天）
        defaultPath: `aibar-diagnostics-${dayKey(new Date())}.zip`,
        filters: [{ name: 'AiBAR 诊断包', extensions: ['zip'] }],
      });
      if (!filePath) return null;
      const result = await writeDiagnosticsArchive(store, filePath, detector);
      console.log(`[ipc] 诊断包已导出：${result.path}（${result.fileCount} 个文件，${result.bytes} 字节）`);
      return result.path;
    } catch (err) {
      const message = errMessage(err);
      console.error('[ipc] 导出诊断包失败：', message);
      // 失败原因走统一 Toast 通道（与 main.ts 全局异常兜底同一套机制），用户一定看得见
      try {
        windows.showToast();
        windows.broadcast(IPC.TOAST_SHOW, {
          id: `diagnostics-export-error-${Date.now()}`,
          kind: 'error',
          title: '导出诊断包失败',
          message,
        });
      } catch (toastErr) {
        console.error('[ipc] 诊断包失败提示投递失败', errMessage(toastErr));
      }
      // 失败也返回 null：渲染层据此提示失败，且不会收到 rejection
      return null;
    }
  });

  // —— AI 主进程调用（无 CORS）——
  ipcMain.handle(IPC.AI_TEST_API, (_e, cfg: ApiConfig) => aiService.testConnection(cfg));
  ipcMain.handle(IPC.AI_LIST_MODELS, (_e, cfg: ApiConfig) => aiService.listModels(cfg));
  ipcMain.handle(IPC.AI_CHAT, (e, cfg: ApiConfig, req: ChatRequest, requestId: string) => {
    void aiService.chat(cfg, req, requestId, e.sender);
  });
  ipcMain.handle(IPC.AI_CHAT_ABORT, (_e, requestId: string) => aiService.abort(requestId));

  // —— V1.5 classisland / 主动模式（invoke）——
  ipcMain.handle(IPC.CLASSISLAND_STATUS, () => classisland.getStatus());

  /**
   * V1.8.4 探测本机已安装的 ClassIsland（留空自动探测 / 填了则校验那一处）。
   * 纯读文件系统，任何失败都收进 result.reason，绝不向渲染层抛异常。
   */
  ipcMain.handle(IPC.CLASSISLAND_DETECT, async (_e, dirPath?: string) => {
    try {
      return detectClassIsland(typeof dirPath === 'string' ? dirPath : '');
    } catch (err) {
      return {
        found: false,
        dir: '',
        feasible: false,
        reason: `检测失败：${errMessage(err)}`,
        candidates: [],
        lessons: [],
      };
    }
  });

  /**
   * V1.8.4 把探测到的 ClassIsland 课表导入为 AiBAR 课表。
   * 成功即写回 schedule（并自动启用课表）；失败返回 ok:false + 人话 reason，不动现有课表。
   */
  ipcMain.handle(IPC.CLASSISLAND_IMPORT_SCHEDULE, async (_e, dirPath?: string) => {
    const cur = store.getSettings();
    const wanted = typeof dirPath === 'string' && dirPath.trim() ? dirPath.trim() : cur.classIslandDirPath;
    let res;
    try {
      res = detectClassIsland(wanted ?? '');
    } catch (err) {
      return { ok: false, lessons: [], reason: `导入失败：${errMessage(err)}` };
    }
    if (!res.found || !res.feasible || res.lessons.length === 0) {
      return {
        ok: false,
        lessons: [],
        reason: res.reason || '没有读到可以导入的课表。',
      };
    }
    /**
     * fix3（用户：「课表读取成功但是显示没有找到」）：导入成功要把这次命中的
     * ClassIsland 目录一并记下来。原来只写 `schedule.lessons`，探测卡每次重新
     * 调 `classisland.detect()` 时又没有可用目录，于是又报「未找到」——
     * 明明课表已经在用，界面却说没找到，老师当然以为导入没生效。
     * 记住目录后，`CLASSISLAND_DETECT` 与课前时间点读取都能复用同一处。
     */
    const next = await store.updateSettings({
      schedule: {
        enabled: true,
        lessons: res.lessons,
        prepLeadMin: cur.schedule?.prepLeadMin ?? 10,
      },
      ...(res.dir ? { classIslandDirPath: res.dir } : {}),
    });
    schedule?.refresh();
    windows.broadcast(IPC.SETTINGS_CHANGED, next);
    deps.afterSettings?.(next);
    return { ok: true, lessons: res.lessons, reason: `已导入 ${res.lessons.length} 节课，课表已启用。` };
  });

  ipcMain.handle(IPC.DETECTION_STATUS, () => detector.getDetection());
  ipcMain.handle(IPC.ACTIVE_MODE_STATUS, () => activeMode.getState());
  ipcMain.handle(IPC.VOICE_TRANSCRIBE, async (_e, audioDataUrl: string) => {
    const model = store.getSettings().voiceRecognition.model;
    const { text } = await aiService.transcribe(audioDataUrl, model);
    return text;
  });

  // —— V1.6 右键菜单 / 视频识别 ——
  // 悬浮球右键：弹出与系统托盘同源的应用菜单（buildAppMenu），Windows 上默认落点即当前光标位置
  ipcMain.handle(IPC.APP_CONTEXT_MENU, () => {
    try {
      buildAppMenu(deps).popup();
    } catch (err) {
      console.warn('[ipc] 右键菜单弹出失败（忽略）', errMessage(err));
    }
  });
  // —— V1.7 课表 / 主动推送 / 大屏通知 / 备份时间轴 ——
  /**
   * V1.0.0-alpha：补上 `SCHEDULE_TIMELAYOUT` 的 handler。
   *
   * 这个通道从 V1.10 就被 preload 用 `Omit` 挖掉了，但 `SchedulePanel` 一直在调它 ——
   * 于是老师每打开「设置 → ClassIsland」，课表区块固定显示
   * 「这一版的课表通道还没接上（旧 preload），请更新 AiBAR 后重试。」
   * 让他去更新一个已经是最新的版本，而真实原因是通道被下线了。
   * 而面板靠它判断「ClassIsland 在不在线」、显示作息名与节数 —— 是有用的信息，
   * 所以正确做法是**把它接上**，而不是把调用删掉。
   *
   * 实现直接复用主进程既有的 `readTeachingTimePoints` 同源读取（走 explainClassIsland，
   * 读的就是老师手填目录 / 自动探测到的那个档案），与「距下课几分钟」用的口径完全一致。
   */
  ipcMain.handle(IPC.SCHEDULE_TIMELAYOUT, (_e, dirPath?: string) => {
    const wanted = typeof dirPath === 'string' && dirPath.trim()
      ? dirPath.trim()
      : (store.getSettings().classIslandDirPath ?? '').trim();
    try {
      const reading = explainClassIsland(wanted);
      const file: string | null = reading.profileFile ?? reading.profileFiles[0]?.file ?? null;
      if (!file) {
        return {
          ok: false,
          source: 'classisland',
          reason: wanted
            ? '在这份目录里没找到 ClassIsland 的课表档案，请确认填的是解压目录或它下面的 data 文件夹。'
            : '还没填 ClassIsland 目录：便携版请填解压目录（或它下面的 data 文件夹）。',
          layoutName: '',
          points: [],
        } satisfies ScheduleTimeLayoutResult;
      }
      const text: string = fs.readFileSync(file, 'utf8');
      const made = extractTeachingTimePoints(text);
      return {
        ok: made.ok && made.points.length > 0,
        source: 'classisland',
        reason: made.ok
          ? `读到 ${made.points.length} 个作息时间点`
          : made.reason || '档案里没有可用的作息时间表',
        layoutName: made.layoutName ?? '',
        points: made.points,
      } satisfies ScheduleTimeLayoutResult;
    } catch (err) {
      return {
        ok: false,
        source: 'classisland',
        reason: `读 ClassIsland 作息失败：${errMessage(err)}`,
        layoutName: '',
        points: [],
      } satisfies ScheduleTimeLayoutResult;
    }
  });

  ipcMain.handle(IPC.SCHEDULE_GET, () => schedule?.getState() ?? {
    enabled: false,
    today: [],
    states: [],
    currentIndex: 0,
    next: null,
    minutesToNext: null,
    phase: 'disconnected' as const,
    progress: null,
  });

  ipcMain.handle(IPC.SCHEDULE_SET, async (_e, enabled: boolean, lessons: ScheduleLesson[]) => {
    const cur = store.getSettings();
    const next = await store.updateSettings({
      schedule: {
        enabled: enabled === true,
        lessons: Array.isArray(lessons) ? lessons : [],
        prepLeadMin: cur.schedule?.prepLeadMin ?? 10,
      },
    });
    schedule?.refresh();
    windows.broadcast(IPC.SETTINGS_CHANGED, next);
    deps.afterSettings?.(next);
  });

  /**
   * N13 摘要浮窗：实例化 + 两个回传通道。
   *
   * 动作分派放在主进程，因为「撤销」要读 `.aibar-bak`、「看明细」要开实况窗——
   * 两件事都不该让渲染层碰（它拿不到路径，也不该拿到）。
   */
  summaryWindow = new SummaryWindowManager({
    preloadPath: path.join(__dirname, '../preload/preload.js'),
    loadRole: (win) => windows.loadRole(win, 'summary'),
    ballRect: () => windows.ballHover(false),
    onAction: (action: SummaryAction) => {
      void handleSummaryAction(action, deps);
    },
  });

  ipcMain.handle(IPC.SUMMARY_ACTION, async (_e, action: unknown) => {
    if (action !== 'detail' && action !== 'undo' && action !== 'dismiss') {
      console.warn(`[ipc] SUMMARY_ACTION 收到未知动作：${String(action)}`);
      return;
    }
    await handleSummaryAction(action, deps);
  });

  ipcMain.handle(IPC.SUMMARY_RESIZE, (_e, height: unknown) => {
    // 渲染层测出的真实高度；非数字按最小高度处理，绝不把窗口设成 NaN 高
    summaryWindow?.resize(Number(height) || 0);
  });

  /** 反向推一条通知到一体机大屏：补齐 id / ts 后广播给常驻 board 窗 */
  ipcMain.handle(IPC.BOARD_NOTIFY, (_e, notice: Omit<BoardNotice, 'id' | 'ts'>) => {
    if (!notice || typeof notice.title !== 'string' || !notice.title.trim()) {
      console.warn('[ipc] BOARD_NOTIFY 收到非法载荷，已忽略');
      return;
    }
    const full: BoardNotice = {
      id: `board-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title: notice.title,
      body: typeof notice.body === 'string' ? notice.body : '',
      tone: notice.tone === 'warn' || notice.tone === 'urgent' ? notice.tone : 'info',
      durationSec: Number.isFinite(notice.durationSec) ? Math.max(0, Math.round(notice.durationSec)) : 20,
      ts: Date.now(),
    };
    try {
      windows.showBoard();
      windows.broadcast(IPC.BOARD_SHOW, full);
    } catch (err) {
      console.error('[ipc] 大屏通知广播失败', errMessage(err));
    }
  });

  ipcMain.handle(IPC.BOARD_HIDE, () => {
    windows.hideBoard();
  });

  /**
   * 备份时间轴：列出 userData/backups 下所有备份（按时间倒序）。
   * 每份备份里的 _aibarBackup 元信息决定「这一份装了什么」，时间轴据此显示分类与条数摘要——
   * 能看见内容，才谈得上「能回滚」。
   */
  ipcMain.handle(IPC.BACKUP_LIST, async () => {
    try {
      const dir = path.join(app.getPath('userData'), 'backups');
      const names = await fs.promises.readdir(dir);
      const entries: BackupEntry[] = [];
      for (const name of names) {
        if (!name.startsWith('aibar-backup-') || !name.endsWith('.json')) continue;
        const full = path.join(dir, name);
        const st = await fs.promises.stat(full);
        if (!st.isFile()) continue;
        const meta = await readBackupMeta(full);
        entries.push({
          file: name,
          path: full,
          size: st.size,
          ts: st.mtimeMs,
          contents: meta.contents,
          auto: meta.auto,
          // V1.8 T05b：元信息读不懂的备份要明确标记 false，渲染层据此隐藏分类 chip
          // 并显示「元信息不可读」，而不是假装它包含全部内容。老版本主进程不产出该字段，
          // 渲染层按「缺失 = 不可读」处理（见 BackupPanel 的 metaOk 判定）。
          metaOk: meta.metaOk,
          summary: meta.summary,
        });
      }
      return entries.sort((a, b) => b.ts - a.ts);
    } catch {
      // 目录不存在（还没备份过）→ 空列表，而不是报错
      return [] as BackupEntry[];
    }
  });

  /** 一键回滚到某个备份版本：读文件 → store.importAll → 广播刷新 */
  /*
   * V1.0.0-alpha：「最近删除」通道。
   * 见 types.ts 里 RECYCLE_* 的注释 —— 这三个能力（store / 渲染层 / 历史抽屉 UI）早就齐了，
   * 只差主进程这一层没接，于是老师看到「当前版本尚未接线」的内部术语。
   */
  ipcMain.handle(IPC.RECYCLE_LIST, () => store.listRecycledSessions());
  ipcMain.handle(IPC.RECYCLE_PURGE, async (_e, id: string) => {
    if (typeof id !== 'string' || !id.trim()) return false;
    return store.purgeRecycledSession(id.trim());
  });
  ipcMain.handle(IPC.RECYCLE_PURGE_EXPIRED, () => store.purgeExpiredRecycled());

  ipcMain.handle(IPC.BACKUP_RESTORE, async (_e, file: string) => {
    try {
      /**
       * V1.0.0-alpha 安全审查查出：原校验只做 `startsWith` + `endsWith`，
       * 而 `path.join` 是**纯词法折叠**、不校验存在性 —— 于是
       * `aibar-backup-../../../evil.json` 会被折叠到 `userData` 之外，
       * 渲染层可借此让主进程读任意 `.json` 并用 `importAll` 覆盖当前配置。
       *
       * 修：先取 basename 并要求「basename === 原值」（挡住一切路径分隔符与 `..`），
       * 再用 resolve 后做前缀校验兜一层。
       */
      if (typeof file !== 'string') return { ok: false, message: '备份文件名不合法' };
      const baseName = path.basename(file);
      if (baseName !== file || !/^aibar-backup-[\w.-]+\.json$/.test(baseName) || baseName.includes('..')) {
        return { ok: false, message: '备份文件名不合法' };
      }
      const dir = path.join(app.getPath('userData'), 'backups');
      const fullPath = path.resolve(dir, baseName);
      if (!fullPath.startsWith(path.resolve(dir) + path.sep)) {
        return { ok: false, message: '备份文件名不合法' };
      }
      const raw = await fs.promises.readFile(fullPath, 'utf-8');
      const outcome = await store.importAll(raw);
      windows.broadcast(IPC.SESSIONS_CHANGED, store.listSessions());
      windows.broadcast(IPC.SETTINGS_CHANGED, store.getSettings());
      deps.afterSettings?.(store.getSettings());
      // V1.8.5：回滚的若是手动导出的件（用户可能把它拷进了 backups 目录），
      // 恢复后 Key 是空的——同样要明确说清，否则用户以为回滚把配置弄坏了。
      const suffix = outcome.secretsRedacted
        ? '；出于安全，该备份不含模型 API Key，请到「模型与 API」重新填写'
        : '';
      return { ok: true, message: `已回滚到 ${file}${suffix}` };
    } catch (err) {
      return { ok: false, message: `回滚失败：${errMessage(err)}` };
    }
  });

  // 统一通知（V1.6）：任意渲染窗口调用 → 主进程唤醒常驻 Toast 浮层窗并广播单条 toast。
  // 这是「后台任务必有反馈」的总闸：视频识别报错、备份失败、各类静默失败点都汇聚到这里，
  // 不再依赖某窗口恰好开着才能被看到。
  ipcMain.handle(IPC.APP_TOAST, (_e, payload: ToastPayload) => {
    if (!payload || typeof payload !== 'object' || !payload.message) {
      console.warn('[ipc] APP_TOAST 收到非法载荷，已忽略');
      return;
    }
    try {
      windows.showToast();
      windows.broadcast(IPC.TOAST_SHOW, payload);
    } catch (err) {
      console.error('[ipc] TOAST 广播失败', errMessage(err));
    }
  });

  // —— V1.10 本节课许可协议（许可窗 ↔ 主进程）——
  /**
   * 许可窗拉「当前待答的提问」。
   *
   * 存在的唯一理由：窗口是懒创建的，第一次弹窗时渲染层订阅晚于主进程推送，那一次推送必丢。
   * 渲染层挂载后主动拉一次，第一次弹窗才不会静默不显示。
   * 只允许许可窗调用（别的窗口拉到只会误渲染一张没人收的卡片）。
   */
  ipcMain.handle(IPC.CONSENT_PENDING, (e) => {
    const win = windows.getConsentWindow();
    if (!win || BrowserWindow.fromWebContents(e.sender) !== win) {
      console.warn('[ipc] CONSENT_PENDING 来自非许可窗，已忽略');
      return null;
    }
    return consentGate.getPending();
  });

  /**
   * 许可窗回传老师的选择。
   *
   * 返回 `true` = 受理；`false` = 被判定为迟到/已作废的答复而丢弃。
   * 校验（requestId / 科目 / 节次 / 日期）全在 `validateConsentDecision` 里——
   * 这是「迟到的答复不能误激活下一节」的唯一防线，主进程是唯一权威。
   */
  ipcMain.handle(IPC.CONSENT_DECIDE, (e, decision: LessonConsentDecision) => {
    const win = windows.getConsentWindow();
    // Vbeta-fix9 关键修复：不要用 BrowserWindow.fromWebContents(e.sender) 做校验。
    // 许可窗是「模态子窗」（modal:true, parent:ball），其 e.sender 虽是子窗自身 webContents，
    // 但 fromWebContents 在某些 Electron 版本会把模态子窗解析回父窗，导致合法答复被误判为
    // 「非许可窗」而丢弃——gate.decide 永不执行，gate.pending 常驻，窗口每 30s 被 evaluate 重弹，
    // 且因 payloadKey 不变 decidedRef 不复位、取消按钮变死键 → 用户看到的「点取消一直弹窗」。
    // 真正的安全边界在 consentGate.decide 内部的 validateConsentDecision（比对 requestId/
    // subject/lessonIndex/date），外窗造不出匹配当前 pending 的 requestId，无法伪造合法答复。
    // 这里只做轻量存在性 + 发送方 webContents 直比（不经由 fromWebContents，避免父窗误判）。
    if (!win || win.webContents !== e.sender) {
      console.warn('[ipc] CONSENT_DECIDE 来自非许可窗，已忽略');
      return false;
    }
    try {
      const result = consentGate.decide(decision);
      if (!result.ok) {
        // 丢弃是正常路径（迟到答复），所以只 info 不 warn：不要让它看起来像故障
        console.log(`[ipc] 许可答复未受理：${result.reason}`);
      }
      return result.ok;
    } catch (err) {
      console.error('[ipc] 处理许可答复失败（忽略）', errMessage(err));
      return false;
    }
  });

  /**
   * Valpha-fix7：清除当前所有弹窗记忆（设置页「课堂模式」里的按钮）。
   *
   * 为什么放在主进程而不是渲染层改设置：记忆有两份 —— 闸门内存里的节次指纹、
   * 以及落盘的 app-state.lessonConsent。渲染层只碰得到设置，碰不到这两份，
   * 所以必须由持有闸门的这一层清。
   *
   * 清完**立刻补判一次**（`evaluateConsent`）：否则老师清完记忆、
   * 切回课件，要等到下一个 30s tick 才会弹 —— 他会以为"清了还是没用"。
   *
   * 返回人话，设置页直接上屏；不抛错（抛了设置页也只能显示一句通用失败）。
   */
  ipcMain.handle(IPC.CONSENT_CLEAR_MEMORY, () => {
    try {
      const cleared = consentGate.clearAllMemory();
      try {
        evaluateConsent();
      } catch (err) {
        console.warn('[ipc][fix7] 清除记忆后补判失败（忽略）', errMessage(err));
      }
      const parts: string[] = [];
      if (cleared.declined > 0) parts.push(`本节已拒绝 ${cleared.declined} 条`);
      if (cleared.late > 0) parts.push(`迟到进入 ${cleared.late} 条`);
      if (cleared.queued) parts.push('排队中的提问 1 个');
      if (cleared.askedCleared) parts.push('当天「已问过」记录');
      return parts.length > 0
        ? `已清除：${parts.join('、')}。下一节课会重新弹。`
        : '已清除弹窗记忆（本来就没有可清的记录）。下一节课会照常弹。';
    } catch (err) {
      console.error('[ipc][fix7] 清除弹窗记忆失败', errMessage(err));
      return `清除失败：${errMessage(err)}`;
    }
  });

  // —— window:command 总通道 ——
  ipcMain.handle(IPC.WINDOW_COMMAND, (_e, cmd: WindowCommand) => handleWindowCommand(cmd, deps));
}

/**
 * 读一份备份的元信息（V1.7 备份时间轴用）→ V1.8 起只是一层薄壳。
 *
 * 判定逻辑全部搬到了 `backup-meta.ts` 的纯函数 `readBackupMetaFromText`：那里没有 electron、
 * 没有 fs，可以被 `tests/backup-meta.test.mjs` 直接指着跑——这次抽离就是为了把下面这个
 * V1.8 T05b 缺陷捞出来并钉死：
 *
 * 修复前，任何读不懂的备份（损坏文件、用户手滑放进 backups 目录的无关文件、手动导出的
 * 老格式备份）都会回落到 `contents = ['sessions','prompts','settings','notes']` 且 `auto = true`——
 * 时间轴上它和真正的全量备份**长得一模一样**。用户以为「包含会话」= 回滚能救回会话，
 * 而那个文件里可能什么都没有。这是「救数据」场景，最不能撒谎，而且当时是静默的。
 *
 * 修复后这类备份返回 `contents: []` + `metaOk: false` + `auto: false`，由 BackupPanel
 * 显示「元信息不可读，回滚以文件内容为准」的灰 chip。**绝不**再用全四项充数。
 */
async function readBackupMeta(file: string): Promise<BackupMeta> {
  try {
    // 真·读整个文件（V1.7 这里写的「只取头部若干字节」是假注释，已删除：
    // 留着它会让后人以为这是流式实现）。列一份时间轴也就十来份，代价可接受。
    return readBackupMetaFromText(await fs.promises.readFile(file, 'utf-8'));
  } catch {
    // 读盘失败（权限/被占用/读到一半被删）走同一套判定：空文本 → metaOk=false。
    // 单份文件读不出来不影响整条时间轴，其余条目照常列出。
    return readBackupMetaFromText('');
  }
}
