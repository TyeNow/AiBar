# AiBAR Valpha-fix6 技术报告 —— AI 读题生成实验

> 2026-11-06。环境：Ubuntu 22.04 / Node 22.20.0 / Electron 44.9.0 / electron-builder 26.15.3 / osslsigncode 2.8 / three 0.180.0 / Chromium 144 (Xvfb + mesa llvmpipe)。
> 需求原话：**「仍然无效，不是选内置可视化实验，而是ai读取屏幕内容根据题目上的内容生成实验」**。

## §1 这一版到底改了什么

fix5 的 AI 只能从 10 个内置实验里**挑一个 id 再调参数**。题目是「斜面加滑轮」，白名单里没这个组合，
模型只能挑最像的「斜面」，把滑轮丢掉——老师看到的就是「跟我这道题没关系」。

fix6 把输出空间打开：**AI 读屏幕上的题，输出一份声明式实验场景（JSON），本地校验后用 Three.js 真渲染、用 RK4 真积分**。
题目是斜面加滑轮，它就能摆出斜面加滑轮，而不是给一个单摆。

| | fix5 | fix6 |
| --- | --- | --- |
| AI 输出 | `{"experiment":"pendulum","params":{...}}` | 完整场景：物体 / 坐标表达式 / 运动方程 / 参数 / 读数 |
| 输出空间 | 10 个 id（封闭） | 任意可表达的力学、几何场景（开放） |
| 物理 | 10 套手写方程 | 通用 n 维 RK4，导数由场景表达式给出 |
| 几何 | 10 套手写几何 | 8 种基本体 + 表达式坐标 |
| 安全 | id 白名单 | 自实现表达式解释器 + 语义校验（无 eval、无代码执行） |
| 失败 | 回落内置实验 | 同左（整份拒绝并写明原因，绝不静默改数） |

## §2 架构与数据流

```
点整个悬浮球
   │
   ├─① 同步：windows.showLab(内置会话)      ← 窗口立刻有可玩画面，不等模型
   │
   └─② 后台：runAiScene(deps)
           截屏（沿用 fix4 的 diagram 模态，可单独填 Key）
             │
             ▼
        模型输出 JSON（声明式场景）
             │
        parseLabSceneSpec()   ← 代码特征拒绝 + 括号平衡取 JSON
             │
        validateLabSceneSpec() ← 结构 / 数量 / 数值 / 表达式可编译 / 变量已声明
             │
        makeLabSession(..., scene) → 广播 LAB_SPEC
             │
             ▼
      渲染层 applySession() → 再校验一次（跨进程数据不默认可信）
             │
      createGeneratedScene()  → Three.js 物体
      advanceScene()          → RK4 推进（子步 1/240）
      sceneReadouts()         → 读数
             │
             ▼
         真 3D 画面 + 实时读数
```

失败路径：任一步失败**只更新 note**，当前实验原封不动，界面显示「AI 按题生成未成功：<原因>，已保留当前实验」。

## §3 新增的四个文件

| 文件 | 职责 | 关键约束 |
| --- | --- | --- |
| `src/shared/lab-expr.ts` | 安全表达式解释器（词法 + 递归下降 + AST 求值） | 无 `eval`/`new Function`；无属性访问/字符串/赋值/分号；函数白名单；源串≤320、AST≤400 节点、嵌套≤20 |
| `src/shared/lab-scene.ts` | 场景 DSL 类型 + 校验 + AI 提示词 | 宁可整份拒绝也不静默降级；校验阶段就把所有表达式编译一遍 |
| `src/shared/lab-sim.ts` | 通用 n 维 RK4（n≤4）+ 读数求值 | 导数可依赖 `t`（支持受迫振动）；固定子步 1/240；NaN 状态归零 |
| `src/renderer/lab/generated-scene.ts` | 场景 → Three.js | 单位几何 + scale；表达式**构建期预编译**；求值出 NaN 就隐藏物体而不是写进 GPU 缓冲 |

场景 DSL 支持的 8 种物体：`box` / `sphere` / `cylinder` / `plane` / `line` / `arrow` / `axes` / `label`。
所有数值字段都可以写成表达式，可用变量 = 参数 key + 运动状态 + `t`，可用函数 20 余个（含变参 `min`/`max`）。

## §4 验收证据

### 4.1 真实 WebGL 验收（`scripts/lab-webgl-check.mjs`，Xvfb + ANGLE/GL + mesa llvmpipe）

**34/34 通过。** 其中 8 项是 fix6 新增的生成链路验收：

| 检查项 | 实测 |
| --- | --- |
| 生成场景被识别并挂载（非内置实验） | `generated=true`，标题「斜面上的木块」 |
| 生成场景真的画出来了 | `drawCall=8`，5 个物体全部建模 |
| 读数来自 AI 的 spec | `["加速度","位移 s","速度 v"]` |
| **物理是真算的** | `t=0.617s` 时 `s=0.61`，解析解 ½at²=0.609（a=3.20 m/s²） |
| 参数滑块按 spec 生成 | `#lab-param-mu` 存在且可拖 |
| μ>tanθ 时加速度归零 | μ=0.9 > tan30°=0.577 → 加速度读数 `0` |
| stop 条件真能自动暂停 | s 越过 6.6 → `playing=false` |
| 全程无 console error | 0 |

前 26 项是 fix5 回归（10 个内置实验逐个切换、拖拽转视角、滚轮缩放、视角预设、播放/暂停/单步/复位），全部保持通过。

### 4.2 单元测试

新增 `tests/lab-scene.test.mjs` **26 项**：

- 表达式安全边界：13 种恶意串（`process.exit` / `globalThis.constructor` / `a.b` / `a[0]` / `"abc"` / `x=1` / `x;y` / `(()=>1)()` / `function(){}` / `eval(...)` / `new Function(...)` / `alert(1)`）全部拒绝并给出原因；
- 资源上限：超长 / 深嵌套 / 300 项连加全部拒绝；
- 场景校验：变量未声明整份拒绝并列出可用变量、参数/物体/读数超限、`max<=min`、`r<=0`、`size<0`、kind 不认识、state 与参数重名、derivs 长度不匹配；
- 解析：夹在解说文字与代码块里的 JSON 能取出、含代码特征直接拒绝、多段 JSON 挑第一个合法的；
- **RK4 与解析解对照**：自由落体 `h=½gt²`（误差 <1e-3）、简谐振动 `x=cos(ωt)` 三个时刻（误差 <5e-3）、时变受迫振动（专门断言「若 t 未传入结果会恒为 0」）、极端刚度不发散；
- 接线：主进程必须含 `runAiScene`/`parseLabSceneSpec`/`buildSceneSystemPrompt`，**不得**残留 `runAiLabPick`/`buildLabSystemPrompt`/`parseAiLabPick`。

### 4.3 可见性审计

`registry.ts` ↔ `docs/ui-inventory.json` ↔ JSX 三方对账 **93 项**（fix5 为 92，新增 `general.labAutoAi`），
registry-only / inventory-only / not-rendered **三段差集全空**。

## §5 见截图才发现的两个真 bug（fix6 自己写的代码）

写代码时没发现、单元测试也没抓到，靠真实 WebGL 验收抓出来的：

**① 首帧几何是 NaN。** `createGeneratedScene()` 初次摆位传了空状态数组，坐标里的 `s` 成了未知变量 → NaN →
写进 `position` → 包围球半径 NaN → 视锥剔除失效，控制台每帧刷 `Computed radius is NaN`。
修法：初值改用 `initialSceneState()`；渲染层再加一层兜底，任一坐标/尺寸求值出非有限值就 `visible=false`。

**② 新场景继承了旧场景的暂停态。** 上一场「木块滑到底自动暂停」把 `playing=false` 留在状态里，
新场景一进来就冻住——老师点球换来一道新题，画面一动不动。修法：`applySession()` 显式复位播放态与速度，
并把状态复位挪到 `setSceneSpec` 之前（顺序反了会拿上一个实验的状态去建场景，变量名对不上又回到 ①）。

顺带修了一处 fix5 遗留：`advanceScene` 第一版签名漏了 `t0`，导数依赖时间的场景（受迫振动）会算错。

## §6 指纹与门禁

| 项 | 值 |
| --- | --- |
| 安装包 | `AiBAR-Valpha-fix6/AiBAR-Setup-Valpha-fix6.exe` |
| 版本 | `package.json.displayVersion` = `Valpha-fix6`；`build/version.json.display` = `Valpha-fix6` |
| typecheck | OK（`tsc` 两套 tsconfig 均无错） |
| WebGL | 34/34 |
| 可见性 | 93 项三段差集全空 |

（安装包大小 / SHA256 / 签名 / 源码包指纹见交付说明，打包后回填。）

## §7 明确的局限（不粉饰）

- **Windows 真机全项未验**：安装体验、触摸一体机拖拽、ClassIsland 真实课表时序、PowerPoint 打开改写后的 pptx，均未在真机验证。
- **生成质量取决于模型**：本版保证「生成的东西一定可运行、一定算得对」，不保证「一定最贴合题目」。
  模型给错公式，实验会忠实演示错公式——所以 `brief` 与 `principle` 都显示在界面上，老师一眼能核对。
- 复杂电路等无法用 8 种基本体表达的内容，提示词要求「退一步演示核心关系并在 brief 说明」，不做假。
- 课前许可协议口径一字未动（「只有主课会弹出，并且必须打开主动模式」）。
