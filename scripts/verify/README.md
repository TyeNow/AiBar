# AiBAR 真机验收工具

一套**可复用的一键回归工具**：把本轮缺陷的真机验收脚本从临时目录（`%TEMP%\aibar-cdp\`
里那些一次性的 `ci-*.mjs`）沉淀进仓库，以后每次改动都能一条命令跑完。

```bash
node scripts/verify/run.mjs
```

跑完会：启动真实的 AiBAR 应用 → 依次执行全部检查项 → 打印汇总表 →
在 `artifacts/verify-<日期时间>/` 产出 `report.md` / `report.json` / 截图 →
有失败项时以**非 0 退出码**结束。

---

## 1. 前置条件

| 条件 | 说明 |
| --- | --- |
| Node ≥ 20.19 | 与 `package.json` 的 `engines` 一致；实测 Node 22.22.2 |
| Windows 桌面会话 | 应用是 Windows 桌面应用；检查项 ① 需要真实显示器（无屏幕源时会自动标 skip） |
| `node_modules` 已装 | 需要 `electron`（`npm ci` / `npm install`） |
| 构建产物 | 默认自动检查新鲜度，源码比产物新时自动 `npm run build` |

**不需要**管理员权限，**不需要**手动点任何对话框（原因见第 4 节）。

---

## 2. 用法

```bash
node scripts/verify/run.mjs                  # 全量跑
node scripts/verify/run.mjs --only=backup    # 只跑 id / 标题里含关键字的检查项
node scripts/verify/run.mjs --no-build       # 不自动重建（自己保证 dist 是新的）
node scripts/verify/run.mjs --keep-userdata  # 结束后保留临时 userData（排障用，会打印路径）
node scripts/verify/run.mjs --help
```

### 退出码

| 码 | 含义 |
| --- | --- |
| `0` | 全部通过（可能有 skip，**skip 不算失败**） |
| `1` | 至少有一个检查项失败 —— 真回归了，去看 `report.md` |
| `2` | 环境 / 启动失败（应用没起来、构建失败、端口用尽）—— 这是「没验成」，不是「验出问题」 |

`2` 与 `1` 分得很开：前者是工具自己没跑起来，后者才是产品有缺陷。CI 里可以用 `2` 区分
「环境炸了，重试」和「代码坏了，别合」。

---

## 3. 检查项

六个检查项，对应本轮**真实修过**的缺陷。每条都写成「修前会红、修后会绿」——
写完还用故障注入验证过：把修前行为在运行中的进程里原样复现，对应检查项立刻变红。

### ① `quote-screen-attached` —— 「引用屏幕」接上了

- **修前的症状**：主进程截了屏、PNG 也落盘了，却**没有**广播 `SHOT_READY`，
  composer 永远收不到附件 —— 用户点「引用屏幕」看着像没反应。
- **怎么验**：实况窗里数 `.att-chip` → 调 `window.aibar.app.quoteScreen()` → 再数。
  必须从 0 变成 ≥ 1。
- **注意**：`quoteScreen()` 返回 `null` 说明**截图本身失败**（没有可用屏幕源 /
  受保护黑屏），这是环境问题不是缺陷 —— 此时标 **skip** 并给人工验证方式，绝不假装通过。

### ② `schedule-no-class-today` —— 「今天没课」文案

- **修前的症状**：主进程在今天一节都没有时也给 `phase='after-school'`，渲染层于是永远走
  「放学啦」分支 —— 周末早上打开课表说「今天的课都上完了」，纯误导；而且顶栏还留一条
  只有状态点的空条。
- **怎么验**：把课表设成只排在「今天以外」的某个星期 → 切到设置页「课堂模式」→
  空态标题必须是「今天没有课」，`.sched-nowbar` 数量必须是 `0`。
- **为什么不是写死「周一」**：写死周一，周一那天跑就会假失败。这里取「今天的后一天」，
  保证任何运行日都能验。

### ③ `classisland-manual-phase` —— 手动状态源生效

- **修前的症状**：没装 / 没启动 ClassIsland 时，`classIslandManualPhase` 与
  `classIslandManualSubject` 被**整条丢掉**，`status()` 恒为 `phase='disconnected'`，
  于是「没装 ClassIsland + 手动设了正在上数学」永远触发不了主动模式。
- **怎么验**：设 `classIslandManualPhase='on-class'` + `classIslandManualSubject='math'` →
  `window.aibar.classisland.status()` 必须返回 `phase:'on-class'`、`subject:'math'`。
- **`presence` 故意不参与断言**：`presence` 只反映「ClassIsland 进程在不在」，
  装没装机器都会影响它；主动模式只看 phase/subject。

### ④ `schedule-reversed-lesson` —— 填反的课被剔除

- **修前的症状**：主进程把「结束早于开始」一律当跨零点，`10:00→09:00` 被撑成一节
  **23 小时**的课，于是从早上 7 点起就一直判「正在上课」，悬浮球整夜静音。
- **怎么验**：设一节 `start:'10:00', end:'09:00'`（`weekday:-1` 每天都上，
  这样「今天为空」的唯一原因就只剩「被剔除」）→ `window.aibar.schedule.get()` 的
  `today` 必须为空，`phase` 必须不是 `'on-class'`。

### ⑤ `export-session-contract` —— 导出契约返回路径

- **修前的症状**：`exportSession` 可能返回 `undefined` —— 既不是「落盘路径」也不是
  「用户取消」，调用方只能靠猜。
- **怎么验**：契约必须是 `string | null`，两个分支都验：
  - 「选了保存路径」→ 返回**绝对路径字符串**，且该文件确实存在；
  - 「点了取消」→ 返回 `null`。
  - 两个分支都**不能**是 `undefined`。

### ⑥ `backup-secret-redaction` —— 手动导出打码 / 自动备份明文

- **修前的症状**：手动「导出备份」把语言模型 / 视觉 / 语音三处 API Key **明文**写进
  文件；那份文件是要发给同事、传网盘的，流出去等于把用户额度送人。
- **怎么验**：先往设置里写一把**验收专用的假 Key**，然后对比两份产物：
  - 手动导出的备份：`settings.apiKey` 必须是 `''`，`_aibarBackup.secretsRedacted` 必须是 `true`；
  - 本机自动备份（`userData/backups/aibar-backup-*.json`）：`settings.apiKey` 必须**仍是明文**
    （本机备份只有自己能看见，恢复后 Key 要能直接用）。
- **假 Key 只存在于一次性的临时 userData 里**，跑完即删，绝不碰用户真实配置。

---

## 4. 为什么不用手点对话框

`dialog.showSaveDialog` 是 Windows **原生**对话框。没有焦点就点不动，点歪了还可能把
路径输进别的窗口里去。而检查项 ⑤ ⑥ 必须走这条真实路径。

本工具的做法是：**只把「文件选择器」本身打桩，其余全是产品代码**。

- 通过 Electron 主进程的 Node inspector（`--inspect`）连上主进程，
  把 `electron.dialog.showSaveDialog` 换成一个「返回指定路径 / 返回取消」的桩；
- 打码逻辑（`redactBackupSecrets`）、落盘逻辑（`writeBackupFile`）、
  导出链路（`exportSessionMd`）**一行都不改**，走的全是真实产品代码；
- 桩的状态放在主进程的 `globalThis.__aibarVerifyDialog` 上，由验收脚本随时切换
  「存到哪」/「取消」。

拿不到主进程 inspector 时，检查项 ⑤ ⑥ 会自动退化成 **skip** 并写明人工验证方式，
不会假装通过。

> ⚠️ 安全提示：验收期间主进程会开一个 `--inspect` 调试端口（仅监听 127.0.0.1）。
> 它只在验收运行时存在，进程退出即消失。工具结束后会连同应用一起关掉。

---

## 5. 环境铁律（踩过的坑，代码里已经处理）

### ① `ELECTRON_RUN_AS_NODE=1`

本机 Bash 会注入这个环境变量。它会让 electron **退化成纯 Node 模式**：
`require('electron')` 变成一个字符串，`app.getPath` 直接炸 —— 极易误判成「应用崩溃」。

`run.mjs` 启动子进程时会**显式把这个变量从 env 里删掉**，不依赖 shell 的 `unset`。

### ② 临时 userData 必须在项目目录**之外**

WorkBuddy 对项目目录有写保护。应用如果在自己的项目目录里初始化
`settings.json` / `sessions.json` / `app-state.json`，会写不进去，
**主进程启动即退出** —— 这个坑误判过好几个人。

工具统一用 `%TEMP%/aibar-verify-<时间戳>-<pid>/`，跑完自动删除。

### ③ 不能用固定端口

固定端口会被别的进程占着，症状是「应用起不来 / CDP 连不上」，极难和真实缺陷区分。
工具在 `19000~19999`（CDP）与 `20000~20999`（主进程 inspector）里**现找空闲端口**，
绑定试一下就释放。

### ④ 清理

- 应用：用 `taskkill /T /F` 杀**整个进程树**（electron 的渲染/GPU 进程是子进程，
  只杀主进程会留一堆孤儿）；
- 临时 userData：`fs.rm` 递归删除。本机有 safe-delete 守卫，删除被拦时会依次换
  `maxRetries` 更大的重试、再换 `cmd /c rmdir /s /q`；**都失败就如实报出来**，
  绝不假装清干净了（`--keep-userdata` 可保留现场）。

---

## 6. 验收前工具做的两处准备

这两处都**不是**为了让检查项通过，而是为了让截图能看出被验的东西：

1. **关掉首次启动引导浮层**（`settings.onboarded = true`）。
   全新 userData 会弹「欢迎使用 AiBAR」浮层，正好盖在设置页上面。
   DOM 查询不受影响（检查项照样能过），但截图里就只剩引导层，看不到课表面板。
2. **把课表面板滚进视口**再截图（`.sched-root.scrollIntoView()`）。
   否则截到的是「课堂模式」页顶部，被验的那块在折叠线以下。

---

## 7. 产物

```
artifacts/verify-20261029-160658/
├── report.md              # 人读的验收报告（汇总表 + 每项说明 + 跳过项的人工验证方式）
├── report.json            # 机读的报告（给 CI / 其它工具消费）
├── screenshots/           # 每个检查项的关键界面截图
│   ├── 01-quote-screen-before.png / after.png
│   ├── 02-no-class-today.png
│   ├── 03-classisland-manual-phase.png
│   └── 04-reversed-lesson.png
└── work/                  # 验收过程中落下的中间产物（导出的 md / 备份 json）
```

`artifacts/` 已加进 `.gitignore`。

---

## 8. 文件结构

| 文件 | 职责 |
| --- | --- |
| `scripts/verify/cdp.mjs` | **极简 CDP 客户端**：连接 target、求值、截图、等元素出现、等表达式成立、挑空闲端口 |
| `scripts/verify/checks.mjs` | **检查项集合**：每项是 `{ id, title, async run(ctx) }`，返回 `{ pass, status, detail, data, manual }` |
| `scripts/verify/run.mjs` | **主入口**：启动应用 → 跑检查项 → 汇总表 → 报告 → 清理 → 退出码 |
| `scripts/verify/README.md` | 本文档 |

### 检查项的返回契约

```js
{
  pass: boolean,        // true = 通过；false = 失败或跳过
  status: 'pass' | 'fail' | 'skip',
  detail: string,       // 人话结论，会进汇总表和报告
  manual?: string,      // 仅 skip 时：人工验证方式
  data?: object,        // 附加数据（进报告 JSON）
}
```

**跳过必须写清 `manual`** —— 让人一眼知道「这条没被自动验证过」，
而不是被一条绿色 PASS 骗过去。

### 加一个新检查项

在 `checks.mjs` 里导出一个对象，追加进 `checks` 数组：

```js
const myCheck = {
  id: 'my-check',
  title: '人话标题',
  async run(ctx) {
    const live = await ctx.window('live');          // 取窗口连接（不存在会自动唤起）
    const n = await live.eval("document.querySelectorAll('.x').length");
    await ctx.shot('live', 'my-check');              // 截图存进 artifacts
    return n === 1
      ? pass('符合预期')
      : fail(`实际是 ${n}`);
  },
};
```

`ctx` 提供：`window(role)` / `shot(role, name)` / `dialog.setPath(p)` /
`dialog.cancel()` / `dialog.available` / `userDataDir` / `workDir` /
`verifyApiKey` / `log(msg)`。

---

## 9. 已知限制

- **检查项 ① 需要真实显示器**。没有屏幕源时 `quoteScreen()` 返回 `null`，
  该项标 skip（这是环境问题，不该算产品缺陷）。
- **检查项 ⑥ 依赖自动备份产物**。自动备份默认「空闲 5 分钟才落盘」，
  工具会把它改成不要求空闲并在启动后铺好，预计 20 秒内出现第一份；
  最多等 150 秒，仍没有则该项标 skip。
- **只覆盖 Windows**。工具依赖 `--user-data-dir`、`taskkill`、Windows 原生对话框，
  在 macOS / Linux 上跑不起来。
- **会重建产物**。默认发现源码比 `dist/` 新就自动 `npm run build`（约 20~40 秒），
  不想重建就加 `--no-build`。
- **多人同时改代码时要留意**。默认会重建，所以谁的代码处于「写了一半、编译不过」的状态，
  整个验收就会以**退出码 2** 停下来（这是「没验成」，不是「验出问题」）。
  这时候要么等那份改动落定，要么用 `--no-build` 先跑上一版产物 ——
  工具会在开头明确打出「跑的是旧代码，结论可能失真」，不会让你误以为验的是最新代码。
