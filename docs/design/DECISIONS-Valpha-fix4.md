# 决策记录 · Valpha-fix4（含 fix4b 口径回滚）

> 2026-11-06。本轮只处理老师列出的 11 条实机反馈，外加一条产品口径纠错。
> 原则：**产品语义不可擅自改**；「功能没触发」先查数据源与接线，不许靠放宽闸门让它出现。

## D1 · 课堂状态单一真源

三条广播各自带一份 `phase`，便携版 `ClassIslandStatus.phase` 恒为 `disconnected`，许可链路却直接采用了它。新建 `src/main/classroom-state.ts`，用 `resolveUnifiedPhase()` 统一：官方 `TimeState` > 官方 `TimeType=1` 课间区间 > 非 disconnected 的 ClassIsland > 课表引擎 > 屏幕检测。许可判定、诊断日志、界面读同一份。

不改 `ClassIslandStatus` 结构——动一处类型会牵动十处消费者。

## D2 · 按官方字段判课间

fix3 用 `subjectName` 关键词猜「大课间 / 午休」，会误伤「自习 / 班会」（它们 `subject` 也是 null）。改为 ClassIsland 官方 `TimeLayoutItem.TimeType`（0 上课 / 1 课间 / 2 分割线 / 3 行动）与 `BreakName` / `BreakNameText`：`TimeType=1` 是课间铁证，`TimeType=0` 是正课铁证。`schedule-service.ts` 解析作息时保留 `breakIntervals`，`isNowInOfficialBreak()` 参与相位判定。

## D3 · ⚠️ 课前许可协议两闸：回滚（本轮最重要）

老师原话：

> 「然后那个协议是只有主课会弹出，并且必须打开主动模式，这个你应该不能改」

fix4 早先版本把 `activeMode` 与九门主科白名单**仅对 `allowPreclass` 分支**放宽了：主动模式关着也弹、非主科也弹、未知科目拿固定 `math` key 去重并显示「本节课」。理由写成了「课前弹窗就是主动模式的入口，而开关默认 false」。这是擅自改产品语义。

**裁决**：整段回滚。

- `activeMode === true` 是**无条件第一闸**，位于任何 `allowPreclass` 分支之前，课前 / 课中一律要求；
- 科目一律 `isPrimarySubject(input.subject) ? input.subject : null`，非主科 / 脏值返回 `null` 并不弹；
- `subjectLabel` 仅作显示，不参与判定；
- 「课前没弹」改由数据源、官方字段、相位真源、诊断可见性解决。

配套：`tests/preclass-consent.test.mjs` 新增**防回潮静态断言**，把第一闸与主科收敛钉在源码上。以后谁想再靠放宽闸门「修好课前不弹」，测试直接红。

## D4 · 堵住数据源对主科闸门的绕过

`readLessonStart()` 原本 `const askSubject = startInfo.subject ?? status.subject`。当课表**明确**给出「下一节是自习」（`subject=null`）时，这个 nullish 兜底会拿 `status.subject` 顶替——而 ClassIsland 在课前往往还停在上一节，那个值恰好是数学、物理这类主科。结果：「下一节非主课，却因为上一节是主科弹了协议」，等于绕过 D3。

**裁决**：`readLessonStart()` 返回新增 `scheduleHasNext: boolean`。

- 课表命中 → `true`，`subject=null` 的含义是「下一节不是九门主科」，如实传 `null`，**不许兜底**；
- 只有课表完全没数据、靠档案作息时间点推算 → `false`（档案本身不带科目），才允许用 `status.subject` 兜底。

宁可漏弹一次，也不能对自习课弹「我会看你的屏幕」——与 `isPrimarySubject` 注释里的既有口径一致。

## D5 · 诊断只解释、不判定

托盘「主动模式诊断」新增「课前协议自查」，逐项显示：主动模式、课前提醒、今日课表、下一节科目、提前量。**只读**：不写设置、不参与 `shouldAskLessonConsent`、不给「一键修复」。老师需要知道卡在哪，但产品口径不能由诊断面板偷偷改写。

## D6 · 点整球与主动模式

老师：「主动模式不是在球上面搞一个【待命】然后老师点待命才出现图解！是点击整个球！」。`onBallClick` / `emitTap` 改发 `request-diagram`，徽标「待命」→「图解」，点球时若 `activeMode` 未开则写入 `true` 并 `refresh()`。

**边界**：这打开的是图解 / 主动模式链路，**不是课前协议的豁免**。协议仍要求主动模式已开启，只是点球恰好也会把开关打开。二者不是同一条链路，别混为一谈。

## D7 · 不做的（如实记录，不降级成「已知小问题」）

- **ClassIsland 实时 IPC（`ClassIsland.IPC.v2.Server`）**：需随包附 .NET 8 桥接程序，Linux 打包环境既无 Windows 也无运行中的 ClassIsland，无法真机验证连得上。塞一个没验过的 exe 进安装包比如实说明更糟。当前实时性 = 读档案官方字段 + 导入课表 + 30s 复查。
- **GeoGebra / 外部工具联动**：老师澄清「不是把安装包融为一炉，可以给提示让用户自己下载，当然必须适配联动，不做也可以，我不强制要求」。本轮不做——「联动」要检测安装、传题、接结果并在 Windows 真机验证，半吊子下载链接不如不做。若以后做，优先评估 JSXGraph 这类 MIT 纯 JS 库，顺带避开 GeoGebra 的 GPL 合规风险。
- **PPT 放映中实时自动改写**：放映时 PowerPoint 独占锁定 pptx，且程序无法从放映窗口反查路径。当前是直接写回原 `.pptx` + 立即回读校验。
- N04 球固定鼠标停摆 / N14 被动模式 / N16 录音可靠性：本轮按「只改这些」没碰。

## D8 · 交付纪律

同名 EXE 覆盖重打，不新造 `fix4b` 版本号（老师要的是 Valpha-fix4，不是新版本）。用 SHA256 区分新旧，并在安装说明、交付说明、报告、独立修订说明里都写明「旧包作废，请重新下载」。

证据：`/workspace/evidence/fix4b-typecheck.log`、`fix4b-npm-test.log`（1132/1132）、`fix4b-audit-visibility.log`（90 项零差集）、`fix4b-rebuild.log`（三处签名）、`final-check-fix4b.log`（编译后内核断言）。
