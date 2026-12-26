# Vbeta-fix14 · 诊断报告揭示的探测脚本 CPU 失控 —— 从源码根治

## 一、这份报告说了什么，为什么要由我们改源码

用户（AiBAR 维护者）提供了一份第三方诊断报告《电脑异常缓慢 · Windows 老中医》。报告的硬结论：

> 主病因不是硬件老化，也不是中毒，而是「希沃 AiBAR 的窗口探测脚本失控 + 8GB 内存见底」双重叠加。
> 一个由 AiBAR 拉起的 `aibar-window-probe.ps1` 从开机 07:22 跑到 18:51，累计独吞 26373 秒 CPU（≈7.3 小时）。
> 实测：杀 1 个 → 补 2 个 → 再杀 2 个 → 补 3 个，每个各吃约 1.3 核。带守护机制，越杀越多。

**探测脚本正是 AiBAR 自己的功能**（`src/main/window-probe.ts`，用于检测"PPT 是否正在放映"以驱动主动模式）。所以正确修复不是让用户"禁用自启/卸载 AiBAR"（那等于砍掉教学功能），而是**从我们自己的源码根治这个 CPU 黑洞**，让所有教学机都不再犯。报告给的处置路线是"老中医"不了解源码时的权宜之计，fix14 从源头解决。

## 二、根因（三层，已用真实编译产物复现）

复现脚本 `/tmp/repro-probe.mjs` mock `child_process.spawn`，模拟"子进程崩溃 + DetectorService.tick() 恰好 start"的时序：

```
修复前：start 后 1 个 → 崩溃后 tick 补 1 → restartTimer 到期再补 1 → 同时存活 3 个
修复后：start 后 1 个 → 崩溃后 tick 被挡住 → restartTimer 到期有序补 1 → 同时存活恒为 1
```

1. **P0 重启竞态（"越杀越多"的直接元凶）**：`isRunning()` 只看 `this.child`。进程崩溃后 `child` 被清空，但 `restartTimer` 已排队 3 秒后重启。`DetectorService.tick()` 每 3 秒调一次 `start()`，在这 3 秒空窗里看到 `isRunning()==false`，就又 `spawn()` 一个。于是"restartTimer 补一个 + tick 补一个"两条路径同时活着，每崩溃一次多积累一个孤儿 PowerShell——正是报告"杀1补2、杀2补3、每个1.3核"的机制。

2. **P1 探测频率偏高**：脚本每 1.5 秒全量 `EnumWindows` 一次。教学一体机上开着 EasiNote、多个 Electron 应用与 500+ 幽灵设备，单次枚举并不便宜。而消费端 `detector.tick()` 才 3 秒一轮、帧过期阈值 12 秒——1.5 秒一帧远超所需。

3. **P2 内存叠加**：8GB 单条内存本就见底，每个孤儿 PowerShell 又占几十 MB。修掉竞态 = 同时止住进程泄漏与内存泄漏。

## 三、改了什么（改动清单）

| 文件 | 改动 | 作用 |
|---|---|---|
| `src/main/window-probe.ts` | `isRunning()` 覆盖"重启等待期"（`child \|\| restartTimer`） | tick 在空窗期不再重复拉起，根治孤儿堆积 |
| 同上 | `start()` 幂等：有 child 或有 restartTimer 都直接返回；重置 `lastError` | 防止外部重复 start 制造第二个进程 |
| 同上 | `restartTimer` 回调加互斥：先清旧 timer，到期再确认 `!stopped && !child` 才 spawn | 双重启路径合并为单一有序路径 |
| 同上 | 探测帧间隔 1.5s → 2s（12s 过期阈值不变，仍有 6 帧余量） | 单进程 CPU 约降 25%，识别时效无损 |
| `tests/window-probe-lifecycle.test.mjs` | 新增 4 个回归用例（崩溃+重复start只留1个 / stop取消重启 / 帧间隔 / 源码护栏） | 钉死竞态，防回归 |

细线单击恢复、放映检测口径、隐藏规则等既有功能**一律不动**。

## 四、验证

- 复现脚本：修复前同时存活 3 个 → 修复后恒为 1 个
- 生命周期回归 4/4 通过；相关 `window-probe`/`detector` 测试全绿
- `tsc` 零错误；全量回归 **1631/1631 通过**（较 fix13 +4，即本次新增用例）

## 五、给用户的一线应急建议（无需等安装包）

报告里"老中医"已停止打地鼠，当前教学机可能仍有残留孤儿进程。安装 fix14 后重启即可根治；安装前可用下面命令一次性清理残留（只结束探测脚本进程，不碰 AiBAR 主程序与其它软件）：

```powershell
# 查看当前探测脚本进程数
Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'aibar-window-probe' } | Select ProcessId,CommandLine

# 一次性结束全部孤儿探测脚本（AiBAR 守护已修复，不会再无限补）
Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'aibar-window-probe' } | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
```

报告里的 P1 内存（加内存到 16GB 组双通道）、Windows Update 补更、VBS 关闭等属于硬件/系统层，不在本次软件修复范围，按报告建议另行安排。
