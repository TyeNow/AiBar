/**
 * 模型厂商与模型预设目录（平台侧唯一真源）。
 *
 * 产品约束（用户原话）：
 *   「用户唯一需要用到模型厂商的地方在 API KEY，剩下的模型内容回调地址、
 *     模型列表必须预设好」
 *
 * 所以这里把「回调地址 / 上游模型 ID / 模态 / 显示名」全部预置好，
 * 用户在网页上只做两件事：① 选一家厂商贴 API Key；② 从这家厂商的预设模型里勾要用的。
 * 永远不需要填 base_url，也不需要知道上游 model id 长什么样。
 *
 * 新增厂商 / 模型只改这个文件，网页、网关、桌面端自动跟着变。
 */

/** 预设厂商。id 落库用作 provider 字段。 */
export const PROVIDERS = [
  {
    id: 'siliconflow',
    name: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    keyHint: 'sk-...（SiliconFlow 控制台 → API 密钥）',
    consoleUrl: 'https://cloud.siliconflow.cn/account/ak',
  },
  {
    id: 'dashscope',
    name: '阿里云百炼（通义）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keyHint: 'sk-...（百炼控制台 → API-KEY 管理）',
    consoleUrl: 'https://bailian.console.aliyun.com/',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    keyHint: 'sk-...（DeepSeek 开放平台 → API keys）',
    consoleUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'moonshot',
    name: '月之暗面 Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    keyHint: 'sk-...（Kimi 开放平台 → API Key 管理）',
    consoleUrl: 'https://platform.moonshot.cn/console/api-keys',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    keyHint: '（智谱开放平台 → API Keys）',
    consoleUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    keyHint: 'sk-...（platform.openai.com → API keys）',
    consoleUrl: 'https://platform.openai.com/api-keys',
  },
];

/**
 * 预设模型。key 全局唯一，落库后作为该用户的路由标识。
 * modality: 'scene' = 能看图（点球按题生成），'chat' = 纯文本对话。
 */
export const MODELS = [
  // ---- 硅基流动 ----
  { key: 'sf-qwen3-vl-32b', provider: 'siliconflow', model: 'Qwen/Qwen3-VL-32B-Instruct', name: 'Qwen3-VL 32B', modality: 'scene', note: '识图 + 实验场景，性价比高', price: { in: 1.5, out: 4.5 } },
  { key: 'sf-qwen25-vl-72b', provider: 'siliconflow', model: 'Qwen/Qwen2.5-VL-72B-Instruct', name: 'Qwen2.5-VL 72B', modality: 'scene', note: '识图精度更高，速度略慢', price: { in: 4.0, out: 12.0 } },
  { key: 'sf-deepseek-v3', provider: 'siliconflow', model: 'deepseek-ai/DeepSeek-V3', name: 'DeepSeek V3', modality: 'chat', note: '通用对话与讲解', price: { in: 2.0, out: 8.0 } },
  { key: 'sf-qwen25-72b', provider: 'siliconflow', model: 'Qwen/Qwen2.5-72B-Instruct', name: 'Qwen2.5 72B', modality: 'chat', note: '长文本答疑', price: { in: 4.2, out: 12.6 } },

  // ---- 阿里百炼 ----
  { key: 'ds-qwen-vl-max', provider: 'dashscope', model: 'qwen-vl-max', name: '通义千问 VL Max', modality: 'scene', note: '识图，题干还原准确', price: { in: 3.0, out: 9.0 } },
  { key: 'ds-qwen-vl-plus', provider: 'dashscope', model: 'qwen-vl-plus', name: '通义千问 VL Plus', modality: 'scene', note: '识图，成本更低', price: { in: 1.5, out: 4.5 } },
  { key: 'ds-qwen-max', provider: 'dashscope', model: 'qwen-max', name: '通义千问 Max', modality: 'chat', note: '通用对话', price: { in: 2.4, out: 9.6 } },
  { key: 'ds-qwen-plus', provider: 'dashscope', model: 'qwen-plus', name: '通义千问 Plus', modality: 'chat', note: '通用对话，便宜', price: { in: 0.8, out: 2.0 } },

  // ---- DeepSeek ----
  { key: 'deepseek-chat', provider: 'deepseek', model: 'deepseek-chat', name: 'DeepSeek Chat', modality: 'chat', note: '文本对话，不支持识图', price: { in: 2.0, out: 8.0 } },
  { key: 'deepseek-reasoner', provider: 'deepseek', model: 'deepseek-reasoner', name: 'DeepSeek R1', modality: 'chat', note: '推理型，适合解题讲解', price: { in: 4.0, out: 16.0 } },

  // ---- Kimi ----
  { key: 'kimi-vision', provider: 'moonshot', model: 'moonshot-v1-8k-vision-preview', name: 'Kimi 视觉 8K', modality: 'scene', note: '识图', price: { in: 12.0, out: 12.0 } },
  { key: 'kimi-latest', provider: 'moonshot', model: 'kimi-latest', name: 'Kimi Latest', modality: 'chat', note: '长上下文对话', price: { in: 12.0, out: 12.0 } },

  // ---- 智谱 ----
  { key: 'glm-4v-plus', provider: 'zhipu', model: 'glm-4v-plus', name: 'GLM-4V Plus', modality: 'scene', note: '识图', price: { in: 10.0, out: 10.0 } },
  { key: 'glm-4-plus', provider: 'zhipu', model: 'glm-4-plus', name: 'GLM-4 Plus', modality: 'chat', note: '通用对话', price: { in: 5.0, out: 5.0 } },
  { key: 'glm-4-flash', provider: 'zhipu', model: 'glm-4-flash', name: 'GLM-4 Flash', modality: 'chat', note: '免费额度大，速度快', price: { in: 0.0, out: 0.0 } },

  // ---- OpenAI ----
  { key: 'openai-gpt4o', provider: 'openai', model: 'gpt-4o', name: 'GPT-4o', modality: 'scene', note: '识图，综合能力最强', price: { in: 18.0, out: 72.0 } },
  { key: 'openai-gpt4o-mini', provider: 'openai', model: 'gpt-4o-mini', name: 'GPT-4o mini', modality: 'scene', note: '识图，成本低', price: { in: 1.08, out: 4.32 } },
];

const PROVIDER_BY_ID = new Map(PROVIDERS.map((p) => [p.id, p]));
const MODEL_BY_KEY = new Map(MODELS.map((m) => [m.key, m]));

export function providerById(id) {
  return PROVIDER_BY_ID.get(String(id ?? '').trim()) || null;
}

export function modelByKey(key) {
  return MODEL_BY_KEY.get(String(key ?? '').trim()) || null;
}

/** 某厂商名下的模型（网页下拉用） */
export function modelsOf(providerId) {
  return MODELS.filter((m) => m.provider === providerId);
}

/**
 * 单价查询：元 / 百万 token。
 * 上游调用代码里传进来的是上游 model id（如 'qwen-vl-max'），这里按
 * ① 预设 key → ② 上游 model 精确匹配 → ③ 上游 model 包含匹配 → ④ 兜底 的顺序找。
 */
export function priceOf(anyId) {
  const s = String(anyId ?? '').trim();
  if (!s) return { in: 2, out: 8 };
  // fix20：记账时 usage_logs.model 存的是中文显示名，先按 name 精确命中，
  // 否则会一路落到默认单价，账单估算会偏。
  const byName = MODELS.find((m) => m.name === s);
  if (byName?.price) return byName.price;
  const byKey = MODEL_BY_KEY.get(s);
  if (byKey?.price) return byKey.price;
  const exact = MODELS.find((m) => m.model === s);
  if (exact?.price) return exact.price;
  const loose = MODELS.find((m) => s.includes(m.model) || m.model.includes(s));
  if (loose?.price) return loose.price;
  return { in: 2, out: 8 };
}

/** 由上游 model id 反查预设模型（记账时不至于丢显示名） */
export function modelByUpstream(upstream) {
  const s = String(upstream ?? '').trim();
  if (!s) return null;
  return MODELS.find((m) => m.model === s)
    || MODELS.find((m) => s.includes(m.model) || m.model.includes(s))
    || null;
}

/** 给前端的完整目录：厂商 → 模型，附带「是否已配 Key」由调用方补 */
export function catalog() {
  return {
    providers: PROVIDERS.map((p) => ({
      id: p.id,
      name: p.name,
      keyHint: p.keyHint,
      consoleUrl: p.consoleUrl,
      models: modelsOf(p.id).map((m) => ({
        key: m.key,
        name: m.name,
        modality: m.modality,
        note: m.note,
        price: m.price,
      })),
    })),
  };
}
