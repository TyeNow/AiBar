/**
 * index.ts —— 「PPT 改写九步流水线」的编排入口。
 *
 * 九步在这里被压成六个可观测阶段：
 *   读包 → 扫描 → 定策略 → 逐页改写 → 重新打包 → 审查/回读 → 报告
 *
 * 设计上只有一条铁律：**绝不 throw**。
 * 调用它的是主进程的「写回原文件」流程，一旦抛异常穿透到 IPC，
 * 老师看到的就是「点了按钮什么都没发生」。所以任何失败都落成
 * `{ ok:false, issues }` + 一份说明原因的报告，让上层能弹一个像样的提示。
 *
 * 纯函数：不碰 fs、不碰网络、不调 AI，输入字节、输出字节。
 */
import type { PptRewriteLevel, SubjectKey } from '../../shared/types';
import { buildZipBuiltin, type ZipEntry } from '../zip';
import { applyRewrite, type Change, type SkippedItem } from './apply';
import { renderReport } from './report';
import { planFor, type RewriteLevel } from './rewrite-plan';
import { review, type Issue } from './review';
import { scanSlides, slidePath, type SlideScan } from './slide-scan';
import { verifyRoundTrip } from './verify';
import { readZip } from './zip-read';

/** runPptRewrite 的入参 */
export interface RewriteInput {
  /** 原始 pptx 字节 */
  buf: Buffer;
  subject: SubjectKey;
  grade: number;
  /**
   * 是否给被改动的字符加**深橙高亮**（N12）。
   *
   * 默认 true：老师最常见的反馈是「不清楚是否改了 PPT」，
   * 高亮是让他们在投影上一眼看到改动位置的唯一办法。
   * 设置项里可以关掉（false），此时输出与旧版逐字节同构。
   */
  highlight?: boolean;
  /**
   * N05：设置页「每科课件改动幅度」（小改 / 大改）。
   * 可选是为了不破坏离线调用方与存量测试；不传时沿用学科基准策略。
   * 传了才会让老师切档位真正改变改写幅度（见 rewrite-plan.capPlanBySetting）。
   */
  settingLevel?: PptRewriteLevel;
}

/** runPptRewrite 的结果 */
export interface RewriteResult {
  /** 是否成功；false 时不要写回原文件 */
  ok: boolean;
  /** 改写后的 pptx 字节（仅在 ok=true 时给出，避免调用方误用半成品） */
  outBuf?: Buffer;
  /** Markdown 报告，成功失败都有 */
  report: string;
  changes: Change[];
  /** 看过但没改的地方（回执用：解释「为什么这几页没动」） */
  skipped: SkippedItem[];
  issues: Issue[];
  /** 页数（回执用） */
  pages: number;
  /** 本次改写幅度（回执用） */
  level: RewriteLevel;
}

/** 说明失败原因时的兜底文案 */
function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * 执行整条流水线。
 *
 * @param input pptx 字节 + 学科 + 年级
 * @returns 结果；任何异常都会被收敛成 issues，而不是抛出
 */
export function runPptRewrite(input: RewriteInput): RewriteResult {
  const { buf, subject, grade } = input;
  const highlight = input.highlight !== false;
  try {
    const files = readZip(buf);
    const original = scanSlides(files);
    if (original.length === 0) {
      const issues: Issue[] = [{ kind: 'layout-risk', slide: 0, detail: '这份文件里没有找到任何幻灯片（ppt/slides/slideN.xml）' }];
      return { ok: false, report: renderReport([], issues, subject), changes: [], skipped: [], issues, pages: 0, level: 'light' };
    }

    const plan = planFor(subject, grade, original.length, input.settingLevel);

    // 在副本上改：即使中途抛错，原始 Map 仍是干净的（调用方可能还要拿它做兜底）
    const updated = new Map<string, Buffer>(files);
    const changes: Change[] = [];
    const skipped: SkippedItem[] = [];
    for (const slide of original) {
      const xml = slide.raw ?? (files.get(slidePath(slide.index)) as Buffer).toString('utf8');
      const result = applyRewrite(xml, plan, slide, { highlight });
      if (result.changes.length > 0) {
        updated.set(slidePath(slide.index), Buffer.from(result.xml, 'utf8'));
      }
      changes.push(...result.changes);
      skipped.push(...result.skipped);
    }

    // 条目顺序沿用原包顺序：PowerPoint 虽然不依赖顺序，但有工具会按顺序做差异比对
    const entries: ZipEntry[] = [];
    files.forEach((_content, name) => {
      const next = updated.get(name);
      if (next) entries.push({ name, content: next });
    });
    const outBuf = buildZipBuiltin(entries);

    const rewritten: SlideScan[] = scanSlides(updated);
    const reviewed = review(original, rewritten, plan);
    const verified = verifyRoundTrip(original, outBuf);
    const issues = [...reviewed.issues, ...verified.issues];

    const report = renderReport(changes, issues, subject);
    const ok = issues.length === 0;
    const base = { ok, report, changes, skipped, issues, pages: original.length, level: plan.level };
    return ok ? { ...base, outBuf } : base;
  } catch (err) {
    const issues: Issue[] = [{ kind: 'layout-risk', slide: 0, detail: `改写失败：${describeError(err)}` }];
    return { ok: false, report: renderReport([], issues, subject), changes: [], skipped: [], issues, pages: 0, level: 'light' };
  }
}
