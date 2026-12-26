/**
 * R23 + R13：诊断包里必须带「PPT 检测走的哪条判定路径」。
 *
 * ## 为什么这条值得单独测
 *
 * 老师反馈「它不识别 PPT」时，`ppt: false` 这一个布尔值完全无法定位：
 * 可能是进程真的没开、可能是开着但没全屏放映（R13 有意为之）、
 * 也可能是窗口探针被组策略禁掉后回退失败。
 * 三种原因的处理方式完全不同 —— 缺了这三列，支持只能靠猜。
 *
 * ## 为什么用假 detector 而不是真探测器
 *
 * 真探测器会跑 tasklist 与常驻子进程；诊断采集是纯数据组装，
 * 不该为了测一个字段把子进程生命周期拖进单测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const { collectDiagnostics } = nodeRequire(path.join(here, '..', 'dist-electron', 'main', 'diagnostics.js'));

/** 最小 store：诊断采集真正用到的只有这三个方法 */
const store = {
  getSettings: () => ({ activeMode: false }),
  listSessions: () => [],
  listNotes: () => [],
};

test('不传 detector：报告里不出现 detection 字段（老形状保持不变）', async () => {
  const report = await collectDiagnostics(store);
  assert.equal('detection' in report, false);
});

test('传 detector：三位判定路径都带上', async () => {
  const report = await collectDiagnostics(store, {
    getDetection: () => ({ ppt: true, seewoWhiteboard: false, seewoVisualizer: false, slideshow: true, probeOk: true }),
    getLastSlideshow: () => 'POWERPNT.EXE#1234 screenClass',
  });
  assert.deepEqual(report.detection, {
    ppt: true,
    seewoWhiteboard: false,
    seewoVisualizer: false,
    slideshow: true,
    probeOk: true,
    slideshowWindow: 'POWERPNT.EXE#1234 screenClass',
  });
});

test('探针没跑（slideshow/probeOk 缺失）时记为 null，不是 undefined', async () => {
  const report = await collectDiagnostics(store, {
    getDetection: () => ({ ppt: true, seewoWhiteboard: false, seewoVisualizer: false }),
  });
  assert.equal(report.detection.slideshow, null);
  assert.equal(report.detection.probeOk, null);
  assert.equal(report.detection.slideshowWindow, null);
});

test('detector 抛错：诊断照常产出，只是少这一块（诊断不能因为探测崩而整体失败）', async () => {
  const report = await collectDiagnostics(store, {
    getDetection: () => {
      throw new Error('探针崩了');
    },
  });
  assert.equal('detection' in report, false);
  assert.ok(report.appVersion, '其余字段仍然完整');
});

test('场景可区分：进程在但没放映 vs 探针不可用，两种报告不同', async () => {
  const notPresenting = await collectDiagnostics(store, {
    getDetection: () => ({ ppt: false, seewoWhiteboard: false, seewoVisualizer: false, slideshow: false, probeOk: true }),
  });
  const probeDead = await collectDiagnostics(store, {
    getDetection: () => ({ ppt: true, seewoWhiteboard: false, seewoVisualizer: false, slideshow: undefined, probeOk: false }),
  });
  assert.equal(notPresenting.detection.slideshow, false);
  assert.equal(notPresenting.detection.probeOk, true);
  assert.equal(probeDead.detection.probeOk, false);
  assert.equal(probeDead.detection.slideshow, null);
});
