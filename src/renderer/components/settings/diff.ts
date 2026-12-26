/**
 * 设置页 draft / committed 差分（R16）。
 *
 * 背景：设置页此前是「改一下就落盘」（每个控件 onChange 直接 `settings.set(patch)`）。
 * 那套写法有三个说不出理由的后果：
 * ① 手一抖改错了没法回头（没有「取消」）；
 * ② 边打字边落盘，主进程每敲一个字符都要 apply 一次（快捷键重绑、主题重算……）；
 * ③ 没有「应用 / 确定」这种老师熟悉的桌面软件语义。
 *
 * 现在改成双状态：`draft`（表单里正在改的）与 `committed`（已经落盘的）。
 * 只有点「应用 / 确定」才把**真正变化的键**提交给主进程。
 *
 * 为什么要「只提交变化的键」而不是把整张表覆盖回去：
 * `settings.set` 在渲染层是「读-改-写」，如果每次提交都把 draft 里的**全部**字段
 * 抄一遍，那么在主进程/别的窗口并发改过的字段（例如主动模式广播回来的 state、
 * 另一个窗口刚改的 ballSize）会被这份更旧的 draft 冲掉——用户会看到「我在这边
 * 改的设置，过一会儿自己变回去了」。
 *
 * 本文件是纯函数（不碰 React / 不碰 IPC / 不碰 Date），可直接单测。
 */
import type { Settings } from '../../../shared/types';

/**
 * 永远不参与提交 / 脏判定的键。
 *
 * - `version`：由主进程 `appDisplayVersion()` 在每次写回时覆盖，渲染层无权改。
 *   若把它算进 diff，每次广播回来的 version 与 draft 里的快照不同 → 永远「未保存」。
 */
const IGNORED_KEYS: ReadonlyArray<keyof Settings> = ['version'];

/** 深层相等：只用于设置树（JSON 可序列化，无循环引用、无函数、无 Date） */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  // NaN 在这里不该出现；真出现了按「相等」处理，避免 NaN !== NaN 让设置永远脏
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => sameValue(v, b[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  const bk = Object.keys(bo);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => (k in bo ? sameValue(ao[k], bo[k]) : false));
}

/**
 * 列出 draft 相对 committed 真正变化的顶层键。
 *
 * 只比较「两边都出现或 draft 新增」的键；committed 有而 draft 没有的键不算变化
 * （draft 永远是 committed 的超集——它由 committed 复制而来，删除键只会发生在
 * 「恢复默认」这种显式写入里）。
 */
export function changedKeys(committed: Settings, draft: Settings): Array<keyof Settings> {
  const keys = new Set<keyof Settings>([
    ...(Object.keys(committed) as Array<keyof Settings>),
    ...(Object.keys(draft) as Array<keyof Settings>),
  ]);
  const out: Array<keyof Settings> = [];
  for (const k of keys) {
    if (IGNORED_KEYS.includes(k)) continue;
    if (!sameValue(committed[k], draft[k])) out.push(k);
  }
  // 稳定顺序：按 Settings 的键序（committed 的键序），让提交补丁与日志可读、可断言
  const order = Object.keys(committed) as Array<keyof Settings>;
  return out.sort((x, y) => order.indexOf(x) - order.indexOf(y));
}

/** 是否有未保存改动（切页 / 关窗提示的判据） */
export function isDirty(committed: Settings, draft: Settings): boolean {
  return changedKeys(committed, draft).length > 0;
}

/**
 * 生成**只含变化键**的提交补丁。
 *
 * 没有变化时返回 `null`（而不是空对象）：调用方据此直接回一句「没有改动」，
 * 连一次 IPC 都不发——空的 set 会在主进程白跑一次 afterSettings（快捷键重绑）。
 */
export function diffPatch(committed: Settings, draft: Settings): Partial<Settings> | null {
  const keys = changedKeys(committed, draft);
  if (keys.length === 0) return null;
  const patch: Record<string, unknown> = {};
  for (const k of keys) patch[k as string] = draft[k];
  return patch as Partial<Settings>;
}

/**
 * 把一次补丁应用到 draft 上（支持 `set` 的函数式补丁）。
 *
 * 与 settings-store 里 `set()` 的语义保持一致：函数式补丁在**最新的** draft 上求值，
 * 这样「先改 A 再改 B」两次点击不会互相覆盖（各分组里都是 `set((prev) => ({...}))` 拼的）。
 */
export function applyPatch(
  draft: Settings,
  patch: Partial<Settings> | ((prev: Settings) => Partial<Settings>),
): Settings {
  const resolved = typeof patch === 'function' ? patch(draft) : patch;
  if (!resolved || Object.keys(resolved).length === 0) return draft;
  return { ...draft, ...resolved };
}

/**
 * 提交成功后把 committed 前推到 draft。
 *
 * 传 `server` 时以主进程返回的真值为准（主进程会做脏值收敛、补全缺省字段），
 * 并把 draft 里**尚未提交**的其他改动保留下来——但我们的提交总是「全部变化键一起提交」，
 * 所以这里直接用 server 覆盖 draft 是安全的。
 * 传不了 server（IPC 抛错）时不动任何状态：草稿必须原样留着，老师还能重试。
 */
export function commitBaseline(server: Settings): { committed: Settings; draft: Settings } {
  return { committed: server, draft: server };
}

/** 提交失败时给老师看的原因（不静默：错误必须变成一句人话） */
export function submitErrorText(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  const raw = typeof err === 'string' ? err.trim() : '';
  return raw || '主进程没有返回原因';
}

/**
 * 关窗 / 切页时的提示文案。
 *
 * 明确写出「去哪保存」比「确定要离开吗」有用：老师不知道 AiBAR 有草稿态，
 * 只告诉他「有未保存的改动」他会以为已经保存过了。
 */
export function unsavedPromptText(pendingKeys: number, action: 'close' | 'switch'): string {
  const head = `有 ${pendingKeys} 项改动还没保存`;
  return action === 'close'
    ? `${head}。点「确定」保存并关闭，点「取消」留在设置页。`
    : `${head}。先「应用」再换页，或点「放弃改动」丢弃它们。`;
}
