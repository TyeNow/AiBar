# AiBAR · 架构设计文档（ARCHITECTURE）

> **版本** v1.0 ｜ 2026-10-17 ｜ 状态：定稿待实现
> **作者**：软件架构师 高见远（Gao）｜ 团队：software-aibar ｜ 主理人：齐活林（Qi）
> **配套文档**：`AiBAR-UI-Design-Spec.md`（界面与交互圣经）、`AiBAR-AI-Prompt-Design.md`（P0–P6 提示词成稿）、`AiBAR-UI-Mockups.html`（视觉原型）
> **约束遵循**：技术栈 Electron + Vite + React 18 + TypeScript + Tailwind CSS + Zustand（已锁定）；纯 npm 依赖，禁止 node-gyp 原生编译；动效/尺寸/颜色一律以设计文档为准；D1–D21 / F1–F6 / M1–M8 / E1–E9 全覆盖（覆盖矩阵见附录 A）。

---

## 1. 实现方案与选型理由

**分层一句话**：主进程当「系统真相源」、渲染进程当「界面与 AI 的舞台」、预加载当「唯一受控通道」。

- **为什么一态一窗**：设计文档的三态模型（S1 球 / S1b 细线 / S2 迷你条 / S3 实况窗）+ 截图蒙层 + 划词气泡 + 设置窗，天然映射为 7 类独立 frameless + transparent 的 BrowserWindow。每个窗口独立显隐、独立置顶策略、独立尺寸，互不遮挡，这正是「轻交互用轻形态」的工程表达。
- **为什么主进程持持久化**：每个 BrowserWindow 是独立 JS 上下文，Zustand 无法跨窗口共享内存。因此会话 / 设置 / 窗口位置全部只在主进程落盘（`userData` 下 JSON 文件），渲染进程启动时经 IPC 拉取镜像、变更时经 IPC 写回，主进程负责广播。这样任何窗口的读写都有唯一真相源，避免多写冲突。
- **为什么 AI 引擎放渲染进程**：团队锁定决策。mock 引擎与真实 API 引擎实现同一 `AiEngine` 接口，设置页一键切换；流式输出在渲染层直接消费，不占用 IPC 高频通道。
- **为什么持久化选裸 JSON 文件而非 electron-store / SQLite**：① 零额外依赖（遵守纯 npm、无原生编译约束）；② 数据量小（会话 + 设置 + 位置，本地单人使用）；③ 原子写入（临时文件 + rename）足够可靠。截图与拖入文件以二进制落 `userData/aibar-files/`，JSON 只存路径与元数据，避免 JSON 膨胀。
- **为什么构建用 vite + tsc 双管线**：渲染层用 Vite（HMR 开发体验 + 生态锁定）；主进程 / 预加载是纯 Node 代码，用 `tsc` 直接编译为 CommonJS 即可运行，无需额外打包器。开发时用一个 60 行的 `scripts/dev.mjs` 编排「起 vite → 等端口 → 带环境变量起 electron」，省掉 concurrently / wait-on 两个依赖。
- **为什么零 UI 组件库**：设计规范给了完整 token 体系（色彩 / 字号 / 圆角 / 阴影 / 动效），引入 MUI 等组件库反而要大量覆写才能 1:1 还原。全部组件手写 + Tailwind token 映射，视觉保真且包体小。

---

## 2. 完整文件列表

**配置文件（10 个，不计入 25 个源文件）**：

| 路径 | 职责 |
|---|---|
| `package.json` | 依赖声明、scripts（dev/build/package）、electron-builder 入口配置、engines |
| `electron-builder.yml` | NSIS 安装包配置（oneClick 关、可改安装目录、桌面快捷方式） |
| `vite.config.ts` | 渲染层构建：`base:'./'`（file:// 加载）、`outDir: dist/renderer`、dev server 5173 严格端口 |
| `tailwind.config.ts` | 设计 token → Tailwind 主题映射（色板 / 字号 / 圆角 / 阴影 / 动效时长缓动） |
| `postcss.config.js` | tailwindcss + autoprefixer |
| `tsconfig.json` | 渲染层 + shared 类型检查（ESNext、bundler 解析、react-jsx、strict） |
| `tsconfig.electron.json` | 主进程 / 预加载 / shared 编译（CommonJS、outDir `dist-electron`、types: node） |
| `index.html` | 唯一 HTML 入口；窗口角色由 query `?role=` 驱动 |
| `scripts/dev.mjs` | 开发编排：spawn vite → 轮询端口就绪 → spawn electron（注入 `VITE_DEV_SERVER_URL`）→ 退出时清理 |
| `README.md` | 运行方式 + 已知边界（前景窗口钩子 / CORS / mock 截图理解 / 大文件上限 / 快捷键固定 / 划词监听隐私说明） |

**源文件（25 个）**：

### 主进程 main（6）

| # | 路径 | 职责 |
|---|---|---|
| 1 | `src/main/main.ts` | 应用入口：单实例锁、生命周期、`app.whenReady` 初始化顺序、三个全局快捷键（Alt+Space / Alt+S / Alt+Q）、系统托盘（E3）、`aibar-file://` 协议注册、开机自启应用、退出前清理 |
| 2 | `src/main/windows.ts` | 窗口总管 `WindowManager`：7 类窗口的创建 / 显隐 / 尺寸 / 停靠 morph（spring 吸附动画 + 球↔细线变换）/ 每屏位置记忆（E7）/ 广播；附前景应用名查询（PowerShell `GetForegroundWindow`，3s 缓存，失败回落「未知应用」） |
| 3 | `src/main/ipc.ts` | 全部 IPC handler（§5 契约表 19 路 invoke）+ 12 路事件广播；渲染进程所有系统请求的唯一入口 |
| 4 | `src/main/store.ts` | `StoreService`：`settings.json` / `sessions.json` / `app-state.json` 原子读写；附件与截图二进制落盘 `userData/aibar-files/`；删除会话的内存墓碑（5s 撤销） |
| 5 | `src/main/selection-watcher.ts` | `SelectionWatcher`（M2）：500ms 剪贴板轮询 + 300ms 去抖 + ≥4 字符判定 + `getCursorScreenPoint()` 定位 + 设置开关 + 隐私模式（仅内存 transient，不落盘不上传，E10 红线） |
| 6 | `src/main/screenshot-service.ts` | `ScreenshotService`（M3）：`desktopCapturer` 按屏取源 → `NativeImage.crop`（rect × scaleFactor）→ 存 PNG → 受保护区域启发式（纯色检测）→ 整屏模式 |

### 预加载 preload（1）

| # | 路径 | 职责 |
|---|---|---|
| 7 | `src/preload/preload.ts` | `contextBridge` 暴露 `window.aibar` 白名单 API（§5.3 签名）+ `role` 同步常量；不暴露任何通用 ipcRenderer |

### 共享 shared（1）

| # | 路径 | 职责 |
|---|---|---|
| 8 | `src/shared/types.ts` | 全部数据类型（§3）+ IPC channel 常量表 `IPC` + `WindowCommand` 联合类型 + `AiBarEventMap`；三层唯一契约源 |

### 渲染核心 renderer（6）

| # | 路径 | 职责 |
|---|---|---|
| 9 | `src/renderer/main.tsx` | React 根：读 `role` → 挂载对应窗口根组件；错误边界 |
| 10 | `src/renderer/styles.css` | 设计 token（§5.1 明暗双色板 + accent 琥珀/墨蓝 + 球造型 A/B/C 三套）+ `@tailwind` 指令 + 基础排版（Segoe UI 栈、行高 1.6、tabular-nums）+ keyframes（呼吸 4s / spin / pulse / morph） |
| 11 | `src/renderer/stores/settings-store.ts` | 设置镜像 store：启动拉取、`set` 乐观更新 + 写回、订阅广播；负责把 `theme/accent/ballStyle` 写到 `documentElement.dataset`；监听系统明暗（`matchMedia`） |
| 12 | `src/renderer/stores/session-store.ts` | 会话 / 消息镜像 store：列表、活跃会话、流式累积状态（`streamingContent`）、待发送附件与引用卡（composer 暂存，D20） |
| 13 | `src/renderer/ai/prompts.ts` | P0–P6 提示词成稿常量（逐字取自《AiBAR-AI-Prompt-Design.md》）+ P3 模板函数 + `buildSystemPrompt()` 组装器 |
| 14 | `src/renderer/ai/engine.ts` | P1 确定性路由器（正则优先级规则）+ `MockEngine`（分片定时器流式 + 场景化罐装回复 + 验收用例启发式）+ `ApiEngine`（OpenAI 兼容 chat completions、`stream:true`、SSE 解析、AbortController）+ `AiEngine` 接口与工厂 |

### 渲染组件 renderer/components（13）

| # | 路径 | 职责 |
|---|---|---|
| 15 | `src/renderer/components/Icons.tsx` | 设计规范 5.5 全套图标（截图/新建/最近/设置/发送/停止/附件/复制/重生成/引用/搜索/置顶/删除/撤销/展开/关闭），1.5px 线性圆角 SVG |
| 16 | `src/renderer/components/Ball.tsx` | S1/S1b 球窗根：五态（静息/悬停/任务中/错误/拖放目标）+ 2×2 悬停技能浮层 + 右键文字菜单 + 造型 A/B/C + 进度环 + 拖放目标虚线环 + 停靠 morph crossfade + 细线呼吸 |
| 17 | `src/renderer/components/MinibarWindow.tsx` | S2 迷你条根：360×44 胶囊（最高 88）+ 模式点 + 输入 + 发送/停止 + 划词引用摘要条 + 内联回答（≤240px 滚动）+ Esc/失焦收回 |
| 18 | `src/renderer/components/LiveWindow.tsx` | S3 实况窗根：顶栏（模式徽标下拉/标题/新建/历史/置顶/设置/关闭）+ 消息区 + 空状态 + 首次引导 3 步（E8）+ 错误条 + 流式状态行 |
| 19 | `src/renderer/components/Composer.tsx` | 输入坞：附件区（截图卡/文件卡 chips）、输入框（48~120 自适应）、截图/附件按钮、场景提示、发送；引用卡 chips（总结/翻译/解释/追问，D20 不自动发送）；`@` 会话唤起（E2） |
| 20 | `src/renderer/components/MessageList.tsx` | 消息流：用户气泡 + AI 消息（20px 头像）+ 引用卡 / 截图卡渲染 + 完成态操作行（复制/重新生成/引用片段追问，E5）+ 内置错误条 + 流式光标 |
| 21 | `src/renderer/components/Markdown.tsx` | 轻量 Markdown 渲染：加粗 / 列表 / 行内代码 / 代码块（语言标注 + 复制按钮，F4）；不引第三方库 |
| 22 | `src/renderer/components/HistoryDrawer.tsx` | F5 历史抽屉：240px 左滑入 + 搜索（标题+全文）+ 新建 + 分组（置顶/今天/昨天/更早）+ 置顶 / 删除（hover）+ 删除撤销 Toast 5s（D15）+ 重命名 |
| 23 | `src/renderer/components/ScreenshotOverlay.tsx` | M3 框选蒙层根：十字光标 + 拖拽框选（1px 琥珀边 + 8% 琥珀底 + 实时尺寸）+ 工具条［整屏］［取消］［提问］+ Esc 取消 + <8px 误触取消 |
| 24 | `src/renderer/components/SelectionBubble.tsx` | M2 划词气泡根：ai 圆点 + ［解释］［翻译］［总结］［追问］；不抢焦点；自动避让边缘 |
| 25 | `src/renderer/components/SettingsWindow.tsx` | M7 设置中心：五组（通用/快捷键/模型与 API/外观/关于）+ 模型测试连接 + 隐私明示（E10）+ 退出清空开关 |

**文件数核算**：6 + 1 + 1 + 6 + 13 = **25 个源文件**；另配置文件 10 个。满足 ≤25 约束。

---

## 3. 数据模型

### 3.1 TypeScript 接口定义（`src/shared/types.ts`）

```typescript
// ============ 枚举与字面量类型 ============

/** P1 路由场景（与提示词文档候选场景一一对应） */
type Scene = 'academic' | 'code' | 'office' | 'general';

/** 窗口角色：主进程按角色创建窗口，渲染层按角色挂载根组件 */
type WindowRole = 'ball' | 'minibar' | 'live' | 'overlay' | 'bubble' | 'settings';

/** 界面形态：驱动 P6 界面适配指令的选择 */
type Surface = 'minibar' | 'window' | 'bubble';

/** 附件类型：截图 / 拖入文件（E1） */
type AttachmentKind = 'screenshot' | 'image' | 'pdf' | 'document' | 'file';

type MessageRole = 'user' | 'assistant';

/** P3 快捷动作（chips 与划词气泡共用） */
type QuickAction = 'explain' | 'translate' | 'summarize' | 'polish' | 'ask';

/** AI 模式：mock = 本地模拟引擎；api = OpenAI 兼容真实接口 */
type AiMode = 'mock' | 'api';

/** 引用来源途径 */
type QuoteVia = 'drag' | 'selection' | 'session';

/** 停靠边 */
type Edge = 'top' | 'bottom' | 'left' | 'right';

// ============ 核心数据结构 ============

/** 附件：截图或拖入文件的持久化记录（二进制在 userData/aibar-files/） */
interface Attachment {
  id: string;                 // crypto.randomUUID()
  kind: AttachmentKind;
  name: string;               // 显示名，如「截图_20261017_153012.png」
  path: string;               // userData 下绝对路径
  size: number;               // 字节数
  width?: number;             // 截图/图片有
  height?: number;
  sourceApp?: string;         // 文件拖入时的来源应用（可得时）
  createdAt: number;          // epoch ms
}

/** 引用卡快照：随消息持久化，保证历史回看时卡片不丢失 */
interface QuoteRef {
  text: string;               // 原文，超长截断至 2000 字
  sourceApp: string;          // 来源应用名，未知为「未知应用」
  scene: Scene;               // 路由识别场景（引用卡小徽标用）
  via: QuoteVia;              // 拖拽 / 划词 / @会话引用
}

/** 消息：会话最小单元；streaming 期间 content 为增量累积值 */
interface Message {
  id: string;
  role: MessageRole;
  content: string;            // Markdown 纯文本
  streaming?: boolean;        // true = 流式进行中（UI 显示光标 + 停止键）
  error?: string;             // 失败时的人类可读原因（中文）
  quote?: QuoteRef;           // 引用卡快照（用户消息可带）
  attachments?: string[];     // Attachment.id 列表（截图常驻会话上下文，D13）
  scene?: Scene;              // 该轮路由结果（用户消息，徽标与 P2 选择依据）
  action?: QuickAction;       // 走了哪个 P3 模板（空 = 自由输入）
  createdAt: number;
}

/** 会话：实况窗的对话载体 */
interface Session {
  id: string;
  title: string;              // 自动 = 首问前 12 字；可手动改（D15）
  pinned: boolean;            // 置顶（分组最前）
  lockedScene: Scene | null;  // 手动锁定模式，仅当前会话有效（D17）
  messages: Message[];
  createdAt: number;
  updatedAt: number;          // 最后一条消息时间（分组依据）
}

/** 会话摘要：历史抽屉列表用，避免全量消息加载 */
interface SessionSummary {
  id: string;
  title: string;
  pinned: boolean;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

/** 设置：五组映射（D16）。默认值即设计文档决策。 */
interface Settings {
  // —— 通用组 ——
  autoStart: boolean;           // 开机自启，默认 true（D18）
  closeToTray: boolean;         // 关闭窗口最小化到托盘，默认 true（E3）
  clearHistoryOnQuit: boolean;  // 退出清空历史，默认 false（D16）
  selectionWatch: boolean;      // 划词监听开关，默认 true（D14 冲突退路）
  dockToLine: boolean;          // 停靠后变细线，默认 true（D8/F6）
  dockAutoHide: boolean;        // 停靠自动隐藏，默认 false（E4 留开关不默认开）
  // —— 快捷键组（v1 只读展示，D18 已锁 Alt 系）——
  shortcuts: {
    live: string;               // 'Alt+Space'
    screenshot: string;         // 'Alt+S'
    quickAsk: string;           // 'Alt+Q'
  };
  // —— 模型与 API 组 ——
  aiMode: AiMode;               // 默认 'mock'
  baseUrl: string;              // 如 https://api.openai.com/v1
  apiKey: string;               // 本地明文存储（userData，README 明示）
  model: string;                // 如 gpt-4o-mini
  temperature: number;          // 对话温度，默认 0.7（P1 路由建议 0.1 由引擎内部固定）
  translateTargetLang: string;  // P3 {target_lang}，默认「英文」
  polishStyle: string;          // P3 {style}，默认「简洁专业」
  // —— 外观组 ——
  theme: 'light' | 'dark' | 'system';          // 默认 'system'（D2/E9）
  accent: 'amber' | 'ink';                     // 默认 'amber'（D19 定稿前默认琥珀金）
  ballStyle: 'halo' | 'porcelain' | 'squircle';// 默认 'halo'（D21 曜石光环）
  // —— 关于组（只读常量，运行时填充）——
  version: string;              // app.getVersion()
}

/** 应用级持久状态：主进程持有，跨窗口共享 */
interface AppState {
  activeSessionId: string | null;
  onboarded: boolean;                    // E8 首次引导完成标记
  ballPositions: Record<string, BallPlacement>; // displayId → 球位置（E7 每屏记忆）
  liveBounds: Record<string, Rect>;      // displayId → S3 尺寸位置记忆
}

/** 球的位置记录；edge 存在表示处于停靠态 */
interface BallPlacement {
  x: number;                  // 自由态 = 窗口左上角（屏坐标）
  y: number;
  edge?: Edge;                // 停靠边（S1b）
}

/** 通用矩形（屏坐标） */
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ============ AI 相关 ============

/** P1 路由结果 */
interface RouteResult {
  scene: Scene;
  confidence: number;         // 0.0–1.0；≥0.6 徽标亮起（D17）
  reason: string;             // ≤20 字中文
}

/** 引擎统一请求 */
interface ChatRequest {
  surface: Surface;           // P6 适配
  scene: Scene;               // P2 模块选择（锁定态时用锁定值）
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  signal?: AbortSignal;       // 停止按钮
}

/** 引擎统一错误 */
class AiError extends Error {
  constructor(public code: 'network' | 'auth' | 'abort' | 'unknown', message: string) {
    super(message);
  }
}
```

### 3.2 类图（数据模型 + 服务）

```mermaid
classDiagram
    direction LR
    class Attachment {
        +string id
        +AttachmentKind kind
        +string name
        +string path
        +number size
        +number width
        +number height
        +string sourceApp
        +number createdAt
    }
    class QuoteRef {
        +string text
        +string sourceApp
        +Scene scene
        +QuoteVia via
    }
    class Message {
        +string id
        +MessageRole role
        +string content
        +boolean streaming
        +string error
        +QuoteRef quote
        +string[] attachments
        +Scene scene
        +QuickAction action
        +number createdAt
    }
    class Session {
        +string id
        +string title
        +boolean pinned
        +Scene lockedScene
        +Message[] messages
        +number createdAt
        +number updatedAt
    }
    class SessionSummary {
        +string id
        +string title
        +boolean pinned
        +number messageCount
        +number createdAt
        +number updatedAt
    }
    class Settings {
        +boolean autoStart
        +boolean closeToTray
        +boolean clearHistoryOnQuit
        +boolean selectionWatch
        +boolean dockToLine
        +boolean dockAutoHide
        +Shortcuts shortcuts
        +AiMode aiMode
        +string baseUrl
        +string apiKey
        +string model
        +number temperature
        +string translateTargetLang
        +string polishStyle
        +ThemeMode theme
        +Accent accent
        +BallStyle ballStyle
    }
    class AppState {
        +string activeSessionId
        +boolean onboarded
        +Record~string,BallPlacement~ ballPositions
        +Record~string,Rect~ liveBounds
    }
    class BallPlacement {
        +number x
        +number y
        +Edge edge
    }
    class RouteResult {
        +Scene scene
        +number confidence
        +string reason
    }
    class StoreService {
        +getSettings() Settings
        +setSettings(patch) Settings
        +listSessions() SessionSummary[]
        +getSession(id) Session
        +createSession(title) Session
        +renameSession(id,title) Session
        +removeSession(id) void
        +restoreSession(id) Session
        +setActiveSession(id) void
        +appendMessage(sessionId,msg) Message
        +updateMessage(sessionId,msgId,patch) void
        +saveAttachment(name,size,bytes) Attachment
        +readFileDataUrl(path) string
        +exportSessionMd(id) string
        +getAppState() AppState
        +patchAppState(patch) void
    }
    class WindowManager {
        +create(role) BrowserWindow
        +showBall() void
        +dockBall(edge,placement) void
        +undockBall() void
        +showMinibar(near) void
        +hideMinibar() void
        +showLive() void
        +closeLive() void
        +showSettings() void
        +startScreenshot() void
        +cancelScreenshot() void
        +finishScreenshot(displayId,rect) Attachment
        +showBubble(text,x,y) void
        +hideBubble() void
        +broadcast(channel,payload) void
        +getForegroundApp() string
    }
    class SelectionWatcher {
        +start() void
        +stop() void
        -onClipboardChange() void
    }
    class ScreenshotService {
        +capture(displayId,rect) Attachment
    }
    class IpcRouter {
        +register(ipcMain) void
    }
    class AiEngine {
        <<interface>>
        +chat(req, onChunk, signal) Promise~string~
    }
    class PromptBuilder {
        +buildSystemPrompt(opts) string
    }
    class Router {
        +route(text, hasScreenshot) RouteResult
    }
    class MockEngine {
        +chat(req, onChunk, signal) Promise~string~
    }
    class ApiEngine {
        +chat(req, onChunk, signal) Promise~string~
    }
    class useSettingsStore
    class useSessionStore

    Session "1" *-- "*" Message
    Message o-- Attachment
    Message o-- QuoteRef
    AppState o-- BallPlacement
    StoreService ..> Session
    StoreService ..> Settings
    StoreService ..> AppState
    IpcRouter --> StoreService
    IpcRouter --> WindowManager
    IpcRouter --> SelectionWatcher
    IpcRouter --> ScreenshotService
    WindowManager --> StoreService
    PromptBuilder ..> Router
    MockEngine ..|> AiEngine
    ApiEngine ..|> AiEngine
    MockEngine ..> PromptBuilder
    ApiEngine ..> PromptBuilder
    useSessionStore --> AiEngine
    useSettingsStore ..> StoreService
    useSessionStore ..> StoreService
```

---

## 4. 三态状态机

### 4.1 状态机图

```mermaid
stateDiagram-v2
    direction LR
    state "S1 球态（72×72 窗 / ⌀56 球）" as S1 {
        s1_idle: 静息 · 呼吸柔光 4s
        s1_hover: 悬停 · scale1.06 + 2×2 技能
        s1_drag: 拖放目标 · 72px 虚线环 + ↓
        s1_busy: 任务中 · 1.5px 琥珀进度环
        s1_err: 错误/离线 · 灰彗点 + ! 徽标
        [*] --> s1_idle
        s1_idle --> s1_hover: mouseenter
        s1_hover --> s1_idle: mouseleave
        s1_idle --> s1_drag: dragenter 文字/文件
        s1_drag --> s1_idle: dragleave / 释放落空（无动作）
        s1_idle --> s1_busy: 任务开始广播
        s1_hover --> s1_busy: 任务开始广播
        s1_busy --> s1_idle: 完成（彗点一闪 + 轻弹 240ms）
        s1_idle --> s1_err: 请求失败
        s1_err --> s1_idle: 重试成功 / 关闭提示
    }
    state "S1b 停靠细线（120×4 + 12px 热区）" as S1b {
        s1b_idle: 驻留 · 琥珀 55%
        s1b_breath: 呼吸 · 任务中/新消息 4s
        s1b_slide: 滑出中 · 180ms
        [*] --> s1b_idle
        s1b_idle --> s1b_breath: 任务开始 / 新消息
        s1b_breath --> s1b_idle: 恢复静息
        s1b_idle --> s1b_slide: 鼠标靠近热区
        s1b_slide --> [*]: 展开为球（S1）
    }
    state "S2 迷你条（360×44 / 最高 88）" as S2 {
        s2_hidden: 隐藏
        s2_input: 输入 · 就近出现自动避让
        s2_stream: 流式中 · 状态行 + 停止键
        [*] --> s2_hidden
        s2_hidden --> s2_input: 单击球 / 划词动作 / Alt+Q
        s2_input --> s2_stream: 发送
        s2_stream --> s2_input: 完成 / 停止
        s2_input --> s2_hidden: Esc / 失焦（120ms 淡出）
    }
    state "S3 完整实况窗（420×640 可调）" as S3 {
        s3_hidden: 隐藏（不销毁，状态保留）
        s3_guide: 首次引导 · 3 步 + 快捷键卡（E8）
        s3_empty: 空态 · ⌀40 球 + 3 chips
        s3_chat: 对话中
        s3_stream: 流式中 · 光标闪烁 + 状态行
        s3_drawer: 历史抽屉 · 240px 左滑入
        [*] --> s3_hidden
        s3_hidden --> s3_guide: 首次启动
        s3_guide --> s3_empty: 完成引导
        s3_hidden --> s3_empty: 双击球 / Alt+Space / 拖入 / 截图确认
        s3_empty --> s3_chat: 发送首条
        s3_chat --> s3_drawer: 顶栏历史按钮
        s3_drawer --> s3_chat: 关闭抽屉 / 选中会话
        s3_chat --> s3_stream: 发送
        s3_stream --> s3_chat: 完成 / 停止
        s3_stream --> s3_chat: 错误（错误条 + 重试，M8）
    }
    S1 --> S2: 单击球（180ms origin scale 0.96→1）
    S1 --> S3: 双击球 / Alt+Space / 拖入（240ms origin scale 0.9→1）
    S1 --> S1b: 拖至边缘 24px 松开（spring 160–240ms overshoot + morph 180ms）
    S1b --> S1: hover 滑出 / 拖出（180ms）
    S1b --> S2: 单击细线
    S1b --> S3: 双击细线
    S2 --> S3: 展开按钮 / 拖入内容升级
    S2 --> S1: Esc / 失焦
    S3 --> S1: 关闭（会话保留，球回静息）
```

### 4.2 转换明细表（触发条件 / 目标态 / 动画规格）

| # | 源态 | 触发条件 | 目标态 | 动画规格（依设计规范 5.4） |
|---|---|---|---|---|
| T1 | S1 静息 | 单击球 | S2 输入 | 180ms fade + scale 0.96→1，origin 球心；就近出现 + 自动避让工作区边缘（D10） |
| T2 | S1 静息 | 双击球 / Alt+Space / 托盘「打开实况窗」 | S3 | 240ms origin scale 0.9→1；默认置顶（设置可关，D11） |
| T3 | S1 任意 | dragenter 文字/文件 | S1 拖放目标 | 56→72px 虚线圆环 + ↓ 图标 + tooltip「松开提问」（F1-1）；细线态先滑出变球再接住 |
| T4 | S1 拖放目标 | drop 在球上（text/plain） | S3（引用卡就绪） | 回弹 scale 1→1.08→1（300ms）→ S3 + 引用卡 + chips，**不自动发送**（D20） |
| T5 | S1 拖放目标 | drop 文件（PDF/图片/Word） | S3（附件卡就绪） | 同 T4 回弹；附件落盘后 chips 呈现（E1） |
| T6 | S1 拖放目标 | dragleave / 释放落空 | S1 静息 | 120ms 淡回，无任何动作（F1 边界） |
| T7 | S1 自由态 | 拖至距边缘 24px 内松开 | S1b 停靠线 | 磁吸预览（边缘细线轮廓高亮 + 拖动阻尼）→ spring 160–240ms overshoot 吸附 → morph 180ms（⌀56 球 → 120×4 圆角线，琥珀 55%）；四边均可，细线方向随边（F6/D8） |
| T8 | S1b | 鼠标靠近热区（12px） | S1（滑出） | 180ms 滑出展开 + 球淡入 + tooltip「拖回桌面可恢复球态」 |
| T9 | S1b | 从细线拖出 | S1 自由态 | 松手即脱离，位置记入当前屏（F6-5） |
| T10 | S1b | 单击 / 双击 | S2 / S3 | 同 T1 / T2 动画 |
| T11 | S1/S1b | 任务开始（流式进行中） | 任务中态 | 球外圈 1.5px 琥珀进度环（不确定进度时轨道脉冲）；S2 状态行「● 正在解读…」+ 停止键；S3 状态行「正在思考…」+ 停止按钮；细线呼吸 4s |
| T12 | 任务中 | 完成 | 静息 | 彗点一闪 + 球轻弹（240ms）；S3 操作行显示 |
| T13 | S1/S1b/S2/S3 | API/网络错误 | 错误态 | 球彗点变灰 + "!" 徽标 + tooltip 原因；S3 消息区内置中性灰错误条 +「出错了 · 重试」，**不弹系统级对话框**（M8/4.3） |
| T14 | S2 | Esc / 失焦 | S1 | 120ms 淡出收回 |
| T15 | S2 | 输入超长 / 回答展开 | S2 加高 | 高度自适应 44→88px 保持胶囊圆角；回答内联区最高 240px 可滚动（D10） |
| T16 | S2 | 拖入文字/截图到条上 / 展开按钮 | S3 | 升级展开（D10） |
| T17 | S3 | 顶栏关闭 / Esc | S1 | 窗口隐藏不销毁，会话状态保留 |
| T18 | S3 | 历史按钮 | S3 + 抽屉 | 240px 抽屉从左滑入（覆盖式） |
| T19 | 任意 | 系统关闭动画（`prefers-reduced-motion` 或设置开关） | 任意 | 全部降级为 120ms 淡入（5.4） |

**任务进行中 / 错误 / 离线的跨窗传播**：渲染层（S2/S3）在流式开始 / 结束 / 失败时调用 `window:command set-ball-status {state}`，主进程广播 `aibar:ball:status` 给球窗；消息追加时主进程广播 `aibar:ball:status {state:'pulse'}` 使停靠细线呼吸一次。mock 引擎不产生离线；离线 = API 模式网络不可达，走 T13。

---

## 5. IPC 契约

### 5.1 命名规范

- invoke（渲染→主，请求-响应）：`aibar:<域>:<动作>`，如 `aibar:settings:set`
- send（主→渲染，事件推送）：`aibar:<域>:<事件>`，如 `aibar:shot:ready`
- 所有 channel 常量集中在 `src/shared/types.ts` 的 `IPC` 对象，三层共用同一字符串来源，禁止散落字面量。

### 5.2 契约表

**渲染进程 → 主进程（`ipcMain.handle`，19 路）**

| Channel | 方向 | 载荷 | 返回值 | 说明 |
|---|---|---|---|---|
| `aibar:settings:get` | R→M | — | `Settings` | 启动时拉取 |
| `aibar:settings:set` | R→M | `Partial<Settings>` | `Settings` | 持久化 + 广播 `aibar:settings:changed`；apiKey 不打印日志 |
| `aibar:sessions:list` | R→M | — | `SessionSummary[]` | 按 `updatedAt` 倒序 |
| `aibar:session:get` | R→M | `id: string` | `Session \| null` | 含全量消息 |
| `aibar:session:create` | R→M | `title?: string` | `Session` | 同时设为活跃会话 |
| `aibar:session:rename` | R→M | `id, title` | `Session` | D15 手动改名 |
| `aibar:session:remove` | R→M | `id: string` | `void` | 软删（内存墓碑保留快照） |
| `aibar:session:restore` | R→M | `id: string` | `Session` | 撤销 Toast 5s 内有效 |
| `aibar:session:set-active` | R→M | `id: string` | `void` | 持久化到 app-state |
| `aibar:session:export` | R→M | `id: string` | `string \| null` | 主进程 save dialog → 写 md（E5） |
| `aibar:message:append` | R→M | `sessionId, Message` | `Message` | 主进程补 `id/createdAt`；广播 `aibar:sessions:changed` + `aibar:ball:status pulse` |
| `aibar:message:update` | R→M | `sessionId, messageId, patch` | `void` | 流式完成后落盘最终内容 / 错误态 |
| `aibar:attachment:save` | R→M | `name, size, bytes: ArrayBuffer` | `Attachment` | 拖入文件：FileReader 读字节 → 主进程写 `userData/aibar-files/`（E1）；>50MB 抛错 |
| `aibar:attachment:data-url` | R→M | `path: string` | `string` | API 模式插图用（image_url data URL） |
| `aibar:capture:screenshot` | R→M | `displayId: number, rect: Rect \| null` | `Attachment` | `rect=null` 为整屏（D5）；受保护区域抛错（F2 边界） |
| `aibar:app:foreground-app` | R→M | — | `string` | PowerShell 前台窗口名，3s 缓存，失败「未知应用」 |
| `aibar:app:quit` | R→M | — | `void` | 走 E3 询问（托盘/退出菜单） |
| `aibar:app:minimize-to-tray` | R→M | — | `void` | 隐藏全部窗口留托盘 |
| `aibar:window:command` | R→M | `WindowCommand` | `void` | 窗口操作总通道（联合类型见 5.4） |

**主进程 → 渲染进程（`webContents.send`，12 路事件）**

| Channel | 目标窗 | 载荷 | 说明 |
|---|---|---|---|
| `aibar:settings:changed` | 全部 | `Settings` | 任一窗口改设置后广播 |
| `aibar:sessions:changed` | 全部 | `SessionSummary[]` | 会话增删改后广播 |
| `aibar:shot:ready` | live | `Attachment` | 截图完成，送入输入坞附件区（F2-4） |
| `aibar:composer:quote` | live | `QuoteRef` | 拖入/划词追问，引用卡就绪（D20） |
| `aibar:minibar:ask` | minibar | `{action: QuickAction, text: string, quote: QuoteRef}` | 划词气泡动作分发（F3-2） |
| `aibar:bubble:show` | bubble | `{text, x, y}` | 划词触发，位置已 clamp 工作区 |
| `aibar:bubble:hide` | bubble | — | 选区变化 / 点击他处 |
| `aibar:overlay:begin` | overlay（每屏） | `{displayId, bounds: Rect}` | 进入框选态 |
| `aibar:overlay:end` | overlay（每屏） | — | 取消或完成，关闭蒙层 |
| `aibar:ball:status` | ball | `{state: 'idle'\|'busy'\|'error'\|'pulse', message?}` | 球态机驱动（T11–T13） |
| `aibar:dock:changed` | ball | `{edge: Edge \| null}` | 停靠/脱离信号，驱动 morph crossfade |
| `aibar:window:focus-composer` | live | — | 快捷键唤起时聚焦输入框 |

### 5.3 contextBridge API 签名（`src/preload/preload.ts`）

```typescript
// 渲染层唯一入口：window.aibar（contextIsolation 下安全暴露）
interface AiBarApi {
  /** 当前窗口角色（来自 location.search ?role=），同步常量 */
  readonly role: WindowRole;

  readonly settings: {
    get(): Promise<Settings>;
    set(patch: Partial<Settings>): Promise<Settings>;
    onChange(cb: (s: Settings) => void): () => void;   // 返回退订函数
  };

  readonly sessions: {
    list(): Promise<SessionSummary[]>;
    get(id: string): Promise<Session | null>;
    create(title?: string): Promise<Session>;
    rename(id: string, title: string): Promise<Session>;
    remove(id: string): Promise<void>;
    restore(id: string): Promise<Session>;
    setActive(id: string): Promise<void>;
    exportMd(id: string): Promise<string | null>;
    onChange(cb: (list: SessionSummary[]) => void): () => void;
  };

  readonly messages: {
    append(sessionId: string, message: Omit<Message, 'id' | 'createdAt'>): Promise<Message>;
    update(sessionId: string, messageId: string, patch: Partial<Message>): Promise<void>;
  };

  readonly attachments: {
    saveFile(name: string, size: number, bytes: ArrayBuffer): Promise<Attachment>;
    dataUrl(path: string): Promise<string>;
  };

  readonly capture: {
    screenshot(displayId: number, rect: Rect | null): Promise<Attachment>;
  };

  readonly app: {
    foregroundApp(): Promise<string>;
    quit(): void;
    minimizeToTray(): void;
  };

  readonly window: {
    command(cmd: WindowCommand): Promise<void>;
    /** 订阅主进程事件（白名单内的 12 路，见 AiBarEventMap） */
    on<K extends keyof AiBarEventMap>(channel: K, cb: (payload: AiBarEventMap[K]) => void): () => void;
  };
}
```

### 5.4 WindowCommand 联合类型

```typescript
type WindowCommand =
  | { cmd: 'show-live' }
  | { cmd: 'close-live' }
  | { cmd: 'toggle-always-on-top' }                       // D11 置顶开关
  | { cmd: 'open-live-with-quote'; quote: QuoteRef }      // F1 拖入 / F3 追问（T-ASK）
  | { cmd: 'show-minibar'; near?: { x: number; y: number } }
  | { cmd: 'hide-minibar' }
  | { cmd: 'expand-minibar' }                             // S2 → S3 升级
  | { cmd: 'show-settings' }
  | { cmd: 'close-settings' }
  | { cmd: 'start-screenshot' }                           // Alt+S / 球技能 / 输入坞按钮
  | { cmd: 'cancel-screenshot' }
  | { cmd: 'new-session' }
  | { cmd: 'quick-ask'; action: QuickAction; text: string; quote: QuoteRef } // 划词 → S2（F3-2）
  | { cmd: 'dock-ball'; edge: Edge; placement: BallPlacement }
  | { cmd: 'undock-ball'; placement: BallPlacement }
  | { cmd: 'ball-moved'; placement: BallPlacement }
  | { cmd: 'set-ball-status'; state: 'idle' | 'busy' | 'error'; message?: string }
  | { cmd: 'quit' }
  | { cmd: 'minimize-to-tray' };
```

---

## 6. 主流程时序

### 6.1 F1 拖拽文字提问

```mermaid
sequenceDiagram
    participant U as 用户
    participant B as 球窗 Ball.tsx
    participant M as 主进程 ipc/windows
    participant S as StoreService
    participant L as 实况窗 LiveWindow/Composer
    participant E as AI 引擎 engine.ts
    U->>B: Word 中选中文字，拖向球
    B->>M: app.foregroundApp()
    M-->>B: "Microsoft Word"（PowerShell 缓存 3s）
    B->>B: 拖放态：56→72 虚线环 + ↓ +「松开提问」（T3）
    Note over B: 若球为 S1b 细线，主进程先滑出变球再接住（T8）
    U->>B: 松开（dataTransfer text/plain）
    B->>B: 回弹 scale 1→1.08→1（300ms）
    B->>M: window:command open-live-with-quote {text, sourceApp}
    M->>S: 确保活跃会话（无则 createSession）
    M->>L: show-live + aibar:composer:quote {QuoteRef}
    L->>L: 引用卡就绪 + chips，输入框聚焦（D20 不自动发送）
    U->>L: 点「总结」chip
    L->>E: Router.route(text) → {academic, 0.93}（P1）
    L->>L: 套用 T-SUMMARIZE 模板（P3）
    L->>M: messages.append(user 消息含 quote/scene)
    M->>S: 写 sessions.json + 广播
    L->>M: window:command set-ball-status busy
    M-->>B: aibar:ball:status busy → 进度环
    L->>E: chat(P0 + P2-academic + P5 + P6-window)
    E-->>L: 流式 chunk（16–40ms/片，2–6 字）
    L->>M: messages.update(assistant 最终态)
    L->>M: window:command set-ball-status idle
    M-->>B: idle → 彗点一闪 + 球轻弹（240ms）
    L->>L: 操作行显示：复制/重新生成/引用追问（E5）
```

### 6.2 F2 截图提问

```mermaid
sequenceDiagram
    participant U as 用户
    participant M as 主进程 main/windows
    participant O as 蒙层 ScreenshotOverlay.tsx
    participant D as ScreenshotService + desktopCapturer
    participant L as Composer（实况窗）
    participant E as AI 引擎 engine.ts
    U->>M: Alt+S（或球悬停技能 / 输入坞截图钮）
    M->>M: 遍历 screen.getAllDisplays()
    M->>O: 每屏建全屏透明蒙层 + aibar:overlay:begin {displayId, bounds}
    O->>O: 十字光标；按下拖拽框选
    O->>O: 选区 1px 琥珀边 + 8% 琥珀底 +「1240 × 320」实时尺寸
    alt 点「整屏」
        O->>D: capture(displayId, null)
    else 点「提问」
        Note over O: 框选 <8px 视为误触取消（F2 边界）
        O->>D: capture(displayId, rect)
    else Esc /「取消」
        O->>M: window:command cancel-screenshot
    end
    D->>D: getSources + NativeImage.crop(rect × scaleFactor)
    D->>D: 纯色启发式检测 → 受保护区域抛错（提示「该区域受保护，无法截取」）
    D->>D: 存 userData/aibar-files/<uuid>.png
    D-->>O: Attachment
    M->>O: aibar:overlay:end（关闭全部蒙层）
    M->>L: aibar:shot:ready {attachment}
    L->>L: 附件区截图卡 + 聚焦输入框<br/>placeholder「关于这张截图问点什么…（回车可直接解读）」
    U->>L: 空内容回车
    L->>E: T-SCREEN-DESC（P4 默认解读，无模板包装）
    E-->>L: 描述关键信息 + 推测意图 + ≤3 建议操作（流式）
    U->>L: 「图中的公式什么意思」
    Note over L: 截图常驻会话上下文，指代规则见 P0 多轮规则（D13）
    E-->>L: 直接引用图中细节回答
```

### 6.3 F3 划词快捷气泡

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as SelectionWatcher（主进程）
    participant B as 气泡 SelectionBubble.tsx
    participant M as 主进程
    participant MB as 迷你条 MinibarWindow.tsx
    participant E as AI 引擎 engine.ts
    participant S as StoreService
    U->>U: 任意应用选中文字（去空白 ≥4 字符）
    W->>W: 剪贴板轮询（500ms）检测变化
    W->>W: 300ms 去抖（内容稳定）
    W->>W: screen.getCursorScreenPoint() 定位
    W->>B: aibar:bubble:show {text, x, y}
    B->>B: 选区右上方弹出，clamp 工作区；focusable:false 不抢焦点
    alt 点「解释 / 翻译 / 总结」
        U->>B: 点「解释」
        B->>M: window:command quick-ask {action:'explain', text, quote}
        M->>S: 确保活跃会话
        M->>MB: show-minibar near 选区 + aibar:minibar:ask
        MB->>MB: 引用摘要条滑出（28px）+ 套用 T-EXPLAIN（P3）
        MB->>E: chat(surface='minibar' → P6：首行结论、≤3 行)
        E-->>MB: 流式 chunk（内联区 ≤240px 滚动）
        MB->>S: messages.append(user + assistant) 完成态提交
        M-->>B: aibar:ball:status busy/idle（球进度环）
    else 点「追问」
        U->>B: 点「追问」
        B->>M: window:command open-live-with-quote
        Note over M: T-ASK 不套模板：S3 引用卡就绪等自由输入
    end
    U->>U: Esc / 点击他处 / 重新选中
    W->>B: aibar:bubble:hide
```

### 6.4 F6 停靠与恢复

```mermaid
sequenceDiagram
    participant U as 用户
    participant B as 球窗 Ball.tsx
    participant M as WindowManager（主进程）
    participant S as StoreService
    U->>B: 拖动球（-webkit-app-region: drag）
    B->>M: window:command ball-moved {placement}（松手时上报）
    U->>B: 拖至距屏幕边缘 24px 内松开
    M->>M: 磁吸预览：对应边缘细线轮廓高亮 + 拖动阻尼
    M->>M: animateBounds：spring 160–240ms overshoot 贴边
    M->>B: aibar:dock:changed {edge}
    B->>B: crossfade 球→细线，morph 180ms（120×4 圆角，琥珀 55%）
    M->>S: app-state.json 记 ballPositions[displayId]（E7 每屏独立记忆）
    U->>B: 鼠标靠近细线（12px 透明热区）
    M->>M: animateBounds 展开为 72×72（180ms 滑出）
    M->>B: aibar:dock:changed {edge: null}
    B->>B: 细线→球淡入 + tooltip「拖回桌面可恢复球态」
    alt 从细线拖出
        U->>B: 拖出 >24px 松手
        B->>M: window:command undock-ball
        M->>M: 恢复自由球态，位置记入当前屏
    else 双击细线
        U->>B: 双击
        M->>M: 直接开 S3（T10）
    end
    Note over B: 任务进行中/新消息时细线琥珀呼吸 4s（aibar:ball:status）
```

---

## 7. 任务列表（按实现顺序）

### T01 · 项目基础设施与共享契约 — P0 — 无依赖

- **目标文件**：`package.json`、`vite.config.ts`、`tailwind.config.ts`、`postcss.config.js`、`tsconfig.json`、`tsconfig.electron.json`、`electron-builder.yml`、`index.html`、`scripts/dev.mjs`、`src/shared/types.ts`、`src/main/main.ts`（骨架：起球窗）、`src/preload/preload.ts`（骨架：暴露 role）、`src/renderer/main.tsx`（骨架：role 路由）、`README.md`
- **内容**：依赖锁定安装；dev/build/package 三脚本；Vite（base './'、outDir dist/renderer）+ tsc（CJS → dist-electron）双管线；窗口角色 query 机制打通；共享类型与 IPC 常量定义。
- **验收标准**：① `npm install` 全程无 node-gyp 编译；② `npm run dev` 在光标屏出现 72×72 透明球窗（可见 ⌀56 球 + 呼吸动画），HMR 可用；③ `npm run build` 产出 `dist-electron/` 与 `dist/renderer/`，`tsc --noEmit` 零错误；④ 球窗可拖动（`-webkit-app-region`）。
- **预估行数**：~450 行（配置为主）
- **并行性**：无（一切的地基）

### T02 · 数据层与视觉基底 — P0 — 依赖 T01

- **目标文件**：`src/main/store.ts`、`src/renderer/stores/settings-store.ts`、`src/renderer/stores/session-store.ts`、`src/renderer/styles.css`、`src/renderer/components/Icons.tsx`
- **内容**：JSON 原子持久化（settings / sessions / app-state）+ 附件落盘 + 撤销墓碑；两个 Zustand store（设置镜像与主题应用、会话镜像与流式状态）；设计 token 全量 CSS（明暗 × 琥珀/墨蓝 × 球造型 A/B/C）+ Tailwind 映射；5.5 全套图标。
- **验收标准**：① 设置改动能落盘且重启生效，多窗广播一致；② 会话 CRUD + 删除 5s 内可撤销 + 标题自动生成（首问前 12 字）；③ 设置页切换 theme/accent/ballStyle 后所有窗口 token 实时切换，与原型 04 节一致；④ 图标渲染无缺项。
- **预估行数**：~800 行
- **并行性**：T03 可并行

### T03 · AI 引擎（P0–P6）— P0 — 依赖 T01

- **目标文件**：`src/renderer/ai/prompts.ts`、`src/renderer/ai/router.ts`、`src/renderer/ai/engine.ts`
- **内容**：P0–P6 提示词逐字成稿 + `buildSystemPrompt()`；P1 确定性正则路由（优先级：academic → code → office → general，截图关键词加成）；`MockEngine`（分片定时器流式 + 场景化罐装回复 + 验收用例启发式）；`ApiEngine`（OpenAI 兼容 SSE 流式 + AbortController + AiError 错误码）；引擎工厂按 `settings.aiMode` 选择。
- **验收标准**：① 提示词文档 10.2 验收用例 1–6 在 mock 模式下全部通过（路由 scene 与输出形态）；② mock 流式可中途停止且停止后内容保留；③ API 模式对 mock SSE 服务可完整流式收齐；④ 网络/鉴权失败抛 `AiError` 正确错误码。
- **预估行数**：~650 行
- **并行性**：**可与 T02、T04 并行**（仅依赖 T01 的类型契约）

### T04 · 系统交互层（窗口 / 停靠 / 划词 / 截图）— P0 — 依赖 T02

- **目标文件**：`src/main/windows.ts`、`src/main/ipc.ts`、`src/main/selection-watcher.ts`、`src/main/screenshot-service.ts`、`src/renderer/components/Ball.tsx`、`src/renderer/components/ScreenshotOverlay.tsx`、`src/renderer/components/SelectionBubble.tsx`
- **内容**：7 类窗口总管 + 停靠 spring 动画 + 每屏位置记忆；19 路 IPC + 12 路广播接线；划词监听（500ms/300ms/≥4 字符/定位/开关）；截图（框选/整屏/落盘/受保护提示）；球窗五态 + 技能浮层 + 右键菜单 + 造型三选 + 拖放目标。
- **验收标准**：① 三快捷键全部触发且冲突时有提示；② 球可停靠四边、morph 与呼吸符合 4.2 表 T7–T11、多屏位置独立记忆；③ 划词全流程（D14）可走通且关闭开关后仅剩快捷键；④ 截图框选/整屏/Esc/误触取消/落盘/蒙层多屏覆盖全部符合 F2；⑤ 拖放进入球出现虚线环，释放落空无动作。
- **预估行数**：~1500 行
- **并行性**：与 T03 并行；T05 的前置

### T05 · 对话界面层 — P0 — 依赖 T02 + T03 + T04

- **目标文件**：`src/renderer/components/MinibarWindow.tsx`、`src/renderer/components/LiveWindow.tsx`、`src/renderer/components/Composer.tsx`、`src/renderer/components/MessageList.tsx`、`src/renderer/components/Markdown.tsx`、`src/renderer/components/HistoryDrawer.tsx`、`src/renderer/components/SettingsWindow.tsx`
- **内容**：S2/S3/设置窗三个根组件 + 输入坞（附件/chips/@会话）+ 消息流（引用卡/截图卡/操作行/错误条/Markdown）+ 历史抽屉（搜索/分组/置顶/删除撤销）+ 设置五组 + 首次引导。
- **验收标准**：① F1–F5 端到端可走通（拖入→引用卡→chips→流式→操作行）；② 会话管理符合 D15（撤销 Toast 5s、分组、搜索标题+全文）；③ 设置五组全部生效（含模型切换、退出清空、外观实时切换）；④ E5 消息四操作 + E2 @会话 + E8 首次引导落地；⑤ 迷你条回答 ≤3 行且首行结论。
- **预估行数**：~2200 行
- **并行性**：必须最后（集成分界）

### 7.1 任务依赖图

```mermaid
graph LR
    T01[T01 基础设施与共享契约<br/>P0 · ~450 行]
    T02[T02 数据层与视觉基底<br/>P0 · ~800 行]
    T03[T03 AI 引擎 P0–P6<br/>P0 · ~650 行]
    T04[T04 系统交互层<br/>P0 · ~1500 行]
    T05[T05 对话界面层<br/>P0 · ~2200 行]
    T01 --> T02
    T01 --> T03
    T02 --> T04
    T02 --> T05
    T03 --> T05
    T04 --> T05
```

- **可并行项**：T03 ∥ T02、T03 ∥ T04（T03 只吃 T01 的类型契约， mock 罐装数据不依赖真实 IPC）。
- **关键路径**：T01 → T02 → T04 → T05（约 4,950 行，占全量 82%）。

---

## 8. 依赖包清单

版本已于 2026-10-17 对 npm registry 逐一核实存在；peer 兼容性已验证（`@vitejs/plugin-react@6` peer `vite ^8` ✓；`zustand@5` peer `react >=18` ✓；`electron-builder@26` 无 peer 限制）。

```jsonc
// package.json
{
  "devDependencies": {
    "electron": "^44.9.0",                 // 桌面运行时（registry 当前最新稳定线）
    "electron-builder": "^26.15.3",        // NSIS 安装包产出
    "react": "^18.3.1",                    // 锁定 React 18（团队决策）
    "react-dom": "^18.3.1",
    "zustand": "^5.0.15",                  // 状态管理（peer react>=18，兼容 18.3.1）
    "vite": "^8.3.4",                      // 渲染层构建 + dev server
    "@vitejs/plugin-react": "^6.1.2",      // React JSX + Fast Refresh（peer vite ^8）
    "typescript": "^5.9.3",                // 锁定 5.x：7.0 为 Go 编译器端口，tsc emit 生态未稳
    "tailwindcss": "^3.4.17",              // 锁定 v3 线：与 postcss/autoprefixer 经典管线一致
    "postcss": "^8.5.30",
    "autoprefixer": "^10.6.1",
    "@types/react": "^18.3.20",
    "@types/react-dom": "^18.3.5",
    "@types/node": "^22.10.2"
  }
}
```

**必要性逐一说明（锁定清单之外的包）**：

| 包 | 必要性理由 |
|---|---|
| `electron-builder` | 唯一成熟的纯 JS Windows 安装包链（NSIS + 自动升级配置位）。无原生编译，符合依赖约束。自研打包器不在考虑范围。 |
| `zustand` | 团队锁定。相对 Redux + Context：每个窗口独立 store 实例、无 Provider 嵌套、API 面约 5 个方法，与「一窗一 store」架构同构。 |
| `@types/react` / `@types/react-dom` | TS strict 模式必需；版本对齐 React 18.3。 |
| `@types/node` | 主进程用 `fs/path/app/electron` 等 Node 类型。 |

**刻意不引入的包（及替代方案）**：

| 不引入 | 替代方案 |
|---|---|
| markdown 渲染库（react-markdown 等） | `Markdown.tsx` 手写 ~150 行（加粗/列表/行内代码/代码块+复制），F4 需求面很窄 |
| UI 组件库（MUI/AntD） | 设计 token 驱动的手写组件，视觉 1:1 且无覆写成本 |
| 状态持久化库（electron-store/redux-persist） | 主进程 `store.ts` 裸 JSON 原子写 |
| 开发并发运行器（concurrently/wait-on） | `scripts/dev.mjs`（~60 行，spawn + 端口轮询） |
| electron-vite | plain vite + tsc 双管线已足够，少一层工具耦合 |

**node-gyp 校验**：上述全部为纯 JS / 预编译二进制发布物，`npm install` 无本地编译步骤，符合「禁止 node-gyp 原生模块」约束。

---

## 9. 跨文件共享约定

1. **命名规范**：React 组件文件与导出用 PascalCase（`LiveWindow.tsx`）；hooks / store / 工具函数 camelCase；类型与接口 PascalCase；IPC channel 常量集中在 `shared/types.ts` 的 `IPC` 对象（`IPC.SETTINGS_SET = 'aibar:settings:set'`），三层共用、禁止字面量散落；CSS 变量 kebab-case（`--accent-wash`）。
2. **token 使用方式**：禁止任何硬编码色值 / 字号 / 圆角 / 阴影 / 时长。Tailwind config 已把 token 映射为工具类（`bg-surface`、`text-2`、`border-hairline`、`rounded-window`、`shadow-win`、`duration-2`、`ease-out` 等）；特殊渐变（球体、蒙层）在 `styles.css` 中以 `var(--token)` 书写。明暗 / 主色 / 球造型一律通过 `documentElement.dataset`（`data-theme` / `data-accent` / `data-ball`）切换，组件不感知主题逻辑。
3. **动效纪律**：时长只允许 120 / 180 / 240 / 320ms（`--dur-1..4`），缓动只允许 `cubic-bezier(0.2,0.9,0.25,1)`（`--ease`）与 spring（仅停靠吸附，由主进程 `animateBounds` 实现）；`prefers-reduced-motion` 或设置关闭时全部降级 120ms 淡入（T19）。
4. **错误处理模式**：① 引擎错误抛 `AiError{code,message}`，UI 转消息区内置错误条 +「重试」（禁系统对话框）；② IPC invoke 失败 throw `Error(message)`，渲染层 try/catch 后转 Toast 或错误条；③ 主进程不因单路 IPC 失败崩溃，handler 内 try/catch 记录日志；④ 用户可见文案一律简体中文，含「出错了 · 重试」「该区域受保护，无法截取」等固定措辞。
5. **日志**：主进程统一 `log(scope, ...args)`（scope ∈ `main` / `ipc` / `watcher` / `shot`），输出到 console；**严禁打印 apiKey 与消息正文**；渲染层调试开关 `localStorage.AIBAR_DEBUG=1` 才输出 store 变更日志。生产包 console 保留（桌面工具排障需要），不引入日志库。
6. **注释语言**：简体中文。每个文件顶部 1–2 行职责注释；导出接口 JSDoc（含参数与边界）；复杂正则 / 启发式必须注释规则来源（对应提示词文档条目）。
7. **时间与 ID**：时间一律 epoch ms 存储、展示层格式化；ID 一律 `crypto.randomUUID()`；JSON 落盘前 `JSON.stringify` 带 2 空格缩进（便于用户查看 userData）。
8. **分层纪律**：renderer 不得 import main 任何文件；shared 只放类型与常量（无逻辑）；preload 只做白名单转发；跨层通信只能走 §5 契约。

---

## 10. 待明确事项（均已给出建议默认值，可直接开工）

| # | 事项 | 决断与理由 |
|---|---|---|
| 1 | React 18 vs 19 | **18.3.1**。团队已锁定 18；zustand@5 peer 兼容 18，无需升级。 |
| 2 | TypeScript 5 vs 7 | **5.9.3**。7.0 为 Go 编译器端口（tsgo），`tsc` 直出 CJS 的 emit 行为与工具生态未稳，主进程构建不冒险。 |
| 3 | Tailwind v3 vs v4 | **3.4.17**。主理人锁定的依赖清单含 postcss + autoprefixer（v3 经典管线）；v4 改 `@tailwindcss/vite` 单插件，会偏离锁定清单。 |
| 4 | Electron 大版本 | **^44.9.0**（registry 当前最新稳定）。依赖 API 均为长线稳定 API（BrowserWindow / globalShortcut / desktopCapturer / Tray / screen / protocol.handle / ipcMain），且 ≥25 即满足 protocol.handle、≥28 满足 sandbox 默认开启。 |
| 5 | 来源应用名 `{source_app}` | 无原生模块无法直接读前台窗口名。采用 **PowerShell `GetForegroundWindow` + 进程名查询，3s 缓存，失败回落「未知应用」**。引用卡显示「来自拖拽 · {应用名}」，未知时显示「来自拖拽 · 未知应用」。写入 README 已知边界。 |
| 6 | 「球跟随活跃窗口所在屏」 | 按主理人确认的边界执行：**光标所在屏唤起 + 各屏停靠位置独立记忆**（E7），不引入原生前台钩子。 |
| 7 | 真实 API 的 CORS | 渲染进程 fetch 直连，受目标服务 CORS 策略限制。README 已知边界写明；mock 模式为默认与验收基线。 |
| 8 | mock 对截图内容的理解 | mock 无法真正「看图」。截图场景路由与 T-SCREEN-DESC 采用**问题关键词 + 通用模板启发式**，保证验收用例 2/3 通过；真实理解在 API 模式（截图以 image_url data URL 随请求发送）。README 说明。 |
| 9 | 快捷键自定义 | v1 **只读展示**（D18 已锁 Alt 系）。设置快捷键组展示三项 + 「当前版本固定」说明，不做录制 UI。 |
| 10 | 划词监听 vs E10 隐私红线 | 剪贴板轮询**仅内存 transient**：检测到即用、不落盘、不上传、不建历史；设置页明示文案 + 可一键关闭（D14 冲突退路）。E10 禁止的「持续监听并留存」与 D14 的「划词气泡」由此调和。 |
| 11 | 大文件拖入上限 | FileReader → IPC bytes 通道，v1 上限 **50MB**，超出抛错提示「文件过大（>50MB），请改用其他方式」。README 记录。 |
| 12 | 卸载 / 更新 | electron-builder NSIS 默认配置（oneClick=false、允许改安装目录、桌面快捷方式）。不做自动更新（v1 无服务端），README 说明。 |

---

## 附录 A · 覆盖矩阵（D / F / M / E → 落点文件）

| 条目 | 落点文件 |
|---|---|
| D1 平台 | `main.ts`（Windows 分支）、`README.md` |
| D2 视觉/明暗 | `styles.css`、`SettingsWindow.tsx`、`settings-store.ts` |
| D3 三态/吸附 | `Ball.tsx`、`MinibarWindow.tsx`、`LiveWindow.tsx`、`windows.ts` |
| D4 场景自适应 | `engine.ts`（router）、`LiveWindow.tsx`（徽标） |
| D5 截图+整屏钮 | `ScreenshotOverlay.tsx`、`screenshot-service.ts` |
| D6 首版功能 | `HistoryDrawer.tsx`、`SelectionBubble.tsx`、`SettingsWindow.tsx`、`Ball.tsx` |
| D7 默认假设 | `main.ts`（Alt+Space）、`store.ts`（本地存储） |
| D8 停靠磁吸 | `Ball.tsx`、`windows.ts`（animateBounds spring）、`settings-store.ts`（dockToLine） |
| D9 球态/技能/造型 | `Ball.tsx`、`styles.css`（data-ball 三套） |
| D10 迷你条 | `MinibarWindow.tsx`、`windows.ts`（避让定位） |
| D11 实况窗/置顶 | `LiveWindow.tsx`、`windows.ts`（toggle-always-on-top） |
| D12 拖拽提问 | `Ball.tsx`（虚线环）、`Composer.tsx`/`MessageList.tsx`（引用卡）、`windows.ts`（细线滑出） |
| D13 截图提问 | `ScreenshotOverlay.tsx`、`Composer.tsx`（截图卡）、`engine.ts`（P4 多轮指代） |
| D14 划词气泡 | `selection-watcher.ts`、`SelectionBubble.tsx`、`SettingsWindow.tsx`（开关） |
| D15 会话管理 | `HistoryDrawer.tsx`（撤销 Toast/搜索/分组/置顶/改名）、`store.ts`（墓碑） |
| D16 设置中心 | `SettingsWindow.tsx`、`settings-store.ts`、`store.ts`（清空开关） |
| D17 场景徽标/锁定 | `engine.ts`（router + confidence）、`LiveWindow.tsx`（锁定态）、`session-store.ts`（lockedScene） |
| D18 快捷键/托盘/自启 | `main.ts`、`windows.ts`（setLoginItemSettings、位置恢复） |
| D19 主色双版 | `styles.css`（data-accent）、`SettingsWindow.tsx` |
| D20 拖入不自动发送 | `Composer.tsx`（chips 就绪不发送） |
| D21 球造型三选 | `Ball.tsx`、`styles.css`、`SettingsWindow.tsx` |
| F1 拖拽提问 | `Ball.tsx` → `windows.ts/ipc.ts` → `Composer.tsx` → `engine.ts`（§6.1） |
| F2 截图提问 | `ScreenshotOverlay.tsx` → `screenshot-service.ts` → `Composer.tsx` → `engine.ts`（§6.2） |
| F3 划词快捷 | `selection-watcher.ts` → `SelectionBubble.tsx` → `MinibarWindow.tsx`（§6.3） |
| F4 文本对话 | `main.ts`（Alt+Space/双击/托盘）、`LiveWindow.tsx`、`MessageList.tsx`、`Markdown.tsx` |
| F5 会话管理 | `HistoryDrawer.tsx`、`store.ts`、`session-store.ts` |
| F6 停靠多屏 | `Ball.tsx`、`windows.ts`、`store.ts`（ballPositions）（§6.4） |
| M1 常驻层 | `Ball.tsx`、`windows.ts`、`main.ts`（托盘） |
| M2 划词层 | `selection-watcher.ts`、`SelectionBubble.tsx`、`MinibarWindow.tsx` |
| M3 截图层 | `ScreenshotOverlay.tsx`、`screenshot-service.ts` |
| M4 实况窗三态 | `windows.ts`、三个窗口根组件（§4 状态机） |
| M5 会话管理 | `HistoryDrawer.tsx`、`store.ts`、`session-store.ts` |
| M6 场景引擎 | `engine.ts`（router.ts + prompts.ts P2） |
| M7 设置中心 | `SettingsWindow.tsx` |
| M8 反馈与状态 | `Ball.tsx`（五态）、`MessageList.tsx`（错误条）、`LiveWindow.tsx`（状态行）、`ipc.ts`（ball:status 广播） |
| E1 文件拖入 | `Ball.tsx`/`Composer.tsx`（drop）、`ipc.ts` + `store.ts`（attachment:save） |
| E2 @会话引用 | `Composer.tsx`（@ 浮层 + 摘要注入） |
| E3 托盘+关闭询问 | `main.ts`（Tray + dialog）、`ipc.ts`（quit 流程） |
| E4 停靠自动隐藏 | `settings-store.ts`（dockAutoHide 默认关）、`Ball.tsx`（半嵌入 28px 形态） |
| E5 消息四操作 | `MessageList.tsx`（复制/重生成/引用追问）、`ipc.ts`（session:export） |
| E6 Alt+Q 快问 | `main.ts`（快捷键）、`windows.ts`（show-minibar near 光标） |
| E7 多屏记忆 | `windows.ts`、`store.ts`（ballPositions / liveBounds per display） |
| E8 首次引导 | `LiveWindow.tsx`（3 步 + 快捷键记忆卡）、`store.ts`（onboarded） |
| E9 深色覆盖 | `settings-store.ts`、`styles.css`、`SettingsWindow.tsx` |
| E10 隐私红线 | `selection-watcher.ts`（transient）、`SettingsWindow.tsx`（明示）、`README.md` |

---

## 附录 B · 关键实现口径速查（供工程师直接对齐）

- **窗口规格**：球窗 72×72（⌀56 球 + 8px 环边距）；细线 120×4（左右边为 4×120）+ 12px 透明热区；迷你条 360×44（最高 88）；实况窗 420×640（可调 360×480 ~ 760×960）；蒙层 = 每屏 `display.bounds` 全屏透明；气泡约 220×36；设置窗 480×560。全部 frameless + transparent + skipTaskbar；S3 默认 always-on-top（设置可关）。
- **球造型 A「曜石光环」**：⌀56 深曜石径向渐变（#2E333C 32% 26% → #20232A 55% → #191C22 100%）+ 1px 亮 rim（rgba(255,255,255,.10)）+ 球心 270° 琥珀弧（r9、stroke 2.2、dasharray 42.4 14.1、rotate 115）+ 弧尾彗点（r1.9，右 9 / 下 9）。
- **截图选区视觉**：1px 琥珀边 + 8% 琥珀底（accent-wash）+ 实时尺寸标签（白字 10px、底 rgba(10,10,14,.6)）+ 工具条［整屏］［取消］［提问］。
- **模式徽标**：`自动 · {场景}`；置信度 ≥0.6 亮起，否则 `自动 · 通用`；锁定时实心底 `{场景} · 已锁定`。
- **mock 流式节奏**：2–6 字/片，16–40ms/片（带 ±30% jitter），300 字回复约 1.5s 完成；停止 = 清定时器 / AbortController。
- **P6 篇幅硬约束**：迷你条与气泡回答 ≤3 行、首行即结论；完整窗默认 ≤300 字（用户要求详细时除外）。
