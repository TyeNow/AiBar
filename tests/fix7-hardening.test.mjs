/**
 * Vbeta-fix7 自主排查回归：把「梳理阶段复现出来的真实缺陷」固化成断言。
 *
 * 这些不是静态接线检查，而是直接调用产品真实代码复现老师会遇到的行为：
 *  - 参数保真被题干里的字母误导；
 *  - 正常 3D 电场题被强改成 2D 极板图；
 *  - 读数/参数 label 污染题型判定；
 *  - 同题秒回缓存没有容量、过期项与配置指纹约束。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// question-key.ts 顶层 import electron；这里只用到纯函数 dHashFromBitmap，
// 给一个最小 nativeImage 桩即可，不需要真的 Electron 运行时
const origLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return { nativeImage: { createFromPath: () => ({ isEmpty: () => false }) } };
  return origLoad.call(this, request, parent, isMain);
};
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const SCENE = require(path.join(root, 'dist-electron', 'shared', 'lab-scene.js'));
const RESCUE = require(path.join(root, 'dist-electron', 'shared', 'lab-scene-rescue.js'));
const PLANE = require(path.join(root, 'dist-electron', 'shared', 'lab-plane.js'));
const QKEY = require(path.join(root, 'dist-electron', 'main', 'question-key.js'));
const ipcSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc.ts'), 'utf8');

const chain = (raw) => SCENE.parseLabSceneSpec(JSON.stringify(raw), { requireRich: true, rescuePlane: true });

/* ---------------------------------------------------------------- P0-1 参数保真 */

test('fix7｜题干里出现字母 g 不该被当成「表达式引用了 g」', () => {
  const raw = {
    version: 1, title: '带电粒子在电场中的运动', subject: 'physics',
    brief: '不计粒子重力；文中用 g 表示重力加速度符号（仅文字说明，不是变量）。沿垂直于电场方向射入。',
    principle: '', hint: '', view: '3d',
    params: [
      { key: 'L', label: '板长 L', min: 0.2, max: 2, step: 0.01, def: 1, kind: 'value' },
      { key: 'g', label: '重力 g', min: 0, max: 20, step: 0.1, def: 9.8, kind: 'value' },
      { key: 'th', label: '初始角 θp', min: 0, max: 90, step: 1, def: 35, kind: 'angle' },
    ],
    readouts: [{ label: '运动时间', expr: '0.17*L', unit: 's' }],
    objects: [{ kind: 'box' }, { kind: 'curve' }],
  };
  const p = RESCUE.pruneSceneParams(raw);
  const keys = p.scene.params.map((x) => x.key);
  assert.ok(!keys.includes('g'), '题干里的字母 g 不能保住「重力 g」参数');
  assert.ok(!keys.includes('th'), '垂直射入题不能给初始角');
  assert.ok(keys.includes('L'), '题目真实给的板长要留着');
  assert.ok(p.dropped.length >= 2, '要如实报告剔除了哪些无关参数');
});

test('fix7｜读数表达式真引用了 g 时必须保留，不能为了保真弄丢读数', () => {
  const raw = {
    version: 1, title: '重力场中的运动', subject: 'physics',
    brief: '不计空气阻力，但读数需要用到 g。', principle: '', hint: '', view: '3d',
    params: [
      { key: 'g', label: '重力加速度 g', min: 0, max: 20, step: 0.1, def: 9.8 },
      { key: 't', label: '时间 t', min: 0, max: 10, step: 0.1, def: 1 },
    ],
    readouts: [{ label: '下落距离', expr: '0.5*g*t*t', unit: 'm' }],
    objects: [{ kind: 'sphere' }, { kind: 'box' }, { kind: 'curve' }, { kind: 'ring' }],
  };
  const p = RESCUE.pruneSceneParams(raw);
  assert.ok(p.scene.params.some((x) => x.key === 'g'),
    '表达式引用的变量必须保留，宁可多一个滑块也不能让读数整条消失');
});

test('fix7｜读数 label 里的自由文本也不能冒充变量引用', () => {
  const raw = {
    version: 1, title: '平行板电场', subject: 'physics',
    brief: '不计重力，粒子垂直射入两平行板间。', principle: '', hint: '', view: '2d',
    params: [
      { key: 'g', label: '重力 g', min: 0, max: 20, step: 0.1, def: 9.8 },
      { key: 'L', label: '板长 L', min: 0.2, max: 2, step: 0.01, def: 1 },
    ],
    readouts: [{ label: '根据 g 估算的运动时间', expr: '0.17*L' }],
    plane: { elements: [], wires: [], draggables: [], readouts: [], animation: null },
  };
  const p = RESCUE.pruneSceneParams(raw);
  assert.ok(!p.scene.params.some((x) => x.key === 'g'),
    '读数名称里写了 g 不等于表达式引用了 g');
});

/* ---------------------------------------------------------------- P0-2 视图保真 */

test('fix7｜普通 3D 电场题不能被强改成 2D 极板轨迹图', () => {
  const raw = {
    version: 1,
    title: '空间匀强电场中带电小球的受力分析（立体）',
    subject: 'physics',
    brief: '空间匀强电场中带电小球的受力分析，观察三维受力；电场中还有边界与辅助线。',
    principle: '库仑定律与矢量合成', hint: '旋转视角观察', view: '3d',
    params: [{ key: 'q', label: '电荷量 q', min: 0, max: 10, step: 0.1, def: 1 }],
    objects: [
      { kind: 'sphere', at: [0, 0, 0], r: 0.5, label: '小球' },
      { kind: 'box', at: [1, 0, 0], label: '边界' },
      { kind: 'plane', at: [0, 1, 0], size: [2, 2, 0.05], label: '场源面' },
      { kind: 'line', at: [0, 2, 0], points: [[0, 0, 0], [1, 1, 1]], label: '辅助线' },
    ],
    readouts: [{ label: '电场力', expr: 'q*2' }, { label: '合力', expr: 'q*3' }],
  };
  const r = chain(raw);
  assert.equal(r.ok, true, `3D 场景应当可解析：${r.ok ? '' : r.reason}`);
  if (r.ok) {
    assert.equal(r.spec.view, '3d', '★ 有实质 3D 实体的电场题必须保持 3D');
    assert.ok(!r.warnings.some((w) => /平行板电场轨迹图/.test(w)),
      '不能给立体题套平行板兜底图');
  }
});

test('fix7｜真平行板偏转轨迹题仍然要被救成 2D 极板图（不能修坏 fix6）', () => {
  const raw = {
    version: 1, title: '平行板电场中带电粒子的运动', subject: 'physics',
    brief: '质量相同的两个带电粒子 P、Q 以相同速度沿垂直于电场方向射入两平行板间的匀强电场，P 从两极板正中央射入，Q 从下极板边缘处射入，最后打在上极板同一点。不计粒子间的相互作用及重力。',
    principle: '类平抛', hint: '', view: '3d',
    params: [
      { key: 'L', label: '板长 L', min: 0.2, max: 2, step: 0.01, def: 1 },
      { key: 'g', label: '重力 g', min: 0, max: 20, step: 0.1, def: 9.8 },
    ],
    objects: [{ kind: 'box' }, { kind: 'curve' }],
    readouts: [{ label: 'P 运动时间', expr: '0.17*L' }],
  };
  const r = chain(raw);
  assert.equal(r.ok, true, `截图题仍要能生成：${r.ok ? '' : r.reason}`);
  if (r.ok) {
    assert.equal(r.spec.view, '2d');
    assert.ok(!r.spec.params.some((p) => /重力/.test(p.label)));
    const labels = (r.spec.plane.elements || []).map((e) => String(e.label || ''));
    assert.ok(labels.some((l) => /上极板/.test(l)) && labels.some((l) => /下极板/.test(l)));
  }
});

test('fix7｜读数 / 参数 label 不参与题型判定（避免模型自带标签污染）', () => {
  const raw = {
    title: '点电荷周围的等势面',
    brief: '观察点电荷周围等势面的分布规律',
    principle: '', hint: '', view: '3d',
    params: [{ key: 'q', label: '电荷量 q' }],
    readouts: [{ label: '极板间距 d', expr: 'q*2' }],
    objects: [{ kind: 'sphere' }, { kind: 'box' }, { kind: 'curve' }, { kind: 'ring' }],
  };
  assert.equal(RESCUE.classifyPlane(raw), null,
    '题干里没有平面电场信号，读数名里写了「极板」也不能判成 field');
});

/* ---------------------------------------------------------------- P1 缓存健壮性 */

test('fix7｜同题秒回缓存有容量上限、写入时清理过期项', () => {
  assert.match(ipcSrc, /SCENE_CACHE_MAX/, '缓存必须有条目上限');
  assert.match(ipcSrc, /cacheSceneResult\(/, '写入要走统一的容量/过期治理函数');
  assert.match(ipcSrc, /sceneResultCache\.size >= SCENE_CACHE_MAX/, '超限时淘汰最旧条目');
  assert.match(ipcSrc, /now - v\.at >= SCENE_CACHE_TTL_MS/, '写入时清理不再访问的过期项');
});

test('fix7｜生成配置变了必须让旧缓存失效', () => {
  assert.match(ipcSrc, /sceneConfigSignature/, '缓存要记录生成时的配置指纹');
  assert.match(ipcSrc, /cached\.sig === sceneConfigSignature\(s\)/,
    '命中前比对配置指纹，换 Key / 换网关不能秒回旧结果');
});

/* ---------------------------------------------------------------- P2 小边界 */

test('fix7｜digits 写成字符串数字时不丢显示精度', () => {
  const raw = {
    version: 1, title: '函数图像', subject: 'math',
    brief: '观察二次函数', principle: '', hint: '', view: '2d',
    params: [{ key: 'a', label: 'a', min: -3, max: 3, step: 0.1, def: 1 }],
    readouts: [],
    plane: {
      elements: [{ id: 'ax', kind: 'axis', at: [480, 300] }],
      wires: [],
      draggables: [{ id: 'h', kind: 'handle', param: 'a', track: [300, 80, 660, 80] }],
      params: [],
      readouts: [{ label: 'f(2)', expr: 'a*4', digits: '3' }],
      animation: null,
    },
  };
  const r = chain(raw);
  assert.equal(r.ok, true, `场景应可解析：${r.ok ? '' : r.reason}`);
  if (r.ok) {
    assert.equal(r.spec.plane.readouts[0].digits, 3, 'digits 的字符串数字要被接受');
  }
});

test('fix7｜时间归一化对非法输入不产生 NaN / Infinity 之外的新问题', () => {
  assert.equal(PLANE.scenePhaseTime(99.08, 5), 4.079999999999998);
  assert.equal(PLANE.scenePhaseTime(Number.POSITIVE_INFINITY, 5), Number.POSITIVE_INFINITY,
    '非有限时间原样返回，由上层 rAF 保证不会传入');
  assert.ok(PLANE.sceneTimeSpan(null) > 0);
});

/* ---------------------------------------------------------------- 第二轮：符号库与题目指纹 */

test('fix7｜提示词里列出的驼峰符号必须真的能识别', () => {
  for (const k of ['dcSource', 'acSource', 'solarCell', 'switchClosed', 'knifeSwitch', 'pushButton']) {
    assert.equal(PLANE.normalizeSymbolKind(k), k, `★ 驼峰符号 ${k} 不能被小写化洗掉`);
  }
  assert.equal(PLANE.normalizeSymbolKind('dcsource'), 'dcSource', '小写写法也要认');
  assert.equal(PLANE.normalizeSymbolKind('planeMirror'), 'mirror', '驼峰别名要能命中');
  assert.equal(PLANE.normalizeSymbolKind('lightRay'), 'ray');
  assert.equal(PLANE.normalizeSymbolKind('inclinePlane'), 'incline');
});

test('fix7｜跨学科 2D 符号能画出可用图，不再整题失败', () => {
  const raw = {
    version: 1, title: '电解氯化铜与等高线判读', subject: 'chemistry',
    brief: '观察电解池两极产物，并对照等高线', principle: '电解原理', hint: '', view: '2d',
    params: [{ key: 'U', label: '电压 U', min: 1, max: 12, step: 0.1, def: 6 }],
    plane: {
      elements: [
        { id: 'bat', kind: 'battery', at: [140, 310], label: '电源' },
        { id: 'a', kind: 'electrode', at: [400, 200], label: '阳极' },
        { id: 'c', kind: 'electrode', at: [400, 420], label: '阴极' },
        { id: 'mp', kind: 'contour', at: [700, 300], label: '等高线' },
        { id: 'pl', kind: 'plate', at: [200, 120], to: [160, 0], label: '极板' },
      ],
      wires: [],
      draggables: [{ id: 'h', kind: 'handle', param: 'U', track: [300, 100, 660, 100] }],
      readouts: [{ label: '电流', expr: 'U/10' }],
      animation: null,
    },
  };
  const r = chain(raw);
  assert.equal(r.ok, true, `跨学科 2D 场景应可解析：${r.ok ? '' : r.reason}`);
  if (r.ok) {
    assert.equal(r.spec.plane.elements.length, 5, '五个元件一个都不能丢');
    const svg = PLANE.renderPlaneSvg(r.spec.plane, { U: 6 }, 0);
    assert.match(svg, /^<svg /);
    assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
  }
});

test('fix7｜纯色 / 低信息截图的题目指纹必须为空', () => {
  const solid = (v) => {
    const b = Buffer.alloc(10 * 8 * 4);
    for (let i = 0; i < b.length; i += 4) { b[i] = v; b[i + 1] = v; b[i + 2] = v; b[i + 3] = 255; }
    return b;
  };
  assert.equal(QKEY.dHashFromBitmap(solid(255), 10, 8), '', '纯白不能产生可用指纹');
  assert.equal(QKEY.dHashFromBitmap(solid(128), 10, 8), '', '纯灰不能产生可用指纹');
  assert.equal(QKEY.dHashFromBitmap(solid(0), 10, 8), '', '纯黑不能产生可用指纹');

  // 有明暗结构的真实截图仍要算出稳定指纹
  const b = Buffer.alloc(10 * 8 * 4);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 10; x += 1) {
      const i = (y * 10 + x) * 4;
      const v = (x + y) % 3 === 0 ? 40 : 210;
      b[i] = v; b[i + 1] = v; b[i + 2] = v; b[i + 3] = 255;
    }
  }
  const h = QKEY.dHashFromBitmap(b, 10, 8);
  assert.match(h, /^[0-9a-f]{16}$/, '正常截图要有 64 bit 指纹');
  assert.equal(QKEY.dHashFromBitmap(b, 10, 8), h, '同一张图指纹稳定');
});
