/**
 * lab-quality.test.mjs —— Vbeta-fix9 试验台质量护栏回归 + 自测。
 *
 * 自己写题、自己测：覆盖物理 / 数学 / 化学，2D 与 3D，并专门构造两类历史质量缺陷：
 *   A. 读数引用了未声明变量（旧 2D 链路会整条丢掉该读数；fix9 改为自动补参保留）；
 *   B. 模型给了"死控件"（既不被任何读数/几何引用、题干也没提的参数；fix9 自动剔除）。
 *   C. 否定语境（"不计重力""沿垂直方向射入"）下的参数保真。
 *
 * 所有手写的题都必须满足：parse 成功 + 无死控件 + 读数变量全声明。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const S = require('/root/.codebuddy/artifact/2f8a7d30-9c21-4f0b-1d6d-9a6433ce8000/aibar/ex/AiBAR-源码-Vbeta/source/dist-electron/shared/lab-scene.js');
const A = require('/root/.codebuddy/artifact/2f8a7d30-9c21-4f0b-1d6d-9a6433ce8000/aibar/ex/AiBAR-源码-Vbeta/source/dist-electron/shared/lab-audit.js');
const P = require('/root/.codebuddy/artifact/2f8a7d30-9c21-4f0b-1d6d-9a6433ce8000/aibar/ex/AiBAR-源码-Vbeta/source/dist-electron/shared/lab-plane.js');
const E = require('/root/.codebuddy/artifact/2f8a7d30-9c21-4f0b-1d6d-9a6433ce8000/aibar/ex/AiBAR-源码-Vbeta/source/dist-electron/shared/lab-expr.js');

const parse = S.parseLabSceneSpec;

/** 收集一个已解析 spec 里所有被表达式引用的变量（含 bind/param 绑定） */
function referencedVars(spec) {
  return A.collectSceneExprVars(spec);
}

/** 题干四段文本，用于"参数名是否出现在题干"的判定 */
function briefText(spec) {
  return [spec.brief, spec.principle, spec.hint].filter(Boolean).join(' ');
}

/** 死控件 = 参数既不被任何表达式引用、也不在题干里出现 */
function deadControls(spec) {
  const refs = referencedVars(spec);
  const text = briefText(spec);
  const dead = [];
  for (const p of spec.params) {
    const key = p.key;
    if (['t', 'pi', 'e'].includes(key)) continue;
    const ref = refs.has(key);
    const inText = text ? new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text) : false;
    if (!ref && !inText) dead.push(key);
  }
  return dead;
}

/** 读数表达式引用的变量是否都已在 params 声明（用真实的 exprVars，排除 sin/sqrt 等函数名） */
function undeclaredInReadouts(spec) {
  const keys = new Set(spec.params.map((p) => p.key));
  const reserved = new Set(['t', 'pi', 'e']);
  const bad = [];
  const scan = (expr) => {
    if (typeof expr !== 'string') return;
    const head = expr.indexOf('?') >= 0 ? expr.slice(0, expr.indexOf('?')) : expr;
    for (const v of E.exprVars(head)) if (!keys.has(v) && !reserved.has(v)) bad.push(v);
  };
  for (const r of spec.readouts) {
    scan(r.expr);
    if (r.text && r.text.when) scan(r.text.when);
  }
  return [...new Set(bad)];
}

function parse2d(json, rescue = true) {
  return parse(JSON.stringify(json), { rescuePlane: rescue });
}
function parse3d(json, rich = true) {
  return parse(JSON.stringify(json), { requireRich: rich });
}

// —— 基础：手写 8 道代表性 2D 题，必须全部无死控件、读数变量全声明 ——
const basic2d = [
  { name: '电路-灯泡正常发光', json: {
    title: '灯泡正常发光', subject: 'physics', view: '2d',
    brief: '滑动变阻器滑片位置 x，灯泡电阻 Vr，求电流表读数与灯泡功率', principle: 'I=U/R',
    params: [{ key: 'Vr', label: '灯泡电阻', min: 2, max: 20, step: 0.1, def: 10, unit: 'Ω' }, { key: 'x', label: '滑片位置', min: 0, max: 1, step: 0.01, def: 0.5, kind: 'slider' }],
    plane: {
      elements: [{ id: 'bat', kind: 'battery', at: [160, 300], label: '电源' }, { id: 'rh', kind: 'rheostat', at: [400, 300], label: '滑动变阻器' }, { id: 'am', kind: 'ammeter', at: [600, 300] }, { id: 'lamp', kind: 'lamp', at: [400, 140], label: '灯泡' }],
      wires: [{ points: [[160, 300], [400, 300], [600, 300]] }, { points: [[160, 300], [400, 140], [600, 140]] }],
      draggables: [{ id: 'slide', kind: 'slider', param: 'x', track: [360, 268, 440, 268], host: 'rh', label: '滑片' }],
      readouts: [{ label: '电流表读数', expr: '2 - x * 1.5', unit: 'A' }, { label: '灯泡电阻', expr: 'Vr/(2 - x * 1.5)', unit: 'Ω' }, { label: '灯泡功率', expr: 'Vr*(2 - x * 1.5)', unit: 'W' }],
      animation: { param: 'x', from: 0.05, to: 0.95, dur: 4, mode: 'pingpong' },
    },
  }},
  { name: '抛体-水平位移', json: {
    title: '平抛运动', subject: 'physics', view: '2d',
    brief: '初速度 v0，抛射角 a，重力加速度 g，求水平射程', principle: 'R=v0²sin2a/g',
    params: [{ key: 'v0', label: '初速度', min: 1, max: 30, def: 10, unit: 'm/s' }, { key: 'a', label: '抛射角', min: 0, max: 90, def: 45, unit: '°' }, { key: 'g', label: '重力加速度', min: 1, max: 20, def: 9.8, unit: 'm/s²' }],
    plane: { elements: [{ id: 'p', kind: 'dot', at: ['100+600*x', '480-300*y'], label: '抛体' }, { id: 'ground', kind: 'line', at: [80, 480], to: [880, 0] }], wires: [{ points: [[100, 480], ['100+600*x', '480-300*y']] }], draggables: [{ id: 'px', kind: 'point', param: 'x', track: [100, 480, 700, 480], label: '落点' }], readouts: [{ label: '水平射程', expr: 'v0*v0*sin(2*a*pi/180)/g', unit: 'm' }] },
  }},
  { name: '透镜-像距', json: {
    title: '凸透镜成像', subject: 'physics', view: '2d',
    brief: '物距 u，焦距 f，求像距 v', principle: '1/v=1/f-1/u',
    params: [{ key: 'u', label: '物距', min: 5, max: 100, def: 30, unit: 'cm' }, { key: 'f', label: '焦距', min: 1, max: 50, def: 10, unit: 'cm' }],
    plane: { elements: [{ id: 'lens', kind: 'lens', at: [480, 300] }, { id: 'obj', kind: 'arrow', at: [480 - 30, 300], to: [0, -60] }], readouts: [{ label: '像距 v', expr: '1/(1/f-1/u)', unit: 'cm' }] },
  }},
  { name: '函数-正弦曲线', json: {
    title: '正弦函数', subject: 'math', view: '2d',
    brief: '振幅 A，角频率 k，求周期', principle: 'T=2π/k',
    params: [{ key: 'A', label: '振幅', min: 0.5, max: 5, def: 2 }, { key: 'k', label: '角频率', min: 0.2, max: 5, def: 1 }],
    plane: { elements: [{ id: 'cv', kind: 'curve', at: [480, 300], expr: 'A*sin(k*x)', x0: -3, x1: 3 }], readouts: [{ label: '周期 T', expr: '2*pi/k' }] },
  }},
  { name: '斜面-临界角', json: {
    title: '斜面临界角', subject: 'physics', view: '2d',
    brief: '斜面倾角 alpha，摩擦系数 mu，求临界角', principle: 'tanθc=μ',
    params: [{ key: 'alpha', label: '倾角', min: 0, max: 90, def: 30, unit: '°' }, { key: 'mu', label: '摩擦系数', min: 0, max: 1, def: 0.3 }],
    plane: { elements: [{ id: 'inc', kind: 'incline', at: [480, 360] }, { id: 'blk', kind: 'block', at: ['300+360*(alpha/60)', '330-120*(alpha/60)'] }], readouts: [{ label: '临界角', expr: 'atan(mu)*180/pi', unit: '°' }] },
  }},
  { name: '弹簧-劲度', json: {
    title: '弹簧振子', subject: 'physics', view: '2d',
    brief: '质量 m，劲度 k，求周期', principle: 'T=2π√(m/k)',
    params: [{ key: 'm', label: '质量', min: 0.1, max: 10, def: 1, unit: 'kg' }, { key: 'k', label: '劲度', min: 1, max: 200, def: 50, unit: 'N/m' }],
    plane: { elements: [{ id: 'sp', kind: 'spring', at: [200, 300], to: ['200+200*x', 300] }, { id: 'blk', kind: 'box', at: ['200+200*x', 300] }], draggables: [{ id: 'px', kind: 'point', param: 'x', track: [200, 300, 600, 300], label: '位移' }], readouts: [{ label: '周期 T', expr: '2*pi*sqrt(m/k)', unit: 's' }] },
  }},
  { name: '自由落体-高度', json: {
    title: '自由落体', subject: 'physics', view: '2d',
    brief: '下落高度 h，重力加速度 g，求时间', principle: 't=√(2h/g)',
    params: [{ key: 'h', label: '高度', min: 1, max: 200, def: 20, unit: 'm' }, { key: 'g', label: '重力加速度', min: 1, max: 20, def: 9.8, unit: 'm/s²' }],
    plane: { elements: [{ id: 'ball', kind: 'sphere', at: ['480', '100+h*2'] }, { id: 'ground', kind: 'line', at: [80, 500], to: [880, 0] }], readouts: [{ label: '下落时间', expr: 'sqrt(2*h/g)', unit: 's' }] },
  }},
  { name: '化学-浓度滴定', json: {
    title: '酸碱滴定', subject: 'chemistry', view: '2d',
    brief: '酸体积 Va，酸浓度 Ca，求终点 pH', principle: 'pH=7',
    params: [{ key: 'Va', label: '酸体积', min: 1, max: 50, def: 25, unit: 'mL' }, { key: 'Ca', label: '酸浓度', min: 0.01, max: 2, def: 0.1, unit: 'mol/L' }],
    plane: { elements: [{ id: 'flask', kind: 'flask', at: [480, 320] }, { id: 'drop', kind: 'dot', at: [480, 200] }], readouts: [{ label: '终点 pH', expr: '7' }] },
  }},
];

for (const t of basic2d) {
  test(`基础题·${t.name}：解析成功且无死控件`, () => {
    const r = parse2d(t.json);
    assert.equal(r.ok, true, `解析失败：${r.reason}`);
    const dead = deadControls(r.spec);
    assert.deepEqual(dead, [], `存在死控件：${dead.join(',')}`);
    const und = undeclaredInReadouts(r.spec);
    assert.deepEqual(und, [], `读数引用未声明变量：${und.join(',')}`);
  });
}

// —— 死控件修复：模型多给了没引用的参数 Q，必须被自动剔除 ——
test('fix9·死控件：未引用且题干未提的参数被剔除', () => {
  const json = {
    title: '串联电路', subject: 'physics', view: '2d',
    brief: '电阻 R，求电流 I=U/R', principle: 'I=U/R',
    params: [
      { key: 'R', label: '电阻', min: 1, max: 20, def: 5, unit: 'Ω' },
      { key: 'Q', label: '多余参数', min: 0, max: 1, def: 0.5 }, // 死控件：谁也没用、题干也没提
    ],
    plane: {
      elements: [{ id: 'bat', kind: 'battery', at: [160, 300] }, { id: 'r', kind: 'resistor', at: [400, 300], label: 'R' }],
      wires: [{ points: [[160, 300], [400, 300], [700, 300]] }],
      readouts: [{ label: '电流', expr: '6/R', unit: 'A' }],
    },
  };
  const r = parse2d(json);
  assert.equal(r.ok, true, r.reason);
  const keys = r.spec.params.map((p) => p.key);
  assert.ok(keys.includes('R'), '正常参数 R 应保留');
  assert.ok(!keys.includes('Q'), `死控件 Q 应被剔除，实际 params=${keys.join(',')}`);
  assert.ok(r.warnings.some((w) => /多余参数/.test(w) || /无用参数/.test(w)), `应在 warnings 说明剔除：${r.warnings.join(' | ')}`);
});

// —— 读数未声明变量修复：2D 链路不再整条丢掉该读数 ——
test('fix9·未声明变量读数：2D 链路自动补参保留读数（不再丢失）', () => {
  const json = {
    title: '自由落体', subject: 'physics', view: '2d',
    brief: '下落时间 t=√(2h/g)，求落地速度', principle: 'v=√(2gh)',
    params: [{ key: 'h', label: '高度', min: 1, max: 100, def: 20, unit: 'm' }],
    plane: {
      elements: [{ id: 'ball', kind: 'dot', at: ['480', '100+h*2'] }],
      // 读数引用了未声明的 g —— 旧链路会整条丢弃；fix9 应自动补成参数
      readouts: [{ label: '落地速度', expr: 'sqrt(2*g*h)', unit: 'm/s' }],
    },
  };
  const r = parse2d(json);
  assert.equal(r.ok, true, r.reason);
  const keys = r.spec.params.map((p) => p.key);
  assert.ok(keys.includes('g'), `未声明变量 g 应被自动补参，实际 params=${keys.join(',')}`);
  assert.equal(r.spec.readouts.length, 1, '读数应被保留而非丢弃');
  assert.equal(r.spec.readouts[0].expr, 'sqrt(2*g*h)', '读数表达式不应被改写');
});

// —— 对照：绕过 prep，直接走 validateLabPlaneSpec 应能复现"旧行为=读数被丢" ——
test('对照·未经 prep 的 2D 校验会丢掉未声明变量读数（证明确实改了行为）', () => {
  const merged = {
    params: [{ key: 'h', label: '高度', min: 1, max: 100, def: 20 }],
    elements: [{ id: 'ball', kind: 'dot', at: ['480', '100+h*2'] }],
    readouts: [{ label: '落地速度', expr: 'sqrt(2*g*h)', unit: 'm/s' }],
  };
  const direct = P.validateLabPlaneSpec(merged, { requireRich: false });
  // 旧链路：g 未声明 → 读数被丢弃 → readouts 为空
  assert.equal(direct.spec.readouts.length, 0, '未加 prep 时该读数应被丢弃（复现旧 bug）');
});

// —— 否定语境：不计重力 / 垂直射入 → 不应出现 g / θ 参数 ——
test('fix9·否定语境参数保真：不计重力则无 g，垂直射入则无 θ', () => {
  const json = {
    title: '带电粒子偏转', subject: 'physics', view: '2d',
    brief: '不计粒子重力，沿垂直于电场方向射入。板长 L，板间电压 U，求偏转量',
    principle: '类平抛',
    // 模型错误地造了 g 和 theta —— 必须被剔除
    params: [
      { key: 'L', label: '板长', min: 0.1, max: 0.5, def: 0.2, unit: 'm' },
      { key: 'U', label: '板间电压', min: 1, max: 500, def: 100, unit: 'V' },
      { key: 'g', label: '重力加速度', min: 1, max: 20, def: 9.8 },
      { key: 'theta', label: '初始角', min: 0, max: 90, def: 0, unit: '°' },
    ],
    plane: {
      elements: [{ id: 'top', kind: 'line', at: [120, 150], to: [720, 0], label: '上极板' }, { id: 'bot', kind: 'line', at: [120, 450], to: [720, 0], label: '下极板' }],
      readouts: [{ label: '偏转量', expr: 'U*L*L/(2*0.5*L)' }],
    },
  };
  const r = parse2d(json);
  assert.equal(r.ok, true, r.reason);
  const keys = r.spec.params.map((p) => p.key);
  assert.ok(!keys.includes('g'), `否定语境"不计重力"不应保留 g，实际=${keys.join(',')}`);
  assert.ok(!keys.includes('theta'), `否定语境"垂直射入"不应保留 theta，实际=${keys.join(',')}`);
  assert.ok(keys.includes('L') && keys.includes('U'), '真实参数 L/U 应保留');
});

// —— 3D 真实验：≥4 实体、≥3 种、≥2 读数，且读数引用题目参数 ——
test('fix9·3D 真实验：基础结构通过且链路干净', () => {
  const json = {
    title: '长方体体积', subject: 'math', view: '3d',
    brief: '长方体长 a 宽 b 高 c，求体积与表面积', principle: 'V=abc, S=2(ab+bc+ca)',
    params: [{ key: 'a', label: '长', min: 1, max: 10, def: 3 }, { key: 'b', label: '宽', min: 1, max: 10, def: 4 }, { key: 'c', label: '高', min: 1, max: 10, def: 5 }],
    objects: [
      { kind: 'box', size: ['a*20', 'b*20', 'c*20'], at: [0, 0, 0], color: '#88aaff' },
      { kind: 'sphere', r: 12, at: [80, 0, 0], color: '#ffcc00' },
      { kind: 'cylinder', r: 8, h: 60, at: [-80, 0, 0], color: '#ff6688' },
      { kind: 'plane', size: [200, 200, 0.2], at: [0, -60, 0], color: '#cccccc' },
    ],
    readouts: [{ label: '体积', expr: 'a*b*c' }, { label: '表面积', expr: '2*(a*b+b*c+c*a)' }],
  };
  const r = parse3d(json);
  assert.equal(r.ok, true, r.reason);
  const dead = deadControls(r.spec);
  assert.deepEqual(dead, [], `3D 存在死控件：${dead.join(',')}`);
  const und = undeclaredInReadouts(r.spec);
  assert.deepEqual(und, [], `3D 读数未声明变量：${und.join(',')}`);
});

// —— 3D 死控件同理被剔除 ——
test('fix9·3D 死控件：多余参数被剔除', () => {
  const json = {
    title: '空间向量', subject: 'math', view: '3d',
    brief: '求向量模长', principle: '|v|=√(x²+y²+z²)',
    params: [
      { key: 'x', label: 'x', min: -10, max: 10, def: 3 },
      { key: 'y', label: 'y', min: -10, max: 10, def: 4 },
      { key: 'z', label: 'z', min: -10, max: 10, def: 5 },
      { key: 'junk', label: '废料', min: 0, max: 1, def: 0.5 },
    ],
    objects: [
      { kind: 'line', points: [[0, 0, 0], ['x*10', 'y*10', 'z*10']], color: '#ff0000' },
      { kind: 'sphere', r: 6, at: ['x*10', 'y*10', 'z*10'], color: '#00ff00' },
      { kind: 'box', size: [20, 20, 20], at: [40, 0, 0], color: '#88aaff' },
      { kind: 'cylinder', r: 8, h: 60, at: [-40, 0, 0], color: '#ff6688' },
      { kind: 'plane', size: [200, 200, 0.2], at: [0, -60, 0], color: '#cccccc' },
    ],
    readouts: [{ label: '模长', expr: 'sqrt(x*x+y*y+z*z)' }, { label: '投影长度', expr: 'sqrt(x*x+y*y)' }],
  };
  const r = parse3d(json);
  assert.equal(r.ok, true, r.reason);
  const keys = r.spec.params.map((p) => p.key);
  assert.ok(!keys.includes('junk'), `3D 死控件 junk 应被剔除，实际=${keys.join(',')}`);
});

// —— 综合：手写一道"电路无滑片"题，确保不凭空造滑片、不出现死控件 ——
test('fix9·无滑片电路：不造滑片且无死控件', () => {
  const json = {
    title: '定值电阻', subject: 'physics', view: '2d',
    brief: '电阻 R1 与 R2 串联，电源电压 U，求总电流', principle: 'I=U/(R1+R2)',
    params: [
      { key: 'R1', label: 'R1', min: 1, max: 50, def: 10, unit: 'Ω' },
      { key: 'R2', label: 'R2', min: 1, max: 50, def: 20, unit: 'Ω' },
      { key: 'U', label: '电压', min: 1, max: 20, def: 6, unit: 'V' },
    ],
    plane: {
      elements: [
        { id: 'bat', kind: 'battery', at: [160, 300], label: 'U' },
        { id: 'r1', kind: 'resistor', at: [380, 300], label: 'R1' },
        { id: 'r2', kind: 'resistor', at: [580, 300], label: 'R2' },
      ],
      wires: [{ points: [[160, 300], [380, 300], [580, 300], [760, 300]] }],
      readouts: [{ label: '总电流', expr: 'U/(R1+R2)', unit: 'A' }],
    },
  };
  const r = parse2d(json);
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(deadControls(r.spec), [], '无死控件');
  // 没有 rheostat，所以不应出现滑片相关参数 x
  assert.ok(!r.spec.params.some((p) => p.key === 'x'), '无滑片题不应出现滑片参数 x');
});
