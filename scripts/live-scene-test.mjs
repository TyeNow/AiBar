// 真机「按题实时生成」验证：复用**生产级** prompt + 解析器的唯一路径，把题目图发给视觉模型。
//
// Valpha-fix14：老师驳回 fix13 的「模型选内置实验 id + 换标题」，链路只剩一条：
//   模型读屏幕 → 按这道题实时写 DSL 场景 → parseLabSceneSpec(raw,{requireRich:true}) → 本地展开/解释执行。
// 所以这里**只验这一条**，并且把生产里的「失败原因回灌重试」也照搬过来（MAX_SCENE_TRIES=2）。
//
// 关键是回答老师那句「你所谓让 AI 生成的实验都是一样的？」：
//   一次跑多道不同学科的题，比较展开后的结构签名（物体数 / kind 直方图 / 读数表达式），
//   不同题目必须给出不同结构，否则直接判失败 —— 不是只看「JSON 能不能解析」。
//
// 用法：
//   SF_KEY=xxx node scripts/live-scene-test.mjs <题目图1.png> [题目图2.png ...]
//   每个图片参数可写成 `路径::科目`，例如 `math.png::数学`；不写科目则让模型按屏幕判断。
//   环境变量：SF_MODEL（默认 Qwen/Qwen3-VL-32B-Instruct）、SF_EXTRA、OUT（结果 JSON 路径）。
// 注意：必须指向 dist-electron 产物（npm run build 之后），不要用 /tmp 下的临时编译副本，
// 否则「验证通过」验的是另一份代码 —— 这类假验证上一轮吃过亏。
import { createRequire } from 'module';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const shared = path.join(here, '..', 'dist-electron', 'shared');
const { buildSceneSystemPrompt, buildSceneUserPrompt, parseLabSceneSpec } = require(path.join(shared, 'lab-scene.js'));

const KEY = process.env.SF_KEY;
if (!KEY) { console.error('缺少 SF_KEY'); process.exit(2); }

const args = process.argv.slice(2);
const model = process.env.SF_MODEL || 'Qwen/Qwen3-VL-32B-Instruct';
const extra = (process.env.SF_EXTRA || '').trim();
const outPath = process.env.OUT || '/tmp/fix14-live-scene.json';
const cases = args.map((a) => {
  const i = a.lastIndexOf('::');
  return i > 0
    ? { file: a.slice(0, i), subject: a.slice(i + 2) }
    : { file: a, subject: null };
}).filter((c) => existsSync(c.file));

if (cases.length === 0) {
  console.error('用法: SF_KEY=xxx node live-scene-test.mjs <题目图.png>[::科目] [更多题目图...]');
  process.exit(2);
}

const sys = buildSceneSystemPrompt();
const MAX_TRIES = 2; // 与生产 runAiScene 一致：校验失败回灌重试
// 调用层（网络 / 180s 超时 / 非 JSON 响应）的独立重试：生产里有「换 768 小图 + 顶层 try/catch」兜底，
// 验证脚本也得有，否则一次偶发超时就把整场三科验证打崩，还误判成「生成链路坏了」。
const MAX_NET_TRIES = 3;

async function callModel(userText, imageB64, mime) {
  const body = {
    model,
    messages: [
      { role: 'system', content: sys },
      { role: 'user', content: [
        { type: 'text', text: userText },
        { type: 'image_url', image_url: { url: `data:${mime};base64,${imageB64}` } },
      ] },
    ],
    temperature: 0.5,
    max_tokens: 3072,
  };
  const t0 = Date.now();
  const resp = await fetch('https://api.siliconflow.cn/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000),
  });
  const json = await resp.json();
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} ${JSON.stringify(json).slice(0, 400)}`);
  return { raw: json.choices?.[0]?.message?.content ?? '', seconds: Number(dt) };
}

const results = [];
for (let ci = 0; ci < cases.length; ci += 1) {
  const c = cases[ci];
  const bytes = readFileSync(c.file);
  const mime = /\.jpe?g$/i.test(c.file) ? 'image/jpeg' : 'image/png';
  const b64 = bytes.toString('base64');
  console.log(`\n########## 题目 ${ci + 1}/${cases.length}: ${path.basename(c.file)} | 科目=${c.subject ?? '按屏幕判断'} ##########`);
  console.log('model:', model, '| prompt:', sys.length, '字 | image:', bytes.length, 'bytes');

  let parsed = null;
  let lastReason = '';
  let raw = '';
  for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
    const userText = attempt === 1
      ? buildSceneUserPrompt(c.subject, extra)
      : [
          `上一轮没有成功：${lastReason}`,
          '请按屏幕上的这道题重新组织场景：换用/补上能表现它独有结构的组件（polyhedron / lattice / curve / surface / field / glyph / ring / arc / measure 任选），',
          '满足「≥4 实体、≥3 种组件、≥2 条读数且引用题目参数」，读数按题目所求的量写。',
          '不要输出实验 id、不要选内置实验、不要套用上一轮的结构。只输出一个 JSON 对象，不要解释文字、不要代码块。',
        ].join('\n');
    let r = null;
    for (let net = 1; net <= MAX_NET_TRIES; net += 1) {
      try {
        r = await callModel(userText, b64, mime);
        break;
      } catch (err) {
        const msg = `${err?.name || 'Error'}: ${String(err?.message || err).slice(0, 160)}`;
        console.log(`⚠️ 第 ${attempt} 轮第 ${net} 次调用异常：${msg}`);
        if (net === MAX_NET_TRIES) lastReason = `模型调用连续失败（网络/超时）：${msg}`;
      }
    }
    if (!r) { raw = ''; continue; } // 调用层全失败 → 进入下一轮校验重试，不让整场崩
    raw = r.raw;
    console.log(`\n--- 第 ${attempt} 轮（${r.seconds}s）模型原始回复前 900 字 ---`);
    console.log(raw.slice(0, 900));
    console.log(`...[总长 ${raw.length} 字]`);
    try { writeFileSync(`/tmp/fix14_scene_raw_${ci + 1}_${attempt}.txt`, raw); } catch {}
    const scene = parseLabSceneSpec(raw, { requireRich: true });
    if (scene.ok) { parsed = scene; break; }
    lastReason = scene.reason.slice(0, 400);
    console.log('❌ 校验未通过：', lastReason);
  }

  if (!parsed) {
    results.push({ file: c.file, subject: c.subject, ok: false, reason: lastReason, raw });
    continue;
  }

  const spec = parsed.spec;
  const solids = spec.objects.filter((o) => o.kind !== 'axes' && o.kind !== 'label');
  const hist = {};
  for (const o of spec.objects) hist[o.kind] = (hist[o.kind] || 0) + 1;
  const kinds = Object.keys(hist).sort();
  // 结构签名：故意不含 title / 参数值，只看「画面长什么样」
  const signature = `${spec.objects.length}:${kinds.map((k) => `${k}x${hist[k]}`).join(',')}:${spec.readouts.map((r) => r.expr).join('|')}`;
  console.log('\n--- 生产解析结果 ---');
  console.log('✅ 通过 requireRich 严格验收');
  console.log('title:', spec.title, '| subject:', spec.subject);
  console.log('brief:', spec.brief);
  console.log('输入物体数:', spec.objects.length, '| 实体:', solids.length, '| kind:', kinds.join(', '));
  console.log('params:', spec.params.map((p) => `${p.key}=${p.def}`).join(', '));
  console.log('readouts:');
  for (const r of spec.readouts) {
    if (r.text) {
      console.log('  ·', r.label, '= [定性]', `${r.text.when} ? "${r.text.yes}" : "${r.text.no}"`);
    } else {
      console.log('  ·', r.label, '=', r.expr, r.unit ?? '');
    }
  }
  // 把读数真算一遍，证明不是「写了个表达式摆样子」
  try {
    const { sceneReadouts } = require(path.join(shared, 'lab-sim.js'));
    const env = Object.fromEntries(spec.params.map((p) => [p.key, p.def]));
    console.log('读数真算（默认参数）:', sceneReadouts(spec, env, [], 0).map((x) => `${x.label}=${x.value}`).join(' | '));
  } catch (e) { console.log('读数真算失败:', e.message); }
  if (parsed.warnings.length) console.log('warnings:', parsed.warnings.join('；'));
  console.log('结构签名:', signature);

  results.push({
    file: c.file, subject: c.subject, ok: true, title: spec.title,
    labSubject: spec.subject, objects: spec.objects.length, solids: solids.length,
    kinds, readouts: spec.readouts.map((r) => ({ label: r.label, expr: r.expr })),
    params: spec.params.map((p) => p.key), signature, warnings: parsed.warnings, raw,
  });
}

const okAll = results.filter((r) => r.ok);
console.log('\n================ 结论 ================');
console.log(`通过 ${okAll.length}/${results.length} 道题`);
let diversityOk = true;
if (okAll.length >= 2) {
  const sigs = new Set(okAll.map((r) => r.signature));
  diversityOk = sigs.size === okAll.length;
  console.log(`不同结构数 ${sigs.size}/${okAll.length} → ${diversityOk ? '✅ 每道题长得不一样' : '❌ 出现雷同结构（就是老师驳回的「都一样的实验」）'}`);
  for (const r of okAll) console.log(`  · ${path.basename(r.file)} [${r.labSubject}] ${r.title} → ${r.objects} 物体 / ${r.kinds.length} 种 kind`);
} else if (okAll.length === 1) {
  console.log('⚠️ 只跑了一道题，无法验证「换题换结构」，建议至少给两道不同学科的题目图');
}
try { writeFileSync(outPath, JSON.stringify({ model, cases: results, diversityOk }, null, 2)); console.log('结果已写入', outPath); } catch (e) { console.log('写结果失败', e.message); }

const pass = okAll.length === results.length && okAll.length > 0 && diversityOk;
console.log(pass ? '生成链路可用 ✅' : '生成链路不达标 ❌');
process.exit(pass ? 0 : 1);
