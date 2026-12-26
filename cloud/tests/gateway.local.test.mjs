// 纯逻辑本地单测：不连 DB、不起服务，验证模型网关的「可离线验证」部分。
// 运行：node tests/gateway.local.test.mjs
import crypto from 'node:crypto';

// 必须在 import 业务模块前设置主密钥（config 在加载期读取）
process.env.GATEWAY_MASTER_KEY = crypto.randomBytes(32).toString('hex');

let failures = 0;
function assert(cond, msg) {
  if (cond) {
    console.log(`  ✓ ${msg}`);
  } else {
    console.error(`  ✗ ${msg}`);
    failures++;
  }
}

const providers = await import('../src/services/providers.js');
const { encryptSecret, decryptSecret } = await import('../src/services/crypto-aes.js');
const { buildSceneSystemPrompt, subjectLabelOf } = await import('../src/services/scene-prompt.js');
const { SUBJECT_LABEL_MAP } = await import('../src/services/subjects-map.js');

console.log('\n[1] mock 场景回吐满足 LabSceneSpec 硬约束');
{
  const res = await providers.callModel({ route: { is_mock: true, modality: 'scene' } });
  const spec = JSON.parse(res.content);
  const entities = spec.objects.filter((o) => !['axes', 'label'].includes(o.kind));
  const kinds = new Set(spec.objects.map((o) => o.kind));
  const readoutsRefParams = spec.readouts.filter((r) =>
    spec.params.some((p) => r.expr.includes(p.key)),
  );
  assert(typeof spec.title === 'string' && spec.title.length <= 20, 'title 存在且 ≤20 字');
  assert(['physics', 'math', 'chemistry', 'biology'].includes(spec.subject), `subject 合法(${spec.subject})`);
  assert(['brief', 'principle', 'hint'].every((k) => typeof spec[k] === 'string'), 'brief/principle/hint 齐全');
  assert(entities.length >= 4, `实体物体 ≥4（实得 ${entities.length}）`);
  assert(kinds.size >= 3, `kind 种类 ≥3（实得 ${kinds.size}）`);
  assert(spec.readouts.length >= 2, `读数 ≥2（实得 ${spec.readouts.length}）`);
  assert(readoutsRefParams.length >= 1, `至少 1 条读数引用 params（实得 ${readoutsRefParams.length}）`);
  assert(res.usage.total_tokens === res.usage.prompt_tokens + res.usage.completion_tokens, 'usage 自洽');
}

console.log('\n[2] chat mock 回吐');
{
  const res = await providers.callModel({ route: { is_mock: true, modality: 'chat' } });
  assert(typeof res.content === 'string' && res.content.length > 0, 'chat mock 返回非空文本');
}

console.log('\n[3] scene 任务装配 messages（含视觉图）');
{
  const msgs = providers.buildMessages({
    task: 'scene',
    subject: 'physics',
    text: '倾角30度的斜面木块',
    imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  });
  assert(msgs.length === 2 && msgs[0].role === 'system' && msgs[1].role === 'user', 'system + user 两阶段');
  assert(msgs[1].content.some((c) => c.type === 'image_url'), 'user 消息含 image_url（视觉题）');
  assert(buildSceneSystemPrompt().includes('JSON'), '系统提示词要求 JSON 输出');
}

console.log('\n[4] chat 任务透传 messages');
{
  const given = [{ role: 'user', content: 'hi' }];
  assert(JSON.stringify(providers.buildMessages({ task: 'chat', messages: given })) === JSON.stringify(given), '传入 messages 原样透传');
}

console.log('\n[5] 成本估算 PRICING（元 / 百万 token）');
{
  // deepseek-chat 单价：输入 2 元/M，输出 8 元/M（见 catalog.js）
  // 1000 输入 + 2000 输出 = 0.002 + 0.016 = 0.018 元
  assert(providers.estimateCost('deepseek-chat', 1000, 2000) === 0.018, 'deepseek-chat 计费精确');
  assert(providers.estimateCost('unknown-model', 1000, 1000) > 0, '未知模型走兜底价');
  // 免费的模型（GLM-4 Flash）应当算出 0，不能因为 0 被当成 falsy 而走兜底
  assert(providers.estimateCost('glm-4-flash', 5000, 5000) === 0, '免费模型应为 0 元');
}

console.log('\n[6] 科目映射');
{
  assert(subjectLabelOf('physics') === '物理', 'physics→物理');
  assert(SUBJECT_LABEL_MAP.chinese === '语文', 'chinese→语文');
  assert(subjectLabelOf(undefined) === null, '无 subject 返回 null');
}

console.log('\n[7] AES-256-GCM 加解密往返');
{
  const plain = 'sk-1234567890abcdefGHIJKLMNOP';
  const enc = encryptSecret(plain);
  assert(enc.includes(':') && enc.split(':').length === 3, '密文格式 iv:tag:data');
  assert(decryptSecret(enc) === plain, '解密还原明文');
}

console.log('\n[8] 非法密文被拒');
{
  let threw = false;
  try { decryptSecret('not-valid'); } catch { threw = true; }
  assert(threw, '格式非法抛错');
}

console.log('\n[9] BYOK 密钥解析（无托管 Key 时）');
{
  // 没有 apiKey、也没有云端托管 Key → 不会走到上游 fetch（本环境无 DB，预期在查库阶段报错；
  // 生产有 DB 时会返回「没有云端托管 Key」的引导语）。断言：错误不是「上游调用失败」。
  let msg = '';
  try {
    await providers.callModel({ route: { is_mock: false, name: 'byok-x', modality: 'chat', provider: 'noop', model: 'x' } });
  } catch (e) { msg = e.message; }
  assert(msg.length > 0 && !/上游调用失败/.test(msg), `无 Key 时不透传上游（报错=${msg.slice(0, 60)}）`);

  // 终端塞进来的 apiKey / baseUrl 必须被彻底忽略（BYOK 通道已移除）。
  // 判定方法：即使给了「能连通的假 Key + 假地址」，也不该出现「上游调用失败」，
  // 因为服务端根本不会用这两个参数去打上游。
  let spoofMsg = '';
  try {
    await providers.callModel({
      route: { is_mock: false, name: 'byok-y', modality: 'chat', provider: 'noop', model: 'x' },
      apiKey: 'sk-spoofed-by-client',
      baseUrl: 'http://127.0.0.1:1/v1',
    });
  } catch (e) { spoofMsg = e.message; }
  assert(
    spoofMsg.length > 0 && !/上游调用失败/.test(spoofMsg),
    `终端传的 key / baseUrl 必须被忽略（报错=${spoofMsg.slice(0, 60)}）`,
  );
}

console.log(`\n==== 结果：${failures === 0 ? '全部通过 ✅' : failures + ' 项失败 ❌'} ====`);
process.exit(failures === 0 ? 0 : 1);
