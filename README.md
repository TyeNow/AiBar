# AiBAR — 课堂 AI 悬浮助手

面向课堂讲台的 Windows 桌面 AI 助手：一颗悬浮球常驻桌面，选中文字/截图即可提问，并能在 PPT 上按题生成 **3D 可视化、可交互的实验**（数/理/化/生）。

## 功能亮点

- **三态悬浮**：球态 → 迷你条 → 完整实况窗，始终置顶不抢放映焦点。
- **选中即问 / 截图即问**：框选屏幕上任意区域即可交给 AI 解答。
- **按题生成 3D 实验**：读题 → 生成声明式 3D 场景（Three.js）→ 可拖拽旋转、拖滑块改参数、看实时读数。
- **静默生成**：点击小球后在球旁弹出小窗显示「生成中」，失败自动重试，成功才打开实验台，不打断课堂。
- **内置 11 个可互动实验**：单摆、抛体、弹簧、斜面、折射、曲面、干涉、圆锥曲线、分子、DNA、通电直导线磁场。

## 下载安装（老师端，Windows）

到本仓库的 **Releases** 页面下载最新版 `AiBAR-Setup-Valpha-fix16.exe` 及配套文件：

1. 解压后先运行 `安装前先运行.cmd`（导入自签名证书并解除文件锁定）。
2. 再双击 `AiBAR-Setup-Valpha-fix16.exe` 完成安装。
3. 首次使用在「设置 → 模型与 API → 图解模型」填入你的模型 API Key（如硅基流动）。

## 从源码运行

```bash
# 环境：Node.js 22+、npm
npm install          # 安装依赖
npm run dev          # 开发模式启动（含热更新）
npm run typecheck    # TypeScript 类型检查
npm test             # 运行测试（先 build 再跑）
npm run build        # 构建主进程 + 渲染层
```

### 打包 Windows 安装包

```bash
npm run dist         # 构建 + 精简 electron + electron-builder + 签名
```

> 打包产出在 `release-Valpha-fix16/`。签名需要自签证书（`cert-fix3/`，本项目未入库）。

## 目录结构

```
src/
  main/             Electron 主进程（窗口、IPC、托盘、设置存储）
  renderer/         渲染层（球窗、实验台 Three.js 场景、设置页）
  shared/           主/渲染共享（类型、场景 DSL、物理内核、原语）
  preload/          预加载桥接
tests/              自动化测试（node:test）
scripts/            构建 / 打包 / 签名脚本
tools/render-harness 无头渲染 harness（把真机场景渲染成 PNG 验收）
docs/               设计文档（未入库，见 Release 或仓库历史）
```

## 技术栈

- **Electron** + **Vite** + **React** + **TypeScript**
- **Three.js** 负责 3D 实验渲染（本地打包，不使用外部 CDN）
- 测试用 Node 原生 `node:test`

## 许可证

本项目采用 **AiBAR 公益授权许可（Public-Benefit License v1.0）**，详见 [LICENSE](./LICENSE)。

- 免费用于个人学习、课堂教学、教育机构及非营利/公益项目，可自由修改与分发；
- 须保留署名，衍生作品以相同许可发布；
- 禁止未经书面授权的商业用途；
- 按「现状」提供，不附带担保。
