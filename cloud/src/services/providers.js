import { pool } from '../db.js';
import { tx } from '../db.js';
import { encryptSecret, decryptSecret } from './crypto-aes.js';
import { buildSceneSystemPrompt, buildSceneUserPrompt, subjectLabelOf } from './scene-prompt.js';
import { config } from '../config.js';
import { userKeyForProvider } from './user-space.js';
import { priceOf } from './catalog.js';

/**
 * 模型网关核心：provider Key 管理 + 模型路由解析 + 上游 OpenAI 兼容调用（含 mock）。
 *
 * 设计要点：
 * - **平台托管密钥已停用（fix20 / P0）**：用户只用自己的 Key（user_keys），
 *   provider_keys 表在 0006 迁移里被清空，代码里也不再有任何兜底取用分支。
 *   没填 Key 就是没填，绝不偷偷用平台的资源替用户付钱。
 * - model_routes 把「逻辑名」映射到「上游 base_url + model」；is_mock=1 时网关回吐罐装结果。
 * - 上游一律按 OpenAI /chat/completions 兼容协议（DeepSeek / 百炼 / Kimi / 智谱 / SiliconFlow 都兼容）。
 */

// ---------- provider keys ----------

/** fix20 / P0：托管已停用，管理列表恒为空（表已在 0006 迁移清空）。 */
export async function listProviderKeys() {
  return [];
}

/** fix20 / P0：入口整体关停，任何调用方都不能再往平台里塞一把自己的 Key 供全员兜底。 */
export async function addProviderKey() {
  throw new Error('平台托管密钥已停用：每位用户请在「API 密钥」里填写自己的 Key');
}

export async function deleteProviderKey(id) {
  const [res] = await pool.query('DELETE FROM provider_keys WHERE id = ?', [id]);
  return res.affectedRows > 0;
}

/**
 * 取调用上游要用的明文 Key。
 *
 * fix20 / P0：**唯一来源就是用户自己的 Key**（user_keys），没有第二条路。
 * 以前这里会落到 provider_keys 用平台托管 Key 兜底 —— 那把 Key 是平台自己账号的，
 * 等于没填 Key 的人一直在花平台的钱。用户明确要求「给我取消」，兜底分支连表查询一起删掉。
 * 终端永远拿不到任何一把 Key。
 */
async function activeKeyForProvider(provider, accountId) {
  if (!accountId) return null;
  return userKeyForProvider(accountId, provider);
}

// ---------- model routes ----------

export async function listModelRoutes() {
  const [rows] = await pool.query(
    `SELECT r.id, r.name, r.modality, r.provider, r.base_url, r.model, r.is_mock, r.is_active,
            0 AS hosted
       FROM model_routes r ORDER BY id DESC`,
  );
  // hosted 字段仅为兼容老管理页保留，恒 false：平台不再托管任何密钥
  return rows.map((r) => ({ ...r, hosted: false }));
}

export async function addModelRoute({ name, modality, provider, baseUrl, model, isMock }) {
  const [res] = await pool.query(
    `INSERT INTO model_routes (name, modality, provider, base_url, model, is_mock, is_active)
     VALUES (?, ?, ?, ?, ?, ?, 1)`,
    [name, modality || 'chat', provider, baseUrl, model, isMock ? 1 : 0],
  );
  return { id: res.insertId, name };
}

export async function deleteModelRoute(id) {
  const [res] = await pool.query('DELETE FROM model_routes WHERE id = ?', [id]);
  return res.affectedRows > 0;
}

export async function resolveRoute(name) {
  const [rows] = await pool.query(
    'SELECT id, name, modality, provider, base_url, model, is_mock FROM model_routes WHERE name = ? AND is_active = 1 LIMIT 1',
    [name],
  );
  return rows[0] || null;
}

// ---------- 上游调用 ----------

/**
 * 成本估算：统一走 catalog.js 的单价（元 / 百万 token，人民币）。
 * 单价是真源，别在这里再维护一份 —— 改价格只改 catalog。
 */
function estimateCost(model, promptTokens, completionTokens) {
  const p = priceOf(model);
  const cny = (promptTokens / 1_000_000) * p.in + (completionTokens / 1_000_000) * p.out;
  return Number(cny.toFixed(6));
}

/** mock 场景：回吐一份能通过 parseLabSceneSpec 的合法 LabSceneSpec（斜面木块） */
function mockSceneContent() {
  return JSON.stringify({
    title: '斜面上的木块',
    subject: 'physics',
    brief: '倾角 30°、动摩擦因数 0.2 的木块是否会下滑（mock 回吐，未消耗真实模型）',
    principle: 'a = g(sinθ − μcosθ)，临界角 θc = arctan μ',
    hint: '把 μ 拖到 0.58 以上，木块锁死不动',
    params: [
      { key: 'theta', label: '倾角 θ', min: 5, max: 70, step: 1, def: 30, unit: '°' },
      { key: 'mu', label: '摩擦因数 μ', min: 0, max: 1, step: 0.02, def: 0.2 },
    ],
    objects: [
      { kind: 'plane', size: [7, 0.15, 3], at: ['-3.5*cos(theta*pi/180)', '2-3.5*sin(theta*pi/180)', '0'], rot: [0, 0, 'theta'], color: '#4b6b8a' },
      { kind: 'box', size: [0.9, 0.6, 0.8], at: ['-s*cos(theta*pi/180)', '2-s*sin(theta*pi/180)+0.45', '0'], rot: [0, 0, 'theta'], color: '#f0b060' },
      { kind: 'arrow', from: ['-s*cos(theta*pi/180)', '2-s*sin(theta*pi/180)+0.45', '0'], to: ['-s*cos(theta*pi/180)', '2-s*sin(theta*pi/180)-1.55', '0'], color: '#ff6b6b' },
      { kind: 'label', text: 'mg', at: ['-s*cos(theta*pi/180)+0.55', '2-s*sin(theta*pi/180)-1.35', '0'], color: '#ff9f9f' },
      { kind: 'measure', from: ['-7*cos(theta*pi/180)', '2-7*sin(theta*pi/180)', '0'], to: [0, 2, 0], label: '斜面 L', color: '#7fd1ff' },
    ],
    motion: { state: ['s', 'v'], init: [0, 0], derivs: ['v', '9.8*max(0,sin(theta*pi/180)-mu*cos(theta*pi/180))'], stop: 's>6.6' },
    readouts: [
      { label: '加速度', expr: '9.8*max(0,sin(theta*pi/180)-mu*cos(theta*pi/180))', unit: 'm/s²' },
      { label: '位移', expr: 's', unit: 'm' },
      { label: '速度', expr: 'v', unit: 'm/s' },
    ],
  });
}

/**
 * Vbeta / #69：把「这次该给多少输出 token、用多低的温度」收敛成一个纯函数。
 *
 * 之所以单独抽出来：scene 的 2048 上限截断是线上「生成很慢」的头号根因，
 * 这条口径必须能被单测钉死，而不是散在 callModel 里靠人眼 review。
 *
 *  - scene（jsonMode）：输出下限取 config.sceneOutputTokens，请求体给得更大也不超过
 *    sceneOutputTokensCap；温度默认 0.2、硬上限 0.4（结构 JSON 不需要发散）。
 *  - chat：保持老口径（请求体给什么用什么，没给 2048 / 0.7），不受本次改动影响。
 */
export function resolveGenerationParams({ maxTokens, temperature, jsonMode = false } = {}) {
  const n = Number(maxTokens);
  // 必须挡住 Infinity / NaN：否则非 scene 分支会把 Infinity 原样写进 max_tokens
  const requested = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  const cap = Math.max(1024, Number(config.gateway.sceneOutputTokensCap) || 8192);
  const floor = Math.max(1024, Number(config.gateway.sceneOutputTokens) || 4096);
  const outputTokens = jsonMode ? Math.min(cap, Math.max(floor, requested)) : (requested || 2048);

  const cfgSceneTemp = Number(config.gateway.sceneTemperature);
  const defaultSceneTemp = Number.isFinite(cfgSceneTemp)
    ? Math.max(0, Math.min(1, cfgSceneTemp))
    : 0.2;
  const rawTemp = typeof temperature === 'number' && Number.isFinite(temperature)
    ? Math.max(0, Math.min(2, temperature))
    : (jsonMode ? defaultSceneTemp : 0.7);
  return { outputTokens, temperature: jsonMode ? Math.min(0.4, rawTemp) : rawTemp };
}

/**
 * 调上游（或 mock）。messages 已是 [{role, content}] 形态。
 *
 * Vbeta 全国推广口径：**只用云端托管 Key**。旧 BYOK（请求带 apiKey / 覆盖 baseUrl）
 * 已彻底移除 —— 终端不接触密钥、也不能把流量改道到任意地址，这是安全底线。
 * 返回 { content, usage:{prompt_tokens,completion_tokens,total_tokens} }。
 */
export async function callModel({ route, messages, temperature, maxTokens, jsonMode, accountId }) {
  if (route.is_mock) {
    const content = route.modality === 'scene' ? mockSceneContent() : '（mock）这是网关的罐装回复。';
    return {
      content,
      usage: { prompt_tokens: 820, completion_tokens: 610, total_tokens: 1430 },
    };
  }

  const effectiveKey = await activeKeyForProvider(route.provider, accountId);
  if (!effectiveKey) {
    throw new Error(
      `模型「${route.name}」还没有可用的密钥。请在网页后台「我的模型」里为 ${route.provider} 填上你自己的 API Key`,
    );
  }
  const endpoint = `${route.base_url.replace(/\/+$/, '')}/chat/completions`;

  const { outputTokens, temperature: effectiveTemperature } = resolveGenerationParams({
    maxTokens, temperature, jsonMode,
  });
  const body = {
    model: route.model,
    messages,
    temperature: effectiveTemperature,
    max_tokens: outputTokens,
  };
  if (jsonMode) body.response_format = { type: 'json_object' };

  let resp;
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${effectiveKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.gateway.requestTimeoutMs),
    });
  } catch (err) {
    throw new Error(`上游调用失败（网络/超时）：${err.message}`);
  }

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`上游返回 ${resp.status}：${text.slice(0, 300)}`);
  }
  const data = await resp.json();
  const choice = data?.choices?.[0];
  const content = choice?.message?.content ?? '';
  /**
   * Vbeta / #69：输出被 max_tokens 拦腰截断时，content 是半截 JSON。以前照样返回，
   * 桌面端只看到「校验打回」，然后拿同一份截断配置再白等一整轮。现在明确抛错：
   * ① 失败报告能单独统计这类问题；② 桌面端识别后不重试；③ 状态灯不误判成 Key 坏了。
   */
  if (jsonMode && choice?.finish_reason === 'length') {
    const err = new Error('上游输出被长度上限截断，场景 JSON 不完整（可换输出更长的模型后重试）');
    err.code = 'output_truncated';
    throw err;
  }
  const usage = data?.usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  return { content, usage };
}

// ---------- 提示词装配（按 task 组装 messages） ----------

/** 把桌面端下发的请求组装成上游 messages */
export function buildMessages({ task, subject, text, imageBase64, messages, promptProfile, knowledgeContext = '', retryHint = '' }) {
  if (task === 'scene') {
    const system = buildSceneSystemPrompt(promptProfile || 'general');
    /**
     * fix21 / 校本知识库：把召回的校本资料摘录接在「这道题」的描述之后。
     * 放在用户消息里而不是 system 里 —— 因为资料内容属于「本次要讲的这道题的背景」，
     * 放在用户消息里更符合模型对「参考资料」的心理预期，也更容易被当成事实而非规则。
     * 空串时不加任何东西（不塞占位文字，避免白花 token）。
     *
     * fix23：这里原来会收到桌面端发来的**整段生成指令**（`text`），又被当成 extra
     * 塞进 buildSceneUserPrompt，导致同一份指令在用户消息里出现两遍；第二轮还夹着
     * 上一轮的失败原因，模型看到的是自相矛盾的两套要求。桌面端现在只发题目补充文本
     * （通常为空），重试原因走独立的 retryHint，在这里以「明确的修正清单」追加一次。
     */
    const userText = buildSceneUserPrompt(subjectLabelOf(subject), text || '')
      + (knowledgeContext || '')
      + (retryHint ? `\n\n【上一轮的具体问题，请逐条修正】${String(retryHint).slice(0, 600)}` : '');
    const userContent = [{ type: 'text', text: userText }];
    if (imageBase64 && imageBase64.trim()) {
      const mime = imageBase64.startsWith('data:') ? '' : 'data:image/jpeg;base64,';
      userContent.push({ type: 'image_url', image_url: { url: `${mime}${imageBase64.trim()}` } });
    }
    return [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ];
  }

  // chat / 透传：优先用调用方给的 messages，否则用 text 拼一条
  if (Array.isArray(messages) && messages.length > 0) return messages;
  return [{ role: 'user', content: text || '' }];
}

export { estimateCost };
