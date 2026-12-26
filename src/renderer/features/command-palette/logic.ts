/**
 * 命令面板（CommandPalette）的纯逻辑（渲染层测试补强）。
 *
 * 覆盖三块：
 * ① 命令清单：有哪些命令、顺序、哪些项带关键词（检索靠它）；
 * ② 模糊检索：子序列匹配（中文/英文子串与顺序包含）；
 * ③ 反馈分支：「引用屏幕 / 导出备份 / 导入备份」成功失败各说什么——
 *    这几条命令的结果原来被整个丢掉，用户点了没反馈；现在必须有确定的话术。
 *
 * 本文件只描述「命令长什么样」与「结果怎么说」，
 * 真正的副作用（调用 window.aibar / store）仍留在组件里——
 * 于是清单与话术都能在纯 Node 里单测。
 */
import type { ImportBackupResult, ToastKind } from '../../../shared/types';
import type { ProviderPreset } from '../../../shared/providers';

/** 命令清单项的纯描述（图标与执行体留在组件里） */
export interface CommandDescriptor {
  id: string;
  label: string;
  hint?: string;
  keywords: readonly string[];
  /** 选中后是否保持面板打开（导航型命令，如进入二级菜单） */
  keepOpen?: boolean;
}

/**
 * 根级命令清单（顺序即面板里的显示顺序）。
 *
 * 与组件里的定义逐条一致：label / hint / keywords 一个字都不能改，
 * 否则用户按记忆里的词就搜不到命令了。
 */
export const ROOT_COMMANDS: readonly CommandDescriptor[] = [
  {
    id: 'quiz',
    label: '出题',
    hint: '直达提问',
    keywords: ['chuti', '题目', '练习', '试卷', 'quiz', 'exam'],
  },
  {
    id: 'lesson',
    label: '备课',
    hint: '直达提问',
    keywords: ['beike', '教案', '教学设计', '课件', 'lesson'],
  },
  {
    id: 'translate',
    label: '翻译',
    hint: '直达提问',
    keywords: ['fanyi', 'fy', '译文', '英文', 'translate'],
  },
  {
    id: 'summarize',
    label: '总结',
    hint: '直达提问',
    keywords: ['zongjie', 'summary', '要点', '概括'],
  },
  {
    id: 'explain',
    label: '解释',
    hint: '直达提问',
    keywords: ['jieshi', 'explain', '含义', '是什么意思', '讲解'],
  },
  {
    id: 'polish',
    label: '润色',
    hint: '直达提问',
    keywords: ['runse', 'polish', '改写', '优化', '文笔'],
  },
  {
    id: 'export-session',
    label: '导出会话',
    hint: '当前会话 · Markdown',
    keywords: ['export', 'session', '导出', '会话', 'daochu'],
  },
  {
    id: 'new-session',
    label: '新建会话',
    keywords: ['new', 'session', '新建', '会话', '对话'],
  },
  {
    id: 'history',
    label: '打开历史',
    keywords: ['history', '历史', '会话记录', '记录'],
  },
  {
    /* Vbeta：实况窗「课堂」chip 删除后的可达入口。老师搜「课后 / 本节课 / 纪要」都能找到。 */
    id: 'class-minutes',
    label: '课堂纪要',
    hint: '本节课板书 / 提问 / 讲解时间线',
    keywords: ['ketangjiyao', 'jiyao', 'minutes', '课堂', '纪要', '课后', '本节课', '总结'],
  },
  {
    id: 'settings',
    label: '打开设置',
    keywords: ['settings', '设置', 'preferences', '偏好'],
  },
  {
    id: 'theme',
    label: '切换主题(浅/深)',
    keywords: ['theme', '主题', '深色', '浅色', 'dark', 'light'],
  },
  {
    id: 'model',
    label: '更换模型',
    keywords: ['model', '模型', 'provider', '提供商', '切换'],
    keepOpen: true,
  },
  {
    id: 'quote',
    label: '引用屏幕',
    keywords: ['quote', 'screen', '引用', '屏幕', '截图'],
  },
  {
    id: 'export',
    label: '导出备份',
    keywords: ['export', 'backup', '导出', '备份'],
  },
  {
    id: 'import',
    label: '导入备份',
    keywords: ['import', 'backup', '导入', '备份'],
  },
  {
    id: 'onboarding',
    label: '查看引导',
    keywords: ['onboarding', '引导', 'guide', '新手', '教程'],
  },
];

/**
 * 子序列模糊匹配：支持中文/英文子串与顺序包含。
 * 空查询一律命中（不筛掉任何命令）。
 */
export function fuzzyMatch(query: string, text: string): boolean {
  if (!query) return true;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const t = text.toLowerCase();
  if (t.includes(q)) return true;
  let i = 0;
  for (const ch of t) {
    if (ch === q[i]) i += 1;
    if (i === q.length) return true;
  }
  return false;
}

/** 命令的可检索文本：label + 全部关键词 */
export function commandSearchText(c: CommandDescriptor): string {
  return `${c.label} ${c.keywords.join(' ')}`;
}

/**
 * 按查询过滤命令（检索 label + 关键词）。
 * 泛型保留输入的元素类型——组件传进来的是带执行体的命令对象，过滤后仍是同一批对象。
 */
export function filterCommands<T extends CommandDescriptor>(list: readonly T[], query: string): T[] {
  return list.filter((c) => fuzzyMatch(query, commandSearchText(c)));
}

/** 二级菜单：提供商项 */
export interface ProviderItem {
  id: string;
  label: string;
  hint: string;
  keywords: string[];
  keepOpen: boolean;
}

/** 二级菜单：提供商列表（按查询过滤） */
export function buildProviderItems(providers: ProviderPreset[], query: string): ProviderItem[] {
  return providers.filter((p) => fuzzyMatch(query, `${p.name} ${p.id}`)).map((p) => ({
    id: `provider-${p.id}`,
    label: p.name,
    hint: p.baseUrl || '自定义接口',
    keywords: [p.id, p.name],
    keepOpen: true,
  }));
}

/** 二级菜单：模型项 */
export interface ModelItem {
  id: string;
  label: string;
  keywords: string[];
  /** 是否是当前正在用的模型（决定图标与高亮） */
  current: boolean;
}

/** 二级菜单：模型列表（按查询过滤） */
export function buildModelItems(models: string[], query: string, current?: string): ModelItem[] {
  return models.filter((m) => fuzzyMatch(query, m)).map((m) => ({
    id: `model-${m}`,
    label: m,
    keywords: [m],
    current: m === current,
  }));
}

/** toast 载荷（与 window.aibar.app.toast 的入参同构） */
export interface ToastPayload {
  id: string;
  kind: ToastKind;
  title: string;
  message: string;
}

/** 命令执行结果：成功带值 / 失败带异常 */
export type CommandOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** 异常 → 人话（Error 取 message，其它一律 String 化） */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 「引用屏幕」的反馈。
 *
 * - 截到了 → 不弹 toast（附件由主进程广播 SHOT_READY 挂进输入坞，再弹一次是噪音）；
 * - 没截到（返回空路径，受保护画面 / 没有屏幕源）→ 明确报错；
 * - 抛异常 → 明确报错。
 */
export function quoteScreenToast(outcome: CommandOutcome<string | null>): ToastPayload | null {
  if (outcome.ok) {
    if (!outcome.value) {
      return {
        id: 'quote-screen',
        kind: 'error',
        title: '引用屏幕失败',
        message: '没能截到屏幕内容（可能是受保护的画面，或没有可用的屏幕源）。',
      };
    }
    return null;
  }
  return {
    id: 'quote-screen',
    kind: 'error',
    title: '引用屏幕失败',
    message: errorMessage(outcome.error),
  };
}

/**
 * 「导出备份」的反馈。
 * - 导出成功 → 告诉用户存到哪了；
 * - 没路径（用户取消）→ 不打扰；
 * - 抛异常 → 明确报错。
 */
export function exportBackupToast(outcome: CommandOutcome<string | null>): ToastPayload | null {
  if (outcome.ok) {
    if (!outcome.value) return null;
    return {
      id: 'export-backup',
      kind: 'success',
      title: '已导出备份',
      message: outcome.value,
    };
  }
  return {
    id: 'export-backup',
    kind: 'error',
    title: '导出备份失败',
    message: errorMessage(outcome.error),
  };
}

/**
 * 「导入备份」的反馈。
 *
 * 手动导出的备份不含模型 API Key（打码导出）——同设置页一样要说清楚，
 * 否则用户看到 Key 空了会以为导入失败。
 * 提示放在路径前面：toast 正文最多显示 3 行，先保证「该做什么」不被截断。
 */
export function importBackupToast(
  outcome: CommandOutcome<ImportBackupResult | null>,
): ToastPayload | null {
  if (outcome.ok) {
    const result = outcome.value;
    if (!result) return null;
    return {
      id: 'import-backup',
      kind: result.secretsRedacted ? 'warn' : 'success',
      title: '已导入备份',
      message: result.secretsRedacted
        ? `出于安全，该备份不含模型 API Key，请到「模型与 API」重新填写。\n${result.path}`
        : result.path,
    };
  }
  return {
    id: 'import-backup',
    kind: 'error',
    title: '导入备份失败',
    message: explainImportError(errorMessage(outcome.error)),
  };
}

/**
 * 把「导入备份」的原始错误翻成老师能懂的话。
 *
 * V1.0.0-alpha：`store.importAll` 对坏文件是先 `JSON.parse` 再校验，
 * 所以选到非 AiBAR 的 JSON / 半截文件时，抛出来的是
 * `Expected property name or '}' in JSON at position 2` 这种英文技术错误。
 * 老师在「导入备份」这个救数据的场景下看到它，只会更慌。
 */
export function explainImportError(raw: string): string {
  const msg = (raw ?? '').trim();
  if (!msg) return '文件读不出来，请确认选的是 AiBAR 导出的备份文件。';
  if (/JSON at position|Unexpected token|Expected property|JSON\.parse/i.test(msg)) {
    return '这个文件不是有效的备份（内容不是合法 JSON 或已损坏）。请重新导出一次备份再试。';
  }
  if (/ENOENT|no such file/i.test(msg)) return '找不到这个文件，它可能已被移动或删除。';
  if (/EACCES|EPERM|permission/i.test(msg)) return '没有权限读取这个文件。请把它复制到桌面后再试。';
  return msg;
}

/**
 * 「导出会话」失败时的反馈。
 * 注意：这里非 Error 的异常兜底话术是「会话导出失败」，
 * 与其它命令的 String(err) 兜底不同——原实现就是这样，保持不变。
 */
export function exportSessionToast(error: unknown): ToastPayload {
  return {
    id: 'export-fail',
    kind: 'error',
    title: '导出失败',
    message: error instanceof Error ? error.message : '会话导出失败',
  };
}
