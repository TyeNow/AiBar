/**
 * AI 连接状态派生（V1.8.4 收口：结论**落盘**，不再是内存 store）。
 *
 * ## 为什么不再用 zustand 内存 store
 * 设置窗与实况窗是**两个独立渲染进程**，各自一份内存 store：在设置窗里点「测试连接」显示
 * 「连接正常 / 模型已校验可用」，实况窗侧栏却仍显示「AI 待验证」；而且结论没写进 settings，
 * 退出重进后回到未校验。用户截了图，这是真 bug。
 *
 * ## 现在的口径
 * 最近一次校验结论存在 `settings.aiTested`（由 ModelGroup 的「测试连接」写入，随 settings
 * 一起持久化并广播到所有窗口）。本文件只做**纯函数派生**，任何窗口拿到同一份 settings
 * 就得到同一个展示态，天然跨窗一致、重启后仍有效。
 *
 * 一致性护栏：`aiTested` 里的 model / baseUrl 必须与当前配置**完全一致**才算数——
 * 换了模型、换了接口地址都必须重新校验，避免「改了 Key 但旧结论还在假装连接正常」。
 */
import { normalizeBaseUrl } from '../../shared/providers';
import type { Settings } from '../../shared/types';

/** 展示态：未配置 / 已就绪（含历史结论失效）/ 连接正常 / 连接异常 */
export type AiStatusState = 'empty' | 'ready' | 'ok' | 'error';

export interface AiDerived {
  state: AiStatusState;
  /** 短标签（状态灯旁一行字） */
  label: string;
  /** 详情（副文案 / tooltip） */
  detail: string;
}

const ERROR_STATUS: ReadonlyArray<'auth' | 'network' | 'notFound' | 'unknown'> = [
  'auth',
  'network',
  'notFound',
  'unknown',
];

/** 接口地址同义判定：忽略末尾斜杠与空白，避免「多打一个 /」就让结论失效 */
function sameBaseUrl(a: string, b: string): boolean {
  return normalizeBaseUrl(a ?? '') === normalizeBaseUrl(b ?? '');
}

/**
 * 判断落盘结论是否**仍然适用于当前配置**。
 * 模型名或接口地址任一变化 → 结论失效（要求重测）；Key 变化由 ModelGroup 在改动时直接清空。
 */
export function isAiTestFresh(s: Settings): boolean {
  const record = s.aiTested;
  if (!record) return false;
  if (!s.baseUrl.trim()) return false;
  return record.model === s.model && sameBaseUrl(record.baseUrl, s.baseUrl);
}

/**
 * 由 settings（含落盘的 aiTested）推导常驻 AI 连接展示态。
 * 纯函数：设置首页卡片、实况窗侧栏状态点共用，结果必然一致。
 */
export function deriveAiStatus(s: Settings): AiDerived {
  const hasKey = !!(s.apiKey && s.apiKey.trim());
  if (!hasKey) {
    return { state: 'empty', label: '未配置', detail: '尚未填写 API Key，AI 功能暂不可用' };
  }
  if (!isAiTestFresh(s)) {
    return { state: 'ready', label: '待验证', detail: '已配置 API，点此测试连接' };
  }
  const status = s.aiTested?.status;
  if (status === 'ok') {
    return { state: 'ok', label: '连接正常', detail: '模型已校验可用' };
  }
  if (status && ERROR_STATUS.includes(status)) {
    return { state: 'error', label: '连接异常', detail: '上次校验未通过，点此重新测试' };
  }
  return { state: 'ready', label: '待验证', detail: '已配置 API，点此测试连接' };
}
