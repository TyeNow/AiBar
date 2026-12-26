/**
 * recycle-bin.ts（本轮：会话回收站「最近删除」）
 *
 * 这个文件只放**纯函数**：不 import electron、不碰 fs、不读时钟
 * （`now` 一律由调用方传进来），同一入参两次调用结果必然相等——
 * 所以它能被 `node --test tests/recycle-bin.test.mjs` 直接指着编译产物
 * `dist-electron/main/recycle-bin.js` 跑，不需要起 Electron，也不需要真的在磁盘上造文件。
 *
 * 为什么把「保留期 / 过期判定 / 文件名校验 / 记录解析」拆成纯函数：
 * 这三件事坏掉的时候**没有任何声音**——一条已经过期 3 天的会话还挂在「最近删除」里，
 * 或者一条好好的会话因为文件名里混进了路径分隔符而被写到了别处，界面上都看不出来。
 * 拆出来之后它们第一次可以被一组表驱动用例钉死。
 *
 * 目录约定（IO 在 store.ts 里，本文件只产出/校验数据）：
 *   <userData>/recycle/sessions/<sessionId>.json
 * 每份文件自包含，形如：
 *   { "_aibarRecycle": { schema, id, title, messageCount, sessionUpdatedAt, deletedAt, expiresAt },
 *     "session": { ...完整 Session... } }
 * 一份文件 = 一条记录，删掉文件 = 彻底删除。不另建索引文件：索引与数据不一致
 * 是回收站最容易长出来的幽灵记录（列表里有一条、点恢复却说不存在）。
 */
import type { RecycleSessionMeta, Session } from '../shared/types';

/** 回收站保留期（天）。产品口径：会话删除后可在「最近删除」里找回 30 天。 */
export const RECYCLE_RETENTION_DAYS = 30;

/** 一天的毫秒数（保留期换算的原子单位） */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** 保留期（毫秒）= 30 天 */
export const RECYCLE_RETENTION_MS = RECYCLE_RETENTION_DAYS * DAY_MS;

/** 记录结构版本：将来字段语义变化时用它区分，读到不认识的版本按「读不懂」处理 */
export const RECYCLE_SCHEMA = 1;

/** userData 下的回收站根目录名 */
export const RECYCLE_ROOT_DIR_NAME = 'recycle';

/** 回收站根目录下的会话子目录名（将来便签/附件各有自己的子目录） */
export const RECYCLE_SESSIONS_DIR_NAME = 'sessions';

/** 单条记录的文件后缀 */
export const RECYCLE_FILE_SUFFIX = '.json';


/** 一份回收站文件的完整内容 */
/** 向后兼容再导出：`RecycleSessionMeta` 的定义已移到 `shared/types.ts`（AIBAR_API 需要它） */
export type { RecycleSessionMeta };

export interface RecycleRecord {
  _aibarRecycle: RecycleSessionMeta;
  session: Session;
}

/** 会话 id 的合法字符集：只认 UUID 那套（大小写字母 / 数字 / 下划线 / 连字符） */
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * 把任意字符串收敛成可安全落盘的文件名主干。
 * 只认 SAFE_ID：任何含 `..`、`/`、`\`、空格的 id 都返回 null——
 * 这些不是「需要转义的 id」，而是「根本不该出现在这里的数据」，
 * 宁可拒绝删除也不能让它把文件写到回收站目录之外去。
 */
export function safeSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const id = raw.trim();
  return SAFE_ID.test(id) ? id : null;
}

/** 会话 id → 回收站文件名；id 不合法时返回 null（调用方据此拒绝删除） */
export function recycleFileName(rawId: unknown): string | null {
  const id = safeSessionId(rawId);
  return id === null ? null : `${id}${RECYCLE_FILE_SUFFIX}`;
}

/** 回收站文件名 → 会话 id；不是本模块产出的文件名（前缀不符 / 后缀不符 / id 非法）返回 null */
export function sessionIdFromFileName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  if (!name.endsWith(RECYCLE_FILE_SUFFIX)) return null;
  return safeSessionId(name.slice(0, name.length - RECYCLE_FILE_SUFFIX.length));
}

/** 会话标题快照：去掉首尾空白，空标题回落「未命名会话」，超长截断避免把列表撑爆 */
export function snapshotTitle(raw: unknown): string {
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (!t) return '未命名会话';
  return t.length > 120 ? `${t.slice(0, 120)}…` : t;
}

/** 消息条数：只认数组长度，脏数据当 0 条 */
function countMessages(session: Session | null | undefined): number {
  const messages = session?.messages;
  return Array.isArray(messages) ? messages.length : 0;
}

/**
 * 构造元信息（纯函数）。
 * `deletedAt` 由调用方传入而不是在这里 Date.now()：这样「删除时间」与
 * 「到期时间」永远来自同一个时刻，跨零点删除也不会出现 expiresAt 比 deletedAt 早的怪值。
 */
export function buildRecycleMeta(session: Session, deletedAt: number): RecycleSessionMeta {
  return {
    schema: RECYCLE_SCHEMA,
    id: session.id,
    title: snapshotTitle(session.title),
    messageCount: countMessages(session),
    sessionUpdatedAt: Number.isFinite(session.updatedAt) ? session.updatedAt : deletedAt,
    deletedAt,
    expiresAt: deletedAt + RECYCLE_RETENTION_MS,
  };
}

/** 构造一份完整记录（会话本体原样保存，不裁剪——回收站是用来「原样捞回来」的） */
export function buildRecycleRecord(session: Session, deletedAt: number): RecycleRecord {
  return { _aibarRecycle: buildRecycleMeta(session, deletedAt), session };
}

/**
 * 这条记录什么时候到期。
 * 优先用落盘的 `expiresAt`；缺失/脏值时按 `deletedAt + 保留期` 现算——
 * 老版本或手改过的文件不会因为少一个字段就变成「永不清理」或「立刻清理」。
 */
export function expiresAtOf(meta: Pick<RecycleSessionMeta, 'deletedAt' | 'expiresAt'>): number {
  if (Number.isFinite(meta.expiresAt)) return meta.expiresAt;
  const base = Number.isFinite(meta.deletedAt) ? meta.deletedAt : 0;
  return base + RECYCLE_RETENTION_MS;
}

/**
 * 是否已过保留期。边界取 `now >= expiresAt`（到点即过期）：
 * 保留期是「最多还能找回 30 天」，第 30 天整点之后就应当清理掉，
 * 不能因为「还没满 30 天 1 毫秒」再多留一条。
 */
export function isExpired(meta: Pick<RecycleSessionMeta, 'deletedAt' | 'expiresAt'>, now: number): boolean {
  return now >= expiresAtOf(meta);
}

/** 按删除时间倒序（同刻删除的按 id 升序，保证结果稳定、可做深比较） */
function byDeletedAtDesc(a: RecycleSessionMeta, b: RecycleSessionMeta): number {
  if (b.deletedAt !== a.deletedAt) return b.deletedAt - a.deletedAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 仍然可恢复的记录（未过期），按删除时间倒序 */
export function liveMetas<T extends Pick<RecycleSessionMeta, 'id' | 'deletedAt' | 'expiresAt'>>(
  metas: readonly T[],
  now: number,
): T[] {
  return metas.filter((m) => !isExpired(m, now)).sort(byDeletedAtDesc as never);
}

/** 已经过期、应当被清理掉的记录 */
export function expiredMetas<T extends Pick<RecycleSessionMeta, 'deletedAt' | 'expiresAt'>>(
  metas: readonly T[],
  now: number,
): T[] {
  return metas.filter((m) => isExpired(m, now));
}

/** 还剩多少天（向上取整：还剩 0.2 天也显示「还有 1 天」，不能显示成「0 天」却还没清） */
export function remainingDays(
  meta: Pick<RecycleSessionMeta, 'deletedAt' | 'expiresAt'>,
  now: number,
): number {
  const left = expiresAtOf(meta) - now;
  if (left <= 0) return 0;
  return Math.ceil(left / DAY_MS);
}

/** 已经删了多少天（向下取整：删了 23 小时算「今天删的」） */
export function deletedDaysAgo(
  meta: Pick<RecycleSessionMeta, 'deletedAt'>,
  now: number,
): number {
  const diff = now - meta.deletedAt;
  if (!Number.isFinite(diff) || diff <= 0) return 0;
  return Math.floor(diff / DAY_MS);
}

/**
 * 从落盘文本解析一份记录。
 *
 * 三态（与 backup-meta.ts 的立场一致：读不懂就说读不懂，绝不替它猜）：
 * ① 解析成功且 meta/session 都自洽 → 返回记录；
 * ② 解析成功但结构不对（meta 缺失、id 非法、session 不是对象、id 与文件名对不上）
 *    → null（调用方按「这条读不懂」跳过，不删文件、也不显示成可恢复）；
 * ③ 非法 JSON / 空文本 → null。
 *
 * `messageCount` 以会话本体为准（meta 里的值可能是旧版本写的）：
 * 列表上「5 条消息」必须与点进去看到的一致。
 */
export function parseRecycleRecord(raw: unknown): RecycleRecord | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

  const body = parsed as { _aibarRecycle?: unknown; session?: unknown };
  const meta = body._aibarRecycle;
  const session = body.session;
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return null;
  if (session === null || typeof session !== 'object' || Array.isArray(session)) return null;

  const m = meta as Partial<RecycleSessionMeta>;
  const s = session as Partial<Session>;
  const id = safeSessionId(m.id);
  if (id === null) return null;
  // 元信息与会话本体的 id 必须一致：不一致说明文件被写过/搬过，恢复哪一份都是错的
  if (safeSessionId(s.id) !== id) return null;
  if (!Number.isFinite(m.deletedAt)) return null;
  if (!Array.isArray(s.messages)) return null;

  const deletedAt = m.deletedAt as number;
  const normalized: RecycleSessionMeta = {
    schema: Number.isFinite(m.schema) ? (m.schema as number) : RECYCLE_SCHEMA,
    id,
    title: snapshotTitle(m.title ?? s.title),
    messageCount: s.messages.length,
    sessionUpdatedAt: Number.isFinite(m.sessionUpdatedAt)
      ? (m.sessionUpdatedAt as number)
      : Number.isFinite(s.updatedAt)
        ? (s.updatedAt as number)
        : deletedAt,
    deletedAt,
    expiresAt: Number.isFinite(m.expiresAt) ? (m.expiresAt as number) : deletedAt + RECYCLE_RETENTION_MS,
  };
  return { _aibarRecycle: normalized, session: s as Session };
}

/**
 * 回收站摘要（「最近删除」分区标题旁的小字用）。
 * `expiringSoon` 统计 3 天内会被清理的条数——那些是「再不点恢复就真没了」的记录，
 * 需要在界面上被单独提一句，否则用户会以为 30 天很长。
 */
export function summarizeRecycle(
  metas: readonly RecycleSessionMeta[],
  now: number,
): { total: number; expiringSoon: number } {
  const live = liveMetas(metas, now);
  return {
    total: live.length,
    expiringSoon: live.filter((m) => remainingDays(m, now) <= 3).length,
  };
}
