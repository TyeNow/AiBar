# REPORT-Valpha-fix5（源码包内摘要）

> 完整技术报告见交付目录 `REPORT-Valpha-fix5-EXE.md`；决策依据见 `docs/DECISIONS-Valpha-fix5.md`。

**需求**：「图解太粗糙了，我需要的是3d可互动的实验，请完成」。

**产物**：`AiBAR-Setup-Valpha-fix5.exe`，87,251,464 字节，SHA256 `7151fd8258c2d113232613e28a3d783a1787b07df06653e5712e10956e5fcea9`，三处 Authenticode 签名（自签 + RFC3161 时间戳）验签通过。

## 做了什么

把「模型吐 SVG → 球窗 420px 浮层」换成独立 3D 实验台窗口：

- `src/shared/lab-spec.ts`：10 个实验的规格单一真源、参数钳制、AI 受限 JSON 安全解析、提示词。
- `src/shared/lab-physics.ts`：RK4 数值积分（固定子步 1/240）、解析几何、9 组实时读数。
- `src/renderer/lab/scenes.ts`：Three.js 十套 3D 场景，只做「数字 → 顶点/变换」。
- `src/renderer/components/LabWindow.tsx/.css`：三栏界面、鼠标轨道控制、参数滑块、读数 HUD、播放控制、WebGL 失败中文兜底。
- `src/main/ipc.ts` / `windows.ts` / `preload.ts` / `shared/types.ts`：新增 `lab` 窗口角色、三条 IPC 契约、三条可见入口、`labDefaultExperiment` 设置。
- `src/renderer/components/Ball.tsx`：卸掉旧 SVG 浮层与「图解中…」状态，点球改发 `open-lab`。
- `tests/lab-3d.test.mjs`（24 项）、`scripts/lab-webgl-check.mjs`（27 项真实 WebGL 交互验收）。

10 个实验：单摆、抛体运动、弹簧振子、斜面滑块、光的折射、水波干涉、函数曲面、圆锥截面、分子球棍、DNA 双螺旋。覆盖物理 / 数学 / 化学 / 生物，均可转视角、调参数、看真实数值。

## 关键约束

- 点球**纯本地**：不截屏、不联网、不花 API 额度；AI 选题是老师主动点的可选按钮。
- 模型只准回受限 JSON，不许输出代码 / SVG / HTML；无 `eval`、无 `new Function`、无 `dangerouslySetInnerHTML`。
- 实验目录本地写死、参数逐字段钳制；解析失败 / 无 Key / 超时一律保留内置实验并给中文原因，不白屏。
- Three.js 本地打包，`vite.config.mts` 的 CSP 未放宽；无新增运行时依赖。
- 课前协议口径（只九门主课 + 主动模式）、`liveShowInTaskbar` 只管实况窗，均未改动。

## 验证

| 项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 1156 / 1156 pass，fail 0 |
| 可见性审计 | 92 项控件，三段差集全空 |
| 真实 WebGL 交互（Xvfb + mesa llvmpipe，WebGL 2.0） | 27 / 27 通过 |
| 三处 EXE 签名 | `Signature verification: ok` |
| 安装包 asar 独立终检 | 内核 / bundle / CSP / 版本 / 无私钥全部命中 |

WebGL 验收真拖了鼠标（相机位移 6.426）、真滚了滚轮、真拖了摆长滑块（周期 2.007 → 3.173 s）、逐个切完 10 个实验、`readPixels` 确认画布非纯背景、检查全程无 console error。截图在交付目录 `evidence/fix5-webgl-*.png`。

## 未做 / 未验

- Windows 真机安装、触摸一体机拖拽、ClassIsland 真实课表时序、PowerPoint 打开改写后的 pptx（Linux 沙箱无真机）。
- 未调用任何付费模型；AI 选题功能需老师自己填 API Key。
- GeoGebra / .NET 等外部工具联动未做（用户明确「不做也可以」）。
- PPT 全屏放映时自动改当前放映文件未做（PowerPoint 独占锁定 pptx）。
- 自签证书需先运行「安装前先运行.cmd」导入信任，否则 Windows 显示「未知发布者」。

## 顺带修掉

- 球窗不再永久卡「图解中…」（主进程已不广播 `DIAGRAM_READY`）。
- `安装前先运行.cmd` 把证书名写死 `aibar-fix3-cert.cer` 导致证书从未导入成功 → 改通配符 `aibar*-cert.cer`；正源 `scripts/publish-trust-helper.mjs` 同步修复（旧模板写死 `AiBAR-Setup-1.0.0-alpha.exe`，下轮自动打包会重新生成点不动的脚本），并加生成后通配符自校验。
- 切换实验沿用上一个视角会把水分子压成直线、DNA 看成同心圆 → 切实验重置为等轴测。
