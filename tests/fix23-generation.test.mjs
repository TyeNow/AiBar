/**
 * fix23 回归（桌面端）：社区优先 / 隐私开关 / 生成链路缺陷 / 稳定题目键。
 *
 * 实证来源：线上 scene_cache 的 4 条真实生成记录，云端判「成功」并写用量，
 * 桌面端 requireRich 却 3 条全打回。本组测试把这些真缺陷钉死：
 *  ① line 的 from/to 写法不再被整根丢弃；
 *  ② 方程 / 选项类结论不再被当成乱码丢掉，但写坏的表达式仍要丢；
 *  ③ 实体够用时多余 label 改为自动收起，不再整份打回重跑模型；
 *  ④ 同题指纹用截图感知哈希，重试提示与截图字节不再改变指纹。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const nodeRequire = createRequire(import.meta.url);
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const dist = (rel) => nodeRequire(path.join(root, 'dist-electron', rel));
const lab = dist('shared/lab-scene.js');
const keys = dist('main/question-key.js');

const scene = (objects, readouts, extra = {}) => JSON.stringify({
  title: '测试题', subject: 'physics', brief: 'b', principle: 'p', hint: 'h',
  params: [{ key: 'I', label: 'I', min: -2, max: 2, step: 0.1, def: 1 }],
  objects, readouts, ...extra,
});

/* ---------------------------------------- ① line 的 from/to 真 bug */
test('line 支持 from/to（与 arrow 对称），不再整根丢弃', () => {
  const raw = scene(
    [
      { kind: 'line', from: [0, 0, 0], to: ['I', 1, 0] },
      { kind: 'sphere', r: 0.2, at: [1, 0, 0] },
      { kind: 'box', size: [1, 1, 1], at: [0, 1, 0] },
      { kind: 'arrow', from: [0, 0, 0], to: [1, 0, 0] },
    ],
    [{ label: 'a', expr: 'I*2' }, { label: 'b', expr: 'I+1' }],
  );
  const r = lab.parseLabSceneSpec(raw, { requireRich: true });
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  const line = r.spec.objects.find((o) => o.kind === 'line');
  assert.equal(line.points.length, 2, 'from/to 应归一成两点线段');
  assert.deepEqual(line.points[0], [0, 0, 0]);
});

test('line 的 points 写法不受影响；from/to 缺一半仍丢弃', () => {
  const ok = lab.parseLabSceneSpec(scene(
    [{ kind: 'line', points: [[0, 0, 0], [1, 1, 0], [2, 0, 0]] }], [],
  ), { requireRich: false });
  assert.equal(ok.ok, true);
  const bad = lab.parseLabSceneSpec(scene(
    [{ kind: 'line', from: [0, 0, 0] }], [],
  ), { requireRich: false });
  assert.equal(bad.ok, false);
});

/* ---------------------------------------- ② 结论读数 */
test('方程 / 选项 / 中文结论保留为文字读数，不参与计算', () => {
  const raw = scene(
    [
      { kind: 'sphere', r: 0.2 }, { kind: 'box', size: [1, 1, 1] },
      { kind: 'plane', size: [2, 0.1, 2] }, { kind: 'arrow', from: [0, 0, 0], to: [1, 0, 0] },
    ],
    [
      { label: '圆方程', expr: '(x-2)^2+(y+1)^2=r^2' },
      { label: '切线斜率', expr: '-3,3,-1/3,1/3' },
      { label: '方向', expr: '垂直纸面向里' },
      { label: '电流', expr: 'I*2' },
      { label: '二倍', expr: 'I+1' },
    ],
  );
  const r = lab.parseLabSceneSpec(raw, { requireRich: true });
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.spec.readouts.length, 5, '三条结论都不能丢');
  const eq = r.spec.readouts.find((x) => x.label === '圆方程');
  assert.ok(eq.text, '方程应转成静态文字读数');
  assert.equal(eq.text.when, '1', '恒真条件，每帧显示原文');
  assert.match(eq.text.yes, /r\^2/);
  assert.ok(r.warnings.some((w) => /文字结论/.test(w)));
});

test('写坏的表达式（sin(）仍然必须丢，不能当结论显示成乱码', () => {
  const raw = scene(
    [
      { kind: 'cylinder', r: 0.1, h: 2 }, { kind: 'ring', at: [0, 0, 0], r: 1 },
      { kind: 'glyph', at: [0, 0, 0], symbol: '×' },
    ],
    [{ label: '电流', expr: 'I' }, { label: '坏读数', expr: 'sin(' }, { label: '二倍', expr: '2*I' }],
  );
  // 这里只验「读数容错」，与几何丰富度无关，用宽容解析避免被其它门槛干扰
  const r = lab.parseLabSceneSpec(raw, { requireRich: false });
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.equal(r.spec.readouts.length, 2);
  assert.ok(r.warnings.some((w) => /已忽略/.test(w)));
});

/* ---------------------------------------- ③ label 自动收起 */
test('实体达标时多余 label 自动收起，不再整份打回重跑模型', () => {
  const raw = scene(
    [
      { kind: 'sphere', r: 0.2 }, { kind: 'box', size: [1, 1, 1] },
      { kind: 'plane', size: [2, 0.1, 2] }, { kind: 'arrow', from: [0, 0, 0], to: [1, 0, 0] },
      ...Array.from({ length: 20 }, (_, i) => ({ kind: 'label', text: `L${i}`, at: [i, 0, 0] })),
    ],
    [{ label: 'a', expr: 'I*2' }, { label: 'b', expr: 'I+1' }],
  );
  const r = lab.parseLabSceneSpec(raw, { requireRich: true });
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  assert.ok(r.warnings.some((w) => /自动收起/.test(w)));
  assert.ok(r.spec.objects.filter((o) => o.kind === 'label').length < 20);
});

test('纯线/箭头示意图仍被 requireRich 打回（几何质量底线不放水）', () => {
  const raw = scene(
    [
      ...Array.from({ length: 6 }, (_, i) => ({ kind: 'line', points: [[0, i, 0], [1, i, 0]] })),
      { kind: 'arrow', from: [0, 0, 0], to: [0, 1, 0] },
    ],
    [{ label: 'a', expr: 'I*2' }, { label: 'b', expr: 'I+1' }],
  );
  assert.equal(lab.parseLabSceneSpec(raw, { requireRich: true }).ok, false);
});

/* ---------------------------------------- ④ 稳定题目键 */
test('dHash：同一张图稳定；局部像素扰动不翻盘；大面积变化会变', () => {
  const mk = (fn) => {
    const w = 10, h = 8, b = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const v = fn(x, y);
      const i = (y * w + x) * 4;
      b[i] = v; b[i + 1] = v; b[i + 2] = v; b[i + 3] = 255;
    }
    return keys.dHashFromBitmap(b, w, h);
  };
  const base = (x, y) => (x < wFloor(y) ? 20 : 220);
  function wFloor(y) { return 3 + (y % 3); }
  const a = mk(base);
  assert.equal(a, mk(base), '同一张图必须稳定');
  const noisy = mk((x, y) => (x < wFloor(y) ? 20 : 220) + (x === 9 && y === 7 ? 8 : 0));
  assert.equal(a, noisy, '单个像素的小扰动不应改变低频结构哈希');
  const flipped = mk((x, y) => (x < wFloor(y) ? 220 : 20));
  assert.notEqual(a, flipped, '画面整体反转应视为不同题目');
});

test('坏截图路径返回空串，不让生成失败', () => {
  assert.equal(keys.questionKeyFromScreenshot('/not/exist/xxx.png'), '');
});

/* ---------------------------------------- ⑤ 生成链路接线 */
test('runAiScene：社区优先 / 稳定 text / retryHint / 稳定题目键 / 总耗时预算', () => {
  const ipc = read('src/main/ipc.ts');
  const cloud = ipc.slice(ipc.indexOf('if (cloudReady)'), ipc.indexOf('if (!hasKey)'));
  assert.match(cloud, /questionKeyFromScreenshot/, '必须用感知哈希算稳定题目键');
  assert.match(cloud, /questionKey,/, '题目键要传给云端');
  /**
   * fix23 护栏：不得再发**整段 3D 生成指令**（云端 buildSceneUserPrompt 里已有一份，
   * 会重复拼两遍，第二轮还夹着失败原因，模型看到两套自相矛盾的要求）。
   *
   * Vbeta-fix1 的演进：text 固定为 SCENE_VIEW_HINT —— 只含「按题判断 2D/3D + 平面 DSL」，
   * 云端 system 里没有这部分，所以不构成重复；而线上服务端代码不在这个 EXE 内，
   * 场景提示词要能生效，桌面端只能借 text 这个字段把它带过去。
   */
  assert.match(cloud, /text: SCENE_VIEW_HINT/, '2D 规范必须随 scene 请求下发');
  assert.doesNotMatch(cloud, /text:\s*buildSceneSystemPrompt|text:\s*buildSceneUserPrompt/);
  const hintDef = ipc.slice(ipc.indexOf('const SCENE_VIEW_HINT'), ipc.indexOf('const SCENE_VIEW_HINT') + 500);
  assert.doesNotMatch(hintDef, /≥4 实体|展开后至少 4 个实体/, '补充文本不得重复 3D 硬规则');
  assert.match(cloud, /retryHint/, '重试原因必须走独立字段');
  assert.match(cloud, /MAX_TOTAL_MS/, '必须有总耗时预算');
  assert.match(cloud, /宽容解析|lenient/, '要把解析层丢弃明细回灌模型');
  assert.match(cloud, /communityHit/, '社区命中要标注「未调用模型」');
});

test('ai-service：社区查询在生成之前；上传与匿名事件都由开关把门', () => {
  const a = read('src/main/ai-service.ts');
  const gen = a.indexOf('/api/v1/generate');
  const lookup = a.indexOf('/api/community/lookup');
  assert.ok(lookup >= 0 && lookup < gen, '社区查询必须先于上游生成');
  assert.match(a, /s\.communityFirst !== false/, '社区优先默认开');
  assert.match(a, /s\.shareQuestionSamples !== true/, '上传样本默认关');
  assert.match(a, /s\.telemetryOptIn !== true/, '匿名收集默认关');
  assert.match(a, /communityHit: true/, '命中要明确回传');
  assert.match(a, /randomUUID/, '匿名 ID 与账号无关');
});

/* ---------------------------------------- ⑥ 设置页与三层契约 */
test('设置页三个开关：社区优先 / 同意上传题目样本 / 匿名用户信息收集', () => {
  const g = read('src/renderer/components/settings/GeneralGroup.tsx');
  assert.match(g, /解题时优先从社区获得/);
  assert.match(g, /同意上传题目样本/);
  assert.match(g, /匿名用户信息收集/);
  assert.match(g, /communityFirst !== false/);
  assert.match(g, /shareQuestionSamples === true/);
  assert.match(g, /telemetryOptIn === true/);
  assert.match(g, /撤回我贡献的样本/, '必须给一条可反悔的路');
});

test('撤回通道走完整三层契约（types → preload → ipc → ai-service）', () => {
  const t = read('src/shared/types.ts');
  assert.match(t, /CLOUD_COMMUNITY_WITHDRAW: 'aibar:cloud:community-withdraw'/);
  const wl = t.slice(t.indexOf('export const INVOKE_CHANNELS'), t.indexOf('export const EVENT_CHANNELS'));
  assert.match(wl, /IPC\.CLOUD_COMMUNITY_WITHDRAW,/);
  assert.match(t, /communityWithdraw\(\): Promise<number>/);
  assert.match(read('src/preload/preload.ts'), /ipcRenderer\.invoke\(IPC\.CLOUD_COMMUNITY_WITHDRAW\)/);
  assert.match(read('src/main/ipc.ts'), /IPC\.CLOUD_COMMUNITY_WITHDRAW/);
});

test('Settings 三个字段有明确默认值口径，且没有第二个「匿名收集」字段', () => {
  const t = read('src/shared/types.ts');
  assert.match(t, /communityFirst\?: boolean/);
  assert.match(t, /shareQuestionSamples\?: boolean/);
  assert.match(t, /anonymousId\?: string/);
  assert.doesNotMatch(t, /anonymousTelemetry\?: boolean/, '遥测只保留 telemetryOptIn 一个字段');
});
