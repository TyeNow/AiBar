/**
 * active-mode-diag.ts（N10）——把主动模式的运行时快照翻译成**八行门控自检**。
 *
 * ## 为什么要有这个面板
 *
 * 用户原话是「主动模式仍没用」。而「没用」有八种完全不同的成因：开关没开、课表没读到、
 * 不在上课时段、这一科一个触发方式都没勾、勾的是白板但老师在用 PPT、窗口探针退化了、
 * 兼容模式没课表、本节没授权。这八件事的**修复动作**各不相同 —— 一句「未触发」什么都解决不了。
 *
 * 所以这里的唯一职责是：把一份快照变成「八行 = 八个可执行的判断」，红灯必须写清**怎么办**。
 *
 * ## 纪律
 *
 * - **纯函数**：不 import electron / fs / React，可以在 Node 里直接跑（`tests/active-mode-diag.test.mjs`）；
 * - 同一输入必得同一输出（时间只通过 `now` 参数进来）；
 * - 八行顺序固定：面板的稳定顺序就是排查的固定顺序，从「开关」一路走到「授权」，
 *   前一行不成立时后一行本来也没有意义；
 * - **兼容模式不算红灯**：没课表是「这套机型的能力边界」，不是老师的配置错误。
 */

/** 检测源口径（与主进程 DetectionState 的三位一一对应，由接线方翻译） */
export type DiagDetectedSource = 'ppt-slideshow' | 'seewo-courseware' | 'seewo-visualizer' | null;

/** 本节课授权口径（none = 没问过 / 问了没答） */
export type DiagConsent = 'none' | 'readonly' | 'rewrite';

/** 自检面板的输入（全部来自主进程快照，组件不自己读任何东西） */
export interface DiagInput {
  /** settings.activeMode */
  activeModeOn: boolean;
  /** 课表（ClassIsland / 自录课表）现在可用吗 */
  classIslandOk: boolean;
  /** 现在是不是在上课时段 */
  inClass: boolean;
  /** 当前科目的勾选（N07 多选；空数组 = 一个都没勾） */
  triggers: readonly ActiveTriggerLike[];
  /** 现在检测到的检测源（null = 什么都没检测到） */
  detectedSource: DiagDetectedSource;
  /** 放映窗口检测结果（window-probe：PPT 是否真的在放映） */
  slideshow: boolean;
  /** window-probe 是否可用（undefined = 这次没探 / 没接上探针） */
  probeOk: boolean | undefined;
  /** 是否处于兼容模式（没有课表来源） */
  compatMode: boolean;
  /** 语音是否真的可用（兼容模式 + 上课 + 老师开了） */
  voiceOk: boolean;
  /** 本节课授权 */
  consent: DiagConsent;
  /** 下一节课的开始时刻（ms），用于红灯里补一句「下一节 14:00」 */
  nextLessonAt?: number | null;
}

/**
 * 触发方式（与 `types.ts` 的 `ActiveTrigger` 同构）。
 *
 * 这里刻意不 import `ActiveTrigger` 的类型：本模块只做字符串比对的展示层逻辑，
 * 用结构化类型可以让它在不改 types.ts 的前提下独立演化（也避免循环依赖）。
 */
export type ActiveTriggerLike = 'always' | 'seewo-whiteboard' | 'ppt' | 'seewo-visualizer' | 'off';

/** 一行门控 */
export interface DiagRow {
  /** 稳定键（面板的 React key / 复制诊断文本的分行标识） */
  key: string;
  /** 行名（固定八个） */
  label: string;
  /** 绿灯 = true；红灯 = false（兼容模式那行恒为 true） */
  ok: boolean;
  /** 当前值（具体到「勾了什么 / 检测到什么」，不要写「异常」这种废话） */
  value: string;
  /** 红灯时的人话：必须写清「怎么办」（绿灯时也留一句说明，便于复制出去的文本自解释） */
  hint: string;
}

/** 三种检测源的展示名 */
const DETECT_LABELS: Record<Exclude<DiagDetectedSource, null>, string> = {
  'ppt-slideshow': 'PPT 放映',
  'seewo-courseware': '希沃白板',
  'seewo-visualizer': '希沃视频展台',
};

/** 勾选项 → 检测源（always / off 不是检测源，不参与命中比对） */
const TRIGGER_TO_SOURCE: Partial<Record<ActiveTriggerLike, Exclude<DiagDetectedSource, null>>> = {
  ppt: 'ppt-slideshow',
  'seewo-whiteboard': 'seewo-courseware',
  'seewo-visualizer': 'seewo-visualizer',
};

/** 勾选项展示名（顺序与 TRIGGER_ORDER 一致，保证文案稳定） */
const TRIGGER_LABELS: Record<ActiveTriggerLike, string> = {
  always: '上课即触发',
  ppt: 'PPT',
  'seewo-whiteboard': '希沃白板',
  'seewo-visualizer': '视频展台',
  off: '关闭',
};

/** 勾选项的固定展示顺序（多选时文案不随数组顺序抖动） */
const TRIGGER_ORDER: readonly ActiveTriggerLike[] = ['ppt', 'seewo-whiteboard', 'seewo-visualizer'];

/** `now` → 「HH:mm」（本地时区；面板只显示到分钟） */
function hhmm(ms: number): string {
  const d = new Date(ms);
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

/** 勾选列表 → 中文（只列检测源；空 / 只含 always 时返回空串） */
function joinedTriggers(triggers: readonly ActiveTriggerLike[]): string {
  return TRIGGER_ORDER.filter((t) => triggers.includes(t))
    .map((t) => TRIGGER_LABELS[t])
    .join('、');
}

/**
 * 生成八行门控。
 *
 * @param input 主进程快照（见 `DiagInput`）
 * @param now 当前时刻（ms；只有第 3 行的「下一节 HH:mm」和未来可能的时间文案用到）
 * @returns 固定八行，顺序恒定
 */
export function buildDiag(input: DiagInput, now: number): DiagRow[] {
  const rows: DiagRow[] = [];

  /* ① 主动模式开关 —— 总闸。关了的话下面七行再绿也不会跑 */
  rows.push({
    key: 'active-mode',
    label: '主动模式开关',
    ok: input.activeModeOn,
    value: input.activeModeOn ? '已开启' : '已关闭',
    hint: input.activeModeOn ? '总开关已打开' : '主动模式已关闭，去设置里打开',
  });

  /* ② 课表可用 —— 没有课表就不知道「现在是什么课、在不在上课」 */
  rows.push({
    key: 'classisland',
    label: '课表可用',
    ok: input.classIslandOk,
    value: input.classIslandOk ? '已读到课表' : '读不到课表',
    hint: input.classIslandOk
      ? '已读到课表，能算出当前节次与科目'
      : '没读到课表，检查 ClassIsland 是否在运行（或在设置里导入课表）',
  });

  /* ③ 上课中 —— 不在上课时段就不该打扰老师 */
  const nextText = typeof input.nextLessonAt === 'number' && Number.isFinite(input.nextLessonAt)
    ? hhmm(input.nextLessonAt)
    : null;
  // 「还有几分钟」比一个绝对时刻更直观（老师看到 14:00 还得自己算）
  const minLeft =
    typeof input.nextLessonAt === 'number' && Number.isFinite(input.nextLessonAt)
      ? Math.max(0, Math.round((input.nextLessonAt - now) / 60_000))
      : null;
  const inClassHint = input.inClass
    ? '正在上课，允许触发'
    : nextText
      ? `现在不在上课时段，下一节 ${nextText}${minLeft !== null ? `（${minLeft} 分钟后）` : ''}`
      : '现在不在上课时段';
  rows.push({
    key: 'in-class',
    label: '上课中',
    ok: input.inClass,
    value: input.inClass ? '正在上课' : nextText ? `不在上课 · 下一节 ${nextText}` : '不在上课',
    hint: inClassHint,
  });

  /* ④ 触发方式命中 —— 用户最容易卡住的一行：勾的和用的是两回事 */
  const picked = joinedTriggers(input.triggers);
  const detected = input.detectedSource ? DETECT_LABELS[input.detectedSource] : null;
  if (input.triggers.length === 0) {
    rows.push({
      key: 'trigger',
      label: '触发方式命中',
      ok: false,
      value: '这一科一个都没勾',
      hint: '当前科目没有勾选任何触发方式，去设置里勾一个（PPT 放映 / 希沃白板 / 视频展台）',
    });
  } else if (input.triggers.includes('always')) {
    rows.push({
      key: 'trigger',
      label: '触发方式命中',
      ok: true,
      value: '已勾选：上课即触发',
      hint: '已勾选「上课即触发」，只要在上课就生效，不看检测',
    });
  } else if (!detected) {
    rows.push({
      key: 'trigger',
      label: '触发方式命中',
      ok: false,
      value: `已勾选 ${picked}，现在什么都没检测到`,
      hint: `你勾了${picked}，但现在没检测到任何检测源 —— 先把 PPT 点进放映、或打开希沃白板`,
    });
  } else {
    const hit = input.triggers.some((t) => TRIGGER_TO_SOURCE[t] === input.detectedSource);
    rows.push({
      key: 'trigger',
      label: '触发方式命中',
      ok: hit,
      value: `已勾选 ${picked}，检测到 ${detected}`,
      hint: hit
        ? `勾选的${detected}正在使用，触发成立`
        : `你勾的是${picked}，现在是「${detected}」—— 去设置里把「${detected}」也勾上，或者改用${picked}`,
    });
  }

  /* ⑤ 放映检测 —— PPT 进程在 ≠ 老师在放映（R13 窗口探针） */
  if (input.probeOk === false) {
    rows.push({
      key: 'slideshow',
      label: '放映检测',
      ok: false,
      value: '进程判定（探针不可用）',
      hint: '检测精度下降（窗口探针不可用），已回退进程判定',
    });
  } else if (input.slideshow) {
    rows.push({
      key: 'slideshow',
      label: '放映检测',
      ok: true,
      value: '正在放映',
      hint: '检测到铺满屏幕的放映窗口',
    });
  } else if (input.detectedSource === 'ppt-slideshow') {
    rows.push({
      key: 'slideshow',
      label: '放映检测',
      ok: false,
      value: '检测到 PowerPoint，但没在放映',
      hint: '检测到 PowerPoint 但没在放映 —— 点「幻灯片放映 → 从头开始」再回来看这一行',
    });
  } else {
    rows.push({
      key: 'slideshow',
      label: '放映检测',
      ok: true,
      value: '没在放映',
      hint: '当前没有放映窗口，需要放映时再回来看',
    });
  }

  /* ⑥ 兼容模式 —— 没课表是能力边界，**不算失败**（ok 恒 true，值里写明） */
  rows.push({
    key: 'compat',
    label: '兼容模式',
    ok: true,
    value: input.compatMode ? '兼容模式' : '正常模式',
    hint: input.compatMode
      ? '兼容模式：无课表，仅按检测源判断（检测到放映/白板即视为在上课）'
      : '课表可用，按课表判断上下课',
  });

  /* ⑦ 语音 —— 三条件同时成立才可用 */
  rows.push({
    key: 'voice',
    label: '语音可用',
    ok: input.voiceOk,
    value: input.voiceOk ? '可用' : '不可用',
    hint: input.voiceOk
      ? '兼容模式 + 上课中 + 已开启语音'
      : '语音只在兼容模式 + 上课时可用（且要在设置里打开语音）',
  });

  /* ⑧ 本节课授权 —— 没授权不是错误，只是不能改写；图解仍可生成 */
  rows.push({
    key: 'consent',
    label: '本节课授权',
    ok: input.consent !== 'none',
    value:
      input.consent === 'rewrite'
        ? '已授权改写'
        : input.consent === 'readonly'
          ? '仅授权只读'
          : '未授权',
    hint:
      input.consent === 'rewrite'
        ? '本节课已授权：可只读，也可改写课件'
        : input.consent === 'readonly'
          ? '本节课仅授权只读：可以生成图解，不会动老师的 PPT'
          : '本节课未授权改写，可生成图解（需要改课件时在弹窗里点「使用」）',
  });

  // now 只用于第 3 行的时间文案（「还有几分钟」），时间永远从入参进来，保证纯函数可测
  return rows;
}

/** 汇总：`8 项中 X 项正常`（面板顶部与复制文本共用同一句，避免两处口径不一致） */
export function summarizeDiag(rows: readonly DiagRow[]): { total: number; ok: number; text: string } {
  const total = rows.length;
  const ok = rows.filter((r) => r.ok).length;
  return { total, ok, text: `${total} 项中 ${ok} 项正常` };
}

/**
 * 复制出去的诊断文本（给客服 / 老师发微信用的纯文本）。
 *
 * 格式刻意一眼能扫：`[OK] 名称：值` / `[!!] 名称：值 —— 怎么办`。
 */
export function formatDiagText(rows: readonly DiagRow[]): string {
  const head = summarizeDiag(rows).text;
  const body = rows
    .map((r) => `${r.ok ? '[OK]' : '[!!]'} ${r.label}：${r.value}${r.ok ? '' : ` —— ${r.hint}`}`)
    .join('\n');
  return `主动模式自检（${head}）\n${body}`;
}
