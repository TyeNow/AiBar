# Valpha-fix15 架构决策记录

版本：`Valpha-fix15`（在 fix14 上递增）
主题：**让「按题实时生成的具象实验」在数理化三科真的能打开、真的看得见**

---

## 0. 这一版是被真机截图逼出来的

fix14 交付时，`npm test 1279/1279`、WebGL `42/42`、真模型 `3/3 结构互不相同`，看起来都绿。
但那次 WebGL 验收用的是**脚本里手工构造的跨学科场景**（展开后 29 个物体），真机验证脚本也只跑
`parseLabSceneSpec(raw, {requireRich:true})`。本版新增 `scripts/render-live-scenes.mjs`，
把**真机模型原始回复**解析后真的推给实验台截图，第一张图就露馅了：

| 真机题 | fix14 实际画面 | 产品里发生了什么 |
| --- | --- | --- |
| 数学·正方体截面 | 显示的是**单摆**，顶部写「AI 生成的场景校验未通过（物体最多 48 个）」 | 生成其实成功了，但被下游二次校验拒掉，回退内置实验 |
| 化学·甲烷 | 球棍模型在，但文字巨大压住几何，右侧多出一个名为 `true` 的滑块 | 表达式预处理缺字面量归一 |
| 物理·直导线磁场 | 一根红竖线 + 顶部一坨糊字，**没有 A/B 点、没有磁感线**，读数只剩 1 条 | 模型把 `r=0.1 m` 直接当坐标；定性读数被二次校验吞掉 |

**结论：验证通过 ≠ 装到产品里能打开。** 这是本版最该记住的一句话。

---

## 1. 根因一：校验器不幂等（致命）

产品链路对同一场景校验三次：

```
parseLabSceneSpec(raw, {requireRich:true})      → spec（复合原语已展开）
  → 主进程 validateLabSceneSpec(spec)            （ipc.ts recheck）
  → 渲染层 validateLabSceneSpec(spec, {strictVars:true}) （LabWindow.applySession）
```

`MAX_OBJECTS = 48` 本意是限制**模型写了多少条输入**，但后两次拿到的是**已展开 spec**。
真机数学题展开 51 个物体 → 实验台判「物体最多 48 个」→ 回退单摆。
fix14 的手工夹具只有 29 个物体，恰好绕开这个坑，所以 42/42 全绿也没发现。

同类问题：定性读数在 parse 阶段被归一成 `{expr:'I>0', text:{...}}`，二次校验不认识 `text`，
把 `I>0` 当非法数值表达式丢掉 → 物理题 2 条读数变 1 条。

**决策**：给 `LabSceneSpec` 加 `expanded?: true`，由 `validateLabSceneSpec` 统一在返回值里打标。
带标记的 spec 走 `MAX_EXPANDED_OBJECTS = 260` 上限；读数校验先认 `r.text` 并原样保留。
**同一份 spec 校验 N 次结果必须一致**，这是硬约束，不是补丁。

## 2. 根因二：模型写的数学词汇，编译器不认就丢整条读数

真机第二次跑数学题，模型写 `arccos(...)`，编译器只认 `acos` → 「二面角」读数被静默丢弃。
逐个补 `arccos` / `arcsin` / `ArcCos` 就是老师反复批评的打地鼠。

**决策**：在 `lab-expr.ts` 建立**编译前归一化层**，全部集中在单一事实源：

* `FN_ALIASES`：反三角、三角、对数、幂等别名表（`arccos→acos`、`tg→tan`、`lg→log10` …）；
* `fnKey()`：别名优先，其次大小写折叠（`ACOS` / `ArcCos` 也认）；
* `FN1` 补齐 `sec / csc / cot / acot / asinh / acosh / atanh`；
* `CONSTS` 加入 `true/false`（含大小写变体）当 1/0 —— 这同时消灭了「`true` 滑块」；
* `EXPR_FUNCTION_NAMES` / `FN_ALIASES` 导出，提示词从它们**自动生成**，模型和编译器不各说各话。

## 3. 根因三：真实 SI 量纲被当成画面坐标

物理题给 `r = 0.1 m`，模型写 `"at":[0.1,0,0]`，同时导线画了 2 个单位高。
A/B 两点与 ×/⊙ 符号全挤在原点。这不是渲染 bug，是**模型不知道坐标该用什么单位**。

**决策**：提示词新增「示意单位」硬约束并写进 user prompt：

* 几何位置用画面尺度，主体跨度 3~6 单位，关键点间距 ≥ 1；
* 题目真实数值（0.1 m / 1.09 Å / 2 A）只放进 `params.def` 与 `readouts` 表达式；
* 把真机翻车实例原文写进提示词（比抽象规则有效）；
* 物理正确性放在读数里，画面只负责看得清。

配套在 `requireRich` 加两条可判定下界，防「文字/线条冒充实验」：

* 至少 1 个体/面实体（`sphere / cylinder / box / plane`）；
* `label` 数不得超过实体数的 1.5 倍。

**没有建立任何「题型 → 组件」对照表**。提示词里的跨学科段落只示范「同一组件怎么按题自由组合」：
`polyhedron` 既能搭正方体截面、也能搭分子骨架、还能搭晶胞；`glyph` 既能画 ×/⊙、也能画电荷与电子点。

## 4. 根因四：文字标签压过几何

* `makeLabel()` 字号整体收小（48→42 px，`k` 0.0075→0.0048），长文本再按长度缩；
* `estimateDistance()` 下限 7→5.5、系数 2.1→2.3，小场景不被推得太远；
* `createGeneratedScene()` 增加**学科中立的重复标签去重**：同文本 + 初始位置 < 0.45 +
  无 `when` 的 label 只留第一个。带 `when` 的条件符号组（glyph 的 ×/⊙）一律不动。
  真机化学题里 `polyhedron.labels` 与手写 label 把 C/H 各标了两遍，去重后中心立刻清爽。

## 5. 验证基建：不再自己验自己

* `scripts/live-scene-test.mjs`：调用层独立重试（`MAX_NET_TRIES=3`）。一次 180s 偶发超时
  不再打崩整场三科验证——产品链路本来就有「换小图重试 + 顶层兜底」，验证脚本也该有。
* `scripts/render-live-scenes.mjs`（新增）：把真机 raw 推给真实实验台逐题截图，
  供**人眼**验收具象化；`STRESS=N` 反复切换抓偶发 `computeBoundingSphere` NaN。
* `tests/fixtures/live-scene-raws.json`（新增）：固化三科真机原始回复。
* `tests/lab-live-e2e.test.mjs`（新增）：强制走 parse → 主进程 recheck → 渲染层 strictVars →
  `sceneReadouts()` 完整链路，把「验证通过但打不开」钉死在测试里。
* `scripts/lab-webgl-check.mjs`：console error 带**阶段标记**，NaN 一冒头就知道是哪一步。

---

## 6. 文件清单

| 文件 | 变更 |
| --- | --- |
| `src/shared/lab-expr.ts` | `FN_ALIASES` / `fnKey()` / `EXPR_FUNCTION_NAMES`；补齐三角函数；布尔字面量常量 |
| `src/shared/lab-scene.ts` | `expanded` 标记与幂等校验；定性读数保留；提示词重写（示意单位 / 具象 / 函数单一事实源）；`requireRich` 两新约束 |
| `src/renderer/lab/generated-scene.ts` | label 字号与长文本缩放；重复标签去重；视野下限 |
| `scripts/live-scene-test.mjs` | 调用层独立重试 |
| `scripts/render-live-scenes.mjs` | **新增**：真机产物渲染截图 + 切换压力 |
| `scripts/lab-webgl-check.mjs` | 阶段标记；数学夹具补顶点球 |
| `tests/lab-live-e2e.test.mjs` | **新增**：真机产物端到端回归 |
| `tests/fixtures/live-scene-raws.json` | **新增**：三科真机原始回复夹具 |
| `package.json` / `electron-builder.yml` | `Valpha-fix15` |

## 7. 明确没做的事

* 没有新增内置实验，没有实验清单，没有题型 → 组件对照表，没有「格式 A 选实验」复活；
* 没有放宽 `requireRich`，反而加严了两条；
* 没有对生成场景做自动包围盒缩放（会在拖参数时产生非物理的画面跳变），
  而是用提示词约束示意单位 —— 真机三科证明有效；
* 没有把偶发 `computeBoundingSphere` NaN 当作「复跑好了」放过：
  加了 24 次切换压力测试与阶段标记，本轮 42/42 与压力测试均 0 错误。

## 8. 已知边界

* 3D 透视投影下，世界坐标不重合但屏幕上相邻的标注仍可能轻微叠字（化学题中心还剩一小处）。
* 模型仍可能写出别名表之外的生僻函数名，这类读数会被丢弃并告警（结构层宽容，不整场失败）。
* PPT/WPS 放映仍按 fix14 口径「进程在即判演示」，编辑态与放映态不区分。
