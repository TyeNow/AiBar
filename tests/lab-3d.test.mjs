/**
 * Valpha-fix5：3D 可互动实验台回归。
 *
 * 老师原话：「图解太粗糙了，我需要的是3d可互动的实验，请完成」。
 * 这组测试守的是「实验」这两个字的三条硬边界，而不是「又一个能跑的组件」：
 *
 *  ① **真计算**：物理用 RK4 数值积分，几何用解析求值；周期 / 射程 / 临界角 /
 *     全反射 / 键角 / 螺距都有可核对的数值断言，不是随便摆的动画。
 *  ② **不白屏**：AI 只许回受限 JSON，任何代码 / SVG / 未知 id 都解析失败并回落内置实验；
 *     首帧拉规格永不返回 null。
 *  ③ **真接线**：窗口角色、IPC 契约、preload、托盘、点球、设置页可见控件、
 *     渲染层挂载逐项静态对账，杜绝「代码在、入口不可见」。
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

const spec = dist('shared/lab-spec.js');
const physics = dist('shared/lab-physics.js');
const {
  LAB_EXPERIMENTS,
  LAB_EXPERIMENT_IDS,
  LAB_DEFAULT_BY_SUBJECT,
  getLabExperiment,
  defaultLabParams,
  coerceLabParams,
  parseAiLabPick,
  buildLabSystemPrompt,
  buildLabUserPrompt,
  makeLabSession,
} = spec;
const {
  initialLabState,
  advanceLab,
  labReadouts,
  inclineAcceleration,
  projectilePath,
  refractionResult,
  labSurfaceData,
  conicSection,
  moleculeModel,
  dnaModel,
  localExperimentFor,
  mergedLabParams,
} = physics;

const onlyCode = (src) =>
  src
    .split('\n')
    .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
    .join('\n');

// ==================== ① 实验目录与规格 ====================

test('目录：11 个实验、id 唯一、四科齐全、参数范围自洽', () => {
  // Valpha-fix13 新增 wire-loop-induction（通电直导线磁场 + 线框感应）富实验
  assert.equal(LAB_EXPERIMENTS.length, 11);
  assert.equal(new Set(LAB_EXPERIMENT_IDS).size, LAB_EXPERIMENT_IDS.length);
  const subjects = new Set(LAB_EXPERIMENTS.map((e) => e.subject));
  for (const s of ['math', 'physics', 'chemistry', 'biology']) {
    assert.ok(subjects.has(s), `缺少学科 ${s}`);
  }
  for (const e of LAB_EXPERIMENTS) {
    assert.ok(e.title && e.brief && e.principle && e.hint, `${e.id} 必须有给老师看的文案`);
    assert.ok(e.params.length >= 3, `${e.id} 至少 3 条可互动参数`);
    const keys = new Set(e.params.map((p) => p.key));
    assert.equal(keys.size, e.params.length, `${e.id} 参数 key 重复`);
    for (const p of e.params) {
      assert.ok(p.min < p.max, `${e.id}.${p.key} 范围非法`);
      assert.ok(p.def >= p.min && p.def <= p.max, `${e.id}.${p.key} 默认值越界`);
      assert.ok(p.step > 0, `${e.id}.${p.key} step 必须为正`);
      if (p.options) {
        const count = Math.round((p.max - p.min) / p.step) + 1;
        assert.equal(p.options.length, count, `${e.id}.${p.key} 选项数与范围不符`);
      }
    }
  }
});

test('默认参数：每个实验都能产出有限数，且键完整', () => {
  for (const id of LAB_EXPERIMENT_IDS) {
    const p = defaultLabParams(id);
    assert.equal(Object.keys(p).length, getLabExperiment(id).params.length);
    for (const v of Object.values(p)) assert.ok(Number.isFinite(v), `${id} 默认值非有限数`);
    const s = initialLabState(id, p);
    assert.ok(s.length > 0 && s.every(Number.isFinite), `${id} 初始状态必须是有限数`);
    const r = labReadouts(id, p, s, 0);
    assert.ok(r.length >= 5, `${id} 至少 5 条实时读数`);
    for (const row of r) {
      if (typeof row.value === 'number') assert.ok(Number.isFinite(row.value), `${id}.${row.label} 读数 NaN`);
    }
  }
});

test('参数钳制：越界 / NaN / 字符串 / 未知 key 一律收敛，枚举就近取整', () => {
  const p = coerceLabParams('pendulum', {
    length: 999,
    gravity: -50,
    angle0: '35',
    damping: Number.NaN,
    evil: 1,
  });
  assert.equal(p.length, 3);
  assert.equal(p.gravity, 1);
  assert.equal(p.angle0, 35, '字符串数字按非法处理，回落默认');
  assert.equal(p.damping, 0.04);
  assert.equal(Object.keys(p).length, 4, '未知 key 必须丢掉');
  const surf = coerceLabParams('surface', { kind: 1.8 });
  assert.equal(surf.kind, 2, '枚举型就近取整且仍在范围内');
  assert.deepEqual(coerceLabParams('nope', { a: 1 }), {}, '未知实验返回空参数');
});

test('会话构造：source / subject / 参数原样带回，version 恒为 1', () => {
  const s = makeLabSession('dna', defaultLabParams('dna'), 'local', '内置', 'biology', 123);
  assert.equal(s.version, 1);
  assert.equal(s.experiment, 'dna');
  assert.equal(s.source, 'local');
  assert.equal(s.subject, 'biology');
  assert.equal(s.ts, 123);
});

// ==================== ② AI 只准选题，不许出代码 ====================

test('AI 规格解析：合法 JSON / 代码块 / 前后解释文字都能取到', () => {
  const cases = [
    '{"experiment":"pendulum","params":{"length":1.5,"gravity":9.8}}',
    '```json\n{"experiment":"molecule","params":{"molecule":1}}\n```',
    '我看了屏幕，这是一道受力题。\n{"experiment":"incline","params":{"angle":30}}\n希望有帮助。',
  ];
  for (const raw of cases) {
    const r = parseAiLabPick(raw);
    assert.equal(r.ok, true, `解析失败：${raw.slice(0, 40)}`);
    assert.ok(LAB_EXPERIMENT_IDS.includes(r.id));
  }
  const withLen = parseAiLabPick('{"experiment":"pendulum","params":{"length":1.5}}');
  assert.equal(withLen.params.length, 1.5);
  assert.equal(withLen.params.gravity, 9.8, '没给的参数回落默认');
});

test('AI 规格解析：代码 / SVG / 函数 / 未知 id / 缺字段一律拒绝（安全底线）', () => {
  const bad = [
    '',
    '这是一段解释文字，没有 JSON',
    '{"experiment":"<script>alert(1)</script>"}',
    '{"experiment":"pendulum","params":{"length":"(function(){return 1})()"}}',
    '<svg><circle r="10"/></svg>',
    '{"experiment":"eval","params":{}}',
    '{"experiment":"pendulum","params":null}',
    'function boom(){ while(true){} } {"experiment":"dna"}',
  ];
  for (const raw of bad) {
    const r = parseAiLabPick(raw);
    assert.equal(r.ok, false, `不该通过：${raw.slice(0, 50)}`);
    assert.ok(r.reason.length > 0);
  }
  // 即便 JSON 合法，参数也必须被钳到声明范围内，绝不把 1e9 塞进物理内核
  const r = parseAiLabPick('{"experiment":"pendulum","params":{"length":1e9,"gravity":1e9}}');
  assert.equal(r.ok, true);
  assert.equal(r.params.length, 3);
  assert.equal(r.params.gravity, 20);
});

test('提示词：清单来自本地目录、明确禁止输出代码 / SVG / HTML', () => {
  const sys = buildLabSystemPrompt();
  for (const id of LAB_EXPERIMENT_IDS) assert.ok(sys.includes(id), `提示词漏了 ${id}`);
  assert.match(sys, /不负责.*生成图形/);
  assert.match(sys, /SVG/);
  assert.match(sys, /不得自造/);
  const user = buildLabUserPrompt('physics', '物理');
  assert.match(user, /物理/);
  assert.match(user, /只回复 JSON/);
});

test('学科 → 默认实验：auto 按科目，显式 id / auto 字符串都收敛', () => {
  assert.equal(localExperimentFor('physics', 'auto', LAB_DEFAULT_BY_SUBJECT), 'pendulum');
  assert.equal(localExperimentFor('chemistry', 'auto', LAB_DEFAULT_BY_SUBJECT), 'molecule');
  assert.equal(localExperimentFor('biology', 'auto', LAB_DEFAULT_BY_SUBJECT), 'dna');
  assert.equal(localExperimentFor(null, 'auto', LAB_DEFAULT_BY_SUBJECT), 'pendulum');
  assert.equal(localExperimentFor('physics', 'dna', LAB_DEFAULT_BY_SUBJECT), 'dna');
  assert.equal(localExperimentFor('physics', '不存在的实验', LAB_DEFAULT_BY_SUBJECT), 'pendulum');
  assert.equal(mergedLabParams('spring', { mass: 999 }).mass, 5);
});

// ==================== ③ 真实物理 / 几何数值 ====================

test('单摆：小角周期 T=2π√(L/g)，无阻尼时机械能守恒（RK4 不是假动画）', () => {
  const p = coerceLabParams('pendulum', { length: 1, gravity: 9.8, angle0: 5, damping: 0 });
  let s = initialLabState('pendulum', p);
  const e0 = labReadouts('pendulum', p, s, 0).find((r) => r.label === '机械能 E').value;
  for (let i = 0; i < 240; i += 1) s = advanceLab('pendulum', p, s, 1 / 120);
  const e1 = labReadouts('pendulum', p, s, 2).find((r) => r.label === '机械能 E').value;
  assert.ok(Math.abs(e1 - e0) < 1e-4, `无阻尼单摆能量不该漂：${e0} → ${e1}`);
  const T = labReadouts('pendulum', p, s, 2).find((r) => r.label === '小角周期 T').value;
  assert.ok(Math.abs(T - 2 * Math.PI * Math.sqrt(1 / 9.8)) < 1e-9);
});

test('单摆：摆长变 4 倍，周期正好变 2 倍；阻尼让能量单调下降', () => {
  const a = coerceLabParams('pendulum', { length: 0.5, damping: 0 });
  const b = coerceLabParams('pendulum', { length: 2, damping: 0 });
  const ta = labReadouts('pendulum', a, initialLabState('pendulum', a), 0).find((r) => r.label === '小角周期 T').value;
  const tb = labReadouts('pendulum', b, initialLabState('pendulum', b), 0).find((r) => r.label === '小角周期 T').value;
  assert.ok(Math.abs(tb / ta - 2) < 1e-9);
  const d = coerceLabParams('pendulum', { damping: 0.8 });
  let s = initialLabState('pendulum', d);
  let prev = Infinity;
  for (let i = 0; i < 120; i += 1) {
    s = advanceLab('pendulum', d, s, 1 / 60);
    const e = labReadouts('pendulum', d, s, i / 60).find((r) => r.label === '机械能 E').value;
    assert.ok(e <= prev + 1e-6, '有阻尼时能量必须单调不增');
    prev = e;
  }
  assert.ok(prev < 0.5, '阻尼应把能量耗掉大半');
});

test('抛体：无阻力射程 = v₀²sin2α/g；开阻力后射程变短且轨迹不再是抛物线', () => {
  const p = coerceLabParams('projectile', { speed: 14, angle: 45, gravity: 9.8, drag: 0 });
  const pts = projectilePath(p);
  const last = pts[pts.length - 1];
  assert.ok(Math.abs(last[0] - 20) < 0.35, `理论射程 20m，实得 ${last[0]}`);
  const withDrag = coerceLabParams('projectile', { speed: 14, angle: 45, gravity: 9.8, drag: 0.02 });
  const dragLast = projectilePath(withDrag).at(-1);
  assert.ok(dragLast[0] < last[0] - 1, '空气阻力必须真的缩短射程');
});

test('弹簧：临界阻尼 c_c=2√(mk)，阻尼比决定欠阻尼 / 过阻尼', () => {
  const p = coerceLabParams('spring', { mass: 1, stiffness: 16, damping: 0.6 });
  const r = labReadouts('spring', p, initialLabState('spring', p), 0);
  assert.equal(r.find((x) => x.label === '临界阻尼 c_c').value, 8);
  assert.match(String(r.find((x) => x.label === '振动形态').value), /欠阻尼/);
  const over = coerceLabParams('spring', { mass: 1, stiffness: 16, damping: 18 });
  assert.match(String(labReadouts('spring', over, initialLabState('spring', over), 0).find((x) => x.label === '振动形态').value), /过阻尼/);
});

test('斜面：临界角 α_c=arctan μ，未到临界角严格静止（静摩擦锁住）', () => {
  const below = { angle: 26, friction: 0.5, gravity: 9.8, mass: 1 };
  const above = { angle: 28, friction: 0.5, gravity: 9.8, mass: 1 };
  assert.equal(inclineAcceleration(below), 0);
  assert.ok(inclineAcceleration(above) > 0);
  const r = labReadouts('incline', below, [0, 0], 0);
  const critical = r.find((x) => x.label === '临界角 α_c').value;
  assert.ok(Math.abs(critical - (Math.atan(0.5) * 180) / Math.PI) < 0.01);
  assert.match(String(r.find((x) => x.label === '状态').value), /静止/);
});

test('折射：斯涅尔定律与全反射临界角 arcsin(n₂/n₁)', () => {
  const glass = coerceLabParams('refraction', { incident: 30, n1: 1, n2: 1.5 });
  const r1 = refractionResult(glass);
  assert.equal(r1.total, false);
  assert.ok(Math.abs(r1.refractedDeg - 19.47) < 0.1);
  const tir = coerceLabParams('refraction', { incident: 45, n1: 1.5, n2: 1 });
  const r2 = refractionResult(tir);
  assert.equal(r2.total, true);
  assert.equal(r2.refractedRad, null);
  assert.ok(Math.abs(r2.criticalDeg - 41.81) < 0.1);
  const rows = labReadouts('refraction', tir, [0], 0);
  assert.equal(rows.find((x) => x.label === '折射角 θ₂').value, '全反射');
});

test('曲面 / 干涉波面：网格逐点求值、数值有限、随时间真的变化', () => {
  for (const id of ['surface', 'interference']) {
    const p = defaultLabParams(id);
    const a = labSurfaceData(id, p, 0);
    assert.equal(a.n, 48);
    assert.equal(a.z.length, 48 * 48);
    assert.ok([...a.z].every(Number.isFinite), `${id} 曲面不能有 NaN`);
    assert.ok(a.max > a.min, `${id} 曲面不能是平的`);
    if (id === 'interference') {
      const b = labSurfaceData(id, p, 0.7);
      assert.ok([...a.z].some((v, i) => Math.abs(v - b.z[i]) > 0.01), '波面必须随时间演化');
    }
  }
});

test('圆锥截面：β<φ 椭圆、β≈φ 抛物线、β>φ 双曲线，交线点真实求出', () => {
  const base = { tilt: 20, height: 2.2, coneAngle: 38 };
  const ellipse = conicSection(coerceLabParams('conic', base));
  assert.equal(ellipse.kind, '圆 / 椭圆');
  assert.ok(ellipse.upper.length > 100);
  assert.ok(ellipse.upper.every((v) => v.every(Number.isFinite)));
  assert.equal(conicSection(coerceLabParams('conic', { ...base, tilt: 38 })).kind, '抛物线');
  assert.equal(conicSection(coerceLabParams('conic', { ...base, tilt: 55 })).kind, '双曲线');
});

test('分子：甲烷正四面体 5 原子 4 键；隐藏氢后只剩碳骨架', () => {
  const p = coerceLabParams('molecule', { molecule: 1, bondScale: 1, showH: 1 });
  const m = moleculeModel(p);
  assert.equal(m.formula, 'CH₄');
  assert.equal(m.atoms.length, 5);
  assert.equal(m.bonds.length, 4);
  assert.equal(m.bondAngle, '109.5°');
  const hidden = moleculeModel(coerceLabParams('molecule', { molecule: 1, showH: 0 }));
  assert.equal(hidden.atoms.length, 1);
  assert.equal(hidden.bonds.length, 0);
  const water = moleculeModel(coerceLabParams('molecule', { molecule: 0, showH: 1 }));
  assert.equal(water.bondAngle, '104.5°');
});

test('DNA：每圈 10 对、圈数=对数/10、链长=圈数×螺距、横档数=对数', () => {
  const p = coerceLabParams('dna', { pairs: 20, pitch: 3.4, radius: 1, spin: 0.25 });
  const d = dnaModel(p);
  assert.equal(d.pairsPerTurn, 10);
  assert.equal(d.turns, 2);
  assert.ok(Math.abs(d.length - 6.8) < 1e-9);
  assert.equal(d.rungs.length, 20);
  assert.ok(d.strandA.length > 100 && d.strandB.length === d.strandA.length);
  // 两条链相位差 π：同高度处 x/z 应互为相反数
  const mid = Math.floor(d.strandA.length / 2);
  assert.ok(Math.abs(d.strandA[mid][0] + d.strandB[mid][0]) < 1e-9);
});

// ==================== ④ 静态接线：入口必须真的可达 ====================

test('接线：窗口角色 / IPC 契约 / preload 三层对齐', () => {
  const types = read('src/shared/types.ts');
  assert.match(types, /\|\s*'lab';/, 'WindowRole 必须有 lab');
  for (const c of ["LAB_GET_SPEC: 'aibar:lab:get-spec'", "LAB_AI_PICK: 'aibar:lab:ai-pick'", "LAB_SPEC: 'aibar:lab:spec'"]) {
    assert.ok(types.includes(c), `IPC 常量缺 ${c}`);
  }
  const inv = onlyCode(types.slice(types.indexOf('export const INVOKE_CHANNELS'), types.indexOf('export const EVENT_CHANNELS')));
  assert.match(inv, /IPC\.LAB_GET_SPEC/);
  assert.match(inv, /IPC\.LAB_AI_PICK/);
  const ev = onlyCode(types.slice(types.indexOf('export const EVENT_CHANNELS'), types.indexOf('// ============ WindowCommand')));
  assert.match(ev, /IPC\.LAB_SPEC/);
  assert.match(types, /'aibar:lab:spec': LabSession/);
  assert.match(types, /readonly lab: \{/);
  assert.match(types, /\| \{ cmd: 'open-lab' \}/);
  assert.match(types, /labDefaultExperiment: string/);

  const preload = read('src/preload/preload.ts');
  assert.match(preload, /lab: \{/);
  assert.match(preload, /current: \(\) =>\s*ipcRenderer\.invoke\(IPC\.LAB_GET_SPEC\)/);
  assert.match(preload, /onSpec: \(cb\) => subscribe\(IPC\.LAB_SPEC, cb\)/);
  assert.match(preload, /requestAi: \(\) =>\s*ipcRenderer\.invoke\(IPC\.LAB_AI_PICK\)/);
});

test('接线：主进程 点球/托盘/设置 三条入口统一走 handleOpenLab，首帧规格不返回 null', () => {
  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /case 'request-diagram':\s*\n\s*case 'open-lab':/);
  assert.match(ipc, /await handleOpenLab\(deps\);/);
  assert.match(ipc, /\{ label: '打开 3D 可互动实验台', click: run\(\{ cmd: 'open-lab' \}\) \}/);
  assert.match(ipc, /ipcMain\.handle\(IPC\.LAB_GET_SPEC/);
  assert.match(ipc, /ipcMain\.handle\(IPC\.LAB_AI_PICK/);
  assert.match(ipc, /const fresh = localLabSession\(deps\);/, '首帧拉取必须现场造一个内置实验，不能返回 null 白屏');
  // Vbeta-fix3：生成期间只弹小窗，不再先推 pending 大窗（老师明确要求）
  assert.doesNotMatch(ipc, /windows\.showLab\(pending\)/, '不能再抢先弹内置实验主窗口');
  assert.match(ipc, /showLabProgress\(/, '改成「生成中」小窗');
  // Vbeta-fix4：失败也开内置实验台，老师才不会「点完球窗口全消失、验证都没法」
  assert.match(ipc, /if \(labSession\) windows\.showLab\(labSession\)/, '生成结束必须开实验台');
  // fix6：AI 不再「选题」，改为「读题生成声明式场景」，解析入口随之换掉
  // fix14：启用 requireRich 严格验收，且彻底删除格式 A 选实验 / 模板兜底
  // Vbeta-fix2：本地直连链路同时显式开启按题视图纠偏（默认不开，见 lab-view-rescue.test.mjs）
  assert.match(ipc, /parseLabSceneSpec\(raw, \{ requireRich: true, rescuePlane: true \}\)/);
  assert.doesNotMatch(ipc, /parseAiRichPick|makeSessionOverrides|matchRichExperiment|richPick/, 'fix13 模板主路径必须已移除');
  assert.doesNotMatch(ipc, /overrides:/, '不许再给会话贴模板题文');
  assert.match(ipc, /'diagram',/, 'AI 图解仍走独立 diagram 模态（图解模型可单独填 Key）');
  // fix6：点球先给内置画面，再在后台按题生成（受 labAutoAi 开关控制）；
  // 这不是「点球就烧 API」——没填 Key 或开关关掉时完全不调模型。
  const openBody = ipc.slice(ipc.indexOf('async function handleOpenLab'), ipc.indexOf('/**\n * 老师**主动**点'));
  assert.match(openBody, /labAutoAi !== false/, '自动生成必须受开关控制');
  assert.match(openBody, /if \(!auto\) \{[\s\S]{0,240}?windows\.showLab\(base\)/, '关掉开关时只给内置实验、不调模型');
  assert.doesNotMatch(openBody, /runAiLabPick/, '旧的选题主链路必须已移除');
});

test('接线：实验台是「无边框 / 透明 / 置顶 / 不进任务栏」的边栏，且失焦不节流', () => {
  const w = read('src/main/windows.ts');
  assert.match(w, /const isLab = role === 'lab'/);
  /*
   * fix8 口径（老师原话：「我想要的效果最好是一个类似于实况窗、边栏，这种就可以了」
   * 「你是直接多了一个弹窗」）：
   * - 无边框 + 透明 → 才能画成一张浮起来的圆角卡片；
   * - 置顶到 screen-saver 层 → 否则 PowerPoint 全屏放映会把它盖住；
   * - 不进任务栏 → 边栏不是"独立工作窗"，多一个图标反而与球抢入口；
   * - 不可缩放 → Electron 在 Windows 上透明窗不能拖边缩放，写 true 只会变成"拖不动"。
   */
  assert.match(w, /frame: false/);
  assert.match(w, /transparent: true/);
  assert.match(w, /resizable: isLab \? false/);
  assert.match(w, /alwaysOnTop: isLab \? true/);
  assert.match(w, /skipTaskbar: role === 'lab' \? true/);
  assert.match(w, /if \(role === 'lab'\) \{\s*\n\s*win\.setAlwaysOnTop\(true, 'screen-saver'\)/, 'PPT 全屏放映时要能压在它上面');
  assert.match(w, /showInactive\(\)/, 'show()+focus() 会把焦点从放映窗抢走，PowerPoint 会直接退出放映');
  assert.match(w, /closeLab\(\)/, '无边框窗口没有系统关闭键，必须有一条收起路径');
  assert.match(w, /backgroundThrottling: role === 'ball' \|\| isLab \? false : true/, '失焦时 rAF 停摆会让实验卡住');
  assert.match(w, /showLab\(spec: LabSession\)/);
  assert.match(w, /sendLabSpec\(spec: LabSession\)/);
  assert.match(w, /currentLabSpec\(\)/);
  assert.match(w, /win\.webContents\.on\('did-finish-load'/, '懒创建窗口必须补发规格');
});

test('接线：渲染层挂载 lab 根、球窗卸掉 SVG 浮层、设置页两个控件可达', () => {
  const main = read('src/renderer/main.tsx');
  assert.match(main, /import \{ LabWindow \}/);
  assert.match(main, /lab: LabWindow/);
  assert.match(main, /role === 'consent' \|\| role === 'summary' \|\| role === 'lab'/, '实验台不能挂引导闸门（否则首次启动被盖住）');

  const ball = read('src/renderer/components/Ball.tsx');
  assert.doesNotMatch(ball, /from '\.\/DiagramPanel'/);
  assert.doesNotMatch(ball, /IPC\.DIAGRAM_READY/);
  assert.match(ball, /cmd: 'open-lab'/);
  assert.doesNotMatch(onlyCode(ball), /cmd: 'request-diagram'/, '球窗新版不该再发旧命令名');

  const general = read('src/renderer/components/settings/GeneralGroup.tsx');
  assert.match(general, /data-setting-id="general\.labDefaultExperiment"/);
  assert.match(general, /data-setting-id="general\.openLab"/);
  assert.match(general, /cmd: 'open-lab'/);
  const registry = read('src/renderer/components/settings/registry.ts');
  assert.match(registry, /id: 'general\.labDefaultExperiment'/);
  assert.match(registry, /id: 'general\.openLab'/);
  const inventory = JSON.parse(read('docs/ui-inventory.json'));
  const flat = JSON.stringify(inventory);
  assert.match(flat, /general\.labDefaultExperiment/);
  assert.match(flat, /general\.openLab/);
});

test('接线：Three.js 本地打包、11 套场景与目录一一对应、无 eval / CDN', () => {
  const scenes = read('src/renderer/lab/scenes.ts');
  for (const id of LAB_EXPERIMENT_IDS) {
    // 含连字符的 id（wire-loop-induction）在对象字面量里必须加引号，两种写法都认
    assert.match(scenes, new RegExp(`['"]?\\b${id}['"]?: \\(\\) => new `), `场景工厂缺 ${id}`);
  }
  assert.match(scenes, /import \* as THREE from 'three'/);
  assert.doesNotMatch(scenes, /eval\(|new Function/);
  const lab = read('src/renderer/components/LabWindow.tsx');
  assert.match(lab, /new THREE\.WebGLRenderer\(/);
  assert.match(lab, /requestAnimationFrame\(loop\)/);
  assert.match(lab, /advanceLab\(experimentId/);
  assert.match(lab, /labReadouts\(experimentId/);
  assert.match(lab, /createLabScene\(experimentId/);
  assert.match(lab, /__aibarLabProbe/, '自动验收要能读到真实相机 / 帧数 / WebGL 状态');
  assert.match(lab, /WebGL 初始化失败/, 'WebGL 不可用必须有中文兜底，不能白屏');
  assert.match(lab, /pointerdown|setPointerCapture/, '必须真能拖拽转视角');
  assert.doesNotMatch(lab, /https?:\/\/.*three/, '不许外链 CDN（CSP 也拦得住，但源码就不该有）');

  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.devDependencies.three, 'three 必须是本地依赖');
  assert.ok(pkg.devDependencies['@types/three']);
  const vite = read('vite.config.mts');
  assert.match(vite, /script-src 'self' aibar-file:/, 'CSP 不能为 3D 放宽到允许外部脚本');
});

test('接线：store 默认值与老配置合并都覆盖 labDefaultExperiment', () => {
  const store = read('src/main/store.ts');
  assert.match(store, /labDefaultExperiment: 'auto'/);
  assert.match(store, /merged\.labDefaultExperiment = base\.labDefaultExperiment/);
});
