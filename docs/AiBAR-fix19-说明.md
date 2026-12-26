# AiBAR 桌面端 fix19 · 重构与重打说明

> 时间：2026-11-08
> 交付：`AiBAR-Setup-Valpha-fix19.zip`（安装包 + 签名证书 + 安装前脚本 + 安装说明）
> 上一版：fix18

---

## 一、为什么要重打

fix18 是 18:37 出的包。之后云端又上线了 Vbeta-3：**平台不再给用户设额度，只把消耗摊开给你看**（今日 / 本月 / 累计 tokens 与金额，按模型算钱），用户想控可以自己设一个「只提醒」或「到顶暂停」的上限。

桌面端当时没有跟上这条口径：登录后只能看到模型清单，看不到自己用了多少；注释和文案里还留着「配额」「三条硬约束」这类旧说法。fix19 就是把桌面端补齐，并重新走一遍完整打包、签名、四件套流程。

---

## 二、桌面端具体改了什么

| # | 改动 | 说明 |
|---|---|---|
| 1 | **登录后多一块「用量（只读）」** | 设置 → 模型与 API → 云端 AI 网关，登录后显示四张数字卡：今日 tokens、今日费用（元）、本月 tokens、累计费用；下面是「每日上限」状态和一条口径说明 |
| 2 | **平台不设额度，本端也不拦** | 「不限量」是默认显示；老师自己设了上限就显示「自设 X tokens · 只提醒 / 到顶暂停」和今日进度。桌面端**只展示，不做任何拦截** |
| 3 | **用量数据不落盘** | 只存在设置页的内存状态里，不写 `settings.json`、不进备份导出、不写日志。刷新设置页重新拉一次即可 |
| 4 | **防缓存** | 请求 `/api/me/usage?days=14&_t=<时间戳>`，请求头带 `Cache-Control: no-cache` / `Pragma: no-cache`。线上服务端的 `no-store` + `Vary: Authorization` 已确认在线 |
| 5 | **令牌仍只在主进程** | 新增通道 `aibar:cloud:usage`：渲染层拿到的是数字，JWT 从不进渲染层；用量接口不带、也不接受任何 Key |
| 6 | **首次使用引导重写** | 随包《安装说明》原来教老师在桌面端填「模型 API 地址和 Key」，与「终端不接触 Key」冲突。改为：网页后台填一次 Key 并勾模型 → 桌面端用账号密码登录 → 看只读模型与用量；本地直连降级为高级可选项 |
| 7 | **点球说明同步 fix18 真值表** | 安装说明里「PPT 放映/上课就出实验台」改成准确表述：**同时满足「真在全屏放映」+「课表显示在上课」**才进实验台，否则一律实况窗；要主动生成题解走球面徽标或托盘菜单 |
| 8 | **旧口径清干净** | 界面与打包后的 JS 里不再出现「配额」「三条硬约束」「认证方式 / 认证模式」「全国推广」「租户」；本地存储那处「配额异常」也改成「本地存储不可用」 |
| 9 | **版本号一致性** | `displayVersion` / 输出目录 / 产物名统一为 `Valpha-fix19`，`resources/version.json` 由构建脚本自动派生 |
| 10 | **打包链路离线化** | `electron-builder.yml` 改用本地完整 win32 分发（`electronDist`），不再联网下载 Electron；打包 2 分 08 秒完成，详见第五节 |

### 新增通道的三层接线

```
shared/types.ts   IPC.CLOUD_USAGE + INVOKE_CHANNELS + CloudUsage 类型 + AiBarApi.cloud.usage()
      ↓
preload.ts        cloud.usage() → ipcRenderer.invoke
      ↓
main/ipc.ts       ipcMain.handle → deps.ai.cloudUsage()
      ↓
main/ai-service.ts  net.fetch('/api/me/usage?days=14&_t=…', Bearer JWT)
      ↓
设置页 ModelGroup  四个数字卡 + 每日上限 + 「刷新用量」
```

---

## 三、没变的边界

- **终端永远拿不到 Key**：`/api/v1/generate` 不收 `apiKey` / `baseUrl`；模型地址、上游 model、模型清单全部平台预置。
- **每个账号一个独立空间**：自己的 Key、自己勾选的模型，互不串。
- **平台不设额度**：`daily_token_quota = 0` 就是不限量；唯一的硬限制是每分钟请求数（防刷），与额度无关。用户自设上限默认「只提醒」，照样放行。
- **点球真值表**（fix18 修好后不变）：真放映 ✓ + 在上课 ✓ → 实验台；其余三种组合 → 实况窗。
- 网页与桌面端都不出现内部口径词。

---

## 四、验收

| 项目 | 结果 |
|---|---|
| 桌面端 `npm run typecheck` | 通过 |
| 桌面端全量 `npm test` | **1332 tests / 0 fail**（含新增 6 条 fix19 用例） |
| 云端 `node --test tests/*.test.mjs` | 37 / 0 fail |
| 线上 `/health` | `{"ok":true,"service":"aibar-cloud","version":"0.3.0"}` |
| 线上 `/api/me/usage` 未登录 | 401（鉴权正常） |
| 防缓存头 | `no-store, private, no-transform` / `Vary: Authorization` / `Pragma: no-cache` |
| 编译产物接线 | `dist-electron` 里 ipc / ai-service / preload / shared 四处都有 `CLOUD_USAGE` |
| 打包态禁词 | `app.asar` 验收 15/15 通过：渲染层与主进程 JS 零命中「全国推广 / 三条硬约束 / 认证方式 / 认证模式 / 租户」，`generate` 请求体不带 Key |
| 打包态接线 | `app.asar` 内 `CLOUD_USAGE` 常量、`cloudUsage()`、preload 桥、`_t` 防缓存参数、用量文案全部存在，无 `fix18` 残留 |
| 代码签名 | `osslsigncode` 三处（主程序 / `elevate.exe` / 安装包）签名并逐处独立 `verify` → Succeeded，含可信时间戳 |
| 四件套证书一致性 | 交付证书与签名证书逐字节相同（SHA-256 比对，`build-win.mjs` 自校验通过） |
| 解包内容与 fix18 对比 | 328 MB vs 327 MB，六个图形 DLL 齐全（误用精简分发的第一版已废弃并删除） |
| 产物哈希 | 见下方「产物核对」 |

### 产物核对

| 文件 | 大小 | SHA-256 |
|---|---|---|
| `AiBAR-Setup-Valpha-fix19.zip`（交付包，四件套） | 96,041,157 B | `5d9851ab3075ed7fe74c4b56e746958c2133fc2023f567ade40461022008e84a` |
| `AiBAR-Setup-Valpha-fix19.exe` | 96,056,256 B | `37b5c9ea970c3b63fdc3573f84718df62e2ce1aab18e92f3ae4b95b437dce47f` |
| `aibar-fix19-cert.cer` | 1,212 B | `8fee0b69273d9591391bafb19613ce8a815b672c83a6d728ea227ecdaaeaf1b5` |

- zip 内 exe 解压后哈希与源文件一致；交付证书与签名证书哈希逐字节相同。
- 四件套：`AiBAR-Setup-Valpha-fix19.exe` / `aibar-fix19-cert.cer` / `安装前先运行.cmd` / `安装说明.txt`。
- `resources/version.json` = `{"version":"1.0.0-alpha","display":"Valpha-fix19"}`；安装说明抬头也是 `Valpha-fix19`。
- 解包目录 328 MB，与 fix18 的 327 MB 一致，`d3dcompiler_47.dll` / `dxcompiler.dll` / `dxil.dll` / `vk_swiftshader.dll` / `vk_swiftshader_icd.json` / `vulkan-1.dll` **六个图形 DLL 齐全**。

---

## 五、打包链路修掉的一个回归

第一次重打时，打包器联网下载 win32 Electron 只有约 **10 KB/s**，7 MB 下了十几分钟，等于挂死。于是把 `electron-builder.yml` 改成用本地现成的 win32 分发（`electronDist`），全程离线，打包从「挂十几分钟」变成 **2 分 08 秒**。

但第一版误用了 `build/electron-dist-min`（trim 脚本精简过的目录）：安装包一下小了 8.6 MB，解包只剩 291 MB——被剔掉的正是 `dxcompiler.dll` / `vk_swiftshader.dll` 等 WebGL 软件渲染兜底。禁用硬件加速的一体机上 3D 实验台会因此退化。已回退到 `build/electron-win32-x64`（官方完整分发），并把这条写进配置注释防止再犯。语言包仍由 `electronLanguages` 只留中英两份。

> 这条属于「重打」本身的修复，不在功能改动里，但值得单独记一笔：包小了不一定是优化，也可能是把兜底删了。

---

## 六、老师那边怎么装

1. 解压 `AiBAR-Setup-Valpha-fix19.zip`，**四个文件放在同一个目录**。
2. 双击 `安装前先运行.cmd`（解除下载标记 + 信任签名证书 + 自动打开安装程序）。
3. 装好后：先去 `https://aibar.ty2c.com/console/` 登录，填一次 API Key、勾选要用的模型；回到 AiBAR 设置 →「模型与 API」→ 云端 AI 网关，用账号密码登录。
4. 登录后在同一处能看到「用量（只读）」——今日用了多少 token、折多少钱，一目了然。改了模型点「刷新后台配置」，想看最新消耗点「刷新用量」。
