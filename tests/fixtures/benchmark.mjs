/**
 * benchmark.mjs —— 试验台「基准回归套题」golden 题集。
 *
 * 每一题都是一份**模型应当输出的原始 scene JSON**（即 parseLabSceneSpec 的直接入参）。
 * harness（tests/lab-benchmark.test.mjs）会把它们逐一喂进真实解析管线，断言：
 *   · 解析成功（ok）
 *   · 无死控件（参数既不被表达式引用、也不在题干出现）
 *   · 读数表达式变量全声明
 *   · 期望参数存在 / 被否定语境排除的参数确实消失
 *   · 读数数量达标、view 符合预期
 *
 * 这是「生成准确、质量无误」的回归基线：以后每次改提示词 / 改护栏，只要这套题全绿，
 * 就能证明没有把已经能正确生成的题改坏。新增题型时往这里加 case 即可。
 *
 * 想用**真实 HY3 生成结果**做回归？把模型回复里抽出的 JSON 丢进 tests/fixtures/generated/
 * （见该目录 README），harness 会自动把它们纳入同样的断言。
 */

/** @typedef {{ id:string, discipline:string, view:'2d'|'3d', json:any, expect?:{ params?:string[], forbid?:string[], minReadouts?:number } }} Golden */

/** @type {Golden[]} */
export const GOLDEN = [
  // —— 物理·电学 ——
  {
    id: 'phy-circuit-lamp', discipline: 'physics', view: '2d',
    json: {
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
    },
    expect: { params: ['Vr', 'x'], minReadouts: 3 },
  },
  {
    id: 'phy-resistor-fixed', discipline: 'physics', view: '2d',
    json: {
      title: '定值电阻', subject: 'physics', view: '2d',
      brief: '电阻 R1 与 R2 串联，电源电压 U，求总电流', principle: 'I=U/(R1+R2)',
      params: [{ key: 'R1', label: 'R1', min: 1, max: 50, def: 10, unit: 'Ω' }, { key: 'R2', label: 'R2', min: 1, max: 50, def: 20, unit: 'Ω' }, { key: 'U', label: '电压', min: 1, max: 20, def: 6, unit: 'V' }],
      plane: {
        elements: [{ id: 'bat', kind: 'battery', at: [160, 300], label: 'U' }, { id: 'r1', kind: 'resistor', at: [380, 300], label: 'R1' }, { id: 'r2', kind: 'resistor', at: [580, 300], label: 'R2' }],
        wires: [{ points: [[160, 300], [380, 300], [580, 300], [760, 300]] }],
        readouts: [{ label: '总电流', expr: 'U/(R1+R2)', unit: 'A' }],
      },
    },
    expect: { params: ['R1', 'R2', 'U'], forbid: ['x'], minReadouts: 1 },
  },

  // —— 物理·力学 ——
  {
    id: 'phy-projectile', discipline: 'physics', view: '2d',
    json: {
      title: '平抛运动', subject: 'physics', view: '2d',
      brief: '初速度 v0，抛射角 a，重力加速度 g，求水平射程', principle: 'R=v0²sin2a/g',
      params: [{ key: 'v0', label: '初速度', min: 1, max: 30, def: 10, unit: 'm/s' }, { key: 'a', label: '抛射角', min: 0, max: 90, def: 45, unit: '°' }, { key: 'g', label: '重力加速度', min: 1, max: 20, def: 9.8, unit: 'm/s²' }],
      plane: { elements: [{ id: 'p', kind: 'dot', at: ['100+600*x', '480-300*y'], label: '抛体' }, { id: 'ground', kind: 'line', at: [80, 480], to: [880, 0] }], wires: [{ points: [[100, 480], ['100+600*x', '480-300*y']] }], draggables: [{ id: 'px', kind: 'point', param: 'x', track: [100, 480, 700, 480], label: '落点' }], readouts: [{ label: '水平射程', expr: 'v0*v0*sin(2*a*pi/180)/g', unit: 'm' }] },
    },
    expect: { params: ['v0', 'a', 'g'], minReadouts: 1 },
  },
  {
    id: 'phy-incline', discipline: 'physics', view: '2d',
    json: {
      title: '斜面临界角', subject: 'physics', view: '2d',
      brief: '斜面倾角 alpha，摩擦系数 mu，求临界角', principle: 'tanθc=μ',
      params: [{ key: 'alpha', label: '倾角', min: 0, max: 90, def: 30, unit: '°' }, { key: 'mu', label: '摩擦系数', min: 0, max: 1, def: 0.3 }],
      plane: { elements: [{ id: 'inc', kind: 'incline', at: [480, 360] }, { id: 'blk', kind: 'block', at: ['300+360*(alpha/60)', '330-120*(alpha/60)'] }], readouts: [{ label: '临界角', expr: 'atan(mu)*180/pi', unit: '°' }] },
    },
    expect: { params: ['alpha', 'mu'], minReadouts: 1 },
  },
  {
    id: 'phy-spring', discipline: 'physics', view: '2d',
    json: {
      title: '弹簧振子', subject: 'physics', view: '2d',
      brief: '质量 m，劲度 k，求周期', principle: 'T=2π√(m/k)',
      params: [{ key: 'm', label: '质量', min: 0.1, max: 10, def: 1, unit: 'kg' }, { key: 'k', label: '劲度', min: 1, max: 200, def: 50, unit: 'N/m' }],
      plane: { elements: [{ id: 'sp', kind: 'spring', at: [200, 300], to: ['200+200*x', 300] }, { id: 'blk', kind: 'box', at: ['200+200*x', 300] }], draggables: [{ id: 'px', kind: 'point', param: 'x', track: [200, 300, 600, 300], label: '位移' }], readouts: [{ label: '周期 T', expr: '2*pi*sqrt(m/k)', unit: 's' }] },
    },
    expect: { params: ['m', 'k'], minReadouts: 1 },
  },
  {
    id: 'phy-freefall', discipline: 'physics', view: '2d',
    json: {
      title: '自由落体', subject: 'physics', view: '2d',
      brief: '下落高度 h，重力加速度 g，求时间', principle: 't=√(2h/g)',
      params: [{ key: 'h', label: '高度', min: 1, max: 200, def: 20, unit: 'm' }, { key: 'g', label: '重力加速度', min: 1, max: 20, def: 9.8, unit: 'm/s²' }],
      plane: { elements: [{ id: 'ball', kind: 'sphere', at: ['480', '100+h*2'] }, { id: 'ground', kind: 'line', at: [80, 500], to: [880, 0] }], readouts: [{ label: '下落时间', expr: 'sqrt(2*h/g)', unit: 's' }] },
    },
    expect: { params: ['h', 'g'], minReadouts: 1 },
  },
  {
    id: 'phy-lever', discipline: 'physics', view: '2d',
    json: {
      title: '杠杆平衡', subject: 'physics', view: '2d',
      brief: '动力 F1 作用在距支点 L1 处，阻力臂 L2，求阻力 F2', principle: 'F1·L1=F2·L2',
      params: [{ key: 'F1', label: '动力', min: 1, max: 100, def: 20, unit: 'N' }, { key: 'L1', label: '动力臂', min: 0.1, max: 5, def: 1, unit: 'm' }, { key: 'L2', label: '阻力臂', min: 0.1, max: 5, def: 2, unit: 'm' }],
      plane: { elements: [{ id: 'pivot', kind: 'circle', at: [480, 300], label: '支点' }, { id: 'bar', kind: 'line', at: [200, 300], to: [760, 0] }], readouts: [{ label: '阻力 F2', expr: 'F1*L1/L2', unit: 'N' }] },
    },
    expect: { params: ['F1', 'L1', 'L2'], minReadouts: 1 },
  },
  {
    id: 'phy-centripetal', discipline: 'physics', view: '2d',
    json: {
      title: '向心力', subject: 'physics', view: '2d',
      brief: '质量 m 的物块以速度 v 在半径 r 的圆轨上运动，求向心力', principle: 'F=mv²/r',
      params: [{ key: 'm', label: '质量', min: 0.1, max: 10, def: 2, unit: 'kg' }, { key: 'v', label: '速度', min: 1, max: 50, def: 10, unit: 'm/s' }, { key: 'r', label: '半径', min: 0.5, max: 20, def: 5, unit: 'm' }],
      plane: { elements: [{ id: 'c', kind: 'circle', at: [480, 300], label: '圆心' }, { id: 'blk', kind: 'box', at: ['480+200', '300'] }], readouts: [{ label: '向心力', expr: 'm*v*v/r', unit: 'N' }] },
    },
    expect: { params: ['m', 'v', 'r'], minReadouts: 1 },
  },

  // —— 物理·光学 ——
  {
    id: 'phy-lens', discipline: 'physics', view: '2d',
    json: {
      title: '凸透镜成像', subject: 'physics', view: '2d',
      brief: '物距 u，焦距 f，求像距 v', principle: '1/v=1/f-1/u',
      params: [{ key: 'u', label: '物距', min: 5, max: 100, def: 30, unit: 'cm' }, { key: 'f', label: '焦距', min: 1, max: 50, def: 10, unit: 'cm' }],
      plane: { elements: [{ id: 'lens', kind: 'lens', at: [480, 300] }, { id: 'obj', kind: 'arrow', at: [480 - 30, 300], to: [0, -60] }], readouts: [{ label: '像距 v', expr: '1/(1/f-1/u)', unit: 'cm' }] },
    },
    expect: { params: ['u', 'f'], minReadouts: 1 },
  },
  {
    id: 'phy-refraction', discipline: 'physics', view: '2d',
    json: {
      title: '折射定律', subject: 'physics', view: '2d',
      brief: '光从折射率 n1 介质以入射角 t1 射入 n2 介质，求折射角 t2', principle: 'n1·sinθ1=n2·sinθ2',
      params: [{ key: 'n1', label: '介质1折射率', min: 1, max: 2.5, def: 1, step: 0.01 }, { key: 'n2', label: '介质2折射率', min: 1, max: 2.5, def: 1.5, step: 0.01 }, { key: 't1', label: '入射角', min: 0, max: 89, def: 30, unit: '°' }],
      plane: { elements: [{ id: 'intf', kind: 'line', at: [480, 300], to: [480, 0] }, { id: 'na', kind: 'arrow', at: [480, 300], to: [-120, -90], label: '入射' }], readouts: [{ label: '折射角', expr: 'asin(n1*sin(t1*pi/180)/n2)*180/pi', unit: '°' }] },
    },
    expect: { params: ['n1', 'n2', 't1'], minReadouts: 1 },
  },

  // —— 物理·热学 ——
  {
    id: 'phy-heat-engine', discipline: 'physics', view: '2d',
    json: {
      title: '热机效率', subject: 'physics', view: '2d',
      brief: '热机从高温热源吸收热量 Q，对外做功 W，求效率', principle: 'η=W/Q',
      params: [{ key: 'Q', label: '吸热量', min: 100, max: 2000, def: 1000, unit: 'J' }, { key: 'W', label: '做功', min: 10, max: 1000, def: 400, unit: 'J' }],
      plane: { elements: [{ id: 'src', kind: 'circle', at: [200, 200], label: '热源' }, { id: 'eng', kind: 'box', at: [480, 300], label: '热机' }, { id: 'sink', kind: 'circle', at: [760, 400], label: '冷源' }], readouts: [{ label: '效率 η', expr: 'W/Q', unit: '' }] },
    },
    expect: { params: ['Q', 'W'], minReadouts: 1 },
  },

  // —— 化学 ——
  {
    id: 'chem-titration', discipline: 'chemistry', view: '2d',
    json: {
      title: '酸碱滴定', subject: 'chemistry', view: '2d',
      brief: '酸体积 Va，酸浓度 Ca，求终点 pH', principle: 'pH=7',
      params: [{ key: 'Va', label: '酸体积', min: 1, max: 50, def: 25, unit: 'mL' }, { key: 'Ca', label: '酸浓度', min: 0.01, max: 2, def: 0.1, unit: 'mol/L' }],
      plane: { elements: [{ id: 'flask', kind: 'flask', at: [480, 320] }, { id: 'drop', kind: 'dot', at: [480, 200] }], readouts: [{ label: '终点 pH', expr: '7' }] },
    },
    expect: { params: ['Va', 'Ca'], minReadouts: 1 },
  },
  {
    id: 'chem-electrolysis', discipline: 'chemistry', view: '2d',
    json: {
      title: '电解电量', subject: 'chemistry', view: '2d',
      brief: '电解池电流 I 持续 t 秒，求通过的电量', principle: 'Q=It',
      params: [{ key: 'I', label: '电流', min: 0.1, max: 10, def: 2, unit: 'A' }, { key: 't', label: '时间', min: 1, max: 600, def: 60, unit: 's' }],
      plane: { elements: [{ id: 'ps', kind: 'circle', at: [240, 300], label: '+' }, { id: 'ng', kind: 'circle', at: [720, 300], label: '-' }], wires: [{ points: [[240, 300], [480, 300], [720, 300]] }], readouts: [{ label: '电量 Q', expr: 'I*t', unit: 'C' }] },
    },
    expect: { params: ['I', 't'], minReadouts: 1 },
  },

  // —— 数学 ——
  {
    id: 'math-sine', discipline: 'math', view: '2d',
    json: {
      title: '正弦函数', subject: 'math', view: '2d',
      brief: '振幅 A，角频率 k，求周期', principle: 'T=2π/k',
      params: [{ key: 'A', label: '振幅', min: 0.5, max: 5, def: 2 }, { key: 'k', label: '角频率', min: 0.2, max: 5, def: 1 }],
      plane: { elements: [{ id: 'cv', kind: 'curve', at: [480, 300], expr: 'A*sin(k*x)', x0: -3, x1: 3 }], readouts: [{ label: '周期 T', expr: '2*pi/k' }] },
    },
    expect: { params: ['A', 'k'], minReadouts: 1 },
  },
  {
    id: 'math-exp', discipline: 'math', view: '2d',
    json: {
      title: '指数函数', subject: 'math', view: '2d',
      brief: '系数 A，增长率 k，求 x=2 处的函数值', principle: 'y=A·e^(kx)',
      params: [{ key: 'A', label: '系数', min: 0.5, max: 5, def: 1 }, { key: 'k', label: '增长率', min: -2, max: 2, def: 0.5 }],
      plane: { elements: [{ id: 'cv', kind: 'curve', at: [480, 300], expr: 'A*exp(k*x)', x0: -3, x1: 3 }], readouts: [{ label: 'x=2 处 y', expr: 'A*exp(k*2)' }] },
    },
    expect: { params: ['A', 'k'], minReadouts: 1 },
  },

  // —— 生物（遗传图解，2D）——
  {
    id: 'bio-punnett', discipline: 'biology', view: '2d',
    json: {
      title: '隐性性状概率', subject: 'biology', view: '2d',
      brief: '某显性基因频率为 p，求后代为隐性纯合（概率 p²）的比例', principle: '隐性纯合频率 = p²',
      params: [{ key: 'p', label: '隐性基因频率', min: 0, max: 1, def: 0.3, step: 0.01 }],
      plane: { elements: [{ id: 'sq', kind: 'box', at: [380, 200], label: '♀' }, { id: 'sq2', kind: 'box', at: [580, 200], label: '♂' }, { id: 'cell', kind: 'circle', at: [480, 420], label: '后代' }], readouts: [{ label: '隐性纯合比例', expr: 'p*p', unit: '' }] },
    },
    expect: { params: ['p'], minReadouts: 1 },
  },

  // —— 否定语境保真：不计重力 / 垂直射入 → 不应出现 g / θ ——
  {
    id: 'phy-charged-plate', discipline: 'physics', view: '2d',
    json: {
      title: '带电粒子偏转', subject: 'physics', view: '2d',
      brief: '不计粒子重力，沿垂直于电场方向射入。板长 L，板间电压 U，求偏转量', principle: '类平抛',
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
    },
    expect: { params: ['L', 'U'], forbid: ['g', 'theta'], minReadouts: 1 },
  },

  // —— 地理（等高线地形图，2D）——
  {
    id: 'geo-contour', discipline: 'geography', view: '2d',
    json: {
      title: '等高线相对高度', subject: 'geography', view: '2d',
      brief: '等高距 h0，A、B 两点间穿过的等高线条数为 n，求两点相对高度', principle: '相对高度=(n-1)·h0',
      params: [{ key: 'h0', label: '等高距', min: 10, max: 200, def: 50, unit: 'm' }, { key: 'n', label: '等高线条数', min: 2, max: 20, def: 5, step: 1 }],
      plane: { elements: [{ id: 'a', kind: 'circle', at: [240, 200], label: 'A' }, { id: 'b', kind: 'circle', at: [720, 400], label: 'B' }, { id: 'line', kind: 'line', at: [240, 200], to: [480, 0] }], readouts: [{ label: '相对高度', expr: '(n-1)*h0', unit: 'm' }] },
    },
    expect: { params: ['h0', 'n'], minReadouts: 1 },
  },

  // —— 3D 真实验（满足 requireRich 门槛）——
  {
    id: 'geo-cuboid', discipline: 'math', view: '3d',
    json: {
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
    },
    expect: { params: ['a', 'b', 'c'], minReadouts: 2 },
  },
  {
    id: 'geo-sphere', discipline: 'math', view: '3d',
    json: {
      title: '球的表面积与体积', subject: 'math', view: '3d',
      brief: '球半径 r，求体积与表面积', principle: 'V=4/3πr³, S=4πr²',
      params: [{ key: 'r', label: '半径', min: 1, max: 20, def: 6 }],
      objects: [
        { kind: 'sphere', r: 'r*3', at: [0, 0, 0], color: '#88aaff' },
        { kind: 'box', size: [20, 20, 20], at: [60, 0, 0], color: '#ffcc00' },
        { kind: 'cylinder', r: 6, h: 50, at: [-60, 0, 0], color: '#ff6688' },
        { kind: 'plane', size: [200, 200, 0.2], at: [0, -40, 0], color: '#cccccc' },
      ],
      readouts: [{ label: '体积', expr: '4/3*pi*r*r*r' }, { label: '表面积', expr: '4*pi*r*r' }],
    },
    expect: { params: ['r'], minReadouts: 2 },
  },
  {
    id: 'geo-ramp-3d', discipline: 'physics', view: '3d',
    json: {
      title: '斜面上滑块', subject: 'physics', view: '3d',
      brief: '倾角 theta 的斜面，滑块质量 m，求沿斜面重力分量', principle: 'F=m·g·sinθ',
      params: [{ key: 'theta', label: '倾角', min: 0, max: 60, def: 30, unit: '°' }, { key: 'm', label: '质量', min: 0.5, max: 10, def: 2, unit: 'kg' }, { key: 'g', label: '重力加速度', min: 1, max: 20, def: 9.8, unit: 'm/s²' }],
      objects: [
        { kind: 'box', size: [120, 16, 80], at: [0, -20, 0], rot: ['0', '0', 'theta*pi/180'], color: '#aaccff' },
        { kind: 'sphere', r: 14, at: ['-40*cos(theta*pi/180)', '20*sin(theta*pi/180)', 0], color: '#ffcc00' },
        { kind: 'cylinder', r: 6, h: 60, at: [80, 0, 0], color: '#ff6688' },
        { kind: 'plane', size: [240, 240, 0.2], at: [0, -60, 0], color: '#cccccc' },
      ],
      readouts: [{ label: '沿斜面分量', expr: 'm*g*sin(theta*pi/180)', unit: 'N' }, { label: '垂直分量', expr: 'm*g*cos(theta*pi/180)', unit: 'N' }],
    },
    expect: { params: ['theta', 'm', 'g'], minReadouts: 2 },
  },
];
