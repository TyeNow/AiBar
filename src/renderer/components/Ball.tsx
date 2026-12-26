/**
 * Ball.tsx（T04；v1.0.2 交互重设计；v1.0.3 技能坞横排展开；v1.0.4 点击/拖动重构 + 纯图标坞）：
 * 球态 S1 根组件。
 *
 * 关键设计（修复点击无响应/拖文字无响应/贴边不触发）：
 * 根容器改为 no-drag，窗口拖动改用 JS 手动（mousedown→window mousemove 实时 move-ball→mouseup 停靠判定）。
 * 不再使用 -webkit-app-region:drag——它会吞掉 HTML5 拖放、干扰点击，且其窗口拖动不触发 dragend，
 * 导致原先挂在 onDragEnd 上的停靠判定从不执行（贴边变竖条失效）。
 *
 * v1.0.3 变更（**历史：其中的「悬停时把球窗临时放大」已被 V1.9 整体废弃**，见文末 V1.9 段）：
 * - 技能浮层由 2×2 覆盖球改为「球体下方横排按钮」。球窗仅 72px，坞超出窗口会被裁切，
 *   故悬停时经 ball-hover 命令请主进程把球窗临时放大为 280×120（窗口左上角对齐球左上角，
 *   球贴左上、坞在右下展开；球底边放不下时窗口底边对齐球底边、坞在左上展开；贴右屏边时
 *   窗口被 clamp 进工作区，渲染层按几何把球/坞画回合理位置，视觉不跳），移出精确恢复 72×72。
 * - 球体视觉位置用 ballPosRef 跟踪：拖动基准 / 停靠判定 / 坞朝向 / 球与坞在窗内偏移
 *   都必须以「球在屏幕上的位置」为准，**不能拿 window.screenX/Y 当球位置**（窗口 ≠ 球位置）。
 * - 坞上 onMouseDown/onClick 均 stopPropagation：按钮区域点击=触发动作，不与「按住拖球」冲突。
 *
 * v1.0.4 变更：
 * - 单击球 = 直接进入实况窗（show-live，无延时）；删除 200ms clickTimer 与双击逻辑。
 * - 拖动松手不触发任何动作：justDraggedRef 在 up(moved) 内置位、setTimeout(0) 重置，
 *   onClick 首行拦截（球态/细线态共用）——拖动=仅移动/贴靠，不进实况窗也不弹任何窗。
 * - 技能坞改纯图标按钮 + title tooltip，左缘跟随球左缘（贴右屏边被 clamp 时夹取进窗口）。
 * - 删除右键菜单（ContextMenu 组件及全部引用）；右键 preventDefault 禁默认菜单，设置入口走坞内按钮。
 * - 悬停收起延迟 180ms → 280ms；坞与球同在根 div 的 hover 作用域、同在放大后的 280×120 窗口内，
 *   鼠标在球↔坞之间移动不触发 onMouseLeave。
 *
 * v1.0.5 变更：
 * - 技能坞横排改 2×2 网格，按钮 36×36（Icon 18 保留）+ 6px 间距；
 *   主进程 DOCK_H=78、放大窗高 BALL_DOCK_H=158，坞区 78px 高容纳 2 行大按钮不裁切。
 *
 * V1.6 变更：
 * - 右键菜单恢复：不再只 preventDefault，而是调用 window.aibar.app.showContextMenu()，
 *   由主进程弹出与系统托盘同源的原生菜单（菜单项与行为与托盘完全一致）。
 *
 * 能力矩阵：
 * - 单击 = 主动模式 / 图解（点整个球发 request-diagram，不再是 show-live）；细线单击 = 恢复球
 * - 悬停（去抖）= 下方横排技能坞；按住拖动 = 移动窗口 + 贴边/恢复
 * - 拖文字到球 = 引用卡；拖文件到球 = 附件；两者均走 HTML5 拖放（no-drag 才生效）
 *
 * V1.7「让球有生命感」六项（均只在 Ball.tsx / Ball.css 内实现，不新增 IPC）：
 * 1) 打盹/唤醒：60s 无输入 → data-dozing 驱动 CSS（呼吸 ×2.5 / 彗点 40% / 轻微去饱和），动即醒。
 * 2) 球面三区：球心=新对话，彗点=追问上一条，弧光环=截图；拖拽优先（位移<5px 且 <300ms 才算点击）。
 * 3) 高光跟随鼠标：JS 只写 --hl-x / --hl-y（≤ 球直径 15%），16ms 节流，球不可见时不算。
 * 4) 彗尾留痕：拖动时按 60ms 节流在彗点旧位生成短命元素（≤12 个），1s 淡出后移除，停止移动即清空。
 * 5) 影子 + 悬停浮起：球底一道极淡椭圆影（multiply），hover 时球上移 2px + 放大 1.03、影子变小变淡。
 * 6) 换材质仪式：ballMaterial 变化 → key 重挂一层暗幕，0.8s 内先压到 30% 亮度再亮回来（一次性）。
 *
 * V1.8.6 变更（给老师看的文案：白话化 + 首次悬停一次图解）：
 * - 「球心 / 彗点 / 弧光环」是设计内部叫法，老师看不懂。三区的 title / aria-label 改为
 *   直接说「点哪里 → 会发生什么」，同一份文案集中在 ZONE_COPY，避免 title 与 aria-label 漂移。
 * - 首次悬停（复用 onMouseEnter 的 100ms 去抖）额外给一次图解：球旁边一张小说明卡 +
 *   球面三处指示（虚线内圈 / 外圈描边 / 小圆点光晕），4.8s 自动淡出，localStorage 记一次性标记。
 * - 图解整层 pointer-events: none：拖拽、悬停、点击一律穿透，不改任何既有交互。
 *
 * V1.8.7 变更（球本体左键统一 + 边条几何 + 同屏恢复）：
 * - **球本体左键任何位置只做一件事**（本次实机反馈改为：普通球态单击 = 主动模式 / 图解，
 *   即发 request-diagram；不再是打开聊天主窗，也不再是「只有点球面徽标才出图解」）。
 *   原来「球心=新对话 / 左下小点=追问 / 外圈=截图」的三区分流已下线 —— 那是误触的主因：
 *   用户根本分辨不出自己点的是哪一区，于是「想开聊天却触发了截图」成为常态。
 *   现在其他动作各有**看得见的明确入口**：新会话走技能坞与实况窗侧栏「新对话」，
 *   截图走技能坞；球面徽标保留为图解的可见入口但不再是唯一入口，右键菜单与拖放保持原样。
 * - 判定规则抽到 features/ball/gesture.ts（纯逻辑）：点击 = 位移<5 DIP 且 <300ms；
 *   拖动后浏览器补发的 click 必须被吃掉（否则贴边瞬间会连带弹聊天窗）。
 * - 贴边细线几何抽到 shared/ball-geometry.ts（视觉 8 DIP / 热区 24 DIP / 长 120 DIP），
 *   与主进程 windows.ts 同源；视觉条外沿恒距工作区边 4 DIP，多出的热区一律向内生长。
 * - 悬停边条只提亮 + 给 title，**不 resize**；点边条只恢复完整球，不连带打开聊天。
 *
 * V1.9 变更（悬停不再改变窗口几何 —— 本文件的第一原则）：
 * - 球窗**从一开始就是大窗**（W = max(280, ballSize)、H = ballSize + DOCK_H）。
 *   悬停只切 CSS（坞显隐），渲染层**不再下发任何会改窗口几何的悬停命令**
 *   （旧实现的 ball-hover / dock-preview 两条 effect 已整体删除）。
 * - 「球位置 vs 窗口位置」单一真源：
 *   ballPosRef = **球在屏幕上的位置**（唯一真源）；窗口位置 = 球位置 − 球在窗内偏移；
 *   偏移只可能是 (0,0)（坞朝下，球贴窗口左上角）或 (0, DOCK_H)（坞朝上，球贴左下角）。
 *   所有原先读 window.screenX/screenY 当「球位置」的地方（拖拽基准 / 停靠判定 / 高光球心 /
 *   解除停靠落点）全部改为读 ballPosRef；window.screenX/screenY 只在脚本加载那一刻
 *   用来反推一次球位（那时窗口还没有任何 resize，见 INITIAL_*）。
 * - 坞朝向（dockSide）在创建 / 拖动结束 / 贴边时定一次，悬停期间不变；
 *   首次由主进程写进 URL 的 &dock= 带过来，之后由 DOCK_CHANGED.bounds 校正。
 * - 右键菜单只对球体（细线态为细线本体）生效：坞空白处与窗口透明区不弹菜单。
 * - 摇一摇清空：保留手势，首次触发成功后弹一次「可在设置里关闭」的 toast（localStorage 只记一次）。
 * - 拖放即问：拖入内容时球放大 + 一行「松手就能问」。
 *
 * V1.9.1 变更（球窗点击穿透 —— 补 V1.9「固定大窗」的副作用）：
 * - 问题：球窗固定为 max(280,ballSize) × (ballSize+80)，球只占 96×96，
 *   剩下那圈透明区域**会吞掉桌面点击**（点桌面图标 / 浏览器标签「点不动」）。
 * - 方案：球窗默认穿透（主进程 `setIgnoreMouseEvents(true, { forward: true })`），
 *   本文件只做一件事 —— **按 DOM 命中**判断「指针是否真的落在可交互物上」：
 *   球体（.aibar-ball-slot）/ 展开的坞（.aibar-skills-dock）/ 细线 12px 热区（.aibar-line-hit）。
 *   命中即通知主进程关穿透，未命中即恢复穿透。
 *   Valpha-fix5：图解面板已改为独立的 3D 实验台窗口，这里不再有第四类可交互物。
 *   判定只用 `document.elementFromPoint(clientX, clientY)` + `closest()`，
 *   **绝不做屏幕坐标换算**（多屏 + DPI 缩放下换算必错，且与窗口回读存在时差）。
 * - 为什么 forward:true 下 hover 仍然可用：Electron 的 `IgnoreMouseEventsOptions.forward`
 *   明确写着「forwards mouse move messages to Chromium, enabling mouse related events such as
 *   mouseleave」—— 穿透期间窗口仍收得到 mousemove，所以命中判定与悬停都有输入源。
 * - 恢复穿透是本需求最容易写死的地方，这里是四道保险：
 *   ① 命中失败连续 2 次 → 穿透；② 指针离开文档 / 失焦 / 页面隐藏 → 穿透；
 *   ③ 拖拽结束 → 按松手位置复核（窗外松手即穿透）；④ 图解收起 / 组件卸载 → 穿透。
 *   主进程侧还有第五道（hide/show、显示器变化、贴边/解除贴边、拖动结束、改尺寸全强制回穿透）。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import './Ball.css';
import type {
  ActiveModeState,
  BallDiagPayload,
  BallMaterial,
  BallQuickKey,
  BallStatusState,
  Edge,
  QuoteRef,
  SubjectKey,
} from '../../shared/types';
import { ballBadgeLabel } from '../../shared/ball-badge';
import { currentSubjectOf } from '../../shared/schedule-current';
import { IPC } from '../../shared/types';
import {
  IconScreenshot,
  IconNew,
  IconSettings,
} from './Icons';
import { Brand } from './Brand';
/**
 * Valpha-fix5：旧的 `DiagramPanel` 420px SVG 浮层已从球窗下线。
 * Valpha-fix11：点球不再固定开实验台 —— 渲染层只发 `ball-tap`，主进程按**实时**主动模式分流
 * （开着 → 实验台并按题生成；关着 → 实况窗）。球面徽标仍是实验台的显式入口。
 * 球窗不再订阅 DIAGRAM_READY、不再放大到 420、也不会卡在「图解中…」。
 */

import { useSettingsStore } from '../stores/settings-store';
// v1.8.1 / D4：WAV 编码三个纯函数已抽出到 features/speech/wav.ts，与 Composer 语音输入共用同一实现
import { concatSamples, encodeWav } from '../features/speech/wav';
// V1.8.7：点击/长按/拖动的判定规则抽为纯逻辑，便于单测逐条钉死
import { classifyGesture, shouldTriggerClick } from '../features/ball/logic';
// V1.8.7：贴边细线的几何真源（视觉 8 DIP / 热区 24 DIP / 长 120 DIP），与主进程 windows.ts 同源
import { LINE_LENGTH, LINE_HIT_THICK } from '../../shared/ball-geometry';
// V1.10 触摸拖动：阈值 / 阻尼 / 夹取 / 吸附边 / 写入锁全部来自共享纯函数（可单测），
// 渲染层只负责「什么时候调用」，不自己写任何数值。
import {
  FLUSH_FALLBACK_MS,
  PALM_SUPPRESS_MS,
  SNAP_DELAY_MS,
  WRITE_LOCK_MS,
  clampToWorkArea,
  computeDragTarget,
  dragThreshold,
  isLargeScreenTouch,
  isLongPress,
  isPalmTouch,
  isWriteLocked,
  pickDockEdge,
  shouldBeginDrag,
  type WorkArea,
} from '../../shared/ball-geometry';

/** 球/坞尺寸以 settings.ballSize 为准（与主进程 ballWinSize 的 max(280, ballSize) / ballSize+DOCK_H 对齐） */
/** V1.10 N02：触摸下快捷条的空闲收起（2.5s 无任何指针输入） */
const QUICKBAR_IDLE_MS = 2500;
/** 甩一甩清空手势触发 new-session 的最小冷却：一次触摸抖动里只允许命中一次 */
const SHAKE_COOLDOWN_MS = 2000;
/** DOCK_CHANGED 回写守卫：松手后这段时间内只接受本次拖动自己发起的写入回执 */
const RELEASE_GUARD_MS = 200;
/** V1.10 N02：快捷条收起动画时长（必须与 Ball.css 的 --dur-2 一致；只影响挂载时长，不改窗口） */
const DOCK_CLOSE_MS = 160;

/**
 * 坞几何（与 styles.css .aibar-skills-dock/.aibar-skill-btn 保持一致）。
 * v1.0.5：2×2 网格大按钮，坞内容 78×78（36×2 + 6px 间距），按钮 36×36（Icon 18 保留）。
 * V1.9：坞不再靠「悬停放大窗口」容纳 —— 球窗常驻为 W≥280 / H=ballSize+DOCK_H 的大窗，
 * 坞就画在这个固定的坞区里（朝下 = 球下方，朝上 = 球上方）。
 */
const DOCK_BTN = 36;
const DOCK_BTN_GAP = 6;
const DOCK_INSET = 4;
const DOCK_CONTENT_W = 2 * DOCK_BTN + DOCK_BTN_GAP;

/**
 * V1.9 球窗（大窗）几何 —— **必须与主进程 windows.ts 完全一致**：
 * W = max(BALL_WIN_MIN_W, ballSize)、H = ballSize + DOCK_H。
 * 球贴窗口左上角（坞朝下）或左下角（坞朝上），两种情形相差正好一个 DOCK_H。
 */
const DOCK_H = 80;
/** 大窗最小宽度（主进程 BALL_WIN_MIN_W）；坞 2×2 网格 78px + 左右留白 */
const BALL_WIN_MIN_W = 280;

/* =============================================================
 * V1.9.1 球窗点击穿透
 * ============================================================= */

/**
 * 「可交互」区域的 DOM 选择器 —— 穿透判定的**唯一真源**。
 *
 * 三个成员正好对应球窗内仅存的三类可交互物：
 * - `.aibar-ball-slot`：球体（含球内三个可点区域 / 待处理徽标 / 素材包徽标），
 *   球的 DOM 矩形就是命中区，不做任何半径/角度计算；
 * - `.aibar-skills-dock`：悬停展开的 2×2 技能坞（**只有展开后**才存在，没展开时这片是透明区 → 穿透，
 *   这正是「坞没出来时点它那一块应当落到桌面」的正确行为）；
 * - `.aibar-line-hit`：贴边细线的 12px 热区（细线窗本身就是 12px 厚，热区 = 整窗）。
 *
 * Valpha-fix5：`.diagram-panel` 随 420px SVG 浮层一起删除。3D 实验台是独立有边框窗口，
 * 不参与球窗的穿透判定；留一个永远命中不了的选择器只会让下一个人以为浮层还在。
 *
 * 改动这里必须同步 Ball.css 末尾的「可交互区」契约块（那边显式把 pointer-events 钉成 auto，
 * 防止将来有人在父层加 `pointer-events:none` 把命中判定悄悄打断）。
 */
const INTERACTIVE_SELECTOR = '.aibar-ball-slot, .aibar-skills-dock, .aibar-line-hit';
/** 穿透命中判定节流（≈一帧一次）：mousemove 极高频，elementFromPoint 会触发一次命中测试 */
const CLICK_THROUGH_THROTTLE_MS = 16;
/**
 * 连续多少次「未命中」才恢复穿透。
 * 取 2（≈2 帧）：球缘上来回移动时不做无谓的 IPC 往复，同时把「鼠标离开球 → 桌面立刻可点」
 * 的延迟压到 30ms 量级（人不可能在 30ms 内点中桌面图标）。
 */
const CLICK_THROUGH_MISS_LIMIT = 2;
/* 点击/拖动/长按的判定规则在 features/ball/gesture.ts（纯逻辑，可单测）。 */

/**
 * 坞朝向初值：主进程创建球窗时把它写进 URL（?role=ball&dock=above）。
 * 为什么必须由主进程告诉我们：同一个窗口原点既能解释「坞朝下」也能解释「坞朝上」
 * （两者相差 DOCK_H），从坐标上无法反推，而挂载时又还没收到任何几何广播。
 * 之后每次几何变化都由 DOCK_CHANGED.bounds 校正（拖到另半边屏幕后坞会翻向）。
 */
function readDockSideFromUrl(): 'below' | 'above' {
  try {
    return new URLSearchParams(window.location.search).get('dock') === 'above' ? 'above' : 'below';
  } catch {
    return 'below';
  }
}

/**
 * 球位 / 窗口原点初值（模块求值时算一次）。
 * 此刻主进程刚把球窗摆好、还没有发生过任何 resize，所以 window.screenX/screenY
 * 就是**窗口**原点；加上球在窗内的偏移即得球的屏幕位置。
 */
const INITIAL_DOCK_SIDE: 'below' | 'above' = readDockSideFromUrl();
const INITIAL_WIN_ORIGIN = { x: window.screenX, y: window.screenY };
const INITIAL_BALL_POS = {
  x: INITIAL_WIN_ORIGIN.x,
  y: INITIAL_WIN_ORIGIN.y + (INITIAL_DOCK_SIDE === 'above' ? DOCK_H : 0),
};

/** 摇一摇清空的一次性提示标记（看过就不再提示） */
const SHAKE_TIP_KEY = 'aibar.ball-shake-tip.v1';

/* =============================================================
 * V1.7 生命感动效常量（集中声明，禁止散落魔法数字）
 * ============================================================= */

/** 打盹阈值：连续 60s 没有鼠标移动或按键 → dozing */
const DOZE_IDLE_MS = 60_000;
/** 打盹监听节流：重排 60s 定时器的最小间隔，避免每个 mousemove 都 clearTimeout/setTimeout */
const DOZE_THROTTLE_MS = 250;
/** 高光跟随节流：≈16ms（一帧一次） */
const HL_THROTTLE_MS = 16;
/** 高光最大位移占球直径的比例（口径：极其细微） */
const HL_MAX_RATIO = 0.15;
/** 鼠标距球心达到「屏幅对角线 × 该比例」时，高光位移到满值（越近越收敛） */
const HL_FALLOFF_RATIO = 0.35;
/** 彗尾：同时最多 12 个、单个存活 1s、生成间隔 60ms */
const TRAIL_MAX = 12;
const TRAIL_LIFE_MS = 1000;
const TRAIL_INTERVAL_MS = 60;
/** 换材质仪式：CSS 动画 800ms（--dur-ritual），JS 多留 60ms 再卸载暗幕节点 */
const RITUAL_MS = 800;
const RITUAL_REMOVE_MS = RITUAL_MS + 60;
/** 彗尾位置：相对球心的 px 偏移 */
const COMET_OFFSET_X = -3.8;
const COMET_OFFSET_Y = 8.2;

/* =============================================================
 * V1.0.0-alpha R08 触摸专项：拖动阈值 / 吸附迟滞 / 打点
 * ============================================================= */

/**
 * V1.10：阈值与吸附迟滞的**数值**已全部搬进 `shared/ball-geometry.ts`
 * （渲染层与探针读同一份）。这里只留「打点」相关的本地常量。
 *
 * 曾经的教训：`DRAG_START_PX = Math.max(8, TAP_MAX_MOVE)` 与 `SNAP_ENTER_PX = 24`
 * 各自散落在渲染层，探针又抄了一遍 —— 三处一旦漂移，「明明改了参数却没效果」
 * 就成了常态。现在只有一个真源。
 */

/**
 * 打点环形缓冲长度。
 * V1.10 起每帧写一条 drag:write（探针要用它核对「单帧单写 + 每帧不跳」），
 * 一次 70 步的拖动就有 70 条 —— 400 条装不下 10 轮，会把前面的证据挤掉。
 * 2000 条 ≈ 200KB 上限（对象很小），足够覆盖一整轮探针。
 */
const DRAG_LOG_LIMIT = 2000;

type DragLogRecord = {
  t: number;
  event: string;
  dpr: number;
  [k: string]: unknown;
};

/**
 * 拖拽 / 触摸打点。
 *
 * 为什么写进 `window.__aibarDragLog`：真机与 CDP 探针都要能拿到**原始序列**，
 * 而 console 在打包版里看不到。环形缓冲保证内存有界（最多 400 条）。
 * 每条都带 `dpr`（= 显示器缩放），DPI 问题一眼能看出来。
 */
function logDrag(event: string, extra: Record<string, unknown> = {}): void {
  const rec: DragLogRecord = { t: Math.round(performance.now()), event, dpr: window.devicePixelRatio, ...extra };
  const w = window as unknown as { __aibarDragLog?: DragLogRecord[] };
  const buf = w.__aibarDragLog ?? (w.__aibarDragLog = []);
  buf.push(rec);
  if (buf.length > DRAG_LOG_LIMIT) buf.splice(0, buf.length - DRAG_LOG_LIMIT);
}

/* =============================================================
 * V1.8.6 首次悬停图解常量
 * 注意：ZONE_GUIDE_MS 必须与 Ball.css 的 --dur-guide 一致（淡出动画走完即卸载节点，
 * 两边不同步会出现「卡片淡出到一半被切掉」或「透明卡片还在占位」）。
 * ZONE_GUIDE_W 必须与 Ball.css 的 .aibar-zone-guide 宽度一致（用于把卡片夹进球窗内）。
 * ============================================================= */
/** localStorage 键：图解是否已看过（看过就不再出现） */
const ZONE_GUIDE_KEY = 'aibar.ball-zone-guide.v1';
/** 图解在场时长（含淡出）= Ball.css --dur-guide */
const ZONE_GUIDE_MS = 4800;
/** 图解卡片宽度 = Ball.css .aibar-zone-guide 的 width（用于把卡片夹进球窗内） */
const ZONE_GUIDE_W = 148;
/** 卡片与球之间的间隙 */
const ZONE_GUIDE_GAP = 8;
/** 贴窗口边缘的安全边距（避免圆角/阴影被窗口裁掉） */
const ZONE_GUIDE_PAD = 4;

/**
 * 球本体的用户可见文案（唯一真源）。
 *
 * 本次实机反馈：普通球态左键**任何位置**都只做一件事 —— 发 request-diagram
 * （点整个球即出图解 / 主动模式）。原来「球心=新对话 / 左下小点=追问 / 外圈=截图」
 * 的三区分流已下线（那是误触的主因：用户根本看不出自己点的是哪一区）。
 * 因此这里只剩一条文案，不再分三区；文案也不再写「打开聊天」，避免误导。
 * - title：鼠标悬停的原生 tooltip
 * - aria：读屏软件念出的完整句
 */
const BALL_COPY: { title: string; aria: string } = {
  title: '点球出图解',
  aria: '点球：生成图解（主动模式）',
};

/** 彗尾元素（坐标是相对球心的 px 偏移，随球窗一起移动，故始终落在球身后） */
interface TrailDot {
  id: number;
  x: number;
  y: number;
}

/**
 * V1.10 拖动状态机（内存形态）。
 *
 * 刻意全部是原始值而不是 React state：这个结构在每个 pointermove 上被读写，
 * 走 setState 就等于每帧一次渲染，且读到的永远是**上一帧**的值 —— 那就是我们
 * 正在修的「瞬移」本身。
 */
interface DragState {
  /** 正在拖动的指针 ID；null = 空闲（这就是单指锁） */
  pointerId: number | null;
  /** 按下那一刻的球位（唯一基准，全程不改） */
  originBall: { x: number; y: number };
  /** 按下那一刻的屏幕坐标（唯一零点） */
  originScreen: { x: number; y: number };
  /** 按下时的屏幕坐标副本（长按/位移判定用，不受 originScreen 影响） */
  downScreen: { x: number; y: number };
  /** 最后一次收到的屏幕坐标（诊断用） */
  lastScreen: { x: number; y: number };
  /** 本帧待写目标位置（rAF 合并：每帧最多写一次窗口） */
  pending: { x: number; y: number } | null;
  /**
   * 最近一次**已经算出来**的目标位置。
   *
   * 为什么 pending 不够：rAF 回调写完后会把 pending 清空。若抬手恰好落在
   * 「已经写完、下一帧还没来」的间隙里，pending 是 null —— 此时若退回 originBall，
   * 球就会**跳回按下点**。这正是用户说的「松手回弹」，落定必须用这个字段。
   */
  last: { x: number; y: number } | null;
  /** 排队中的 rAF 句柄；null = 当前没有待写帧 */
  rafId: number | null;
  /**
   * Vbeta 一体机：rAF 兜底定时器。一体机 GPU 弱 / 窗口被节流时 rAF 可能几十到上百 ms
   * 才回调一次，手指动了球却不动。超过 FLUSH_FALLBACK_MS 就由定时器兜底写同一份 pending，
   * 两个通道互斥（谁先到谁取消另一个），仍然严格「一次 pending 只写一次」。
   */
  flushTimerId: ReturnType<typeof setTimeout> | null;
  /** 本次拖动生效的阈值（大屏触摸会放宽），全程固定，不允许逐帧变化 */
  threshold: number;
  /** 是否已越过拖动阈值 */
  moved: boolean;
  /** 本次拖动开始时贴的是哪条边（null = 本来就球态）——吸附迟滞要用 */
  fromEdge: Edge | null;
  /** 按下时刻（performance.now） */
  downAt: number;
}

/**
 * 球悬停技能坞的可配置行为映射（v1.1.1）：以 settings.quickActions 为数据源，
 * 按 BallQuickKey 映射到原 SKILLS 的等价行为（保持既有交互），仅当 visible=true 的条目进入坞、
 * 按 order 升序排列：
 * - screenshot → start-screenshot（截图）
 * - quickAsk   → show-minibar（快问；原 SKILLS 'new'）
 * - recent     → **hide-ball（隐藏悬浮球）**（V1.10 N03：原来的「最近对话」改成了「隐藏」）
 * - settings   → show-settings（设置窗）
 * 若 quickActions 为空或无可见项，坞不渲染任何按钮（保持健壮）。
 *
 * V1.10 N03 说明：`recent` 这个 key 名保留（磁盘里的设置仍是它，改名要动 shared/types.ts），
 * 只把**行为**换成隐藏球。唤回入口：托盘菜单「显示悬浮球」、全局快捷键 Ctrl+Alt+B（由主进程提供）。
 */
interface QuickActionEntry {
  key: BallQuickKey;
  label: string;
  Icon: (props: { size?: number }) => ReactNode;
  run: () => void;
}

/**
 * 「隐藏」图标（眼睛 + 斜杠），按 Icons.tsx 的 1.5px 线性规范手写。
 * 为什么不加进 Icons.tsx：那是公共图标库，本轮只允许改动 Ball 相关文件，
 * 就地定义一个私有图标可以避免和别人并发修改同一个文件。
 */
function IconHidden({ size = 16 }: { size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden strokeLinecap="round">
      <path d="M3.5 12s3.2-5 8.5-5 8.5 5 8.5 5-3.2 5-8.5 5-8.5-5-8.5-5Z" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="12" cy="12" r="2.4" stroke="currentColor" strokeWidth="1.5" />
      <path d="M4.5 19.5 19.5 4.5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

const QUICK_ACTIONS: Record<BallQuickKey, QuickActionEntry> = {
  screenshot: { key: 'screenshot', label: '截图提问', Icon: IconScreenshot, run: () => window.aibar.window.command({ cmd: 'start-screenshot' }) },
  quickAsk: { key: 'quickAsk', label: '快问快答', Icon: IconNew, run: () => window.aibar.window.command({ cmd: 'show-minibar' }) },
  recent: {
    key: 'recent',
    label: '隐藏',
    Icon: IconHidden,
    run: () => {
      /**
       * N03：隐藏球走主进程既有的 `hide-ball`（托盘菜单用的是同一条命令，没有新增 IPC）。
       * 顺手弹一条提示 —— 球一旦隐藏，屏幕上就没有任何「它还在」的痕迹了，
       * 老师会以为程序退出了。提示里必须写清两条唤回路径。
       */
      window.aibar.window.command({ cmd: 'hide-ball' });
      void window.aibar.app.toast({
        id: 'ball-hidden-tip',
        kind: 'info',
        title: '悬浮球已隐藏',
        message: '要找回它：右键托盘里的 AiBAR 图标 →「显示悬浮球」，或按 Ctrl+Alt+B。',
        durationMs: 5600,
      });
    },
  },
  settings: { key: 'settings', label: '设置', Icon: IconSettings, run: () => window.aibar.window.command({ cmd: 'show-settings' }) },
};

/** V1.5 主动模式：理科 / 文科科目集合（与 shared/types.SubjectKey 对齐） */
const SCIENCE_SUBJECTS: SubjectKey[] = ['math', 'physics', 'chemistry', 'biology'];
const LIBERAL_SUBJECTS: SubjectKey[] = ['chinese', 'english', 'politics', 'history', 'geography'];
const SUBJECT_NAMES: Record<SubjectKey, string> = {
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

/** classisland 灵动岛区域：主屏顶部居中水平条（宽约 360、高约 48） */
const ISLAND_W = 360;
const ISLAND_H = 48;

/* =============================================================
 * v1.8.1 / D4：concatSamples / writeAscii / encodeWav 三个纯函数已整体搬到
 * `../features/speech/wav.ts`，供 Composer 语音输入复用（函数体一字未改）。
 * 球听声行为不变，仅改为从新位置 import。
 * ============================================================= */

/** 「高见」启发式：命中关键词，或任意非空文本（讲课现场无法保证句式，宁多勿漏） */
function isInsight(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  const keywords = ['我觉得', '我认为', '答案', '应该', '发现', '我想', '是不是', '因为', '所以', '老师'];
  return keywords.some((k) => t.includes(k)) || t.length >= 2;
}

export function Ball(): ReactNode {
  const [hovered, setHovered] = useState(false);
  const [status, setStatus] = useState<BallStatusState>('idle');
  const [edge, setEdge] = useState<Edge | null>(null);
  const [dropActive, setDropActive] = useState(false);
  /** 拖动中（位移超过阈值后置位）：球做轻微放大 + 影子浮起，松手经 transition 平滑回落 */
  const [dragging, setDragging] = useState(false);
  /**
   * 按下态（V1.10）：从 pointerdown 到抬起/取消。
   * 触摸屏没有 hover，`:hover` 在手指下既不稳定也不及时 ——
   * 所以「按下去要有反馈」只能由数据属性驱动（data-pressed），
   * 与 data-dragging 一起构成唯一的视觉状态源。
   */
  const [pressed, setPressed] = useState(false);
  /**
   * V1.10 N02：收起动画期间继续挂载快捷条。
   * 直接卸载 = 瞬间消失，触摸下会显得「按钮凭空没了」；多挂 160ms 让淡出走完。
   * 期间 `pointer-events: none`（见 Ball.css），不会挡住紧接着的点击。
   */
  const [dockHeld, setDockHeld] = useState(false);
  /**
   * v1.2「让球活过来」——情绪光。
   * 不看字就知道该不该信：thinking=思考中弧慢转；confident=回答自信弧饱满；
   * uncertain=拿不准弧变虚；error=出错彗点变灰。
   */
  const [emotion, setEmotion] = useState<'idle' | 'thinking' | 'confident' | 'uncertain' | 'error'>('idle');
  /** 完成庆祝：回答流式结束瞬间迸粒子 + 落墨（0.6s / 0.5s，由 styles.css 的动画 token 驱动） */
  const [celebrating, setCelebrating] = useState(false);
  /** 球会「累」：连续追问累计的待处理数，达到阈值后球面浮现极淡气泡 */
  const [pending, setPending] = useState(0);
  /** v1.2 打字同步呼吸：用户在实况窗打字时为 true，球做极轻缩放（几乎不可察，但会感觉它在听） */
  const [typing, setTyping] = useState(false);
  /** v1.2 连续投喂：依次拖入的文字先暂存成「素材包」，点徽标一次性一起问 */
  const [fed, setFed] = useState<string[]>([]);
  /** V1.3 轨道卫星：彗点偶尔脱离弧尾绕球飘一圈再归位 */
  const [satellite, setSatellite] = useState(false);
  /** V1.3 吞咽涟漪：拖拽落球瞬间球面泛起一圈涟漪 */
  const [swallow, setSwallow] = useState(false);
  /** V1.3 首次启动品牌片：弹入 → 落地一颤 → 弧光一笔画出 → 彗点亮起（约 2s，只放一次） */
  const [intro, setIntro] = useState<boolean>(() => {
    try {
      return localStorage.getItem('aibar.intro.v13') === null;
    } catch {
      return false;
    }
  });
  /** V1.3 三态流体变形：挂载后极短一次，让球「长」出来而不是硬出现 */
  const [fluid, setFluid] = useState(true);
  /** V1.5 主动模式运行时状态（主进程计算并广播） */
  const [activeMode, setActiveMode] = useState<ActiveModeState | null>(null);
  /**
   * Valpha-fix5：球窗不再有「图解生成中 / 结果浮层」这两个状态。
   * 3D 实验台是独立窗口，开窗是同步的，球不需要等任何异步回推；
   * 旧状态一旦留着，主进程不再广播 DIAGRAM_READY，球就会永远显示「图解中…」。
   * 徽标 busy 分支因此恒为 false（保留参数是为了不动 ball-badge 的既有契约）。
   */
  const diagramGenerating = false;
  /** V1.5 文科听声：麦克风采集进行中（驱动「听声」视觉态） */
  const [listening, setListening] = useState(false);
  /** V1.7-1 打盹：60s 无鼠标移动/按键后为 true；由 data-dozing 驱动 CSS，JS 不逐帧改样式 */
  const [dozing, setDozing] = useState(false);
  /** V1.7-4 彗尾：同时在场 ≤12 个 */
  const [trails, setTrails] = useState<TrailDot[]>([]);
  /** V1.8.6 首次悬停图解：是否已看过（只读一次 localStorage；读不到时按「已看过」处理，宁可不弹也不要每次烦人） */
  const [guideSeen, setGuideSeen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(ZONE_GUIDE_KEY) !== null;
    } catch {
      return true;
    }
  });
  /** V1.8.6 图解是否在场（4.8s 后自动淡出并卸载） */
  const [guideOpen, setGuideOpen] = useState(false);
  /** V1.8.6 图解自动消失定时器 */
  const guideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** V1.7-6 换材质仪式：>0 时挂载暗幕节点，key 变化即重播一次性动画 */
  const [ritualKey, setRitualKey] = useState(0);
  /** 球本体的 DOM 引用：拖拽落点（四象限 / 球心球缘）需要它的几何 */
  const ballElRef = useRef<HTMLDivElement | null>(null);
  /** 甩一甩清空的摆动追踪（方向反转次数 + 时间窗 + 累计摆幅，防止正常拖动误触） */
  const shakeRef = useRef<{ dir: number; reversals: number; t0: number; swing: number }>({
    dir: 0,
    reversals: 0,
    t0: 0,
    swing: 0,
  });
  /** 上次甩一甩真正触发 new-session 的时刻（≥ SHAKE_COOLDOWN_MS 的冷却，防触摸抖动连建会话） */
  const lastShakeAtRef = useRef(0);
  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * V1.10 N02：快捷条在触摸下的空闲收起定时器。
   * 触摸没有 hover，`mouseleave` 永远不会来 —— 手指离开屏幕后快捷条会一直挂着，
   * 挡住下面的内容。这里用「2.5s 内没有任何指针输入」当作「人已经走开了」。
   */
  const quickbarTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 最近一次指针输入的类型（鼠标 / 触摸 / 笔）——触摸才启用空闲收起 */
  const lastPointerTypeRef = useRef<string>('mouse');
  /** hovered 的镜像：窗口级监听挂在 [] 上，闭包里读不到最新 state */
  const hoveredRef = useRef(false);
  hoveredRef.current = hovered;
  /** V1.7-1 打盹：最近一次输入的时刻；dozing 镜像（供事件回调无重渲染读取） */
  const lastInputRef = useRef<number>(Date.now());
  const dozingRef = useRef(false);
  /** V1.7-4 彗尾自增 id 与待清理定时器集合（卸载/停止移动时全部清掉，杜绝泄漏） */
  const trailIdRef = useRef(0);
  const trailTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const lastTrailRef = useRef(0);
  /** V1.7-6 上一次的材质，用于只在「变化」时触发仪式（首次挂载不播） */
  const prevMaterialRef = useRef<BallMaterial | null>(null);
  /** 拖动松手拦截标记：拦截「拖动后浏览器补发的 click」（球态/细线态共用） */
  const justDraggedRef = useRef(false);
  /**
   * V1.8.7 按下手势快照：位置 + 时刻。
   * 用于区分「点击」与「长按/拖动」——判定规则见 features/ball/gesture.ts。
   */
  const pressRef = useRef<{ x: number; y: number; t: number } | null>(null);
  /** V1.9：拖动进行中（ref 版，供 mousemove / hover 逻辑同步读取，不等 React 渲染） */
  const dragActiveRef = useRef(false);
  /**
   * 球体位置（V1.9 唯一的几何真源）：**球在屏幕上的左上角**。
   * 窗口位置 = 球位置 − 球在窗内偏移（偏移只可能是 0 或 DOCK_H，见 dockSide）；
   * 拖拽基准、停靠判定、解除停靠落点、高光球心一律读它，不再读 window.screenX/screenY。
   */
  const ballPosRef = useRef<{ x: number; y: number }>({ x: INITIAL_BALL_POS.x, y: INITIAL_BALL_POS.y });
  /**
   * 坞朝向（球在屏幕上半部 → 'below' 坞朝下；下半部 → 'above' 坞朝上）。
   * 只在创建 / 拖动结束 / 贴边时改变，悬停期间保持不变。
   */
  const [dockSide, setDockSide] = useState<'below' | 'above'>(INITIAL_DOCK_SIDE);
  /** 主进程下发的真实窗口原点（球窗不一定等于球位置，坞朝上时差一个 DOCK_H） */
  const [winOrigin, setWinOrigin] = useState<{ x: number; y: number }>(INITIAL_WIN_ORIGIN);
  /**
   * V1.8.7：球**当前所在那块屏**的真实工作区（主进程下发）。
   * 渲染层自己只有 `window.screen.avail*`（主屏口径），多屏下副屏的屏幕坐标系与之
   * 不一致，用它判定吸附必然出错。这里存一份 ref 供拖动结束的判定同步读取
   * （拖动结束的回调不在 React 渲染路径里，用 state 会读到上一帧的旧值）。
   */
  const workAreaRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const setWorkArea = (wa: { x: number; y: number; width: number; height: number }): void => {
    workAreaRef.current = wa;
  };
  /**
   * V1.10 拖动状态机 —— **整个拖动过程唯一的写入者**。
   *
   * 为什么用 ref 而不是 state：pointermove 与 rAF 回调必须同步读到最新值，
   * 等 React 渲染完再读就已经晚了一帧（那一帧的写就是「跳一下」）。
   *
   * 关键字段：
   * - `pointerId`：单指锁。非 null 表示已有一次拖动在进行，第二根手指一律忽略；
   * - `originBall`：按下那一刻的球位（**唯一基准**，全程不改）；
   * - `originScreen`：按下那一刻的屏幕坐标（唯一零点）；
   * - `pending`：本帧待写的目标位置（rAF 合并，每帧最多写一次）；
   * - `moved`：是否已越过拖动阈值（决定松手是「点击」还是「放球」）。
   */
  const dragRef = useRef<DragState>({
    pointerId: null,
    originBall: { x: 0, y: 0 },
    originScreen: { x: 0, y: 0 },
    downScreen: { x: 0, y: 0 },
    lastScreen: { x: 0, y: 0 },
    pending: null,
    last: null,
    rafId: null,
    flushTimerId: null,
    threshold: dragThreshold('mouse'),
    moved: false,
    fromEdge: null,
    downAt: 0,
  });
  /** 写入锁截止时刻：松手提交后 `WRITE_LOCK_MS` 内，任何位置回写一律丢弃 */
  const writesLockedUntilRef = useRef(0);
  /** Vbeta：最近一次判为掌触的时刻 + PALM_SUPPRESS_MS，用来吃掉随后补发的 click */
  const palmUntilRef = useRef(0);
  /**
   * 本次拖动产生的序号：每次 startDrag 自增。
   * DOCK_CHANGED 回写只认「序号 == 当前拖动」的写入回执，把上一轮迟到的旧帧挡在回写之外。
   */
  const dragSeqRef = useRef(0);
  /** 本渲染层最近一次主动发起的位置写入（所属拖动序号 + 位置）；startDrag 时清空 */
  const selfWriteRef = useRef<{ seq: number; x: number; y: number } | null>(null);
  /** 最近一次 pointerup 时刻：松手后 RELEASE_GUARD_MS 内是「刚松手」回写守卫窗口 */
  const lastDragEndAtRef = useRef(0);
  /** 延迟吸附定时器（松手后 `SNAP_DELAY_MS` 才吸一次；拖动中绝不实时吸附） */
  const snapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 已由 pointerup 自己触发过动作 → 浏览器随后补发的 click 必须吃掉（否则一次抬手动作两次） */
  const swallowClickRef = useRef(false);
  /** 最近一次提交的位置与时刻（写入锁期内用来识别「迟到的旧几何」） */
  const committedRef = useRef<{ x: number; y: number; at: number } | null>(null);
  /**
   * V1.9.1 穿透状态镜像（与主进程一致的最近一次值；null = 尚未对齐，第一次一定下发）。
   * 由两处共同维护：本组件下发后写入 + 主进程 `BALL_CLICK_THROUGH` 广播校正。
   * 为什么必须双向：主进程会在 hide/show、显示器变化、贴边/解除贴边等时刻**强制**回穿透，
   * 若镜像只由本地写，渲染层会误以为「我已经发过穿透以外的值」而不再纠正，永久卡死。
   */
  const throughRef = useRef<boolean | null>(null);
  /** V1.9.1 连续未命中次数（球缘防抖；命中即清零） */
  const missRef = useRef(0);

  const dockToLine = useSettingsStore((s) => s.settings?.dockToLine ?? true);
  /** v1.1.1：技能坞数据源（过滤可见 + 按 order 排序）；球直径 / 透明度来自个性化设置 */
  const quickActions = useSettingsStore((s) => s.settings?.quickActions ?? []);
  const ballSize = useSettingsStore((s) => s.settings?.ballSize ?? 96);
  const ballOpacity = useSettingsStore((s) => s.settings?.ballOpacity ?? 1);
  /** V1.7-6 材质仪式：材质令牌由 settings-store 写入 documentElement.dataset.ballMaterial（CSS 消费） */
  const ballMaterial = useSettingsStore((s) => s.settings?.ballMaterial ?? 'obsidian');
  /** V1.5：classisland 兼容 / 主动模式禁用拖动 / 语音识别 / PPT 授权 */
  const classIslandCompat = useSettingsStore((s) => s.settings?.classIslandCompat ?? false);
  const activeModeDisableDrag = useSettingsStore((s) => s.settings?.activeModeDisableDrag ?? false);
  // fix4：老配置缺这个字段时按「开」处理（与 DEFAULT_SETTINGS 对齐）；显式 false 仍然关得掉
  const voiceRecognitionEnabled = useSettingsStore((s) => s.settings?.voiceRecognition?.enabled ?? true);
  const pptAuthorized = useSettingsStore((s) => s.settings?.pptAuthorized ?? false);
  /** fix20 / F：点球判据诊断带，默认关闭；开启后显示三个判据灯与本次落点结论 */
  const ballDiagStrip = useSettingsStore((s) => s.settings?.ballDiagStrip === true);
  const [ballDiag, setBallDiag] = useState<BallDiagPayload | null>(null);

  /** 由 settings.quickActions 推导实际渲染的坞按钮（仅 visible，按 order 升序） */
  const dockActions: QuickActionEntry[] = quickActions
    .filter((q) => q.visible)
    .sort((a, b) => a.order - b.order)
    .map((q) => QUICK_ACTIONS[q.key]);

  // —— V1.5 主动模式派生态 ——
  const isActive = !!activeMode?.active;
  /** fix4：便携版 ClassIsland 常读不到科目，主动模式的 subject 恒 null，文科麦永远不会开。
   *  这里订阅课表运行时状态作为科目/相位的第二来源（下方 quiet effect 会写它）。 */
  const [scheduleRuntime, setScheduleRuntime] = useState<{
    subject: SubjectKey | null;
    phase: string | null;
  }>({ subject: null, phase: null });
  const subject = activeMode?.subject ?? scheduleRuntime.subject;
  const isScience = subject !== null && SCIENCE_SUBJECTS.includes(subject);
  const isLiberal = subject !== null && LIBERAL_SUBJECTS.includes(subject);
  const questionDetected = !!activeMode?.questionDetected;
  /**
   * V1.8.7：图解入口是否可用。
   *
   * 旧口径是 `isScience`（课表科目属理科）。但图解**不需要课表** ——
   * 屏幕上的 PPT / 希沃白板里已经写着是什么题，视觉模型自己看得懂。
   * 于是「主动模式开着 + 没有课表科目」（检测型触发的典型状态）时图解也该能用，
   * 否则没装 ClassIsland 的老师完全用不了这个功能。
   *
   * 现在的口径：
   * - 有课表科目 → 按它判断（文科不给理科图解，保持原语义）；
   * - 无课表科目 → 只要主动模式开着就给入口，学科交给视觉模型判断。
   */
  const canDiagram = isActive && (subject === null || isScience);
  /** 主动模式禁用日常拖动：锁定拖拽与光标（点击 / 听声 / 图解仍可用） */
  const dragDisabled = activeModeDisableDrag && isActive;

  /** V1.8.6 收起图解并清掉自动消失定时器（鼠标移出 / 开始拖动 / 停靠变化时调用） */
  function closeZoneGuide(): void {
    if (guideTimerRef.current !== null) {
      clearTimeout(guideTimerRef.current);
      guideTimerRef.current = null;
    }
    setGuideOpen(false);
  }

  /**
   * V1.8.6 首次悬停图解：整个使用周期只出现一次。
   *
   * 为什么挂在 onMouseEnter 的去抖回调里：那段逻辑已经决定了「鼠标真的停稳在球上」，
   * 图解只在那一刻有意义；另起一套定时器会和坞展开时机错位，看起来像两次弹跳。
   * 贴边细线态（edge）没有三区可点，此时不消费这个一次性标记 —— 老师把球拖回桌面后仍能看到。
   */
  function maybeShowZoneGuide(): void {
    if (guideSeen || edge) return;
    setGuideSeen(true); // 标记即落盘（见下方 effect），保证「只显示一次」
    setGuideOpen(true);
    if (guideTimerRef.current !== null) clearTimeout(guideTimerRef.current);
    guideTimerRef.current = setTimeout(() => {
      guideTimerRef.current = null;
      setGuideOpen(false);
    }, ZONE_GUIDE_MS);
  }

  function clearHoverTimers(): void {
    if (enterTimerRef.current !== null) {
      clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
    if (leaveTimerRef.current !== null) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }

  /* =============================================================
   * V1.10 N02：快捷条在触摸下的三条收起路径
   *
   * 触摸没有 hover，原来的 `mouseleave` 永远不会触发 —— 手指离开屏幕后
   * 快捷条一直挂在那儿挡内容。三条路径缺一不可：
   *   ① 指针按在「球 / 快捷条」以外 → 立刻收；
   *   ② 触摸且 2.5s 内没有任何 pointerdown / pointermove → 收（每次输入重置）；
   *   ③ 窗口失焦（切到别的应用）→ 收。
   * 鼠标路径保持原样：仍由 mouseleave + 280ms 去抖收，且不启用空闲计时。
   * 收起只切 CSS（160ms 淡出），**不改窗口尺寸**（改尺寸会触发重排与穿透抖动）。
   * ============================================================= */

  /** 清掉空闲收起定时器 */
  function clearQuickbarIdle(): void {
    if (quickbarTimerRef.current !== null) {
      clearTimeout(quickbarTimerRef.current);
      quickbarTimerRef.current = null;
    }
  }

  /** 重新计时：触摸下 2.5s 无输入就收起快捷条 */
  function armQuickbarIdle(): void {
    clearQuickbarIdle();
    quickbarTimerRef.current = setTimeout(() => {
      quickbarTimerRef.current = null;
      setHovered(false);
    }, QUICKBAR_IDLE_MS);
  }

  function resetInteraction(): void {
    clearHoverTimers();
    clearQuickbarIdle();
    setHovered(false);
    setDropActive(false);
    closeZoneGuide();
  }

  /**
   * 鼠标是否落在「球 + 坞」这条竖带里（V1.9）。
   * 球窗现在是大窗（至少 280×176），球只占左上角一小块：若整窗都算悬停，
   * 鼠标从球右侧那片透明区掠过（离球上百像素）也会把坞弹出来，像「自己乱弹」。
   * 这里按球的 DOM 矩形算出「球本体 + 坞区」的包围框，只认这一块。
   */
  function pointerInBallColumn(x: number, y: number): boolean {
    if (edge) return true; // 细线态：12px 热区就是全部
    const slot = ballElRef.current;
    if (!slot) return true; // 还没挂载：不拦（宁可多开一次坞，也别让球「悬停没反应」）
    const r = slot.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return true;
    const pad = 8;
    const halfW = Math.max(ballSize, DOCK_CONTENT_W) / 2;
    const cx = r.left + r.width / 2;
    const top = dockSide === 'below' ? r.top : r.top - DOCK_H;
    const bottom = dockSide === 'below' ? r.bottom + DOCK_H : r.bottom;
    return x >= cx - halfW - pad && x <= cx + halfW + pad && y >= top - pad && y <= bottom + pad;
  }

  /* =============================================================
   * V1.9.1 球窗点击穿透：判定 + 下发（全部逻辑集中在这四个函数里）
   *
   * 纪律：
   * 1) 判定只用 DOM 命中（elementFromPoint + closest），不自己算屏幕坐标；
   * 2) 下发前与镜像比对，状态没变不发（mousemove 每秒可达数百次，不能每次都过 IPC）；
   * 3) 任何异常/不确定都按**穿透**处理 —— 穿透是安全态（桌面必须能点）。
   * ============================================================= */

  /**
   * 指针（窗口内 CSS px）是否落在可交互物上。
   *
   * 为什么用 clientX/clientY 而不是 screenX/screenY：`elementFromPoint` 要的就是视口坐标，
   * 而 clientX/clientY 与它同源（同一个渲染进程、同一套 DPI 变换）。用屏幕坐标自己减窗口原点
   * 再算，等于把「窗口位置回读时差 + 多屏偏移 + 缩放比」三个误差源重新引进来。
   */
  function hitInteractive(x: number, y: number): boolean {
    // 需求 3：拖拽期间强制可交互 —— 指针会移出球体范围（甚至移出窗口），此时不能按命中判
    if (dragActiveRef.current) return true;
    try {
      const el = document.elementFromPoint(x, y);
      if (!el) return false; // 落在窗口可视区之外（拖到窗外松手就是这个分支）
      return el.closest(INTERACTIVE_SELECTOR) !== null;
    } catch {
      // 判定本身异常（极端情况下的布局异常）→ 按穿透，宁可少吃一次点击也不让桌面点不动
      return false;
    }
  }

  /**
   * 把穿透状态下发给主进程（与镜像一致时直接返回）。
   *
   * 失败处理：调用同步抛错时把镜像置空（null），保证**下一次判定必定重发**，
   * 绝不让「本地以为发过了」这种镜像过期挡住后续纠正。
   */
  function pushClickThrough(through: boolean, reason: string): void {
    if (throughRef.current === through) return;
    throughRef.current = through;
    try {
      void window.aibar.window.setClickThrough(through, reason).catch(() => undefined);
    } catch {
      throughRef.current = null;
    }
  }

  /**
   * 按指针位置判定并下发（穿透 = 未命中）。
   *
   * `immediate` 决定「未命中」要不要等第二次采样：
   * - false（默认，mousemove 用）：连续 `CLICK_THROUGH_MISS_LIMIT` 次未命中才穿透 ——
   *   球缘上来回划时不做无谓的 IPC 往复；
   * - true（拖拽结束 / mouseup 这类**离散**事件用）：一次未命中立刻穿透。
   *   这两条路径之后可能再也不会有 mousemove（松手在窗外就是），等第二次采样就等于卡死。
   */
  function syncClickThroughAt(x: number, y: number, reason: string, immediate = false): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      forceClickThrough(`${reason}-bad-coord`);
      return;
    }
    if (hitInteractive(x, y)) {
      missRef.current = 0;
      pushClickThrough(false, reason);
      return;
    }
    missRef.current += 1;
    if (!immediate && missRef.current < CLICK_THROUGH_MISS_LIMIT) return;
    missRef.current = 0;
    pushClickThrough(true, reason);
  }

  /** 无条件恢复穿透（离开窗口 / 失焦 / 隐藏 / 拖拽结束在窗外 / 图解收起 / 卸载） */
  function forceClickThrough(reason: string): void {
    missRef.current = 0;
    pushClickThrough(true, reason);
  }

  function onMouseEnter(e: React.MouseEvent): void {
    /**
     * V1.0.0-alpha 审查查出的问题：原先**先** `clearHoverTimers()` 再判球列、判不过就 return。
     *
     * 后果：坞已展开 → 鼠标快速移出窗口到桌面 → 280ms 内移回窗口但落在球右侧的透明区
     * （球列只有 cx ± 56，窗口宽 280，右侧一大片都算"窗外"）——
     * leave 定时器被清掉、又没重建任何定时器 → **坞一直挂着不缩**，直到指针再次完整离开窗口。
     *
     * 修法：只在「真的进入球列」时才清 timers；判不过时保留 leave 定时器让它照常把坞收掉。
     */
    if (!pointerInBallColumn(e.clientX, e.clientY)) return;
    clearHoverTimers();
    enterTimerRef.current = setTimeout(() => {
      enterTimerRef.current = null;
      setHovered(true);
      // V1.10 N02：触摸路径下坞一旦展开就开始空闲计时（鼠标不启用，行为完全不变）
      if (lastPointerTypeRef.current !== 'mouse') armQuickbarIdle();
      // V1.8.6：坞展开的同一时刻顺带放一次图解（同一段去抖，不另起一套时机）
      maybeShowZoneGuide();
    }, 100);
  }

  /**
   * 窗内移动兜底（V1.9）：mouseenter 只在「进入窗口」时触发一次，
   * 从球旁边的透明区进来再挪到球上就不会再触发。这里补一次判断，
   * 让「先划进空白、再移到球上」也能正常展开坞。
   * 拖动期间一律跳过（否则拖到哪坞就跟到哪弹出来）。
   */
  function onRootMouseMove(e: React.MouseEvent): void {
    if (dragActiveRef.current || hovered || enterTimerRef.current !== null) return;
    if (!pointerInBallColumn(e.clientX, e.clientY)) return;
    onMouseEnter(e);
  }

  function onMouseLeave(): void {
    clearHoverTimers();
    clearQuickbarIdle(); // 鼠标移出即收（原行为），不需要再等空闲计时
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null;
      setHovered(false);
      // 球窗随坞一起缩回原尺寸，图解放在球外，留着会被窗口裁成半张 → 同步收起
      closeZoneGuide();
    }, edge ? 700 : 280);
  }

  /**
   * V1.10 N02 的三条窗口级收起路径（触摸专用语义 + 通用兜底）。
   *
   * 为什么挂在 window 的**捕获**阶段：坞里的按钮、球体自己都会 `stopPropagation`，
   * 冒泡阶段收不到「按在别处」这个信号；捕获阶段一定先到，不会被任何子元素吞掉。
   */
  useEffect(() => {
    const insideQuickArea = (target: EventTarget | null): boolean => {
      const el = target as Element | null;
      if (!el || typeof el.closest !== 'function') return false;
      return el.closest('.aibar-ball-slot, .aibar-skills-dock') !== null;
    };
    const onPointerDown = (e: PointerEvent): void => {
      lastPointerTypeRef.current = e.pointerType || 'mouse';
      // ① 按在「球 + 快捷条」以外 → 立刻收起（不等 280ms 去抖，触摸下手已经离开）
      if (!insideQuickArea(e.target)) {
        clearQuickbarIdle();
        setHovered(false);
        return;
      }
      // ② 触摸下任何按下都重置空闲计时
      if (e.pointerType !== 'mouse' && hoveredRef.current) armQuickbarIdle();
    };
    const onPointerMove = (e: PointerEvent): void => {
      lastPointerTypeRef.current = e.pointerType || lastPointerTypeRef.current;
      if (e.pointerType !== 'mouse' && hoveredRef.current) armQuickbarIdle();
    };
    // ③ 窗口失焦（切到别的应用 / 最小化）→ 收起，回来时不会挂着一排按钮
    const onBlur = (): void => {
      clearQuickbarIdle();
      setHovered(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('blur', onBlur);
      clearQuickbarIdle();
    };
  }, []);

  /**
   * V1.6：右键弹出与系统托盘「完全一致」的原生菜单。
   * 托盘是 Electron 原生 Menu，要做到菜单项与行为一致，渲染层不能另画一套 DOM 菜单，
   * 只能发 IPC 请主进程按同一份菜单模板弹出（window.aibar.app.showContextMenu）。
   *
   * V1.9：**只有右键落在球体上才弹**。球窗现在是大窗，窗里有一大片透明区与坞空白处，
   * 旧实现整窗都响应右键 —— 点在空白处也弹菜单，像「点哪都算右键」。
   * 判定方式：事件目标的真实 DOM 必须落在球体元素内（细线态则整个 12px 热区都是球）。
   */
  function onContextMenu(e: React.MouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    const target = e.target as Node | null;
    const onBall = edge
      ? true // 细线态：热区里只有细线本体，整条都算球
      : !!ballElRef.current && !!target && ballElRef.current.contains(target);
    if (!onBall) return; // 坞空白处 / 窗口透明区：不弹菜单
    void window.aibar.app.showContextMenu();
  }

  // —— V1.8.7 手势：球本体左键任何位置都只做一件事（打开/聚焦聊天主窗） ——
  /** 记录按下的起点与时刻；抬起时据此区分「点击」与「长按/拖动」。 */
  function beginPress(e: React.PointerEvent): void {
    if (e.button !== 0) {
      pressRef.current = null;
      return;
    }
    pressRef.current = { x: e.screenX, y: e.screenY, t: performance.now() };
  }

  /**
   * 球本体左键（Valpha-fix11 改回「按模式分流」）。
   *
   * 历史：fix4 起不管主动模式开没开，点球一律触发图解 / 实验台；fix5 改成一律 `open-lab`。
   * 这对「上课时想立刻看演示」是顺的，但对平时只想问一句的老师就是一记闷棍 ——
   * 他点了球，屏幕右侧冒出实验台，还顺手把主动模式打开了。
   * 老师原话：「非主动模式下面点击球应该弹出实况窗，你怎么弹出的是实验台？」
   *
   * 现在渲染层只发**语义命令** `ball-tap`，由主进程按**实时** activeMode 分流：
   * 开着 → 实验台（按题生成）；关着 → 实况窗。这里刻意不读本地的 activeMode 副本 ——
   * 它是订阅来的，窗口刚挂载时还没回来，会做出「明明在上课却开了聊天窗」的错判。
   *
   * V1.10：动作已由 `pointerup`（emitTap）发出，这里只保留「非指针来源的 click」
   * （脚本合成点击 / 未来的键盘激活）作为兜底，并用 `swallowClickRef` 吃掉
   * 每次抬手后浏览器补发的那个 click —— 否则一次抬手会触发两次。
   */
  function onBallClick(e: React.MouseEvent): void {
    // Vbeta 一体机：掌触被 startDrag 拒绝后，浏览器仍会补发一个 click，必须一并吃掉
    if (performance.now() < palmUntilRef.current) return;
    if (swallowClickRef.current) {
      swallowClickRef.current = false;
      return;
    }
    if (justDraggedRef.current) {
      justDraggedRef.current = false;
      return;
    }
    const p = pressRef.current;
    const gesture = classifyGesture({
      downX: p?.x ?? e.screenX,
      downY: p?.y ?? e.screenY,
      upX: e.screenX,
      upY: e.screenY,
      durationMs: p ? performance.now() - p.t : 0,
      moved: false,
      cancelled: false,
    });
    if (!shouldTriggerClick(gesture, false)) return;
    pressRef.current = null;
    // 点整个球 = 一次「球点击」意图；开实验台还是开实况窗由主进程按实时主动模式决定
    window.aibar.window.command({ cmd: 'ball-tap' });
  }

  // —— V1.7-4 彗尾 ——
  /** 清空全部彗尾与其定时器（松手 / 卸载时调用，保证不残留、不泄漏） */
  function flushTrails(): void {
    trailTimersRef.current.forEach((t) => clearTimeout(t));
    trailTimersRef.current.clear();
    setTrails((prev) => (prev.length === 0 ? prev : []));
  }

  /** 在彗点上一次所在的位置（相对球心的 px 偏移）生成一颗短命光点 */
  function spawnTrail(x: number, y: number): void {
    const now = performance.now();
    if (now - lastTrailRef.current < TRAIL_INTERVAL_MS) return; // 节流：60ms 一颗
    lastTrailRef.current = now;
    trailIdRef.current += 1;
    const id = trailIdRef.current;
    setTrails((prev) => [...prev, { id, x, y }].slice(-TRAIL_MAX));
    const timer = setTimeout(() => {
      trailTimersRef.current.delete(timer);
      setTrails((prev) => prev.filter((t) => t.id !== id));
    }, TRAIL_LIFE_MS);
    trailTimersRef.current.add(timer);
  }

  /**
   * V1.9：摇一摇清空**首次成功触发**后提示一次（用 localStorage 记只看一次）。
   * 手势本身保留（见 startDrag 里的摆动判定），只是过去「清空了但没人知道这是设计」——
   * 老师可能以为是自己把球拖坏了。提示里同时告知可在设置里关掉。
   * 隐私模式写不进 localStorage 时本次照常提示（宁可多提示一次，也不要静默）。
   */
  function maybeTipShakeClear(): void {
    try {
      if (localStorage.getItem(SHAKE_TIP_KEY) !== null) return;
      localStorage.setItem(SHAKE_TIP_KEY, '1');
    } catch {
      /* 存储被禁：忽略，仍然提示 */
    }
    void window.aibar.app.toast({
      id: 'ball-shake-clear-tip',
      kind: 'info',
      title: '摇一摇，清空了',
      message: '刚才左右摇两下 = 清空当前输入。不想用这个手势，可在「设置 → 悬浮球」里关掉。',
      durationMs: 5600,
    });
  }

  /**
   * 按下点是否真的落在球上（V1.8.4 / V1.9）。
   * 为什么必须判：球窗是**大窗**（ballSize + DOCK_H 高、至少 280 宽），坞外的透明区很大。
   * 旧实现对「按在透明区」也启动拖动，锚点却按球的位置算 —— 于是球瞬间跳开一段位移，
   * 用户看到的就是「一拖就偏离」。细线态没有球槽，整条热区都是球，直接放行。
   */
  function pressedOnBall(e: React.PointerEvent): boolean {
    const root = e.currentTarget as HTMLElement;
    const slot = root.querySelector('.aibar-ball-slot');
    if (!slot) return true;
    const r = slot.getBoundingClientRect();
    // 留 2px 容差：球的 hover 浮起有轻微缩放，边界上偶尔差零点几像素
    const pad = 2;
    return (
      e.clientX >= r.left - pad &&
      e.clientX <= r.right + pad &&
      e.clientY >= r.top - pad &&
      e.clientY <= r.bottom + pad
    );
  }

  // —— 窗口拖动（V1.10 / touch-v2：单事件源 + 指针锁 + 单帧单写 + 纯增量）——
  //
  // 这一段是用户投诉「拖动随机瞬移 / 松手回弹 / 收边拖回失效」的正面修复。改之前先读五条铁律：
  //
  // 1) **单事件源**：只吃 Pointer Events。同一元素上绝不再挂 mousedown/mousemove/mouseup ——
  //    触摸会先派发 pointerdown 再补发兼容 mouse 事件，两套监听就是两个写入者，
  //    两个基准各算各的，必然瞬移。
  // 2) **指针锁**：`activePointerId` 只有一个。第二根手指的 down/move/up 一律早退
  //    （双指各开一条链时球会以双倍速度乱飘）。
  // 3) **单帧单写**：位置只经 rAF 合并后写一次。pointermove 里严禁直接写窗口 ——
  //    1000Hz 指针 = 每秒上千次 setBounds，主进程排队后写延迟抖动，看起来就是「跟不上/乱飘」。
  // 4) **纯增量**：`target = originBall + (current − originScreen)`。没有速度预测、没有惯性、
  //    没有 lerp。低采样率（触摸常见 30–90Hz）下任何预测都必然过冲，松手回弹就是它。
  // 5) **写入锁**：pointerup 提交后 `WRITE_LOCK_MS` 内，任何位置回写一律丢弃（含在途 rAF）。
  function startDrag(e: React.PointerEvent): void {
    const d = dragRef.current;
    // —— 闸门（顺序写死：先判断能不能拖，再动任何状态）——
    if (d.pointerId !== null) return; // 单指锁：已有一次拖动在进行
    /**
     * Vbeta 一体机：掌 / 指根误触。
     *
     * 大屏上老师讲课时手掌常压到球所在的屏幕区域，驱动报出来的接触椭圆
     * 比指尖大一个数量级。若不拦，这一下会被当成「点球」弹出实验台，
     * 或者把悬浮球拖走——课上最难解释的一类「我没碰它怎么自己动了」。
     * 早退后本次手势完全不挂 up 监听，也就不会走 emitTap；随后浏览器补发的
     * click 由 onBallClick 开头的 palmUntil 守卫吃掉。
     */
    if (isPalmTouch(e.pointerType, e.width, e.height, ballSize)) {
      palmUntilRef.current = performance.now() + PALM_SUPPRESS_MS;
      logDrag('drag:palm-reject', {
        pointerType: e.pointerType,
        contact: Math.round(Math.max(e.width, e.height)),
        ballSize,
      });
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return; // 只认左键（触摸的 button 恒为 0）
    if (e.isPrimary === false) return; // 非主指针不参与
    if (dragDisabled) return;
    /**
     * 取消上一轮排队中的延迟吸附。
     *
     * 为什么必须在按下时取消：吸附是松手后 120ms 才执行的。老师拖完一处、0.1s 内
     * 立刻再拖（连续微调很常见）时，上一轮的定时器会在**新拖动进行中**触发 ——
     * 球在半路突然被吸成细线，随后又跟着手指出来：表现就是「拖着拖着跳一下」。
     */
    if (snapTimerRef.current !== null) {
      clearTimeout(snapTimerRef.current);
      snapTimerRef.current = null;
    }
    const fromEdge = edge;
    if (!fromEdge && !pressedOnBall(e)) {
      // 按在窗口透明区（坞外）：不拖，顺手把坞收起来（否则会像「点了没反应」）
      setHovered(false);
      return;
    }

    const el = e.currentTarget as HTMLElement;
    /**
     * 指针捕获：捕获后即使指针移出窗口，pointermove/up 仍然送到这个元素。
     * 捕获失败也不致命 —— 下面同时把监听挂在 window 上（两条路都收得到）。
     */
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* 部分环境不支持捕获：退化为 window 监听 */
    }

    const down = { x: e.screenX, y: e.screenY };
    /**
     * 脱离规则（V1.10）：**按下即脱离**。
     * 细线态按下时立刻变回球，并把球心对准触点（主进程夹取后 ≤1 帧补偿）——
     * 不再用「移动超过 40px 才脱离」：那段死区里用户看到的是「一条细线在飘」。
     */
    const originBall = fromEdge
      ? clampToWorkArea({ x: down.x - ballSize / 2, y: down.y - ballSize / 2 }, ballSize, currentWorkArea())
      : readCachedBallPos();

    /**
     * Vbeta 一体机：阈值按「屏幕宽度（DIP）+ 指针类型」一次算定，整次拖动固定。
     * 1920 DIP 以上的大屏触摸放宽到 12 DIP，避免指腹落点抖动把轻点判成拖动；
     * 鼠标 / 小屏触摸仍是原值，探针与既有回归不受影响。
     */
    d.threshold = dragThreshold(e.pointerType, isLargeScreenTouch(currentWorkArea().width, e.pointerType));
    d.pointerId = e.pointerId;
    d.originBall = originBall;
    d.originScreen = down;
    d.downScreen = down;
    d.lastScreen = down;
    d.pending = null;
    d.last = null;
    d.moved = false;
    d.fromEdge = fromEdge;
    d.downAt = performance.now();

    dragActiveRef.current = true;
    // 本次拖动的序号自增，并清掉上一轮的自写入记录：
    // DOCK_CHANGED 回写只认「本次拖动自己发起的写入」的回执，序号不匹配的旧帧一律丢弃。
    dragSeqRef.current += 1;
    selfWriteRef.current = null;
    /**
     * Vbeta-fix13：一轮新的拖动开始，立刻解除上一轮松手时设下的写入锁。
     *
     * 写入锁的本意只是挡住「上一次 pointerup 之后迟到的旧几何回写」（防松手回弹），
     * 它的有效期 WRITE_LOCK_MS 从上次松手算起。但老师常在上次松手后几百毫秒内立刻
     * 再按下微调（一体机上连续摆位很常见）——此时 pointerId 已经设好、位置真源重新
     * 回到渲染层，若还留着旧锁，flushPending 会把本次拖动前几帧的位置写入一路推迟到
     * 锁过期，表现为「刚按下就拖不动，卡一下才跟手」。
     *
     * 解除写锁不会让回弹回来：DOCK_CHANGED 处理器有 `dragging` 守卫（pointerId 已非空），
     * 拖动期间的迟到广播一律不回写；RELEASE_GUARD + selfReceipt 守卫仍管松手那一刻。
     */
    writesLockedUntilRef.current = 0;
    /**
     * 从按下到抬起之间强制可交互：拖动中指针会离开球体（甚至离开窗口），
     * 那一刻 DOM 命中必然失败 —— 若此时切回穿透，pointermove 就断了，球会「拖一半僵住」。
     */
    missRef.current = 0;
    pushClickThrough(false, 'drag-start');
    setHovered(false); // 拖动即收起技能坞（纯 CSS 态，不再改窗口尺寸）
    clearQuickbarIdle();
    closeZoneGuide();
    flushTrails();
    setPressed(true);

    if (fromEdge) {
      /**
       * Vbeta-fix13：收边拖回「按下即脱离」一步到位——把触点对应的球位 originBall 作为
       * restoreAt 传给主进程，主进程直接把球落到这里（不再按「细线左上角+60」反推）。
       * 旧实现主进程先摆到沿边偏移的位置、这里再 .then(writeBallPos(originBall)) 拽回，
       * 两次 setBounds 之间那一帧就是一体机上肉眼可见的「回弹一下」。现在只有一次落位，
       * 且落点正是手指下方，拖起来第一帧就跟手。
       */
      void window.aibar.window
        .command({
          cmd: 'undock-ball',
          placement: { x: down.x, y: down.y },
          restoreAt: originBall,
        })
        .catch(() => undefined);
    }

    logDrag('drag:start', {
      pointerType: e.pointerType,
      pointerId: e.pointerId,
      x: Math.round(down.x),
      y: Math.round(down.y),
      baseX: Math.round(originBall.x),
      baseY: Math.round(originBall.y),
      edge: fromEdge ?? null,
      threshold: d.threshold,
    });

    /** 彗尾滞后量：上一采样点的球位（只做视觉，不参与位置计算） */
    let prevX = originBall.x;
    let prevY = originBall.y;

    const move = (ev: PointerEvent): void => {
      // 指针锁：只吃本次拖动的那一根
      if (ev.pointerId !== d.pointerId) return;
      const dx = ev.screenX - d.originScreen.x;
      const dy = ev.screenY - d.originScreen.y;
      if (!d.moved) {
        if (!shouldBeginDrag(Math.hypot(dx, dy), ev.pointerType, d.threshold)) return; // 阈值内视为点击
        d.moved = true;
        setDragging(true); // 越过阈值即进入拖动浮起态（只渲染一次）
        logDrag('drag:begin', { pointerType: ev.pointerType, threshold: d.threshold });
      }
      d.lastScreen = { x: ev.screenX, y: ev.screenY };
      /**
       * 唯一的位置计算：
       *   目标 = 按下时的球位 + （当前屏幕坐标 − 按下时屏幕坐标）
       * 屏幕坐标不随窗口移动而变，所以这个式子里没有自反馈回路；
       * 又因为基准 `originBall` 全程不变，误差**没有累积路径**。
       */
      const target = computeDragTarget(d.originBall, { x: dx, y: dy }, ballSize, currentWorkArea());
      d.pending = target;
      d.last = target;
      scheduleFlush();

      // —— V1.7-4 彗尾：在上一采样点留痕（纯视觉）——
      spawnTrail(prevX - target.x + COMET_OFFSET_X, prevY - target.y + COMET_OFFSET_Y);

      // —— 甩一甩清空：600ms 内 ≥2 次方向反转 + 累计摆幅 ≥40px（正常拖动不会同时满足）——
      const dir = Math.sign(target.x - prevX);
      if (dir !== 0) {
        const s = shakeRef.current;
        s.swing += Math.abs(target.x - prevX);
        if (s.dir !== 0 && dir !== s.dir) {
          const now = Date.now();
          if (now - s.t0 > 600) {
            s.t0 = now;
            s.reversals = 0;
            s.swing = 0;
          }
          s.reversals += 1;
          if (s.reversals >= 2 && s.swing >= 40) {
            s.reversals = 0;
            s.swing = 0;
            // 至少 SHAKE_COOLDOWN_MS 的冷却：一次触摸抖动里 2 次反向可能反复命中，
            // 无冷却会连发多条 new-session（主进程 ipc.ts 另有幂等，这里只管渲染层节流）。
            const now2 = Date.now();
            if (now2 - lastShakeAtRef.current < SHAKE_COOLDOWN_MS) {
              // 冷却中：计数已清零，只跳过本次下发
            } else {
              lastShakeAtRef.current = now2;
              setPending(0);
              setFed([]); // 甩一甩＝清空，素材包一并清掉
              window.aibar.window.command({ cmd: 'new-session' });
              maybeTipShakeClear(); // V1.9：首次触发后弹一次提示（后可去设置里关）
            }
          }
        }
        s.dir = dir;
      }
      prevX = target.x;
      prevY = target.y;
    };

    const up = (ev: PointerEvent): void => {
      // 多指收尾只认本次那根：另一根手指抬起不能结束本次拖动
      if (ev.pointerId !== d.pointerId) return;
      const cancelled = ev.type === 'pointercancel';
      const wasMoved = d.moved;
      // 落定位置：未写出的 pending 优先，其次「最近一次算出的目标」，最后才是按下点
      const finalPos = d.pending ?? d.last ?? d.originBall;
      const durationMs = performance.now() - d.downAt;
      const travelled = Math.hypot(ev.screenX - d.downScreen.x, ev.screenY - d.downScreen.y);

      // —— 先收状态机，再写：任何回调都不能在收尾过程中再排一帧 ——
      d.pointerId = null;
      d.moved = false;
      if (d.rafId !== null) {
        cancelAnimationFrame(d.rafId);
        d.rafId = null;
      }
      if (d.flushTimerId !== null) {
        clearTimeout(d.flushTimerId);
        d.flushTimerId = null;
      }
      d.pending = null;
      dragActiveRef.current = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      try {
        el.releasePointerCapture(ev.pointerId);
      } catch {
        /* ignore */
      }
      flushTrails();
      setDragging(false);
      setPressed(false);

      // 甩一甩计数在每次抬手/拖动结束时清零：计数只在「本次拖动」内有效，
      // 避免连续触摸把上一轮的反转/摆幅累积到下一轮而重复命中 new-session。
      const sh = shakeRef.current;
      sh.dir = 0;
      sh.reversals = 0;
      sh.swing = 0;
      sh.t0 = 0;
      // 记录松手时刻：DOCK_CHANGED 回写在随后 RELEASE_GUARD_MS 内只认本次拖动自己的写入回执
      lastDragEndAtRef.current = performance.now();

      // 写入锁：从这一刻起 `WRITE_LOCK_MS` 内的位置回写全部丢弃（松手回弹的正面堵口）
      writesLockedUntilRef.current = performance.now() + WRITE_LOCK_MS;

      if (cancelled) {
        /**
         * 取消 = 回到按下前，**不提交**。
         * `pointercancel` 发生在系统把手势接管走（滚动、笔手势、窗口被抢焦点）的那一刻，
         * 窗口已经搬到中途了，必须显式搬回去 —— 否则窗口停在半路、`ballPosRef` 还指着别处，
         * 下一次拖动就会从两个不同基准里挑一个，视觉上正是「拖一下球就飞了」。
         */
        writeBallPos(d.originBall);
        ballPosRef.current = d.originBall;
        committedRef.current = { ...d.originBall, at: performance.now() };
        // 取消也会写窗口（并可能 dock-ball），登记为本次拖动的写入，避免回执被当成旧帧丢弃
        stampSelfWrite(d.originBall);
        if (d.fromEdge) {
          // 按下即脱离时窗口已经换成球了，取消要把「细线」这个既有状态还回去
          void window.aibar.window
            .command({ cmd: 'dock-ball', edge: d.fromEdge, placement: d.originBall })
            .catch(() => undefined);
        }
        logDrag('drag:cancel', {
          pointerType: ev.pointerType,
          x: Math.round(d.originBall.x),
          y: Math.round(d.originBall.y),
        });
        forceClickThrough('drag-cancel');
        return;
      }

      /**
       * 纯点击：位置一个像素都没动，**不写窗口、不写 store**。
       *
       * 为什么单独分出这一支：点击也要「落定」的话，每次点一下球都会多发一条
       * `ball-moved` —— 主进程重算坞朝向、重写落盘位置，凭空多出一次几何变更。
       * 那一次变更正是「点一下球，球微微跳一下」的来源。
       */
      if (!wasMoved && !d.fromEdge) {
        emitTap(durationMs, travelled, false);
        if (Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
          syncClickThroughAt(ev.clientX, ev.clientY, 'tap-end', true);
        }
        return;
      }

      // 正常松手（拖动过，或从细线按下 —— 后者窗口形态已经变了）：最后一次写 + 唯一一次写 store
      writeBallPos(finalPos);
      ballPosRef.current = finalPos;
      committedRef.current = { ...finalPos, at: performance.now() };
      commitPositionOnce(finalPos, d.fromEdge);
      logDrag('drag:end', {
        pointerType: ev.pointerType,
        x: Math.round(finalPos.x),
        y: Math.round(finalPos.y),
        fromEdge: d.fromEdge,
      });

      // 松手后在球上做一次穿透复核（松手在窗外 → 立刻恢复穿透）
      if (Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
        syncClickThroughAt(ev.clientX, ev.clientY, 'drag-end', true);
      } else {
        forceClickThrough('drag-end-no-coord');
      }

      if (!wasMoved) {
        /**
         * 细线态点击：`pointerdown` 已经完成「按下即脱离 + 球心对准触点」，
         * 这里**不再发第二个动作**（否则球会在同一处跳第二次），
         * 但仍然要把位置落定（窗口形态从细线变成了球）。
         */
        swallowClickRef.current = true;
        setTimeout(() => {
          swallowClickRef.current = false;
        }, 0);
        pressRef.current = null;
        logDrag('tap:line-restore', { x: Math.round(finalPos.x), y: Math.round(finalPos.y) });
        justDraggedRef.current = true;
        setTimeout(() => {
          justDraggedRef.current = false;
        }, 0);
        return;
      }
      // v1.0.4：拖动松手不触发 click 动作——置位后由 onClick 首行消费，setTimeout(0) 兜底重置
      justDraggedRef.current = true;
      setTimeout(() => {
        justDraggedRef.current = false;
      }, 0);
      // 吸附只在松手后延迟 `SNAP_DELAY_MS` 执行一次（拖动中绝不实时吸附：反复吸/脱 = 抖动）
      scheduleSnapAfter(finalPos, d.fromEdge);
    };

    /**
     * 监听挂在 window 而不是 el：
     * `setPointerCapture` 有 try/catch 说明存在捕获失败的环境。捕获失败 + 指针移出球窗时，
     * el 再也收不到 pointermove/pointerup → 拖动僵住且永远收不了尾（`dragActiveRef` 恒 true
     * → 那块透明窗永久吞掉桌面点击）。挂 window 则捕获失败也能全程跟随。
     * 注意：这里挂的仍然只有 **Pointer Events 一族**，没有第二套 mouse 监听。
     */
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  /** 当前球位（缓存值，同步读）。**绝不 await** —— 等回读会让前几帧 move 在基准就绪前到达。 */
  function readCachedBallPos(): { x: number; y: number } {
    return { x: ballPosRef.current.x, y: ballPosRef.current.y };
  }

  /**
   * 目标屏工作区。
   *
   * 优先用主进程下发的「球所在那块屏」的真实工作区；拿不到（极早期）才退回主屏口径。
   * **绝不自己用 primaryDisplay 反推** —— 多屏下那正是「拖到副屏又弹回主屏」的根因。
   */
  function currentWorkArea(): WorkArea {
    const wa = workAreaRef.current;
    if (wa) return wa;
    const s = window.screen as unknown as {
      availWidth: number;
      availHeight: number;
      availLeft: number;
      availTop: number;
    };
    return { x: s.availLeft, y: s.availTop, width: s.availWidth, height: s.availHeight };
  }

  /**
   * 写窗口位置 —— **拖动路径上的唯一出口**。
   *
   * 所有位置写都必须经 `scheduleFlush()` 或 `pointerup` 的落定调用到这里；
   * 任何其它地方直接 `command({ cmd: 'move-ball' })` 都是双写入者，会瞬移。
   */
  function writeBallPos(p: { x: number; y: number }): void {
    void window.aibar.window.command({ cmd: 'move-ball', x: p.x, y: p.y }).catch(() => undefined);
  }

  /**
   * 排一次「下一帧写」。
   *
   * 合并规则：一帧只写一次，且只写最新的目标（`pending` 覆盖式赋值）。
   * 写入锁生效时直接丢弃 —— 但**不清 pending**：下一帧若锁已过期会照常写出去，
   * 既保证「松手后 300ms 内没有迟到的旧位置」，又不会把合法的新位置吃掉。
   */
  /**
   * Vbeta 一体机：把「写一次 pending」抽成唯一出口，rAF 与兜底定时器共用。
   * 谁先到谁取消另一个 —— 一次 pending 仍然只写一次，单帧单写铁律不变。
   *
   * 改动前有两个只有低帧率机器上才暴露的问题：
   * ① rAF 被节流（一体机 GPU 弱、窗口被系统降帧）时，几十到上百 ms 不回调，
   *    手指已经移开球还停在原地，就是老师说的「拖着不跟手」；
   * ② 某一帧恰好撞上上一轮遗留的写入锁时，旧实现直接 return 且**不再排队**，
   *    pending 留在内存里，若此时手指停住就没有下一个 move 来重排，球僵在半路。
   */
  function flushPending(): void {
    const d = dragRef.current;
    if (d.rafId !== null) {
      cancelAnimationFrame(d.rafId);
      d.rafId = null;
    }
    if (d.flushTimerId !== null) {
      clearTimeout(d.flushTimerId);
      d.flushTimerId = null;
    }
    if (!d.pending || d.pointerId === null) return;
    if (isWriteLocked(performance.now(), writesLockedUntilRef.current)) {
      const wait = Math.max(16, writesLockedUntilRef.current - performance.now() + 1);
      d.flushTimerId = setTimeout(() => {
        d.flushTimerId = null;
        scheduleFlush();
      }, wait);
      return;
    }
    const p = d.pending;
    d.pending = null;
    // 打点：探针据此逐帧核对「一帧一次、每帧不跳」——这是单帧单写的唯一证据
    logDrag('drag:write', { x: p.x, y: p.y });
    writeBallPos(p);
  }

  function scheduleFlush(): void {
    const d = dragRef.current;
    if (d.rafId !== null || d.flushTimerId !== null) return;
    d.rafId = requestAnimationFrame(flushPending);
    // rAF 迟迟不来时由定时器兜底；两个通道互斥，不会双写
    d.flushTimerId = setTimeout(flushPending, FLUSH_FALLBACK_MS);
  }

  /**
   * 记录「本次拖动自己发起的一次位置写入」。
   * 主进程收到 ball-moved / dock-ball 后会广播 DOCK_CHANGED 作为回执；渲染层用这份记录
   * （序号 + 位置）判断广播是不是自己刚发起的写入，从而挡住上一轮迟到的旧帧。
   */
  function stampSelfWrite(pos: { x: number; y: number }): void {
    selfWriteRef.current = { seq: dragSeqRef.current, x: pos.x, y: pos.y };
  }

  /**
   * 松手时的**唯一一次** store 写入（位置落盘 + 坞朝向重定）。
   *
   * 为什么用 `ball-moved`：拖动细线时已在 pointerdown 里 undock（主进程 `dockedEdge` 已清空），
   * 这里统一按「球态移动结束」上报即可；主进程若仍处于停靠态会自行忽略这条命令。
   */
  function commitPositionOnce(pos: { x: number; y: number }, fromEdge: Edge | null): void {
    logDrag('drop:commit', { x: Math.round(pos.x), y: Math.round(pos.y), fromEdge });
    stampSelfWrite(pos);
    void window.aibar.window
      .command({ cmd: 'ball-moved', placement: { x: pos.x, y: pos.y } })
      .catch(() => undefined);
  }

  /**
   * 松手后延迟吸附（只执行一次）。
   *
   * 为什么必须延迟：拖动过程中实时吸附 = 「吸住 → 手指继续动 → 脱离 → 又吸住」，
   * 球在边缘反复横跳。松手后 120ms 再吸，用户看到的是「放开 → 收成细线」一条干净的动作。
   */
  function scheduleSnapAfter(pos: { x: number; y: number }, fromEdge: Edge | null): void {
    if (snapTimerRef.current !== null) {
      clearTimeout(snapTimerRef.current);
      snapTimerRef.current = null;
    }
    snapTimerRef.current = setTimeout(() => {
      snapTimerRef.current = null;
      const wa = currentWorkArea();
      const dockEdge =
        pickDockEdge(pos, ballSize, wa, fromEdge, dockToLine) ??
        // classisland 兼容：落在主屏顶部灵动岛区域 → 折叠吸附顶部
        (classIslandCompat && inIslandRegion(pos.x, pos.y) ? 'top' : null);
      if (!dockEdge) {
        logDrag('snap:none', { x: Math.round(pos.x), y: Math.round(pos.y) });
        return;
      }
      logDrag('snap:apply', { edge: dockEdge, x: Math.round(pos.x), y: Math.round(pos.y) });
      // dock-ball 也会广播一条 DOCK_CHANGED（带 edge），把它登记为「本次拖动自己发起的写入」，
      // 这样刚松手守卫期内这条回执才会被接受（贴边细线位置随之落定）。
      stampSelfWrite(pos);
      void window.aibar.window
        .command({ cmd: 'dock-ball', edge: dockEdge, placement: { x: pos.x, y: pos.y } })
        .catch(() => undefined);
    }, SNAP_DELAY_MS);
  }

  /**
   * 松手即点击（V1.10）：判定在 `pointerup` 里做，**不再依赖浏览器补发的 click**。
   *
   * 为什么改：触摸屏上 click 的到达时机与 pointerup 不同步（有时还会因为手势仲裁丢失），
   * 于是「点一下没反应」和「一次抬手触发两次」交替出现。以 pointerup 为准、
   * 用 `swallowClickRef` 吃掉随后补发的 click，两条路只剩一条。
   */
  function emitTap(durationMs: number, distance: number, moved: boolean): void {
    if (isLongPress(durationMs, distance, moved)) {
      // 长按：既不触发动作，也不弹菜单（contextmenu 已在 onContextMenu 里 preventDefault）
      logDrag('tap:longpress', { duration: Math.round(durationMs) });
      return;
    }
    swallowClickRef.current = true;
    setTimeout(() => {
      swallowClickRef.current = false;
    }, 0);
    pressRef.current = null;
    logDrag('tap:emit', { duration: Math.round(durationMs), edge: edge ?? null });
    if (edge) {
      // 细线态：pointerdown 已经 undock 并把球心对准触点，这里再下发一次会让球跳第二下
      return;
    }
    // 普通球态单次点击 = 「球点击」意图；主进程按实时主动模式分流到实验台 / 实况窗
    window.aibar.window.command({ cmd: 'ball-tap' });
  }

  /** 判断球落点是否落在主屏顶部灵动岛区域（水平中心在岛宽范围内、顶边贴近岛高） */
  function inIslandRegion(x: number, y: number): boolean {
    const wa = workAreaRef.current;
    const s = window.screen as unknown as {
      availWidth: number;
      availLeft: number;
      availTop: number;
    };
    // V1.8.7：与 finishPlacement 同一口径 —— 优先用球所在屏的真实工作区，
    // 否则多屏下灵动岛区域会按主屏坐标去找，副屏上永远找不到。
    const W = wa ? wa.width : s.availWidth;
    const L = wa ? wa.x : s.availLeft;
    const T = wa ? wa.y : s.availTop;
    const ix = L + (W - ISLAND_W) / 2;
    const cx = x + ballSize / 2;
    const marginX = 24;
    const marginY = 24;
    return (
      cx >= ix - marginX &&
      cx <= ix + ISLAND_W + marginX &&
      y >= T - marginY &&
      y <= T + ISLAND_H + marginY
    );
  }

  /**
   * 细线 → 球（V1.9）：落点用 ballPosRef（细线态下它就是细线窗的位置）。
   * 旧实现读 window.screenX/screenY 当球位置 —— 大窗/细线窗都不等于球位置，必须改。
   */
  function restoreBall(): void {
    window.aibar.window.command({
      cmd: 'undock-ball',
      placement: { x: ballPosRef.current.x, y: ballPosRef.current.y },
    });
  }

  /**
   * 细线态单击：只恢复完整球，**不连带打开聊天**。
   *
   * V1.8.7：此前细线恢复球后，同一次点击还会冒泡到球体的 onClick，
   * 于是「点一下细线」= 「球恢复 + 聊天窗弹出」两件事一起发生。
   * 现在细线的 click 与球的 click 分别由各自容器消费，恢复归恢复、聊天归聊天。
   */
  function onLineClick(e: React.MouseEvent): void {
    // Vbeta 一体机：同上，细线态的掌触也不能把球放出来
    if (performance.now() < palmUntilRef.current) return;
    if (swallowClickRef.current) {
      // V1.10：细线的「点一下变回球」已由 pointerdown（按下即脱离）完成，
      // 抬手后补发的 click 只需吃掉，不能再 undock 一次（会多跳一下）。
      swallowClickRef.current = false;
      return;
    }
    if (justDraggedRef.current) {
      justDraggedRef.current = false;
      return;
    }
    const p = pressRef.current;
    const gesture = classifyGesture({
      downX: p?.x ?? e.screenX,
      downY: p?.y ?? e.screenY,
      upX: e.screenX,
      upY: e.screenY,
      durationMs: p ? performance.now() - p.t : 0,
      moved: false,
      cancelled: false,
    });
    if (!shouldTriggerClick(gesture, false)) return;
    pressRef.current = null;
    restoreBall();
  }

  // —— HTML5 拖放（文字 → 引用卡；文件 → 附件）——
  function onDragOver(e: React.DragEvent): void {
    if (
      e.dataTransfer.types.includes('text/plain') ||
      Array.from(e.dataTransfer.items).some((i) => i.kind === 'file')
    ) {
      e.preventDefault();
      setDropActive(true);
    }
  }

  /** 落点相对球体中心的归一化偏移（-0.5..0.5）；球体 DOM 不可用时返回 null */
  function dropOffset(e: React.DragEvent): { rx: number; ry: number } | null {
    const el = ballElRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return { rx: (e.clientX - r.left) / r.width, ry: (e.clientY - r.top) / r.height };
  }

  /**
   * v1.2 四象限落点语义：左上=翻译 / 右上=总结 / 左下=解释 / 右下=追问。
   * 落点太靠中心（难以判断意图）或明显在球外时返回 null，退回默认引用行为。
   */
  function quadrantAction(p: { rx: number; ry: number }): 'translate' | 'summarize' | 'explain' | 'ask' | null {
    const inX = p.rx > 0.18 && p.rx < 0.82;
    const inY = p.ry > 0.18 && p.ry < 0.82;
    if (!inX || !inY) return null;
    const top = p.ry < 0.5;
    const left = p.rx < 0.5;
    if (top && left) return 'translate';
    if (top) return 'summarize';
    if (left) return 'explain';
    return 'ask';
  }

  /** 文件落点：球心=全文总结，球缘=问某一页 */
  function fileZone(p: { rx: number; ry: number }): 'center' | 'rim' {
    return Math.hypot(p.rx - 0.5, p.ry - 0.5) < 0.22 ? 'center' : 'rim';
  }

  async function onDrop(e: React.DragEvent): Promise<void> {
    e.preventDefault();
    setDropActive(false);
    // V1.3 吞咽涟漪：落球瞬间球面泛起一圈涟漪（0.56s 后自动收回）
    setSwallow(true);
    setTimeout(() => setSwallow(false), 560);
    const pos = dropOffset(e);
    const text = e.dataTransfer.getData('text/plain');
    if (text) {
      const quote: QuoteRef = {
        text: text.slice(0, 2000),
        sourceApp: '拖拽',
        via: 'drag',
      };
      // 贴边态：拖文字 → 调出快问快答并接上引用（不自动发送）；不再走素材包「1」徽标
      if (edge) {
        window.aibar.window.command({ cmd: 'minibar-with-quote', quote });
        return;
      }
      // 落点即意图：命中象限就直接执行对应动作，不用先松手再点按钮
      const act = pos ? quadrantAction(pos) : null;
      if (act === 'ask') {
        window.aibar.window.command({ cmd: 'open-live-with-quote', quote });
      } else if (act) {
        window.aibar.window.command({ cmd: 'quick-ask', action: act, text: quote.text, quote });
      } else {
        // v1.2 连续投喂：无明确象限意图时先存进素材包，由球上的徽标「一起问」，
        // 这样多段文字可以依次拖进来，最后一次性提问（而不是拖一次问一次）
        setFed((f) => [...f, quote.text]);
      }
      return;
    }
    const files = Array.from(e.dataTransfer.files);
    if (files.length) {
      for (const f of files) {
        const buf = await f.arrayBuffer();
        await window.aibar.attachments.saveFile(f.name, f.size, buf);
      }
      // 拖到球心＝全文总结；拖到球缘＝问某一页
      const zone = pos ? fileZone(pos) : 'center';
      const quote: QuoteRef = {
        text: zone === 'center' ? `请对这 ${files.length} 个文件做全文总结` : `请针对这 ${files.length} 个文件中的指定页回答`,
        sourceApp: '拖拽',
        via: 'drag',
      };
      window.aibar.window.command({ cmd: 'open-live-with-quote', quote });
    }
  }

  /** fix20 / F：只在开关打开时订阅判据广播；关掉立刻清空，不留一条旧诊断带 */
  useEffect(() => {
    if (!ballDiagStrip) {
      setBallDiag(null);
      return undefined;
    }
    const off = window.aibar.window.on(IPC.BALL_DIAG, (p) => setBallDiag(p));
    return off;
  }, [ballDiagStrip]);

  useEffect(() => {
    // 情绪光：由 AI 状态流驱动（busy/pulse=思考中；error=出错；回到 idle=本轮完成）
    const off1 = window.aibar.window.on(IPC.BALL_STATUS, (p) => {
      setStatus(p.state);
      setEmotion((prev) => {
        if (p.state === 'error') return 'error';
        if (p.state === 'busy' || p.state === 'pulse') return 'thinking';
        if (p.state === 'idle') return prev === 'thinking' || prev === 'error' ? 'confident' : 'idle';
        return 'idle';
      });
    });
    const off2 = window.aibar.window.on(IPC.DOCK_CHANGED, (p) => {
      resetInteraction();
      setEdge(p.edge);
      // V1.8.7：接收主进程下发的**真实工作区**（球所在那块屏的）。
      // 渲染层自己只有 window.screen.avail*（主屏口径），多屏下副屏坐标系与之不一致，
      // 用它判定吸附必然出错（球拖到副屏边缘却吸不住）。
      if (p.workArea) setWorkArea(p.workArea);
      // V1.9：主进程下发的窗口矩形是几何真源 —— 球在窗内的偏移只有两种可能
      // （坞朝下 0 / 坞朝上 DOCK_H），据此校正朝向与窗口原点，不需要猜 window.screenX。
      if (!p.bounds) return;
      setWinOrigin({ x: p.bounds.x, y: p.bounds.y });

      /**
       * 实机反馈（触摸拖动回弹的根因）：**回写守卫必须提到任何 ballPosRef 写入之前**。
       *
       * 旧实现把 `dragRef.pointerId !== null` / `isWriteLocked` 两个守卫放在「普通球态回写」
       * 之前，却让「细线态回写」(p.edge 分支) 抢在守卫前面无条件 `ballPosRef = p.ball`；
       * 而 pointerup 已把 pointerId 清成 null（见 up() 收尾），于是拖动刚结束时一条迟到的
       * 旧帧广播就用上一条几何把球位打回去 —— 表现就是「松手回弹」。
       *
       * 现在的顺序（先判再写，所有回写路径共用同一道闸门）：
       * - 正在拖动（pointerId !== null）：位置真源在渲染层（originBall + 屏幕增量），
       *   主进程此刻广播的是上一帧结果，一律不回写；
       * - 刚松手 RELEASE_GUARD_MS 内：pointerId 已清，只接受「本次拖动自己发起的写入回执」。
       *   selfWriteRef 在每次 startDrag 清空、只在本次拖动发出 ball-moved / dock-ball 时登记，
       *   其 seq 与当前 dragSeq 相等才算自己的回执；序号不匹配的上一轮旧帧、以及本次拖动
       *   根本没发起过写入（纯点击）时到达的广播，一律不回写。
       * - 其余（已静止）走下面的写入锁 / committed 判定，行为不变。
       * setEdge / setWorkArea / setWinOrigin 属于 UI 镜像，不受此闸门影响，已先行更新。
       */
      const now = performance.now();
      const dragging = dragRef.current.pointerId !== null;
      const justReleased = now - lastDragEndAtRef.current < RELEASE_GUARD_MS;
      const sw = selfWriteRef.current;
      const selfReceipt = !!sw && sw.seq === dragSeqRef.current;
      if (dragging || (justReleased && !selfReceipt)) {
        logDrag('dock:ignore-writeback', {
          dragging,
          justReleased,
          selfReceipt,
          edge: p.edge ?? null,
          x: p.ball ? Math.round(p.ball.x) : null,
          y: p.ball ? Math.round(p.ball.y) : null,
        });
        return;
      }

      if (p.edge) {
        // 细线态：窗口本身就是锚点（球的「位置」即细线位置）
        ballPosRef.current = p.ball ?? { x: p.bounds.x, y: p.bounds.y };
        setDockSide('below');
        return;
      }
      /**
       * 写入锁：松手提交后 `WRITE_LOCK_MS` 内只接受「自己刚提交的那个位置」的确认。
       * 迟到的旧几何（上一次 undock / 上一次 drag 的广播）若在这个窗口里落地，
       * 用户看到的就是「松手后弹回上一处」。差 8px 以内视为同一次落定（主进程夹取会有取整）。
       */
      if (isWriteLocked(performance.now(), writesLockedUntilRef.current)) {
        const c = committedRef.current;
        const same =
          !!c &&
          !!p.ball &&
          Math.abs(p.ball.x - c.x) <= 8 &&
          Math.abs(p.ball.y - c.y) <= 8;
        if (!same) {
          logDrag('dock:ignore-stale', {
            x: p.ball ? Math.round(p.ball.x) : null,
            y: p.ball ? Math.round(p.ball.y) : null,
          });
          return;
        }
      }
      /**
       * V1.0.0-alpha 实机反馈（真 bug）：**坞朝向不能靠坐标相减猜**。
       *
       * 原实现 `offsetY = ballPosRef.y - bounds.y; side = offsetY >= DOCK_H/2 ? 'above' : 'below'`。
       * 这个差值在两个坐标系不一致时会完全错 —— 典型场景：刚从细线态（窗口即锚点）
       * 转成大窗（球位 = 窗位 + DOCK_H），那一帧的差值是个巨大错误值 →
       * 朝向判反 → 球位再被算错 → 误差一轮轮累积，表现就是「拖球时球不受控地下滑」。
       *
       * 现在直接采用主进程下发的 `side`（它才是判定朝向的人），
       * 球位也直接用 `ball`（主进程已经算好了）。
       */
      if (p.side) {
        setDockSide(p.side);
      } else {
        // 老主进程没有 side 字段时的兜底（保留原推断，只是不再作为首选）
        const offsetY = ballPosRef.current.y - p.bounds.y;
        setDockSide(offsetY >= DOCK_H / 2 ? 'above' : 'below');
      }
      ballPosRef.current = p.ball ?? {
        x: p.bounds.x,
        y: p.bounds.y + ((p.side ?? (ballPosRef.current.y - p.bounds.y >= DOCK_H / 2 ? 'above' : 'below')) === 'above' ? DOCK_H : 0),
      };
    });
    // 打字同步呼吸（v1.2）
    const off3 = window.aibar.window.on(IPC.BALL_TYPING, (p) => setTyping(!!p?.typing));
    return () => {
      off1();
      off2();
      off3();
      resetInteraction();
    };
  }, []);

  /* =============================================================
   * R08 触摸专项：触摸设备上**永久取消穿透**
   *
   * 为什么这是必须的，而不是「优化」：
   * 穿透靠 `BrowserWindow.setIgnoreMouseEvents(true, { forward: true })` 实现，
   * 它在 Windows 上是给窗口加 `WS_EX_TRANSPARENT` —— 系统级的**命中测试跳过**。
   * 跳过的对象是「这个窗口」，不区分输入设备：鼠标被跳过、**WM_POINTER（手指）同样被跳过**。
   * `forward: true` 只把 WM_MOUSEMOVE 补投给渲染进程，它**补不了触摸**。
   *
   * 于是触摸设备上的死循环是：
   *   窗口默认穿透 → 手指按下收不到（连 pointerdown 都没有）
   *   → 渲染层无从发出「取消穿透」→ 永远穿透。
   * 鼠标之所以正常，是因为 forward 送来了 mousemove，渲染层据此把穿透关掉了。
   * 这正是「鼠标能拖、手指拖不动」的机器级原因。
   *
   * 代价：触摸设备上那块 280×176 透明区会吃掉落在它上面的抚摸（桌面点不动）。
   * 这个代价是刻意接受的 —— 球是 AiBAR 唯一入口，「球点不动」比「那块桌面点不动」严重得多。
   * 一旦将来 Electron 提供按设备类型的穿透（或改用非矩形窗口），这里可以撤掉。
   *
   * 触发条件用 `navigator.maxTouchPoints`（Chromium 按系统触摸设备数量填），
   * 另外允许 `?touch=1` 强制打开 —— 探针在没有触摸屏的机器上也能验这条路径。
   * ============================================================= */
  useEffect(() => {
    const maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0;
    const forced = /(?:^|[?&])touch=1(?:&|$)/.test(window.location.search);
    if (maxTouchPoints <= 0 && !forced) return;
    logDrag('touch:device', { maxTouchPoints, forced });
    throughRef.current = false;
    void window.aibar.window.setClickThrough(false, 'touch-device').catch(() => undefined);
  }, []);

  /* =============================================================
   * V1.9.1 球窗点击穿透：唯一驱动源（mousemove）+ 各个「上下文结束」出口
   *
   * 为什么用 window 级 mousemove 而不是给每个元素挂 pointerenter/leave：
   * 穿透期间窗口只收得到 **mousemove**（见 forward 的语义），enter/leave 不会按预期成对到达；
   * 而 mousemove 是持续流，用它做「按位置重新判定」既能驱动 hover，也能自愈
   * （主进程任何一次强制回穿透，都会在下一个 mousemove 上被纠正回来）。
   *
   * 未挂依赖数组是刻意的：这些闭包只读 ref / 模块常量（dragActiveRef、throughRef、missRef），
   * 不读任何 state，所以首帧闭包永远有效，不需要因为 ballSize 变化重建监听。
   * ============================================================= */
  useEffect(() => {
    // 对齐起点：第一次一定下发一次「穿透」（安全态）。throughRef 初值 null → 必定发出。
    pushClickThrough(true, 'mount');

    let lastTest = 0;
    const onMove = (e: MouseEvent): void => {
      const now = performance.now();
      if (now - lastTest < CLICK_THROUGH_THROTTLE_MS) return;
      lastTest = now;
      syncClickThroughAt(e.clientX, e.clientY, 'mousemove');
    };
    /**
     * 指针离开本文档：`mouseout` 的 relatedTarget 为 null 就是「离开文档」，
     * 这是「鼠标停在球上，然后直接移到别的应用/桌面」时唯一会到达的信号
     * （之后再也不会有 mousemove 送到我们这里）。
     */
    const onOut = (e: MouseEvent): void => {
      if (e.relatedTarget) return;
      forceClickThrough('mouseout');
    };
    const onDocLeave = (): void => forceClickThrough('mouseleave');
    const onBlur = (): void => forceClickThrough('blur');
    const onVisibility = (): void => {
      if (document.visibilityState !== 'visible') forceClickThrough('hidden');
    };
    /** 每一次鼠标松开后立刻复核：任何点击/拖拽结束都不该继续占着「可交互」（immediate，理由同上） */
    const onUp = (e: MouseEvent): void => {
      syncClickThroughAt(e.clientX, e.clientY, 'mouseup', true);
    };

    window.addEventListener('mousemove', onMove, { passive: true });
    window.addEventListener('mouseout', onOut, { passive: true });
    window.addEventListener('blur', onBlur);
    window.addEventListener('mouseup', onUp, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    document.documentElement.addEventListener('mouseleave', onDocLeave);

    /**
     * 主进程是穿透状态的权威：每次真正改变都会广播（含所有「强制回穿透」的兜底路径）。
     * 这里只做一件事 —— 把镜像对齐成真值，于是：
     * · 主进程强制回了穿透 → 镜像变 true → 下一次 mousemove 若仍在球上会重新下发 false（自愈）；
     * · 主进程已是某状态 → 镜像一致 → 不重复下发（不产生 IPC 往复）。
     */
    const offThrough = window.aibar.window.on(IPC.BALL_CLICK_THROUGH, (s) => {
      if (!s) return;
      throughRef.current = !!s.through;
    });

    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseout', onOut);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('mouseup', onUp);
      document.removeEventListener('visibilitychange', onVisibility);
      document.documentElement.removeEventListener('mouseleave', onDocLeave);
      offThrough();
      // 卸载 = 球窗渲染层已不存在，绝不能把「可交互」留在窗口上
      forceClickThrough('unmount');
    };
  }, []);

  /**
   * V1.7 课堂静默：上课时段球自动降为「静音态」——不弹窗、不呼吸、只留手动唤出。
   * 主动模式成熟的标志不是「会说话」，而是「知道什么时候不该说话」。
   * 学生的提问不丢：主进程把课中该浮出的内容压进队列，下课一并给老师看（复盘推送）。
   */
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    if (!window.aibar.schedule) return;
    const apply = (st?: {
      phase?: string;
      currentIndex?: number;
      states?: readonly string[];
      today?: Array<{ index?: number; subject?: SubjectKey | null }>;
    }): void => {
      setQuiet(!!st && st.phase === 'on-class');
      /**
       * fix22：按 `states` 的 'current' 取当前科目，不用 `index === currentIndex` 找。
       *
       * `currentIndex` 是**节次号**（ClassIsland 可跳号，如 1/2/5），
       * 按它找节次会拿到**另一节**——数学课上被判成语文，
       * 于是「文科听声」在错误的学科上开麦 / 不开麦。
       * 口径与主进程、设置页摘要、课堂纪要完全一致（shared/schedule-current.ts）。
       */
      const cur = currentSubjectOf(st);
      setScheduleRuntime({ subject: cur, phase: st?.phase ?? null });
    };
    void window.aibar.schedule
      .get()
      .then((st) => apply(st))
      .catch(() => undefined);
    const off = window.aibar.schedule.onChange((st) => apply(st));
    return () => off();
  }, []);
  const quietInClass = useSettingsStore((s) => s.settings?.quietInClass !== false);
  const quietNow = quiet && quietInClass;

  // V1.5 主动模式：订阅运行时状态（status 首拉 + onChange 广播）；preload 未接线时静默跳过
  useEffect(() => {
    const am = window.aibar.activeMode;
    if (!am) return undefined;
    let alive = true;
    am.status()
      .then((st) => {
        if (alive) setActiveMode(st);
      })
      .catch(() => undefined);
    const off = am.onChange((st) => setActiveMode(st));
    return () => {
      alive = false;
      off();
    };
  }, []);

  /**
   * Valpha-fix5：旧的 DIAGRAM_READY 订阅 / 420px 面板穿透 / 「离开理科清理解图状态」
   * 三条 effect 随 SVG 浮层一起**删除**，不是「留着等它不触发」。
   *
   * 为什么必须删：主进程已不再广播 DIAGRAM_READY，留着订阅就会让球永远停在
   * 「图解中…」；留着 `forceClickThrough('diagram-close')` 则会在每次挂载时和
   * V1.9.1 的 DOM 命中判定抢穿透状态。3D 实验台是独立有边框窗口，球窗的穿透
   * 与它无关，这里保持球窗原本「默认穿透 + 命中可交互物才关」的单一逻辑。
   */

  // V1.5 文科听声：上课 + 文科 + voiceRecognition.enabled 时采集麦克风，每约 8s 转写一次；
  // 命中「高见」后按授权情况修改 PPT / 展示便签。麦克风不可用或无权限时静默降级。
  /**
   * fix4（老师原话「也没有在文科开启麦克风」）：旧口径 `isActive && isLiberal && enabled`
   * 三闸叠加，而主动模式默认关、便携版 ClassIsland 又读不到科目（isLiberal 恒 false），
   * 于是装完从来听不到一次声。现在：
   *  · 科目/相位同时取主动模式与课表运行时状态（课表兜底，上面已订阅）；
   *  · 只要判定「正在上课 + 文科 + 启用听声」就开麦，不要求主动模式已激活；
   *  · 老师在设置里显式关掉「启用听声」仍会立刻停，语义不被改坏。
   */
  const inClassNow = scheduleRuntime.phase === 'on-class' || activeMode?.phase === 'on-class';
  const listeningActive = (isActive || inClassNow) && isLiberal && voiceRecognitionEnabled;
  useEffect(() => {
    if (!listeningActive) return undefined;
    let disposed = false;
    let warned = false;
    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let proc: ScriptProcessorNode | null = null;
    let chunks: Float32Array[] = [];
    let totalLen = 0;
    let transcribing = false;

    const handleInsight = (text: string): void => {
      const t = text.trim();
      if (!isInsight(t)) return;
      if (pptAuthorized) {
        void window.aibar.window.command({ cmd: 'modify-ppt-answer', insight: t });
        void window.aibar.window.command({ cmd: 'show-sticky', text: `识别到高见，已修改 PPT：\n\n${t}` });
      } else {
        void window.aibar.window.command({ cmd: 'show-sticky', text: `识别到高见（未授权修改 PPT）：\n\n${t}` });
      }
    };

    const startListening = async (): Promise<void> => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (disposed) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }
        audioCtx = new AudioContext();
        const sampleRate = audioCtx.sampleRate;
        source = audioCtx.createMediaStreamSource(stream);
        proc = audioCtx.createScriptProcessor(4096, 1, 1);
        proc.onaudioprocess = (ev) => {
          if (disposed) return;
          const ch = ev.inputBuffer.getChannelData(0);
          const copy = new Float32Array(ch.length);
          copy.set(ch);
          chunks.push(copy);
          totalLen += copy.length;
          if (totalLen / sampleRate < 8) return;
          const all = concatSamples(chunks, totalLen);
          chunks = [];
          totalLen = 0;
          if (transcribing) return; // 上一轮未回，丢弃本轮避免并发
          transcribing = true;
          const dataUrl = encodeWav(all, sampleRate);
          const voice = window.aibar.voice;
          if (!voice) {
            transcribing = false;
            return;
          }
          voice
            .transcribe(dataUrl)
            .then((text) => {
              if (!disposed) handleInsight(text);
            })
            .catch(() => undefined)
            .finally(() => {
              transcribing = false;
            });
        };
        source.connect(proc);
        proc.connect(audioCtx.destination);
        if (!disposed) setListening(true);
      } catch {
        if (!warned) {
          warned = true;
          void window.aibar.app.toast({
            id: 'mic-unavailable',
            kind: 'warn',
            title: '听声不可用',
            message: '麦克风不可用或无权限，已自动降级为手动输入',
          });
        }
      }
    };

    void startListening();

    return () => {
      disposed = true;
      setListening(false);
      try {
        proc?.disconnect();
      } catch {
        /* ignore */
      }
      try {
        source?.disconnect();
      } catch {
        /* ignore */
      }
      try {
        void audioCtx?.close();
      } catch {
        /* ignore */
      }
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [listeningActive, pptAuthorized]);

  /**
   * v1.2 完成庆祝：AI 由「思考中」回到 idle 视为本轮回答完成 —— 迸 6–8 颗微光粒子 + 落一滴琥珀墨。
   * 同时累计待处理数，供「球会累」的极淡气泡使用（连续追问越多，球越"累"）。
   */
  const prevStatusRef = useRef<BallStatusState>('idle');
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    const wasBusy = prev === 'busy' || prev === 'pulse';
    if (wasBusy && status === 'idle') {
      setCelebrating(true);
      setPending((n) => Math.min(n + 1, 9));
      const t = setTimeout(() => setCelebrating(false), 900);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [status]);

  /**
   * V1.3 轨道卫星：待机时每隔一段时间，彗点脱离弧尾绕球慢速飘一圈再归位，
   * 打破待机的呆板。周期 11s，出现 5.2s（与 CSS 动画时长一致）。
   */
  useEffect(() => {
    let alive = true;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const tick = (): void => {
      if (!alive) return;
      setSatellite(true);
      timers.push(setTimeout(() => alive && setSatellite(false), 5200));
      timers.push(setTimeout(tick, 11000));
    };
    timers.push(setTimeout(tick, 4200));
    return () => {
      alive = false;
      timers.forEach(clearTimeout);
    };
  }, []);

  /** V1.3 流体变形：挂载后 380ms 收回，让球「长」出来而不是硬出现 */
  useEffect(() => {
    const t = setTimeout(() => setFluid(false), 380);
    return () => clearTimeout(t);
  }, []);

  /* =============================================================
   * V1.7-1 打盹 / 唤醒
   * 只维护一个 60s 定时器：有输入就重排（重排节流 250ms，避免每个 mousemove 都动定时器），
   * setState 只在「进入 / 退出 dozing」这两个瞬间发生，不逐帧渲染；视觉全交给 data-dozing。
   * ============================================================= */
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastSchedule = 0;

    const schedule = (): void => {
      if (timer) clearTimeout(timer);
      // 以「最近一次输入时刻」为基准补剩余时间，避免节流造成的 60s 计时漂移
      const waited = Date.now() - lastInputRef.current;
      timer = setTimeout(
        () => {
          timer = null;
          if (dozingRef.current) return;
          dozingRef.current = true;
          setDozing(true);
        },
        Math.max(0, DOZE_IDLE_MS - waited),
      );
    };

    const onActivity = (): void => {
      const now = Date.now();
      lastInputRef.current = now;
      // 唤醒优先：不受节流影响，保证 0.3s（--dur-3）内恢复亮度与节奏
      if (dozingRef.current) {
        dozingRef.current = false;
        setDozing(false);
      }
      if (now - lastSchedule < DOZE_THROTTLE_MS) return;
      lastSchedule = now;
      schedule();
    };

    schedule();
    window.addEventListener('mousemove', onActivity, { passive: true });
    window.addEventListener('keydown', onActivity, { passive: true });
    return () => {
      window.removeEventListener('mousemove', onActivity);
      window.removeEventListener('keydown', onActivity);
      if (timer) clearTimeout(timer);
    };
  }, []);

  /* =============================================================
   * V1.7-3 高光跟随鼠标
   * 只写两个 CSS 自定义属性（--hl-x / --hl-y），不触发 React 渲染；
   * 位移上限 = 球直径 × 15%，并按鼠标距离收敛；16ms 节流；球不可见（无布局 / 页面隐藏）时直接跳过。
   * ============================================================= */
  useEffect(() => {
    let last = 0;
    const onMove = (e: MouseEvent): void => {
      const now = performance.now();
      if (now - last < HL_THROTTLE_MS) return;
      last = now;
      const el = ballElRef.current;
      if (!el || document.visibilityState !== 'visible') return;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      // 球心屏幕坐标 = 球位置 + 半径（V1.9：窗口 ≠ 球位置，绝不能再拿 window.screenX 当球位；
      // 球在窗内贴左，所以用球位置算永远正确，悬停/拖动中都不受窗口几何影响）
      const cx = ballPosRef.current.x + ballSize / 2;
      const cy = ballPosRef.current.y + ballSize / 2;
      const dx = e.screenX - cx;
      const dy = e.screenY - cy;
      const dist = Math.hypot(dx, dy) || 1;
      const maxOff = r.width * HL_MAX_RATIO;
      const span = Math.hypot(window.screen.width, window.screen.height) * HL_FALLOFF_RATIO || 1;
      const falloff = Math.min(1, dist / span);
      el.style.setProperty('--hl-x', `${((dx / dist) * maxOff * falloff).toFixed(1)}px`);
      el.style.setProperty('--hl-y', `${((dy / dist) * maxOff * falloff).toFixed(1)}px`);
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    return () => window.removeEventListener('mousemove', onMove);
  }, [ballSize]);

  /** V1.7-4 彗尾兜底清理：组件卸载时清掉所有待触发的移除定时器 */
  useEffect(
    () => () => {
      trailTimersRef.current.forEach((t) => clearTimeout(t));
      trailTimersRef.current.clear();
    },
    [],
  );

  /* =============================================================
   * V1.7-6 换材质仪式
   * 首次挂载只记录材质不播；之后每次变化挂一层暗幕节点（key 变化 → 一次性动画重播），
   * 动画 800ms（--dur-ritual）走完即卸载节点，绝不留常驻动画。
   * ============================================================= */
  useEffect(() => {
    const prev = prevMaterialRef.current;
    prevMaterialRef.current = ballMaterial;
    if (prev === null || prev === ballMaterial) return undefined;
    setRitualKey((k) => k + 1);
    const t = setTimeout(() => setRitualKey(0), RITUAL_REMOVE_MS);
    return () => clearTimeout(t);
  }, [ballMaterial]);

  /** V1.3 首次启动品牌片：约 1.8s 后自动收官，并落标记只放一次 */
  useEffect(() => {
    if (!intro) return undefined;
    try {
      localStorage.setItem('aibar.intro.v13', '1');
    } catch {
      /* 隐私模式下写不进去：本次仍然播放，下次再试 */
    }
    const t = setTimeout(() => setIntro(false), 1800);
    return () => clearTimeout(t);
  }, [intro]);

  /** V1.8.6 首次悬停图解：标记一置位就落盘（写不进去时本次仍展示，下次再试） */
  useEffect(() => {
    if (!guideSeen) return;
    try {
      localStorage.setItem(ZONE_GUIDE_KEY, '1');
    } catch {
      /* 隐私模式 / 存储被禁：忽略，不影响图解本身 */
    }
  }, [guideSeen]);

  /** V1.8.6 图解定时器兜底清理：组件卸载时不留悬空 timeout */
  useEffect(
    () => () => {
      if (guideTimerRef.current !== null) {
        clearTimeout(guideTimerRef.current);
        guideTimerRef.current = null;
      }
    },
    [],
  );

  /**
   * V1.10 N02：收起时保留 160ms 节点做淡出。
   *
   * 只影响「挂载多久」，不改窗口尺寸、不改位置 —— 收起动画期间
   * `pointer-events: none`（Ball.css），所以它也不会吃掉紧跟着的那次点击。
   */
  useEffect(() => {
    if (hovered) {
      setDockHeld(true);
      return undefined;
    }
    const t = setTimeout(() => setDockHeld(false), DOCK_CLOSE_MS);
    return () => clearTimeout(t);
  }, [hovered]);

  /* =============================================================
   * V1.9：**悬停路径上不再有任何窗口几何变更**
   *
   * 这里原本有两条 effect：
   *   1) hovered 变化 → command({ cmd: 'ball-hover', hovered })  → 主进程把球窗
   *      setBounds 放大到 max(280,ballSize)×(ballSize+80) 并重算窗口位置，移出再缩回；
   *   2) edge 态 hovered 变化 → command({ cmd: 'dock-preview', ... }) → 主进程把细线窗
   *      setBounds 放大到 140×150 的球脸预览，移出再缩回。
   * 窗口一动，光标下的目标就跟着动（球「躲鼠标」/偏离 / 消失），这是用户反复投诉的根因。
   *
   * 现在球窗从一开始就是大窗、细线窗从一开始就是 12px 热区：坞与细线高亮全部是 CSS 态，
   * 悬停只 setHovered()，不发任何 IPC。上面两条 effect（连同卸载时补发的
   * ball-hover:false 兜底）已整体删除，主进程侧的 ballHover / dockPreview 也随之改为
   * 「只回传矩形、绝不改几何」的纯通知。
   * ============================================================= */

  /** 自信弧在回答完成后展示约 3s，随后退回 Logo（避免弧常驻抢了品牌识别） */
  useEffect(() => {
    if (emotion !== 'confident') return undefined;
    const t = setTimeout(() => setEmotion('idle'), 3000);
    return () => clearTimeout(t);
  }, [emotion]);

  const noDrag = { WebkitAppRegion: 'no-drag' } as React.CSSProperties;
  /**
   * V1.10 N02：快捷条的挂载条件 = 「展开中」或「收起动画还没走完」。
   * `dockClosing` 只用于让 160ms 淡出有节点可画，不改变任何几何。
   */
  const dockOpen = (hovered || dockHeld) && !dropActive;
  /** 情绪光弧类名（styles.css 的 .aibar-emo-* 契约） */
  const emoClass =
    emotion === 'thinking'
      ? 'aibar-emo-thinking'
      : emotion === 'confident'
        ? 'aibar-emo-confident'
        : emotion === 'uncertain'
          ? 'aibar-emo-uncertain'
          : emotion === 'error'
            ? 'aibar-emo-error'
            : '';
  /**
   * V1.3 三档呼吸（挂在 .aibar-ball-slot 上，避免与 .aibar-ball-hover 的 transform 打架）：
   * 完成时一记轻弹 > 任务中快呼吸（1.2s）> 静息微呼吸（4s）。球的心情一眼可读。
   */
  const breatheClass = celebrating
    ? 'aibar-breathe-flick'
    : emotion === 'thinking'
      ? 'aibar-breathe-task'
      : 'aibar-breathe-rest';
  /**
   * V1.9 球窗几何（不再随悬停变化）：
   * 球窗尺寸恒为 W = max(280, ballSize)、H = ballSize + DOCK_H，与主进程同源；
   * 球永远贴窗口**左边**（主进程摆窗时横向不对齐偏移），纵向贴顶（坞朝下）或贴底（坞朝上），
   * 后者由 CSS 的 data-anchor 完成，所以这里只需一个常量 slotLeft = 0。
   */
  const winW = Math.max(BALL_WIN_MIN_W, ballSize);
  const slotLeft = 0;

  if (edge) {
    // 停靠细线态 S1b（V1.9）：窗口厚 12px 是**热区**，视觉 4px 细条由 CSS 画在窗内居中；
    // 悬停只切 CSS（细条提亮）并靠原生 title 给提示，窗口尺寸恒定 —— 不再放大成 140×150 球脸预览
    // （那种「一悬停就 resize」正是鼠标下的目标跑掉的根因）。
    const onEdgeDrop = (e: React.DragEvent): void => {
      void onDrop(e);
      setHovered(false);
    };
    return (
      <div
        className={`h-full w-full flex items-center justify-center${dragDisabled ? ' aibar-drag-locked' : ''}`}
        style={noDrag}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onMouseMove={onRootMouseMove}
        onPointerDown={(e) => {
          /**
           * V1.0.0-alpha 审查查出的**阻塞缺陷**：细线态原先只挂 `startDrag`，没调 `beginPress`。
           *
           * 后果（100% 复现）：`pressRef` 是「按下起点 + 按下时刻」的快照，细线态从不刷新它，
           * 于是 `onLineClick` 读到的是**上一次拖球按下**的陈旧快照 ——
           * `durationMs` = 拖动全程 + 人的反应时间，必然 ≥ TAP_MAX_MS(300)，被判成 drag，
           * `shouldTriggerClick` 返回 false 直接 return，且 `pressRef` 依旧不清（清空点在 return 之后）。
           * 用户看到的是：**点细线，球不回圆；而且点多少次都不回。**
           * 唯一出路是把细线拖离边缘 —— 这正是「点球没反应」这类投诉的新形态。
           *
           * 修法与球态对称：先记按下点，再交给拖动判定。
           */
          beginPress(e);
          startDrag(e);
        }}
        onClick={onLineClick}
        onContextMenu={onContextMenu}
        onDragEnter={onDragOver}
        onDragOver={onDragOver}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropActive(false);
        }}
        onDrop={onEdgeDrop}
      >
        {/* 12px 热区（= 窗口），内部只有 4px 视觉细条；title 由 OS 画在窗口之外，不会被 12px 裁掉 */}
        <div
          className="aibar-line-hit"
          data-edge={edge}
          data-drag={dropActive ? 'true' : undefined}
          title="点一下，或拖回桌面，变回圆球"
        >
          <div className={`aibar-line ${dropActive ? 'aibar-line-drag' : ''}`} data-edge={edge} />
        </div>
      </div>
    );
  }

  const dockAnchor = dockSide;
  /**
   * 坞的可见宽度：主进程不会为了放下坞而平移窗口（那样会把透明的「死区」摆到桌面中间挡点击），
   * 球贴右屏边时窗口会向屏幕外探出，于是这里按**窗口在屏幕内的可见宽度**把坞夹回来，
   * 保证坞始终完整可见（球 48px 贴死右边缘这种极端情况下允许略微溢出，见风险说明）。
   * V1.8.7：屏幕右沿同样用「球所在屏的真实工作区」（多屏下主屏口径会把副屏的球算错）。
   */
  const scAvail = window.screen as unknown as { availLeft: number; availWidth: number };
  const waNow = workAreaRef.current;
  const availRight = waNow ? waNow.x + waNow.width : scAvail.availLeft + scAvail.availWidth;
  const visibleWinW = Math.max(ballSize, Math.min(winW, availRight - winOrigin.x));
  // 2×2 坞（78×78）在球正下方居中；窗口右侧被屏幕裁掉时向右夹回，保证完整可见
  const dockLeft = Math.max(
    DOCK_INSET,
    Math.min(
      slotLeft + (ballSize - DOCK_CONTENT_W) / 2,
      Math.max(DOCK_INSET, visibleWinW - DOCK_CONTENT_W - DOCK_INSET),
    ),
  );

  /**
   * V1.8.6 图解卡片的横向落点。
   * 优先放球的右侧；右侧放不下又比左侧更窄时翻到左边；最后无论如何夹进球窗内 ——
   * 球窗是真实窗口，卡片越界会被裁掉。
   * 注意坐标系：卡片挂在 .aibar-ball-slot 里，其定位基准是「球」而不是窗口，
   * 所以先按窗口算出 left，再减去 slotLeft（球相对窗口原点的偏移）才是相对球的偏移。
   * V1.9：球窗恒为 280 宽起、球贴左，卡片终于有稳定空间放在球右侧。
   */
  const guideSpaceRight = winW - (slotLeft + ballSize) - ZONE_GUIDE_GAP - ZONE_GUIDE_PAD;
  const guideSpaceLeft = slotLeft - ZONE_GUIDE_GAP - ZONE_GUIDE_PAD;
  const guideOnRight = guideSpaceRight >= ZONE_GUIDE_W || guideSpaceRight >= guideSpaceLeft;
  const guideMaxLeft = winW - ZONE_GUIDE_W - ZONE_GUIDE_PAD;
  const guideLeftInWin = Math.max(
    ZONE_GUIDE_PAD,
    Math.min(
      guideOnRight ? slotLeft + ballSize + ZONE_GUIDE_GAP : slotLeft - ZONE_GUIDE_GAP - ZONE_GUIDE_W,
      guideMaxLeft,
    ),
  );
  /** 相对球（.aibar-ball-slot 左上角）的横向偏移 */
  const guideOffsetLeft = guideLeftInWin - slotLeft;

  return (
    <div
      className={`h-full w-full${dragDisabled ? ' aibar-drag-locked' : ''}`}
      style={noDrag}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onMouseMove={onRootMouseMove}
        onPointerDown={(e) => {
        // 记录左键起点并沿用既有拖拽判定；球面区域不再分流点击动作。
        beginPress(e);
        startDrag(e);
      }}
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        // 仅在真正离开窗口时收起虚线环（移入子元素时 relatedTarget 仍在窗内，不误收）
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropActive(false);
      }}
      onDrop={(e) => void onDrop(e)}
      onClick={onBallClick}
      onContextMenu={onContextMenu}
    >
      {/*
        fix20 / F：点球判据诊断带。
        放在球右上方的空白区（大窗固定 280×176，球只占左上 96×96），
        pointer-events:none 保证不吞任何点击、不参与拖拽、不改窗口几何。
        判据与落点由主进程 ballTapTarget() 同源下发，不另算一套。
      */}
      {ballDiagStrip && (
        <div
          className="aibar-diag-strip"
          aria-hidden="true"
          /**
           * 竖向位置**跟着球心走**：坞朝下时球贴在窗口左上、球心 = ballSize/2；
           * 坞朝上时球贴窗口左下、球心 = DOCK_H + ballSize/2。
           * 用 CSS 变量把球心传下去，样式里就能真正对齐，
           * 而不是像原来那样贴窗口顶边、在球旁边悬空一块。
           */
          style={{ ['--ball-center-y' as string]: `${dockSide === 'above' ? DOCK_H + ballSize / 2 : ballSize / 2}px` }}
        >
          <div className="aibar-diag-title">点球判据</div>
          <div className="aibar-diag-lamps">
            <span data-ok={ballDiag?.slideshow ? 'y' : 'n'} title="此刻是否在放映">放映</span>
            <span data-ok={ballDiag?.inClass ? 'y' : 'n'} title="课表是否判定正在上课">上课</span>
            <span
              data-ok={ballDiag?.probeOk === true ? 'y' : ballDiag?.probeOk === false ? 'n' : 'u'}
              title="窗口探测是否成功"
            >探测</span>
          </div>
          <div className="aibar-diag-result">
            {ballDiag ? (ballDiag.target === 'lab' ? '→ 生成题解' : '→ 实况窗') : '等待采样…'}
          </div>
          {ballDiag && (
            <div className="aibar-diag-why">
              {ballDiag.target === 'lab'
                ? '程序已确认 + 正在上课'
                : !ballDiag.activeModeOn ? '主动模式没开'
                  : !ballDiag.programDetected ? '没检测到对应程序'
                    : !ballDiag.inClass ? '现在不在上课' : '按规则回落'}
            </div>
          )}
        </div>
      )}
      {/* 球本体（V1.9：data-anchor 常驻 = 坞朝向，球永远贴窗口左上/左下角；造型由 data-ball 选择）。
          悬停只切坞的显隐，球的定位一个像素都不动 —— 这是「鼠标移上去球不跑」的关键。 */}
      <div
        className={`aibar-ball-slot${intro ? '' : ' aibar-ball-in'}`}
        data-anchor={dockAnchor}
        data-dozing={dozing ? 'true' : undefined}
        data-quiet={quietNow ? 'true' : undefined}
        data-lift={hovered ? 'true' : undefined}
        data-pressed={pressed ? 'true' : undefined}
        data-dragging={dragging ? 'true' : undefined}
        style={{ left: slotLeft, opacity: ballOpacity }}
      >
        {dropActive && <div className="aibar-drop-ring" />}
        {fluid && <div className="aibar-fluid-in" style={{ position: 'absolute', inset: 0 }} aria-hidden />}
        {/* V1.7-4 彗尾：拖动时彗点在身后留下的极淡琥珀轨迹（≤12 个，1s 内自行淡出） */}
        {trails.map((t) => (
          <span
            key={t.id}
            className="aibar-comet-trail"
            aria-hidden
            style={{ left: `calc(50% + ${t.x}px)`, top: `calc(50% + ${t.y}px)` }}
          />
        ))}
        <div
          ref={ballElRef}
          className={`aibar-ball aibar-ball-core ${breatheClass} ${hovered ? 'aibar-ball-hover aibar-ball-lift' : ''} ${dropActive ? 'aibar-ball-drop' : ''} ${status === 'busy' || status === 'pulse' ? 'aibar-ball-busy' : ''} ${typing ? 'aibar-typing-breathe' : ''} ${intro ? 'aibar-intro-ball' : ''} ${isScience ? 'aibar-ball-diagram' : ''}`}
          style={{ width: ballSize, height: ballSize }}
        >
          {/* V1.3 球内极光：曜石球内部极缓慢流动的琥珀光带（"球里活着"） */}
          <span className="aibar-aurora" aria-hidden />
          {/* V1.7-3 顶部高光：JS 只写 --hl-x / --hl-y（≤ 球直径 15%），位置由 CSS 消费 */}
          <span className="aibar-highlight" aria-hidden />
          {/* V1.8.7 球面可点区：**合并为整球一层**。
              此前是三个可点区（外圈 / 球心 / 左下小点）各自指向不同动作，
              用户根本分辨不出自己点的是哪一区，于是「想开聊天却触发了截图」成为常态。
              现在整球只有一个语义：点一下 = 打开/聚焦聊天主窗。
              这层只是命中与提示层（透明、覆盖整球），真正的动作由外层 onClick 统一处理。 */}
          <span
            className="aibar-zone aibar-zone-all"
            role="button"
            aria-label={BALL_COPY.aria}
            title={BALL_COPY.title}
          />
          {/* V1.8.6 首次悬停图解的球体指示：外圈描边 / 虚线内圈 / 左下小圆点光晕（纯装饰，不拦截指针） */}
          {guideOpen && (
            <span className="aibar-zone-guide-cues" aria-hidden>
              <i className="aibar-zone-guide-cue" data-zone="rim" />
            </span>
          )}
          {/* V1.5 理科主动态：检测到题目时脉冲光环 + 「图解」徽标（生成中显示忙碌态）。
              Valpha-fix11：徽标是**实验台的显式入口**（左键点球已改为按主动模式分流，
              非主动模式下去实况窗），所以徽标必须保留「随时能进实验台」这条直达路径。
              stopPropagation 必需：否则点徽标会冒泡到球体的 onClick，同一次点击发两次命令。

              两处显示条件刻意不同：
              - 脉冲光环 = 「已检测到题目」的**反馈**，依赖 questionDetected；
                无课表科目时题目检测是跳过的（不猜学科），故光环不出现 —— 不能假装检测到了。
              - 图解徽标 = 「**这个功能可用**」的**入口**，只要主动模式开着就该在；
                无课表科目时学科由视觉模型自己判断，不该让入口凭空消失。 */}
          {isScience && questionDetected && <span className="aibar-diagram-ring" aria-hidden />}
          {canDiagram && (
            <button
              type="button"
              className={`aibar-diagram-badge${diagramGenerating ? ' busy' : ''}`}
              title="打开 3D 可互动实验台"
              aria-label="打开 3D 可互动实验台"
              disabled={diagramGenerating}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (diagramGenerating) return;
                window.aibar.window.command({ cmd: 'open-lab' });
              }}
            >
              {/* R06：文案由「学科 + 检测状态」派生，不再恒定写「图解」。
                  详见 src/shared/ball-badge.ts 与 artifacts/Valpha-fix/04-badge/根因.md */}
              {ballBadgeLabel({
                active: isActive,
                busy: diagramGenerating,
                questionDetected,
                subject,
              })}
            </button>
          )}
          {/* V1.5 文科听声态：脉动小点 */}
          {listening && <span className="aibar-listening-dot" aria-hidden />}
          {/* V1.3 情绪光：思考/自信/犹豫/出错时显示光弧，其余时间显示品牌 Logo */}
          {emotion === 'idle' ? (
            <Brand variant="icon" className="ball-brand" />
          ) : (
            <BallGlyph status={status} emoClass={`${emoClass} ${intro ? 'aibar-intro-arc' : ''}`.trim()} />
          )}
          {/* V1.3 轨道卫星：偶尔绕球飘一圈的彗点 */}
          {satellite && <span className="aibar-satellite" aria-hidden />}
          {/* V1.3 吞咽涟漪：拖拽落球瞬间球面泛起一圈涟漪 */}
          {swallow && <span className="aibar-swallow-ripple" aria-hidden />}
          {/* 完成庆祝：6–8 颗微光粒子 + 球底一滴琥珀墨 */}
          {celebrating && (
            <span className="aibar-particles" aria-hidden>
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
            </span>
          )}
          {celebrating && <span className="aibar-ink-drop" aria-hidden />}
          {/* 球会「累」：连续追问累积到 3 次以上，球面浮现极淡的待处理气泡 */}
          {/* 球会「累」：点击＝一键全部展开（进实况窗看累积的待处理内容），像拆包裹 */}
          {pending >= 3 && (
            <button
              type="button"
              className="aibar-tired"
              title={`还有 ${pending} 条没看，点击查看`}
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setPending(0);
                window.aibar.window.command({ cmd: 'show-live' });
              }}
            />
          )}
          {/* 连续投喂徽标：显示素材包计数，点击一次性「一起问」 */}
          {fed.length > 0 && (
            <button
              type="button"
              className="aibar-fed-badge"
              title={`已拖入 ${fed.length} 段文字，点击一起提问`}
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                const combined = fed.map((t, i) => `### 素材 ${i + 1}\n${t}`).join('\n\n');
                window.aibar.window.command({
                  cmd: 'open-live-with-quote',
                  quote: { text: combined, sourceApp: '拖拽', via: 'drag' },
                });
                setFed([]);
              }}
            >
              {fed.length}
            </button>
          )}
          {status === 'error' && <span className="aibar-err-badge">!</span>}
          {/* V1.7-6 换材质仪式：一次性暗幕（先压到 30% 亮度，再以新材质亮回来），放最后以罩住全部装饰层 */}
          {ritualKey > 0 && <span key={ritualKey} className="aibar-material-ritual" aria-hidden />}
        </div>
        {/* V1.7-5 球的影子：球窗只有球那么大，影子画在球内底部（multiply），hover 浮起时变小变淡 */}
        <span className="aibar-ball-shadow" aria-hidden />
        {/* V1.8.6 首次悬停图解卡：球旁边的一次性说明（4.8s 自动淡出；整层 pointer-events:none，
            拖拽/点击/悬停全部穿透，见 Ball.css）。不用模态：模态会挡住球本身，比不讲还烦。
            V1.8.7：三区分流下线后，文案改为「球上只有一件事 + 其他动作在别处」，
            不再教用户去分辨三个区域（那正是误触的来源）。 */}
        {guideOpen && (
          <div className="aibar-zone-guide" style={{ left: guideOffsetLeft }} aria-hidden>
            <p className="aibar-zone-guide-title">点一下球，出图解</p>
            <ul className="aibar-zone-guide-list">
              <li className="aibar-zone-guide-row" data-zone="core">
                <i className="aibar-zone-guide-mark" />
                <span className="aibar-zone-guide-text">
                  点球<em> → 生成图解（主动模式）</em>
                </span>
              </li>
              <li className="aibar-zone-guide-row" data-zone="rim">
                <i className="aibar-zone-guide-mark" />
                <span className="aibar-zone-guide-text">
                  悬停球<em> → 展开快捷按钮（截图 / 快问 / 最近 / 设置）</em>
                </span>
              </li>
              <li className="aibar-zone-guide-row" data-zone="comet">
                <i className="aibar-zone-guide-mark" />
                <span className="aibar-zone-guide-text">
                  拖球到屏幕边<em> → 收成一条细线，点它就变回圆球</em>
                </span>
              </li>
            </ul>
          </div>
        )}
      </div>
      {/* 技能坞（悬停 2×2 网格展开于球的下方/上方；球窗从一开始就是大窗，坞位置静态可用；
       * 悬停只决定这里渲不渲染，窗口几何不变）。纯图标 + title tooltip。
       * 若无可见快捷动作（quickActions 全部 visible=false），不渲染空坞，避免悬停时露出空白框。 */}
      {dockOpen && dockActions.length > 0 && (
        <div
          className="aibar-skills-dock"
          data-anchor={dockAnchor}
          /* V1.10 N02：收起动画期间仍挂载，用 data-closing 驱动 160ms 淡出（不碰几何） */
          data-closing={hovered ? undefined : 'true'}
          style={{ ...noDrag, left: dockLeft }}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
        >
          {dockActions.map((a, i) => (
            <button
              key={a.key}
              className="aibar-skill-btn"
              title={a.label}
              style={{ ...noDrag, animationDelay: `${i * 35}ms` }}
              onClick={(e) => {
                e.stopPropagation();
                a.run();
                setHovered(false);
              }}
            >
              <a.Icon size={18} />
            </button>
          ))}
        </div>
      )}
      {/* V1.9 拖放即问：文件/文字拖到球上方时，坞区给一行可见反馈（球本身同时放大 1.16，见 .aibar-ball-drop）。
          纯提示层 pointer-events:none，绝不拦截 HTML5 拖放本身。 */}
      {dropActive && (
        <div className="aibar-drop-hint" data-anchor={dockAnchor} aria-hidden>
          松手就能问
        </div>
      )}
      {/* Valpha-fix5：图解结果浮层已从球窗移除——3D 实验台是独立窗口，球窗只保留球本体 */}
    </div>
  );
}

function BallGlyph({ status, emoClass }: { status: BallStatusState; emoClass?: string }): ReactNode {
  if (status === 'busy' || status === 'pulse') {
    return (
      <svg width="40" height="40" viewBox="0 0 40 40" className={`aibar-spin ${emoClass ?? ''}`.trim()}>
        <circle cx="20" cy="20" r="15" stroke="var(--accent)" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeDasharray="60 100" />
      </svg>
    );
  }
  // 静态光弧 + 彗点：自信时弧饱满、犹豫时弧变虚、出错时彗点变灰（由 .aibar-emo-* 驱动）
  return (
    <svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden className={emoClass ?? ''}>
      <circle cx="13" cy="13" r="9" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" strokeDasharray="42.4 14.1" transform="rotate(115 13 13)" />
      <circle className="aibar-comet-dot" cx="9.2" cy="21.2" r="1.9" fill="var(--accent)" />
    </svg>
  );
}
