# 决策记录 — Valpha-fix9：场景生成「回复里没有可用的场景 JSON」根治

> 触发：用户演示《第三章 2 磁感应强度 磁通量》PPT 时点「让 AI 读题生成实验」，
> 结果提示「按题生成成功，已保留当前实验：回复里没有可用的场景 JSON」。
> 用户给了真实硅基流动 API Key 与演示 PPT，要求真机跑通再交付。

## 一、真因（分三层，不是用户以为的「位置填错」）

`runAiScene`（ipc.ts:824）把截图 + 生产级 prompt 发给视觉模型，模型返回文本，
`parseLabSceneSpec(raw)` 解析。用户看到的那句，来自解析器兜底分支——意味着
**模型确实返回了 JSON，但 `JSON.parse` 全部失败**。逐一复现后定位到三类真实毛病：

### 1. 模型把表达式变量「裸奔」了（最高频）
模型写的是 `"at":[d,0,0]`、`"at":[d/2,r,0]`、`"to":[0,d/2,r,0]`——
`d` / `r` / `d/2` 应该是字符串 `"d"` / `"d/2"`，却漏了引号。
`JSON.parse` 直接报 `Unexpected token 'd'`，整份作废。
这是「回复里没有可用的场景 JSON」最主要的原因。

### 2. 模型用了白名单外的物理常量 `mu0`
读数的表达式 `(mu0*I)/(2*pi*r)` 里 `mu0`（真空磁导率）不在声明变量里，
`validateLabSceneSpec` 的 `strictVars` 声明检查会打回。

### 3. 静态场景被「motion 不能为空」误杀
磁场叠加是矢量图，没有时间演化，模型正确地给了空 `motion`
（`{"state":[],"init":[],"derivs":[]}`）。但旧校验强制 motion 非空，把这类
合法的静态演示也打回了。

### 4. 其它让解析失败的脏写法（一并兜底）
`//` 行注释、`/* */` 块注释、尾随逗号（`{ "a":1, }`）、单引号字符串、裸 key。

## 二、修复（全部只在 `JSON.parse` 失败后才触发，合法 JSON 零影响）

### lab-scene.ts
- 新增 `quoteBareExpressions()`：在字符串之外扫描，把「值位置」的裸标识符 /
  裸表达式（含 `d/2` 这种带运算符的）补成字符串；把裸 key 补成 `"key"`。
  仅当 `lastStruct` 为 `:`/`[`/`,`（即值起点）且不是 `true/false/null` 时才补，
  不会误伤合法 JSON。
- `repairJsonText()` 在「去注释 → 去尾随逗号 → 单引号转双引号」之后，再跑一遍
  `quoteBareExpressions`。
- `parseLabSceneSpec()`：用 `looseParseJson`（标准 parse 失败 → 修瑕疵重试）替换裸
  `JSON.parse`；全部语法失败时附带「最像 JSON 的片段」，让老师知道差在哪。
- motion 空 `state` 视为静态场景（`motion = null`），等价于不写 motion——
  参数拖动仍可实时改变物体位置与读数。渲染层 `generated-scene.ts:366` 本就按
  `spec.motion && state.length>0` 区分动/静，无需改动。
- 系统提示词加「错误 vs 正确」对照：正确 `"at":["d",0,0]`、正确
  `"at":["d/2","r",0]`；错误 `"at":[d,0,0]`、`"at":[d/2,r,0]`（漏引号整份作废）。

### lab-expr.ts
- `CONSTS` 补中学物理常用常量：`mu0/mu_0/MU0 = 4π×10⁻⁷`、`eps0`、`c`、`G`、`k`（库仑）、`h`。
  使模型按物理公式写 `mu0*I/(2*pi*r)` 这类式子能直接编译并算出真实数值。

## 三、真机验证（用户给的硅基流动 Key + 真实 PPT 渲染图）

用 libreoffice 把 PPT 渲成 52 页 PNG（复现「课上截图」），再用生产级
`buildSceneSystemPrompt` + `buildSceneUserPrompt` + `parseLabSceneSpec`
（与 `runAiScene` 完全同一组函数）调 `Qwen/Qwen3-VL-32B-Instruct`：

| 幻灯片 | 内容 | 结果 |
|---|---|---|
| 第 16 页 | 例3 两反向电流在 P 点磁场叠加（矢量图） | ✅ 解析+校验通过，13 物体，静态场景 |
| 第 6 页 | 磁感应强度 B 的定义（B=F/IL） | ✅ 解析+校验通过，10 物体，读数 `I*L*B` 可编译 |

第二轮跑第 16 页时模型输出的 JSON 已**干干净净**（表达式都加了引号）——
说明强化的 prompt 也起了作用，双管齐下。

## 四、回归测试

新增 `tests/lab-scene-json-robust.test.mjs`（9 用例），把**真实模型原始输出**
（含裸 `d/2`、空 motion、`mu0`）作为固化样例：去掉上述任意一处修复都会 FAIL。
覆盖：裸表达式、空 motion、mu0、注释、尾随逗号、单引号、裸 key、代码拒绝、残缺优雅失败。

## 五、验收

- 类型检查（渲染层 / 主进程）：0 错误
- **全量单测：1214 / 1214，0 失败**（较 fix8 +9，即本文件第四节新增用例）
- EXE：`PE32+` x64，签名验证通过
- asar 内含 fix9 新代码（quoteBareExpressions / mu0 / 空 motion）

## 六、给老师的配置提示

设置 → 模型与 API → 图解（图像生成）选「硅基流动」、填硅基流动 Key；
**读题生成场景用的是「视觉模型」（diagram 模态）**，需另配一个支持读图的视觉模型
（如硅基流动的 `Qwen/Qwen3-VL-32B-Instruct`）做 diagram 那一项，并点「测试连接」。
