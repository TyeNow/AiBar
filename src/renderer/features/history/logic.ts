/**
 * history/logic.ts（本轮：数据安全三件套的可单测纯逻辑）
 *
 * 这里只放**纯函数**：不 import React、不碰 window、不读时钟（`now` 由调用方传入），
 * 所以它能被 `node --test tests/ui-history-recycle.test.mjs` 直接指着编译产物
 * `dist-electron/renderer/features/history/logic.js` 跑（tsconfig.electron.json 的
 * include 里已有 `src/renderer/features/<分组>/logic.ts` 这一条通配）。
 *
 * 两块内容放同一个文件，是因为它们同属「恢复类的界面文案」：
 *   ① 「最近删除」分区：过期筛选、排序、每行副信息、危险操作确认文案；
 *   ② 「恢复备份」预览：备份时间/大小/条数摘要、包含内容、确认文案。
 * 这些字符串错一个字都不会报错，只会让用户在「救数据」的那一刻理解错，
 * 所以它们必须被表驱动用例钉死，而不是散在 JSX 里随手拼。
 */
import type { BackupContentKey } from '../../../shared/types';

/** 一天的毫秒数（与 src/main/recycle-bin.ts 的 DAY_MS 同口径） */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** 保留期（天）：与 src/main/recycle-bin.ts 的 RECYCLE_RETENTION_DAYS 必须一致 */
export const RECYCLE_RETENTION_DAYS = 30;

/** 剩余天数 ≤ 该值时视为「马上就没」，界面上要单独提醒一句 */
export const EXPIRING_SOON_DAYS = 3;

/* ============================================================
 * 一、「最近删除」分区
 * ============================================================ */

/** 「最近删除」列表项的**结构化**形状（主进程 RecycleSessionMeta 的子集） */
export interface RecycleItem {
  id: string;
  title: string;
  messageCount: number;
  /** 进回收站的时间 */
  deletedAt: number;
  /** 到期时间（缺失时按 deletedAt + 保留期现算） */
  expiresAt?: number;
}

/** 到期时间：优先用记录自己的 expiresAt，缺失/脏值按 deletedAt + 保留期现算 */
export function expiresAtOf(item: Pick<RecycleItem, 'deletedAt' | 'expiresAt'>): number {
  if (Number.isFinite(item.expiresAt)) return item.expiresAt as number;
  const base = Number.isFinite(item.deletedAt) ? item.deletedAt : 0;
  return base + RECYCLE_RETENTION_DAYS * DAY_MS;
}

/**
 * 是否已过保留期。边界取 `now >= 到期时间`（到点即算过期）：
 * 「最多保留 30 天」是上限，不能因为差 1 毫秒就多留一条。
 */
export function isExpired(item: Pick<RecycleItem, 'deletedAt' | 'expiresAt'>, now: number): boolean {
  return now >= expiresAtOf(item);
}

/**
 * 过滤 + 排序成「最近删除」里真正该显示的那份列表。
 *
 * 为什么渲染层还要再判一次过期（主进程已经过滤过）：
 * 抽屉可能开着一两个小时不动，期间某条记录到期了；主进程只在「打开时」清理一次，
 * 界面上那条记录就成了点不动的僵尸行。这里按当前时刻再筛一遍，代价是一次遍历。
 */
export function visibleRecycle(items: readonly RecycleItem[], now: number): RecycleItem[] {
  return items
    .filter((it) => !isExpired(it, now))
    .slice()
    .sort((a, b) => {
      if (b.deletedAt !== a.deletedAt) return b.deletedAt - a.deletedAt;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

/**
 * 把主进程返回的任意数组收敛成 RecycleItem[]。
 * 逐字段校验而不是直接 `as`：IPC 返回值可能来自旧版本主进程或坏数据，
 * 一条 `deletedAt: NaN` 的记录会让整份列表的剩余天数全变成 NaN。
 * 未通过校验的条目静默丢弃——「少显示一条」好过「整块列表算错」。
 */
export function normalizeRecycleEntries(raw: unknown, now: number): RecycleItem[] {
  if (!Array.isArray(raw)) return [];
  const items: RecycleItem[] = [];
  for (const value of raw) {
    if (value === null || typeof value !== 'object') continue;
    const v = value as Record<string, unknown>;
    if (typeof v.id !== 'string' || !v.id.trim()) continue;
    if (typeof v.deletedAt !== 'number' || !Number.isFinite(v.deletedAt)) continue;
    const expiresAt =
      typeof v.expiresAt === 'number' && Number.isFinite(v.expiresAt) ? v.expiresAt : undefined;
    items.push({
      id: v.id,
      title: typeof v.title === 'string' && v.title.trim() ? v.title : '未命名会话',
      messageCount:
        typeof v.messageCount === 'number' && Number.isFinite(v.messageCount)
          ? Math.max(0, Math.trunc(v.messageCount))
          : 0,
      deletedAt: v.deletedAt,
      expiresAt,
    });
  }
  // 渲染层再按当前时刻筛一遍：抽屉可能一直开着，期间某条会到期
  return visibleRecycle(items, now);
}

/** 还剩多少天可恢复（向上取整：剩 0.2 天显示「还有 1 天」，不会显示成 0 却还能点） */
export function remainingDays(
  item: Pick<RecycleItem, 'deletedAt' | 'expiresAt'>,
  now: number,
): number {
  const left = expiresAtOf(item) - now;
  if (left <= 0) return 0;
  return Math.ceil(left / DAY_MS);
}

/** 删除距今多久（人话版：今天 / 昨天 / N 天前） */
export function deletedAgoText(deletedAt: number, now: number): string {
  const diff = now - deletedAt;
  if (!Number.isFinite(diff) || diff <= 0) return '刚刚删除';
  const days = Math.floor(diff / DAY_MS);
  if (days <= 0) return '今天删除';
  if (days === 1) return '昨天删除';
  return `${days} 天前删除`;
}

/** 距离被自动清理还有多久（人话版） */
export function remainingText(
  item: Pick<RecycleItem, 'deletedAt' | 'expiresAt'>,
  now: number,
): string {
  const days = remainingDays(item, now);
  return days <= 0 ? '即将清理' : `还有 ${days} 天清理`;
}

/**
 * 一行的副信息：`5 条消息 · 昨天删除 · 还有 29 天清理`。
 * 三段里任何一段算不出来就少一段，绝不打印 `undefined 条消息`。
 */
export function recycleRowMeta(item: RecycleItem, now: number): string {
  const parts: string[] = [];
  const count = Number.isFinite(item.messageCount) ? Math.max(0, Math.trunc(item.messageCount)) : 0;
  parts.push(`${count} 条消息`);
  parts.push(deletedAgoText(item.deletedAt, now));
  parts.push(remainingText(item, now));
  return parts.join(' · ');
}

/** 分区标题：有条数时带上条数（`最近删除（2）`），空时只显示标题 */export function recycleSectionTitle(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  return n > 0 ? `最近删除（${n}）` : '最近删除';
}

/** 空态文案：顺手把规则说清（用户最想知道的是「还能不能找回」） */
export function recycleEmptyText(): string {
  return `这里还空着。删掉的会话会先放进「最近删除」，保留 ${RECYCLE_RETENTION_DAYS} 天后自动清理。`;
}

/**
 * 通道未接线时的说明。
 * 刻意说「当前版本还没接线」而不是假装「没有已删除的会话」——
 * 前者是诚实的不可用，后者是骗用户他的会话已经没了。
 */
export function recycleUnavailableText(): string {
  // V1.0.0-alpha：原先这句会把「主进程通道」「aibar:recycle:list」「尚未接线」这些
  // 内部术语直接甩给老师。通道已接通，这句只在通道异常时才会出现 ——
  // 那时老师需要的是一句能行动的话，不是内部实现名。
  return '「最近删除」暂时读不出来。请重启 AiBAR 再试；若一直这样，请导出诊断包发给我们。';
}

/** 读取失败（通道在但抛错）的说明 */
export function recycleErrorText(reason: string): string {
  const r = reason.trim();
  return r ? `「最近删除」读取失败：${r}` : '「最近删除」读取失败，请稍后重试。';
}

/** 该行是否值得单独提醒（剩余天数 ≤ 3） */
export function isExpiringSoon(item: Pick<RecycleItem, 'deletedAt' | 'expiresAt'>, now: number): boolean {
  const d = remainingDays(item, now);
  return d > 0 && d <= EXPIRING_SOON_DAYS;
}

/** 分区顶部小字：只剩几条快到期时提醒一句，否则只讲保留期 */
export function recycleHintText(items: readonly RecycleItem[], now: number): string {
  const soon = items.filter((it) => isExpiringSoon(it, now)).length;
  if (soon > 0) return `保留 ${RECYCLE_RETENTION_DAYS} 天，其中 ${soon} 条不到 ${EXPIRING_SOON_DAYS} 天就会被清理。`;
  return `保留 ${RECYCLE_RETENTION_DAYS} 天，到期自动清理。`;
}

/** 彻底删除的确认语（二次确认，必须点名是哪条会话） */
export function purgeConfirmText(title: string): string {
  const t = title.trim() || '未命名会话';
  return `「${t}」将从回收站里彻底删除，无法再恢复。确定吗？`;
}

/** 恢复成功提示 */
export function restoredText(title: string): string {
  const t = title.trim() || '未命名会话';
  return `已恢复会话「${t}」`;
}

/** 彻底删除成功提示 */
export function purgedText(title: string): string {
  const t = title.trim() || '未命名会话';
  return `已彻底删除「${t}」`;
}

/* ============================================================
 * 二、「恢复备份」预览
 * ============================================================ */

/** 备份条目的**结构化**形状（BackupEntry 的子集；`path` 等不参与文案的字段不要求） */
export interface BackupEntryView {
  file: string;
  size: number;
  ts: number;
  contents: BackupContentKey[];
  auto?: boolean;
  metaOk?: boolean;
  summary?: { sessions?: number; prompts?: number; notes?: number };
}

/** 内容分类 → 中文名（与 BackupPanel 的 CONTENT_LABEL 同口径） */
const CONTENT_LABEL: Record<BackupContentKey, string> = {
  sessions: '会话',
  prompts: '提示词',
  settings: '设置',
  notes: '便签',
};

/** 字节数 → 人话（B / KB / MB）；脏数据按 0 B 显示，不打印 NaN */
export function formatBytes(bytes: number): string {
  const n = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 本地时间 `YYYY-MM-DD HH:MM`（备份时间展示；不用 toLocaleString，避免不同机器格式漂移） */
export function formatBackupTime(ts: number): string {
  if (!Number.isFinite(ts)) return '时间未知';
  const d = new Date(ts);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 这份备份声明装了什么。
 * `metaOk === false`（元信息读不懂）时**绝不**列出四个分类——那会让用户以为
 * 「包含会话」= 回滚一定能救回会话，而文件里可能什么都没有（backup-meta.ts 的核心立场）。
 */
export function describeBackupContents(entry: BackupEntryView): string {
  if (entry.metaOk === false) return '元信息不可读，恢复以文件内容为准';
  const picked = Array.isArray(entry.contents) ? entry.contents.filter((k) => k in CONTENT_LABEL) : [];
  if (picked.length === 0) return '这份备份未声明包含内容';
  return picked.map((k) => CONTENT_LABEL[k]).join(' · ');
}

/** 条数摘要里缺一项就写「未知」，绝不写 0（0 条会话和「没读出来」是两件事） */
function countText(value: number | undefined, unit: string): string {
  return Number.isFinite(value) ? `${value} ${unit}` : `未知${unit}`;
}

/** 一行式摘要：`3 条会话 · 8 条提示词 · 0 条便签` */
export function backupSummaryLine(entry: BackupEntryView): string {
  const s = entry.summary ?? {};
  return [
    countText(s.sessions, '条会话'),
    countText(s.prompts, '条提示词'),
    countText(s.notes, '条便签'),
  ].join(' · ');
}

/** 预览卡上要展示的字段（顺序即界面顺序）：备份时间 / 文件大小 / 三类条数 / 包含内容 / 来源 */
export function backupPreviewFields(entry: BackupEntryView): Array<{ label: string; value: string }> {
  const s = entry.summary ?? {};
  return [
    { label: '备份时间', value: formatBackupTime(entry.ts) },
    { label: '文件大小', value: formatBytes(entry.size) },
    { label: '会话', value: countText(s.sessions, '条') },
    { label: '提示词', value: countText(s.prompts, '条') },
    { label: '便签', value: countText(s.notes, '条') },
    { label: '包含内容', value: describeBackupContents(entry) },
    { label: '来源', value: entry.auto === true ? '自动备份' : entry.auto === false ? '手动导出' : '未知' },
    { label: '文件名', value: entry.file },
  ];
}

/**
 * 预览卡顶部的一句话结论：让用户不用读字段表就知道「点了会发生什么」。
 */
export function backupPreviewHeadline(entry: BackupEntryView): string {
  const s = entry.summary ?? {};
  if (entry.metaOk === false) {
    return '这份备份的元信息读不懂，恢复时以文件里的实际内容为准。';
  }
  return `这份备份（${formatBackupTime(entry.ts)}）含 ${backupSummaryLine(entry)}。`;
}

/**
 * 二次确认文案。
 * 必须把「覆盖」和「不可撤销」两件事都说明白——恢复是唯一会**主动抹掉当前数据**的操作
 * （store.importAll 之前只留一份 pre-restore 快照，界面上没有回退按钮）。
 */
export function restoreConfirmText(entry: BackupEntryView): string {
  const when = formatBackupTime(entry.ts);
  const size = formatBytes(entry.size);
  return `恢复 ${when} 的这份备份（${size}，${backupSummaryLine(entry)}）会用它的内容覆盖现在的全部数据，且无法撤销。确定恢复吗？`;
}
