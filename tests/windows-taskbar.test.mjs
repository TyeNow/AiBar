/**
 * R17：任务栏里只能出现实况窗，不能出现球 / 迷你条 / 便签 / 许可窗。
 *
 * ## 为什么用源码断言
 *
 * 「窗口有没有任务栏按钮」是 Windows 的窗口样式行为，mock 出来的 BrowserWindow
 * 只会把 skipTaskbar 记成一个字段，永远测不出老师面前那排按钮长什么样。
 * 真正能在这里守住的，是**配置口径**：只有实况窗允许占任务栏。
 *
 * ## 这条测试守的是什么
 *
 * V1.0.0-alpha 之前所有窗口统一 `skipTaskbar: true` —— 老师把实况窗最小化之后
 * 就再也找不回来了（任务栏没有按钮，Alt+Tab 里也没有）。R17 要的是：
 * 实况窗是「老师会主动切回来的主界面」，必须在任务栏；其余是贴在桌面上的零件，不该占位。
 *
 * 反过来的风险同样要防：如果把球也放上任务栏，老师会看到两个 AiBAR 图标
 * （托盘一个 + 任务栏一个），而且球是 96×96 的透明窗，任务栏预览会是一片空白 ——
 * 比没有按钮更糟。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.join(here, '..', 'src', 'main', 'windows.ts'), 'utf8');
/**
 * fix4：只取**真实代码行**做静态断言。
 * 这轮在 windows.ts 里写了多行中文注释解释「为什么只有 live 受控」，
 * 注释里的 `skipTaskbar:false` 只是说明文字，不该被计数当成第二处配置。
 */
const codeLines = src
  .split('\n')
  .filter((l) => !/^\s*(\*|\/\/)/.test(l))
  .join('\n');

test('fix4/fix5/fix8：设置只管实况窗；实验台边栏不占任务栏', () => {
  /**
   * 口径沿革（产品语义没变，是实验台的形态变了）：
   * - fix4：`liveShowInTaskbar` 的作用对象**只有 live**，这条至今不变；
   * - fix5：lab 是"有原生边框、可缩放、要反复切回来"的大工作窗 → 恒进任务栏；
   * - **fix8：lab 改成 PPT 边栏**（无边框浮层、点球随时唤出）→ 它不再是"要在 Alt+Tab
   *   里找回来"的独立工作窗，留在任务栏反而多出一个图标、和球抢入口。所以回到 true。
   *
   * 不变的纪律：除了 live，任何窗口都**不许**受这个开关影响。
   */
  assert.match(
    codeLines,
    /skipTaskbar:\s*role\s*===\s*'lab'\s*\?\s*true\s*:\s*role\s*===\s*'live'\s*\?\s*this\.store\.getSettings\(\)\.liveShowInTaskbar\s*===\s*false\s*:\s*true/,
    '开关只能作用于 live；lab 是边栏，不进任务栏',
  );
  assert.match(codeLines, /const isLab = role === 'lab'/, 'lab 分支必须集中在一个布尔量上，不能散落特判');
  assert.doesNotMatch(codeLines, /skipTaskbar:\s*false\s*,/, '不许再出现第二处「写死进任务栏」的配置');
});

test('只有一个窗口类型能占任务栏（防止有人顺手把 ball 也放上去）', () => {
  const hits = codeLines.match(/skipTaskbar:\s*[^,\n]+/g) ?? [];
  assert.equal(hits.length, 1, `makeWindow 里应只有一处 skipTaskbar 配置，实际 ${hits.length} 处：${hits.join(' | ')}`);
  assert.ok(hits[0].includes("'live'"), `唯一那处必须和 live 相关，实际是「${hits[0]}」`);
  assert.ok(hits[0].includes('liveShowInTaskbar'), 'fix4：必须是可配置的，不是写死');
});

test('实况窗 / 实验台都可最小化（否则任务栏按钮点了没反应）', () => {
  assert.match(
    src,
    /minimizable:\s*role\s*===\s*'live'\s*\|\|\s*isLab/,
    'skipTaskbar 放开了、minimizable 还是 false 的话，任务栏按钮的"最小化"是死的',
  );
});

test('球窗仍然是 screen-saver 层级（R13 时代修好的，别被顺手改回去）', () => {
  assert.match(src, /setAlwaysOnTop\(true,\s*'screen-saver'\)/, '球窗必须压在 PPT 全屏放映之上');
});
