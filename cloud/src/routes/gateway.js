import { requireAuth } from '../services/session.js';
import { resolveRoute, buildMessages, callModel, estimateCost, listModelRoutes } from '../services/providers.js';
import { checkRateLimit, checkQuota, addUsage, recordUsage, getQuota } from '../services/usage.js';
import { modelByUpstream } from '../services/catalog.js';
import { resolveSceneRoute, promptProfileFor } from '../services/subject-policies.js';
import { resolveUserSceneRoute, usableModelsOf, keyProvidersOf } from '../services/user-space.js';
import { fingerprintOf, getSceneCache, putSceneCache } from '../services/scene-cache.js';
import { ingestScene } from '../services/scene-library.js';
import { markKeyFailure, markKeySuccess } from '../services/key-health.js';
import { recallKnowledge, formatKnowledgeContext, markDocUsed } from '../services/knowledge.js';
import { assessSceneStructure, sceneQualityNote } from '../services/scene-validate.js';

/**
 * 模型网关业务接口（需登录）。
 *
 * 「账号即空间」口径：
 *   「用户唯一需要用到模型厂商的地方在 API KEY，剩下的模型内容回调地址、
 *     模型列表必须预设好」——所以终端只传 task/subject/text/image，
 *   绝不传 baseUrl / apiKey，也不传上游 model id。
 *
 * 选路顺序：
 *   ① 用户自己的模型（在网页上勾选的，带自己的 Key）
 *   ② 平台公共路由（只保留 mock 演示路由，或该用户自己已配 Key 的厂商路由）
 * 请求体里的 `model` 只是「建议」，仅当用户开启了「允许桌面端自选」才采纳。
 *
 * fix20：新增同题缓存层（命中即回，不调上游、不花钱）与场景云库沉淀
 *        （成功结果自动入库为私有，不默认公开）。
 */

function stripFences(raw) {
  const fenced = String(raw ?? '').replace(/```(?:json)?/gi, '').trim();
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(fenced.slice(start, end + 1));
  } catch {
    return null;
  }
}

export async function gatewayRoutes(fastify) {
  // 统一生成入口
  fastify.post('/api/v1/generate', { preHandler: requireAuth }, async (request, reply) => {
    const auth = request.auth; // { uid, tid, role }
    const body = request.body || {};
    const {
      task = 'chat',
      subject,
      text,
      image_base64: imageBase64,
      messages,
      temperature,
      maxTokens,
      /** fix23：稳定的题目键（桌面端由截图感知哈希算出），不随重试/截图字节变化 */
      questionKey,
      /** fix23：第二轮的失败原因，只进提示词，**绝不进缓存指纹** */
      retryHint,
    } = body;

    if (!['scene', 'chat'].includes(task)) {
      reply.code(400);
      return { error: 'bad_task', message: 'task 仅支持 scene / chat' };
    }

    // ---- 选路 ----
    let route = null;
    let routeName = '';
    let routeSource = '';
    let promptProfile = promptProfileFor(subject);

    const own = await resolveUserSceneRoute(auth.uid, { subject, requestedKey: body.model });
    if (own) {
      route = own.route;
      routeName = own.route.name;
      routeSource = own.source;
    } else {
      // fix20 / P0：平台公共路由不再「无条件兜底」。
      // 只保留 ① mock 演示路由 ② 该用户自己已配 Key 的厂商路由 ——
      // 没有自己的 Key 就绝不落到任何真实上游，避免静默花平台的钱。
      const all = (await listModelRoutes()).filter((r) => r.is_active);
      const mine = await keyProvidersOf(auth.uid);
      const available = all.filter((r) => Number(r.is_mock) === 1 || mine.includes(r.provider));
      if (available.length > 0) {
        const decision = await resolveSceneRoute({
          tenantId: auth.tid,
          subject,
          requestedModel: body.model,
          availableRoutes: available,
        });
        if (decision) {
          const picked = await resolveRoute(decision.route);
          if (picked) {
            route = picked;
            routeName = decision.route;
            routeSource = decision.source;
            promptProfile = decision.promptProfile || promptProfile;
          }
        }
      }
    }

    if (!route) {
      reply.code(503);
      return {
        error: 'no_model_route',
        message: '还没有可用模型。请到网页后台「我的模型」里填写自己的 API Key 并勾选模型。',
      };
    }

    /**
     * fix20 / C 同题缓存：按「题目指纹」查自己账号的缓存。
     * 命中直接回结果：不调上游、不花 token、不写额度；只记一条 cache_hit 用量，
     * 让看板能显示「这一下少烧了多少」。指纹不含题目原文，缓存按账号隔离。
     */
    const fingerprint = task === 'scene'
      ? fingerprintOf({
          accountId: auth.uid,
          task,
          subject,
          text,
          imageBase64,
          modelKey: route.modelKey || route.model,
          promptProfile,
          questionKey,
        })
      : null;

    if (fingerprint) {
      let cached = null;
      try {
        cached = await getSceneCache(auth.uid, fingerprint);
      } catch (err) {
        request.log.warn({ err }, 'scene cache read failed, falling through to upstream');
      }
      if (cached?.scene) {
        try {
          checkRateLimit(auth.tid); // 命中也要防刷，但不再做额度自检（本次零消耗）
          await recordUsage({
            tenantId: auth.tid,
            userId: auth.uid,
            task,
            model: '同题缓存',
            provider: 'cache',
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            costCny: 0,
            cacheHit: true,
            savedTokens: cached.savedTokens,
          });
        } catch (err) {
          request.log.error(err);
        }
        return {
          ok: true,
          task,
          cacheHit: true,
          routeUsed: routeName,
          routeSource,
          promptProfile,
          model: route.model,
          modelName: '同题缓存（未调用模型）',
          provider: 'cache',
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          costUsd: 0,
          cost: 0,
          currency: 'CNY',
          savedTokens: cached.savedTokens,
          hitCount: cached.hitCount,
          limitNotice: null,
          content: JSON.stringify(cached.scene),
          scene: cached.scene,
        };
      }
    }

    // 限流（防刷）+ 额度自检。
    // 额度这一块平台不设限：只有用户自己在网页上设了上限、并且选了「到顶暂停」，
    // 才会在这里被拦。默认「只提醒」，拦不住。
    let limitState = { limited: false };
    try {
      checkRateLimit(auth.tid);
      limitState = await checkQuota({ tenantId: auth.tid, accountId: auth.uid }, task === 'scene' ? 3000 : 1500);
    } catch (err) {
      reply.code(429);
      return { error: err.code || 'limited', message: err.message };
    }

    /**
     * fix21 / 校本知识库（★★★）：生成前先按「学科 + 题目文本」召回老师的校本资料。
     *
     * 口径与边界：
     *  · **只在 scene 任务里召回** —— 资料是为「按题生成实验」准备的，
     *    普通问答塞资料反而会干扰模型的直接回答；
     *  · 召回失败（表不存在 / 查询报错）一律降级为「没有资料」，绝不影响生成；
     *  · 资料正文只在这一刻进提示词，**不进缓存指纹、不进遥测、不进用量记录**；
     *  · 同一道题重复生成时，缓存命中会先返回，所以召回只发生在真正要调模型时。
     */
    let knowledgeContext = '';
    let knowledgeHits = [];
    if (task === 'scene') {
      try {
        knowledgeHits = await recallKnowledge({
          ownerId: auth.uid,
          subject: subject || null,
          queryText: String(text || '').slice(0, 2000),
          limit: 4,
        });
        knowledgeContext = formatKnowledgeContext(knowledgeHits);
        if (knowledgeHits.length) {
          void markDocUsed(knowledgeHits.map((k) => k.id)).catch(() => undefined);
        }
      } catch (err) {
        request.log.warn({ err }, 'knowledge recall failed, generating without it');
      }
    }

    const upstreamMessages = buildMessages({
      task,
      subject,
      text,
      imageBase64,
      messages,
      promptProfile,
      knowledgeContext,
      retryHint,
    });
    let result;
    try {
      result = await callModel({
        route,
        messages: upstreamMessages,
        temperature,
        maxTokens,
        jsonMode: task === 'scene',
        accountId: auth.uid,
      });
      // fix20 / H：调用成功 → 这把 Key 的状态灯回到正常
      if (!route.is_mock) {
        void markKeySuccess(auth.uid, route.provider).catch(() => undefined);
      }
    } catch (err) {
      // 失败 → 归类成「密钥无效 / 余额不足 / 模型下架 / 限流 / 网络」，脱敏后给状态灯。
      // Vbeta / #69：输出被长度上限截断是模型能力/参数问题，不是这把 Key 的错，
      // 别把状态灯染红，否则老师会去换掉一把完全正常的 Key。
      if (!route.is_mock && err?.code !== 'output_truncated') {
        void markKeyFailure(auth.uid, route.provider, err).catch(() => undefined);
      }
      reply.code(502);
      return { error: 'upstream_failed', message: err.message };
    }

    const { content, usage } = result;
    const totalTokens = usage.total_tokens || usage.prompt_tokens + usage.completion_tokens || 0;
    const costCny = estimateCost(route.model, usage.prompt_tokens || 0, usage.completion_tokens || 0);

    try {
      await addUsage(auth.tid, totalTokens);
      await recordUsage({
        tenantId: auth.tid,
        userId: auth.uid,
        task,
        // 存「人看得懂」的名字：优先预设目录里的中文显示名，其次路由名，最后才是上游 id
        model: modelByUpstream(route.model)?.name || route.displayName || route.model,
        provider: route.is_mock ? 'mock' : route.provider,
        promptTokens: usage.prompt_tokens || 0,
        completionTokens: usage.completion_tokens || 0,
        totalTokens,
        costCny,
      });
    } catch (err) {
      request.log.error(err);
    }

    /**
     * fix20 / C + B：成功且能解析出场景 → ① 写同题缓存（下次同题零调用）
     * ② 自动沉淀进「场景云库」，默认私有，用户显式共享才公开。
     * 写失败绝不拖累本次生成结果。
     *
     * fix23（实证修复）：**只有结构达标才入库**。线上 scene_cache 里 4 条真实记录，
     * 用桌面端 requireRich 回放 3 条全部被打回（空场景 / 实体 3 个 + label 5 个 /
     * 读数 0 条）。云端原来只要 JSON.parse 成功就写缓存，于是坏结果被当成「同题缓存」
     * 反复复用，桌面端还是拒收 → 再花一次完整模型调用重试。现在先过
     * assessSceneStructure()（与桌面端六条硬规则同源），不合格就不写缓存、不进云库，
     * 但**照样返回结果**，由桌面端把确切缺口回灌模型。
     */
    const parsedScene = task === 'scene' ? stripFences(content) : null;
    const quality = task === 'scene' ? assessSceneStructure(parsedScene) : null;
    if (parsedScene && quality?.ok && fingerprint && !route.is_mock) {
      try {
        await Promise.all([
          putSceneCache({
            accountId: auth.uid,
            fingerprint,
            scene: parsedScene,
            task,
            subject,
            modelKey: route.modelKey || route.model,
            promptTokens: usage.prompt_tokens || 0,
            completionTokens: usage.completion_tokens || 0,
          }),
          ingestScene({ ownerId: auth.uid, fingerprint, scene: parsedScene, subject, source: 'generated' }),
        ]);
      } catch (err) {
        request.log.warn({ err }, 'scene cache/library write failed (generation still succeeds)');
      }
    }

    const resp = {
      ok: true,
      task,
      routeUsed: routeName,
      routeSource,
      promptProfile,
      model: route.model,
      modelName: route.displayName || route.model,
      provider: route.is_mock ? 'mock' : route.provider,
      usage: { ...usage, total_tokens: totalTokens },
      /** 本次消耗（人民币元）。字段名保留 costUsd 兼容桌面端旧版本。 */
      costUsd: costCny,
      cost: costCny,
      currency: 'CNY',
      /** fix20：本次是否命中同题缓存（命中则 cost=0，桌面端可提示「已复用上次结果」） */
      cacheHit: false,
      savedTokens: 0,
      /**
       * fix23：云端对这次场景的结构判定。桌面端可以据此区分
       * 「模型没生成好」与「本地校验器过严」，不用再靠猜。
       * 不合格时仍会返回原场景（由桌面端回灌模型重试），但不会写进缓存/云库。
       */
      sceneQuality: quality ? { ok: quality.ok, note: sceneQualityNote(quality), gaps: quality.gaps } : null,
      /** 设了自设上限且已超，但仍然放行时给前端一个提示 */
      limitNotice: limitState.limited && limitState.over
        ? { over: true, used: limitState.used, limit: limitState.limit, action: limitState.action }
        : null,
      content,
    };
    if (task === 'scene') {
      resp.scene = parsedScene;
      if (!resp.scene) resp.warning = '上游未返回可解析的 JSON，请检查 content';
    }
    return resp;
  });

  /** 可用模型目录（含用户自己的与平台公共的；不含任何密钥） */
  fastify.get('/api/v1/models', { preHandler: requireAuth }, async (request) => {
    const own = await usableModelsOf(request.auth.uid);
    const list = own.map((m) => ({
      key: m.model_key,
      name: m.display_name,
      modality: m.modality,
      provider: m.provider,
      mine: true,
      mock: false,
    }));
    // fix20 / P0：平台公共路由只暴露 mock 演示项。真实上游一律走用户自己的模型 +
    // 自己的 Key，绝不把「看起来能用、其实没 Key」的路由列给老师。
    const platform = (await listModelRoutes())
      .filter((r) => r.is_active && Number(r.is_mock) === 1);
    for (const r of platform) {
      list.push({
        key: r.name,
        name: r.name,
        modality: r.modality,
        provider: r.provider,
        mine: false,
        mock: true,
      });
    }
    return { ok: true, models: list };
  });

  // 配额快照
  fastify.get('/api/v1/quota', { preHandler: requireAuth }, async (request) => {
    const quota = await getQuota(request.auth.tid, request.auth.uid);
    return { ok: true, quota };
  });
}
