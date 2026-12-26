/**
 * 主动模式状态机单测（V1.6 回归审查）。
 *
 * 说明：src/main/active-mode.ts 只 import 类型，编译产物 dist-electron/main/active-mode.js
 * 不依赖 electron 运行时，可在纯 Node 里 require 并用 mock 断言（QA 要求：能单测就真单测）。
 *
 * 运行：npm run build 后执行  node --test tests/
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

// ============ 测试替身 ============

/** 最小可用的 ClassIslandClient 替身（只需 on / getStatus） */
function makeClassIsland(status = { phase: 'on-class', subject: 'math' }) {
  const handlers = [];
  let current = status;
  return {
    handlers,
    on: (_evt, cb) => {
      handlers.push(cb);
      return () => {
        const i = handlers.indexOf(cb);
        if (i >= 0) handlers.splice(i, 1);
      };
    },
    getStatus: () => current,
    setStatus(next) {
      current = next;
      for (const cb of [...handlers]) cb(current);
    },
  };
}

/** 最小可用的 DetectorService 替身（只需 on / getDetection） */
function makeDetector(detection = { seewoWhiteboard: false, ppt: false, seewoVisualizer: false }) {
  const handlers = [];
  let current = detection;
  return {
    handlers,
    on: (_evt, cb) => {
      handlers.push(cb);
      return () => {
        const i = handlers.indexOf(cb);
        if (i >= 0) handlers.splice(i, 1);
      };
    },
    getDetection: () => current,
    setDetection(next) {
      current = next;
      for (const cb of [...handlers]) cb(current);
    },
  };
}

/** 基础 settings：默认开启主动模式、开启检测、math=always */
function baseSettings(overrides = {}) {
  return {
    activeMode: true,
    detectBoardEnabled: true,
    activeSubjectModes: { math: 'always' },
    ...overrides,
  };
}

/** 组装被测对象；settings 可由函数返回以模拟脏数据 / 抛错 */
function setup(settingsFactory = () => baseSettings(), status, detection) {
  const cs = makeClassIsland(status);
  const det = makeDetector(detection);
  const svc = new ActiveModeService(settingsFactory, cs, det);
  return { svc, cs, det };
}

// ============ 用例 ============

test('always + on-class + math → active=true（happy path）', () => {
  const { svc } = setup();
  svc.refresh();
  const s = svc.getState();
  assert.equal(s.active, true);
  assert.equal(s.subject, 'math');
  assert.equal(s.trigger, 'always');
  assert.equal(s.reason, '主动模式已启用');
});

test('activeMode=false → 不 active，reason 为「未开启主动模式」', () => {
  const { svc } = setup(() => baseSettings({ activeMode: false }));
  svc.refresh();
  const s = svc.getState();
  assert.equal(s.active, false);
  assert.equal(s.reason, '未开启主动模式');
});

test('phase=breaking（非上课）→ 不 active', () => {
  const { svc } = setup(
    () => baseSettings(),
    { phase: 'breaking', subject: 'math' },
  );
  svc.refresh();
  const s = svc.getState();
  assert.equal(s.active, false);
  assert.equal(s.reason, '不在上课状态');
});

test('非法 phase（脏快照）→ 回落 disconnected 且不 active', () => {
  const { svc } = setup(
    () => baseSettings(),
    { phase: 'on_class_typo', subject: 'math' },
  );
  svc.refresh();
  const s = svc.getState();
  assert.equal(s.phase, 'disconnected');
  assert.equal(s.active, false);
});

test('subject=null → 不 active，reason 为「未识别到当前科目」', () => {
  const { svc } = setup(
    () => baseSettings(),
    { phase: 'on-class', subject: null },
  );
  svc.refresh();
  const s = svc.getState();
  assert.equal(s.active, false);
  assert.equal(s.reason, '未识别到当前科目');
});

test('检测型触发 math=ppt：detection.ppt=true → active', () => {
  const { svc } = setup(
    () => baseSettings({ activeSubjectModes: { math: 'ppt' } }),
    undefined,
    { seewoWhiteboard: false, ppt: true, seewoVisualizer: false },
  );
  svc.refresh();
  const s = svc.getState();
  assert.equal(s.active, true);
  assert.equal(s.trigger, 'ppt');
  assert.equal(s.reason, '检测到 PPT 打开，主动模式已启用');
});

test('ClassIsland 不可用时，希沃白板、PPT、视频展台检测分别独立触发', () => {
  const cases = [
    ['seewoWhiteboard', 'seewo-whiteboard'],
    ['ppt', 'ppt'],
    ['seewoVisualizer', 'seewo-visualizer'],
  ];
  for (const [key, trigger] of cases) {
    const detection = { seewoWhiteboard: false, ppt: false, seewoVisualizer: false, [key]: true };
    const { svc } = setup(() => baseSettings(), { phase: 'disconnected', subject: null, presence: false }, detection);
    svc.refresh();
    assert.equal(svc.getState().active, true, `${key} should activate without ClassIsland`);
    assert.equal(svc.getState().trigger, trigger);
    assert.equal(svc.getState().subject, null);
  }
});

test('ClassIsland 有效但非上课时仍不因检测源触发', () => {
  const { svc } = setup(
    () => baseSettings(),
    { phase: 'breaking', subject: 'math', presence: true },
    { seewoWhiteboard: false, ppt: true, seewoVisualizer: false },
  );
  svc.refresh();
  assert.equal(svc.getState().active, false);
  assert.equal(svc.getState().reason, '不在上课状态');
});

test('仅 ClassIsland 进程存在但状态不可用时仍按程序检测触发', () => {
  const { svc } = setup(() => baseSettings(),
    { presence: true, phase: 'disconnected', subject: 'math' },
    { seewoWhiteboard: false, ppt: true, seewoVisualizer: false });
  svc.refresh();
  assert.equal(svc.getState().active, true);
  assert.equal(svc.getState().subject, null);
});

test('无课堂状态且关闭检测时不误启用，原因可解释', () => {
  const { svc } = setup(() => baseSettings({ detectBoardEnabled: false }),
    { presence: false, phase: 'disconnected', subject: null },
    { seewoWhiteboard: false, ppt: true, seewoVisualizer: false });
  svc.refresh();
  assert.equal(svc.getState().active, false);
  assert.match(svc.getState().reason, /程序检测已关闭/);
});

test('有效课堂状态无科目或课间无科目时，不绕过科目与相位约束', () => {
  for (const phase of ['on-class', 'breaking', 'after-school']) {
    const { svc } = setup(() => baseSettings(), { presence: true, phase, subject: null },
      { seewoWhiteboard: true, ppt: true, seewoVisualizer: true });
    svc.refresh();
    assert.equal(svc.getState().active, false);
    assert.equal(svc.getState().reason, phase === 'on-class' ? '未识别到当前科目' : '不在上课状态');
  }
});

test('无 ClassIsland 时检测源退出后自动待命，许可否决仍生效', () => {
  const { svc, det } = setup(() => baseSettings(),
    { presence: false, phase: 'disconnected', subject: null },
    { seewoWhiteboard: false, ppt: true, seewoVisualizer: false });
  svc.refresh();
  assert.equal(svc.getState().active, true);
  svc.setLessonConsentReader(() => 'denied');
  assert.equal(svc.getState().active, false);
  assert.match(svc.getState().reason, /今天这个科目已选择不使用/);
  svc.setLessonConsentReader(null);
  assert.equal(svc.getState().active, true);
  det.setDetection({ seewoWhiteboard: false, ppt: false, seewoVisualizer: false });
  assert.equal(svc.getState().active, false);
  assert.match(svc.getState().reason, /等待检测到/);
});

test('检测型触发 math=ppt：detection.ppt=false → 不 active（等待中）', () => {
  const { svc } = setup(
    () => baseSettings({ activeSubjectModes: { math: 'ppt' } }),
    undefined,
    { seewoWhiteboard: false, ppt: false, seewoVisualizer: false },
  );
  svc.refresh();
  const s = svc.getState();
  assert.equal(s.active, false);
  assert.equal(s.reason, '未检测到 PPT，等待中');
});

test('detectBoardEnabled=false 时检测型触发视为直接启用', () => {
  const { svc } = setup(
    () => baseSettings({ activeSubjectModes: { math: 'ppt' }, detectBoardEnabled: false }),
    undefined,
    { seewoWhiteboard: false, ppt: false, seewoVisualizer: false },
  );
  svc.refresh();
  assert.equal(svc.getState().active, true);
});

test('trigger=off → 不 active', () => {
  const { svc } = setup(
    () => baseSettings({ activeSubjectModes: { math: 'off' } }),
  );
  svc.refresh();
  const s = svc.getState();
  assert.equal(s.active, false);
  assert.equal(s.reason, '当前科目触发为「关闭」');
});

test('activeSubjectModes 缺失（旧配置）→ 不 active 且不抛异常', () => {
  const { svc } = setup(() => {
    const s = baseSettings();
    delete s.activeSubjectModes;
    return s;
  });
  assert.doesNotThrow(() => svc.refresh());
  const st = svc.getState();
  assert.equal(st.active, false);
  assert.equal(st.trigger, null);
  assert.equal(st.reason, '当前科目未配置触发方式');
});

test('activeSubjectModes 为非法类型（字符串/数字）→ 不 active 且不抛异常', () => {
  for (const bad of ['not-an-object', 42, [], null]) {
    const { svc } = setup(() => baseSettings({ activeSubjectModes: bad }));
    assert.doesNotThrow(() => svc.refresh(), `输入 ${JSON.stringify(bad)} 不应抛异常`);
    assert.equal(svc.getState().active, false, `输入 ${JSON.stringify(bad)} 不应 active`);
  }
});

test('科目触发值非法（脏设置）→ trigger=null，回落不 active', () => {
  const { svc } = setup(() => baseSettings({ activeSubjectModes: { math: 'weird-mode' } }));
  svc.refresh();
  const s = svc.getState();
  assert.equal(s.trigger, null);
  assert.equal(s.active, false);
});

test('readSettings 抛错 → recompute 内部兜底，不冒泡到主进程', () => {
  const { svc } = setup(() => {
    throw new Error('store 损坏');
  });
  assert.doesNotThrow(() => svc.refresh());
  // 异常时保持既有状态（初始态）
  assert.equal(svc.getState().active, false);
});

test('classisland / detector 变更事件会驱动重算', () => {
  const { svc, cs, det } = setup(
    () => baseSettings({ activeSubjectModes: { math: 'ppt' } }),
    undefined,
    { seewoWhiteboard: false, ppt: false, seewoVisualizer: false },
  );
  svc.refresh();
  assert.equal(svc.getState().active, false);

  cs.setStatus({ phase: 'on-class', subject: 'math' }); // 无实质变化
  det.setDetection({ seewoWhiteboard: false, ppt: true, seewoVisualizer: false });
  assert.equal(svc.getState().active, true, 'detector change 后应重算为 active');

  det.setDetection({ seewoWhiteboard: false, ppt: false, seewoVisualizer: false });
  assert.equal(svc.getState().active, false, '再次变更后应重算为不 active');
});

test('getState 返回快照拷贝，外部篡改不影响内部状态', () => {
  const { svc } = setup();
  svc.refresh();
  const a = svc.getState();
  a.active = false;
  a.subject = 'chinese';
  assert.equal(svc.getState().active, true);
  assert.equal(svc.getState().subject, 'math');
});

test('仅在状态真正变化时广播（连续重复 refresh 不重复 emit）', () => {
  const { svc } = setup();
  let count = 0;
  svc.on('change', () => {
    count += 1;
  });
  svc.refresh();
  const after1 = count;
  svc.refresh();
  svc.refresh();
  assert.equal(count, after1, '状态未变化时不应重复广播');
  assert.ok(after1 >= 1, '首次重算为 active 应广播至少一次');
});

test('监听器回调抛错不影响状态机与其他监听器', () => {
  const { svc } = setup();
  const seen = [];
  svc.on('change', () => {
    throw new Error('渲染层回调炸了');
  });
  svc.on('change', (s) => seen.push(s.active));
  assert.doesNotThrow(() => svc.refresh());
  assert.deepEqual(seen, [true], '第二个监听器仍应收到广播');
});

test('markQuestionDetected 去重：相同值重复设置只广播一次', () => {
  const { svc } = setup();
  let count = 0;
  svc.on('change', () => {
    count += 1;
  });
  svc.refresh();
  const base = count;
  svc.markQuestionDetected(true);
  svc.markQuestionDetected(true);
  assert.equal(count, base + 1, '重复设置相同值不应重复广播');
  svc.markQuestionDetected(false);
  assert.equal(count, base + 2);
});

test('dispose 后上游事件不再驱动重算，且重复 dispose 安全', () => {
  const { svc, det } = setup(
    () => baseSettings({ activeSubjectModes: { math: 'ppt' } }),
    undefined,
    { seewoWhiteboard: false, ppt: false, seewoVisualizer: false },
  );
  svc.refresh();
  svc.dispose();
  det.setDetection({ seewoWhiteboard: false, ppt: true, seewoVisualizer: false });
  assert.equal(svc.getState().active, false, 'dispose 后不应再被上游事件驱动');
  assert.doesNotThrow(() => svc.dispose());
});

test('上游退订函数抛错时 dispose 仍能完成', () => {
  const cs = makeClassIsland();
  const det = makeDetector();
  const svc = new ActiveModeService(() => baseSettings(), cs, det);
  // 覆盖退订函数为抛错版本
  svc.unsubscribes.length = 0;
  svc.unsubscribes.push(() => {
    throw new Error('退订失败');
  });
  assert.doesNotThrow(() => svc.dispose());
});
