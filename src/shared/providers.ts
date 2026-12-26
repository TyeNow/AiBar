/**
 * 模型提供商预设（v1.0.3）：设置页「模型与 API」组选择预设后自动填好接口地址与模型，
 * 用户只需手动填写 API Key。custom 为手填入口：不自动填充任何字段，保留用户既有配置。
 * 本文件位于 shared 契约目录，main / preload / renderer 三层共用。
 */

/** 单个提供商预设：选中后自动套用 baseUrl 与 defaultModel */
export interface ProviderPreset {
  /** 唯一标识（custom 为内置手填入口） */
  id: string;
  /** 设置页下拉展示名 */
  name: string;
  /** OpenAI 兼容接口地址（custom 为空串，表示不自动填充） */
  baseUrl: string;
  /** 可选模型列表（模型下拉选项；custom 为空数组） */
  models: string[];
  /** 选中该预设时默认使用的模型 */
  defaultModel: string;
  /** 本地模型（Ollama / LM Studio 等）：允许空 API Key 调用 */
  local?: boolean;
}

/** 自定义（手填）预设 ID */
export const CUSTOM_PROVIDER_ID = 'custom';

/** 内置提供商预设清单（数组顺序即设置页下拉顺序） */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    defaultModel: 'deepseek-chat',
  },
  {
    id: 'bailian',
    name: '阿里云百炼',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-long'],
    defaultModel: 'qwen-plus',
  },
  {
    id: 'moonshot',
    name: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
    defaultModel: 'moonshot-v1-8k',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4', 'glm-4-air', 'glm-4-flash', 'glm-4-plus'],
    defaultModel: 'glm-4',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
    defaultModel: 'deepseek-ai/DeepSeek-V3',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    defaultModel: 'gpt-4o-mini',
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    baseUrl: 'http://localhost:11434/v1',
    models: [],
    defaultModel: '',
    local: true,
  },
  {
    id: 'lmstudio',
    name: 'LM Studio 本地',
    baseUrl: 'http://localhost:1234/v1',
    models: [],
    defaultModel: '',
    local: true,
  },
  {
    id: CUSTOM_PROVIDER_ID,
    name: '自定义',
    baseUrl: '',
    models: [],
    defaultModel: '',
  },
];

/** 归一化接口地址：去首尾空白与末尾斜杠，便于与预设精确匹配 */
export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

/**
 * 两个接口地址是否「同源」（同一家服务商）。
 *
 * 用途：**不许把 A 家的 API Key 发给 B 家**。
 * DeepSeek 与 OpenAI 的 Key 不通用；发过去既是误导性的 401，
 * 也等于把老师的 Key 交出去了。主进程（ai-service.ts）与渲染层（设置页换预设）
 * 共用这一份判定，避免两处口径不一致。
 *
 * 判定口径：URL 的 `origin`（协议 + 主机 + 端口）完全相同。
 * 解析失败时退化成「归一化后字符串相等」——**更保守**：
 * 宁可认为不同源（让用户重填 Key），也不误判成同源（把 Key 发出去）。
 */
export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return normalizeBaseUrl(a) === normalizeBaseUrl(b);
  }
}

/** 按 ID 查找预设；找不到返回 undefined */
export function findProviderPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id);
}

/**
 * 按接口地址反查预设（设置页回显当前提供商用）。
 * 空地址、custom 或未匹配任何内置预设时返回 undefined（调用方按自定义处理）。
 */
export function matchProviderByBaseUrl(baseUrl: string): ProviderPreset | undefined {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return undefined;
  return PROVIDER_PRESETS.find(
    (p) => p.id !== CUSTOM_PROVIDER_ID && normalizeBaseUrl(p.baseUrl) === normalized,
  );
}

/* ============================================================= */
/* V1.6.1 视觉 / 语音模型预设                                      */
/* ============================================================= */

/**
 * 模型用途分类。三类模型彼此独立配置，互不覆写：
 * - chat：语言模型（默认对话、翻译、润色）
 * - vision：视觉模型（截图/图片理解、视频识别）
 * - voice：语音识别模型（听声、语音输入转写）
 * - diagram：图解模型（fix4，理科 SVG 演示；本质上也是多模态/视觉模型，预设复用 vision）
 * - imagegen：文生图模型（Valpha-fix8，图解 SVG 拿不到时的静态图兜底）。
 *   它跟 chat 完全不是一类东西：端点不同（/images/generations）、模型名不同、
 *   价格与耗时不同。上一版把它挂在语言模型上，等于用 DeepSeek 的 Key 去调
 *   `Qwen/Qwen-Image-Edit` —— 端点不存在，只能一路等到超时。
 */
export type ModelModality = 'chat' | 'vision' | 'voice' | 'diagram' | 'imagegen';

/**
 * 视觉（图像识别）模型预设：只列真正支持图像输入的模型。
 * 刻意不收录 DeepSeek —— 它没有视觉模型，放进下拉会让用户选了却调不通。
 */
export const VISION_PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'bailian',
    name: '阿里云百炼',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-vl-max', 'qwen-vl-plus', 'qwen2.5-vl-72b-instruct', 'qwen2.5-vl-7b-instruct'],
    defaultModel: 'qwen-vl-max',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4v-plus', 'glm-4v', 'glm-4v-flash'],
    defaultModel: 'glm-4v-plus',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: [
      'Qwen/Qwen2.5-VL-72B-Instruct',
      'Qwen/Qwen2.5-VL-32B-Instruct',
      'Qwen/Qwen2-VL-72B-Instruct',
      'deepseek-ai/deepseek-vl2',
    ],
    defaultModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
  },
  {
    id: 'moonshot',
    name: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k-vision-preview', 'moonshot-v1-32k-vision-preview', 'moonshot-v1-128k-vision-preview'],
    defaultModel: 'moonshot-v1-8k-vision-preview',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini'],
    defaultModel: 'gpt-4o',
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    baseUrl: 'http://localhost:11434/v1',
    models: ['qwen2.5vl:7b', 'llava:latest'],
    defaultModel: 'qwen2.5vl:7b',
    local: true,
  },
  {
    id: CUSTOM_PROVIDER_ID,
    name: '自定义',
    baseUrl: '',
    models: [],
    defaultModel: '',
  },
];

/**
 * 文生图模型预设（Valpha-fix8）。
 *
 * 只列**真的提供 `/images/generations` 兼容端点**的服务商：文生图与聊天完全两条路，
 * 把 Moonshot / DeepSeek 放进这张表只会让老师选完发现调不通。
 * 模型名按各家实际命名写（百炼是 `qwen-image`，硅基流动是 `Qwen/Qwen-Image`，大小写不能混：
 * 同一个名字在另一家就是 404）。
 */
export const IMAGEGEN_PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-image-1', 'dall-e-3', 'dall-e-2'],
    defaultModel: 'gpt-image-1',
  },
  {
    id: 'bailian',
    name: '阿里云百炼',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-image', 'qwen-image-edit', 'wanx2.1-t2i-turbo', 'wanx2.1-t2i-plus'],
    defaultModel: 'qwen-image',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: [
      'Qwen/Qwen-Image',
      'Qwen/Qwen-Image-Edit',
      'Kwai-Kolors/Kolors',
      'black-forest-labs/FLUX.1-schnell',
      'Tongyi-MAI/Z-Image-Turbo',
    ],
    defaultModel: 'Qwen/Qwen-Image',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['cogview-4', 'cogview-3-flash'],
    defaultModel: 'cogview-4',
  },
  {
    id: CUSTOM_PROVIDER_ID,
    name: '自定义',
    baseUrl: '',
    models: [],
    defaultModel: '',
  },
];

/**
 * 语音识别模型预设：只列兼容 OpenAI `/audio/transcriptions` 的服务。
 * 语音转写是独立端点，跟语言/视觉模型的地址大概率不是同一家，所以单独一张表。
 */
export const VOICE_PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['whisper-1', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe'],
    defaultModel: 'whisper-1',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['FunAudioLLM/SenseVoiceSmall', 'TeleAI/TeleSpeechASR'],
    defaultModel: 'FunAudioLLM/SenseVoiceSmall',
  },
  {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: ['whisper-large-v3', 'whisper-large-v3-turbo', 'distil-whisper-large-v3-en'],
    defaultModel: 'whisper-large-v3',
  },
  {
    id: CUSTOM_PROVIDER_ID,
    name: '自定义',
    baseUrl: '',
    models: [],
    defaultModel: '',
  },
];

/** 按用途取预设清单（chat 用语言模型那张表） */
export function presetsFor(modality: ModelModality): ProviderPreset[] {
  // fix4：图解也是「看图 → 出内容」的多模态模型，预设表与 vision 共用一张；
  // 但配置值（baseUrl/apiKey/model）彼此独立，不共用。
  if (modality === 'vision' || modality === 'diagram') return VISION_PROVIDER_PRESETS;
  if (modality === 'voice') return VOICE_PROVIDER_PRESETS;
  if (modality === 'imagegen') return IMAGEGEN_PROVIDER_PRESETS;
  return PROVIDER_PRESETS;
}

/** 在指定用途的预设清单里按 ID 查找 */
export function findPresetFor(modality: ModelModality, id: string): ProviderPreset | undefined {
  return presetsFor(modality).find((p) => p.id === id);
}

/**
 * 在指定用途的预设清单里按接口地址反查。
 * 空地址或未命中内置预设时返回 undefined（调用方按自定义处理）。
 */
export function matchPresetFor(modality: ModelModality, baseUrl: string): ProviderPreset | undefined {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return undefined;
  return presetsFor(modality).find(
    (p) => p.id !== CUSTOM_PROVIDER_ID && normalizeBaseUrl(p.baseUrl) === normalized,
  );
}
