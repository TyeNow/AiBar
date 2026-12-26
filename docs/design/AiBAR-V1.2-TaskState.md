# AiBAR V1.2 任务状态（断点续跑用）

> 最后更新：2026-10-24 23:19。用户重启机器 / 重新部署前保存。
> 恢复工作时：**先读本文件**，再按「二、在飞任务」继续派单，不要重新排查已结论的问题。

---

## 一、已结论（不要重复排查）

### 修复 1：引用内容无法发送 —— 已修
- `src/renderer/components/Composer.tsx`：两个 send 按钮（compact 与完整模式）`disabled` 条件改为 `!input.trim() && attachments.length === 0 && !quote`。
- `src/renderer/stores/session-store.ts`：`send()` 提前 return 加 `&& !get().quote`；`messageContent()` 在无正文时回退 `m.quote?.text ?? m.content`。
- 尚未做端到端回归（需在真实 UI 上验证一次）。

### 修复 2：暖阳主题标签看不见 —— 已修（本次提交）
- 根因：页面主题 `[data-page='warm']` 只覆盖底色/主色，不覆盖 `--text-*`；深色模式下 `--text-1:#f4f4f5`（浅）叠在 `--surface:#fffdf8`（浅）上 → 标签隐形。
- CDP 实测：`labelColor: rgb(244,244,245)`，`surface: #fffdf8`。
- 修法：`src/renderer/styles.css` 中 warm / azure 改为**自洽完整配色**（补 `--text-1/2/3`、`--hairline*`、`--ball-bg`、`--ball-rim`），并新增 `[data-theme='dark'][data-page='warm']` 与 `[data-theme='dark'][data-page='azure']` 深色变体（特异性 0,2,0 > 0,1,0）。
- **通则（写进团队纪律）**：任何配色集只要覆盖 surface，必须同时覆盖 text 令牌。

### 修复 3：划词气泡"棕色胶囊" —— 已定位，派修中
- 根因：**双重偏移**。`src/main/windows.ts:477-486` `showBubble()` 把窗口建在选区 `(x, y)`；`SelectionBubble.tsx` 根元素又设 `style={{left: show.x, top: show.y}}`（屏幕坐标），导致气泡被画到窗口外。
- CDP 实测：气泡窗屏幕 `(486,492)`、尺寸 `259×88`；根元素 `rect x:486 y:492 w:46 h:429`（完全在视口外），整窗截图 **402 字节（空白）**。
- 修法：根元素锚定窗口原点；`showBubble` 窗口尺寸按内容放大（原 224×40 装不下，气泡 max-width 260 会换行）；按工作区做边界钳制。
- 负责人：engineer-a-2。

### 修复 4：球窗"边框有大问题" —— 已实测排除，收敛中
已排除（CDP 实测，可信）：
- 球窗 documentElement / body / 根容器 `background: rgba(0,0,0,0)`；根容器 `border: 0px` → 无 CSS 矩形框。
- `.aibar-ball` border `0.8px solid rgba(23,24,28,0.12)`（圆形描边，非方框）。
- 悬停展开态 `.aibar-skills-dock`：`background: rgba(0,0,0,0)`、`border: 0px`。
- `windows.ts` 已有 `transparent: true`（88 行）、`hasShadow: false`（95 行）。
- **主因推断**：球体投影 `--shadow-ball: 0 6px 16px rgba(20,22,28,0.1)` + 描边，在透明窗叠加网页时被看成"一圈框"。
- 处理：显式 `backgroundColor:'#00000000'`（Windows DWM 描边常见消法）+ 收敛投影/描边。负责人：engineer-a-2。

---

## 二、在飞任务（工程师派单与文件归属）

**文件归属互斥，恢复后按此表续派，避免冲突。**

| 负责人 | 独占文件 | 任务 |
|---|---|---|
| engineer-a-2-2 | `Ball.tsx`、`Ball.css`、`session-store.ts`、`shared/types.ts` | 球活过来 8 项（情绪光 / 打字呼吸 / 完成粒子 / 彗点落墨 / 甩一甩清空 / 球会累）+ 拖拽语义（四象限 / 球心球缘 / 素材包） |
| engineer-b | `styles.css`（仅此一个文件） | data-palette 三套完整主题（amber/ink/obsidian）+ 宝石感黑曜石 + 动画 token（aibarArcThink/Confident/Uncertain、aibarParticles、aibarInkDrop、aibarTypingBreathe 及同名工具类） |
| engineer-a-2 | `windows.ts`、`SelectionBubble.tsx` | **优先**：气泡双重偏移修复；其次球窗边框；再其次确认 8 个划词动作真接线 |
| engineer-c-2 | `ai/engine.ts`、`ai/prompts.ts` | 真·OCR（走视觉模型，不拉 tesseract）+ 7 条教学提示词落地（照 `docs/AiBAR-V1.2-Teaching-Prompts.md`）；本地模型仅验证不重建 |
| engineer-b-2 | `SettingsWindow.tsx`、`settings-store.ts` | 「模板广场」扩展位 + data-palette 切换器 + 内置模板不可删；**滑杆与提示词库 CRUD 已存在，只验证不重建** |
| engineer-a | `LiveWindow.tsx`、`src/renderer/teaching/`（新建） | 教学 5 项（大屏+本地聚类 / 随堂测验降级本地统计 / 讲解卡片 / 板书结构化 / 提问热度） |
| engineer-b-2-2 | `main/ipc.ts`、`main/store.ts`（导出部分）、`HistoryDrawer.tsx` | 验证导出 md/pdf/docx 真可用（中文不乱码、docx 不被 Word 判损坏、pdf 非空白）+ 讲解卡片接入导出；**不要新建 utils/exporters.ts** |
| software-engineer | `CommandPalette.tsx`、`CommandPalette.css` | `/` 唤起（输入框为空时按 `/`）+ 教学直达指令（出题/备课/翻译/总结/解释/润色/导出）+ 验证 Alt+K 可用；**面板已存在，不要重写** |

---

## 三、重要判断：用户要的功能，一半 v1.1.1/1.1.2 已存在

**恢复后不要重复造轮子**（已读代码确认）：

| 功能 | 状态 | 位置 |
|---|---|---|
| 球尺寸/透明度滑杆 | ✅ 已有 | `SettingsWindow.tsx:835-836`（球大小 48-160 / 不透明度 0.3-1）|
| 自定义提示词库 CRUD | ✅ 已有 | `SettingsWindow.tsx:864-909`（`PromptTemplate`、`promptTemplates`、`activeTemplateId`）|
| 会话导出 PDF/DOCX | ✅ 已有 | `main/ipc.ts:253+`（最小合法 docx ZIP 构建）、`307-356`（隐藏窗 printToPDF）、`store.ts:262` exportSessionMd、`HistoryDrawer.tsx:196` 调用 |
| 快捷指令面板 | ✅ 已有 | `CommandPalette.tsx`（Alt+K / IPC.COMMAND_PALETTE、模糊检索、↑↓/Enter/Esc、提供商二级菜单）|
| 本地模型 Ollama/LM Studio | ✅ 已有 | `shared/providers.ts`（PROVIDER_PRESETS，ollama `http://localhost:11434/v1`、lmstudio `http://localhost:1234/v1`）|
| 按住说话 / TTS | ✅ 已有 | `MessageList.tsx`（`window.speechSynthesis` + `SpeechSynthesisUtterance`）|
| 划词 8 动作 | ✅ 已有 | `SelectionBubble.tsx` ACTIONS |
| 截图 OCR | ⚠️ 仅钩子 | `ScreenshotOverlay.tsx` 只预填"请识别图中文字"，**无真识别** → 真缺口 |
| 球活过来 / 拖拽语义 / 教学 / 宝石感 / 三套全主题 | ❌ 真缺口 | — |

---

## 四、已交付文档（设计侧）

- `docs/AiBAR-V1.2-Roadmap.md`：交付范围、4 个已修缺陷、降级为本地版的能力、需服务端的能力（V1.3+）、"更大胆的三项"设计草图、E10 隐私红线。
- `docs/AiBAR-V1.2-Teaching-Prompts.md`：7 条教学提示词成稿（P1 备课 / P2 出题 JSON 契约 / P3 讲解 / P4 板书 / P5 追问 / P6 OCR / P7 素材包）+ 5 条通用红线 + 调用约定。

---

## 五、验证基础设施（重启后需重建）

- CDP harness：`aibar/cdp.mjs`（Node 22 全局 WebSocket），动作 `list` / `shot <targetId> <out>` / `eval <targetId> <expr>` / `hover <targetId> <x> <y>`。
- 启动方式：`unset ELECTRON_RUN_AS_NODE` 后 `electron . --remote-debugging-port=9224 --user-data-dir="C:\Users\TIGER\AppData\Local\aibar-verify"`（userData 必须放项目目录外，否则 WorkBuddy 写保护报 0x5）。
- 探测端点：`curl -s --noproxy '*' http://127.0.0.1:9224/json/list`（**必须加 --noproxy**，否则走代理 502）。
- **坑**：`Runtime.evaluate` 在同一页面执行上下文里 `const` 声明会持久存在，重复用同名变量报 `Identifier 'x' has already been declared` → 每次 eval 换全新变量名。
- **坑**：React 的 `onMouseEnter` 无法用 `dispatchEvent(new MouseEvent('mouseenter'))` 触发，必须用 CDP `Input.dispatchMouseEvent`（真实指针事件）→ `cdp.mjs hover` 已实现。
- 球窗目标角色：`role=ball / live / settings / bubble`。

---

## 六、下一步（恢复后按顺序）

1. 收工程师回报，逐个核对（重点：typecheck 通过 + 不是占位实现）。
2. 统一 `npm run typecheck` + `npm run build`。
3. 版本升到 **1.2.0**（package.json 归主理人统一处理）。
4. 打包 NSIS：`unset ELECTRON_RUN_AS_NODE` 后再跑 electron-builder（Bash 默认注入该变量会让 electron 以纯 Node 模式运行）。
5. 真实 UI 回归 4 个修复 + V1.2 新功能，7:30 前给验收清单。
