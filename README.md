# AiBAR — 课堂 AI 悬浮助手

面向课堂讲台的 Windows 桌面 AI 助手 + 云端底座。**公益非盈利项目**。

一颗悬浮球常驻桌面，选中文字 / 截图即可提问，并能在 PPT 上按题生成 **3D 可视化、可交互的实验**（数 / 理 / 化 / 生）。

## 功能亮点

- **三态悬浮**：球态 → 迷你条 → 完整实况窗，始终置顶不抢放映焦点。
- **选中即问 / 截图即问**：框选屏幕上任意区域即可交给 AI 解答。
- **按题生成 3D 实验**：读题 → 生成声明式 3D 场景（Three.js）→ 可拖拽旋转、拖滑块改参数、看实时读数。
- **静默生成**：点击小球后在球旁弹出小窗显示「生成中」，失败自动重试，成功才打开实验台，不打断课堂。
- **社区实验库**：同一道题 **100% 精确命中**才复用，0 token、0 等待；不做相似度替换。
- **实验台**：内置精选高中实验（单摆、抛体运动、凸透镜成像、欧姆定律电路、弹簧振子、椭圆与焦点等）。
- **课堂纪要**、**PPT 讲稿改写**、**课表联动**、**校本知识库**。
- **匿名遥测默认关闭**（「匿名用户信息收集」「同意上传题目样本」皆默认关）。

## 当前版本

**Vbeta-fix14**（`package.json`: `1.0.0-beta.14`，`displayVersion: Vbeta-fix14`）

关键稳定性修复（相对 Vbeta 基线合入）：

- **fix11 实验台表达式与仿真**：声明参数优先于同名内置常量（`e`/`k` 等不再被静默覆盖）；新增 RK4 干跑失控检测，异常读数给出中文告警；自动剔除死参数时不误删同名参数。
- **fix12 课前许可弹窗**：同一节课拒绝后本节静默，不再因任意按钮重复弹窗；文案重写，明确「只读当前课件、改重点页、下课即停止、选择权在老师」；下一节课按开关重新征求。
- **fix13 一体机拖拽手感与收边拖回**：`undock-ball` 增加 `restoreAt` 直接按球位落位，消除 30～60px 双写跳变；新一轮拖拽清除旧写锁，连续微调不卡顿；2D 平面实验补齐 `motion.state` 读数变量校验与 10 道基准回归题。
- **fix14 探测脚本 CPU 失控**：`WindowProbeService.isRunning()` 纳入 `restartTimer`，消除崩溃空窗期重复 spawn 与 PowerShell 孤儿堆积；常驻探针帧间隔 1500ms → 2000ms。

详见 `docs/design/DECISIONS-Vbeta-fix14.md` 与 `docs/Vbeta-fix14-探测脚本CPU失控修复说明.md`。

## 目录结构

```
src/                 Electron 主进程 / 渲染层 / 共享模块
tests/               自动化测试（node:test）
scripts/             构建 / 打包 / 签名 / 审计脚本
tools/render-harness 无头渲染 harness（场景渲染验收）
build/               图标、壁纸、版本元数据
cloud/               云端底座（Fastify + MySQL：账号 / 网关 / 社区实验库 / 匿名遥测 / 失败报告）
docs/                架构设计、各版本变更说明、历史交接、接口清单
screenshots/         网页控制台截图
```

## 从源码运行（桌面端）

环境：Node.js 20.19+（推荐 22）

```bash
npm install
npm run dev        # 开发模式启动
npm run typecheck  # TypeScript 类型检查
npm test           # 构建 + 跑测试
npm run build      # 构建主进程 + 渲染层
npm run dist       # 构建 + electron-builder 打包 Windows 安装包
```

> 打包产出在 `release-*`，签名证书目录 `cert-*` 与私钥均不入库（见 `.gitignore`）。

## 云端（cloud/）

```bash
cd cloud
npm install
cp .env.example .env   # 按注释填 DB / JWT / 模型网关
npm run migrate
npm start
```

## 下载安装（老师端，Windows）

到本仓库 **Releases** 页面下载对应版本的安装包，按 `安装说明` 操作。

## 版本历史

- **Vbeta-fix14** —— 当前版本：合入 fix11～fix14 表达式引擎/课前弹窗/拖拽手感/探测脚本生命周期修复与 186 项新增回归测试。
- **Vbeta** —— 基线版本：设置页重整、题目生成速度/质量优化、共享实验精确匹配、安装包压缩、全量回归。
- **Valpha-fix15 → Valpha-fix25** —— 模型网关、社区实验库、匿名遥测、失败报告、跨端同步等逐步落地。

每版的决策与验收记录在 `docs/history/`、`docs/design/`、`docs/AiBAR-fix*-说明.md`；完整接口清单见 `docs/api/AiBAR-接口清单.txt`。

## 隐私设计

- 不上传题目原文、截图、账号、学校、姓名、API Key；仅存不可逆题目指纹与随机匿名 ID。
- 社区按题引用只认**同一道题 100% 精确命中**。
- 失败 / 崩溃上报只含枚举码与数字，服务端白名单二次过滤。

## 技术栈

- **Electron** + **Vite** + **React** + **TypeScript**
- **Three.js** 负责 3D 实验渲染（本地打包，不使用外部 CDN）
- 云端：**Fastify** + **MySQL**（`mysql2`）
- 测试：Node 原生 `node:test`

## 许可证

本项目采用 **AiBAR 公益授权许可（Public-Benefit License v1.0）**，详见 [LICENSE](./LICENSE)。

- 免费用于个人学习、课堂教学、教育机构及非营利 / 公益项目，可自由修改与分发；
- 须保留署名，衍生作品以相同许可发布；
- 禁止未经书面授权的商业用途；
- 按「现状」提供，不附带担保。

## 安全说明

仓库已剥离代码签名私钥与构建缓存；部署文档 / 脚本中的服务器 IP、SSH 端口、演示口令均为占位符，真实部署信息不在本仓库。
