/**
 * 拖动时必须用 `setBounds`（带尺寸），不能用 `setPosition`。
 *
 * ## 这条测试守的是一个真机事故
 *
 * 老师报：「拖动过程中某一刻突然跳一下，然后再次拖动这个球就会往下掉」。
 *
 * 真机实测（transparent + resizable:false + 125% 缩放）：
 *   `setPosition` × 20  → 窗口高度 176 → **196**（每帧 +1，累积）
 *   `setBounds`（带尺寸）× 20 → 稳定 176
 *
 * 原因是 Windows 在 DPI 对齐时，对「只改位置」的调用会把高度向上取整，
 * 反复调用就一路累积。球贴在窗口底边（anchor=above），窗口每长 1px，
 * 球就被往下推 1px —— 拖动中看起来就是「缓慢下滑」，积累多了「跳一下」，
 * 而 `ballVisual` 也跟着错，于是「再次拖动往下掉」。
 *
 * ## 为什么用源码断言而不是行为测试
 *
 * 这个漂移是 **Windows + Electron 的原生行为**，mock 出来的窗口不会复现
 * （mock 的 setBounds/setPosition 只是记数字）。行为测试在这里必然是假绿。
 * 所以直接钉住「moveBall 的实现里不许出现 setPosition」——
 * 这是唯一能在纯逻辑层防住它的方式。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.join(here, '..', 'src', 'main', 'windows.ts'), 'utf8');

/** 截出 moveBall 方法的函数体（从签名到下一个同类缩进的方法定义） */
function extractMethod(name) {
  const start = src.indexOf(`  ${name}(`);
  assert.notEqual(start, -1, `没找到 ${name} 方法`);
  // 往后找第一个「两空格缩进 + 标识符(」的行作为下一个方法
  const rest = src.slice(start + 1);
  const endRel = rest.search(/\n  (?:private |public )?[a-zA-Z_]\w*\(/);
  return endRel === -1 ? rest : rest.slice(0, endRel);
}

test('moveBall 必须用 setBounds（带尺寸），否则窗口每帧 +1 累积膨胀', () => {
  const body = extractMethod('moveBall');
  assert.match(body, /setBounds\(/, 'moveBall 必须用 setBounds 把尺寸一并钉住');
  assert.doesNotMatch(
    body,
    /\.setPosition\(/,
    'moveBall 里不许出现 setPosition —— 它会让无框窗在 125% 缩放下每帧长 1px（已实测）',
  );
});

test('moveBall 的两个分支都带尺寸（细线态 / 自由态）', () => {
  const body = extractMethod('moveBall');
  const calls = body.match(/setBounds\([^)]*\)/g) ?? [];
  assert.ok(calls.length >= 2, `两个分支都应显式 call setBounds，实际找到 ${calls.length} 处`);
  for (const c of calls) {
    assert.match(c, /width/, `每个 setBounds 都要带 width：${c}`);
    assert.match(c, /height/, `每个 setBounds 都要带 height：${c}`);
  }
});
