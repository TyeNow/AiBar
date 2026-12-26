# AiBAR 项目接收手册

> 接收时间：2026-11-07　｜　接收人：新接手者（本项目盘 `defSdmBwmsDA` 接管）
> 当前版本：**Valpha-fix15**（Alpha 试用版，displayVersion）　｜　最新基线
> 本手册是「接收项目」的总入口；完整的可运行源码在 `AiBAR-Valpha-fix15/source/`，历史决策/报告在 `AiBAR-Valpha-fix15/历史交接文档/`。

---

## 一、项目概览

**AiBAR** 是一款面向中小学老师的 **Windows 桌面 AI 辅助工具**（Electron 桌面应用）。

| 项 | 内容 |
|---|---|
| 定位 | 屏幕 AI 悬浮助手：选中即提问、截图即提问 |
| UI 三态 | S1 球态 / S1b 细线 / S2 迷你条 / S3 实况窗 + 截图蒙层 + 划词气泡 + 设置窗（映射为 7 类独立 frameless+transparent BrowserWindow） |
| 核心能力 | ① 三态 AI 对话（mock / OpenAI 兼容 API 一键切换）② 3D 可互动实验台（数理化生，three.js/WebGL，离线可演示）③ **按题生成**：大模型读题图 → 输出 3D 实验场景 JSON → 实验台渲染 ④ 课表从 **ClassIsland** 自动读取（每 30s 轮询）⑤ PPT 改写 ⑥ 主动模式（按科目触发）⑦ 许可询问弹窗 |
| 当前版本 | Valpha-fix15（Alpha 试用版，非正式发售） |
| 团队 | software-aibar ｜ 主理人 齐活林（Qi）｜ 架构师 高见远（Gao） |
| 许可证 | MIT |

> 一句话理解：**老师上课时，屏幕上有一个可吸附边缘的悬浮球，选中文字/截图就能问 AI，还能一键把题目生成可旋转的 3D 实验（物理单摆、化学分子、数学截面等），并自动跟着 ClassIsland 课表走。**

---

## 二、技术栈（已锁定，勿随意升级）

| 层 | 技术 |
|---|---|
| 桌面壳 | Electron ^44.9.0（主进程 + 预加载） |
| 渲染层 | Vite ^8.3.4 + React ^18.3.1 + TypeScript ^5.9.3 |
| 3D | three ^0.180.0（实验台 WebGL 渲染） |
| 状态 | zustand ^5.0.15（**跨窗口状态由主进程 JSON 落盘**，见架构） |
| 样式 | tailwindcss ^3.4.17（设计 token 映射，零 UI 组件库） |
| 打包 | electron-builder ^26.15.3（NSIS，可改目录、桌面快捷方式） |
| 运行环境 | Node >= 20.19（engines） |
| 硬约束 | **纯 npm 依赖，禁止 node-gyp 原生编译** |

---

## 三、目录结构（源码 `src/`，共 181 个文件）

分层思路：**主进程 = 系统真相源**，**渲染进程 = 界面与 AI 舞台**，**预加载 = 唯一受控 IPC 通道**。

```
source/
├── src/
│   ├── main/                # 主进程（Node/CommonJS）
│   │   ├── main.ts          # 入口：单实例锁、生命周期、全局快捷键(Alt+Space/S/Q)、托盘、aibar-file:// 协议、开机自启
│   │   ├── windows.ts       # WindowManager：7 类窗口创建/显隐/停靠 morph/每屏位置记忆/广播
│   │   ├── ipc.ts           # 全部 IPC handler（invoke 19 路 + 事件广播 12 路）
│   │   ├── store.ts         # StoreService：settings/sessions/app-state 原子落盘 + 附件二进制
│   │   ├── selection-watcher.ts   # 划词监听（剪贴板轮询+去抖+隐私模式红线）
│   │   ├── screenshot-service.ts  # 截图服务（desktopCapturer + 受保护区域启发式）
│   │   ├── classisland*.ts  # 课表读取（parse/paths/schedule/week/settings）
│   │   ├── ppt-rewrite/     # PPT 改写（plan/apply/review/verify/seewo-probe/zip-read…）
│   │   ├── active-mode.ts   # 主动模式
│   │   └── diagnostics*.ts  # 诊断包（导出给老师，不含 API Key）
│   ├── preload/preload.ts   # contextBridge 白名单，不暴露通用 ipcRenderer
│   ├── shared/              # 三层唯一契约源
│   │   ├── types.ts         # 全部数据类型 + IPC 常量
│   │   ├── lab-*.ts         # 实验台：lab-scene(解析/校验) / lab-expr(表达式编译+函数归一) / lab-physics / lab-primitives / lab-spec / lab-sim
│   │   ├── active-mode-*.ts # 主动模式状态机/检测/诊断
│   │   ├── classisland-*.ts / schedule-*.ts  # 课表契约与排程
│   │   └── redact.ts / providers.ts / subjects.ts …
│   └── renderer/            # 渲染层（React）
│       ├── ai/             # engine.ts（Mock/API/P1 路由）/ prompts.ts / model-capabilities.ts
│       ├── lab/            # generated-scene.ts（渲染）/ scenes.ts
│       ├── teaching/       # 教学面板（lecture-card/outline/quiz/cluster/heat/keywords…）
│       ├── components/ features/ windows/ stores/ styles/ utils/ assets/
├── scripts/                # 构建与探针（dev/build-win/write-version/trim-electron-dist/sign-artifacts/publish-trust-helper + 各类 probe-*/verify-*）
├── tests/                  # 1000+ 项 *.test.mjs + fixtures
├── docs/                   # 架构/UI 设计/AI 提示词设计 + DECISIONS-Valpha-fix*.md 决策链 + V1.8-* 设计文档
├── release-reports/        # REPORT-Valpha-fix*.md 各版报告
├── build/                  # 图标/壁纸/version.json（精简 Electron 分发现场生成）
├── electron-builder.yml    # NSIS 打包配置
├── package.json            # 版本/依赖/scripts
└── README-交接说明.md       # 作者原写的交接说明（fix2 基线，含 P0 缺口）
```

---

## 四、版本历史与现状

**决策链（DECISIONS）**：fix → fix2 → fix3 → fix4 → fix5 → fix6 → fix7 → fix8 → fix9 → fix10 → fix11 → fix12 → **fix15**
**报告链（REPORT）**：fix → fix2 → fix3 → fix5 → fix6 → fix8 → fix9 → fix10 → fix11 → fix12 → **fix15**
（fix13/fix14 在网盘有归档文件夹但未单列报告；fix15 在 fix14 基础上递增）

**当前最新 = fix15（2026-11-07）**，主题：**让「按题实时生成的具象实验」在数理化三科真的能打开、真的看得见**。

测试基线：fix10 时 `npm test` 1221/1221 全绿；fix15 前 1279/1279 + WebGL 42/42 + 真模型 3/3。

---

## 五、关键架构决策（接管必读，避免重复踩坑）

### 5.1 fix10 — 场景 `kind` 容错（根上解决「不认识 kind」）
- **问题**：封闭白名单 + 遇首个未知 `kind` 整份枪毙 → 模型每发明一个近义词（axis/vector/text…）就冒一个新错误（打地鼠）。
- **根上修复**（非补丁）：
  - 单一事实源 `LAB_OBJECT_KINDS`（提示词与校验器共用）；
  - 近义词表 `KIND_ALIASES`（`axis→axes`、`vector/force→arrow`、`text→label`、`curve→line`…）自动归一；
  - 丢弃式容错：单物体 `kind` 非法 → 丢弃并告警，**不枪毙整场**（只有全丢光才拒绝）；
  - 带错误反馈重试 `runAiScene`（最多 2 次）；
  - **物理表达式仍整场硬校验**（结构层宽容、物理层严格——算错的实验绝不出炉）。
- **验证**：单测全绿；真机端到端（硅基流动 `Qwen/Qwen3-VL-32B-Instruct` + 单摆题图）解析成功。

### 5.2 fix15 — 校验幂等 + 函数归一 + 示意单位（解决「验证通过 ≠ 产品里能打开」）
fix14 测试全绿，但真机截图翻车（数学题显示单摆、化学题文字压几何、物理题磁感线缺失）。四类根因：
1. **校验器不幂等**：同一场景校验三次（parse→主进程 recheck→渲染 strictVars），`MAX_OBJECTS=48` 误伤已展开 spec（数学题展开 51 体→回退单摆）。→ 加 `expanded` 标记，展开体走 `MAX_EXPANDED_OBJECTS=260`。
2. **模型数学词汇编译器不认**（`arccos` 等）→ 静默丢读数。→ `lab-expr.ts` 建编译前归一化层 `FN_ALIASES`/`fnKey()`/`CONSTS`（`true/false`=1/0 同时消灭「`true` 滑块」）。
3. **真实 SI 量纲被当坐标**（`r=0.1 m` 当坐标）。→ 提示词加「示意单位」硬约束：几何用画面尺度，真实数值进 `params.def`/`readouts`。
4. **文字标签压过几何**。→ `makeLabel` 收小字号、学科中立重复标签去重、视野下限。
- **验证基建升级**：`render-live-scenes.mjs`（真机产物逐题截图验收）、`lab-live-e2e.test.mjs`（端到端钉死「验证通过但打不开」）、`tests/fixtures/live-scene-raws.json` 固化三科真机回复。

---

## 六、从零重建（本地构建 / 测试）

> 前提：Node >= 20.19。**`npm run dist` 产出 Windows exe 需在 Windows 环境或交叉打包**；本机（Linux/macOS）可 `typecheck`/`test` 但打包须 Windows。

```bash
cd AiBAR-Valpha-fix15/source
npm ci                          # 必须用锁文件，勿用 npm install
unset ELECTRON_RUN_AS_NODE      # 本机必做，否则 electron 退化成 Node
npm run typecheck               # 应为零错误
npm test                        # 构建 + 跑 tests/*.test.mjs
npm run dist                    # build → trim-electron-dist → electron-builder → sign → publish-trust-helper
```

注意：`dist` 依赖 `build/electron-dist-min`（295MB 精简 Electron，现场由 `trim-electron-dist.mjs` 从 `node_modules/electron/dist` 生成）；**签名须私钥**（见 §七缺口）。

---

## 七、交接缺口（P0，务必知悉）

| 缺口 | 状态 | 说明 |
|---|---|---|
| **签名私钥 `.pfx/.p12` + 密码** | **没有** | 包内只有 `aibar-fix15-cert.cer`（公钥，让老师信任签名）。私钥从未进仓库。**结论：重打包后签名仍须原作者执行**；自签→老师端「未知发布者」，不签→SmartScreen 拦截更重。 |
| **真机实测三条** | **未做** | 本机无触摸屏、无 ClassIsland 真实课表时序、无 PowerPoint。需真机回填（N01 拖球吸附 / N09 预授权窗 / N12 pptx 修复提示）。 |
| `artifacts/` 证据目录 | **不存在** | 证据以测试文件 + 探针脚本 + 报告数字形式存在（见 `tests/`、`scripts/probe-*`），未单独归集。 |

---

## 八、网盘资产清单（项目盘 `defSdmBwmsDA`，共 45 项）

- **`AiBAR-Valpha-fix11` ~ `AiBAR-Valpha-fix15`**：各版本完整归档包（安装包 exe + 源码 zip + 签名证书 + 安装说明 + REPORT + DECISIONS）。**fix15 为最新**。
- 根目录散落：各版 exe（fix3–fix10）、源码 zip（fix6/7/8/9/10）、证书（fix6/7/8/9/10/fix15）、`安装说明.txt`/`REPORT-*`/`DECISIONS-*`、多个 `安装前先运行.cmd`、`资产库使用指南.pdf`、`系统文件`（空文件夹）。
- **本次已接收**：fix15 完整包 7 件套 + 源码解压（181 文件）+ 历史交接文档 24 份，全部落地 `/workspace/AiBAR-Valpha-fix15/`。

---

## 九、已知边界（fix15）

- 3D 透视下屏幕相邻的标注可能轻微叠字（化学题中心一小处）。
- 模型仍可能写别名表外的生僻函数名 → 该读数丢弃并告警（结构层宽容，不整场失败）。
- PPT/WPS 放映按「进程在即判演示」，编辑态与放映态不区分。
- 多屏混合 DPI 位置精度未真机验证；旧版 ClassIsland 临时调课可能读不出；路径含中文仅提示不强制。
- 首次使用需填模型 API 地址 + Key；3D 依赖本机 WebGL（禁用硬件加速的一体机可能退化为中文提示页）。

---

## 十、后续建议（接管后）

1. **P0**：与原作者确认签名私钥的托管/交接方式（不解决则无法独立发版）。
2. **P0**：安排真机实测三条（N01/N09/N12），按「编号+第几步+现象+是否必现」回填。
3. **功能演进**：fix15 已是三科具象化可用基线；下一步可推进 `docs/V1.8-*` 系列设计文档中的功能。
4. **文档**：`docs/ARCHITECTURE.md`（架构圣经）、`docs/AiBAR-AI-Prompt-Design.md`（P0–P6 提示词）、`docs/AiBAR-UI-Design-Spec.md`（界面规范）是后续开发的权威依据，改动前必读。

---

## 附：本次接收落地文件

```
/workspace/
├── README-项目接收手册.md              ← 本文件
└── AiBAR-Valpha-fix15/                ← fix15 完整接管包
    ├── AiBAR-Setup-Valpha-fix15.exe    (87.3 MB，有效 Nullsoft PE 安装包)
    ├── AiBAR-src-Valpha-fix15.zip      (5.3 MB，源码归档)
    ├── aibar-fix15-cert.cer            (公钥证书)
    ├── 安装说明.txt / REPORT-Valpha-fix15.md / DECISIONS-Valpha-fix15.md / 安装前先运行.cmd
    ├── source/                         (解压后的完整可构建源码，181 文件)
    └── 历史交接文档/                    (DECISIONS-Valpha-fix*.md ×12 + REPORT-Valpha-fix*.md ×11 + 基线 ×1，共 24 份)
```
