/**
 * settings-migrate.ts —— Valpha-fix2 的配置迁移（纯函数，不碰 IO）。
 *
 * ## 为什么单独一个文件
 *
 * 本轮一次动了五类持久化结构（触发方式单值→多选、课件幅度、隐藏规则、摘要浮窗、被动模式）。
 * 迁移写错的表现是「用户装完设置全没了」，比任何功能 bug 都严重，所以：
 * - 全部写成**纯函数**，可以在 Node 里直接测，不需要起应用；
 * - 全部**幂等**，同一份数据跑两次结果逐字相同；
 * - 遇到脏值**不抛错**，回落默认值并记一条 warning（老师不该因为一个坏字段打不开软件）。
 *
 * ## 三条口径（与 docs/DECISIONS-Valpha-fix2.md 的 D02 对应）
 *
 * 1. **不删未知键**：用户可能降级安装，未知键原样保留。
 * 2. **迁移失败不静默**：`warnings` 会一路带到设置页顶部提示。
 * 3. **新字段缺省即默认**：老配置盘上没有这些键是常态，不能当成错误。
 */
import type {
  ActiveTrigger,
  DebugModeSettings,
  HideRulesSettings,
  PassiveModeSettings,
  PptRewriteLevel,
  PptRewriteSettings,
  PreclassConsentSettings,
  SubjectKey,
  SummaryPopoverSettings,
} from './types';

/** 九科顺序（与 types.ts 的 SubjectKey 保持一致；写死是为了不依赖运行时枚举） */
export const SUBJECT_KEYS: readonly SubjectKey[] = [
  'chinese',
  'math',
  'english',
  'physics',
  'chemistry',
  'biology',
  'politics',
  'history',
  'geography',
];

/** 三种「检测型」触发源（always 是"无条件"语义，不是检测源） */
export const DETECT_TRIGGERS: readonly ActiveTrigger[] = ['ppt', 'seewo-whiteboard', 'seewo-visualizer'];

/**
 * 单值触发方式 → 多选数组。
 *
 * `always` 展开成三个检测源：老语义是「只要上课就触发，不看检测」，
 * 而在新多选语义里没有"无条件"这个勾选项 —— 它最接近的含义是"三种源都算"。
 * 这个转换会让老用户从"不检测也触发"变成"三种源都检测"，属于**行为变化**，
 * 已写进 D02；若老师觉得不对，在设置里重新勾即可（三个勾都在，看得见）。
 */
export function triggersFromLegacy(mode: unknown): ActiveTrigger[] {
  if (mode === 'always') return [...DETECT_TRIGGERS];
  if (mode === 'ppt' || mode === 'seewo-whiteboard' || mode === 'seewo-visualizer') return [mode];
  return [];
}

/** 清洗一份多选数组：去非法值、去重、保持稳定顺序 */
export function sanitizeTriggers(raw: unknown): ActiveTrigger[] {
  if (!Array.isArray(raw)) return [];
  const out: ActiveTrigger[] = [];
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    if (!DETECT_TRIGGERS.includes(v as ActiveTrigger)) continue;
    if (out.includes(v as ActiveTrigger)) continue;
    out.push(v as ActiveTrigger);
  }
  return out;
}

/**
 * 迁移每科的触发方式。
 *
 * @param legacy 旧字段 `activeSubjectModes`（可能是 undefined / 脏值）
 * @param existing 新字段 `activeSubjectTriggers`（已存在则优先，不被旧值覆盖）
 */
export function migrateSubjectTriggers(
  legacy: unknown,
  existing: unknown,
): { triggers: Record<SubjectKey, ActiveTrigger[]>; warnings: string[] } {
  const warnings: string[] = [];
  const oldMap = (legacy && typeof legacy === 'object' ? legacy : {}) as Record<string, unknown>;
  const newMap = (existing && typeof existing === 'object' ? existing : {}) as Record<string, unknown>;
  const triggers = {} as Record<SubjectKey, ActiveTrigger[]>;

  for (const key of SUBJECT_KEYS) {
    const hasNew = Object.prototype.hasOwnProperty.call(newMap, key);
    if (hasNew) {
      // 新字段已存在：以它为准（幂等：再跑一次不会变）
      triggers[key] = sanitizeTriggers(newMap[key]);
      continue;
    }
    const raw = oldMap[key];
    if (raw !== undefined && raw !== 'off' && !['always', 'ppt', 'seewo-whiteboard', 'seewo-visualizer'].includes(String(raw))) {
      warnings.push(`科目 ${key} 的旧触发方式「${String(raw)}」不合法，已按「不自动触发」处理`);
    }
    triggers[key] = triggersFromLegacy(raw);
  }
  return { triggers, warnings };
}

/** 读取时用的解析口：新字段优先，没有则回落旧字段（消费点统一走这里，避免两套兼容分叉） */
export function resolveSubjectTriggers(
  settings: { activeSubjectTriggers?: unknown; activeSubjectModes?: unknown } | null | undefined,
  subject: SubjectKey,
): ActiveTrigger[] {
  const newMap = settings?.activeSubjectTriggers;
  if (newMap && typeof newMap === 'object' && Object.prototype.hasOwnProperty.call(newMap, subject)) {
    return sanitizeTriggers((newMap as Record<string, unknown>)[subject]);
  }
  const oldMap = settings?.activeSubjectModes;
  if (oldMap && typeof oldMap === 'object') {
    return triggersFromLegacy((oldMap as Record<string, unknown>)[subject]);
  }
  return [];
}

/** 空档位（全 0 = 不改）—— 默认值，安全优先 */
export function emptyRewriteBySubject(): Record<SubjectKey, PptRewriteLevel> {
  const out = {} as Record<SubjectKey, PptRewriteLevel>;
  for (const key of SUBJECT_KEYS) out[key] = 0;
  return out;
}

export const DEFAULT_PPT_REWRITE: PptRewriteSettings = {
  bySubject: emptyRewriteBySubject(),
  highlight: true,
};

export const DEFAULT_HIDE_RULES: HideRulesSettings = { duringClass: false, programs: [] };

export const DEFAULT_SUMMARY_POPOVER: SummaryPopoverSettings = { enabled: true, autoHideMs: 4000 };

export const DEFAULT_PASSIVE_MODE: PassiveModeSettings = { enabled: false };

export const DEFAULT_PRECLASS_CONSENT: PreclassConsentSettings = {
  enabled: true,
  leadSeconds: 120,
  askAgainNextLesson: false,
};

/**
 * Valpha-fix7：调试模式默认**关**。
 *
 * 它放宽的是一道安全门（课堂状态），默认开着等于「装完不管在不在上课都盯着屏幕」——
 * 那是老师从没同意过的事。默认关，用的人自己开，开了界面上有常驻提示。
 */
export const DEFAULT_DEBUG_MODE: DebugModeSettings = { enabled: false, includeWhiteboard: false };

/**
 * Valpha-fix7：旧三档 → 新 1–5 档的**唯一**映射表。
 *
 * | 旧值 | 新值 | 理由 |
 * | --- | --- | --- |
 * | `'off'` | `0` | 语义完全对应（不改） |
 * | `'minor'` | `2` | 旧「小改」= 阈值抬到 80、只补措辞 → 新 2 档（78）几乎同义 |
 * | `'major'` | `3` | 旧「大改」= 用学科基准（理科 deep 55 / 文科 light 78）→ 新 3 档（66） |
 *
 * 为什么 `major` 映射到 3 而不是 5：旧「大改」从来没有"无视学科"的含义，
 * 它只是"按该学科的常规幅度改"。映射到 5 会让所有升级用户的改写突然变激进，
 * 那是在老师没同意的情况下改变了他的课件 —— 升级不能让行为更危险。
 *
 * **幂等**：新值（数字 0–5）再跑一次映射结果不变（`migrateRewriteLevel(3) === 3`）。
 */
export const LEGACY_LEVEL_MAP: Readonly<Record<string, PptRewriteLevel>> = {
  off: 0,
  minor: 2,
  major: 3,
};

/** 单值档位收敛（幂等；认不出 → 0 = 不改） */
export function migrateRewriteLevel(raw: unknown): PptRewriteLevel {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return 0;
    const i = Math.round(raw);
    if (i <= 0) return 0;
    if (i >= 5) return 5;
    return i as PptRewriteLevel;
  }
  if (typeof raw === 'string') {
    const key = raw.trim();
    if (key === '') return 0;
    const mapped = LEGACY_LEVEL_MAP[key];
    if (mapped !== undefined) return mapped;
    // 也接受配置里写成字符串的数字（手改 settings.json 的常见形态）
    const n = Number(key);
    if (Number.isFinite(n)) return migrateRewriteLevel(n);
  }
  return 0;
}

/** 合法档位（0–5） */
const LEVELS: readonly PptRewriteLevel[] = [0, 1, 2, 3, 4, 5];

/**
 * 清洗课件幅度：**旧三档自动升到新 1–5 档**，非法值 → 0，缺科 → 0。
 *
 * 注意 `warnings` 的判定口径：旧三档是**正常升级**，不记 warning
 * （否则每个升级用户一进设置页就被告知"设置有问题"，那是假警报）；
 * 只有真正认不出的值（`'huge'` / 对象 / 布尔）才记一条。
 */
export function sanitizeRewrite(raw: unknown): { value: PptRewriteSettings; warnings: string[] } {
  const warnings: string[] = [];
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const bySrc = (src.bySubject && typeof src.bySubject === 'object' ? src.bySubject : {}) as Record<string, unknown>;
  const bySubject = emptyRewriteBySubject();
  for (const key of SUBJECT_KEYS) {
    const v = bySrc[key];
    if (v === undefined) continue;
    if (typeof v === 'string' && LEGACY_LEVEL_MAP[v.trim()] !== undefined) {
      // 旧三档：正常升级路径，不报 warning
      bySubject[key] = LEGACY_LEVEL_MAP[v.trim()];
      continue;
    }
    if (typeof v === 'number' && LEVELS.includes(Math.round(v) as PptRewriteLevel)) {
      bySubject[key] = Math.round(v) as PptRewriteLevel;
      continue;
    }
    if (typeof v === 'string' && v.trim() !== '' && LEVELS.includes(Number(v.trim()) as PptRewriteLevel)) {
      bySubject[key] = Number(v.trim()) as PptRewriteLevel;
      continue;
    }
    warnings.push(`科目 ${key} 的改写档位「${String(v)}」不合法，已按「不改」处理`);
  }
  return {
    value: {
      bySubject,
      highlight: src.highlight !== false,
      // fix3：缺省 = 逐次确认 / 球隐藏时仍可改写；脏值一律回落到安全默认
      silent: src.silent === true,
      allowWhenBallHidden: src.allowWhenBallHidden !== false,
    },
    warnings,
  };
}

/**
 * 清洗隐藏程序的列表：去空白、去重、限制长度与条数。
 *
 * 为什么限制：这是用户手输的字符串，会被拿去做「进程名精确匹配 + 窗口标题包含匹配」，
 * 空串会匹配一切（球永远消失），过长会拖慢每轮比对。
 */
export function sanitizeHidePrograms(raw: unknown): { value: string[]; warnings: string[] } {
  const warnings: string[] = [];
  if (raw === undefined) return { value: [], warnings };
  if (!Array.isArray(raw)) return { value: [], warnings: ['隐藏程序列表不是数组，已重置为空'] };
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const t = item.trim();
    if (!t) continue; // 空串会命中一切，必须丢弃
    if (t.length > 64) {
      warnings.push(`「${t.slice(0, 16)}…」超长，已忽略`);
      continue;
    }
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= 50) break;
  }
  return { value: out, warnings };
}

/**
 * 摘要浮窗收起时长夹取：0 = 常驻，其余夹到 2000–10000。
 *
 * Valpha-fix3 收紧口径：**0 是唯一的「常驻」哨兵**。
 * 之前 `Number(null) === 0` 会被夹成 2000（最短停留），`-1` 同理——脏值
 * 静默改行为，违背本文件头「脏值回落默认值」的约定。现在只接受 number 或
 * 非空数字字符串，负数 / null / undefined / 布尔 / 空串一律回落默认 4000。
 */
export function clampAutoHideMs(raw: unknown): number {
  if (raw === 0) return 0;
  if (typeof raw !== 'number' && typeof raw !== 'string') return DEFAULT_SUMMARY_POPOVER.autoHideMs;
  if (typeof raw === 'string' && raw.trim() === '') return DEFAULT_SUMMARY_POPOVER.autoHideMs;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_SUMMARY_POPOVER.autoHideMs;
  return Math.min(10000, Math.max(2000, Math.round(n)));
}

/** 课前提醒提前量夹取：60–300 秒 */
export function clampLeadSeconds(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_PRECLASS_CONSENT.leadSeconds;
  return Math.min(300, Math.max(60, Math.round(n)));
}

export interface MigrateResult {
  /** 补齐/迁移后的配置（新对象，不改入参） */
  data: Record<string, unknown>;
  /** 实际发生变化的键（用于日志：改了什么） */
  changed: string[];
  /** 需要提示用户的问题（脏值回落） */
  warnings: string[];
}

/**
 * 一次性把一轮新增的结构补齐（幂等）。
 *
 * 注意：**不删未知键**。`data` 是由入参浅拷贝出来的，未知键原样带过去。
 */
export function migrateSettingsV2(raw: unknown): MigrateResult {
  const changed: string[] = [];
  const warnings: string[] = [];
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const data: Record<string, unknown> = { ...src };

  // ① 触发方式：单值 → 多选
  const t = migrateSubjectTriggers(src.activeSubjectModes, src.activeSubjectTriggers);
  warnings.push(...t.warnings);
  if (!src.activeSubjectTriggers) {
    data.activeSubjectTriggers = t.triggers;
    changed.push('activeSubjectTriggers：由 activeSubjectModes 迁移');
  }

  // ② 课件幅度
  const rw = sanitizeRewrite(src.pptRewrite);
  warnings.push(...rw.warnings);
  if (!src.pptRewrite) {
    data.pptRewrite = rw.value;
    changed.push('pptRewrite：新增，默认全 off + 高亮开');
  } else {
    data.pptRewrite = rw.value;
  }

  // ③ 隐藏规则
  if (!src.hideRules) {
    data.hideRules = { ...DEFAULT_HIDE_RULES };
    changed.push('hideRules：新增，默认不隐藏');
  } else {
    const hp = sanitizeHidePrograms((src.hideRules as Record<string, unknown>).programs);
    warnings.push(...hp.warnings);
    data.hideRules = {
      duringClass: (src.hideRules as Record<string, unknown>).duringClass === true,
      programs: hp.value,
    };
  }

  // ④ 摘要浮窗
  if (!src.summaryPopover) {
    data.summaryPopover = { ...DEFAULT_SUMMARY_POPOVER };
    changed.push('summaryPopover：新增，默认开、4s 收起');
  } else {
    const sp = src.summaryPopover as Record<string, unknown>;
    data.summaryPopover = { enabled: sp.enabled !== false, autoHideMs: clampAutoHideMs(sp.autoHideMs) };
  }

  // ⑤ 被动模式
  if (!src.passiveMode) {
    data.passiveMode = { ...DEFAULT_PASSIVE_MODE };
    changed.push('passiveMode：新增，默认关');
  } else {
    data.passiveMode = { enabled: (src.passiveMode as Record<string, unknown>).enabled === true };
  }

  // ⑥ 课前预授权
  if (!src.preclassConsent) {
    data.preclassConsent = { ...DEFAULT_PRECLASS_CONSENT };
    changed.push('preclassConsent：新增，默认开、提前 120s');
  } else {
    const pc = src.preclassConsent as Record<string, unknown>;
    data.preclassConsent = {
      enabled: pc.enabled !== false,
      leadSeconds: clampLeadSeconds(pc.leadSeconds),
      // Valpha-fix7：缺省 = 拒绝后本节不再弹（历史口径），显式 true 才放行下一节
      askAgainNextLesson: pc.askAgainNextLesson === true,
    };
  }

  // ⑦ 调试模式（Valpha-fix7）
  if (!src.debugMode) {
    data.debugMode = { ...DEFAULT_DEBUG_MODE };
    changed.push('debugMode：新增，默认关');
  } else {
    const dm = src.debugMode as Record<string, unknown>;
    data.debugMode = { enabled: dm.enabled === true, includeWhiteboard: dm.includeWhiteboard === true };
  }

  return { data, changed, warnings };
}
