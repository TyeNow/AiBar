/**
 * redact.ts（V1.3 本地脱敏）：发送前 / 导出前统一打码。
 *
 * 背景：项目的 E10 隐私红线是「成绩、学生名单等敏感内容必须可完全离线」。
 * 在离线之外再加一道：**发给模型之前**就把敏感信息打码，避免学生姓名、
 * 身份证号等随请求离开本机（即使走的是本地模型，也养成习惯）。
 *
 * 口径（宁少误勿漏，但也不能把正常文字打烂）：
 * - 邮箱 / 手机号 / API Key / 18 位身份证：正则强匹配
 * - 「学生：」「姓名：」「家长：」等**带标签**的人名：只打标签后紧跟的中文姓名
 *   （不做无标签的中文人名猜测——那会把正常句子打烂，误报率不可接受）
 * - 「学号：」等标签化学号
 */

/** 邮箱 / 手机号 / API Key / 18 位身份证号 */
const STRONG_PATTERNS: Array<[RegExp, string]> = [
  [/([a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+\.[a-zA-Z]{2,})/g, '***@***'],
  [/(?<!\d)(1[3-9]\d{9})(?!\d)/g, '1*********'],
  [/sk-[A-Za-z0-9]{8,}/g, 'sk-****'],
  [
    /(?<!\d)(\d{6})(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g,
    '**************',
  ],
];

/** 带标签的人名 / 学号（标签保留，值打码） */
const LABELED_PATTERNS: Array<[RegExp, string]> = [
  [/((?:学生|姓名|名字|家长|班主任|任课老师)\s*[：:]\s*)([\u4e00-\u9fa5]{2,4})/g, '$1**'],
  [/((?:学号|考生号|班级)\s*[：:]\s*)([A-Za-z0-9]{4,20})/g, '$1****'],
];

/**
 * 对文本做敏感信息打码。
 * @param text 原始文本
 * @returns 打码后的文本（无敏感信息时原样返回）
 */
export function redactSensitiveText(text: string): string {
  if (!text) return text;
  let out = text;
  for (const [re, to] of STRONG_PATTERNS) out = out.replace(re, to);
  for (const [re, to] of LABELED_PATTERNS) out = out.replace(re, to);
  return out;
}
