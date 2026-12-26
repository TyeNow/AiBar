/**
 * R13：放映窗口检测。
 *
 * 这一组测试守的是「进程存在 ≠ 正在放映」这条判断：
 * ① 解析层要能吃掉被截断/格式不对的探针输出而不崩；
 * ② 几何判定要以**单块显示器**为单位（双屏时虚拟桌面宽度是两块之和，按整体比必漏）；
 * ③ 最大化但没全屏的编辑窗口必须**不**被认成放映；
 * ④ 探针失败必须 ok=false（调用方据此回退进程级判定，不能让主动模式彻底哑掉）。
 *
 * Valpha-fix14 口径修正：老师明确说「你就检测一个进程就这么难？去修！」。
 * 窗口层（findSlideshow / 类名 / 几何 / 标题）**只做诊断增强，不再决定 ppt**；
 * 放映类进程在即 ppt=true，进程没了即 ppt=false。下面 nextPptState 那组已按此重写。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const mod = nodeRequire(path.join(here, '..', 'dist-electron', 'main', 'window-probe.js'));
const { parseProbeDump, isFullscreenOnAnyMonitor, findSlideshow, probeWindows } = mod;

/** 一块 1920×1080 主屏 */
const M1 = { left: 0, top: 0, right: 1920, bottom: 1080, primary: true };
/** 第二块屏，右边接续（虚拟桌面宽 3840） */
const M2 = { left: 1920, top: 0, right: 3840, bottom: 1080, primary: false };

const PPT_SET = new Set(['POWERPNT.EXE']);
const WPS_SET = new Set(['WPP.EXE']);

function win(over) {
  return {
    handle: '1',
    pid: 100,
    process: 'POWERPNT.EXE',
    className: 'screenClass',
    left: 0,
    top: 0,
    right: 1920,
    bottom: 1080,
    foreground: true,
    visible: true,
    ...over,
  };
}

// ---------------- 解析 ----------------

test('parseProbeDump：正常两行窗口 + 两块显示器都解析出来', () => {
  const dump = [
    'W|1001|100|screenClass|0|0|1920|1080|1|1|POWERPNT',
    'W|1002|200|Chrome_WidgetWin_1|100|100|900|700|0|1|chrome',
    'M|0|0|1920|1080|1',
    'M|1920|0|3840|1080|0',
  ].join('\r\n');
  const { windows, monitors } = parseProbeDump(dump);
  assert.equal(windows.length, 2);
  assert.equal(monitors.length, 2);
  assert.equal(windows[0].className, 'screenClass');
  assert.equal(windows[0].process, 'POWERPNT');
  assert.equal(windows[0].foreground, true);
  assert.equal(windows[1].foreground, false);
  assert.equal(monitors[1].primary, false);
  assert.equal(monitors[1].left, 1920);
});

test('parseProbeDump：进程名统一大写（与 detector 名单同口径）', () => {
  const { windows } = parseProbeDump('W|1|9|x|0|0|800|600|0|1|powerpnt');
  assert.equal(windows[0].process, 'POWERPNT');
});

test('parseProbeDump：字段被截断的行整行丢弃，不猜', () => {
  const { windows } = parseProbeDump('W|1|9|x|0|0|800');
  assert.equal(windows.length, 0);
});

test('parseProbeDump：非数字坐标丢弃（编码乱掉时不产生 NaN 矩形）', () => {
  const { windows } = parseProbeDump('W|1|9|x|abc|0|800|600|0|1|p');
  assert.equal(windows.length, 0);
});

test('parseProbeDump：退化矩形（最小化窗口 right=left）丢弃', () => {
  const { windows } = parseProbeDump('W|1|9|x|0|0|0|0|0|0|p');
  assert.equal(windows.length, 0);
});

test('parseProbeDump：空串 / 非字符串不崩，返回空结构', () => {
  assert.deepEqual(parseProbeDump(''), { windows: [], monitors: [] });
  assert.deepEqual(parseProbeDump(null), { windows: [], monitors: [] });
});

test('parseProbeDump：未知前缀（脚本多打的日志）被忽略', () => {
  const { windows, monitors } = parseProbeDump('PS|warn\nW|1|9|x|0|0|800|600|0|1|p\nM|0|0|1920|1080|1');
  assert.equal(windows.length, 1);
  assert.equal(monitors.length, 1);
});

// ---------------- 几何判定 ----------------

test('isFullscreenOnAnyMonitor：完全吻合 → 命中', () => {
  assert.ok(isFullscreenOnAnyMonitor(win({}), [M1]));
});

test('isFullscreenOnAnyMonitor：偏差 10px 仍在容差内（1080×2%=21px）', () => {
  const w = win({ left: 10, top: 10, right: 1930, bottom: 1090 });
  assert.ok(isFullscreenOnAnyMonitor(w, [M1]));
});

test('isFullscreenOnAnyMonitor：最大化编辑窗口（少了一条标题栏+功能区）→ 不命中', () => {
  // 1920×1080 屏上最大化后大致 1936×1040（含边框），高度差 40px > 21px 容差
  const w = win({ left: -8, top: 0, right: 1928, bottom: 1040, className: 'PPTOOBJ' });
  assert.equal(isFullscreenOnAnyMonitor(w, [M1]), null);
});

test('isFullscreenOnAnyMonitor：双屏时按单块屏比，副屏全屏也命中', () => {
  const w = win({ left: 1920, top: 0, right: 3840, bottom: 1080 });
  const hit = isFullscreenOnAnyMonitor(w, [M1, M2]);
  assert.ok(hit);
  assert.equal(hit.left, 1920);
});

test('isFullscreenOnAnyMonitor：不可见窗口即使矩形吻合也不算', () => {
  assert.equal(isFullscreenOnAnyMonitor(win({ visible: false }), [M1]), null);
});

test('isFullscreenOnAnyMonitor：显示器列表为空 → 不命中（不假设屏幕尺寸）', () => {
  assert.equal(isFullscreenOnAnyMonitor(win({}), []), null);
});

// ---------------- findSlideshow ----------------

test('findSlideshow：全屏播放窗口 → 找到', () => {
  const w = findSlideshow([win({})], [M1], { processNames: PPT_SET });
  assert.ok(w);
  assert.equal(w.pid, 100);
});

test('findSlideshow：进程不在名单里 → 不认（Chrome 全屏看视频不该触发主动模式）', () => {
  const w = findSlideshow([win({ pid: 7, process: 'chrome', className: 'Chrome_WidgetWin_1' })], [M1], {
    processNames: PPT_SET,
  });
  assert.equal(w, null);
});

test('findSlideshow：WPS 放映进程名单独立生效', () => {
  const w = findSlideshow([win({ process: 'wpp.exe' })], [M1], { processNames: WPS_SET });
  assert.ok(w);
});

test('findSlideshow：自己的 pid 必须排除（实况窗极端情况下也可能铺满）', () => {
  const w = findSlideshow([win({ pid: 4242 })], [M1], {
    processNames: PPT_SET,
    selfPids: new Set([4242]),
  });
  assert.equal(w, null);
});

test('findSlideshow：只有编辑窗口（未放映）→ null，这是 R13 的核心诉求', () => {
  const editor = win({ className: 'PPTOOBJ', left: -8, top: 0, right: 1928, bottom: 1040 });
  assert.equal(findSlideshow([editor], [M1], { processNames: PPT_SET }), null);
});

test('findSlideshow：类名命中但几何差得多 → 仍然不认（类名不是免死金牌）', () => {
  const w = win({ left: 100, top: 100, right: 900, bottom: 700 });
  assert.equal(findSlideshow([w], [M1], { processNames: PPT_SET }), null);
});

test('findSlideshow：多个候选时优先返回类名命中的那个', () => {
  const a = win({ pid: 1, className: 'SomeFullscreenApp', left: 0, top: 0, right: 1920, bottom: 1080 });
  const b = win({ pid: 2, className: 'screenClass', left: 1920, top: 0, right: 3840, bottom: 1080 });
  const hit = findSlideshow([a, b], [M1, M2], { processNames: PPT_SET });
  assert.equal(hit.pid, 2);
});

// ---------------- 探针本体 ----------------

test('probeWindows：调用永不 throw，失败时返回 ok=false 作为回退信号', async () => {
  const r = await probeWindows();
  assert.equal(typeof r.ok, 'boolean');
  assert.ok(Array.isArray(r.windows));
  assert.ok(Array.isArray(r.monitors));
  // 非 Windows 或没 powershell 时必须明确标失败，让 detector 回退
  if (!r.ok) assert.equal(r.monitors.length, 0);
});

// ---------------- ppt 门控（fix14：只看进程，窗口层仅诊断） ----------------

const detectorMod = nodeRequire(path.join(here, '..', 'dist-electron', 'main', 'detector.js'));
const { nextPptState, PPT_NAMES } = detectorMod;

test('fix14：放映类进程名单覆盖 PowerPoint 与 WPS 演示', () => {
  for (const n of ['POWERPNT.EXE', 'WPP.EXE', 'WPSPRESENTATION.EXE', 'WPS.EXE']) {
    assert.ok(PPT_NAMES.has(n), `${n} 必须算放映类进程`);
  }
});

test('nextPptState：进程没了立即退，不等确认', () => {
  const r = nextPptState({ ppt: true, exitStreak: 0 }, false, undefined);
  assert.equal(r.ppt, false);
  assert.equal(r.exitStreak, 0);
});

test('nextPptState：看到放映窗口立即生效（按 F5 就该有反应）', () => {
  const r = nextPptState({ ppt: false, exitStreak: 0 }, true, true);
  assert.equal(r.ppt, true);
});

test('nextPptState：探针不可用时回退进程判定（ppt 仍为 true）', () => {
  const r = nextPptState({ ppt: false, exitStreak: 0 }, true, undefined);
  assert.equal(r.ppt, true);
});

test('fix14：退出放映但进程还在 → ppt 仍为 true（窗口层不否决进程）', () => {
  // 老师点名要修的场景：WPS/PPT 仍在运行、只是回到编辑窗口，点球必须照进实验台。
  const r = nextPptState({ ppt: true, exitStreak: 0 }, true, false);
  assert.equal(r.ppt, true, '进程在即判演示，别再拿「没看到放映窗口」把它否掉');
  assert.equal(r.exitStreak, 0, '退出去抖已删除，不再累计');
});

test('fix14：窗口枚举说没放映，也不改变进程结论（诊断与裁决分离）', () => {
  for (const winFlag of [false, undefined, true]) {
    const r = nextPptState({ ppt: false, exitStreak: 3 }, true, winFlag);
    assert.equal(r.ppt, true, `slideshow=${winFlag} 时仍应信进程`);
    assert.equal(r.exitStreak, 0);
  }
});

test('fix14：进程不在时，即使窗口层误报放映也不自我唤醒', () => {
  let s = { ppt: true, exitStreak: 0 };
  for (let i = 0; i < 5; i += 1) s = nextPptState(s, false, true);
  assert.equal(s.ppt, false, '进程关了就该回实况窗');
  assert.equal(s.exitStreak, 0);
});

// ---------------- 切帧（常驻探针的流式输出） ----------------

const { takeFrames } = mod;

test('takeFrames：没有结束标记时整段留作剩余，不产出半帧', () => {
  const r = takeFrames('W|1|9|x|0|0|800|600|0|1|p\n');
  assert.equal(r.frames.length, 0);
  assert.ok(r.rest.includes('W|1|'));
});

test('takeFrames：一帧 + 半帧，只吐完整那帧', () => {
  const r = takeFrames('W|1|9|x|0|0|800|600|0|1|p\n#END#\nW|2|9|y|0|0|800');
  assert.equal(r.frames.length, 1);
  assert.ok(r.frames[0].startsWith('W|1|'));
  assert.ok(r.rest.startsWith('W|2|'), '半帧要留在 rest 里等下一次拼');
});

test('takeFrames：一次到达两帧全能切出来', () => {
  const r = takeFrames('A#END#\nB#END#\n');
  assert.deepEqual(r.frames, ['A', 'B']);
  assert.equal(r.rest, '');
});

test('takeFrames：CRLF 分隔也要吃掉换行', () => {
  const r = takeFrames('A#END#\r\nB#END#\r\n');
  assert.deepEqual(r.frames, ['A', 'B']);
});

test('takeFrames：空串安全', () => {
  assert.deepEqual(takeFrames(''), { frames: [], rest: '' });
});
