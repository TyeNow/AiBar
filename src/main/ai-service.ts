/**
 * 主进程 AI 服务：通过 Electron net.fetch 调用 OpenAI 兼容接口，避免渲染进程 CORS 限制。
 * 连接测试与流式对话均独立捕获异常，单路失败不会影响主进程。
 */
import { net, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import {
  IPC,
  type AiStreamErrorCode,
  type ApiConfig,
  type ApiTestResult,
  type ChatRequest,
  type CloudAccountInfo,
  type CloudLoginResult,
  type CloudReportPayload,
  type CloudRuntimeConfig,
  type CloudKnowledgeItem,
  type CloudKnowledgeList,
  type CloudSceneItem,
  type UpdateManifest,
  type CloudSceneList,
  type CloudSyncResult,
  type CloudUsage,
  type ContentPart,
  type ModelInfo,
  type Settings,
} from '../shared/types';
import { buildSystemPrompt } from '../renderer/ai/prompts';
import { sameOrigin as sharedSameOrigin } from '../shared/providers';
import type { StoreService } from './store';
import type { FailureReportInput } from './failure-codes';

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
    externalSignal?: AbortSignal,
  ): Promise<string> {
    const cfg = this.configFor(modality, model);
    const controller = new AbortController();
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30_000;
    const timer = setTimeout(() => controller.abort(), timeout);
    // fix16：老师叉掉题解时，外部取消信号联动到本次 fetch，请求被真正中止
    const abortFromOutside = (): void => controller.abort();
    externalSignal?.addEventListener('abort', abortFromOutside, { once: true });
    if (externalSignal?.aborted) controller.abort();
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
      // 外部取消不能伪装成「请求超时」——那会让老师以为模型又慢了
      if (externalSignal?.aborted) throw new Error('已取消');
      if ((err as Error).name === 'AbortError') {
        throw new Error(
          `请求超时：等了 ${Math.round(timeout / 1000)} 秒没有返回（${hostOf(cfg.baseUrl)} / ${cfg.model}）。` +
            '视觉模型读整屏截图通常要 20–60 秒；若每次都到这里，请确认这个模型支持图像输入。',
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', abortFromOutside);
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

  // ===== Vbeta 云端（账号密码登录 + 网页后台只读配置） =====
  // 旧 Gitee 设备流 / BYOK / 模型下拉已全部移除。令牌只存在主进程 settings，
  // 渲染层拿到的是脱敏后的登录态 + 后台下发的只读 config，永远接触不到 API Key。

  /** 网关地址（统一去掉尾斜杠） */
  private cloudBaseUrl(): string {
    const s = this.store.getSettings();
    return (s.cloud?.baseUrl || 'https://aibar.ty2c.com').replace(/\/+$/, '');
  }

  /** 当前登录态 + 后台下发配置（不向渲染层暴露令牌） */
  async cloudStatus(): Promise<CloudAccountInfo> {
    const c = this.store.getSettings().cloud;
    return {
      loggedIn: Boolean(c?.token?.trim()),
      loginName: c?.loginName ?? '',
      displayName: c?.displayName ?? '',
      role: c?.role ?? '',
      config: c?.config ?? null,
    };
  }

  /**
   * 注册并登录：账号 + 密码（+ 可选姓名）直接在云端开一个独立空间。
   * 注册成功后服务端立刻签发令牌，这里顺手把配置拉下来，用户不用再登录一次。
   */
  async cloudRegister(args: {
    username: string;
    password: string;
    displayName?: string;
  }): Promise<CloudLoginResult> {
    const username = String(args?.username ?? '').trim();
    const password = String(args?.password ?? '');
    const displayName = String(args?.displayName ?? '').trim();
    if (!username || !password) return { ok: false, message: '请填写账号和密码' };
    if (password.length < 8) return { ok: false, message: '密码至少 8 位，且要同时包含字母和数字' };
    const baseUrl = this.cloudBaseUrl();
    try {
      const { token, user } = await cloudPostAuth(baseUrl, '/api/auth/register', username, password, displayName);
      let config: CloudRuntimeConfig | null = null;
      try {
        config = await cloudFetchConfig(baseUrl, token);
      } catch {
        /* 首登时还没有模型，配置拉不到不影响继续配置 */
      }
      await this.store.updateSettings({
        cloud: {
          enabled: true,
          baseUrl,
          token,
          loginName: user?.loginName ?? username,
          displayName: user?.displayName ?? displayName ?? username,
          role: user?.role ?? '',
          config,
        },
      });
      return {
        ok: true,
        message: '注册成功',
        user: user
          ? {
              id: user.id,
              tenantId: user.tenantId,
              loginName: user.loginName,
              displayName: user.displayName,
              role: user.role,
            }
          : undefined,
      };
    } catch (err) {
      return { ok: false, message: errMessage(err) };
    }
  }

  /** 账号密码登录 → 存令牌 → 立刻拉一次后台配置。身份源由服务端决定（本地 / Halo）。 */
  async cloudLogin(args: { username: string; password: string }): Promise<CloudLoginResult> {
    const username = String(args?.username ?? '').trim();
    const password = String(args?.password ?? '');
    if (!username || !password) return { ok: false, message: '请输入账号和密码' };
    const baseUrl = this.cloudBaseUrl();
    try {
      const { token, user } = await cloudPostAuth(baseUrl, '/api/auth/login', username, password);
      let config: CloudRuntimeConfig | null = null;
      try {
        config = await cloudFetchConfig(baseUrl, token);
      } catch (err) {
        // 配置拉取失败不阻断登录：UI 会提示「点刷新重试」，生成时也会再拉一次
        console.warn('[cloud] 登录后拉取配置失败（可稍后刷新）', errMessage(err));
      }
      // 显式列出全部字段，绝不把旧配置里的 model / byok 带进新结构
      await this.store.updateSettings({
        cloud: {
          enabled: true,
          baseUrl,
          token,
          loginName: user?.loginName ?? username,
          displayName: user?.displayName ?? username,
          role: user?.role ?? '',
          config,
        },
      });
      return {
        ok: true,
        message: '登录成功',
        user: user
          ? {
              id: user.id,
              tenantId: user.tenantId,
              loginName: user.loginName,
              displayName: user.displayName,
              role: user.role,
            }
          : undefined,
      };
    } catch (err) {
      return { ok: false, message: errMessage(err) };
    }
  }

  /** 退出云端：清令牌、清登录态、清缓存的后台配置（不影响本地直连上游的设置）。 */
  async cloudLogout(): Promise<void> {
    const baseUrl = this.cloudBaseUrl();
    const token = this.store.getSettings().cloud?.token ?? '';
    if (token.trim()) {
      void cloudPostLogout(baseUrl, token).catch(() => undefined);
    }
    await this.store.updateSettings({
      cloud: {
        enabled: false,
        baseUrl,
        token: '',
        loginName: '',
        displayName: '',
        role: '',
        config: null,
      },
    });
  }

  /**
   * 重新拉取网页后台下发的只读配置（管理员改了模型 / 学科策略后点「刷新」）。
   * 401 说明令牌失效，自动清掉登录态让 UI 回到「请登录」，而不是一直报云错误。
   */
  async cloudConfig(): Promise<CloudRuntimeConfig | null> {
    const c = this.store.getSettings().cloud;
    const token = c?.token?.trim() ?? '';
    if (!token) return null;
    const baseUrl = this.cloudBaseUrl();
    try {
      const config = await cloudFetchConfig(baseUrl, token);
      await this.store.updateSettings({
        cloud: {
          enabled: c.enabled,
          baseUrl,
          token,
          loginName: c.loginName,
          displayName: c.displayName,
          role: c.role,
          config,
        },
      });
      return config;
    } catch (err) {
      if (/登录已失效|401/.test(errMessage(err))) await this.cloudLogout();
      throw err;
    }
  }

  /**
   * fix19：用量快照（只读）。
   *
   * 平台不给用户设额度，这里只拉「用了多少 token、折多少钱」给设置页显示，
   * 不做任何拦截、不缓存、不写进设置与备份。令牌只在主进程，渲染层拿到的是数字。
   */
  async cloudUsage(): Promise<CloudUsage | null> {
    const token = this.store.getSettings().cloud?.token?.trim() ?? '';
    if (!token) return null;
    const baseUrl = this.cloudBaseUrl();
    const usage = await cloudFetchUsage(baseUrl, token);
    /**
     * fix20：一次 IPC 把「密钥健康度 / 最新版本 / 缓存命中」一起带回来。
     * cache 已在 /api/me/usage 里（usageDashboard 聚合），另两项是可选附加，
     * 读不到就留空，看板照常显示。
     */
    const [health, update] = await Promise.all([
      cloudFetchOptional<{ ok: boolean; items: NonNullable<CloudUsage['keyHealth']> }>(
        baseUrl, token, '/api/me/key-health',
      ),
      cloudFetchOptional<{ ok: boolean; latest?: UpdateManifest }>(
        baseUrl, token, '/api/update/check',
      ),
    ]);
    usage.keyHealth = health?.items ?? [];
    usage.latestVersion = update?.latest?.version ?? null;
    /**
     * fix21 / D：把**完整清单**带回来（含下载地址与 sha256）。
     * 渲染层只用来显示「有没有新版 / 多大 / 什么时候发的」，
     * 真正的下载与校验都在主进程做（渲染层不该拿到可执行文件的下载入口）。
     */
    usage.latest = update?.latest ?? null;
    return usage;
  }

  /**
   * fix20 / G：跨设备同步。
   * push 由**主进程**组装载荷（渲染层不许塞任意对象），先删掉整块 cloud（含令牌），
   * 服务端还会递归剔除 apiKey / token / password 等字段，双保险。
   * pull 只把白名单里的偏好字段写回本地，绝不覆盖密钥与登录态。
   */
  async cloudSync(action: 'push' | 'pull', _payload?: unknown): Promise<CloudSyncResult> {
    const token = this.store.getSettings().cloud?.token?.trim() ?? '';
    if (!token) return { ok: false, revision: 0, updatedAt: null, message: '请先登录云端账号' };
    const baseUrl = this.cloudBaseUrl();
    try {
      if (action === 'push') {
        const snapshot = JSON.parse(JSON.stringify(this.store.getSettings())) as Record<string, unknown>;
        delete snapshot.cloud;   // 令牌与后台配置绝不上云
        delete snapshot.version;
        const res = await cloudPostJson<{ ok: boolean; revision: number; updatedAt: string | null }>(
          baseUrl, token, '/api/me/sync', 'PUT',
          { payload: { app: 'aibar-desktop', schema: 1, settings: snapshot } },
        );
        return { ok: true, revision: Number(res.revision || 1), updatedAt: res.updatedAt ?? null };
      }
      const res = await cloudFetchOptional<{
        ok: boolean; revision: number; updatedAt: string | null;
        payload?: { settings?: Record<string, unknown> } | null;
      }>(baseUrl, token, '/api/me/sync');
      if (!res?.ok || !res.revision) {
        return { ok: false, revision: 0, updatedAt: null, message: '云端还没有同步过设置' };
      }
      const remote = res.payload?.settings ?? {};
      // 只恢复「偏好」类字段；密钥、登录态、课表状态一律不碰
      const KEYS = [
        'theme', 'palette', 'pageTheme', 'contrast', 'ballAlwaysVisible',
        'dockToLine', 'dockAutoHide', 'shortcuts', 'translateTargetLang',
        'polishStyle', 'labDefaultExperiment', 'labAutoAi', 'liveShowInTaskbar',
      ] as const;
      const patch: Record<string, unknown> = {};
      for (const k of KEYS) if (k in remote) patch[k] = remote[k];
      if (Object.keys(patch).length > 0) {
        await this.store.updateSettings(patch as Partial<Settings>);
      }
      return {
        ok: true,
        revision: Number(res.revision),
        updatedAt: res.updatedAt ?? null,
        payload: patch,
        message: `已恢复 ${Object.keys(patch).length} 项偏好`,
      };
    } catch (err) {
      return {
        ok: false, revision: 0, updatedAt: null,
        message: err instanceof Error ? err.message : String(err ?? '同步失败'),
      };
    }
  }

  /**
   * fix20 / B：云端场景库列表（只读）。
   *
   * 一次拉「我的 + 共享」两段，返回的是**摘要**（标题 / 学科 / 一句话简介 / 标签），
   * 不含场景正文 —— 正文只在老师点「载入」时按 id 单取，避免一次把几百个场景灌进渲染层。
   */
  async cloudScenes(): Promise<CloudSceneList> {
    const token = this.store.getSettings().cloud?.token?.trim() ?? '';
    if (!token) return { ok: false, items: [], message: '请先登录云端账号' };
    const baseUrl = this.cloudBaseUrl();
    const [mine, shared] = await Promise.all([
      cloudFetchOptional<{ ok: boolean; items?: CloudSceneItem[] }>(
        baseUrl, token, '/api/scenes?scope=mine',
      ),
      cloudFetchOptional<{ ok: boolean; items?: CloudSceneItem[] }>(
        baseUrl, token, '/api/scenes?scope=shared',
      ),
    ]);
    const items = [...(mine?.items ?? []), ...(shared?.items ?? [])];
    // 同一个场景既在「我的」又在「共享」里时只保留一条（以 mine 为准）
    const seen = new Set<number>();
    const merged = items.filter((s) => {
      if (seen.has(s.id)) return false;
      seen.add(s.id);
      return true;
    });
    return { ok: true, items: merged };
  }

  /**
   * fix21 / 校本知识库：拉我的资料列表（只读摘要 + 统计）。
   *
   * 桌面端只用来**确认资料在位**（老师需要知道「我传的东西系统真的收到了」）；
   * 上传与编辑在网页后台做，那边有完整的编辑体验。
   * 资料正文不在这里返回 —— 它只在生成那一刻被召回进提示词。
   */
  async cloudKnowledge(): Promise<CloudKnowledgeList> {
    const token = this.store.getSettings().cloud?.token?.trim() ?? '';
    if (!token) return { ok: false, items: [], message: '请先登录云端账号' };
    const baseUrl = this.cloudBaseUrl();
    const [list, stats] = await Promise.all([
      cloudFetchOptional<{ ok: boolean; items?: CloudKnowledgeItem[] }>(
        baseUrl, token, '/api/knowledge?scope=mine',
      ),
      cloudFetchOptional<{ ok: boolean; stats?: CloudKnowledgeList['stats'] }>(
        baseUrl, token, '/api/knowledge/stats',
      ),
    ]);
    return { ok: true, items: list?.items ?? [], stats: stats?.stats };
  }

  /**
   * fix20 / B：按 id 取一个场景的正文（objects / motion / readouts）。
   * 只有主进程能拿到，返回后由 ipc 层校验并组装 LabSession。
   */
  async cloudSceneBody(id: number): Promise<unknown | null> {
    const token = this.store.getSettings().cloud?.token?.trim() ?? '';
    if (!token || !Number.isFinite(id) || id <= 0) return null;
    const res = await cloudFetchOptional<{
      ok: boolean;
      item?: { scene?: unknown } | null;
    }>(this.cloudBaseUrl(), token, `/api/scenes/${id}`);
    return res?.item?.scene ?? null;
  }

  /**
   * fix20 / E：选通的轻量遥测。
   * 默认关闭；只有老师明确开启才发，且只发结构化数字指标。
   * 服务端会用白名单再过滤一次，题目原文、Key、密码都进不来。
   */
  async cloudReport(payload: CloudReportPayload): Promise<{ ok: boolean }> {
    const s = this.store.getSettings();
    const token = s.cloud?.token?.trim() ?? '';
    if (!token || s.telemetryOptIn !== true) return { ok: false };
    try {
      await cloudPostJson(this.cloudBaseUrl(), token, '/api/telemetry', 'POST', {
        kind: payload?.kind || 'diagnostics',
        appVersion: String((s as { version?: string }).version || 'Vbeta'),
        platform: process.platform,
        metrics: { ...telemetryCounters, ...(payload?.metrics ?? {}) },
      });
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /**
   * fix24：匿名结构化失败 / 崩溃报告。
   *
   * 复用「匿名用户信息收集」这一个开关（默认关），不新增第二个隐私开关，
   * 免得老师在两个地方看到互相矛盾的口径。只发枚举与数字：
   * 错误原因、题目原文、截图、堆栈、路径、Key 一个字都不出本机，服务端还有白名单二次过滤。
   * 上报失败静默吞掉——诊断功能绝不能反过来影响上课。
   */
  async cloudFailureReport(input: FailureReportInput): Promise<void> {
    const s = this.store.getSettings();
    if (s.telemetryOptIn !== true) return;
    const token = s.cloud?.token?.trim() ?? '';
    if (!token) return;
    try {
      await cloudPostJson(this.cloudBaseUrl(), token, '/api/failures', 'POST', {
        kind: input.kind,
        stage: input.stage,
        errorCode: input.errorCode,
        gapCodes: Array.isArray(input.gapCodes) ? input.gapCodes.slice(0, 6) : [],
        appVersion: String((s as { version?: string }).version || 'Vbeta'),
        platform: process.platform,
        subject: String(input.subject ?? '').slice(0, 32),
        elapsedMs: Math.min(600_000, Math.max(0, Math.round(input.elapsedMs ?? 0))),
        attempt: Math.min(10, Math.max(0, Math.round(input.attempt ?? 0))),
      });
    } catch {
      /* 上报失败不影响任何功能 */
    }
  }

  /**
   * fix23 / 社区优先 —— **桌面端唯一允许的自动引用通道**。
   *
   * 【fix25 老师定下的硬规则】引用共享/社区内容必须是「同一道题 100% 精确命中」：
   *   · 只按 questionKey（截图 dHash 稳定题目键）+ 学科算出的指纹做**等值查询**；
   *   · 没有相似度、没有关键词、没有「同学科找一份相近的」、没有失败后兜底替换；
   *   · 题目的数值 / 条件 / 设问可以完全不一样，绝不能 50% 匹配就把别人的实验顶替过来。
   * 命中就直接返回场景，**完全不调用上游模型**（0 token、0 等待）——
   * 这既解决「生成实验非常慢」，也直接省掉重复烧钱。
   * 查社区失败/超时一律降级为「未命中」，绝不阻断正常生成。
   * 只有老师开了 communityFirst（默认开）才会走到这里。
   *
   * 官方预设的高中实验不在这里：它们没有题目截图、拿不到题目键，属于
   * 「共享库里供老师主动浏览 / 手动载入」的资源，永不参与按题自动替换。
   */
  private async communityLookup(questionKey: string, subject?: string): Promise<unknown | null> {
    const token = this.store.getSettings().cloud?.token?.trim() ?? '';
    if (!token || !questionKey) return null;
    try {
      const r = await cloudPostJson<{ ok?: boolean; hit?: boolean; exactMatch?: boolean; scene?: unknown }>(
        // Vbeta-fix6：社区查询最多等 0.8 秒（原 3 秒）。命中能省掉整次模型调用，
        // 但线上绝大多数请求是**未命中**，那 3 秒是每次点球都要付的固定损耗；
        // 桌面端现在另有同题秒回缓存（见 ipc.ts），精确命中由它兜住。
        // 未命中或超时一律当没命中，直接走正常模型链路，不影响结果正确性。
        this.cloudBaseUrl(), token, '/api/community/lookup', 'POST', { questionKey, subject }, 800,
      );
      // 只认服务端明确标注的「精确等值命中」，缺这个标记一律当未命中，防止将来有人
      // 悄悄把接口改成模糊匹配、把不相干的实验推给老师。
      return r?.hit && r?.exactMatch === true && r.scene ? r.scene : null;
    } catch {
      return null;
    }
  }

  /** fix23：上报一份合格场景到社区。只有老师明确「同意上传题目样本」才调用。 */
  private async communityPublish(args: {
    questionKey: string;
    subject?: string;
    scene: unknown;
    excerpt?: string;
  }): Promise<void> {
    const s = this.store.getSettings();
    const token = s.cloud?.token?.trim() ?? '';
    if (!token || s.shareQuestionSamples !== true) return;
    try {
      await cloudPostJson(
        this.cloudBaseUrl(), token, '/api/community/samples', 'POST',
        {
          questionKey: args.questionKey,
          subject: args.subject,
          scene: args.scene,
          excerpt: args.excerpt || '',
          anonymousId: this.anonymousId(),
        },
      );
    } catch {
      // 上报失败绝不拖累本次生成
    }
  }

  /**
   * fix23：匿名 ID。**与账号无关**：只在本地随机生成一次并存进设置，
   * 上传时用它作贡献者标识；撤回也只凭它，不需要交出任何身份信息。
   */
  private anonymousId(): string {
    const s = this.store.getSettings() as { anonymousId?: string };
    if (typeof s.anonymousId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(s.anonymousId)) {
      return s.anonymousId;
    }
    void this.store.updateSettings({ anonymousId: `a-${randomUUID().replace(/-/g, '').slice(0, 24)}` })
      .catch(() => undefined);
    return '';
  }

  /** fix23：撤回自己上传过的所有社区样本（凭本地匿名 ID，不需要账号）。 */
  async communityWithdraw(): Promise<number> {
    const token = this.store.getSettings().cloud?.token?.trim() ?? '';
    const id = this.anonymousId();
    if (!token || !id) return 0;
    try {
      const r = await cloudPostJson<{ ok?: boolean; removed?: number }>(
        this.cloudBaseUrl(), token, '/api/community/samples', 'DELETE', { anonymousId: id },
      );
      return Number(r?.removed || 0);
    } catch {
      return 0;
    }
  }

  /** fix23：匿名结构化事件。只有 telemetryOptIn 打开才发，绝不携带题目/图片/自由文本。 */
  private anonymousEvent(kind: string, subject?: string): void {
    const s = this.store.getSettings();
    const token = s.cloud?.token?.trim() ?? '';
    if (!token || s.telemetryOptIn !== true) return;
    void cloudPostJson(
      this.cloudBaseUrl(), token, '/api/community/events', 'POST',
      { kind, appVersion: String((s as { version?: string }).version || 'Vbeta'), platform: process.platform, subject },
    ).catch(() => undefined);
  }

  /**
   * 走云端网关生成（POST /api/v1/generate，需登录）。
   *
   * Vbeta：**不传 model、不传任何 Key**。用哪条模型路由由服务端按「学科策略 →
   * 账号默认 → 平台兜底」决定；密钥由服务端解密后调用上游，终端永远接触不到。
   * 返回 content 与（scene 任务的）scene。
   *
   * fix23 三处改动：
   *  ① **社区优先**：开了 communityFirst 且给了 questionKey，先查社区，命中直接返回；
   *  ② **稳定题目键**：questionKey 由截图感知哈希算出，代替「每次都变的截图字节」进缓存指纹；
   *  ③ **重试提示独立**：retryHint 只进提示词、不进指纹，也不再把整段生成指令当 text 重复拼两遍。
   */
  async cloudComplete(args: {
    task: 'scene' | 'chat';
    text?: string;
    imageBase64?: string;
    subject?: string;
    messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string | ContentPart[] }>;
    /** fix16：老师叉掉题解时中止在途的云端生成 */
    signal?: AbortSignal;
    /** fix23：稳定的题目键（截图感知哈希 + 学科），用于社区查询与同题缓存 */
    questionKey?: string;
    /** fix23：第二轮的具体缺口，只进提示词，不进缓存指纹 */
    retryHint?: string;
    /** Vbeta / #69：本轮允许的最长等待（由调用方按总预算摊派），默认 60 秒 */
    timeoutMs?: number;
  }): Promise<{ content: string; scene: unknown; communityHit?: boolean; sceneQuality?: unknown }> {
    const s = this.store.getSettings();
    const token = s.cloud?.token ?? '';
    if (!token.trim()) throw new Error('未登录云端，无法使用云端网关');
    const subject = args.subject;
    const questionKey = String(args.questionKey ?? '').trim();

    // ① 社区优先：命中即返回，一次上游调用都不发
    if (args.task === 'scene' && s.communityFirst !== false && questionKey) {
      const hit = await this.communityLookup(questionKey, subject);
      if (hit) {
        this.anonymousEvent('scene_community_hit', subject);
        return { content: JSON.stringify(hit), scene: hit, communityHit: true };
      }
    }

    const baseUrl = this.cloudBaseUrl();
    const startedAt = Date.now();
    /**
     * Vbeta / #69：单次超时由调用方按「总预算剩余」摊派。以前写死 60 秒，
     * 第一轮耗掉 55 秒后第二轮还能再等 60 秒，ipc 里 90 秒的 MAX_TOTAL_MS 形同虚设。
     * 钳在 [1s, 60s]，防止调用方算出 0 或负数把请求秒掐掉。
     */
    const timeoutMs = Math.max(1_000, Math.min(35_000, Math.round(args.timeoutMs ?? 35_000)));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const abortFromOutside = (): void => controller.abort();
    args.signal?.addEventListener('abort', abortFromOutside, { once: true });
    if (args.signal?.aborted) controller.abort();
    try {
      const res = await net.fetch(`${baseUrl}/api/v1/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.trim()}` },
        body: JSON.stringify({
          task: args.task,
          subject: args.subject,
          text: args.text,
          image_base64: args.imageBase64,
          messages: args.messages,
          questionKey: questionKey || undefined,
          retryHint: args.retryHint || undefined,
        }),
        signal: controller.signal,
      });
      if (res.status === 401 || res.status === 403) {
        await this.cloudLogout();
        throw new Error('云端登录已失效，请重新登录（设置 → 模型与 API → 云端）');
      }
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(`云端生成失败（${res.status}）：${json?.message || '未知错误'}`);
      }
      const json = (await res.json()) as {
        content?: string;
        scene?: unknown;
        cacheHit?: boolean;
        sceneQuality?: unknown;
      };
      // fix20 / E：只记数字，绝不记录题目 / 图片 / 返回内容
      telemetryCounters.generateCount += 1;
      telemetryCounters.sceneGenerateMs += Math.min(timeoutMs, Math.max(0, Date.now() - startedAt));
      if (json.cacheHit === true) telemetryCounters.sceneCacheHit += 1;
      // ② 同意上传题目样本：只上报结构合格、且本地校验通过后的场景（由调用方再确认一次）
      if (args.task === 'scene' && json.scene && questionKey && s.shareQuestionSamples === true) {
        void this.communityPublish({ questionKey, subject, scene: json.scene });
      }
      this.anonymousEvent(json.cacheHit ? 'scene_cache_hit' : 'scene_generate', subject);
      return {
        content: json.content ?? '',
        scene: json.scene ?? null,
        sceneQuality: json.sceneQuality,
      };
    } catch (err) {
      if (!args.signal?.aborted) telemetryCounters.upstreamErrors += 1;
      if (args.signal?.aborted) throw new Error('已取消');
      if ((err as Error).name === 'AbortError') {
        throw new Error(`云端生成超时（${Math.round(timeoutMs / 1000)} 秒没有响应）`);
      }
      throw err instanceof Error ? err : new Error(String(err ?? ''));
    } finally {
      clearTimeout(timer);
      args.signal?.removeEventListener('abort', abortFromOutside);
    }
  }
}

/**
 * 两个地址是否「同源」（协议 + 主机 + 端口一致）。
 *
 * 用途：判断某个分组能不能沿用主模型的 API Key。
 * 不同提供商的 key 完全不通用 —— 拿 DeepSeek 的 key 去请求 SiliconFlow 只会得到 401，
 * 而那个 401 会被界面显示成「API Key 无效或缺失」，让老师以为是自己的 key 填错了。
 */
/**
 * 两个接口地址是否同源（= 是不是同一家服务商）。
 *
 * fix22：原来这个函数是本文件私有的，渲染层（设置页换服务商预设）没有对应判定，
 * 于是「从 DeepSeek 换成 OpenAI」时旧 Key 被原样带到新地址上，
 * 老师的 DeepSeek Key 会被发到 api.openai.com —— 既 401，又泄露了 Key。
 * 现在提到 shared/providers.ts，主进程与渲染层共用同一份口径。
 */
function sameOrigin(a: string, b: string): boolean {
  return sharedSameOrigin(a, b);
}

/** 取地址里的主机名用于错误提示（解析失败时原样返回，提示里总比没有强） */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * Vbeta 云端模块级工具（不依赖实例状态）。
 *
 * 全部替换后的链路：账号密码 → POST /api/auth/login 拿 JWT → GET /api/v1/config 拿只读配置
 * → POST /api/v1/generate 只上报题目与学科（**不传模型名、不传任何 Key**）。
 * Halo 只在服务端被用作身份源；桌面端不知道也不需要知道 Halo 的存在。
 */

const CLOUD_LOGIN_TIMEOUT_MS = 15_000;
const CLOUD_CONFIG_TIMEOUT_MS = 10_000;
/** fix19：用量看板是「顺手看一眼」，不该让设置页卡住，10 秒超时 */
const CLOUD_USAGE_TIMEOUT_MS = 10_000;

/**
 * fix20 / E：进程内计数，不落盘、不含任何题目内容或密钥。
 * 只有老师在设置里明确开启「允许上报诊断摘要」时才会随 cloudReport 带出去，
 * 服务端还会用白名单再过滤一次。进程退出即清零。
 */
const telemetryCounters: Record<string, number> = {
  generateCount: 0,
  sceneGenerateMs: 0,
  sceneCacheHit: 0,
  upstreamErrors: 0,
};

interface CloudLoginUser {
  id: number;
  tenantId: number;
  loginName: string;
  displayName: string;
  role: string;
}

/** 统一把网络/超时错误转成老师看得懂的话（不吞掉服务端给的 message）。 */
function cloudError(status: number, message: string, fallback: string): Error {
  if (status === 401 || status === 403) return new Error(`登录已失效，请重新登录（${message || '身份校验未通过'}）`);
  return new Error(message || `${fallback}（${status}）`);
}

/**
 * POST /api/auth/login 或 /api/auth/register：账号密码换 JWT。
 * 两者响应形状一致，服务端在注册成功后直接签发令牌，所以这里共用一段。
 */
async function cloudPostAuth(
  baseUrl: string,
  path: '/api/auth/login' | '/api/auth/register',
  username: string,
  password: string,
  displayName?: string,
): Promise<{ token: string; user: CloudLoginUser; mode?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLOUD_LOGIN_TIMEOUT_MS);
  try {
    const body: Record<string, string> = { username, password };
    if (displayName) body.displayName = displayName;
    const res = await net.fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      token?: unknown;
      message?: string;
      mode?: string;
      user?: Partial<CloudLoginUser> | null;
    };
    if (!res.ok || !json.ok || typeof json.token !== 'string') {
      throw cloudError(res.status, String(json?.message ?? ''), path.endsWith('register') ? '注册失败' : '登录失败');
    }
    const u = json.user ?? {};
    return {
      token: json.token,
      mode: json.mode,
      user: {
        id: Number(u.id ?? 0),
        tenantId: Number(u.tenantId ?? 0),
        loginName: String(u.loginName ?? username),
        displayName: String(u.displayName ?? username),
        role: String(u.role ?? 'teacher'),
      },
    };
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new Error(`登录超时（${CLOUD_LOGIN_TIMEOUT_MS / 1000} 秒没有响应）`);
    if (err instanceof Error && /登录|密码|账号|Halo|失败/i.test(err.message)) throw err;
    throw new Error(`无法连接云端网关（${hostOf(baseUrl)}）：请检查地址或网络`);
  } finally {
    clearTimeout(timer);
  }
}

/** GET /api/v1/config：拉网页后台下发的只读配置（模型目录 / 学科策略）。 */
async function cloudFetchConfig(baseUrl: string, token: string): Promise<CloudRuntimeConfig> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLOUD_CONFIG_TIMEOUT_MS);
  try {
    const res = await net.fetch(`${baseUrl}/api/v1/config`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string } & Partial<CloudRuntimeConfig>;
    if (!res.ok || !json.ok || !Array.isArray(json.models)) {
      throw cloudError(res.status, String(json?.message ?? ''), '读取后台配置失败');
    }
    return json as CloudRuntimeConfig;
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new Error('读取后台配置超时，请稍后点「刷新配置」重试');
    throw err instanceof Error ? err : new Error(String(err ?? ''));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * GET /api/me/usage：只读用量看板（今日 / 本月 / 累计 tokens 与金额）。
 *
 * URL 上带 `_t` 不是多余：线上有 CDN，之前这个接口被缓存成「今天 0 token」，
 * 服务端已补 no-store + Vary: Authorization，客户端再叠一层时间戳兜底。
 * 请求头带 Authorization，令牌只经主进程，不进渲染层、不写日志。
 */
async function cloudFetchUsage(baseUrl: string, token: string): Promise<CloudUsage> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLOUD_USAGE_TIMEOUT_MS);
  try {
    const res = await net.fetch(`${baseUrl}/api/me/usage?days=14&_t=${Date.now()}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string } & Partial<CloudUsage>;
    if (!res.ok || !json.ok || !json.today) {
      throw cloudError(res.status, String(json?.message ?? ''), '读取用量失败');
    }
    return json as CloudUsage;
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new Error('读取用量超时，请稍后点「刷新用量」重试');
    throw err instanceof Error ? err : new Error(String(err ?? ''));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * fix20：GET 一个「可选的」只读接口。失败/超时一律返回 null，
 * 绝不因为密钥健康度或版本检查读不到就拖累用量看板。
 */
async function cloudFetchOptional<T>(
  baseUrl: string,
  token: string,
  path: string,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6_000);
  try {
    const sep = path.includes('?') ? '&' : '?';
    const res = await net.fetch(`${baseUrl}${path}${sep}_t=${Date.now()}`, {
      headers: { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json().catch(() => null)) as T | null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** fix20：带令牌的 JSON 请求（同步 / 遥测用），失败抛可读错误。 */
async function cloudPostJson<T>(
  baseUrl: string,
  token: string,
  path: string,
  method: 'POST' | 'PUT' | 'DELETE',
  body: unknown,
  /** Vbeta / #69：社区优先查询是「加速」通道，不该反过来拖慢主链路，可单独给短超时 */
  timeoutMs = 10_000,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await net.fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Cache-Control': 'no-cache',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => ({}))) as T & { message?: string };
    if (!res.ok) throw cloudError(res.status, String(json?.message ?? ''), '云端请求失败');
    return json;
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new Error('云端请求超时，请稍后重试');
    throw err instanceof Error ? err : new Error(String(err ?? ''));
  } finally {
    clearTimeout(timer);
  }
}

/** POST /api/auth/logout（best-effort，失败不影响本地清令牌）。 */
async function cloudPostLogout(baseUrl: string, token: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    await net.fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
  } catch {
    /* 忽略 */
  } finally {
    clearTimeout(timer);
  }
}

/** 统一取错误信息文案（云端与本地链路共用）。 */
function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? '未知错误');
}
