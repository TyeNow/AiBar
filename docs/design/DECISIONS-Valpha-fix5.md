# Valpha-fix5 决策记录 —— 3D 可互动实验台

> 2026-11-06。需求原话：**「图解太粗糙了，我需要的是3d可互动的实验，请完成」**。
> 本文件随源码包交付；对外报告见 `/workspace/REPORT-Valpha-fix5-EXE.md`。

## D1 · 独立窗口，不是把浮层做大

旧链路：截屏 → 模型吐 SVG → `DiagramPanel` 在 96×96 球窗上挂 420px 浮层。三条改不掉的结构问题：

1. 420px 装不下「视角控制 + 参数滑块 + 实时读数」三块；
2. 球窗是置顶 + 默认点击穿透的透明大窗，拖拽会被穿透逻辑吞掉，正是 fix4 反复踩的坑；
3. 图上的运动是模型画出来的示意，不是算出来的，谈不上「实验」。

**决策**：新增 `WindowRole:'lab'`，`windows.ts` 里给它独立的窗口参数——有原生边框、可缩放、可最小化、恒进任务栏、不置顶、`backgroundThrottling:false`。最后一条是硬要求：窗口失焦时 Chromium 会降频甚至停掉 rAF，实验动画会卡住（球窗早有同款处理）。

初始 1100×720，按工作区留 80px 夹取；关掉窗口后重开按主进程持有的 `pendingLabSpec` 恢复上一次实验。

## D2 · 实验目录写死本地，AI 只选 id 和参数

**决策**：10 个实验的规格（id / 学科 / 标题 / 公式 / 教学提示 / 参数轴 min-max-step-def / 是否随时间演化）全部写在 `src/shared/lab-spec.ts`，是一份可被脚本读取的单一真源。AI 的输出被限制成：

```json
{"experiment":"pendulum","params":{"length":1.5}}
```

理由：

- **确定性可玩**：没网、没 Key、模型超时、模型乱回，都照样打开一个完整可玩的实验；
- **不执行模型产出**：`parseAiLabPick` 用花括号平衡扫描取 JSON（不能用 `/\{[^{}]*\}/`，`params` 本身就是嵌套对象），发现代码特征（`function` / `=>` / `<script` / `<svg` / `eval(` …）整体拒绝，id 必须命中白名单，参数按声明范围钳制。全程无 `eval` / `new Function` / `dangerouslySetInnerHTML`；
- **零 API 消耗**：点球是老师最高频的动作，不该每次截屏 + 花一次模型调用。老师主动点窗口里的「让 AI 按屏幕选题」才走 `LAB_AI_PICK`，沿用 fix4 的 `diagram` 模态（可单独填 Key / 模型）。

失败路径同样要可见：把中文原因写回 `note` 并广播 `LAB_SPEC`，`source` 仍是 `local`，界面不会转圈也不会白屏。

## D3 · 物理与渲染分层

- `src/shared/lab-physics.ts`：RK4 + 固定子步 1/240；所有几何解析求值；`labReadouts()` 从状态向量算读数。纯函数，Node 测试可直接 require 编译产物。
- `src/renderer/lab/scenes.ts`：只把数字变成 Three.js 顶点与变换，不实现任何规律。
- `src/renderer/components/LabWindow.tsx`：相机、rAF、控件、生命周期。

公式只有一份，不存在「显示一套、算另一套」。测试里对周期、射程、能量守恒、临界角、全反射、阻尼形态、键角、螺距都有数值断言。

## D4 · 旧 SVG 主链路从生产入口整段下线

主进程 `case 'request-diagram'` 保留为 `open-lab` 的**兼容别名**（老版本渲染层发来的命令不能变成「点了没反应」），但 `handleRequestDiagram` / `generateDiagramSvg` / `saveDiagramSvg` 不再被任何入口调用，标注 `@deprecated` 保留作回滚比对，不进渲染包。

球窗必须**真删**而不是「留着等它不触发」：

- 主进程不再广播 `DIAGRAM_READY`，留着订阅会让球永远停在「图解中…」；
- 留着 `forceClickThrough('diagram-close')` 会和 V1.9.1 的 DOM 命中判定抢穿透状态。

函数体留在源码里是有意的回滚资产，但终检会断言 `diagram-panel` / `图解中` 不在 bundle 里，防止它哪天又被挂回去。

## D5 · 可见性优先（三条入口 + 两个设置控件）

1. 点整个悬浮球（沿用 fix4 的交互语义）；
2. 托盘 / 球右键菜单「打开 3D 可互动实验台」（`buildAppMenu` 同源）；
3. 设置 → 通用「打开 3D 可互动实验台 →」按钮 +「默认 3D 实验」下拉。

「默认 3D 实验」有真实作用：`localLabSession()` 读它决定点球先出哪个实验，`auto` 按课表科目选，也可锁死成某一个。两个控件都登记进 `registry.ts` + `docs/ui-inventory.json`，审计 90 → 92 项、三段差集全空。

首帧规格三保险：`showLab` 定向 send + `did-finish-load` 补发 + 渲染层 `lab.current()` 主动拉；`LAB_GET_SPEC` 在无会话时现场构造内置实验，返回类型不是 nullable。

## D6 · 任务栏口径：更新防回潮断言，不绕过它

fix4 老师原话「不是球显示在任务栏，是实况窗设置要显示在任务栏」针对的是 `liveShowInTaskbar` 这个**开关的作用对象**，它至今仍只作用于 live。本版新增的 lab 是唯一额外恒进任务栏的独立工作窗口，不受该开关控制。

`windows.ts` 的 `skipTaskbar` 表达式从 `role === 'live' ? … : true` 改成 `isLab ? false : role === 'live' ? … : true`，两条 fix4 静态断言因此变红。**决策是同步更新测试、把新语义写清楚**，而不是把 lab 的特殊处理偷偷挪到 `ensureLab()` 里绕过正则。测试现在明确要求：`liveShowInTaskbar` 只出现在 live 分支、`const isLab = role === 'lab'` 集中成一个布尔量、不许再出现第二处写死 `skipTaskbar: false,`。

## D7 · 切换实验重置视角（看截图发现的真问题）

WebGL 验收脚本中途点过「俯视」，之后逐个切实验时沿用该视角，截图里水分子被压成一条直线、DNA 被看成同心圆——学生会误以为水分子是线性的、DNA 是个环。

**决策**：`chooseExperiment()` / `applySession()` 把相机送回等轴测、target 归零。每个实验都以能看出三维结构的默认视角开场，之后老师再自己转。重新截图确认水是 V 形、DNA 是双螺旋。同一轮还把整数读数的 `.00` 去掉、静态实验 HUD 改成「静态实验 · 拖动可自由旋转」。

## D8 · 修安装脚本证书名写死的遗留缺陷

`安装前先运行.cmd` 一直写死 `aibar-fix3-cert.cer`，而 fix3/fix4 目录里放的分别是 `aibar-fix3-cert.cer` / `aibar-fix4-cert.cer`——从 fix4 起，导入证书的两步其实没生效，装完仍显示「未知发布者」。本版改成 `for %%F in ("%~dp0aibar*-cert.cer")` 通配符定位（`aibar*-cert.cer` 同时兼容 `aibar-cert.cer` 与 `aibar-fix5-cert.cer` 两种命名），标题同步到 fix5，并把「找到证书」回显出来便于排查。安装包同样用 `AiBAR-Setup-*.exe` 通配。**生成这个脚本的正源 `scripts/publish-trust-helper.mjs` 也一并修了**：它此前写死 `AiBAR-Setup-${pkg.version}.exe`（`1.0.0-alpha`，与实际产物名 `AiBAR-Setup-Valpha-fix5.exe` 不符）和 `aibar-cert.cer`，若不修，下轮 `npm run dist` 会重新生成一个点不动的 cmd；现补了生成后的通配符自校验，产物名或证书名再漂移会当场报错。

## D9 · 零新增运行时依赖 / 不放宽 CSP

Three.js 0.180.0 是 `devDependency`，由 Vite 打进 renderer bundle；`puppeteer-core` 只用于验收脚本，两者都不进 `app.asar` 的 node_modules（打包清单是白名单）。`vite.config.mts` 的 CSP 保持 `script-src 'self' aibar-file:`，**没有为 3D 引入任何 CDN 或 eval 放宽**。终检会断言这一点。

用户此前澄清「不是把 GeoGebra / .NET 之类安装包融为一炉，可以给提示让用户自己下载，不做也可以」——本版**不做**，因为「联动」需要检测安装、传题、接结果并 Windows 真机验证，半吊子下载链接不如不做。若将来真做，优先评估 JSXGraph 这类 MIT 纯 JS 库以规避 GPL 合规风险。

## D10 · 不碰已定稿的产品口径

- 课前许可协议：仍只有九门主课 + 必须开主动模式（fix4b 回滚后的口径，一字未动）。点球自动写 `activeMode:true` 是 fix4 就有的行为，不是课前协议的豁免。
- `liveShowInTaskbar` 仍只管实况窗（见 D6）。
- PPT 静默改写、球隐藏下改写、回执写盘、备份与一次性写盘令牌：本版未改。

## D11 · 验证纪律

不拿「单测绿」冒充「功能可用」：

- `npm test` 1156/1156（新增 24 项 3D 回归，含静态接线断言）；
- `scripts/lab-webgl-check.mjs` 在 Xvfb + mesa llvmpipe 下打开**构建产物**，用真鼠标拖拽 / 滚轮 / 点预设 / 拖滑块 / 切 10 个实验 / `readPixels` 验画布 / 查 console error，27/27 通过；
- 终检只读安装包同批 `app.asar` 与 EXE，断言内核、bundle、CSP、版本、签名，防「源码对了、打进包的是旧内核」。

沙箱 headless SwiftShader 起不来（`BindToCurrentSequence failed`），换 Xvfb 才拿到真实 WebGL 2.0；脚本把前提写进用法，不隐藏环境限制。

**Windows 真机全项仍未验**：安装体验、触摸一体机拖拽、ClassIsland 真实课表时序、PowerPoint 打开改写后的 pptx。安装说明第四节列了 10 条可照做的验收清单。
