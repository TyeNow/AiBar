/**
 * N07 触发方式多选（主进程侧）单测。
 *
 * 只测「新增的多选口径」与「旧字段兼容」两件事，其余行为由已有的
 * tests/active-mode.test.mjs 守着（那份一个字都没改，仍是旧口径的回归网）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { ActiveModeService } = require(
  path.join(here, '..', 'dist-electron', 'main', 'active-mode.js'),
);

function makeClassIsland(status = { phase: 'on-class', subject: 'math' }) {
  let current = status;
  return {
    on: () => () => {},
    getStatus: () => current,
  };
}

function makeDetector(detection) {
  return { on: () => () => {}, getDetection: () => detection };
}

const NONE = { seewoWhiteboard: false, ppt: false, seewoVisualizer: false };

/** settings 默认：开主动模式、开检测、旧字段留一个 math=always（新用例会覆盖掉） */
function settings(overrides = {}) {
  return {
    activeMode: true,
    detectBoardEnabled: true,
    activeSubjectModes: { math: 'ppt' },
    ...overrides,
  };
}

function run(settingsFactory, detection) {
  const svc = new ActiveModeService(
    settingsFactory,
    makeClassIsland({ phase: 'on-class', subject: 'math' }),
    makeDetector(detection),
  );
  svc.refresh();
  return svc;
}

test('多选：勾了 PPT + 白板，检测到 PPT → 触发（任一命中即可）', () => {
  const svc = run(
    () => settings({ activeSubjectTriggers: { math: ['ppt', 'seewo-whiteboard'] } }),
    { ...NONE, ppt: true },
  );
  const s = svc.getState();
  assert.equal(s.active, true);
  assert.equal(s.trigger, 'ppt');
  assert.match(s.reason, /检测到 PPT 打开/);
});

test('多选：两个源同时命中 → 按固定优先级报白板（与状态机口径一致）', () => {
  const svc = run(
    () => settings({ activeSubjectTriggers: { math: ['ppt', 'seewo-whiteboard'] } }),
    { seewoWhiteboard: true, ppt: true, seewoVisualizer: false },
  );
  assert.equal(svc.getState().active, true);
  assert.equal(svc.getState().trigger, 'seewo-whiteboard');
});

test('多选：勾了两个但都没检测到 → 不触发，理由说清「勾了哪几个」', () => {
  const svc = run(
    () => settings({ activeSubjectTriggers: { math: ['ppt', 'seewo-whiteboard'] } }),
    NONE,
  );
  const s = svc.getState();
  assert.equal(s.active, false);
  assert.equal(s.trigger, 'seewo-whiteboard', '等待时报告优先级最高的一个，保证文案稳定');
  assert.equal(s.reason, '未检测到选中的检测源（希沃白板、PPT），等待中');
});

test('多选：一个都没勾（[]）→ 不触发，文案是「未选择」而不是「未配置」', () => {
  const svc = run(() => settings({ activeSubjectTriggers: { math: [] } }), { ...NONE, ppt: true });
  const s = svc.getState();
  assert.equal(s.active, false);
  assert.equal(s.trigger, null);
  assert.equal(s.reason, '当前科目未选择触发方式');
});

test('新字段优先：旧字段是 ppt、新字段只勾展台 → 只认展台', () => {
  const svc = run(
    () =>
      settings({
        activeSubjectModes: { math: 'ppt' },
        activeSubjectTriggers: { math: ['seewo-visualizer'] },
      }),
    { ...NONE, ppt: true },
  );
  const s = svc.getState();
  assert.equal(s.active, false, '勾的是展台，PPT 在放映不该触发');
  assert.equal(s.trigger, 'seewo-visualizer');
  assert.equal(s.reason, '未检测到希沃视频展台，等待中');
});

test('旧字段 always 兼容：仍然「上课就触发」，不要求检测', () => {
  const svc = run(() => settings({ activeSubjectModes: { math: 'always' } }), NONE);
  const s = svc.getState();
  assert.equal(s.active, true);
  assert.equal(s.trigger, 'always');
  assert.equal(s.reason, '主动模式已启用');
});

test('关闭检测开关时，多选勾了检测源也直接触发（沿用旧口径，且不撒谎说「检测到」）', () => {
  const svc = run(
    () =>
      settings({
        detectBoardEnabled: false,
        activeSubjectTriggers: { math: ['ppt', 'seewo-whiteboard'] },
      }),
    NONE,
  );
  const s = svc.getState();
  assert.equal(s.active, true);
  assert.equal(s.reason, '主动模式已启用（程序检测已关闭，按科目设置直接启用）');
});

test('getDiagSeed：把运行时快照交给自检面板（红灯样本：勾白板、检测到 PPT）', () => {
  const svc = run(
    () => settings({ activeSubjectTriggers: { math: ['seewo-whiteboard'] } }),
    { seewoWhiteboard: false, ppt: true, seewoVisualizer: false, slideshow: true, probeOk: true },
  );
  const seed = svc.getDiagSeed(false);
  assert.equal(seed.activeModeOn, true);
  assert.equal(seed.classIslandOk, true);
  assert.equal(seed.inClass, true);
  assert.deepEqual(seed.triggers, ['seewo-whiteboard']);
  assert.equal(seed.detectedSource, 'ppt-slideshow');
  assert.equal(seed.slideshow, true);
  assert.equal(seed.probeOk, true);
  assert.equal(seed.compatMode, false);
  assert.equal(seed.voiceOk, false, '没开语音就不该报可用');
});
