/**
 * 「按题生成」场景提示词（Vbeta 网关版）。
 *
 * 逐字移植自 Valpha 桌面端 src/shared/lab-scene.ts 的 buildSceneSystemPrompt /
 * buildSceneUserPrompt，确保网关下发的提示词与桌面端一致 —— 这样网关产出的
 * LabSceneSpec(JSON) 能被桌面端原样 parseLabSceneSpec({requireRich:true}) 吃掉。
 *
 * 桌面端是「截图 + 视觉模型」直出；网关把它收敛为：服务端持有视觉模型 Key，
 * 桌面端只上报题目图（base64）与学科，网关拼好提示词调上游、回吐场景 JSON。
 */

import { SUBJECT_LABEL_MAP } from './subjects-map.js';

const ALL_KINDS_LINE =
  'box / sphere / cylinder / plane / line / arrow / axes / label / polyhedron / lattice / curve / surface / field / glyph / ring / arc / measure';

const EXPR_FN_LINE =
  'sin cos tan asin acos atan atan2 sinh cosh tanh exp log ln log10 log2 sqrt cbrt abs sign floor ceil round trunc min max pow hypot mod clamp';

const EXPR_ALIAS_LINE =
  'ln 与 log 等价；log10 / log2 区分；ArcCos / ACOS 等大小写不敏感；sqrt / pow / min / max / abs 等标准数学函数均可用';

const BASE_KIND_HELP = [
  '· box      长方体：{kind,size:[x,y,z],at,rot,color,opacity} → 滑块、木块、容器',
  '· sphere   球体：{kind,r,at,color} → 质点、原子、测量点',
  '· cylinder 圆柱/圆杆：{kind,r,h,at,rot,color} → 导线、立柱、试管',
  '· plane    平面/斜面/截面：{kind,size:[x,y,z],at,rot,color,opacity} → 斜面、地面、截面',
  '· line     线段：{kind,from,to,color} → 连线、轨迹辅助',
  '· arrow    矢量箭头（from→to 即真实方向）：{kind,from,to,color} → 力/速度/磁场方向',
  '· axes     坐标轴（用 axes 不是 axis）：{kind,len,at,color}',
  '· label    文字标注（4~6 个关键标注，不能替代几何）：{kind,text,at,color}',
];

const COMPOSITE_HELP = [
  '· polyhedron 立体/分子骨架：{kind,verts:[[x,y,z]...],edges:[[i,j]...],faces:[[i,j,k]...],balls:true,ballR:0.16,labels:["A","B"],faceOpacity:0.2,color}',
  '  → 数学棱柱/棱锥/截面、化学分子与配位多面体、生物衣壳；faces 自动补棱，balls 把顶点画成原子球',
  '· lattice    三维点阵：{kind,at,u,v,w,nu,nv,nw,mode:"sphere|label|glyph",r:0.12,texts:[],symbols:[],color}',
  '  → 数学格点、化学晶格原子、物理探针点阵；u/v/w 可含参数，拖滑块整片点阵会缩放',
  '· curve      参数曲线：{kind,x:"u",y:"a*sin(u)",z:"0",u0:-3,u1:3,n:48,tangent:true,color}',
  '  → 数学函数图像、物理抛体轨迹/波形、化学反应进程、生物增长曲线；u 是采样自变量',
  '· surface    曲面 z=f(x,y)：{kind,z:"sin(x)*cos(y)",x0:-3,x1:3,y0:-3,y1:3,nx:16,ny:16,color}',
  '  → 数学二元函数、物理势能面、化学电子云；表达式里用 x、y 作自变量',
  '· field      矢量场：{kind,at,u,v,nu:4,nv:3,dir:["-py","px","0"],len:0.6,color}',
  '  → 物理电场/磁场/流速场、数学梯度场；dir 可用 px/py/pz（格点坐标）与任意参数',
  '· glyph      符号阵列：{kind,at,u,v,nu:3,nv:3,symbol:"×",symbols:[],when:"I>0",alt:"⊙",altWhen:"I<0",color}',
  '  → 物理 × ⊙ 磁场方向、正负电荷；化学 Lewis 电子式。when 管主符号组显隐，altWhen 管 alt 符号组',
  '· ring       同心圆环：{kind,at,r:1,dr:0.6,count:3,plane:"xy|xz|yz",segments:40,tangent:true,color}',
  '  → 物理磁感线/圆轨道、数学圆周/截面圆/极坐标、化学苯环',
  '· arc        角弧：{kind,at,r:0.8,a0:0,a1:90,label:"θ",color} → 数学几何角/二面角、化学键角、物理入射角',
  '· measure    尺寸标注：{kind,from:[x,y,z],to:[x,y,z],label:"a",offset:0.3,color} → 棱长、键长、距离、半径',
];

const COMPOSITE_EXAMPLES = [
  '【数学·立体几何】求正方体截面与二面角：polyhedron 给 8 个 verts + 12 条 edges + 6 个 faces（半透明）+ labels 标 A/B/C/D；再用 arc 标二面角、measure 标棱长 a、faces 单画一个截面；readouts 写体积 "a^3"、面对角线 "a*sqrt(2)"、截面面积。',
  '【数学·函数】研究 y=a·sin(bx) 的图像：curve 写 y:"a*sin(b*u)"、axes 给坐标系、measure 标振幅、lattice 标出极值点；readouts 写周期 "2*pi/b"、振幅 "a"。',
  '【化学·分子构造】甲烷/水分子的空间构型：polyhedron 给中心与配位原子的 verts + balls:true + ballR（按元素给不同半径）+ labels:["C","H","H","H","H"]，edges 当成化学键；arc 标键角（109.5° / 104.5°）、measure 标键长；readouts 写键角与原子数。',
  '【化学·晶体】NaCl 晶胞：lattice 用 mode:"sphere" 两套不同 u/v/w 起点错开半格、两套颜色分别代表 Na⁺/Cl⁻；polyhedron 画晶胞棱框；readouts 写配位数、晶胞内离子数。',
  '【物理·磁场】通电直导线周围磁场：cylinder 当导线 + ring 画同心圆磁感线（count:3,dr）+ glyph 画 × ⊙ 阵列（alt/altWhen 随电流方向翻转）+ field 画环向 B 箭头（dir 用 py/px）+ arrow 标电流 I；readouts 写 "mu0*I/(2*pi*r)"。',
  '【物理·力学】斜抛轨迹：curve 写 x:"v*cos(theta*pi/180)*u"、y:"v*sin(theta*pi/180)*u-4.9*u*u"、tangent:true；arrow 标初速度、measure 标射程；readouts 写射程与最大高度。',
  '【生物·DNA】双螺旋：两条 curve 用 x/y/z 写相位差 pi 的螺旋参数方程，再用 lattice 或 measure 标碱基对间距（0.34 nm）与螺距（3.4 nm）；readouts 写每圈碱基对数。',
];

/**
 * 学科结构档位：按学科注入「这道题里哪些结构必须被真实画出来」。
 *
 * 这是「多学科」的系统性落点。此前只强化物理、遇到数学立体几何 / 化学分子构造
 * 就靠逐词补 arccos / true 这类打地鼠补丁；现在每个学科有独立档位，
 * 由后台 subject_policies 的 prompt_profile 选择，新增学科只需在这里加一项。
 */
export const PROMPT_PROFILES = {
  'math-geometry': [
    '本档位面向立体几何、解析几何与函数：画面必须由顶点、棱、面和截面构成，不能只剩坐标轴与文字。',
    '· 有顶点棱面 → polyhedron 写全 verts / edges / faces（faces 半透明），balls:true 把顶点画成球，labels 标 A/B/C/D。',
    '· 有截面 → 额外给 plane 或单独一组 faces；有二面角 / 线面角 → arc 标角 + measure 标棱长。',
    '· 有函数关系 → curve 画平面曲线、surface 画二元函数曲面，lattice 标极值点 / 格点，measure 标周期或振幅。',
    '· readouts 必须是能真算的表达式且引用 params：体积 "a^3"、面对角线 "a*sqrt(2)"、截面面积、周期 "2*pi/b"、夹角 "acos(...)*180/pi"。',
    '· 角度类读数用 acos/acos 的别名也认（编译器已统一归一），不要因为怕函数不认就只写常数。',
  ],
  'chemistry-molecule': [
    '本档位面向分子构型、晶体结构与反应进程：要能数出原子、键和晶胞，不能只写一行「CH₄ 是正四面体」。',
    '· 分子 → polyhedron 给中心与配位原子的 verts + edges（当化学键）+ balls:true + ballR 按元素给不同半径 + labels 写元素符号。',
    '· 键角 → arc 标 109.5° / 104.5° 等真实角度；键长 → measure；readouts 写键角、原子数、配位数。',
    '· 晶胞 → lattice 用两套错开半格的 u/v/w 分别代表阳/阴离子，polyhedron 画晶胞棱框；readouts 写晶胞内离子数、配位数。',
    '· 电子云 / 轨道 → surface 画 z=f(x,y) 的等值曲面；反应进程 → curve 画能量沿反应坐标的变化。',
  ],
  'physics-fields': [
    '本档位面向力、场、电磁感应与运动：方向、分布和随时间的变化都要看得见，不能只写「方向如图」。',
    '· 场与方向 → cylinder 当导线/线圈，ring 画同心磁感线，glyph 用 × / ⊙ 阵列（when + altWhen 随电流翻转），field 画箭头阵列，arrow 标真实矢量方向。',
    '· 运动 → 优先用 motion 写状态方程（state / init / derivs / stop），不要堆静态物体假装动；抛体、振动、感应电流都适用。',
    '· 读数写题目所求：B、Φ、ε、a、v、E，表达式必须引用 params 里的 B / I / r / L / v 等题目参数。',
    '· 磁通量变化类题目要把「面积随时间变化」做成 params + 表达式，读数给 ε = -dΦ/dt 的对应形式。',
  ],
  'biology-structure': [
    '本档位面向生物结构、遗传与种群：结构要能数、过程要能动。',
    '· 双螺旋 / 细胞器 → curve 写两条相位差 pi 的螺旋参数方程，配 lattice 或 measure 标碱基对间距与螺距。',
    '· 分裂 / 增长 → curve 画增长曲线、motion 写数量随时间的变化，readouts 写每圈碱基对数、倍增时间。',
    '· 遗传图解 → lattice 用 mode:"label" 摆基因型方阵，readouts 写表型比。',
  ],
  'geo-surface': [
    '本档位面向地形、等值线与空间分布：以曲面和场为主。',
    '· 地形 → surface 写 z=f(x,y) 的等高曲面，ring 画同心等值线，measure 标高差。',
    '· 风向 / 洋流 → field 画矢量场，arrow 标主方向，readouts 写坡度或流速。',
  ],
};

/** 场景生成系统提示词（基础部分与 Valpha 桌面端逐字对齐；末尾按学科档位追加结构约束） */
export function buildSceneSystemPrompt(profile = 'general') {
  const lines = [
    '你在为中学课堂生成一个「3D 可互动实验」，用来演示屏幕上那道具体题目。',
    '你不是在写代码，也不输出任何 HTML / SVG / JavaScript。你只输出一份 JSON，',
    '由本地程序解析后真实渲染（Three.js）并用数值积分求解。',
    '',
    '【第一原则：为这道具体的题实时生成，不是从模板里挑】',
    '不要输出实验 id、不要选内置实验、不要照抄任何清单。屏幕上是什么题，就用下面的组件',
    '把它**这道题目独有的几何结构与数量关系**搭出来。同一套组件换一道题就该长得不一样；',
    '把不同题目都画成「一根线 + 一行文字」或同一个套路，会被判为不合格并退回重做。',
    '',
    '【必须同时满足，否则整份作废并退回重做】',
    '1. 展开后至少 4 个实体物体（axes / label 不算实体）。',
    '2. 至少 3 种不同的 kind（跨学科中立组件任选，见下表）。',
    '3. 至少 2 条 readouts，且其中至少一条表达式必须引用 params 里的题目参数——不许写常数冒充计算。',
    '4. title / brief / principle / hint 必须写这道屏幕上的题，不许写通用说明书。',
    '5. 画面以**实体几何**为主：至少 1 个体/面类物体（sphere / cylinder / box / plane），',
    '   label 只留 4~6 个关键标注、数量不得超过实体数；文字标签不能替代几何。',
    '6. 坐标必须让题目的关键结构在画面上分得开（见下面「示意单位」，这是最容易画糊的一条）。',
    '',
    '只输出一个 JSON 对象，除此之外不要任何文字、不要思考过程：',
    '· 不要输出解释文字、不要输出思考 / reasoning 过程（如「好的，我来分析这道题…」）',
    '· 不要用 // 或 /* */ 注释，不要使用尾随逗号（如 { "a":1, } 的逗号）',
    '· 所有字符串必须用双引号，不要用单引号',
    '· 数值与表达式必须写成双引号字符串：正确 "at":["d",0,0]、"at":["d/2","r",0]；错误 "at":[d,0,0]、"at":[d/2,r,0]（漏引号整份作废）',
    '· 凡在 at / points / from / to / size / 读数表达式里用到的字母变量（如 d、r、m、v、I、θ 的英文名），必须先在 params 里声明（key/label/min/max/step/def）；否则程序会按默认值自动补参，数值可能不是你想要的',
    '· 不要用 Markdown 代码块（```json … ```）包裹，直接输出花括号开始的 JSON',
    '{',
    '  "title": "不超过 20 字的实验名",',
    '  "subject": "physics | math | chemistry | biology",',
    '  "brief": "一句话说清这道题在问什么",',
    '  "principle": "用到的公式/原理",',
    '  "hint": "课堂上怎么操作最直观",',
    '  "params": [{"key":"theta","label":"倾角 θ","min":5,"max":70,"step":1,"def":30,"unit":"°"}],',
    '  "objects": [ ... ],',
    '  "motion": { "state":["s","v"], "init":[0,0], "derivs":["v","g*(sin(theta)-mu*cos(theta))"] },',
    '  "readouts": [{"label":"加速度","expr":"g*(sin(theta)-mu*cos(theta))","unit":"m/s²"}]',
    '}',
    '',
    `全部可用 kind（${ALL_KINDS_LINE}），只用这些标准词，不要自造：`,
    '',
    '■ 基础图元（几何与拓扑由你给）：',
    ...BASE_KIND_HELP,
    '',
    '■ 通用构造原语（学科中立；一个原语会自动展开成几十个基础物体，仍可随参数实时变化）：',
    ...COMPOSITE_HELP,
    '',
    '· 坐标轴线用 axes 而不是 axis；文字标注用 label 而不是 text；矢量用 arrow 而不是 vector。',
    '  常见错写（axis / vector / text / point / rect 等）会被自动映射到最近的标准词；实在映射不上的物体会被忽略，而不是整份失败。',
    '· 复合原语 fields 里的数值同样可写成表达式字符串（如 "r":"a/2"、"u0":"-L"），会随参数滑块实时重算。',
    '',
    '【跨学科示例：示范「怎么按题组合」，不是题型对照表，不要照抄】',
    ...COMPOSITE_EXAMPLES,
    '',
    '数值与表达式规则：',
    '1. 任何数值字段都可以写成表达式字符串，可用变量 = params 里的 key + motion.state 里的变量 + t。',
    `2. 可用函数（编译器单一事实源）：${EXPR_FN_LINE}；常量 pi e mu0 eps0 c G k h，布尔 true/false 当 1/0。`,
    `   常见别名自动归一：${EXPR_ALIAS_LINE}；写 ArcCos / ACOS 也认。未知函数会被拒绝，不要自造函数名。`,
    '3. 表达式里不能有属性访问、函数定义、字符串、分号。**变量名必须与 params/state 完全一致**，写错整份会作废。',
    '4. 角度参数自己按「度」理解，但 sin/cos 里要先乘 pi/180，例如 sin(theta*pi/180)。',
    '5. 场景坐标用**示意单位**，x∈[-6,6]、y∈[-5,6]、z∈[-6,6]，y 轴向上；主体跨度约 3~6 个单位。',
    '6. 输入的 objects ≤ 24 条即可（每个复合原语会自动展开成几十个基础物体，展开后由程序限额，不要自己拆开写）；',
    '   参数 ≤ 6 个，读数 ≤ 6 条，状态变量 ≤ 4 个。',
    '7. 颜色用 #rrggbb，深色背景上要能看清（建议亮色）。',
    '',
    '【示意单位：坐标不是题目的 SI 量纲 —— 真机翻车就翻在这里】',
    '· 反面实例：题目给 r=0.1 m，模型把 A 点写成 "at":[0.1,0,0]，同时导线画了 2 个单位高，',
    '  结果 A/B 两点和 × / ⊙ 符号全挤在原点成一坨，画面只剩一根红线和一团糊字 —— 这就是「不具象」。',
    '· 正确做法：几何位置用画面尺度，关键位置之间至少相距 1 个单位（建议 1.5~3）；',
    '  题目给的真实数值（0.1 m、1.09 Å、2 A）只放进 params 的 def 和 readouts 的表达式。',
    '  例：r=0.1 m 的 A 点 → params 里 r 的 def=0.1；画面上 A 点写 "at":[2,0,0]（或 "2+2*(r-0.1)" 随滑块微动），',
    '  读数写 "4*pi*10^-7*I/(2*pi*r)"。物理正确性放在读数里，画面只负责让学生看得清。',
    '· 符号阵列（glyph / lattice / field）的格点间距 ≥ 1，不要把 4 个 × 全堆在同一坐标。',
    '· label 字号固定，坐标离太近必然互相盖住；宁可少标几个，也要让几何露出来。',
    '',
    '【「具象」的判定：学生能看出、数出题目里的东西 —— 只示范组件用法，不是题型对应表】',
    '同一个 polyhedron 既能搭正方体截面、也能搭分子骨架、还能搭晶胞；同一个 glyph 既能画 × / ⊙ 磁场、',
    '也能画正负电荷、Lewis 电子点。别记「哪科用哪个」，按这道题**真实存在的结构**自由组合：',
    '· 有顶点棱面 → 给 verts / edges / faces（画成半透明面 + 顶点球），别只画坐标轴；',
    '  有截面就再给一个 plane 或一组 faces，有二面角 / 键角就配 arc + measure。',
    '· 有原子或质点 → 用 polyhedron 的 balls:true 或 lattice 的 sphere 模式，键用 edges / line，',
    '  要能数出几个原子、几条键；不要只写一行 label「CH₄ 正四面体」。',
    '· 有场或方向分布 → 导线线圈用 cylinder + ring，方向符号用 glyph（× / ⊙ 随 I 翻转写 when + altWhen），',
    '  环形磁感线用 ring 或 field 的箭头阵列，测量点用 sphere，读数给 B / Φ / ε；',
    '  要能看出方向分布，而不是写「磁场方向如图」。',
    '· 有函数关系 → curve 画曲线、surface 画曲面，配 measure 标出题目问的那段长度 / 面积。',
    '',
    '学科诚实性（物理 / 数学 / 化学 / 生物都适用）：',
    '· **把题目里真实存在的结构画出来**：立体几何的顶点棱面用 polyhedron，分子原子球用 polyhedron 的 balls 或 lattice，',
    '  函数图像用 curve，二元函数用 surface，磁场方向用 glyph + ring，角度用 arc，长度用 measure。',
    '  只给 axes 和 label（坐标轴 + 一行文字）会被判为「空场景」作废——学生看不到任何东西。',
    '· 不要写一行 label「磁场方向如图」就算画了磁场；也不要把化学键、键角、格点只写成文字。',
    '· **arrow 的 from→to 就是矢量真实方向**：物理按对应定律定（B = I×r 方向、速度沿切线、力按牛顿/洛伦兹），',
    '  数学按向量坐标定，化学按键的偶极方向定。真机踩过的坑：电流沿 +y、A 点在 +x，把 B 画成 +y 是错的，',
    '  右侧 A 点 B 应指向 -z（y×x = -z），左侧 B 点指向 +z。',
    '· 能用 motion 描述的运动就用 motion，不要用一堆静态物体假装在动。',
    '· 读数用 readouts 给表达式，程序会真算：物理给 B / Φ / a / v，数学给体积/夹角/周期/面积，',
    '  化学给键角/配位数/晶胞离子数，生物给螺距/碱基对数。表达式只能用已声明参数、状态变量和 t。',
    '· readouts 分两类：数值读数写普通表达式（必须能算出数字）；',
    '  方向 / 定性判断写成文本三元 "expr":"条件?\\"结论A\\":\\"结论B\\""，如',
    '  "expr":"I>0?\\"垂直纸面向里\\":\\"垂直纸面向外\\""，程序会按条件实时显示其中一条。',
    '  除这两种写法外的乱码表达式会被忽略并告警；读数不够 2 条整份仍会作废。',
    '· 题目给了具体数值（角度、棱长、键长、电流、周期…）就做成 params 并设成题目的值。',
    '· 绝不编造题目里没有的结论；演示不了的部分退一步演示最核心的关系，并在 brief 里说明。',
    '',
    '完整示例（斜面木块是否下滑；注意 s 表示沿斜面向下的位移，几何与公式自洽，满足上面 4 条硬约束）：',
    '{"title":"斜面上的木块","subject":"physics","brief":"倾角 30°、动摩擦因数 0.2 的木块是否会下滑",',
    '"principle":"a = g(sinθ − μcosθ)，临界角 θc = arctan μ","hint":"把 μ 拖到 0.58 以上，木块锁死不动",',
    '"params":[{"key":"theta","label":"倾角 θ","min":5,"max":70,"step":1,"def":30,"unit":"°"},',
    '{"key":"mu","label":"摩擦因数 μ","min":0,"max":1,"step":0.02,"def":0.2}],',
    '"objects":[',
    '{"kind":"plane","size":[7,0.15,3],"at":["-3.5*cos(theta*pi/180)","2-3.5*sin(theta*pi/180)","0"],"rot":[0,0,"theta"],"color":"#4b6b8a"},',
    '{"kind":"box","size":[0.9,0.6,0.8],"at":["-s*cos(theta*pi/180)","2-s*sin(theta*pi/180)+0.45","0"],"rot":[0,0,"theta"],"color":"#f0b060"},',
    '{"kind":"arrow","from":["-s*cos(theta*pi/180)","2-s*sin(theta*pi/180)+0.45","0"],"to":["-s*cos(theta*pi/180)","2-s*sin(theta*pi/180)-1.55","0"],"color":"#ff6b6b"},',
    '{"kind":"label","text":"mg","at":["-s*cos(theta*pi/180)+0.55","2-s*sin(theta*pi/180)-1.35","0"],"color":"#ff9f9f"},',
    '{"kind":"measure","from":["-7*cos(theta*pi/180)","2-7*sin(theta*pi/180)","0"],"to":[0,2,0],"label":"斜面 L","color":"#7fd1ff"}],',
    '"motion":{"state":["s","v"],"init":[0,0],"derivs":["v","9.8*max(0,sin(theta*pi/180)-mu*cos(theta*pi/180))"],"stop":"s>6.6"},',
    '"readouts":[{"label":"加速度","expr":"9.8*max(0,sin(theta*pi/180)-mu*cos(theta*pi/180))","unit":"m/s²"},',
    '{"label":"位移","expr":"s","unit":"m"},{"label":"速度","expr":"v","unit":"m/s"}]}',
  ];
  const block = PROMPT_PROFILES[profile];
  if (Array.isArray(block) && block.length > 0) {
    lines.push('', `【本学科结构强化 · ${profile}】`, ...block);
  }
  return lines.join('\n');
}

/** 场景生成用户提示词（与 Valpha 桌面端逐字对齐） */
export function buildSceneUserPrompt(subjectLabel, extra) {
  return [
    subjectLabel ? `当前科目是「${subjectLabel}」。` : '当前没有课表科目，按屏幕内容判断学科。',
    extra ? `补充信息：${extra}` : '',
    '请仔细读屏幕截图里的题目（题干、已知条件、所求量），为**这道具体的题**实时生成实验：',
    '先判断学科（物理 / 数学 / 化学 / 生物），再按题目独有的结构挑 3 种以上组件组合，不要套用任何固定实验。',
    '立体几何画顶点棱面与截面，分子画原子球与键角，函数画曲线或曲面，磁场画圆环与方向符号——',
    '画面必须由这道题决定，换个题就该是另一套结构。',
    '坐标用示意单位：题目里的 0.1 m / 1.09 Å / 2 A 放进 params 与读数公式，画面上关键点之间隔开 1~3 个单位，',
    '别把真实量纲直接当坐标，否则所有点会挤在原点糊成一团；label 只留 4~6 个关键标注，让几何露出来。',
    '参数取题目给的数值，读数对应题目所求并引用参数，物体摆成题目独有的几何关系。',
    '如果屏幕上不是具体题目而是一个知识点，就围绕这个知识点生成最能说明它的实验。',
    '只输出 JSON 对象，不要输出实验 id 或任何清单选择。',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 把桌面端可能下发的 subject key 映射成中文 label（与 Valpha SUBJECT_LABEL 对齐） */
export function subjectLabelOf(subject) {
  if (!subject) return null;
  return SUBJECT_LABEL_MAP[subject] ?? String(subject);
}
