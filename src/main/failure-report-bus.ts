/**
 * failure-report-bus.ts —— 崩溃上报的**延迟注册**总线（fix24）。
 *
 * 全局错误守卫必须最先装上（连 bootstrap 自己的失败都要留痕），而 AiService
 * 要到后面才构造。用一条总线解耦：守卫只管 emit，等 aiService 建好再注入
 * 真正的发送器。没注入之前的上报直接丢弃，不会在启动早期抛二次异常。
 *
 * 这里是唯一入口，所有上报都必须经过 cloudFailureReport() 里的 telemetryOptIn
 * 判据——关着时一个字节都不发。
 */
import type { FailureReportInput } from './failure-codes';

type Reporter = (input: FailureReportInput) => void;

let reporter: Reporter | null = null;

export function setFailureReporter(fn: Reporter): void {
  reporter = fn;
}

export function reportFailure(input: FailureReportInput): void {
  if (!reporter) return;
  try {
    reporter(input);
  } catch {
    /* 上报本身绝不能再抛异常，尤其在 uncaughtException 里 */
  }
}

/** 仅供测试：重置为未注册状态 */
export function resetFailureReporter(): void {
  reporter = null;
}
