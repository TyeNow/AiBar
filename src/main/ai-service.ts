/**
 * 主进程 AI 服务：通过 Electron net.fetch 调用 OpenAI 兼容接口，避免渲染进程 CORS 限制。
 * 连接测试与流式对话均独立捕获异常，单路失败不会影响主进程。
 */
import { net, type WebContents } from 'electron';
import {
  IPC,
  type AiStreamErrorCode,
  type ApiConfig,
  type ApiTestResult,
  type ChatRequest,
  type ContentPart,
  type ModelInfo,
  type Settings,
} from '../shared/types';
import { buildSystemPrompt } from '../renderer/ai/prompts';
import type { StoreService } from './store';

interface OpenAiChunk {
  choices?: Array<{ delta?: { content?: string } }>;
}

/** 把未知值转成字符串数组（去掉空值与重复）；非数组 / 全非字符串返回空数组 */
function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) out.push(item.trim());
  }
  return out;
}

/**
 * 从 /models 的单条记录里抽取能力线索（V1.8.4：用户要求下拉按功能过滤）。
 *
 * 厂商字段名百花齐放，这里只读**已知的几种别名**（模态 / 类型 / 能力标签 / 厂商），
 * 读不到就什么都不返回——渲染层据此判定「接口没给能力字段」并降级到名字兜底表，
 * 主进程绝不臆测某个模型能不能干什么。
 */
function readCapabilityFields(raw: Record<string, unknown>): Partial<ModelInfo> {
  const out: Partial<ModelInfo> = {};
  const input = toStringArray(raw.input_modalities ?? raw.inputModalities ?? raw.input_modality);
  const output = toStringArray(raw.output_modalities ?? raw.outputModalities ?? raw.output_modality);
  if (input.length > 0) out.inputModalities = input;
  if (output.length > 0) out.outputModalities = output;
  const type = raw.type ?? raw.model_type ?? raw.task ?? raw.mode;
  if (typeof type === 'string' && type.trim()) out.type = type.trim();
  const caps = toStringArray(raw.capabilities ?? raw.tags ?? raw.supported_modalities);
  if (caps.length > 0) out.capabilities = caps;
  const ownedBy = raw.owned_by ?? raw.ownedBy;
  if (typeof ownedBy === 'string' && ownedBy.trim()) out.ownedBy = ownedBy.trim();
  return out;
}

/** OpenAI 兼容接口连接测试与 SSE 流式对话。 */
export class AiService {
  private readonly controllers = new Map<string, AbortController>();

  constructor(private readonly store: StoreService) {}

  /** 测试 /models 接口，所有失败均转换为稳定的分类结果。 */
  async testConnection(cfg: ApiConfig): Promise<ApiTestResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await net.fetch(`${cfg.baseUrl.replace(/\/$/, '')}/models`, {
        headers: this.requestHeaders(cfg),
        signal: controller.signal,
      });
      if (response.ok) return { status: 'ok' };
      if (response.status === 401 || response.status === 403) {
        return { status: 'auth', message: 'API Key 无效' };
      }
      if (response.status === 404) {
        return { status: 'notFound', message: '接口地址错误(404)' };
      }
      return { status: 'unknown', message: `接口返回错误：${response.status}` };
    } catch {
      return { status: 'network', message: '网络或地址不可达' };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 拉取模型列表（GET /models）。
   *
   * V1.8.4：**不再只返回 id**。用户要求「模型下拉按功能过滤，而不是把全部模型列完」，
   * 所以凡是接口自带的能力/模态字段都要原样透传：
   *   - DeepSeek 实测返回 `input_modalities: ["text","image"]` / `output_modalities: ["text"]`
   *     / `api_capabilities` —— 有这些就够了，"Z-Image 混进语言模型列表"这类问题自动消失；
   *   - 硅基流动实测**只返回 id / object / created / owned_by**，一个能力字段都没有，
   *     此时渲染层(`renderer/ai/model-capabilities.ts`)会降级到名字/厂商兜底表并标注来源。
   * 取不到任何字段时也一样正常返回（只是没有能力线索），失败返回 []，由调用方决定提示。
   */
  async listModels(cfg: ApiConfig): Promise<ModelInfo[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await net.fetch(`${cfg.baseUrl.replace(/\/$/, '')}/models`, {
        headers: this.requestHeaders(cfg),
        signal: controller.signal,
      });
      if (!response.ok) return [];
      const json = (await response.json()) as { data?: Array<Record<string, unknown> & { id?: string }> };
      const out: ModelInfo[] = [];
      const seen = new Set<string>();
      for (const raw of json.data ?? []) {
        const id = typeof raw.id === 'string' ? raw.id.trim() : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, ...readCapabilityFields(raw) });
      }
      return out;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  /** 组装 JSON 请求头：本地模型（无 API Key）跳过 Authorization，避免 Ollama/LM Studio 鉴权报错 */
  private requestHeaders(cfg: ApiConfig): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const auth = this.authHeader(cfg);
    if (auth) headers.Authorization = auth;
    return headers;
  }

  /** 仅鉴权头（multipart 等需要自行指定 Content-Type 的场景使用） */
  private authHeader(cfg: ApiConfig): string | null {
    if (cfg.apiKey && cfg.apiKey.trim()) {
      return `Bearer ${cfg.apiKey.trim()}`;
    }
    return null;
  }

  /**
   * 按“用途”组装 ApiConfig（V1.6.1 三类模型独立配置的核心）。
   *
   * - chat   → 语言模型：settings.baseUrl / apiKey / model
   * - vision → 视觉模型：settings.visionApi，逐字段回落语言模型
   *
   * 逐字段回落是刻意设计：用户只想换视觉模型时只填模型名即可，地址与 Key 自动沿用语言模型；
   * 想彻底分开（DeepSeek 做语言 + 百炼做视觉）就把视觉的地址和 Key 也填上。旧配置全空 → 行为不变。
   *
   * 语音转写不走这里，而是 `voiceConfig()`——见该方法的注释（D4：与主模型配置分开读）。
   */
  private configFor(modality: 'chat' | 'vision' | 'diagram' | 'imagegen', modelOverride?: string): ApiConfig {
    const s = this.store.getSettings();
    /** 覆盖值非空则用覆盖值，否则回落 base */
    const pick = (base: string, override?: string): string => {
      const v = (override ?? '').trim();
      return v || base;
    };
    const model = (modelOverride ?? '').trim();

    /**
     * Valpha-fix8：文生图兜底也走独立的一套地址 / Key。
     *
     * 上一版这里是 `configFor('chat', model)`：地址与 Key 全用语言模型的。
     * 老师的语言模型是 DeepSeek 时，「图解图像模型」里填的 `gpt-image-1`
     * 会被发到 `api.deepseek.com/images/generations` —— 那个端点不存在，
     * 表现是长时间无响应直到超时（用户在 fix7 上遇到的正是这个）。
     * 现在与 vision / diagram 同一条口径：三段里留空的逐字段回落主模型。
     */
    if (modality === 'imagegen') {
      const ig = s.imageGen ?? { enabled: false, model: '', size: '1024x1024' };
      const explicitBase = (ig.baseUrl ?? '').trim();
      const baseUrl = explicitBase || (s.baseUrl ?? '').trim();
      const canShareKey = !explicitBase || sameOrigin(explicitBase, s.baseUrl);
      const apiKey = (ig.apiKey ?? '').trim() || (canShareKey ? (s.apiKey ?? '').trim() : '');
      if (!apiKey) {
        throw new Error(
          `图解图像模型的 API Key 未配置：你的出图接口地址（${hostOf(baseUrl)}）与主模型地址不同，` +
            '两家服务的 Key 不通用，请到「设置 → 模型与 API → 图解（图像生成）」单独填写。',
        );
      }
      return {
        baseUrl,
        apiKey,
        model: model || (ig.model ?? '').trim() || (s.model ?? '').trim(),
        temperature: s.temperature,
      };
    }

    if (modality === 'vision' || modality === 'diagram') {
      const EMPTY = { baseUrl: '', apiKey: '', model: '' };
      const d = modality === 'diagram' ? (s.diagramApi ?? EMPTY) : EMPTY;
      const v = s.visionApi ?? EMPTY;
      /**
       * fix4：图解模型有自己独立的一套地址 / Key / 模型，回落顺序
       * `diagramApi → visionApi → 主模型`，逐字段独立回落（不是整组三选一）。
       * 老用户三项全空 → 结果与 fix3 完全一致，升级不改行为。
       *
       * 沿用 V1.0.0-alpha 那条「跨提供商的 Key 不能互相顶替」的纪律：
       * 最终生效的地址与主模型不同源、且没有显式 Key 时直接抛可读错误，
       * 绝不把 DeepSeek 的 key 发到 SiliconFlow 换一个误导性的 401。
       */
      const explicitBase = (d.baseUrl ?? '').trim() || (v.baseUrl ?? '').trim();
      const baseUrl = explicitBase || (s.baseUrl ?? '').trim();
      const explicitKey = (d.apiKey ?? '').trim() || (v.apiKey ?? '').trim();
      const canShareKey = !explicitBase || sameOrigin(explicitBase, s.baseUrl);
      const apiKey = explicitKey || (canShareKey ? (s.apiKey ?? '').trim() : '');
      const label = modality === 'diagram' ? '图解模型' : '视觉模型';
      const entry = modality === 'diagram' ? '图解模型' : '视觉模型';
      if (!apiKey) {
        throw new Error(
          `${label}的 API Key 未配置：你的${label}接口地址（${hostOf(baseUrl)}）与主模型地址不同，` +
            `两家服务的 Key 不通用，请到「设置 → 模型与 API → ${entry}」单独填写。`,
        );
      }
      return {
        baseUrl,
        apiKey,
        model: model || (d.model ?? '').trim() || (v.model ?? '').trim() || pick(s.model),
        temperature: s.temperature,
      };
    }
    return {
      baseUrl: s.baseUrl,
      apiKey: s.apiKey,
      model: model || s.model,
      temperature: s.temperature,
    };
  }

  /**
   * 语音转写专用配置（v1.8.1 / D4：与主模型配置**分开读**）。
   *
   * 以 settings.voiceRecognition 的 baseUrl / apiKey / model 为准，不再由 configFor 与对话模型
   * 混在一起解析：转写是独立端点（/audio/transcriptions），把音频发到对话端点只会换来一个 404。
   * 单字段仍保留「留空则沿用语言模型」的兼容行为——设置面板「语音识别模型」那块的说明就是这么写的，
   * 旧用户升级后不必重新填一遍；但**地址两边都空**时明确判定为「未配置」并抛出可读错误，
   * 由渲染层弹「语音识别未配置」的 toast，而不是让用户看到一句莫名其妙的 404。
   */
  private voiceConfig(modelOverride?: string): ApiConfig {
    const s = this.store.getSettings();
    const vr = s.voiceRecognition ?? { enabled: false, baseUrl: '', apiKey: '', model: '' };
    const baseUrl = (vr.baseUrl ?? '').trim() || (s.baseUrl ?? '').trim();
    if (!baseUrl) {
      throw new Error('语音识别未配置：请在「设置 → 模型与 API → 语音识别」填写接口地址');
    }
    const model =
      (modelOverride ?? '').trim() || (vr.model ?? '').trim() || (s.model ?? '').trim() || 'whisper-1';
    /**
     * 与视觉模型同一条纪律：语音地址是别家时，不许拿主模型的 key 去顶。
     * （老师的语音地址常是 siliconflow、主模型是 deepseek —— 正是最容易踩这个坑的组合。）
     */
    const voiceBase = (vr.baseUrl ?? '').trim();
    const canShareKey = !voiceBase || sameOrigin(voiceBase, s.baseUrl);
    const apiKey = (vr.apiKey ?? '').trim() || (canShareKey ? (s.apiKey ?? '').trim() : '');
    if (!apiKey) {
      throw new Error(
        `语音识别的 API Key 未配置：你的语音接口地址（${hostOf(baseUrl)}）与主模型地址不同，` +
          '两家服务的 Key 不通用，请到「设置 → 模型与 API → 语音识别」单独填写。',
      );
    }
    return { baseUrl, apiKey, model, temperature: s.temperature };
  }

  /**
   * 非流式文本/视觉补全（V1.5 图解文字、题目检测用；V1.6 视频识别复用）：
   * POST /chat/completions（非流式），返回首个 choice 的 message.content；失败 throw 中文可读错误。
   * 走「视觉模型」配置（V1.6.1）：未单独配置视觉模型时自动回落语言模型，调用方无需关心。
   * @param timeoutMs 超时时间（默认 30s；视觉理解画面较大，视频识别可放宽到 45s）
   * @param modality fix4：默认 'vision'（旧调用全部不变）；图解链路显式传 'diagram'，
   *                 才会读老师单独配的 diagramApi 地址/Key/模型。
   */
  async complete(
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string | ContentPart[] }>,
    model?: string,
    timeoutMs = 30_000,
    modality: 'vision' | 'diagram' = 'vision',
  ): Promise<string> {
    const cfg = this.configFor(modality, model);
    const controller = new AbortController();
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30_000;
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await net.fetch(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: this.requestHeaders(cfg),
        body: JSON.stringify({ model: cfg.model, messages, stream: false }),
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) {
        throw new Error(`API Key 无效或没有该模型的权限（${hostOf(cfg.baseUrl)} / ${cfg.model}）`);
      }
      if (!response.ok) {
        // Valpha-fix8：带上「哪家的哪个模型」。只报一个 404/400，老师无法判断
        // 是自己填错模型名，还是拿了一个不存在的地址（这两种失败长得一模一样）。
        let detail = '';
        try {
          detail = (await response.text()).replace(/\s+/g, ' ').slice(0, 200);
        } catch {
          /* 读不到就算了 */
        }
        throw new Error(
          `接口返回错误：${response.status}（${hostOf(cfg.baseUrl)} / ${cfg.model}）${detail ? ` —— ${detail}` : ''}`,
        );
      }
      const json = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = json.choices?.[0]?.message?.content?.trim();
      if (!text) throw new Error('模型未返回内容');
      return text;
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        throw new Error(
          `请求超时：等了 ${Math.round(timeout / 1000)} 秒没有返回（${hostOf(cfg.baseUrl)} / ${cfg.model}）。` +
            '视觉模型读整屏截图通常要 20–60 秒；若每次都到这里，请确认这个模型支持图像输入。',
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 语音转写（V1.5；v1.8.1 / D4 改走独立语音配置）：POST /audio/transcriptions，
   * OpenAI 兼容 multipart（file + model）。audioDataUrl 为 data URL（data:audio/xxx;base64,...），
   * 手工构造 multipart 避免依赖 FormData 语义。
   * 配置来自 voiceConfig()（settings.voiceRecognition 的 baseUrl / apiKey / model），
   * 与主模型配置分开读；`model` 一律透传到 multipart 的 model 字段，服务端据此选转写模型。
   * 未配置地址时抛出「语音识别未配置：…」，由渲染层翻译成明确 toast。
   */
  async transcribe(audioDataUrl: string, model?: string): Promise<{ text: string }> {
    const cfg = this.voiceConfig(model);
    const { mime, data } = this.parseDataUrl(audioDataUrl);
    const fileName = `audio.${this.extensionFromMime(mime)}`;
    const { body, contentType } = this.buildMultipart(
      `----aibar${Date.now()}${Math.random().toString(36).slice(2)}`,
      [
        { name: 'model', value: cfg.model },
        { name: 'file', filename: fileName, contentType: mime, data },
      ],
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const headers: Record<string, string> = { 'Content-Type': contentType };
      const auth = this.authHeader(cfg);
      if (auth) headers.Authorization = auth;
      const response = await net.fetch(`${cfg.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) {
        throw new Error('语音识别失败：API Key 无效或缺失');
      }
      if (!response.ok) {
        throw new Error(`语音识别失败：接口返回错误 ${response.status}`);
      }
      const json = (await response.json()) as { text?: unknown };
      if (typeof json.text !== 'string') throw new Error('语音识别失败：返回内容无法解析');
      return { text: json.text };
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw new Error('语音识别失败：请求超时');
      const message = err instanceof Error ? err.message : String(err ?? '');
      // 已经是我们自己抛的可读错误（鉴权 / 接口错误 / 返回解析 / 未配置），原样上抛
      if (message.startsWith('语音识别')) throw err;
      if (/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_INTERNET|ERR_NETWORK|Failed to fetch/i.test(message)) {
        throw new Error('语音识别失败：网络或接口地址不可达');
      }
      throw new Error(`语音识别失败：${message || '请求未完成'}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 图像生成（V1.5）：POST /images/generations，解析 b64_json 或 url。
   * 返回 { buffer } 或 { url }（供调用方落盘），失败 throw 中文可读错误。
   *
   * Valpha-fix8 三处修正：
   * 1. 走 `configFor('imagegen')`（独立地址 / Key），不再拿语言模型的配置去调出图端点；
   * 2. 超时 60s → 180s。gpt-image-1 / qwen-image 这类模型单张常要 40–120s，
   *    60s 会在「其实正在出图」的时候把请求掐掉，老师只看到一句「请求超时」；
   * 3. 失败信息带上「哪家的哪个模型」，否则老师完全无法判断是自己填错了还是服务商不支持。
   */
  async generateImage(
    prompt: string,
    model: string,
    size: string,
  ): Promise<{ buffer?: Buffer; url?: string }> {
    const cfg = this.configFor('imagegen', model);
    const where = `${hostOf(cfg.baseUrl)} / ${cfg.model || '(未填模型)'}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180_000);
    try {
      const response = await net.fetch(`${cfg.baseUrl.replace(/\/$/, '')}/images/generations`, {
        method: 'POST',
        headers: this.requestHeaders(cfg),
        body: JSON.stringify({ model: cfg.model, prompt, size: size || undefined, n: 1 }),
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) {
        throw new Error(`图像生成失败：API Key 无效或没有该模型的权限（${where}）`);
      }
      if (!response.ok) {
        // 服务商的错误体里通常写着「model not found」/「unsupported size」，只报状态码等于没报
        let detail = '';
        try {
          const text = await response.text();
          detail = text.replace(/\s+/g, ' ').slice(0, 240);
        } catch {
          /* 读不到就只报状态码 */
        }
        throw new Error(
          `图像生成失败：接口返回错误 ${response.status}（${where}）${detail ? ` —— ${detail}` : ''}`,
        );
      }
      const json = (await response.json()) as {
        data?: Array<{ b64_json?: unknown; url?: unknown }>;
      };
      const first = json.data?.[0];
      if (first && typeof first.b64_json === 'string' && first.b64_json) {
        return { buffer: Buffer.from(first.b64_json, 'base64') };
      }
      if (first && typeof first.url === 'string' && first.url) {
        return { url: first.url };
      }
      throw new Error(`图像生成失败：返回格式无法解析（${where}）`);
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        throw new Error(
          `图像生成失败：等了 180 秒没有返回（${where}）。出图模型通常要 40–120 秒；` +
            '若每次都到这里，多半是该服务商不支持这个模型名，请到「设置 → 模型与 API → 图解（图像生成）」点「测试连接」与「获取模型列表」核对。',
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /** data URL → { mime, Buffer } */
  private parseDataUrl(dataUrl: string): { mime: string; data: Buffer } {
    const m = /^data:([^;,]+)?(;base64)?,/.exec(dataUrl);
    if (!m) throw new Error('语音识别失败：音频数据格式无效');
    const mime = m[1] || 'audio/webm';
    const base64 = dataUrl.slice(m[0].length);
    return { mime, data: Buffer.from(base64, 'base64') };
  }

  /** 由 mime 推断扩展名（OpenAI 转写文件名用） */
  private extensionFromMime(mime: string): string {
    const map: Record<string, string> = {
      'audio/webm': 'webm',
      'audio/mp4': 'mp4',
      'audio/m4a': 'm4a',
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/wav': 'wav',
      'audio/ogg': 'ogg',
      'audio/flac': 'flac',
    };
    return map[mime] ?? 'webm';
  }

  /** 手工构造 multipart/form-data 请求体（file 字段支持二进制） */
  private buildMultipart(
    boundary: string,
    fields: Array<
      | { name: string; value: string }
      | { name: string; filename: string; contentType: string; data: Buffer }
    >,
  ): { body: ArrayBuffer; contentType: string } {
    const chunks: Buffer[] = [];
    for (const field of fields) {
      chunks.push(Buffer.from(`--${boundary}\r\n`));
      if ('value' in field) {
        chunks.push(
          Buffer.from(`Content-Disposition: form-data; name="${field.name}"\r\n\r\n`),
          Buffer.from(`${field.value}\r\n`),
        );
      } else {
        chunks.push(
          Buffer.from(
            `Content-Disposition: form-data; name="${field.name}"; filename="${field.filename}"\r\n`,
          ),
          Buffer.from(`Content-Type: ${field.contentType}\r\n\r\n`),
          field.data,
          Buffer.from('\r\n'),
        );
      }
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`));
    const merged = Buffer.concat(chunks);
    const body = new ArrayBuffer(merged.byteLength);
    new Uint8Array(body).set(merged);
    return {
      body,
      contentType: `multipart/form-data; boundary=${boundary}`,
    };
  }

  /** 发起流式请求，并按 requestId 将增量、完成或错误事件回传给调用窗口。 */
  async chat(cfg: ApiConfig, req: ChatRequest, requestId: string, wc: WebContents): Promise<void> {
    this.controllers.get(requestId)?.abort();
    const controller = new AbortController();
    this.controllers.set(requestId, controller);
    try {
      const settings = this.store.getSettings();
      // 自定义提示词模板库优先：选中模板的文本覆盖单字段 customSystemPrompt
      const tpl = settings.activeTemplateId
        ? settings.promptTemplates.find((t) => t.id === settings.activeTemplateId)
        : null;
      const customSystemPrompt = (tpl?.text || settings.customSystemPrompt || '').trim();
      const systemPrompt = buildSystemPrompt({
        surface: req.surface,
        customSystemPrompt,
      });
      const response = await net.fetch(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: this.requestHeaders(cfg),
        body: JSON.stringify({
          model: cfg.model,
          messages: [{ role: 'system', content: systemPrompt }, ...req.messages],
          stream: true,
          temperature: cfg.temperature ?? 0.7,
        }),
        signal: controller.signal,
      });

      if (response.status === 401 || response.status === 403) {
        this.sendError(wc, requestId, 'auth', 'API Key 无效或缺失');
        return;
      }
      if (!response.ok) {
        /**
         * V1.0.0-alpha 审查查出：除 401/403 外一律「接口返回错误：${status}」——
         * 老师在输入坞里看到的是一串数字，看不出「该等一会」还是「该改地址」。
         * 按 testConnection 已有的分类口径给出可行动的话。
         */
        const status = response.status;
        if (status === 429) {
          this.sendError(wc, requestId, 'unknown', '请求过于频繁（429），请稍等一分钟再试');
        } else if (status === 404) {
          // 错误码枚举（AiStreamErrorCode）只有 network/auth/abort/unknown 四种，
          // 不为这一条去改共享契约：文案本身已经说清了该怎么办。
          this.sendError(
            wc,
            requestId,
            'unknown',
            '接口地址不对（404）。请检查「接口地址」是否漏了 /v1，或该服务是否提供 OpenAI 兼容的 /chat/completions',
          );
        } else if (status >= 500) {
          this.sendError(wc, requestId, 'network', `服务端出错（${status}），请稍后重试`);
        } else {
          this.sendError(wc, requestId, 'unknown', `接口返回错误（${status}）`);
        }
        return;
      }
      if (!response.body) {
        this.sendError(wc, requestId, 'unknown', '接口未返回内容');
        return;
      }

      await this.readStream(response.body, requestId, wc);
      if (!wc.isDestroyed()) wc.send(IPC.AI_DONE, { requestId });
    } catch (error) {
      if (controller.signal.aborted || (error as Error).name === 'AbortError') {
        this.sendError(wc, requestId, 'abort', '已取消');
      } else {
        this.sendError(wc, requestId, 'network', '网络连接失败，请检查网络或接口地址');
      }
    } finally {
      if (this.controllers.get(requestId) === controller) this.controllers.delete(requestId);
    }
  }

  /** 中断指定请求；不存在的请求视为已完成，直接忽略。 */
  abort(requestId: string): void {
    this.controllers.get(requestId)?.abort();
  }

  private async readStream(body: ReadableStream<Uint8Array>, requestId: string, wc: WebContents): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finished = false;
    /**
     * V1.0.0-alpha 审查查出的**阻塞缺陷**：这条链原先**没有任何超时** ——
     * `net.fetch` 没有 timeout，`reader.read()` 也能无限等待。
     * （同文件的 testConnection 有 10s、complete 30s、transcribe 30s、generateImage 60s，
     *   唯独 chat 裸奔 —— 最常用的那条路反而没有护栏。）
     *
     * 后果：服务端接受连接后不再吐字节（网关 hang / 弱网挂起 / 代理半开）时，
     * 渲染层永远停在「思考中」；而 `session-store` 的 `if (streamingId) return`
     * 会让该窗口**此后所有发送静默失效** —— 老师只能重启应用。
     * 这是「模型调不通」里最伤信任的一类：看起来像软件死了。
     *
     * 现在加**空闲超时**（不是总时长）：只要还在持续收到数据就一直等，
     * 连续 30s 一个字节都没有才判定超时。长回答不会被误杀。
     */
    const IDLE_TIMEOUT_MS = 30_000;
    let idleTimer: NodeJS.Timeout | null = null;
    let timedOut = false;
    const armIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = true;
        // 取消底层流：不 cancel 的话 reader.read() 会一直挂着，函数永远不返回
        void reader.cancel().catch(() => undefined);
      }, IDLE_TIMEOUT_MS);
    };
    const clearIdle = (): void => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    let sawAnyContent = false;
    const consumeLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') {
        finished = true;
        return;
      }
      try {
        const json = JSON.parse(data) as OpenAiChunk & { error?: { message?: string } };
        /**
         * 流中途返回的错误对象：原实现被 catch 吞掉，于是「模型说不了话」表现为
         * 一个空白气泡（无字、无错、无重试）。这里如实回报。
         */
        if (json.error) {
          this.sendError(wc, requestId, 'unknown', `模型返回错误：${json.error.message ?? '未知原因'}`);
          finished = true;
          return;
        }
        const text = json.choices?.[0]?.delta?.content ?? '';
        if (text) {
          sawAnyContent = true;
          if (!wc.isDestroyed()) wc.send(IPC.AI_CHUNK, { requestId, text });
        }
      } catch {
        // 忽略心跳、注释或不完整的非 JSON 数据行。
      }
    };

    armIdle();
    try {
      while (!finished) {
        const { done, value } = await reader.read();
        if (done) break;
        if (timedOut) break;
        armIdle();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          consumeLine(line);
          if (finished) break;
        }
      }
    } finally {
      clearIdle();
    }
    if (timedOut) {
      this.sendError(wc, requestId, 'network', 'AI 响应超时（30 秒没有收到数据），请重试');
      return;
    }
    buffer += decoder.decode();
    if (!finished && buffer.trim()) consumeLine(buffer);
    /**
     * 收到了 200 但一个可识别的内容都没有：多半是接口地址不是 OpenAI 兼容端点
     * （公司代理登录页 / 网关 HTML 错误页）。原实现会走到 AI_DONE + 空内容 →
     * 界面渲染一个空白气泡。这里改发一条能行动的错误。
     */
    if (!finished && !sawAnyContent && !wc.isDestroyed()) {
      this.sendError(
        wc,
        requestId,
        'unknown',
        '接口没有返回可识别的内容。请检查「接口地址」是否为 OpenAI 兼容端点（通常以 /v1 结尾）。',
      );
    }
  }

  private sendError(
    wc: WebContents,
    requestId: string,
    code: AiStreamErrorCode,
    message: string,
  ): void {
    if (!wc.isDestroyed()) wc.send(IPC.AI_ERROR, { requestId, code, message });
  }
}

/**
 * 两个地址是否「同源」（协议 + 主机 + 端口一致）。
 *
 * 用途：判断某个分组能不能沿用主模型的 API Key。
 * 不同提供商的 key 完全不通用 —— 拿 DeepSeek 的 key 去请求 SiliconFlow 只会得到 401，
 * 而那个 401 会被界面显示成「API Key 无效或缺失」，让老师以为是自己的 key 填错了。
 */
function sameOrigin(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.origin === ub.origin;
  } catch {
    // 地址解析不出来时，退化成「字符串相等」判断（更保守：不轻易认为可以共用）
    return a.trim() === b.trim();
  }
}

/** 取地址里的主机名用于错误提示（解析失败时原样返回，提示里总比没有强） */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}
