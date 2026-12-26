/**
 * 验证「图解标记契约」：真实视觉模型到底会不会输出 data-frame / data-part / data-layer。
 *
 * ## 为什么必须先验这个
 *
 * 提示词里定了三套交互标记，前端正照着它们做控件。
 * 如果模型从来不肯输出这些标记，前端就是空转 —— 老师点面板上什么都没有。
 *
 * ## 三个用例，一道题只验一种标记
 *
 * 第一版拿「正四棱锥」一道题要求三种标记全出现，结果误判成"模型不认"：
 * 那道题本来就没有动点、没有多个力，模型按规则不装那两种是**正确**的。
 * 所以必须一题一验：
 *   - solid  → 立体几何 → 期望 data-part / data-explode
 *   - moving → 动点最值 → 期望 data-frame
 *   - forces → 受力分析 → 期望 data-layer
 *
 * 用法：
 *   node scripts/verify-diagram-contract.cjs               # 跑全部三个用例
 *   node scripts/verify-diagram-contract.cjs --case moving # 只跑一个
 *   node scripts/verify-diagram-contract.cjs --image x.png # 带截图（视觉链路）
 *
 * 退出码：全部通过 0，有失败 1。
 */
const fs = require('node:fs');
const path = require('node:path');

const APPDATA = process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming');
const settings = JSON.parse(fs.readFileSync(path.join(APPDATA, 'aibar', 'settings.json'), 'utf8'));

const vision = settings.visionApi || {};
const baseUrl = (vision.baseUrl || settings.baseUrl || '').replace(/\/+$/, '');
const apiKey = vision.apiKey || settings.apiKey;
const model = vision.model || settings.model;

if (!baseUrl || !apiKey || !model) {
  console.error('❌ 模型配置不全：', { baseUrl: !!baseUrl, apiKey: !!apiKey, model });
  process.exit(1);
}

// 用编译产物里的真实提示词，保证验的就是线上那一份
const { buildDiagramSvgSystemPrompt, buildDiagramSvgUserPrompt } = require(
  path.join(__dirname, '..', 'dist-electron', 'main', 'diagram-prompt.js'),
);

const system = buildDiagramSvgSystemPrompt('math');
const userIntro = buildDiagramSvgUserPrompt('math');

const CASES = {
  solid: {
    label: '立体几何 → 应该拆件',
    question: '题目：正四棱锥 P-ABCD，底面边长 AB = 4，侧棱 PA = 5。（只画图，不要给答案。）',
    expect: ['data-part', 'data-explode'],
  },
  moving: {
    label: '动点最值 → 应该出关键帧',
    question:
      '题目：点 P 在以 AB 为直径的半圆上运动，AB = 10，P 从 A 沿弧移到 B。求 △PAB 面积的最大值。（只画图，不要给答案。）',
    expect: ['data-frame'],
  },
  forces: {
    label: '受力分析 → 应该分层',
    question:
      '题目：质量 m 的物块静止在倾角 θ 的斜面上，受重力、支持力、静摩擦力三个力。（只画受力图，不要给答案。）',
    expect: ['data-layer'],
  },
};

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const caseName = arg('--case', 'all');
const imagePath = arg('--image', null);
const selected = caseName === 'all' ? Object.keys(CASES) : [caseName];

if (selected.some((k) => !CASES[k])) {
  console.error(`未知用例：${caseName}。可用：${Object.keys(CASES).join(', ')}、all`);
  process.exit(1);
}

function imagePart() {
  if (!imagePath || !fs.existsSync(imagePath)) return null;
  const b64 = fs.readFileSync(imagePath).toString('base64');
  const ext = (path.extname(imagePath).slice(1) || 'png').toLowerCase();
  return { type: 'image_url', image_url: { url: `data:image/${ext};base64,${b64}` } };
}

async function runCase(name) {
  const c = CASES[name];
  const parts = [{ type: 'text', text: `${userIntro}\n\n${c.question}` }];
  const img = imagePart();
  if (img) parts.push(img);

  const t0 = Date.now();
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: parts },
      ],
      temperature: 0.4,
      max_tokens: 4096,
    }),
    signal: AbortSignal.timeout(240_000),
  });

  if (!res.ok) {
    console.log(`\n━━━ ${name} ❌ HTTP ${res.status}：${(await res.text()).slice(0, 300)}`);
    return false;
  }

  const raw = (await res.json()).choices?.[0]?.message?.content ?? '';
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  fs.writeFileSync(path.join(__dirname, '..', `.diagram-sample-${name}.txt`), raw, 'utf8');

  const hit = (k) => new RegExp(`${k}\\s*=`).test(raw);
  const allMarkers = ['data-part', 'data-explode', 'data-frame', 'data-layer', 'data-step'].filter(hit);
  const isSvg = /```svg[\s\S]*?<\/svg>/.test(raw);
  const noAnswer = !/(答案是|解得|选\s*[ABCD])/m.test(raw);

  console.log(`\n━━━ ${name}（${c.label}）${raw.length} 字符 / ${secs}s ━━━`);
  console.log(`  输出 SVG            ${isSvg ? '✅' : '❌'}`);
  console.log(`  未给答案            ${noAnswer ? '✅' : '❌'}`);
  for (const k of c.expect) {
    console.log(`  期望 ${k.padEnd(14)} ${hit(k) ? '✅' : '❌ 缺失'}`);
  }
  console.log(`  实际出现的标记：${allMarkers.join(', ') || '（无）'}`);

  const ok = c.expect.every(hit) && isSvg && noAnswer;
  console.log(`  → ${ok ? '✅ 通过' : '❌ 不通过'}`);
  return ok;
}

(async () => {
  console.log(`模型：${model}`);
  console.log(`接口：${baseUrl}`);
  console.log(`输入：${imagePath ? '文字 + 截图 ' + imagePath : '纯文字'}`);
  console.log(`用例：${selected.join(', ')}`);
  console.log('调用中…（每个用例最长 240s）');

  let pass = 0;
  for (const name of selected) {
    try {
      if (await runCase(name)) pass += 1;
    } catch (e) {
      console.log(`\n━━━ ${name} ❌ 调用失败：${e.message}`);
    }
  }

  console.log(`\n════ 结果：${pass}/${selected.length} 个用例通过 ════`);
  process.exit(pass === selected.length ? 0 : 1);
})();
