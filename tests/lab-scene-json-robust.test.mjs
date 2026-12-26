// 场景 JSON 解析鲁棒性回归测试（fix9）
//
// 背景：用户报「按题生成成功，已保留当前实验：回复里没有可用的场景 JSON」。
// 真因是模型常返回「像 JSON 但语法不标准」的内容——裸表达式（"at":[d,0,0]）、
// // 注释、尾随逗号、单引号、裸 key、空 motion、模型自创物理常量（mu0）等。
// 这些都会导致 JSON.parse 直接失败，从而兜底到「没有可用的场景 JSON」。
//
// 本测试把真实模型输出（硅基流动 Qwen3-VL-32B 读《磁感应强度 磁通量》PPT 第 16 页）
// 作为固化样例：没有 quoteBareExpressions / 空 motion / 物理常量 三处修复中的任意一处，
// 下面第 1 个用例都会 FAIL。
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { test } from 'node:test';
import assert from 'node:assert';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { parseLabSceneSpec, buildSceneSystemPrompt } = require(
  join(here, '..', 'dist-electron', 'shared', 'lab-scene.js'),
);

// 真实模型原始输出（修复前必败）：裸表达式 d / d/2 / r、空 motion、mu0 常量
const REAL_SLIDE16_MALFORMED = `{"title":"两平行电流的磁场叠加","subject":"physics","brief":"两根反向等大电流在等距点P产生的磁场矢量叠加","principle":"安培定则（右手螺旋定则）和磁场叠加原理","hint":"观察B1和B2的方向，用矢量加法求合场强B","params":[{"key":"I","label":"电流大小 I","min":1,"max":10,"step":1,"def":2,"unit":"A"},{"key":"d","label":"导线间距 d","min":1,"max":10,"step":1,"def":4,"unit":"m"},{"key":"r","label":"P点到导线距离 r","min":1,"max":10,"step":1,"def":3,"unit":"m"}],"objects":[{"kind":"line","points":[["0","0","0"],["d","0","0"]],"color":"#000000"},{"kind":"label","text":"M","at":[0,0.3,0],"color":"#000000"},{"kind":"label","text":"N","at":[d,0.3,0],"color":"#000000"},{"kind":"label","text":"I₁","at":[0,-0.3,0],"color":"#000000"},{"kind":"label","text":"I₂","at":[d,-0.3,0],"color":"#000000"},{"kind":"arrow","from":[0,0,0],"to":[0,0.5,0],"color":"#0000ff"},{"kind":"arrow","from":[d,0,0],"to":[d,0.5,0],"color":"#ff0000"},{"kind":"label","text":"P","at":[d/2,r,0],"color":"#000000"},{"kind":"arrow","from":[0,0,0],"to":[d/2,r,0],"color":"#000000","opacity":0.3},{"kind":"arrow","from":[d,0,0],"to":[d/2,r,0],"color":"#000000","opacity":0.3},{"kind":"arrow","from":[d/2,r,0],"to":[d/2,r+0.5,0],"color":"#0000ff","label":"B₁","at":[d/2,r+0.7,0],"color":"#0000ff"},{"kind":"arrow","from":[d/2,r,0],"to":[d/2,r+0.5,0],"color":"#ff0000","label":"B₂","at":[d/2,r+0.7,0],"color":"#ff0000"},{"kind":"arrow","from":[d/2,r,0],"to":[d/2,r+1.0,0],"color":"#000000","label":"B","at":[d/2,r+1.2,0],"color":"#000000"}],"motion":{"state":[],"init":[],"derivs":[]},"readouts":[{"label":"B₁大小","expr":"(mu0*I)/(2*pi*r)","unit":"T"},{"label":"B₂大小","expr":"(mu0*I)/(2*pi*r)","unit":"T"},{"label":"合场强B","expr":"(mu0*I)/(pi*r)","unit":"T"}]}`;

// 真实模型输出（PPT 第 6 页 B 定义）：裸表达式 + 空 motion
const REAL_SLIDE6_MALFORMED = `{"title":"磁感应强度定义演示","subject":"physics","brief":"演示磁感应强度B的定义：通电直导线垂直磁场时，B=F/(IL)","principle":"B=F/(IL)","hint":"拖动电流I或导线长度L，观察安培力F和磁感应强度B的变化","params":[{"key":"I","label":"电流 I","min":0.1,"max":5,"step":0.1,"def":2,"unit":"A"},{"key":"L","label":"导线长度 L","min":0.1,"max":2,"step":0.1,"def":1,"unit":"m"},{"key":"B","label":"磁感应强度 B","min":0.1,"max":1,"step":0.1,"def":0.5,"unit":"T"}],"objects":[{"kind":"line","points":[["-2",0,0],["2",0,0]],"color":"#0000ff"},{"kind":"line","points":[["0","-2",0],["0","2",0]],"color":"#ff0000"},{"kind":"box","size":[0.1,0.1,1.2],"at":[0,0,0],"rot":[0,0,0],"color":"#ffff00"},{"kind":"arrow","from":[0,0,0],"to":[0,0,"B"],"color":"#00ff00"},{"kind":"label","text":"B","at":[0,0,"B+0.3"],"color":"#00ff00"},{"kind":"arrow","from":[0,0,0],"to":[0,"I*L",0],"color":"#0000ff"},{"kind":"label","text":"F","at":[0,"I*L+0.3",0],"color":"#0000ff"}],"motion":{"state":[],"init":[],"derivs":[]},"readouts":[{"label":"安培力 F","expr":"I*L*B","unit":"N"},{"label":"磁感应强度 B","expr":"B","unit":"T"}]}`;

test('真实模型输出（第16页，裸表达式+空motion+mu0）现在能解析', () => {
  const r = parseLabSceneSpec(REAL_SLIDE16_MALFORMED);
  assert.ok(r.ok, '应解析成功，实际失败：' + (r.ok ? '' : r.reason));
  assert.equal(r.spec.title, '两平行电流的磁场叠加');
  assert.equal(r.spec.objects.length, 13);
  assert.equal(r.spec.motion, null, '空 state 应等价于静态场景');
  // mu0 应作为物理常量被识别，readouts 表达式可编译
  assert.equal(r.spec.readouts.length, 3);
});

test('真实模型输出（第6页，B定义）现在能解析', () => {
  const r = parseLabSceneSpec(REAL_SLIDE6_MALFORMED);
  assert.ok(r.ok, '应解析成功，实际失败：' + (r.ok ? '' : r.reason));
  assert.equal(r.spec.objects.length, 7);
  assert.equal(r.spec.motion, null);
});

test('带 // 与 /* */ 注释的 JSON 能解析', () => {
  const raw = `{
    // 这是一条行注释
    "title": "斜面", /* 块注释 */
    "subject": "physics",
    "params": [],
    "objects": [{"kind":"sphere","r":0.2,"at":[0,0,0],"color":"#ffffff"}],
    "motion": {"state":[],"init":[],"derivs":[]}
  }`;
  const r = parseLabSceneSpec(raw);
  assert.ok(r.ok, '注释应被剥离：' + (r.ok ? '' : r.reason));
});

test('尾随逗号能解析', () => {
  const raw = `{"title":"x","subject":"physics","params":[{"key":"a","label":"a","min":1,"max":2,"def":1,},],"objects":[{"kind":"sphere","r":0.2,"at":[0,0,0],"color":"#ffffff"}],"motion":{"state":[],"init":[],"derivs":[]},}`;
  const r = parseLabSceneSpec(raw);
  assert.ok(r.ok, '尾随逗号应被剥离：' + (r.ok ? '' : r.reason));
});

test('单引号字符串能解析', () => {
  const raw = `{'title':'x','subject':'physics','params':[],'objects':[{'kind':'sphere','r':0.2,'at':[0,0,0],'color':'#ffffff'}],'motion':{'state':[],'init':[],'derivs':[]}}`;
  const r = parseLabSceneSpec(raw);
  assert.ok(r.ok, '单引号应转双引号：' + (r.ok ? '' : r.reason));
});

test('裸 key（未加引号的字段名）能解析', () => {
  const raw = `{title:'x',subject:'physics',params:[],objects:[{kind:'sphere',r:0.2,at:[0,0,0],color:'#ffffff'}],motion:{state:[],init:[],derivs:[]}}`;
  const r = parseLabSceneSpec(raw);
  assert.ok(r.ok, '裸 key 应被补引号：' + (r.ok ? '' : r.reason));
});

test('代码/标记语言仍被拒绝', () => {
  const raw = `{"title":"<script>alert(1)</script>","subject":"physics","params":[],"objects":[],"motion":{"state":[],"init":[],"derivs":[]}}`;
  const r = parseLabSceneSpec(raw);
  assert.ok(!r.ok);
  assert.match(r.reason, /代码|标记/);
});

test('彻底残缺（花括号都不平衡）仍优雅失败而非抛异常', () => {
  const raw = `模型说：这道题是斜面木块，我帮你生成一个实验吧，但是没有输出 JSON。`;
  const r = parseLabSceneSpec(raw);
  assert.ok(!r.ok);
  assert.ok(typeof r.reason === 'string' && r.reason.length > 0);
});

test('系统提示词明确禁止漏引号的表达式写法', () => {
  const p = buildSceneSystemPrompt();
  assert.match(p, /at":\["d",0,0\]/);
  assert.match(p, /at":\[d,0,0\]/);
});

// —————————————————————————————————————————————
// Valpha-fix11：max_tokens 截断的补救
// 老师看到的「三道题三个不同错误」里，有一类就是输出被截断：
// 模型写到位图一半就被 max_tokens 掐断，解析层按「首个 { 到末个 }」去切，
// 结果是「JSON 合法了，但第二个物体被静默吞掉」——比报错更糟，因为老师不知道少了东西。
// —————————————————————————————————————————————
test('max_tokens 截断：已写全的物体必须保留，不能被「末个 }」切断', () => {
  const raw = `{"title":"正方形顶点电流磁场合成","subject":"physics","params":[{"key":"I","min":0.1,"max":10,"def":1}],"objects":[{"kind":"axes"},{"kind":"sphere","r":"0.1","at":[d/2, d/2, d/2`;
  const r = parseLabSceneSpec(raw);
  assert.ok(r.ok, '截断前缀应能救回：' + (r.ok ? '' : r.reason));
  assert.equal(r.spec.objects.length, 2, '坐标轴 + 主体球都要在');
  assert.deepEqual(r.spec.objects[1].at, ['d/2', 'd/2', 'd/2'], '截断处的数组应被补齐而不是丢弃');
  // d 没在 params 里声明 → 自动补成参数并告警（fix11 的另一半）
  assert.ok(r.spec.params.some((p) => p.key === 'd'), 'd 应被自动补成参数');
  assert.ok(r.warnings.some((w) => /已自动补充参数「d」/.test(w)), '补参必须有告警');
});

test('max_tokens 截断在物体字段中间：丢弃该物体并告警，不牵连前一个', () => {
  const raw = `{"title":"t","params":[],"objects":[{"kind":"axes"},{"kind":"sphere","r":"0.1","at":[0,0,0]},{"kind":"box","size":[1,1`;
  const r = parseLabSceneSpec(raw);
  assert.ok(r.ok, '半截物体不该枪毙整场：' + (r.ok ? '' : r.reason));
  assert.deepEqual(r.spec.objects.map((o) => o.kind), ['axes', 'sphere']);
  assert.match(r.warnings.join('\n'), /已忽略 1 个无法识别的物体/);
});

test('截断在表达式中间：报「表达式不完整」，而不是甩一句「缺少 title」', () => {
  const raw = `{"title":"t","params":[],"objects":[{"kind":"axes"},{"kind":"sphere","r":"0.1","at":[d/2,d/2,d/`;
  const r = parseLabSceneSpec(raw);
  assert.ok(!r.ok, '半截表达式无法静态判断物理含义，必须拒绝');
  // 候选里混着嵌套小对象（{"kind":"axes"}），它们的「缺少 title」不能盖掉真正的错因
  assert.doesNotMatch(r.reason, /缺少 title/);
  assert.match(r.reason, /表达式/);
});

// —————————————————————————————————————————————
// Valpha-fix12：裸变量写在数组里（模型最爱的省事写法）
//
// 真机抓到的那一份：`"at":[r,0,0]`、`"at":[-r,0,0]`、`"points":[[-r,0,0],[r,0,0]]`。
// 旧修复器逐个标识符补引号，把 `[-r,0,0]` 改成 `[-"r",0,0]` —— 比原文更坏，
// JSON 直接非法。现在整段表达式一起加引号，`-r` / `d/2` / `max(0,sin(x))` 都能过。
// —————————————————————————————————————————————
test('裸变量在数组里：at:[r,0,0] / 负号 [-r,0,0] 都要能修', () => {
  const raw = JSON.stringify({ title: 't', params: [] }).replace(
    '"params":[]',
    '"params":[{"key":"r","min":0.01,"max":1,"step":0.01,"def":0.1}],"objects":[{"kind":"axes"},{"kind":"sphere","at":[r,0,0]},{"kind":"sphere","at":[-r,0,0]}]',
  );
  const fixed = raw.replace(/"at":\[(r|-r),0,0\]/g, '"at":[$1,0,0]');
  const r = parseLabSceneSpec(fixed);
  assert.ok(r.ok, '裸变量应被补成字符串：' + (r.ok ? '' : r.reason));
  assert.deepEqual(r.spec.objects[1].at, ['r', '0', '0']);
  assert.deepEqual(r.spec.objects[2].at, ['-r', '0', '0']);
});

test('嵌套数组里带负号的裸变量：points:[[-r,0,0],[r,0,0]]', () => {
  const raw = `{"title":"t","params":[{"key":"r","min":0.1,"max":2,"step":0.1,"def":1}],"objects":[{"kind":"line","points":[[-r,0,0],[r,0,0]]},{"kind":"sphere","at":[0,0,0]}]}`;
  const r = parseLabSceneSpec(raw);
  assert.ok(r.ok, '嵌套数组里的负号不能把 JSON 弄坏：' + (r.ok ? '' : r.reason));
  assert.deepEqual(r.spec.objects[0].points, [['-r', '0', '0'], ['r', '0', '0']]);
});

test('表达式里有函数逗号：at:[max(0,a),0,0] 不被当成数组分隔符', () => {
  const raw = `{"title":"t","params":[{"key":"a","min":0,"max":1,"step":0.1,"def":0.5}],"objects":[{"kind":"sphere","at":[max(0,a),0,0]}]}`;
  const r = parseLabSceneSpec(raw);
  assert.ok(r.ok, r.ok ? '' : r.reason);
  assert.deepEqual(r.spec.objects[0].at, ['max(0,a)', '0', '0']);
});

test('真机原样：磁场题（裸变量 + 10^(-7) 读数）整份可解析', () => {
  const raw = `{"title":"通电直导线的磁场","subject":"physics","brief":"无限长直导线通有向上电流，求其右侧A点和左侧B点的磁场方向及A点磁感应强度大小","principle":"安培定则（右手螺旋定则）；B=μ0I/(2πr)","hint":"观察导线两侧箭头方向，拖动A点距离r改变，看B值变化","params":[{"key":"I","label":"电流 I","min":0.1,"max":10,"step":0.1,"def":2,"unit":"A"},{"key":"r","label":"A点距导线 r","min":0.01,"max":1,"step":0.01,"def":0.1,"unit":"m"}],"objects":[{"kind":"cylinder","r":0.02,"h":2,"at":[0,0,0]},{"kind":"sphere","r":0.05,"at":[r,0,0]},{"kind":"sphere","r":0.05,"at":[-r,0,0]},{"kind":"arrow","from":[0,0,0],"to":[0,0.5,0]},{"kind":"arrow","from":[r,0,0],"to":[r,0.2,0]},{"kind":"line","points":[[-r,0,0],[r,0,0]]},{"kind":"label","text":"A","at":[r,0.15,0]},{"kind":"axes","len":1.5}],"readouts":[{"label":"A点磁感应强度","expr":"4*3.1415926535*10^(-7)*I/(2*3.1415926535*r)","unit":"T"}]}`;
  const r = parseLabSceneSpec(raw);
  assert.ok(r.ok, '真机这份必须能过：' + (r.ok ? '' : r.reason));
  assert.equal(r.spec.objects.length, 8);
  assert.equal(r.spec.readouts[0].expr, '4*3.1415926535*10^(-7)*I/(2*3.1415926535*r)');
});

test('读数里的 ^ 是乘方，不是按位异或', () => {
  const { compileExpr } = require(join(here, '..', 'dist-electron', 'shared', 'lab-expr.js'));
  const c = compileExpr('10^(-7)*2');
  assert.ok(c.ok, c.ok ? '' : c.error);
  assert.ok(Math.abs(c.expr.eval({}) - 2e-7) < 1e-12, '10^(-7) 必须等于 1e-7');
});
