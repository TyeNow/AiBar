# 交付报告 — Valpha-fix9：场景生成「回复里没有可用的场景 JSON」根治

## 一句话结论

fix8 之后老师点「让 AI 读题生成实验」仍报「回复里没有可用的场景 JSON」。
根因**不是配置填错**，而是模型返回的 JSON 语法不标准（表达式漏引号、用了白名单外
的物理常量 `mu0`、静态场景被 motion 校验误杀）。本轮在解析层一次性补齐容错，并用
**用户提供的真实硅基流动 Key + 真实 PPT 渲染图**端到端验证通过。

## 改了什么

| 文件 | 改动 |
|---|---|
| `src/shared/lab-scene.ts` | 新增 `quoteBareExpressions`：把漏引号的裸表达式（`"at":[d,0,0]`→`"at":["d",0,0]`）、裸 key 补成合法 JSON；空 `motion.state` 视为静态场景；系统提示词加「错误 vs 正确」对照 |
| `src/shared/lab-expr.ts` | `CONSTS` 补中学物理常量 `mu0 / eps0 / c / G / k / h`，使 `(mu0*I)/(2*pi*r)` 这类公式能直接编译求值 |

容错只在 `JSON.parse` 失败后触发，**对合法 JSON 零影响**。

## 真机验证（不是嘴说）

用 libreoffice 把《磁感应强度 磁通量》PPT 渲成 52 页 PNG（复现课上截图），
再走与 `runAiScene` 完全相同的生产函数（提示词 + 解析器）调
`Qwen/Qwen3-VL-32B-Instruct`：

| 幻灯片 | 内容 | 结果 |
|---|---|---|
| 第 16 页 | 例3 两反向电流在 P 点磁场叠加 | ✅ 13 物体，静态场景，读数含 `mu0` |
| 第 6 页 | 磁感应强度 B 定义（B=F/IL） | ✅ 10 物体，读数 `I*L*B` 可编译 |

第二轮跑第 16 页时模型输出已干净带引号——说明强化后的 prompt 也起效，双保险。

## 验收

| 项目 | 结果 |
|---|---|
| 类型检查（渲染层 / 主进程） | 0 / 0 错误 |
| **全量单测** | **1214 / 1214，0 失败**（较 fix8 +9，新增解析鲁棒性用例） |
| EXE | `PE32+` x64，签名验证 Succeeded |
| 证书一致性 | `aibar-fix9-cert.cer` 与签名证书逐字节一致 |
| asar 含 fix9 新代码 | `quoteBareExpressions` / 空 motion / `mu0` 全部命中 |

## 给老师的配置（关键）

设置 → 模型与 API：
- **图解（图像生成）**：选「硅基流动」、填硅基流动 Key；
- **读题生成场景用的是「视觉模型」（diagram 模态）**，需另配一个支持读图的视觉模型
  （如硅基流动的 `Qwen/Qwen3-VL-32B-Instruct`）做 diagram 那一项，并点「测试连接」。

## 交付物

- `AiBAR-Setup-Valpha-fix9.exe`（已签名，约 83 MB）
- `AiBAR-src-Valpha-fix9.zip`（源码，已剔除私钥/构建产物）
- `aibar-fix9-cert.cer`（签名证书公开部分）
- `安装前先运行.cmd` / `安装说明.txt`（给老师的三步指引）
- `REPORT-Valpha-fix9.md` / `DECISIONS-Valpha-fix9.md`
