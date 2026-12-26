/**
 * session-hygiene.ts —— N15 会话治理的纯逻辑（不碰 IO、不 import electron）。
 *
 * ## 为什么从 store 里抽出来
 *
 * `store.ts` 顶部 `import { app, dialog } from 'electron'`，在 Node 里根本 require 不了。
 * 而"会话暴增"这条恰恰是最需要单测的——它是个**统计现象**（半小时刷出几十条），
 * 靠人点半小时去验证既慢又不可复现。抽成纯函数后，可以用「构造 200 条会话」这种
 * 极端输入一次性证明清理规则是对的。
 *
 * ## 规则来源（用户原话：「未知原因产生大量新会话」）
 *
 * 1. 一天一个临时会话（key 幂等）；
 * 2. 空会话不落盘；
 * 3. 总数上限 200，超出按 updatedAt 归档最旧的，但**置顶的永不归档**。
 */
import type { Session } from './types';

/** 会话幂等键：`2026-11-03:adhoc`（课时 id 接入后用 `:lesson-<id>`） */
export function sessionKeyOf(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}:adhoc`;
}

/**
 * 按 key 找会话（幂等取的第一半）。
 *
 * 单独导出是为了让 store 的 `getOrCreateSession` 保持"查-建"两步都是纯逻辑，
 * 便于测试覆盖「同 key 连调 10 次只得 1 条」。
 */
export function findByKey(sessions: readonly Session[], key: string): Session | null {
  return sessions.find((s) => s.key === key) ?? null;
}

/**
 * 清理空会话。
 *
 * **保留最多 1 条空会话**：如果全清空，用户打开历史抽屉看到的是空列表，
 * 还得自己点"新建"才能开始输入——那是把清理做成了新的麻烦。
 * 优先保留当前活跃的那条（用户刚打开就还在原处）。
 */
export function pruneEmptySessions(
  sessions: readonly Session[],
  activeId: string | null,
): { kept: Session[]; removed: number } {
  const empties = sessions.filter((s) => s.messages.length === 0);
  if (empties.length <= 1) return { kept: [...sessions], removed: 0 };
  // 留哪一条：优先当前活跃的那条（用户刚打开，界面还在它上面），否则留列表里第一条。
  // 这里不能"边遍历边判定"，否则活跃会话排在后面时会被前面那条抢先占掉名额。
  const keepId = activeId && empties.some((s) => s.id === activeId) ? activeId : empties[0].id;
  const kept = sessions.filter((s) => s.messages.length > 0 || s.id === keepId);
  return { kept, removed: sessions.length - kept.length };
}

/**
 * 压会话总数上限。
 *
 * 保留策略：按 `updatedAt` 倒序取前 limit 条，**外加所有置顶会话**。
 * 置顶是用户显式表达过"这条我要留着"，被自动归档会让他觉得软件在丢他的东西。
 */
export function capSessions(
  sessions: readonly Session[],
  limit = 200,
): { kept: Session[]; removed: number } {
  if (sessions.length <= limit) return { kept: [...sessions], removed: 0 };
  const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  const keep = new Set(sorted.slice(0, limit).map((s) => s.id));
  for (const s of sessions) if (s.pinned) keep.add(s.id);
  // 保持原有顺序（列表顺序是 unshift 出来的，用户习惯），只做过滤
  const kept = sessions.filter((s) => keep.has(s.id));
  return { kept, removed: sessions.length - kept.length };
}
