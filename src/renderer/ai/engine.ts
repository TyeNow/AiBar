/**
 * AI 引擎（P0–P6）：MockEngine（本地罐装 + 分片流式）+ ApiEngine（OpenAI 兼容 SSE）。
 * 同一 AiEngine 接口：chat(req, onChunk, signal) → 完整文本。设置页一键切换（engine factory）。
 * 纯逻辑、无渲染依赖，便于 verify-ai.mjs 离线验收（mock + 本地 mock SSE 服务双测）。
 */
import type { AiError as _AiError, ChatRequest, QuickAction, ContentPart } from '../../shared/types';
import { AiError } from '../../shared/types';
import { P3_TEMPLATE, P4_SCREEN_DESC, PROMPT_OCR_EXTRACT, OCR_EMPTY_MARK } from './prompts';

export { AiError };
export type { ChatRequest, QuickAction };

export interface EngineConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  translateTargetLang: string;
  polishStyle: string;
}

export interface AiEngine {
  readonly mode: 'mock' | 'api';
  chat(req: ChatRequest, onChunk: (text: string) => void, signal?: AbortSignal): Promise<string>;
}

/** 从 content（可能为多模态数组）中提取纯文本（mock 模式仅消费文本部分） */
function textOf(content: string | ContentPart[] | undefined): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  return '';
}

/** 依据动作 + 引用，生成确定性的罐装回复（mock 模式；不再做任何场景判定） */
function buildMockReply(req: ChatRequest, action: QuickAction | null, quoteText?: string): string {
  const userText = textOf(req.messages[req.messages.length - 1]?.content);
  if (action && P3_TEMPLATE[action]) {
    const tpl = P3_TEMPLATE[action]({
      lang: '英文',
      style: '简洁专业',
    });
    return `${tpl}\n\n以下是示例性回答：针对「${ellipsis(userText || quoteText || '', 24)}」，核心要点包括定义、关键机制与应用边界；如需展开可继续追问。`;
  }
  if (!userText.trim() && quoteText) {
    return `${P4_SCREEN_DESC}\n\n（示例）图中可见若干关键信息，推测意图为快速理解内容；建议：① 聚焦核心元素 ② 确认上下文 ③ 提出具体追问。`;
  }
  return `针对你的问题，我先从结论说起：最稳妥的做法是先明确目标再落地。下面给出可执行的步骤与依据。`;
}

function ellipsis(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export class MockEngine implements AiEngine {
  readonly mode = 'mock' as const;

  async chat(req: ChatRequest, onChunk: (t: string) => void, signal?: AbortSignal): Promise<string> {
    const action = (req.messages[req.messages.length - 1] as { action?: QuickAction } | undefined)?.action ?? null;
    const quoteText = (req.messages[req.messages.length - 1] as { quote?: { text: string } } | undefined)?.quote?.text;
    const full = buildMockReply(req, action, quoteText);
    const chunks = chunkBy(full, 4);
    let acc = '';
    for (const c of chunks) {
      if (signal?.aborted) break;
      await delay(jitter(28));
      acc += c;
      onChunk(c);
      if (signal?.aborted) break;
    }
    return acc;
  }
}

export class ApiEngine implements AiEngine {
  readonly mode = 'api' as const;
  constructor(private cfg: EngineConfig) {}

  async chat(req: ChatRequest, onChunk: (t: string) => void, signal?: AbortSignal): Promise<string> {
    const requestId = typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    return new Promise<string>((resolve, reject) => {
      let acc = '';
      let settled = false;
      const offChunk = window.aibar.ai.onChunk((payload) => {
        if (payload.requestId !== requestId || settled) return;
        acc += payload.text;
        onChunk(payload.text);
      });
      const offDone = window.aibar.ai.onDone((payload) => {
        if (payload.requestId !== requestId || settled) return;
        settled = true;
        cleanup();
        resolve(acc);
      });
      const offError = window.aibar.ai.onError((payload) => {
        if (payload.requestId !== requestId || settled) return;
        settled = true;
        cleanup();
        reject(new AiError(payload.code, payload.message));
      });

      function cleanup(): void {
        offChunk();
        offDone();
        offError();
        signal?.removeEventListener('abort', onAbort);
      }

      function onAbort(): void {
        if (settled) return;
        settled = true;
        window.aibar.ai.abort(requestId);
        cleanup();
        reject(new AiError('abort', '已取消'));
      }

      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      void window.aibar.ai.chat(this.cfg, req, requestId).catch(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new AiError('unknown', '无法启动 AI 请求'));
      });
    });
  }
}

// ============ V1.2 截图 OCR（走视觉模型，不拉本地 OCR 引擎） ============

/** OCR 失败原因：no-vision = 模型不支持图片；auth / network / abort / unknown 为链路问题 */
export type OcrFailureReason = 'no-vision' | 'auth' | 'network' | 'abort' | 'unknown';

/**
 * 图片文字识别结果。
 * - status='text'：识别成功，text 为图里文字（保留行序）
 * - status='empty'：识别成功但图中确实没有文字（message 如实说明，不算失败）
 * - status='failed'：识别失败，调用方必须降级并如实提示，绝不假装识别成功
 */
export interface OcrResult {
  status: 'text' | 'empty' | 'failed';
  text: string;
  reason?: OcrFailureReason;
  message: string;
}

/** 判定一次失败是否属于「模型不支持视觉」（不同厂商文案不同，按关键词归类） */
function isVisionUnsupported(message: string): boolean {
  return /不支持|不支持图|vision|image|multimodal|does not support|400|invalid_request/i.test(message);
}

/** 把引擎异常翻译成可展示的 OCR 失败结论 */
function classifyOcrFailure(e: unknown): OcrResult {
  const err = e as AiError;
  const code: string = typeof err?.code === 'string' ? err.code : 'unknown';
  const raw = err?.message ?? '';
  if (code === 'abort') {
    return { status: 'failed', text: '', reason: 'abort', message: '已取消图片文字识别' };
  }
  if (code === 'auth') {
    return { status: 'failed', text: '', reason: 'auth', message: 'API Key 无效或缺失，无法识别图中文字' };
  }
  if (code === 'network') {
    return { status: 'failed', text: '', reason: 'network', message: '网络或接口地址不可达，无法识别图中文字' };
  }
  if (isVisionUnsupported(raw)) {
    return {
      status: 'failed',
      text: '',
      reason: 'no-vision',
      message: '当前模型不支持图片识别，已按「请识别图中文字」提问处理',
    };
  }
  return { status: 'failed', text: '', reason: 'unknown', message: `图片文字识别失败：${raw || '未知原因'}` };
}

/**
 * 用视觉模型提取图中文字（V1.2 E-OCR）：
 * 把图片以 image_url 形式随 PROMPT_OCR_EXTRACT 一起发出，逐行回填图里文字，
 * 使随后「图里的第 3 行公式」这类追问有据可依。
 * 任何失败都返回 status='failed' + 人话 message，由调用方降级（不抛异常、不假装成功）。
 */
export async function extractImageText(
  cfg: EngineConfig,
  imageDataUrl: string,
  signal?: AbortSignal,
): Promise<OcrResult> {
  if (!imageDataUrl || !imageDataUrl.trim()) {
    return { status: 'failed', text: '', reason: 'unknown', message: '图片读取失败，未能识别图中文字' };
  }
  const content: ContentPart[] = [
    { type: 'text', text: PROMPT_OCR_EXTRACT },
    { type: 'image_url', image_url: { url: imageDataUrl } },
  ];
  const req: ChatRequest = {
    surface: 'window',
    messages: [{ role: 'user', content }],
  };
  try {
    const engine = new ApiEngine(cfg);
    const raw = await engine.chat(req, () => undefined, signal);
    const text = raw.trim();
    if (!text || text === OCR_EMPTY_MARK) {
      return { status: 'empty', text: '', message: '图中无可识别文字' };
    }
    const lines = text.split('\n').filter((l) => l.trim().length > 0).length;
    return { status: 'text', text, message: `已识别图中文字（${lines} 行）` };
  } catch (e) {
    return classifyOcrFailure(e);
  }
}

/** 引擎工厂：按 mode 选择（mock 保留供离线验收；v1.0.3 起运行态固定 'api'，不再暴露切换） */
export function createEngine(mode: 'mock' | 'api', cfg: EngineConfig): AiEngine {
  return mode === 'api' ? new ApiEngine(cfg) : new MockEngine();
}

// ============ 工具 ============

function chunkBy(s: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
  return out;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 16–40ms ±30% jitter（附录 B 流式节奏） */
function jitter(base: number): number {
  return Math.round(base * (1 + (Math.random() - 0.5) * 0.6));
}
