/**
 * recycle-client.ts：渲染层读取「会话回收站」的适配层。
 *
 * —— 为什么需要这一层 ——
 * 本轮 `src/main/ipc.ts` 与 `src/shared/types.ts`（AiBarApi 契约）都不归我改，
 * 主进程通道由另一位同事统一接线。所以这里做两件事：
 *   ① 把**需要的通道契约**写成一处可执行的声明（下面的 RecycleBridge），
 *      接线方照抄即可，不用猜渲染层期待什么形状；
 *   ② 通道缺失时**诚实地报告不可用**，绝不用空数组冒充「没有已删除的会话」——
 *      那会让用户以为自己的会话真的没了（这是数据安全功能，最不能撒谎的地方）。
 *
 * 已接线的部分（不需要新通道）：
 *   恢复 → 复用既有 `aibar:session:restore`。主进程 StoreService.restoreSession
 *   在墓碑与现存会话之外**回落到回收站**读回完整会话，所以恢复今天就能用。
 *
 * 尚需接线的新通道（见报告）：
 *   aibar:recycle:list           → RecycleEntry[]（未过期、按删除时间倒序）
 *   aibar:recycle:purge          (id) → boolean
 *   aibar:recycle:purge-expired  () → number（清掉几条）
 */
import {
  normalizeRecycleEntries,
  recycleErrorText,
  type RecycleItem,
} from './logic';

/** 「最近删除」列表的读取结果：三态，绝不把「读不到」混成「空」 */
export type RecycleLoadResult =
  | { status: 'ok'; entries: RecycleItem[] }
  | { status: 'unavailable' }
  | { status: 'error'; message: string };

/** 需要主进程接线的回收站通道（`window.aibar.recycle`） */
interface RecycleBridge {
  list: () => Promise<unknown>;
  purge: (id: string) => Promise<unknown>;
  purgeExpired?: () => Promise<unknown>;
}

/** 从 window.aibar 上取出回收站通道；未接线时返回 null（不抛错） */
function bridge(): RecycleBridge | null {
  const bag = (window as unknown as { aibar?: Record<string, unknown> }).aibar;
  if (!bag) return null;
  const raw = bag['recycle'] as Partial<RecycleBridge> | undefined;
  if (!raw || typeof raw.list !== 'function' || typeof raw.purge !== 'function') return null;
  return {
    list: raw.list.bind(raw),
    purge: raw.purge.bind(raw),
    purgeExpired: typeof raw.purgeExpired === 'function' ? raw.purgeExpired.bind(raw) : undefined,
  };
}

/** 通道是否已接线（界面据此决定要不要显示「暂不可用」提示） */
export function isRecycleAvailable(): boolean {
  return bridge() !== null;
}

/**
 * 读取「最近删除」。
 * 打开抽屉时先调一次 `purgeExpired`（主进程按保留期清盘），再做 list：
 * 顺序反了就会先看到一批本该被清掉的记录。
 */
export async function loadRecycleEntries(now = Date.now()): Promise<RecycleLoadResult> {
  const api = bridge();
  if (!api) return { status: 'unavailable' };
  try {
    if (api.purgeExpired) {
      // 清理失败不影响读取（下一次打开还会再清），这里只吞掉错误
      await api.purgeExpired().catch(() => undefined);
    }
    const entries = normalizeRecycleEntries(await api.list(), now);
    return { status: 'ok', entries };
  } catch (err) {
    return { status: 'error', message: recycleErrorText(err instanceof Error ? err.message : String(err ?? '')) };
  }
}

/**
 * 彻底删除一条回收站记录。
 * 通道未接线时**抛错**（而不是静默成功）：界面必须如实告诉用户「这条还没被删掉」，
 * 否则用户以为已经销毁了，30 天后才发现磁盘上还有一份。
 */
export async function purgeRecycleEntry(id: string): Promise<void> {
  const api = bridge();
  if (!api) {
    // 不抛内部术语给老师看（原先是「需要主进程通道（aibar:recycle:purge），当前版本尚未接线」）
    throw new Error('暂时无法彻底删除。请重启 AiBAR 再试；若一直这样，请导出诊断包发给我们。');
  }
  await api.purge(id);
}
