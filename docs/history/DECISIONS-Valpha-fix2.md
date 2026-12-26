# DECISIONS · Valpha-fix2

> 本轮为无人值守执行（2026-11-03 23:30 → 11-04 07:00），所有岔路按默认值决策并记录在此，不以「等确认」阻塞交付。
> 每条格式：**决策 → 依据 → 代价 / 影响面**。

---

## D01 · 共享契约由 lead 独占，agent 只写各自文件

**决策**：`src/shared/types.ts`、`src/main/store.ts`、`src/main/ipc.ts`、`src/main/windows.ts`、`src/main/main.ts` 只由 lead 修改；并行 agent 只拥有各自的 UI / service / 纯函数文件。

**依据**：上一轮 8 个 agent 里有 7 个在 17–37 分钟被中断，剩下那批「写了代码但没接线」的动作为主因之一是多人同改共享文件互相踩。这一轮先由 lead 把契约（新字段 + 迁移 + 默认值）一次落地，agent 再基于稳定契约开工。

**代价**：lead 成为串行瓶颈，接线集中到最后 2 小时。

---

## D02 · 触发方式从单值迁到多选，`always` 展开成三个检测源

**决策**：新增 `activeSubjectTriggers: Partial<Record<SubjectKey, ActiveTrigger[]>>` 作为新真源，旧 `activeSubjectModes` 保留不删；`resolveSubjectTriggers()` 统一读取口（新字段优先、回落旧字段）。旧值 `'always'` 迁移为 `['ppt','seewo-whiteboard','seewo-visualizer']`，`'off'` → `[]`。

**依据**：用户明确要「PPT / 白板能同时勾」。而多选语义里没有"无条件"这个勾选项，`always` 最接近的含义就是"三种源都算"。

**代价**：老用户从「不检测也触发」变成「三种源都检测」，属**行为变化**。三个勾在设置里都可见，觉得不对可自己改回来——这比留一个看不见的隐藏语义好。

**影响面**：不删旧字段是为了「降级安装不丢配置」；迁移幂等已由 24 项单测钉住。

---

## D03 · 会话治理抽成纯函数，不在 store 里就地实现

**决策**：`pruneEmptySessions` / `capSessions` / `sessionKeyOf` 放 `src/shared/session-hygiene.ts`，store 只做调用。

**依据**：`store.ts` 顶部 `import { app, dialog } from 'electron'`，在 Node 里 require 不了。而「会话暴增」是个**统计现象**（半小时刷出几十条），靠人点半小时验证既慢又不可复现；抽成纯函数后可以用「构造 250 条会话」一次证明规则正确。

**代价**：store 多一层间接调用。

---

## D04 · 课前预授权与写入授权是两道独立的门

**决策**：`preclassConsent`（本节课是否允许**尝试**改写）与逐次写入确认（`lesson-consent` 一次性令牌 + 结构化 diff 弹窗）互不替代。即使全局 `pptAuthorized` 打开、即使课前选了「允许本节课」，写盘前仍然弹。

**依据**：用户原话「开了授权就不弹」是他明确不满的点。而且写入是不可撤销操作，多问一次的成本远小于错改一份课件。

**影响面**：`handleRewritePpt` 里**没有也不允许出现**「记住我的选择」分支。

---

## D05 · 动作路由按内容决定，科目只做偏好加权

**决策**：新建 `src/shared/action-router.ts`，输入含 `screenKind / trigger / hasRewriteTarget / rewriteLevel / inClass / consent / confidence`，科目仅影响「同内容多种表达时优先哪种」与术语表，**不得单独改变 action 类别**。

**依据**：用户原话「只根据科目选择改 PPT 或者生成图解都是不对的」。物理课也讲纯文字定义，数学课也有纯计算。

**代价**：`screenKind` 目前没有真实视觉分类器，路由的上游只能给 `'unknown'` 或粗略推断；低置信一律退化为「只弹摘要」——**宁可少做，不可乱做**。

---

## D06 · 瘦身只删「有明确系统兜底」的 GPU 后端文件

**决策**：本轮额外剔除 `vk_swiftshader.dll` / `vk_swiftshader_icd.json` / `d3dcompiler_47.dll` / `vulkan-1.dll`；**不删** `chrome_200_percent.pak`（200% 缩放下图标会糊，属可见回落）、`LICENSES.chromium.html`（许可风险）、`ffmpeg.dll`（音频/视频解码），也不动 `icudtl.dat` / `resources.pak`（内核必需）。

**依据**：解包 307 MB 里 `AiBAR.exe` 独占 235.7 MB，三个 DLL 合计约 10.7 MB 未压缩。渲染全部走 HTML/CSS + 2D Canvas（`share-card.ts` 只用 `getContext('2d')`），src 内 0 处 webgl/webgpu 引用，也没有 `app.commandLine` GPU 开关，这几条都只服务 GPU 加速路径，且 Windows 10/11 的 System32 通常自带同名文件兜底。

**代价 / 风险**：GPU 全坏 + 系统缺同名 DLL 的极端机器上，WebGL 会不可用（本应用不请求 WebGL）。打包后必须做冷启动冒烟 + GPU 信息核对。

**未达成预告**：`≤75 MB` 目标在不动功能的前提下**基本不可达**。按上述可删项估算压缩后节省约 5–6 MB，落点约 80–81 MB。缺口写进报告并列出「再往下要付什么代价」。

---

## D07 · 摘要浮窗与被动模式不复用实况窗

**决策**：`SummaryWindow` / `PassiveWindow` 是独立窗口、独立 store 切片、独立 IPC 通道；禁止 `import LiveWindow`、禁止复用 `live:*` 通道。

**依据**：用户原话「重构！不是实况窗！」。而且实况窗承担会话管理，与「4 秒就收起的提示条」是两种完全不同的生命周期，硬复用会让两边都变难改。

---

## D08 · `active-mode.ts` 的断言性改动必须先跑旧测试再改测试

**决策**：agent 改 `active-mode.ts` 时，若旧测试变红，必须先判断「是测试写死了旧行为」还是「改错了」；**禁止注释断言换绿**。

**依据**：上一轮出现过「为了让探针变绿把吸附阈值改成 0」的先例。触发方式从单值改多选，旧测试里必然有 `trigger === 'ppt'` 的断言，是最容易顺手改测试的地方。

---

## D09 · 本轮不做的事（明确记账，不假装做了）

| 项 | 状态 | 原因 |
|---|---|---|
| 希沃课件**改写** | 不做 | 格式未公开；只做**探测 + 只读展示 + 明确告知不支持**，不允许假装支持 |
| 图片/扫描件里的文字改写 | 不做 | 需要 OCR 管线；回执里如实记 `image-text` 跳过原因 |
| 实时吸附（拖动中磁吸） | 不做 | 反复吸/脱 = 抖动；改为松手后延迟 120ms 一次 |
| ClassIsland 下课后自动恢复球 | 不做 | 与 N06「上课时隐藏球」耦合，留给下一轮一起做 |
| 多显示器混合缩放的坐标换算 | 只用「位移增量 + 目标屏 clamp」 | 纯函数换算在混合缩放下必然是近似，近似在课堂机器上就是偶发瞬移（详见 spec 的分析） |
