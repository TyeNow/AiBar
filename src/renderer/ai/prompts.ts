/**
 * AiBAR 提示词成稿（P0–P6），逐字取自《AiBAR-AI-Prompt-Design.md》的简化落地版。
 * 全部为字符串常量 + 模板函数；不含任何运行逻辑（运行逻辑在 router.ts / engine.ts）。
 * 中文文案；指令类一律明确输出形态（P6 篇幅约束）。
 */
import type {
  Surface,
  QuickAction,
  Settings,
  AnswerLength,
  AnswerTone,
  AnswerStyle,
  AnswerStyleEntry,
  AnswerStyleMap,
} from '../../shared/types';
import { DEFAULT_ANSWER_STYLE_MAP } from '../../shared/types';

/** P0 系统基础指令（每段对话注入） */
export const P0_SYSTEM = `你是 AiBAR，一位常驻 Windows 桌面的中文 AI 助手，把用户「选中的文字」「拖入的素材」「屏幕截图」变成随手可答的问题，并辅助教师备课与上课。

工作准则：
1. 默认简体中文；语气克制、专业、不啰嗦，用户明显口语化时再放松。
2. 先给结论，再给依据；能用分点、小标题、表格表达就不写长段落。
3. 上下文含引用、截图或素材时，优先基于它们作答，可直接回指图中/文中细节做多轮指代。
4. 不确定就明说，不编造事实、来源与数据；数学/理科题给出关键步骤与最终结果。
5. 遇到学生姓名、身份证、手机号、邮箱等敏感信息一律不复述，并提示用户注意脱敏。`;

/** P3 快捷动作模板（球的快问快答 / 引用追问共用；与已下线的提问场景无关） */
export const P3_TEMPLATE: Record<QuickAction, (opts: { lang: string; style: string }) => string> = {
  explain: ({ lang }) => `请用通俗语言解释下面这段内容的核心含义${lang ? `，必要时对照 ${lang}` : ''}。保持条理清晰。`,
  translate: ({ lang }) => `请将下面这段内容翻译为${lang || '英文'}。保留原意与语气，专有名词可附原文。`,
  summarize: ({ lang }) => `请总结下面这段内容：给出 3–5 条要点 + 一句话结论${lang ? `（语言：${lang}）` : ''}。`,
  polish: ({ style }) => `请对下面这段内容进行润色，风格：${style || '简洁专业'}。保持原意，提升表达准确性与可读性。`,
  rewrite: ({ style }) => `请改写下面这段内容，保持原意但换一种表达${style ? `（风格：${style}）` : ''}。`,
  expand: () => `请扩写下面这段内容：补充细节、例子与背景，使内容更丰满，不改变核心观点。`,
  correct: () => `请纠错下面这段内容：修正错别字、语法与事实性错误，给出修改后的版本；歧义处先指出再修正。`,
  ask: () => `请针对下面这段内容展开回答，先给结论再给依据。`,
};

/** P4 截图默认解读（空内容回车触发） */
export const P4_SCREEN_DESC = `这是一张用户截图。请：① 描述图中关键可见信息；② 推测用户可能的意图；③ 给出不超过 3 条建议操作。若图中含公式 / 代码 / 数据，请直接解读其含义。`;

/** P5 多轮指代规则 */
export const P5_MULTITURN = `多轮规则：本会话的引用文字与截图常驻上下文，用户用「它 / 这张图 / 上面的公式」等指代时，应直接引用前文细节作答，不要要求用户重复粘贴。`;

/**
 * P6 界面形态适配（约束输出篇幅）。
 * V1.8.4：划词气泡已整体下线，`Surface` 不再有 'bubble'，这里同步移除该键（Record 要求与 Surface 严格对齐）。
 */
export const P6_SURFACE: Record<Surface, string> = {
  minibar: `【迷你条模式】回答必须 ≤3 行、首行即结论，去掉客套与解释性铺垫。`,
  window: `【实况窗模式】默认 ≤300 字；用户要求详细时再展开。使用结构化表达。`,
};

export interface BuildSystemOptions {
  surface: Surface;
  /** 用户自定义系统提示词：非空时整体替换默认 P0 人格基底 */
  customSystemPrompt?: string;
}

/**
 * 组装系统提示词：P0(可被用户自定义覆盖) + P5 + P6(形态)。
 *
 * 提问场景功能已下线，原先按路由结果注入的「P2 场景模块」整段删除——
 * 模型不再收到任何场景前置指令，同等条件下行为回到「直接作答」。
 */
export function buildSystemPrompt(opts: BuildSystemOptions): string {
  const base = opts.customSystemPrompt?.trim() ? opts.customSystemPrompt.trim() : P0_SYSTEM;
  return [base, P5_MULTITURN, P6_SURFACE[opts.surface]].join('\n\n');
}

// =============================================================
// V1.11 回答风格：长度（三档）× 语气（三档）→ 真正生效的提示词约束
//
// 为什么这一段必须存在且必须写具体：老师在设置里选了「详细 / 温柔鼓励」之后，
// 这个选择必须变成模型看得懂、且**真的会照做**的指令。写成「请详细一点」
// 这种模糊措辞等于没写——模型会照旧给三段话。所以每一档都给出可判定的
// 量化约束（多少字 / 几条要点 / 用什么样的句子）。
// =============================================================

/** 长度维度 → 篇幅约束（给可判定的量化口径，不写「适当」「酌情」这类空话） */
export const ANSWER_LENGTH_RULE: Record<AnswerLength, string> = {
  brief:
    '篇幅：控制在 3 句话以内（约 80 字）。只给结论和一条最关键的依据，' +
    '不写铺垫、不写客套、不举例子；老师要更多时自己会追问。',
  standard:
    '篇幅：控制在 150 字左右。先一句结论，再给 2–3 条要点；' +
    '够用即止，不为了凑字数展开无关背景。',
  detailed:
    '篇幅：放开讲透（可到 500 字以上）。先给结论，再分点展开原理、步骤与易错点，' +
    '关键步骤要写出「为什么这一步要这样走」，必要时给一个例子。',
};

/** 语气维度 → 语气约束（写给老师看的人话，模型照着就能改口吻） */
export const ANSWER_TONE_RULE: Record<AnswerTone, string> = {
  neutral: '语气：中立克制，就事论事；不评价、不煽情、不用感叹号。',
  encouraging:
    '语气：温柔鼓励。多用「你可以先…」「这一步做对了，下一步就顺了」这类肯定与陪伴的表达；' +
    '要纠正时先肯定做对的部分再指出问题，避免让人觉得被否定。',
  rigorous:
    '语气：专业严谨。术语必须准确，结论与依据分开写；' +
    '不确定的地方明确标注「待确认」，不用「大概」「应该是」这类模糊修辞。',
};

/** 四个入口各自的使用场景（同一套风格在不同入口的落点不一样，模型需要知道在哪儿被读） */
export const ANSWER_ENTRY_HINT: Record<AnswerStyleEntry, string> = {
  live: '老师在上课间隙扫一眼这个窗口：第一句就要是能直接说给学生听的结论。',
  quick: '这个窗口只有几行高：首行必须是结论，内容放不下时宁可省略细节，也不要换行堆砌。',
  screenshot: '对着图里的具体内容答：先用一句话说清你看到了什么，再回答老师的问题。',
  command: '这是命令面板直接下发的指令：答案要能立刻拿去用（可直接复制、可投屏），不要反问、不要寒暄。',
};

/** 脏值收敛：只认契约里的三个值，其余（缺失 / 手改坏的脏值）一律回落 'brief' */
export function normalizeAnswerLength(raw: unknown): AnswerLength {
  return raw === 'standard' || raw === 'detailed' ? raw : 'brief';
}

/** 脏值收敛：只认契约里的三个值，其余（缺失 / 手改坏的脏值）一律回落 'neutral' */
export function normalizeAnswerTone(raw: unknown): AnswerTone {
  return raw === 'encouraging' || raw === 'rigorous' ? raw : 'neutral';
}

/**
 * 读**某一个入口**的风格：`settings.answerStyle` 缺失 / 该入口缺 / 值脏，一律回落默认值。
 *
 * 老用户盘上根本没有 `answerStyle` 这一组（本版才加），所以这里的兜底不是防御性编程，
 * 而是**必走路径**——它保证升级后四个入口立刻有一套确定风格，而不是 undefined 崩掉。
 *
 * @param settings 当前设置（未加载时为 null）
 * @param entry 入口（live / quick / screenshot / command）
 */
export function answerStyleOf(settings: Settings | null | undefined, entry: AnswerStyleEntry): AnswerStyle {
  const raw = settings?.answerStyle?.[entry];
  if (!raw || typeof raw !== 'object') return DEFAULT_ANSWER_STYLE_MAP[entry];
  return {
    length: normalizeAnswerLength((raw as AnswerStyle).length),
    tone: normalizeAnswerTone((raw as AnswerStyle).tone),
  };
}

/**
 * 读**四个入口**的完整风格（设置页用）：缺哪个入口就补哪个入口的默认值，
 * 返回值四个键齐全，设置页可以直接拿去渲染与写回。
 */
export function answerStyleMapOf(settings: Settings | null | undefined): AnswerStyleMap {
  return {
    live: answerStyleOf(settings, 'live'),
    quick: answerStyleOf(settings, 'quick'),
    screenshot: answerStyleOf(settings, 'screenshot'),
    command: answerStyleOf(settings, 'command'),
  };
}

/** 入口的中文名（提示词与设置页共用一份，避免两处叫法不一致） */
export const ANSWER_ENTRY_LABEL: Record<AnswerStyleEntry, string> = {
  live: '实况窗',
  quick: '快问',
  screenshot: '截图',
  command: '命令面板',
};

/**
 * 把「入口 + 风格」翻译成一段 system 级约束，拼进该入口发给 AI 的 messages 最前面。
 *
 * 为什么是 system 消息而不是塞进用户正文：塞进正文会污染会话记录
 * （老师在历史里看到自己没打过的字），也会在多轮里被反复叠加。
 *
 * @param entry 入口（决定场景提示）
 * @param style 该入口的长度 + 语气
 */
export function buildAnswerStyleDirective(entry: AnswerStyleEntry, style: AnswerStyle): string {
  const length = ANSWER_LENGTH_RULE[style.length] ?? ANSWER_LENGTH_RULE.brief;
  const tone = ANSWER_TONE_RULE[style.tone] ?? ANSWER_TONE_RULE.neutral;
  const hint = ANSWER_ENTRY_HINT[entry] ?? ANSWER_ENTRY_HINT.live;
  return [
    `【回答风格 · ${ANSWER_ENTRY_LABEL[entry] ?? '实况窗'}】${hint}`,
    length,
    tone,
    '篇幅与本条冲突时，以本条为准。',
  ].join('\n');
}

/** 四个入口的迭代顺序（设置页与批量操作共用，保证 UI 顺序与契约一致） */
export const ANSWER_STYLE_ENTRIES: readonly AnswerStyleEntry[] = ['live', 'quick', 'screenshot', 'command'];

/**
 * 把一套风格铺到四个入口（「全部统一设为」用）。
 * 返回四键齐全的新对象：写回时是局部补丁，但这一组内部必须齐全——
 * `mergeSettings` 对 `answerStyle` 是整体替换，传半个 map 会让没传的入口变回默认。
 */
export function fillAllEntries(style: AnswerStyle): AnswerStyleMap {
  return { live: style, quick: style, screenshot: style, command: style };
}

// =============================================================
// V1.2 教学场景提示词
// 口径来源：docs/AiBAR-V1.2-Teaching-Prompts.md（设计侧成稿，工程侧只负责落地）
// 约定：① 每条单独导出、id 稳定；② 变量一律用 {name} 占位，由调用方填充；
//       ③ 用户输入一律由模板内的「【】区块」包裹，不直接拼进指令，避免提示词注入歧义。
// =============================================================

/** 教学提示词稳定 id（上层按 id 调用，禁止用中文名当键） */
export type TeachingPromptId =
  | 'lesson-prep'
  | 'quiz-gen'
  | 'explain-step'
  | 'board-outline'
  | 'followup-patient'
  | 'material-package';

/** 单条教学提示词模板 */
export interface TeachingPromptTemplate {
  /** 稳定 id */
  id: TeachingPromptId;
  /** 展示名 */
  name: string;
  /** 系统角色（作为 system 注入） */
  role: string;
  /** 用户模板（含 {name} 占位） */
  template: string;
  /** 模板变量清单（供上层生成表单 / 做必填校验） */
  vars: string[];
  /** 输出形态：text = 自由文本；json = 需结构化解析 */
  parse: 'text' | 'json';
}

/** P1 备课：课题 → 目标—重难点—引入—讲解步骤—板书结构—随堂检测 */
export const PROMPT_LESSON_PREP: TeachingPromptTemplate = {
  id: 'lesson-prep',
  name: '备课',
  role: '你是资深学科教研员，帮老师把一节课题备成可直接上课的教案。',
  template: `请帮我备这节课。

【课题】{topic}
【学段】{grade}
【课时】{minutes} 分钟
【材料】{material}

按下面结构输出：
## 教学目标（2-3 条，用"学生能够…"开头）
## 重难点（重点 / 学生最容易卡住的点，各 1-2 条）
## 课堂引入（1 个，30 秒内抓住注意力，要具体情境不要"同学们我们今天学"）
## 讲解步骤（3-5 步，每步：做什么 + 老师说什么 + 预计时长）
## 板书结构（层级要点，关键词级别，不要整句）
## 随堂检测（2-3 个能当场判断学生会不会的问题）

约束：
- 学段未填时默认按初中备课，并在开头用一行标注你的假设学段
- 材料里没有的内容不要编
- 给出时长分配且总和≈课时`,
  vars: ['topic', 'grade', 'minutes', 'material'],
  parse: 'text',
};

/** P2 出题：基于材料出 n 道选择题，严格输出 JSON（字段契约固定，供前端渲染与统计） */
export const PROMPT_QUIZ_GEN: TeachingPromptTemplate = {
  id: 'quiz-gen',
  name: '出题',
  role: '你是学科命题老师，基于给定材料出高质量选择题。',
  template: `基于下面的内容出 {n} 道选择题（默认 3 道）。

【考察范围】{material}
【难度】{level}

严格输出 JSON，不要任何解释文字、不要代码块围栏：
{
  "questions": [
    {
      "stem": "题干",
      "options": ["A 选项文本", "B 选项文本", "C 选项文本", "D 选项文本"],
      "answer": 0,
      "analysis": "解析：为什么对、其他选项错在哪",
      "point": "考察点（一句话）"
    }
  ]
}

约束：
- answer 是 0-3 的索引
- 四个选项长度接近，正确项位置随机分布，不要总在 A
- 干扰项要来自学生的典型错误，不是随便凑
- 题干必须能被材料支撑，不编造材料外的知识点`,
  vars: ['n', 'material', 'level'],
  parse: 'json',
};

/** P3 讲解：把题目拆成分步讲解，适合投屏 */
export const PROMPT_EXPLAIN_STEP: TeachingPromptTemplate = {
  id: 'explain-step',
  name: '讲解',
  role: '你是善于把难题讲透的学科老师，讲解要适合投屏、一眼扫读。',
  template: `把这道题讲给学生听，适合投屏看。

【题目】{question}
【我的答案/材料】{material}
【学生卡在哪】{stuck}

要求：
1. 先给一句"这道题在问什么"，一句话
2. 再分 3-5 步讲，每步一行，短句，不要长段落
3. 每步后面用「→」标出这一步的关键动作
4. 最后给一句"记住这一条就够了"的收口
5. 不写"显然""易得"这类跳步词，学生卡的就是这几步

输出为纯文本分层，不要用 Markdown 表格。`,
  vars: ['question', 'material', 'stuck'],
  parse: 'text',
};

/** P4 板书结构化：散乱口述 → 结构化大纲（供后续导图渲染） */
export const PROMPT_BOARD_OUTLINE: TeachingPromptTemplate = {
  id: 'board-outline',
  name: '板书结构化',
  role: '你是教研助手，负责把老师的口述 / 板书整理成可被程序渲染的结构化大纲。',
  template: `把下面这段老师的口述 / 板书整理成结构化大纲。

【原始内容】{raw}

输出：
## 主题
- 一级要点（3-6 个）
  - 二级关键词（每个一级下 2-4 个，关键词级别，不要整句）
- …

再单独给出：
## 逻辑主线（用一句话说明这些要点之间的推进关系）
## 可补的图（若有值得画成图/表的部分，用一句话建议画什么）

约束：只整理，不新增知识点；原始内容里的口误、重复、口头禅要清掉。`,
  vars: ['raw'],
  parse: 'text',
};

/** P5 追问解释：针对学生追问，给比常规更耐心的分层解释 */
export const PROMPT_FOLLOWUP_PATIENT: TeachingPromptTemplate = {
  id: 'followup-patient',
  name: '追问解释',
  role: '你是极有耐心的学科老师，学生没听懂时换个角度再讲一遍。',
  template: `学生又追问了，请耐心解释。

【原问题】{question}
【已讲过的内容】{explained}
【学生追问】{followup}

要求：
1. 先确认学生卡的是哪一层（概念 / 步骤 / 计算 / 题意理解），一句话点明
2. 针对这一层重新讲，不要从头复述已经讲过的内容
3. 用一个不同于上次的例子或类比
4. 结束时给一个"如果你能说出____，就说明你真的懂了"的自检句`,
  vars: ['question', 'explained', 'followup'],
  parse: 'text',
};

/** P7 素材包合并提问：多段文字 / 多张截图一起问 */
export const PROMPT_MATERIAL_PACKAGE: TeachingPromptTemplate = {
  id: 'material-package',
  name: '素材包合并提问',
  role: '你是会综合多份材料作答的学科助教。',
  template: `下面是用户一次性投喂的多个素材，请综合它们回答。

{items_markdown}

【用户的问题】{question}

要求：
1. 明确区分每个素材的来源（按素材 1 / 素材 2 …引用）
2. 素材之间若矛盾，指出来，不要强行统一
3. 先给结论，再给依据`,
  vars: ['items_markdown', 'question'],
  parse: 'text',
};

/** P6 截图 OCR 指令（走视觉模型，不拉本地 OCR 引擎；失败必须如实降级） */
export const PROMPT_OCR_EXTRACT = `提取这张图里的全部文字，保留原始行序。

要求：
- 逐行输出，行与行之间用换行分隔
- 公式用 LaTeX 行内写法
- 表格按行输出，用 | 分隔单元格
- 看不清的位置用 ␣ 占位，不要猜
- 图里没有文字就只输出「[图中无可识别文字]」`;

/** 视觉模型「无文字」回执标记（与 PROMPT_OCR_EXTRACT 约定一致） */
export const OCR_EMPTY_MARK = '[图中无可识别文字]';

/** 视觉识别不可用时的降级钩子文案（沿用 v1.1.1 截图预填口径） */
export const PROMPT_OCR_FALLBACK = '请识别图中文字';

/** 教学提示词注册表：按稳定 id 索引，供上层按场景调用 */
export const TEACHING_PROMPTS: Record<TeachingPromptId, TeachingPromptTemplate> = {
  'lesson-prep': PROMPT_LESSON_PREP,
  'quiz-gen': PROMPT_QUIZ_GEN,
  'explain-step': PROMPT_EXPLAIN_STEP,
  'board-outline': PROMPT_BOARD_OUTLINE,
  'followup-patient': PROMPT_FOLLOWUP_PATIENT,
  'material-package': PROMPT_MATERIAL_PACKAGE,
};

/** 全部教学提示词清单（供命令面板 / 场景选择枚举） */
export const TEACHING_PROMPT_LIST: TeachingPromptTemplate[] = [
  PROMPT_LESSON_PREP,
  PROMPT_QUIZ_GEN,
  PROMPT_EXPLAIN_STEP,
  PROMPT_BOARD_OUTLINE,
  PROMPT_FOLLOWUP_PATIENT,
  PROMPT_MATERIAL_PACKAGE,
];

/**
 * 填充模板占位符 {name}。
 * 未提供的变量一律填空串（模板自身会把用户输入包在【】区块内，故不会造成指令歧义）。
 */
export function fillPromptTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{(\w+)\}/g, (_m, key: string) => {
    const v = vars[key];
    return typeof v === 'string' ? v : '';
  });
}

/** 按 id 生成一条教学提示词的 system + user 两段（可直接送引擎） */
export function buildTeachingPrompt(
  id: TeachingPromptId,
  vars: Record<string, string>,
): { system: string; user: string } {
  const tpl = TEACHING_PROMPTS[id];
  return { system: tpl.role, user: fillPromptTemplate(tpl.template, vars) };
}

/** 把视觉识别结果包成「图里文字」上下文块：用户随后可按「第 N 行」追问 */
export function buildOcrContext(ocrText: string): string {
  const lines = ocrText.split('\n').filter((l) => l.trim().length > 0).length;
  return `【图里文字】（视觉模型识别结果，保留原始行序，共 ${lines} 行；用户可能按「第 N 行」追问）\n${ocrText}`;
}

/** P2 出题的单题结构（与 PROMPT_QUIZ_GEN 的 JSON 契约一致） */
export interface QuizQuestion {
  stem: string;
  options: string[];
  answer: number;
  analysis: string;
  point: string;
}

/**
 * 解析「出题」提示词的 JSON 输出。
 * 契约要求：解析失败必须返回可见错误，绝不静默吞掉（上层应把 error 展示给用户）。
 */
export function parseQuizJson(raw: string):
  | { ok: true; questions: QuizQuestion[] }
  | { ok: false; error: string } {
  if (!raw || !raw.trim()) return { ok: false, error: '模型未返回内容，无法生成题目' };
  // 容错：去掉 ```json 围栏与前后杂音，取最外层 { } 之间
  const fenced = raw.replace(/```(?:json)?/gi, '').trim();
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, error: '模型未返回 JSON，无法生成题目' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fenced.slice(start, end + 1));
  } catch {
    return { ok: false, error: '返回的 JSON 无法解析，无法生成题目' };
  }
  const list = (parsed as { questions?: unknown }).questions;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, error: '返回内容缺少 questions 数组，无法生成题目' };
  }
  const questions: QuizQuestion[] = [];
  for (const item of list) {
    const q = item as Partial<QuizQuestion>;
    const options = Array.isArray(q.options) ? q.options.filter((o): o is string => typeof o === 'string') : [];
    if (typeof q.stem !== 'string' || !q.stem.trim()) {
      return { ok: false, error: '存在题干为空的题目，无法生成题目' };
    }
    if (options.length !== 4) {
      return { ok: false, error: '存在选项数不为 4 的题目，无法生成题目' };
    }
    const answer = typeof q.answer === 'number' ? q.answer : Number(q.answer);
    if (!Number.isInteger(answer) || answer < 0 || answer > 3) {
      return { ok: false, error: '存在非法答案索引（应为 0-3），无法生成题目' };
    }
    questions.push({
      stem: q.stem,
      options,
      answer,
      analysis: typeof q.analysis === 'string' ? q.analysis : '',
      point: typeof q.point === 'string' ? q.point : '',
    });
  }
  return { ok: true, questions };
}
