/**
 * diagnostics-report.ts —— 诊断报告的「组装 + 脱敏」纯函数（V1.8.5）。
 *
 * 这份文件只放纯函数：**不 import electron、不碰 fs、不读时钟、无副作用**，
 * 同一个入参调用两次结果必然相等 —— 所以能被 `node --test` 在纯 Node 里直接单测，
 * 不需要起 Electron（起 Electron 在本机会被 `ELECTRON_RUN_AS_NODE=1` 坑成纯 Node 模式）。
 *
 * 为什么脱敏要在这里做、而不是在 zip 那层：
 * 诊断包是**要发给别人**的文件（用户直接把 zip 发回给客服/技术支持）。
 * 只要 API Key 以任何形式出现在包里的任何一个字节里，用户的额度就等于送人。
 * 所以脱敏发生在「组装报告」这一步——报告是所有产物的唯一数据源，
 * 报告里没有明文 Key，导出的 json/txt 自然也没有。
 *
 * 两道防线（缺一不可）：
 * ① 结构化打码：复用 `redactBackupSecrets`（与「手动导出备份」同一套规则），
 *    把 settings 里三处 API Key 清成空字符串；
 * ② 明文兜底：把①清掉的**原始明文**拿出来，对报告里的每一个字符串做全文替换，
 *    防止 Key 出现在别处（提示词模板里粘了 Key、错误日志里打印了 Key……）。
 *    第②道防线保证：报告的 JSON 序列化结果里**绝不出现**任何 API Key 明文。
 */
import type { DiagnosticsReport, ScheduleLesson } from '../shared/types';
import { redactBackupSecrets } from './backup-redact';

/** 错误日志文件不存在时写进报告的说明（不是异常，是「本次运行没有错误记录」） */
export const NO_ERROR_LOG_TEXT = '本次运行没有错误记录';

/** 命中后被替换成的占位文本 */
export const SECRET_PLACEHOLDER = '（已脱敏）';

/**
 * 参与全文替换的最短明文长度。
 * 低于 4 个字符的串太可能是误伤（"abc"、"是"），替换掉反而把报告搞乱；
 * 真实 API Key 远长于此，这个阈值只影响极端情况。
 */
const MIN_SECRET_LENGTH = 4;

/**
 * 字段名是否属于「密钥类」字段。
 *
 * V1.0.0-alpha 审查实测：原来只认 `apiKey / api_key / API-KEY` 三种写法，
 * 于是 `token` / `secret` / `password` / `Authorization` 这些**同样致命**的字段
 * 会原样进诊断包。老师按「导出诊断包发给我们」操作，等于把凭据发出来。
 * 现在按语义族匹配（任意嵌套层级）。
 */
/** 实际判定：兼容驼峰与连字符/下划线两种命名习惯 */
function isSecretField(name: string): boolean {
  if (/^api[-_]?key$/i.test(name)) return true;
  if (/^(?:token|secret|password|passwd|pwd|credential|authorization|cookie)$/i.test(name)) return true;
  // 驼峰：xxxToken / xxxSecret / xxxApiKey / xxxPassword
  if (/(?:Token|Secret|Password|Passwd|ApiKey|APIKey|Credential|Authorization|Cookie)$/.test(name)) return true;
  // 连字符/下划线：xxx-token / xxx_secret / X-Api-Key（实测这个漏过，头部常见写法）
  if (/(?:^|[-_])(?:token|secret|password|passwd|pwd|credential|authorization|cookie)(?:$|[-_])/i.test(name)) {
    return true;
  }
  if (/(?:^|[-_])api[-_]?key(?:$|[-_])/i.test(name)) return true;
  return false;
}

/**
 * 把 URL 里的凭据打码（保留结构，便于排查）。
 *
 * 两处真实泄漏（实测）：
 * - `classIslandHttpUrl: "http://h:8080?token=sk-…"` —— query 参数里的 token
 * - `baseUrl: "https://user:sk-…@api.example.com/v1"` —— userinfo 里的密码
 * 这两种都不在「字段名叫 apiKey」的覆盖范围内，必须按值处理。
 */
function redactUrlSecrets(raw: string): string {
  let out = raw;
  // 1) userinfo：scheme://user:secret@host  → scheme://user:***@host
  out = out.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/?#@]*):([^/?#@]*)@/i, (_m, scheme: string, user: string) => {
    return `${scheme}${user}:***@`;
  });
  // 2) query / fragment 里的密钥类参数：key=value → key=***
  out = out.replace(/([?&#])([^=&#]+)=([^&#]*)/g, (whole, sep: string, key: string, value: string) => {
    if (!value) return whole;
    if (isSecretField(decodeURIComponent(key).replace(/\+/g, ' ')) || /key|token|secret|pass|auth/i.test(key)) {
      return `${sep}${key}=***`;
    }
    return whole;
  });
  return out;
}

/** 普通对象（排除 null 与数组） */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 从**原始**配置里收集所有密钥类字段的明文值。
 *
 * 递归查找（不只 settings.apiKey / visionApi.apiKey / voiceRecognition.apiKey 三处），
 * 这样将来新增一个分组忘了打码，也能被兜住。
 *
 * @param settings 原始（未脱敏）配置
 * @returns 去重后的密钥明文数组
 */
export function collectSecretValues(settings: unknown): string[] {
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!isPlainObject(value)) return;
    for (const [key, val] of Object.entries(value)) {
      if (isSecretField(key)) {
        if (typeof val === 'string' && val.trim()) found.add(val.trim());
      } else {
        walk(val);
      }
    }
  };
  walk(settings);
  return [...found];
}

/**
 * 递归把**所有**密钥类字段清成空字符串。
 *
 * 与 `redactBackupSecrets` 的区别：后者只清「已知的三个位置」，且刻意不新增字段
 * （避免给老备份改结构）；这里针对的是「报告」这个全新产物，
 * 且额外兜住任何嵌套层级上的 apiKey 字段——宁可漏掉一个字段名，也不要漏掉一把 Key。
 *
 * @param value 任意结构
 * @returns 深拷贝后的结果（原对象不被修改）
 */
export function scrubApiKeyFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubApiKeyFields);
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    // 字段存在但类型不对（数字/null）也照样清空：那不是可用 Key，留着只会变成脏值
    if (isSecretField(key)) {
      out[key] = '';
      continue;
    }
    /**
     * 字符串值里可能嵌着凭据（URL 的 query token / userinfo 密码），
     * 字段名本身却完全无害（`classIslandHttpUrl` / `baseUrl`）——必须按值打码。
     */
    out[key] = typeof val === 'string' ? redactUrlSecrets(val) : scrubApiKeyFields(val);
  }
  return out;
}

/**
 * 把文本里出现的密钥明文替换成占位符。
 *
 * @param text 原始文本
 * @param secrets 密钥明文列表
 * @returns 替换后的文本
 */
export function scrubSecretsInText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length < MIN_SECRET_LENGTH) continue;
    // 用 split/join 而不是正则：密钥里可能有正则元字符，不必转义
    if (out.includes(secret)) out = out.split(secret).join(SECRET_PLACEHOLDER);
  }
  return out;
}

/**
 * 递归把结构里所有字符串里的密钥明文替换掉。
 *
 * @param value 任意结构
 * @param secrets 密钥明文列表
 * @returns 深拷贝后的结果（原对象不被修改）
 */
export function scrubSecretsDeep(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === 'string') return scrubSecretsInText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => scrubSecretsDeep(item, secrets));
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) out[key] = scrubSecretsDeep(val, secrets);
  return out;
}

/**
 * 生成脱敏后的配置快照。
 *
 * 第一步复用 `redactBackupSecrets`——与「手动导出备份」同一套规则、同一个口径，
 * 不会两处逻辑漂移；第二步再兜一遍所有嵌套层级上的 apiKey 字段。
 *
 * @param settings 原始配置
 * @returns 脱敏后的配置快照（一定是新对象，不动入参）
 */
export function redactDiagnosticsSettings(settings: unknown): Record<string, unknown> {
  const payload = redactBackupSecrets({ settings: settings as Record<string, unknown> });
  const base = isPlainObject(payload.settings) ? payload.settings : {};
  return scrubApiKeyFields(base) as Record<string, unknown>;
}

/** 组装报告所需的原始素材（由 diagnostics.ts 从主进程各处采集后传入） */
export interface DiagnosticsReportInput {
  /** 应用版本号（app-version.ts 的 appVersion()） */
  appVersion: string;
  /** 运行时信息 */
  runtime: DiagnosticsReport['runtime'];
  /** 主进程内存占用（字节） */
  memory: DiagnosticsReport['memory'];
  /** 原始配置（未脱敏，函数内部负责脱敏） */
  settings: unknown;
  /** 数据规模统计；读不到就是 null */
  stats: DiagnosticsReport['stats'];
  /** 最近一次课表快照；没有课表就是 null */
  schedule: DiagnosticsReport['schedule'];
  /** 错误日志 */
  errorLog: DiagnosticsReport['errorLog'];
  /** R13 检测判定路径（可选；采集方拿不到就不带） */
  detection?: DiagnosticsReport['detection'];
  /** 采集时间（ISO 字符串） */
  collectedAt: string;
}

/**
 * 组装诊断报告（纯函数）。
 *
 * 顺序很重要：
 * 1. 先从原始配置里收集密钥明文（后面要用）；
 * 2. 再生成脱敏后的配置快照；
 * 3. 最后对**整个报告**做一次明文兜底替换——包括错误日志、提示词模板、课表备注等一切字符串。
 *
 * @param input 采集到的原始素材
 * @returns 可安全外发的诊断报告
 */
export function buildDiagnosticsReport(input: DiagnosticsReportInput): DiagnosticsReport {
  const secrets = collectSecretValues(input.settings);
  const settings = redactDiagnosticsSettings(input.settings);

  const report: DiagnosticsReport = {
    collectedAt: input.collectedAt,
    appVersion: input.appVersion,
    runtime: { ...input.runtime },
    memory: { ...input.memory },
    settings,
    stats: { ...input.stats },
    schedule: input.schedule,
    errorLog: { ...input.errorLog },
    // 用展开而不是直接赋值：调用方没传时字段整体不出现（老诊断包的形状保持不变）
    ...(input.detection ? { detection: { ...input.detection } } : {}),
  };

  // 最后一遍：任何字符串里出现的密钥明文都被替换掉（含错误日志里的）
  return scrubSecretsDeep(report, secrets) as DiagnosticsReport;
}

/**
 * 从配置里挑出「最近一次课表快照」。
 *
 * 课表本身没有敏感信息（科目/时间/班级/课题），但课题里可能粘了 Key，
 * 所以最终仍会经过报告层的明文兜底。
 *
 * @param settings 原始配置
 * @returns 课表快照；没有录入课表时返回 null
 */
export function pickScheduleSnapshot(settings: unknown): DiagnosticsReport['schedule'] {
  if (!isPlainObject(settings)) return null;
  const schedule = settings.schedule;
  if (!isPlainObject(schedule)) return null;
  const lessons = Array.isArray(schedule.lessons) ? (schedule.lessons as ScheduleLesson[]) : [];
  if (lessons.length === 0) return null;
  return {
    enabled: schedule.enabled === true,
    prepLeadMin: typeof schedule.prepLeadMin === 'number' ? schedule.prepLeadMin : 0,
    lessons,
  };
}
