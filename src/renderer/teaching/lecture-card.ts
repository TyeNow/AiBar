/**
 * 讲解轨迹回放：把课堂上的「题目 → 动态图解 → 追问 → 结论」自动录成一张讲解卡片。
 * 数据来源是会话消息（经 window.aibar 拉取的镜像），本文件只做结构化归类与序列化：
 *   - 第一条用户消息 = 题目
 *   - 其后的助手消息 = 讲解步骤（最后一条升格为结论）
 *   - 之后的每条用户消息 = 追问
 * 卡片可一键导出（复制 Markdown / 存 .md 文件 / 并入会话导出）。
 */
import type { Message } from '../../shared/types';
import { uid } from './uid';
import type { LectureCard, LectureStep } from './types';

/** 环节中文名（卡片时间轴与导出文案共用） */
export const STEP_LABEL: Record<LectureStep['kind'], string> = {
  question: '题目',
  explanation: '讲解',
  followup: '追问',
  conclusion: '结论',
};

export interface BuildLectureCardInput {
  sessionId: string;
  /** 卡片标题，缺省时取首问前 16 字 */
  title?: string;
  messages: Message[];
}

/** 取一条消息的有效正文：优先正文，无正文时退回引用卡内容 */
function textOf(m: Message): string {
  const content = (m.content ?? '').trim();
  if (content) return content;
  return (m.quote?.text ?? '').trim();
}

/**
 * 由会话消息构建（或重建）一张讲解卡片。
 * 幂等：同样的消息序列总是得到同样的卡片内容，可安全地反复调用做增量刷新。
 */
export function buildLectureCard(input: BuildLectureCardInput): LectureCard {
  const ordered = [...input.messages].sort((a, b) => a.createdAt - b.createdAt);
  const steps: LectureStep[] = [];
  let userSeen = 0;

  for (const m of ordered) {
    if (m.error) continue;
    const text = textOf(m);
    if (!text) continue;
    if (m.role === 'user') {
      userSeen += 1;
      steps.push({
        id: uid('step'),
        kind: userSeen === 1 ? 'question' : 'followup',
        text,
        at: m.createdAt,
      });
    } else {
      // 流式未结束的消息不入库，避免卡片里出现半截内容
      if (m.streaming) continue;
      steps.push({ id: uid('step'), kind: 'explanation', text, at: m.createdAt });
    }
  }

  // 最后一条讲解 = 本轮课堂的收口结论
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i].kind === 'explanation') {
      steps[i] = { ...steps[i], kind: 'conclusion' };
      break;
    }
  }

  const firstUser = ordered.find((m) => m.role === 'user');
  const titleSource = firstUser ?? ordered[0];
  const titleRaw = titleSource ? textOf(titleSource) : '';
  const now = Date.now();
  return {
    id: uid('card'),
    title: input.title?.trim() || (titleRaw ? titleRaw.slice(0, 16) : '') || '课堂讲解',
    sessionId: input.sessionId,
    steps,
    conclusion: steps.filter((s) => s.kind === 'conclusion').map((s) => s.text).join('\n\n'),
    createdAt: ordered[0]?.createdAt ?? now,
    updatedAt: ordered[ordered.length - 1]?.createdAt ?? now,
  };
}

/** 卡片 → Markdown（导出 / 复制共用） */
export function lectureCardToMarkdown(card: LectureCard): string {
  const lines: string[] = [
    `# 讲解卡片：${card.title}`,
    '',
    `> 环节：${card.steps.length} ｜ 更新：${formatTime(card.updatedAt)}`,
    '',
  ];
  const counters: Record<string, number> = {};
  for (const s of card.steps) {
    counters[s.kind] = (counters[s.kind] ?? 0) + 1;
    const suffix = s.kind === 'explanation' || s.kind === 'followup' ? ` ${counters[s.kind]}` : '';
    lines.push(`## ${STEP_LABEL[s.kind]}${suffix}`, '', s.text, '');
  }
  return lines.join('\n');
}

/** 卡片 → 纯文本（剪贴板兜底 / 预览） */
export function lectureCardToPlainText(card: LectureCard): string {
  return card.steps.map((s) => `【${STEP_LABEL[s.kind]}】${s.text}`).join('\n\n');
}

/** 时间戳格式化（本地可读） */
export function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
