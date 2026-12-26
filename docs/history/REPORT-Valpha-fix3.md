# Valpha-fix3 接管修复报告

> 执行时段：2026-11-04 23:30 → 11-05 06:00（接管）  
> 基线：`aibar-valpha-fix2-handoff.zip` 源码 + `REPORT-Valpha-fix2.md` + `release-Valpha-fix2.zip` 产物  
> 环境：Linux 沙箱（Ubuntu 22.04 / Node 22.20.0 / Electron 二进制以 stub 代替）  
> 证据目录：`/workspace/evidence/`

---

## 1. 结论（先把不好听的说完）

**源码级修复完成，门禁全绿，但这一轮没有可安装包，也不能称之为「已发售」。**

三件硬事实，不粉饰：

1. **当前环境是 Linux，缺 `.pfx/.p12` 签名私钥，也没有 Windows 真机**。所以 Windows exe 打包、Authenticode 重签名、安装体验、真手指触摸、PowerPoint 打开改写后的 pptx、ClassIsland 课前时序——**全部没做，也没法在这里做**。拿 `npm test` 全绿去冒充「装上去能用」是上一轮最该避免的毛病，我不重复。
2. **测试绿不等于功能可用**。本轮每一项修复都配了「接线断言」：不测纯函数对不对，先测**生产链路有没有真的调用它**。因为审查发现的六个缺陷里有四个正是「纯函数造好了、测试全绿、生产零调用」。
3. **20 条现状：DONE 15 / PARTIAL 2 / 未做 3**。三条未做（N04/N14/N16）单列在 §5，不写成「已知小问题」，也不假装是「差一点」。

门禁结果：`typecheck` 零错误、`npm test` **1085 / 1085 pass / fail 0**、可见性审计 **84 项三段差集全空**、Vite/tsc 双构建通过。

---

## 2. 本轮修掉的缺陷

### 2.1 产物审查确认的六个确定性缺陷

| # | 缺陷（现状） | 修法 | 证据 |
| --- | --- | --- | --- |
| 1 | `安装前先运行.cmd:17` 写死 `AiBAR-Setup-1.0.0-alpha.exe`，实际产物是 `AiBAR-Setup-Valpha-fix2.exe` → 装完证书但安装程序不启动 | 改为 `AiBAR-Setup-*.exe` 通配符定位 + 缺包明确报错 + 列出命中的包；修复版已放进工程根目录 | 通配符命中真实包、旧名不存在，`安装前先运行.fixed.cmd` 静态验证 PASS |
| 2 | **N08**：`shared/action-router.ts` 的 `routeAction` 在整个 `app.asar` 里只在自己文件出现，生产零调用 | 新增 `shared/active-action.ts` 适配层；`ipc.ts` 在诊断面板与 `handleRequestDiagram` 真调 `buildActiveAction()`；`DIAGRAM_READY` 载荷带 `routeAction` / `routeReasons`；诊断面板显示「为什么这一下这样做」 | `tests/active-action-wiring.test.mjs` 12/12；接线断言强制 `ipc.ts` import + 调用 |
| 3 | **N06**：`HideRuleService.probeNow()` 全仓零引用；设置页「立即测试」只敢说「仅校验输入格式 / 当前版本不读前台窗口」 | 新增 `IPC.HIDE_RULES_PROBE` 全链路（常量 → `INVOKE_CHANNELS` → `ipcMain.handle` → preload → `AiBarApi` → UI）；按钮改报真实命中、命中规则、窗口数、上课状态 | `tests/hide-rules-probe.test.mjs` 12/12；探针没出帧时明确说「判不准，等 2 秒再点」，**不假报未命中** |
| 4 | **N13**：`ipc.ts` 改写回执里 `autoHideMs: 0` 硬编码，设置页「自动收起」控件点了没反应，`enabled=false` 也照弹 | 改读 `summaryPopover.enabled` / `autoHideMs`，经 `clampAutoHideMs` 夹取；关掉总开关时跳过浮窗，结论仍由贴边条给出 | `tests/summary-autohide-wiring.test.mjs` 4/4；顺带修 `clampAutoHideMs(null)` 被 `Number(null)=0` 静默夹成 2000 的脏值 bug |
| 5 | **N11**：`buildReceipt` / `summarizeReceipt` / `receiptToMarkdown` **只在测试里被调用**，回执从未组装、更未落盘 | 新增 `receipt-store.ts`（纯 IO、可测、失败不抛）；改写成功后组装回执 → 写 `文档/AiBAR/rewrite-log/receipt-*.md` → 回读校验含输出指纹；一句话凭证进贴边条、存档状态进摘要浮窗；设置页「课件」新增「打开改写回执文件夹」入口 | `tests/rewrite-receipt-wiring.test.mjs` 15/15；真实临时目录落盘/不覆盖/不可写降级四组 |
| 6 | 报告统计三重不一致（§1 `11/6/3`、矩阵逐行 `13/4/3`、§3 末尾 `12/5/3`） | 在 `REPORT-Valpha-fix2.md` 顶部加勘误，明确**以矩阵逐行为准 13/4/3**，另两处是笔误；本轮矩阵重算为 15/2/3 | 见 §4 与旧报告勘误块 |

### 2.2 顺带查出、一并修掉的两个同类问题

这两个**不在原审查清单里**，是在读改写链路时发现的，性质与 N08/N11 完全一样，所以没留到「下一轮」：

| # | 缺陷 | 修法 | 证据 |
| --- | --- | --- | --- |
| 7 | **N05 的幅度控件是空的**：`planFor(subject, grade, 页数)` 完全不看设置，`小改 / 大改` 切了等于没切 | `RewriteInput` 增 `settingLevel?`，`planFor` 增 `capPlanBySetting`（小改 → light / 阈值 ≥80 / 保留知识点段落；大改 → 学科基准）；改写与**回读**都传同一档位；确认弹窗首行写明当前档位；设置页文案如实更正「不改」的含义 | `tests/rewrite-receipt-wiring.test.mjs` 档位 4 组；存量 68 项 PPT 测试不传该参数，行为不变 |
| 8 | 希沃 `probeSeewo` / `renderSupportMatrix` 也是零引用，且文件框只放行 `.pptx` → 验收标准「选希沃课件→明确告知不支持」**根本触发不了** | 文件框放行 `.pptx/.enbx/.ppt`；非 pptx 分支先探测、再用系统弹窗给出人话原因 + 完整能力矩阵 + 读到的文字示例，然后 `return`，一个字节都不写 | 同文件静态断言：分支内不得出现 `writeFile` / `runPptRewrite`;15/15 |

> **一个刻意不猜的产品口径**：设置页原文案写「不改＝课件一个字节都不动」，但手动从菜单发起「改写课件」历来不受档位限制。让 `off` 也拦手动改写会改变用户已验收过的行为，风险大；我选择**把文案改成与实现一致**，并把「`off` 是否该拦手动改写」作为待确认决策写进 §5.4，而不是偷偷改行为。

---

## 3. 证据链（可复现）

```
# 环境（沙箱默认 Node 22.13.1 不满足 jsdom/undici 的 >=22.19 要求，96 个 DOM 测试会假红）
export PATH=/tmp/node22/node-v22.20.0-linux-x64/bin:$PATH
unset ELECTRON_RUN_AS_NODE
export ELECTRON_OVERRIDE_DIST_PATH=/tmp/electron-stub   # 避免 require('electron') 触发二进制下载

npm run typecheck                 → 0（tsc 双 project）
npm run build                     → 0（Vite + tsc-electron）
npm test                          → # tests 1085 / # pass 1085 / # fail 0 / # skipped 0
node scripts/audit-visibility.cjs → 84 项，registry-only / inventory-only / not-rendered 三段全空
```

| 阶段 | 测试数 | 结果 | 日志 |
| --- | --- | --- | --- |
| 干净基线（修复 3 个平台相关的测试可移植性问题后） | 1042 | 1042 / 0 | `evidence/00-baseline/npm-test-clean.log` |
| N08 接线后 | +12 | 12/12 | `evidence/build-n08.log` |
| N06 + N13 后定向 | 23 | 23/0 | `evidence/test-n06.log` |
| N11 + 档位后定向 | 49 | 49/0 | `evidence/test-n11.log` |
| 全量（希沃接线前） | 1084 | 1084 / 0 | `evidence/npm-test-full.log` |
| **全量（最终）** | **1085** | **1085 / 0** | `evidence/npm-test-full2.log` |

**基线本身也修了三处会「换台机器必挂」的测试**，否则 `1042` 这个数字不可信：

- `tests/classisland-2x.test.mjs` 硬编码 `C:/Users/TIGER/AppData/...` 且 fixture 没随包交付 → 补 `tests/fixtures/classisland-2.1-profile.json`，改相对路径（恢复被吞掉的 5 项测试计数）；
- `expandPath('%AIBAR_CI_TEST_ROOT%\\app')` 在 Linux 不归一化反斜杠 → 源码在非 Windows 且确实展开过变量时转 `path.sep`；
- `autoRootCandidatesDetailed` 去重一律 lowercase → 测试按 `process.platform === 'win32'` 选键（Linux 上 `Data` 与 `data` 是两个真实目录）。

可见性审计从 83 → **84 项**，新增的是 `pptRewrite.receiptLog`（回执文件夹入口）。登记进 `registry.ts` + `docs/ui-inventory.json` + JSX 三处，保证不是「代码里有、页面上找不到」。

---

## 4. 20 条矩阵（订正后）

| 编号 | 需求 | fix2 | **fix3** | 本轮变化 |
| --- | --- | --- | --- | --- |
| N01 | 触摸瞬移/回弹/收边拖不回来 | DONE（真机未验） | **DONE（真机未验）** | 未动；仍是最需要真机复验的一条 |
| N02 | 触摸下快捷条不收起 | DONE | DONE | — |
| N03 | 「历史」改「隐藏」 | DONE | DONE | — |
| N04 | 球「固定鼠标」停摆 | 未做 | **未做** | 见 §5.1，没有现象描述，不猜着改 |
| N05 | 课件修改幅度可见 | DONE | **DONE** | 修：档位真正传进改写引擎、确认框显示档位、文案如实 |
| N06 | 上课时/程序运行时隐藏球 | DONE（真机未验） | **DONE（真机未验）** | 修：「立即测试」接真实探针 |
| N07 | 触发方式多选 | DONE | DONE | — |
| N08 | 动作路由不看科目 | PARTIAL | **DONE** | 修：接进 `ipc.ts`、理由上诊断面板与事件 |
| N09 | 课前 2 分钟弹窗 | DONE（真机时序未验） | **DONE（真机时序未验）** | 未动 |
| N10 | 主动模式自检面板 | PARTIAL | **PARTIAL** | 形态仍是系统弹窗，不是自绘卡片，见 §5.2 |
| N11 | 改写回执 + 希沃检查 | PARTIAL | **DONE** | 修：回执落盘 + 希沃明确告知 + 可达入口 |
| N12 | 深橙高光 | DONE（未在 PowerPoint 打开验） | **DONE（未在 PowerPoint 打开验）** | 未动；`apply.ts` 的 `highlightSlot()` 已按 DrawingML 顺序插入，初轮风险判断已更正 |
| N13 | 摘要浮窗（重构） | DONE | **DONE** | 修：收起时长与总开关真的读设置 |
| N14 | 被动模式 | 未做 | **未做** | 见 §5.1 |
| N15 | 会话暴增 | DONE | DONE | — |
| N16 | 录音中断 | 未做 | **未做** | 见 §5.1 |
| N17 | 瘦身 + 去更新提示 | PARTIAL | **PARTIAL** | 75 MB 目标在功能完整前提下不可达，见 §5.2 |
| N18 | 可见性总检 | DONE | **DONE** | 83 → 84 项，三段差集仍全空 |
| N19 | 回归保护 | DONE | **DONE** | 1042 → 1085 |
| N20 | 报告与决策 | DONE | **DONE** | 本文 + `DECISIONS-Valpha-fix3.md` + 旧报告勘误 |

**统计：DONE 15 / PARTIAL 2 / 未做 3**（合计 20）。这是唯一口径。

---

## 5. 未完成与不可验证（不淡化）

### 5.1 三条「未做」，以及各自缺什么

| 编号 | 为什么没做 | 要往下做需要什么 |
| --- | --- | --- |
| **N04 球「固定鼠标就停摆」** | 全仓没有「球跟随鼠标」的逻辑，只有一道跟随鼠标的 CSS 高光；`ball-hover` 早就是纯通知。这句话更可能是用户对某个交互现象的描述。猜着改很可能把已修好的悬停/点击穿透再弄坏 | 一句现象补充：**球在动 / 点不动 / 形态不变**，以及发生时的复现步骤或一段录屏 |
| **N14 被动模式** | 源码里没有 `passive-window.ts` / `PassiveWindow.tsx`，只有 `PassiveModeSettings` 配置结构。需要新窗口 + 截图排除自身 + 与主动模式隔离的状态机，是一条完整链路 | 独立排期；`window-probe` 与 `desktopCapturer` 地基已有，但半截实现比不做更危险 |
| **N16 录音可靠性** | 源码里没有主进程录音协调服务、分片轮转、`track.onended` 重建、无数据 watchdog；`MediaRecorder/getUserMedia` 只散在 `ai-service.ts` / `Ball.tsx` / `Composer.tsx` | 主进程重构 + **60 分钟真机连续验证**。没有这段时长证据就不能声称「录上了」 |

### 5.2 两条 PARTIAL

- **N10**：八门控读的是真实状态，但诊断面板形态是系统 `showMessageBox`，不是规格里的自绘卡片。能用、能定位，视觉形态没达标。
- **N17**：更新提示**本来就不存在**（无 `electron-updater`、无 `publish`、包里无 `latest.yml`），这部分是 DONE；但 75 MB 目标未达成（83.6 MB）。`AiBAR.exe` 独占 235.7 MB 未压缩，再往下要砍 Chromium 模块或自编译 Electron，属于另一个量级。

### 5.3 本环境做不到的四件事

| 项 | 缺什么 |
| --- | --- |
| Windows 安装包 | Linux 沙箱，无 `electron-builder` 的 Windows 目标工具链；交接包里也没有 `artifacts/Valpha-fix2/` |
| Authenticode 重签名 | 只有公钥 `aibar-cert.cer`，**没有 `.pfx/.p12` 私钥和密码**。改过源码的安装包必须重签，否则 SmartScreen 会拦 |
| 真机验证三条 | ① 真手指拖 / 甩 / 吸左右边再拖回（N01）；② 课前 2 分钟弹窗时序（N09）；③ 用 PowerPoint 打开改写后的 pptx，看有无「内容有问题」修复提示（N12） |
| 安装体验 | 「安装前先运行.cmd」修复版只在源码里，**已发售的 `release-Valpha-fix2.zip` 里仍是旧脚本**，需要替换后重新打包 |

### 5.4 一条待确认的产品口径

设置档位 `off` 目前拦的是**自动模式**（`buildActiveAction` 的改写门控），老师从菜单手动发起「改写课件」仍可用。设置页旧文案写「不改＝课件一个字节都不动」，与实际行为不符，本轮已把文案改成如实描述。

**「`off` 是否也该拦住手动改写」需要你定**：拦，则默认全 `off` 的新装包点「改写课件」会先被要求去设置切档位（更安全，但改变了你已验收过的行为）；不拦，则维持现状（更顺手，但「不改」不是字面意义的零改动）。我没有替你选。

### 5.5 仍然没有真机证据的合成验证

N01 的 18/18 触摸探针全部来自 CDP 注入的 `PointerEvent`，**没有一根真实手指**。触控驱动、掌拒、系统手势、混合 DPI 都可能让结论变样。这条在本报告里依然标「真机未验」，不因为 1085 项测试全绿而升级。

---

## 6. 交付物与下一步

**本轮交付的是「可编译、可验证的源码 + 修复脚本 + 完整证据」，不是安装包。**

| 文件 | 用途 |
| --- | --- |
| `aibar-Valpha-fix3-source.zip` | 修复后的完整源码（含测试、文档、修复版安装脚本），供真机打包 |
| `安装前先运行.fixed.cmd` | 单独一份，可直接替换 `release-Valpha-fix2.zip` 里的旧脚本 |
| `REPORT-Valpha-fix3.md` | 本报告 |
| `DECISIONS-Valpha-fix3.md` | 本轮 8 条决策 |
| `AiBAR-交付说明-Valpha-fix3.md` | 面向你的三步操作与真机验收清单 |
| `/workspace/evidence/*.log` | 全部构建 / 类型检查 / 测试 / 审计原始日志 |

真机侧要做的三步：

1. 用源码包 `npm ci && npm run dist` 出 Windows 安装包（`dist` 脚本会走构建 → 裁剪 → electron-builder → 签名 → trust helper）；**签名步骤需要 `.pfx/.p12` 与密码**。
2. 把 `安装前先运行.fixed.cmd` 覆盖进发布目录，与安装包、`aibar-cert.cer` 放同一层。
3. 按交付说明里的真机清单验五条，尤其 §5.3 的三条。

---

## 7. 决策索引

见 `docs/DECISIONS-Valpha-fix3.md`：F01 接线断言优先于纯函数测试、F02 「造好没接上」一律视为缺陷、F03 探针不可判定不得假报未命中、F04 回执失败不阻断写盘、F05 档位口径不擅自改行为、F06 历史报告保留 + 勘误而非篡改、F07 三条未做不硬造、F08 不改打包/签名结论。
