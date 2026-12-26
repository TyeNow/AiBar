/**
 * 主科（R07）读取点与迁移 —— 渲染层**唯一**一份。
 *
 * 为什么单独一个模块：
 * 这条设置有三个消费点（设置页多选 UI、课表的「这节会触发吗」判断、后续主进程按主科闸门），
 * 以前那种「每个消费点各写一段 `Array.isArray(x) ? x : x ? [x] : []`」的兼容代码，
 * 只要有一处写漏（比如忘了只留合法学科），就会出现「设置页说选了数学、判定说没选」的分叉。
 * 所以：**所有读取都走 `resolveMainSubjects()`，所有匹配都走 `matchMainSubject()`**。
 *
 * 迁移口径（老配置 → 新配置，一条都不能丢）：
 * - 旧值是单个字符串（`mainSubject: 'math'`）  → `['math']`
 * - 旧值是数组（已是新格式）                     → 原样保留（去重、剔除非法项）
 * - 旧值是空 / null / undefined / 没这个键        → `[]`（= 不过滤）
 * - 脏数据（数字、对象、乱字符串、数组里混脏值）  → 能认的留下，认不出的丢掉；
 *   整条认不出就是 `[]`。绝不因为一个脏值把整份配置判死。
 *
 * 为什么空数组 = 「不过滤」而不是「一个都不触发」：
 * 老用户盘上没有这个键，如果空数组等于「全关」，升级后主动模式的按科目触发会集体失效，
 * 而老师完全不知道发生了什么。空数组按「不额外限制」处理，同时在设置页用一行红字
 * 明确告诉他「没选任何主科 = 所有科目都算」，见 `mainSubjectNotice()`（R07：全不选要明确提示）。
 */
import type { Settings, SubjectKey } from '../../../shared/types';
import { SUBJECT_KEYS, SUBJECT_LABEL } from '../../../shared/subjects';

/** 合法学科集合（迁移时用来剔除脏值） */
const VALID: ReadonlySet<string> = new Set<string>(SUBJECT_KEYS);

function isSubjectKey(v: unknown): v is SubjectKey {
  return typeof v === 'string' && VALID.has(v);
}

/**
 * 把任意历史形态的主科配置迁移成 `SubjectKey[]`（纯函数、幂等）。
 *
 * 幂等很重要：这个函数会在每次读设置时被调用（设置广播很频繁），
 * 同一份输入必须永远得到同一份输出，且不能因为跑第二遍就把值改掉。
 */
export function migrateSubjects(old: unknown): SubjectKey[] {
  const raw: unknown[] = Array.isArray(old) ? old : typeof old === 'string' ? [old] : [];
  const out: SubjectKey[] = [];
  for (const item of raw) {
    // 老配置里可能存的是中文名（『数学』）——一并认出来，别让手改过的配置静默失效
    const key = isSubjectKey(item) ? item : labelToKey(item);
    if (key && !out.includes(key)) out.push(key);
  }
  // 按 SUBJECT_KEYS 的固定顺序输出：去重后的顺序与用户点击顺序无关，
  // 保证「同样的选择」在磁盘上永远是同一个数组（避免每次打开设置都判定为「有改动」）
  return SUBJECT_KEYS.filter((k) => out.includes(k));
}

/** 中文名 → 学科 key（老配置 / 手改配置的兜底；认不出返回 null） */
function labelToKey(v: unknown): SubjectKey | null {
  if (typeof v !== 'string') return null;
  const name = v.trim();
  if (!name) return null;
  const hit = (Object.keys(SUBJECT_LABEL) as SubjectKey[]).find((k) => SUBJECT_LABEL[k] === name);
  return hit ?? null;
}

/**
 * 读一份设置里的主科（**唯一读取点**）。
 *
 * 先看新字段 `mainSubjects`；没有（老配置）再看旧字段 `mainSubject`。
 * 注意「有但为空数组」必须原样认定为「用户主动清空了」——不能因为它是空就去读旧字段，
 * 否则老师把主科全部取消勾选后，旧值又会把选择还原回来，永远清不干净。
 */
export function resolveMainSubjects(s: Settings | null | undefined): SubjectKey[] {
  if (!s) return [];
  const next = (s as { mainSubjects?: unknown }).mainSubjects;
  if (Array.isArray(next)) return migrateSubjects(next);
  const legacy = (s as { mainSubject?: unknown }).mainSubject;
  if (typeof legacy !== 'undefined') return migrateSubjects(legacy);
  return [];
}

/**
 * 课表匹配（R07）：**任一选中科目命中即触发**。
 *
 * - 主科为空 → true（不过滤；见文件头「为什么空数组 = 不过滤」）
 * - 当前课没有科目（自习 / 认不出）→ false（没有科目就谈不上命中）
 * - 其余 → 当前科目是否在选中集合里
 */
export function matchMainSubject(mainSubjects: readonly SubjectKey[], lessonSubject: SubjectKey | null): boolean {
  if (mainSubjects.length === 0) return true;
  if (!lessonSubject) return false;
  return mainSubjects.includes(lessonSubject);
}

/** 主科清单的中文串（「数学、物理」/「未选择」），供文案与 aria-label 使用 */
export function mainSubjectLabels(mainSubjects: readonly SubjectKey[]): string {
  if (mainSubjects.length === 0) return '未选择';
  return migrateSubjects(mainSubjects).map((k) => SUBJECT_LABEL[k]).join('、');
}

/**
 * 设置项下方的说明 / 告警（R07：全不选时必须明确提示，不能静默失效）。
 *
 * 三种状态分别给三句话：
 * - 未选：说清「等于所有科目都算」——这是真实生效语义，不能让老师以为自己关掉了什么；
 * - 只选一科：把「只对这一科生效」说明白（这是最容易配错成「功能坏了」的场景）；
 * - 选了多科：把「任一命中即触发」这条规则原文写出来（需求要求写进说明）。
 */
export function mainSubjectNotice(mainSubjects: readonly SubjectKey[]): { tone: 'warn' | 'info'; text: string } {
  if (mainSubjects.length === 0) {
    return {
      tone: 'warn',
      text: '没有勾选任何主科 —— 现在等于「所有科目都算主科」，课表上任何一节有科目的课都会按下面的每科设置触发。只教一两科的话，建议勾上，免得班会上放的视频也把 AI 叫起来。',
    };
  }
  if (mainSubjects.length === 1) {
    return {
      tone: 'info',
      text: `只对「${mainSubjects[0] ? SUBJECT_LABEL[mainSubjects[0]] : ''}」这一科生效：课表上是别的科目时不触发。要再加一科，直接点它的名字。`,
    };
  }
  return {
    tone: 'info',
    text: `已选 ${mainSubjects.length} 科（${mainSubjectLabels(mainSubjects)}）：课表上**任一**选中科目命中就触发，其余科目不触发。`,
  };
}

/**
 * 多选切换：点一下加入 / 再点一下移除（返回新的、已排序的数组）。
 *
 * 顺序无关性由 `migrateSubjects` 保证，所以这里只做集合运算，
 * 调用方不需要关心「点击顺序会不会让配置看起来变了」。
 */
export function toggleSubject(current: readonly SubjectKey[], key: SubjectKey): SubjectKey[] {
  const set = new Set<SubjectKey>(current);
  if (set.has(key)) set.delete(key);
  else set.add(key);
  return migrateSubjects([...set]);
}
