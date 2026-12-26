/**
 * 点球「即时现场事实」回归测试（fix14 口径）。
 *
 * 老师原话：「PPT放映后点球弹实验窗口，关闭PPT弹实况窗的问题仍然没有修复」，
 * 后来又追了一句：「你就检测一个进程就这么难？去修！」——并附了 WPS 放映窗口截图
 * 「WPS Presentation Slide Show - [第三章 2 磁感应强度 磁通量.pptx]」。
 *
 * fix12 把分流规则改对了（active || demoDetected），但喂给规则的 `getDetection()`
 * 是 3s 轮询缓存，还叠了退出放映 6s 去抖与探针帧 12s 有效期。规则没错，事实是旧的。
 * fix16 又把规则收紧成「认证程序 + 在上课」；本文件验的是**程序事实**这一半，
 * 所以下面的落点断言统一走「调试模式（只认程序、不看课表）」语境，
 * 让结果完全由 sampleNow() 的即时采样决定。
 * fix13 又错在「用窗口枚举否决进程信号」；fix14 定为：
 *   **放映类进程在 → ppt=true；进程全关 → ppt=false**，窗口层只做诊断增强。
 *
 * 这里不再只验「源码里有没有某个字符串」，而是**注入 Windows 现场**，
 * 直接跑 DetectorService.sampleNow()，把时间线钉死：
 *
 *   A. 放映中点球                      → demoDetected=true  → lab
 *   B. 退出放映但 WPS/PPT 进程还在     → demoDetected=true  → lab  ← 老师点名要修的
 *   C. 完全关掉放映类进程              → demoDetected=false → live
 *
 * 运行：npm run build 后 node --test tests/ball-tap-fresh.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const { DetectorService } = require(path.join(root, 'dist-electron', 'main', 'detector.js'));
const { ballTapTarget } = require(path.join(root, 'dist-electron', 'shared', 'ball-action.js'));

const MONITOR = { left: 0, top: 0, right: 1920, bottom: 1080, primary: true };

/** 真正铺满屏幕的 PPT 放映窗口（screenClass 是 findSlideshow 的高置信度类名） */
const SLIDESHOW_WINDOW = {
  handle: '1234', pid: 9999, process: 'POWERPNT.EXE', className: 'screenClass',
  title: '幻灯片放映', foreground: true, visible: true,
  left: 0, top: 0, right: 1920, bottom: 1080,
};

/** 退出放映后留下的 PowerPoint 编辑窗口：最大化但不铺满（留标题栏与功能区） */
const EDIT_WINDOW = {
  ...SLIDESHOW_WINDOW,
  className: 'PPTFrameClass',
  title: '第三章 2 磁感应强度 磁通量.pptx - PowerPoint', // 编辑态标题，不能含「放映」
  left: 0, top: 0, right: 1900, bottom: 1000,
};

function samplers(names, result) {
  return {
    listProcessNames: async () => names,
    probeWindows: async () => result,
  };
}

const okProbe = (windows) => ({ ok: true, windows, monitors: [MONITOR] });

/**
 * fix16：判据已改成「认证程序 + 在上课」。这些用例要钉死的是「程序事实」，
 * 所以用调试模式语境（只认程序、不看课表，inClass 故意传 false）把课表这一半摘掉，
 * 落点就完全由 sampleNow() 的即时结果决定。
 */
const tapInDebug = (programDetected) =>
  ballTapTarget({ activeModeOn: true, debugMode: true, inClass: false, programDetected });

/** 去掉注释行：文档里回顾旧实现不算残留代码 */
function onlyCode(src) {
  return src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
}

/** 把「缓存还停在上一态」这个真机条件造出来（去抖计数也故意没走完） */
function withStaleCache(d) {
  d.state = {
    ppt: true, seewoWhiteboard: false, seewoVisualizer: false,
    slideshow: true, probeOk: true,
  };
  d.exitStreak = 1;
  return d;
}

test('A) PPT 放映中点球：即时采样命中放映窗口 → 实验台', async () => {
  const d = new DetectorService(samplers(['POWERPNT.EXE'], okProbe([SLIDESHOW_WINDOW])));
  const fresh = await d.sampleNow();
  assert.equal(fresh.ppt, true, '放映窗口铺满显示器，此刻必须在演示');
  assert.equal(fresh.slideshow, true);
  assert.equal(fresh.probeOk, true);
  // 关键：即使 activeMode 六道门没全绿，只要现场在放东西就该进实验台
  assert.equal(tapInDebug(fresh.ppt), 'lab');
});

test('B) 退出放映但 PowerPoint 进程还在：仍判演示 → 实验台（fix14）', async () => {
  // 旧逻辑在这里拖 6s 去抖 / 被窗口枚举否决，导致老师「PPT 开着点球却弹实况窗」。
  // fix14：进程在即判演示；窗口层说是编辑窗口只影响 slideshow 诊断，不否决 ppt。
  const d = withStaleCache(
    new DetectorService(samplers(['POWERPNT.EXE'], okProbe([EDIT_WINDOW]))),
  );
  const fresh = await d.sampleNow();
  assert.equal(fresh.ppt, true, '放映类进程还开着，点球就该进实验台');
  assert.equal(fresh.slideshow, false, '编辑窗口不该被说成「正在放映」');
  assert.equal(fresh.probeOk, true);
  assert.equal(tapInDebug(fresh.ppt), 'lab');
  // 即时采样不写轮询状态机：自动门控仍由 tick() 自己管，两条时间线不打架
  assert.equal(d.getDetection().ppt, true, 'sampleNow 不该擅自改缓存状态');
});

test('B2) WPS 放映窗口标题：进程在 + 标题含 Slide Show → 实验台', async () => {
  // 老师截图里那个真实窗口：进程名 WPP.EXE / WPS.EXE，标题带 "WPS Presentation Slide Show"。
  const wpsWindow = {
    ...SLIDESHOW_WINDOW,
    process: 'WPP.EXE',
    className: 'WpsSlideShowClass',
    title: 'WPS Presentation Slide Show - [第三章 2 磁感应强度 磁通量.pptx]',
    left: 0, top: 0, right: 1900, bottom: 1000, // 几何不一定铺满，别靠它
  };
  for (const name of ['WPP.EXE', 'WPSPRESENTATION.EXE', 'WPS.EXE']) {
    const d = new DetectorService(samplers([name], okProbe([wpsWindow])));
    const fresh = await d.sampleNow();
    assert.equal(fresh.ppt, true, `${name} 在，就该判演示`);
    assert.equal(fresh.slideshow, true, 'Slide Show 标题应增强诊断');
    assert.equal(tapInDebug(fresh.ppt), 'lab');
  }
});

test('C) 完全关掉 PowerPoint：进程都没了 → 立即实况窗，且不跑窗口枚举', async () => {
  let probeCalls = 0;
  const d = withStaleCache(new DetectorService({
    listProcessNames: async () => [],
    probeWindows: async () => {
      probeCalls += 1;
      return okProbe([]);
    },
  }));
  const fresh = await d.sampleNow();
  assert.equal(fresh.ppt, false);
  assert.equal(fresh.slideshow, false);
  assert.equal(probeCalls, 0, '没有放映类进程时不该白跑一次 PowerShell');
  assert.equal(tapInDebug(fresh.ppt), 'live');
});

test('D) 缓存污染不影响即时事实：状态机停在 ppt=true，现采仍给 false', async () => {
  const d = withStaleCache(new DetectorService(samplers([], okProbe([]))));
  const fresh = await d.sampleNow();
  assert.equal(fresh.ppt, false, '即时采样必须回答「此刻」，不是「上次轮询」');
  assert.equal(d.getDetection().ppt, true, 'sampleNow 只读不写');
});

test('E) 探针不可用时回退进程判定，不让点球失去实验台入口', async () => {
  const d = new DetectorService(samplers(['POWERPNT.EXE'], { ok: false, windows: [], monitors: [] }));
  const fresh = await d.sampleNow();
  assert.equal(fresh.ppt, true, '与 tick() 的兜底口径一致：拿不到窗口层就信进程');
  assert.equal(fresh.slideshow, undefined);
  assert.equal(tapInDebug(fresh.ppt), 'lab');
});

test('F) 白板 / 展台随设置勾选，由进程名单即时给出', async () => {
  const d = new DetectorService(samplers(['EASINOTE.EXE', 'SEEWOLINK.EXE'], okProbe([])));
  const fresh = await d.sampleNow();
  assert.equal(fresh.ppt, false);
  assert.equal(fresh.seewoWhiteboard, true);
  assert.equal(fresh.seewoVisualizer, true);
});

test('结构：sampleNow 走一次性窗口枚举，且不经 hysteresis', () => {
  const src = read('src/main/detector.ts');
  const start = src.indexOf('async sampleNow()');
  const end = src.indexOf('  getLastSlideshow', start);
  assert.ok(start > 0 && end > start, 'sampleNow 方法定位失效');
  const body = onlyCode(src.slice(start, end));
  assert.ok(body.length > 300, 'sampleNow 方法切片失效');
  assert.match(body, /this\.samplers\.probeWindows\(\)/, '必须走一次性窗口枚举');
  assert.doesNotMatch(body, /applyHysteresis|nextPptState|exitStreak/, '即时采样不许套退出去抖');
  assert.doesNotMatch(body, /this\.probe\.latest\(\)/, '不许读常驻探针的 12s 轮询帧');
  assert.match(body, /SAMPLE_WIN_TIMEOUT_MS|SAMPLE_PROC_TIMEOUT_MS/, '必须有硬超时');

  const probe = read('src/main/window-probe.ts');
  const once = probe.slice(probe.indexOf('export async function probeWindows()'), probe.indexOf('takeFrames(buffer'));
  assert.match(once, /'-Once'/, '一次性枚举必须带 -Once，否则会挂成常驻循环');
});

test('接线：ball-tap 只认 sampleNow，不再读轮询缓存', () => {
  const ipc = read('src/main/ipc.ts');
  const branch = ipc.slice(ipc.indexOf("case 'ball-tap':"), ipc.indexOf("case 'close-lab':"));
  const code = onlyCode(branch);
  assert.match(code, /await deps\.detector\.sampleNow\(\)/);
  assert.doesNotMatch(code, /getDetection\(\)/, 'ball-tap 分支不许再读带去抖的缓存');
  assert.match(code, /ballTapTarget\(/);
});
