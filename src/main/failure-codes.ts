/**
 * failure-codes.ts —— 把失败原因收敛成**枚举**（fix24）。
 *
 * 失败报告要上云，而失败原因里最容易夹带题目原文、模型输出片段、文件路径。
 * 所以这里只做一件事：把本地人话错误映射成固定 code，原文一个字都不出本机。
 * 纯函数、无 electron / fs / 时钟依赖，可以直接在 node --test 里单测。
 */

export type FailureKind = 'scene_generation_failed' | 'app_crash';
export type FailureStage =
  | 'screenshot' | 'community_lookup' | 'cloud_generate' | 'parse_scene'
  | 'open_lab' | 'main_process' | 'renderer' | 'unknown';

export interface FailureReportInput {
  kind: FailureKind;
  stage: FailureStage;
  errorCode: string;
  gapCodes?: string[];
  elapsedMs?: number;
  attempt?: number;
  subject?: string;
}

/** 与云端 services/failure-reports.js 的 ERROR_CODES 保持一致 */
export function classifyError(reason: string): string {
  const s = String(reason ?? '');
  if (/取消|cancel/i.test(s)) return 'cancelled';
  /**
   * Vbeta / #69：这条必须排在「云端生成失败」之前 —— 桌面端拼出来的完整错误是
   * 「云端生成失败（502）：上游输出被长度上限截断…」，若先落到 upstream_error，
   * 就会误当成网络抖动又白重试一轮。截断属于「重试条件没变、必然同样失败」。
   */
  if (/输出.{0,12}截断|truncated|finish_reason.{0,8}length/i.test(s)) return 'upstream_truncated';
  if (/超时|timeout|60 秒|90 秒/i.test(s)) return 'upstream_timeout';
  if (/登录|失效|401|403|重新登录|auth/i.test(s)) return 'upstream_auth';
  if (/网络|fetch|ECONN|ENOTFOUND|socket|云端生成失败/i.test(s)) return 'upstream_error';
  if (/没有返回内容|未返回|空响应|no content/i.test(s)) return 'no_model_response';
  if (/截图|screenshot/i.test(s)) return 'screenshot_failed';
  if (/解析|校验|打回|不是.*对象|reject/i.test(s)) return 'parse_rejected';
  return 'unknown';
}

/** 把本地校验的中文缺口说明映射成固定枚举，绝不外传原文 */
export function gapCodesFromReason(reason: string): string[] {
  const s = String(reason ?? '');
  const out = new Set<string>();
  if (/没有任何物体|objects.*空|空场景/.test(s)) out.add('empty_scene');
  if (/实体只有|实体不够|实体.*至少|solids/.test(s)) out.add('few_solids');
  if (/种组件|组件.*至少|kinds/.test(s)) out.add('few_kinds');
  if (/读数只有|读数.*至少|读数.*条|readouts/.test(s)) out.add('few_readouts');
  if (/引用.*参数|引用题目参数|param/i.test(s)) out.add('no_param_ref');
  if (/体\/面|缺少体|volume/.test(s)) out.add('no_volume');
  if (/标签|label/.test(s)) out.add('too_many_labels');
  if (/已忽略|丢弃|无法识别|不是数值表达式|bad expr/.test(s)) out.add('bad_expr');
  if (out.size === 0) out.add('unknown');
  return [...out].slice(0, 6);
}
