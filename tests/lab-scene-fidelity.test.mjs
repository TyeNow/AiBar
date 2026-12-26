/**
 * Vbeta-fix3 真机回归（老师第二次截图）。
 *
 * ① 屏幕上是一道「电阻表满偏与半偏原理」：电路里只有电源 E,r、表头 Rg、
 *    电阻 R₁ 和 A/B 接线柱，**没有滑动变阻器、没有开关、没有滑片**。
 *    fix2 的救援模板却给每道电路题硬塞 S₁/S₂ + R₂ 滑动变阻器 + 黄色滑片，
 *    提示语还写「拖动黄色滑片改变接入电阻」—— 老师原话「没有滑动变阻器的
 *    题目竟然硬加上？」。这里把那道题喂进生产链路，断言元件按题干生成。
 *
 * ② 老师原话：「在以前的版本我说过在点击球后会只弹出一个小窗显示生成中
 *    而不是弹出这个主窗口」。断言 auto 生成路径不再 showLab(pending)。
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

const rescue = dist('shared/lab-scene-rescue.js');
const scene = dist('shared/lab-scene.js');
const plane = dist('shared/lab-plane.js');

/** 复刻老师截图：模型算对了读数，但 3D 场景是只有坐标轴/彩线的空壳 */
const ohmmeterShell3D = () => ({
  version: 1,
  title: '电阻表满偏与半偏原理',
  subject: 'physics',
  brief: '演示电流表改装为电压表的满偏与半偏原理，求满偏与半偏时的电阻',
  principle: '闭合电路欧姆定律：I = E / (Rg + R1 + Rx)',
  hint: '调节电阻观察满偏与半偏时读数变化',
  params: [
    { key: 'E', label: '电源电动势 E', min: 1, max: 3, step: 0.1, def: 1.5, unit: 'V' },
    { key: 'R1', label: '调零电阻 R₁', min: 100, max: 1000, step: 1, def: 263.8, unit: 'Ω' },
  ],
  objects: [
    { kind: 'axes', at: [0, 0, 0] },
    { kind: 'line', at: [0, 0, 0], to: [1, 0, 0] },
    { kind: 'line', at: [0, 0, 0], to: [0, 1, 0] },
    { kind: 'label', at: [0.2, 0.2, 0], label: 'R' },
  ],
  motion: null,
  readouts: [
    { label: '满偏时 R<sub>1</sub>', expr: '263.8', unit: 'Ω' },
    { label: '半偏时 R<sub>0</sub>', expr: '535.7', unit: 'Ω' },
  ],
});

const emptyObjects = () => [
  { kind: 'axes', at: [0, 0, 0] },
  { kind: 'line', at: [0, 0, 0], to: [1, 0, 0] },
  { kind: 'label', at: [0.2, 0.2, 0], label: 'U' },
];

test('电路特征提取：题干没写变阻器/开关就一个都不认', () => {
  const raw = ohmmeterShell3D();
  const text = [raw.title, raw.brief, raw.principle, raw.hint,
    ...raw.params.map((p) => p.label), ...raw.readouts.map((r) => r.label)].join(' ');
  const f = rescue.circuitFeatures(raw, text);
  assert.equal(f.rheostat, false, '「调零电阻 / 调节电阻」不等于滑动变阻器');
  assert.deepEqual(f.switchKeys, [], '「闭合电路欧姆定律」不等于有开关');
  assert.equal(f.battery, true, '题目有电源电动势，应画电源');
  assert.equal(f.ammeter, true, '题目有电流表 / 表头，应画表头');
  assert.equal(f.lamp, false);
  assert.equal(f.voltmeter, false);
});

test('无变阻器无开关的题：不再硬塞 rheostat / switch / 滑片 / sw 参数', () => {
  const r = rescue.rescueSceneView(ohmmeterShell3D());
  assert.equal(r.rescued, true);
  assert.equal(r.kind, 'circuit');
  assert.equal(r.scene.view, '2d');

  const p = r.scene.plane;
  const kinds = p.elements.map((e) => e.kind);
  assert.ok(!kinds.includes('rheostat'), '画布里绝不能凭空出现滑动变阻器');
  assert.ok(!kinds.includes('potentiometer'), '也不能换成电位器糊弄');
  assert.ok(!kinds.some((k) => /switch/i.test(k)), '画布里绝不能凭空出现开关');
  assert.ok(kinds.includes('battery'), '题干有电源，该画还得画');
  assert.ok(kinds.includes('ammeter'), '题干有电流表 / 表头，该画还得画');
  assert.ok(kinds.includes('resistor'), '题干有 R₁，该画还得画');

  assert.equal(p.draggables.length, 0, '没有可拖元件就不该有黄色手柄');
  const paramKeys = r.scene.params.map((q) => q.key);
  for (const bogus of ['x', 'y', 'sw1', 'sw2']) {
    assert.ok(!paramKeys.includes(bogus), `不该为不存在的元件造参数 ${bogus}`);
  }
  assert.ok(!/拖动黄色滑片|点击 S₁|点击开关|点我：/.test(r.scene.hint),
    `提示语不能承诺画布上没有的操作：${r.scene.hint}`);
  assert.match(r.scene.hint, /下方参数区/, '应如实告诉老师去参数区调数值');
});

test('读数仍原样复用，HTML 下标被清洗，且整条链路能打开 2D 场景', () => {
  const raw = ohmmeterShell3D();
  const p = scene.parseLabSceneSpec(JSON.stringify(raw), { requireRich: true, rescuePlane: true });
  assert.equal(p.ok, true, p.ok ? '' : p.reason);
  assert.equal(p.spec.view, '2d');
  assert.equal(p.spec.readouts.length, 2, '模型算对的两条读数一条都不能丢');
  const labels = p.spec.readouts.map((q) => q.label).join('|');
  assert.ok(!/[<>]/.test(labels), `读数名不该残留 HTML：${labels}`);
  assert.match(labels, /满偏时 R₁/);
  assert.match(labels, /半偏时 R₀/);
  assert.equal(p.spec.plane.draggables.length, 0);
  // 二次校验幂等
  const again = scene.validateLabSceneSpec(p.spec);
  assert.equal(again.ok, true, again.ok ? '' : again.reason);
  assert.equal(again.spec.view, '2d');
});

test('渲染出的 SVG 里没有滑片 / 开关手柄，也没有脚本', () => {
  const p = scene.parseLabSceneSpec(JSON.stringify(ohmmeterShell3D()), { requireRich: true, rescuePlane: true });
  assert.equal(p.ok, true);
  const svg = plane.renderPlaneSvg(p.spec.plane, { E: 1.5, R1: 263.8 }, 1);
  assert.match(svg, /<svg/);
  assert.ok(!/data-drag="slide"/.test(svg), '不该出现滑片手柄');
  assert.ok(!/data-drag="sw1d"|data-drag="sw2d"/.test(svg), '不该出现开关手柄');
  assert.ok(!/<script|<html|javascript:/i.test(svg));
  assert.ok(svg.includes('电源'), '电源标注要在图上');
});

test('题目明确写了滑动变阻器与开关时，元件与手柄照旧生成（fix2 不回退）', () => {
  const raw = {
    ...ohmmeterShell3D(),
    title: '滑动变阻器分压电路',
    brief: '如图电路，滑动变阻器与开关S₁、开关S₂串联，求滑片在不同位置时的路端电压',
    principle: '路端电压 U = E - Ir',
    hint: '拖动滑片改变接入电阻',
    objects: emptyObjects(),
  };
  const r = rescue.rescueSceneView(raw);
  assert.equal(r.rescued, true);
  const kinds = r.scene.plane.elements.map((e) => e.kind);
  assert.ok(kinds.includes('rheostat'), '题干有滑动变阻器就该画');
  assert.ok(kinds.includes('switch'), '题干有开关就该画');
  const drags = r.scene.plane.draggables.map((d) => d.id);
  assert.ok(drags.includes('slide'), '滑片手柄必须回来');
  assert.ok(drags.includes('sw1d'), '开关手柄必须回来');
  const keys = r.scene.params.map((p) => p.key);
  assert.ok(keys.includes('x') && keys.includes('sw1'), '对应参数必须声明');
  assert.match(r.scene.hint, /拖动黄色滑片/);
});

test('只有变阻器、没有开关时，也不额外塞开关', () => {
  const raw = {
    ...ohmmeterShell3D(),
    title: '滑动变阻器限流接法',
    brief: '电路中滑动变阻器改变接入电阻，求电流随滑片位置的变化',
    objects: emptyObjects(),
  };
  const r = rescue.rescueSceneView(raw);
  const kinds = r.scene.plane.elements.map((e) => e.kind);
  assert.ok(kinds.includes('rheostat'));
  assert.ok(!kinds.some((k) => /switch/i.test(k)), '题干没提开关就不能画开关');
  assert.ok(!r.scene.params.some((p) => p.key.startsWith('sw')), '也不能造 sw 参数');
});

test('界面提示按实际控件种类显示：没有 draggables 时不再写「拖动黄色手柄」', () => {
  const jsx = read('src/renderer/components/LabWindow.tsx');
  assert.match(jsx, /hasPlaneDrag/, '必须按 draggables 数量判定');
  assert.match(jsx, /hasPlaneHandle/, '还要分清可拖手柄与只能点击的开关');
  assert.match(jsx, /平面实验 · 下方参数可调/, '无手柄时给真实提示');
  assert.match(jsx, /hasPlaneHandle\s*\?\s*'平面实验 · 拖动黄色手柄'/);
  assert.match(jsx, /planeHint/, '底部提示语必须动态生成');

  const stage = read('src/renderer/lab/PlaneStage.tsx');
  assert.doesNotMatch(stage, /plane-tip">拖动黄色手柄/, '2D 舞台底部不能再写死假提示');
  assert.match(stage, /tipText/, '2D 舞台提示语按 draggables 生成');
  assert.match(stage, /drags\.length === 0/, '无可拖对象时改说「下方参数区调数值」');

  // Vbeta-fix5：画面与读数必须共用同一份「本帧参数」，暂停时不能各算一套
  assert.match(stage, /planeFrameParams\(plane, params, t, playing, dragging\)/);
  assert.match(jsx, /planeFrameParams\(/);
  assert.match(jsx, /playingRef\.current, planeDragRef\.current/);
  assert.doesNotMatch(jsx, /effectivePlaneParams\(/);
  assert.doesNotMatch(stage, /effectivePlaneParams\(/);
});

test('点球生成期间只弹小窗：auto 路径不再立即 showLab 主窗口', () => {
  const ipc = read('src/main/ipc.ts');
  assert.ok(!/windows\.showLab\(pending\)/.test(ipc), '不能再把内置实验大窗抢先弹出来');
  assert.match(ipc, /labGeneratingPending = true/, '要有生成中等待状态');
  assert.match(ipc, /showLabProgress\(/, '要显示生成中小窗');
  assert.match(ipc, /durationMs: 0/, '生成中小窗必须常驻，不能 4 秒就消失');
  assert.match(ipc, /action: \{ label: '取消', cmd: \{ cmd: 'close-lab' \} \}/, '小窗要能取消生成');
  // Vbeta-fix4：生成中仍不弹主窗口，但生成**结束**（含失败/异常）必须落到可验证的实验台；
  // fix3 只让成功开窗，结果老师看到「生成中 → 错误条消失 → 满屏空白，验证都没法」。
  assert.match(ipc, /if \(labSession\) windows\.showLab\(labSession\)/, '生成结束必须开实验台');
  assert.doesNotMatch(ipc, /if \(r\.ok && labSession\)/, '不能退回「只有生成成功才开窗」');
  assert.match(ipc, /finishLabProgress\(windows, r\.ok, r\.message\)/, '失败也要收掉小窗');
  assert.match(ipc, /if \(labGeneratingPending\) \{[\s\S]{0,300}?return;/, '生成中重复点球要短路，不重复烧模型');
  assert.match(ipc, /if \(wasGenerating\) dismissLabProgress\(deps\.windows\)/, '取消要撤掉常驻小窗');
  assert.match(ipc, /!labGate\.isLive\(\{ gen, signal \}\)/, '旧一代结果不能弹窗');
});

test('Vbeta-fix5：上游提示词显式处理否定语境，且同题缓存指纹已刷新', () => {
  const ipc = read('src/main/ipc.ts');
  const start = ipc.indexOf('const SCENE_VIEW_HINT');
  const hintDef = ipc.slice(start, ipc.indexOf("].join('\\n');", start));
  assert.ok(hintDef.length > 200, '要能取到完整的 SCENE_VIEW_HINT 定义段');
  assert.match(hintDef, /Vbeta-fix11 场景规范补充/,
    '首行必须递增：云端 fingerprintOf 含 text，不改首行会继续命中旧的错误场景缓存');
  assert.match(hintDef, /参数必须按题取/, '提示词必须禁止造题干排除的量（不计重力却给 g）');
  assert.match(hintDef, /平行板电场/, '平面轨迹题要显式判 2D');
  assert.match(hintDef, /否定句按否定处理/,
    '必须告诉模型「没有 X」是否定，不能按肯定语境画元件');
  assert.match(hintDef, /无论开关是否闭合/,
    '同时要给出反例，避免「无论开关」「内阻不计」被误伤成否定元件');

  // planePromptSection() 是桌面与云端共用的单一真源，直接取真实下发文本
  const prompt = plane.planePromptSection();
  assert.match(prompt, /否定句按否定处理/, '2D 规范里也要有否定语境规则');
  assert.match(prompt, /不构成「题目里有它」的证据/, '要禁止照抄示例元件');
  assert.match(prompt, /无论开关是否闭合/, '2D 规范也要保留反例');

  // 提示词只是上游约束，本地救援层必须真能纠正被否定的元件
  const f = rescue.circuitFeatures({}, '电路中没有滑动变阻器，也没有开关，只接了电源与定值电阻。');
  assert.equal(f.rheostat, false, '「没有滑动变阻器」必须判为不存在');
  assert.deepEqual(f.switchKeys, [], '「也没有开关」必须判为不存在');
  const positive = rescue.circuitFeatures({}, '无论开关 S 是否闭合，滑动变阻器都要接入；电源内阻不计。');
  assert.ok(positive.switchKeys.length > 0, '「无论开关是否闭合」不能误伤成否定元件');
  assert.equal(positive.rheostat, true, '肯定语境里的滑动变阻器不能丢');
});
