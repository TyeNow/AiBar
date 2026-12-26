/**
 * 模型能力判定（V1.8.4）：把「模型列表按**功能**过滤」这件事收口到一处。
 *
 * ## 为什么要这一层
 * 用户反馈：设置 → 模型与 API 里，「语言模型」下拉混进了 `Tongyi-MAI/Z-Image-Turbo`、
 * `Tongyi-MAI/Z-Image` 这类**图像生成模型**，选了也用不了；视觉（图像识别）那一栏同理，
 * 应该只列出**真的能识图**的模型。用户明确要求「按照功能过滤，而不是按照名字过滤」。
 *
 * ## 两级判定（顺序固定，不许开后门）
 *   ① **接口给了能力字段 → 以接口为准**（这才是真正的「按功能」）。
 *      实测 DeepSeek `GET /models` 返回 `input_modalities` / `output_modalities`，
 *      例如 `deepseek-flash` 是 `["text","image"] → ["text"]`（能识图、能对话）。
 *   ② **接口没给 → 走下面的名字/厂商映射推断**，`source` 返回 `'inferred'` 表明这是兜底。
 *      实测硅基流动 `GET /models` 只返回 `id / object / created / owned_by`，
 *      **连一个能力字段都没有**，所以这份兜底表是必需项，不是偷懒。
 *      将来任何厂商补上能力字段，①②会自动切换，本文件之外的代码无需改动。
 *
 * ## 兜底的取舍
 * 名字判不出来的未知模型：**默认允许进语言模型列表**（宁可多列，不可漏列）——
 * 把用户想用的模型彻底藏起来，比多列一个严重得多；视觉/出图两栏则相反，
 * 判不出能力就不往里塞（宁可少列，不可让用户选了不能用）。
 * 并且各处 UI 都保留了手动填写入口，被过滤掉的模型永远能手填回来。
 */
import type { ModelCapability, ModelInfo } from '../../shared/types';

/** 能力判定的依据来源：'api' = 接口给的模态字段；'inferred' = 接口没给，按名字推断 */
export type CapabilitySource = 'api' | 'inferred';

/** 一次判定的完整结论（带上来源，便于 UI 提示「该接口未提供能力字段」） */
export interface CapabilityVerdict {
  ok: boolean;
  source: CapabilitySource;
}

/** 按能力过滤模型列表的结果 */
export interface CapabilityFilterResult {
  /** 具备该能力的模型（保留原始顺序） */
  list: ModelInfo[];
  /** 本次判定依据：全部命中 ise api 才为 'api'，有一条走名字兜底即为 'inferred' */
  source: CapabilitySource;
}

/**
 * ① 类 **出图（文生图）** 模型的名字特征。
 * 命中即判定为 imagegen，且**不再进入语言模型与视觉模型列表**（这正是用户报的现象）。
 */
const IMAGEGEN_PATTERNS: ReadonlyArray<RegExp> = [
  /^dall[-_]?e/i,
  /gpt-image/i,
  /imagegen/i,
  /z-image/i,
  /\bflux(\.|-|\d|\b)/i,
  /kolors/i,
  /stable-diffusion/i,
  /\bsd-?xl\b/i,
  /pixart/i,
  /playground-v\d/i,
  /seedream/i,
  /recraft/i,
  /ideogram/i,
  /\bimagen\b/i,
  /midjourney/i,
  /text-to-image/i,
  /\bt2i\b/i,
  /image-to-image/i,
  /\bi2i\b/i,
  /qwen-image/i,
  /hunyuan-image/i,
  /janus-pro/i,
  /wanx\d?[.\d]*-(t2i|image)/i,
  /kv?-?\d?\.?\d?-? edit/i,
];

/**
 * 明确 **不是** 对话模型的东西：向量 / 重排 / 语音 / 审核。
 * 它们既不能聊天也不能看图，属于典型的「列出来就是用不了」。
 */
const NON_CHAT_PATTERNS: ReadonlyArray<RegExp> = [
  /\bembed(ding)?s?\b/i,
  /\bbge[-_]/i,
  /\bgt(e|en)[-_]/i,
  /rerank(er)?\b/i,
  /moderation/i,
  /whisper/i,
  /sensevoice/i,
  /speech-to-text/i,
  /text-to-speech/i,
  /\btts\b/i,
  /\basr\b/i,
  /cosyvoice/i,
  /audio/i,
];

/**
 * 明确 **能识图** 的模型家族（/-vl- / vision / 4v / omni / gemini / llava …）。
 * 注意：这里只看名字，接口给了 input_modalities 时根本不会走到这里。
 */
const VISION_PATTERNS: ReadonlyArray<RegExp> = [
  /(-|\/|^)vl(-|\d|$)/i,
  /\bvl[-_](max|plus|latest)\b/i,
  /vision/i,
  /\b4v(\b|-)/i,
  /multimodal/i,
  /omni/i,
  /gpt-4o/i,
  /gpt-4\.1/i,
  /gpt-4-turbo/i,
  /chatgpt-4o/i,
  /o1(-|\b)/i,
  /claude-(3|4)/i,
  /gemini/i,
  /pixtral/i,
  /llava/i,
  /internvl/i,
  /nvlm/i,
  /deepseek-vl/i,
  /dee?pseek-ai\/deepseek-vl/i,
  /llama-?3\.2-(11|90)b-vision/i,
  /qwen2(\.5)?-vl/i,
  /moonshot.*vision/i,
];

/** API 侧能力字段里常见的取值同义词（不同厂商拼写不一，统一按 token 比对） */
const TEXT_TOKENS: ReadonlyArray<string> = ['text', 'txt', 'language'];
const IMAGE_TOKENS: ReadonlyArray<string> = ['image', 'images', 'img', 'picture'];
const VIDEO_TOKENS: ReadonlyArray<string> = ['video', 'videos'];

/** 大小写不敏感的子串匹配：用于 token 集合是否包含某个模态 */
function tokenIncludes(tokens: readonly string[], wanted: readonly string[]): boolean {
  return tokens.some((t) => wanted.some((w) => t === w));
}

/** 从接口返回的模型条目里抽出「能力线索」，并归一化成小写 token 集合 */
interface CapabilityClues {
  inputs: string[];
  outputs: string[];
  tokens: string[];
  /** 该条目是否有任何可用能力线索；为 false 就必须走名字兜底 */
  usable: boolean;
}

function cluesOf(m: ModelInfo): CapabilityClues {
  const lower = (values: readonly string[] | undefined): string[] =>
    (values ?? []).map((v) => String(v).trim().toLowerCase()).filter((v) => v.length > 0);
  const inputs = lower(m.inputModalities);
  const outputs = lower(m.outputModalities);
  const tokens = lower([...(m.capabilities ?? []), m.type ?? '', m.ownedBy ?? '']).filter(Boolean);
  const usable = inputs.length > 0 || outputs.length > 0 || (m.capabilities ?? []).length > 0 || !!m.type;
  return { inputs, outputs, tokens, usable };
}

/** ① 级：按接口给的能力字段判定。返回 null 表示该条目没有可用能力线索，交给名字兜底 */
function decideByApi(m: ModelInfo, capability: ModelCapability): boolean | null {
  const clues = cluesOf(m);
  if (!clues.usable) return null;
  const { inputs, outputs, tokens } = clues;

  if (capability === 'imagegen') {
    if (tokenIncludes(outputs, IMAGE_TOKENS)) return true;
    if (tokens.some((t) => IMAGEGEN_PATTERNS.some((p) => p.test(t)))) return true;
    return false;
  }
  if (capability === 'vision') {
    if (tokenIncludes(inputs, [...IMAGE_TOKENS, ...VIDEO_TOKENS])) return true;
    if (tokens.some((t) => VISION_PATTERNS.some((p) => p.test(t)))) return true;
    return false;
  }
  // chat：输入能吃文本、输出能吐文本；只给了其中一个维度时以"不矛盾"为准
  const inputOk = inputs.length === 0 || tokenIncludes(inputs, TEXT_TOKENS) || tokenIncludes(inputs, IMAGE_TOKENS);
  const outputOk = outputs.length === 0 || tokenIncludes(outputs, TEXT_TOKENS);
  const notImageGenOnly = outputs.length === 0 || !tokenIncludes(outputs, IMAGE_TOKENS);
  return inputOk && outputOk && notImageGenOnly;
}

/** ② 级：名字/厂商兜底判定。仅在接口没给任何能力字段时使用 */
function decideByName(id: string, capability: ModelCapability): boolean {
  if (IMAGEGEN_PATTERNS.some((p) => p.test(id))) return capability === 'imagegen';
  if (NON_CHAT_PATTERNS.some((p) => p.test(id))) return false;
  if (capability === 'vision') return VISION_PATTERNS.some((p) => p.test(id));
  if (capability === 'imagegen') return false;
  // chat：判不出来的一律按语言模型放行（宁可多列，不可把用户的模型藏起来）
  return true;
}

/** 单个模型是否具备某项能力（对外主入口） */
export function modelSupports(m: ModelInfo, capability: ModelCapability): CapabilityVerdict {
  const api = decideByApi(m, capability);
  if (api !== null) return { ok: api, source: 'api' };
  return { ok: decideByName(m.id, capability), source: 'inferred' };
}

/** 按能力过滤模型列表（去重 + 保持原始顺序） */
export function filterModelsByCapability(
  models: readonly ModelInfo[],
  capability: ModelCapability,
): CapabilityFilterResult {
  const list: ModelInfo[] = [];
  const seen = new Set<string>();
  let source: CapabilitySource = 'api';
  for (const m of models) {
    if (!m.id || seen.has(m.id)) continue;
    seen.add(m.id);
    const verdict = modelSupports(m, capability);
    if (!verdict.ok) continue;
    if (verdict.source === 'inferred') source = 'inferred';
    list.push(m);
  }
  return { list, source };
}

/**
 * 把「过滤结果 + 静态兜底清单 + 当前值」合成下拉选项。
 *
 * - 拉到过接口列表（且过滤后有货）→ 用接口列表，不再拼预设清单，避免把出图模型又混回来；
 * - 没拉过 / 过滤后为空 → 用静态兜底清单（各用途的 curated 列表）；
 * - 当前选中值永远置顶，保证 select 一定有选中项、用户已填的模型不会「消失」。
 */
export function buildModelOptions(
  fetched: readonly ModelInfo[] | null,
  /** null 表示不做能力过滤（如语音转写：各家模型名无规律，过滤只会误伤） */
  capability: ModelCapability | null,
  fallbacks: readonly string[],
  current: string,
): string[] {
  const fromApi =
    fetched && fetched.length > 0
      ? capability
        ? filterModelsByCapability(fetched, capability).list.map((m) => m.id)
        : fetched.map((m) => m.id)
      : [];
  const base = fromApi.length > 0 ? fromApi : [...fallbacks];
  const merged = new Set<string>();
  if (current && current.trim()) merged.add(current.trim());
  for (const id of base) {
    if (id && id.trim()) merged.add(id.trim());
  }
  return Array.from(merged);
}

/** 过滤后为空的原因提示：让用户知道「不是坏了，是这个地址下没有这类模型」 */
export function emptyCapabilityHint(capability: ModelCapability): string {
  if (capability === 'vision') {
    return '该接口下没有可用于识图的模型：请改用支持图像输入的模型（如 qwen-vl / gpt-4o），或点「手动填写」直接写模型名。';
  }
  if (capability === 'imagegen') {
    return '该接口下没有检测到出图模型（如 Z-Image / FLUX / gpt-image-1）：可点「手动填写」直接写出图模型名，或换用提供出图服务的接口地址。';
  }
  return '该接口下没有可用于对话的模型：可点「手动填写」直接写模型名。';
}
