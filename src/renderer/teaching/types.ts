/**
 * 教学场景（V1.2）数据结构：讲解卡片 / 随堂测验 / 板书大纲 / 提问热度。
 * 本目录为教学域独占，不改动 shared/types.ts 与既有 store；跨层通信只走 window.aibar 公开 API。
 * 单题结构直接复用 ai/prompts.ts 的 QuizQuestion（出题 JSON 契约的唯一来源），避免两份形状漂移。
 *
 * 随堂测验：已下线（R02），仅保留数据结构用于历史数据反序列化，UI 不再引用。
 */
import type { QuizQuestion } from '../ai/prompts';

export type { QuizQuestion };

/** 讲解卡片的一个环节（对应课堂上的「题目 → 动态图解 → 追问 → 结论」） */
export interface LectureStep {
  id: string;
  /** question=题目 / explanation=图解讲解 / followup=追问 / conclusion=结论 */
  kind: 'question' | 'explanation' | 'followup' | 'conclusion';
  text: string;
  at: number;
}

/** 讲解卡片：讲解轨迹回放的结构化记录（课后可查看 / 导出 / 分享） */
export interface LectureCard {
  id: string;
  title: string;
  sessionId: string;
  steps: LectureStep[];
  /** 结论摘要（= 最后一条助手消息） */
  conclusion: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * 一套随堂测验（默认 3 道）。
 * 已下线（R02）：仅保留数据结构用于历史数据反序列化，UI 不再引用。
 */
export interface QuizSet {
  id: string;
  /** ai = 模型生成；local = 本地启发式降级（未配置 Key / 调用失败） */
  source: 'ai' | 'local';
  title: string;
  questions: QuizQuestion[];
  createdAt: number;
  /** 出题上下文摘要，便于回看「基于什么出的题」 */
  context: string;
  /** 老师录入的学生作答：questionId → 选项下标，用于本地统计正确率 */
  responses: Record<string, number>;
}

/** 学生匿名提问（本地录入；不做任何身份关联，故称匿名） */
export interface StudentQuestion {
  id: string;
  text: string;
  at: number;
}

/** 一簇相似提问（clusterQuestions 的输出） */
export interface QuestionCluster {
  id: string;
  /** 簇代表（簇内最早的提问原文） */
  representative: string;
  /** 簇内条数，即「N 个学生都卡在同一个概念」的 N */
  count: number;
  members: StudentQuestion[];
  /** 关键词标签，用于展示卡在哪个概念 */
  keywords: string[];
  lastAt: number;
}

/** 板书大纲节点（层级 + 关键词），供简易导图渲染 */
export interface OutlineNode {
  id: string;
  text: string;
  /** 层级，0 为顶层 */
  level: number;
  keywords: string[];
  children: OutlineNode[];
}

/** 一条提问热度计数 */
export interface HeatRecord {
  /** 上下文指纹（关键词签名） */
  key: string;
  /** 展示用短标签 */
  label: string;
  at: number;
}

/** 热度信号：窗口内达到阈值时生成，用于球态提示与实况窗提示条 */
export interface HeatSignal {
  key: string;
  label: string;
  count: number;
  message: string;
  at: number;
}

/** 教学面板页签（R02：把「测验」换成「课堂纪要」） */
export type TeachingTab = 'bigscreen' | 'minutes' | 'cards' | 'board' | 'heat';

/**
 * 投屏展示态的内容类型。
 * 'quiz' 已下线（R02），保留在联合类型里只为兼容历史快照的反序列化，UI 不再产生也不再渲染它。
 */
export type PresentKind = 'content' | 'quiz' | 'outline' | 'card';

/** 大屏展示态的内容来源 */
export type StageSource = 'content' | 'outline' | 'card';
