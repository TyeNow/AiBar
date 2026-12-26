/**
 * Vbeta-fix6 真机回归（老师第三组截图）。
 *
 * 截图里的题是「平行板电场中带电粒子运动」：原题示意图是上下两条极板 +
 * 两条虚线抛物线，纯二维；AI 却生成了 3D 徽标、画面只剩一块棕色板，
 * 参数区还凭空多出「重力 g 9.80」（题干明写「不计…重力」）和「初始角 θp 35°」
 * （题干写「沿垂直于电场方向射入」），实时读数 t = 99.08 s 与 P/Q 运动时间
 * 0.17 / 0.06 s 完全脱节。
 *
 * 这里把那道题的模型输出喂进**生产链路**（parse → 二次校验 → SVG → 读数），
 * 断言三处都修好，而不是只检查源码里有没有某句话。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const dist = (p) => require(path.join(root, 'dist-electron', p));

const SCENE = dist('shared/lab-scene.js');
const PLANE = dist('shared/lab-plane.js');
const RESCUE = dist('shared/lab-scene-rescue.js');
const SIM = dist('shared/lab-sim.js');

/** 复刻截图：模型算对了读数，但视图判成 3D，画面是「一块板 + 几根彩线」的空壳 */
const screenshotShell = () => ({
  version: 1,
  title: '平行板电场中带电粒子运动',
  subject: 'physics',
  brief: '质量相同的两个带电粒子垂直射入匀强电场，比较它们的运动时间、电势能变化、电荷量和动能增量',
  principle: '带电粒子在匀强电场中做类平抛运动，不计粒子间的相互作用及重力',
  hint: '调节板长观察运动时间',
  view: '3d',
  params: [
    { key: 'L', label: '板长 L', min: 0.2, max: 3, step: 0.1, def: 1, unit: 'm' },
    // 下面两个是老师截图里凭空多出来的参数
    { key: 'g', label: '重力 g', min: 9.6, max: 9.8, step: 0.01, def: 9.8, unit: 'm/s²' },
    { key: 'th', label: '初始角 θp', min: 0, max: 90, step: 1, def: 35, unit: '°' },
  ],
  objects: [
    { kind: 'box', at: [0, 0, 0], label: '板长 L' },
    { kind: 'curve', at: [0, 1, 0], label: '轨迹' },
    { kind: 'line', at: [0, 0, 0], to: [0, 2, 0] },
    { kind: 'line', at: [1, 0, 0], to: [2, 0, 0] },
  ],
  readouts: [
    { label: 'P粒子运动时间', expr: '0.17', unit: 's' },
    { label: 'Q粒子运动时间', expr: '0.06', unit: 's' },
  ],
});

function fullChain(raw, label) {
  const p = SCENE.parseLabSceneSpec(JSON.stringify(raw), { requireRich: true, rescuePlane: true });
  assert.equal(p.ok, true, `${label} 解析失败：${p.ok ? '' : p.reason}`);
  const recheck = SCENE.validateLabSceneSpec(p.spec, { strictVars: true, requireRich: true });
  assert.equal(recheck.ok, true, `${label} 主进程二次校验失败：${recheck.ok ? '' : recheck.reason}`);
  return recheck.spec;
}

test('E组｜参数按题剔除：「不计重力」不给 g，「垂直射入」不给初始角', () => {
  const r = RESCUE.pruneSceneParams(screenshotShell());
  assert.deepEqual(r.dropped.sort(), ['初始角 θp', '重力 g'].sort(),
    '两个凭空造的量都要被剔除');
  const keys = r.scene.params.map((p) => p.key);
  assert.ok(keys.includes('L'), '题目真实存在的「板长 L」必须保留');
  assert.ok(!keys.includes('g') && !keys.includes('th'), 'g / th 不能留在参数区');
  // 反面：肯定语境（自由落体）不该被误删
  const freeFall = {
    title: '自由落体', brief: '小球从高处自由下落', principle: 'v = g*t，重力不可忽略',
    params: [{ key: 'g', label: '重力加速度 g', def: 9.8 }],
  };
  assert.deepEqual(RESCUE.pruneSceneParams(freeFall).dropped, [], '肯定语境不能误删');
});

test('E组｜平面轨迹题的 3D 空壳被本地改成可拖 2D 极板图', () => {
  const spec = fullChain(screenshotShell(), '平行板电场题');
  assert.equal(spec.view, '2d', '必须改成 2D，不能再顶着 3D 徽标');
  const plane = spec.plane;
  const ids = plane.elements.map((e) => e.id);
  assert.ok(ids.includes('top') && ids.includes('bot'), '上下两块极板都要画出来');
  assert.ok(ids.includes('p0') && ids.includes('q0'), 'P / Q 两个粒子都要在图上');
  assert.equal(plane.wires.length, 2, '两条打到同一点的轨迹');
  assert.ok(plane.draggables.length >= 1, '必须有可拖对象');
  assert.ok(plane.animation && plane.animation.param, '必须有动画（老师要求）');

  const params = Object.fromEntries(spec.params.map((p) => [p.key, p.def]));
  const svg = PLANE.renderPlaneSvg(plane, params, 0);
  assert.match(svg, /^<svg /, '必须生成本地 SVG');
  assert.equal([...svg.matchAll(/data-element-id="/g)].length, plane.elements.length,
    '每个元件都要真的画出来');
  assert.ok((svg.match(/<\w/g) || []).length > 10, 'SVG 不能是空壳');
  assert.doesNotMatch(svg, /NaN|undefined|Infinity|<sub|<script/, '画面里不能有非法值或 HTML 残留');

  const ro = SIM.sceneReadouts(spec, params, [], 0);
  assert.ok(ro.some((r) => r.label.includes('P粒子')), '模型算好的 P 粒子读数要保留');
});

test('E组｜参数区不再出现凭空造的重力 / 初始角', () => {
  const spec = fullChain(screenshotShell(), '平行板电场题');
  const labels = spec.params.map((p) => p.label).join(' ');
  assert.doesNotMatch(labels, /重力|初始角/, `参数区仍有多余量：${labels}`);
  assert.match(labels, /板长/, '题目给的量要保留');
});

test('E组｜读数与 HUD 的时间折叠到动画周期内，不再出现 t = 99.08 s', () => {
  assert.equal(PLANE.sceneTimeSpan({ animation: { dur: 5 } }), 5);
  assert.equal(PLANE.sceneTimeSpan({ animation: null }), 4, '没有动画时给默认周期');
  const span = PLANE.sceneTimeSpan({ animation: { dur: 5 } });
  const phase = PLANE.scenePhaseTime(99.08, span);
  assert.ok(phase >= 0 && phase < span, `相位必须落在 [0, ${span})，实际 ${phase}`);
  assert.ok(phase < 5, '老师不会再看到 99 秒这种和题目量级脱节的数');
  // 循环内仍随时间推进，不是恒为 0
  assert.notEqual(PLANE.scenePhaseTime(1.2, span), PLANE.scenePhaseTime(2.4, span));
});

test('E组｜上游提示词覆盖平面轨迹判定与参数保真，首行指纹已递增', () => {
  const ipc = read('src/main/ipc.ts');
  const hint = ipc.slice(ipc.indexOf('const SCENE_VIEW_HINT'), ipc.indexOf("].join('\\n');"));
  assert.match(hint, /Vbeta-fix11 场景规范补充/, '首行递增刷新云端同题缓存');
  assert.match(hint, /平行板电场/, '平面图判定要写进下发规范');
  assert.match(hint, /参数必须按题取/, '参数保真要写进下发规范');
  const prompt = PLANE.planePromptSection();
  assert.match(prompt, /平行板电场/);
  assert.match(prompt, /参数也按题取/);
});

test('E组｜提速链路接线：同题秒回、社区短超时、总预算收紧', () => {
  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /sceneResultCache\.get\(questionKey\)/);
  assert.match(ipc, /cacheSceneResult\(questionKey/, '成功结果写回缓存（fix7 统一治理入口）');
  assert.match(ipc, /MAX_TOTAL_MS = 55_000/, '总预算由 90 秒收紧');
  assert.match(ipc, /Math\.min\(35_000, remainingMs\)/, '单轮上限由 60 秒收紧');
  assert.match(ipc, /case 'open-lab': \{[\s\S]{0,120}handleOpenLab\(deps, true\)/,
    '「重新读题」必须能强制绕过缓存');
  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /, 800,/, '社区查询不再串行白等 3 秒');
  assert.match(ai, /Math\.min\(35_000, Math\.round/);
});
