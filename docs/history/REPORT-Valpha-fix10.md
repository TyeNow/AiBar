# REPORT — Valpha-fix10：场景 `kind` 容错（根上解决「不认识 kind」）

## 一、用户报的问题

> 「你是要让我一个错误解决了然后给你另一个错误吗？给我从根上解决！」

截图状态栏：`按题生成没成功，已保留当前实验：objects[5].kind 不认识：axis`

表面是 `axis` 这个词不认识，实质是**架构缺陷**：封闭白名单 + 遇到第一个未知 `kind` 整份枪毙，
导致模型每发明一个近义词（axis / vector / text / curve / point / rect …）就冒出一个新错误，陷入打地鼠。

## 二、根上修复（不是补丁）

改动集中在 `src/shared/lab-scene.ts` 与 `src/main/ipc.ts`：

1. **单一事实源** `LAB_OBJECT_KINDS`：提示词与校验器都从它读，杜绝两处漂移。
2. **近义词表** `KIND_ALIASES`：`axis→axes`、`vector/force→arrow`、`text→label`、`curve→line`、`point/dot→sphere`、`rect→box`、`tube→cylinder`、`ground→plane` 等——模型常见的「写错词」自动归一化。
3. **丢弃式容错**：单物体 `kind` 未知/字段非法 → 丢弃该物体并告警，不再枪毙整场；只有全部物体都丢光才整份拒绝。
4. **带错误反馈的重试**：`runAiScene` 解析不过时，把确切原因回灌给模型并重发截图再生成（最多 2 次）。
5. **物理表达式仍整场硬校验**：宽容的是「结构层（丢物体）」，严格的是「物理层（表达式编译 + 变量白名单）」——算错的实验绝不出炉。

## 三、验证结果

| 项 | 结果 |
|----|------|
| 新增单测 `lab-scene-kind-tolerant.test.mjs` | 7/7 ✅ |
| 原有 `lab-scene.test.mjs` | 35/35 ✅ |
| 原有 `lab-scene-json-robust.test.mjs` | 9/9 ✅ |
| **真机端到端**（硅基流动 `Qwen/Qwen3-VL-32B-Instruct` + 单摆题图） | 解析成功 ✅：6 物体 + 运动方程 + 周期/最大速度读数 |
| 全量测试 | 场景解析相关全绿；其余失败均为 jsdom `undici` 环境崩溃（与本次改动无关） |

**真机实测回放**：模型读单摆题图后输出 JSON，含 `{"kind":"axes",...}` 与 `{"kind":"sphere",...}` 等标准词，
`parseLabSceneSpec` 一次通过；即便模型写成 `axis`，`KIND_ALIASES` 也会归一化为 `axes` 并保留该物体。

## 四、交付物

- `AiBAR-Setup-Valpha-fix10.exe`：交叉打包 + osslsigncode 签名（含可信时间戳），验签 `Succeeded`。
- `AiBAR-src-Valpha-fix10.zip`：源码（排除私钥 / node_modules / 构建产物）。
- `aibar-fix10-cert.cer`：随包签名证书（公开部分）。
- `安装前先运行.cmd` / `安装说明.txt`：一键信任 + 解除下载锁定 + 安装引导。
- 本目录 `DECISIONS-Valpha-fix10.md` / `REPORT-Valpha-fix10.md`：决策与报告。

## 五、给老师的话

升级到 fix10 后，「按题生成」遇到模型用了非标准物体词（坐标轴写成 `axis` 等）不再整场失败：
能映射的自动归一化、映射不上的悄悄丢掉那一个物体并提示，其余照常渲染。
只有在模型完全没给出任何可用物体时才会提示失败。

## 六、补充（2026-11-07）：测试债清零，全量 1221/1221 全绿

上一版曾如实挂账「94 例失败属 Node 依赖环境问题」。本次已从根上修掉，**仅动测试代码，业务源码零改动**：

1. **jsdom 30 / undici 7 依赖 `zlib.createZstdDecompress`（Node ≥ 23.8）**
   → 在 `tests/helpers/dom.mjs` 加 zstd 兼容垫片（缺该 API 时补惰性桩，Node ≥ 23.8 自动跳过）。
2. **`classroom.test.mjs` 依赖 `module.registerHooks`（Node ≥ 22.15）**
   → 改用项目既有的 `loadModule`（sucrase 编译 .ts → CJS + `.ts` 扩展名钩子），Node 22 全版本可跑。

结果：`npm test`（含构建）**1221 通过 / 0 失败**。`jsdom` 仅为 devDependency，运行时不进包，
因此本安装包的运行行为与上一版一致——本次重新打包是为了让**源码包同步带上这两处测试修复**。
