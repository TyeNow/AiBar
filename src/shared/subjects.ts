/**
 * 学科常量（V1.7）：主进程（课表推送文案）与渲染层（课表编辑器 / 设置页）共用一份，
 * 避免出现两处学科名不一致导致「课表写物理、推送显示 physics」这种低级错。
 */
import type { SubjectKey } from './types';

export const SUBJECT_KEYS: readonly SubjectKey[] = [
  'chinese',
  'math',
  'english',
  'physics',
  'chemistry',
  'biology',
  'politics',
  'history',
  'geography',
];

export const SUBJECT_LABEL: Record<SubjectKey, string> = {
  chinese: '语文',
  math: '数学',
  english: '英语',
  physics: '物理',
  chemistry: '化学',
  biology: '生物',
  politics: '政治',
  history: '历史',
  geography: '地理',
};

/** 学科下拉选项（设置页 / 课表编辑器通用） */
export const SUBJECT_OPTIONS: ReadonlyArray<{ value: SubjectKey; label: string }> = SUBJECT_KEYS.map(
  (k) => ({ value: k, label: SUBJECT_LABEL[k] }),
);
