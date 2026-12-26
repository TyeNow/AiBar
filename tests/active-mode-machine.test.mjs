/**
 * R12 主动模式状态机。
 *
 * 用户原话「一点也没做」。核实：当时的 ActiveModeState 只有
 * {active, phase, subject, trigger, reason, questionDetected}，
 * 没有「检测到之后 → 点了 → 生成中 → 出结果 → 关闭/追问」这套流程。
 *
 * 这份测试守的是**流程**，不是状态字段：
 * - 13 个迁移各有一条正常路径
 * - 反例（不该发生的迁移）逐条断言 ignored，防止以后有人顺手放宽
 * - 七条不变量里可纯逻辑验证的四条
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const M = nodeRequire(path.join(here, '..', 'dist-electron', 'shared', 'active-mode-machine.js'));
const { reduce, INITIAL_STATE, TRIGGER_LOST_GRACE_MS, canListenVoice, canRunRecognition,
        filterAnswer, activeModeConsumesTap } = M;

/** 依次喂事件，返回最终状态 */
function run(events, from = INITIAL_STATE) {
  return events.reduce((s, e) => reduce(s, e).next, from);
}
const ON_CLASS = [{ type: 'modeEnabled', inClass: true }];
const READY = [...ON_CLASS, { type: 'triggerDetected', kind: 'ppt-slideshow' }];

test('① modeEnabled：OFF → ARMED / IN_CLASS', () => {
  assert.equal(reduce(INITIAL_STATE, { type: 'modeEnabled', inClass: false }).next.phase, 'ARMED');
  assert.equal(reduce(INITIAL_STATE, { type: 'modeEnabled', inClass: true }).next.phase, 'IN_CLASS');
});

test('② modeDisabled：任意状态 → OFF，且产出清角标+停语音', () => {
  for (const seq of [ON_CLASS, READY, [...READY, { type: 'teacherTap' }]]) {
    const r = reduce(run(seq), { type: 'modeDisabled' });
    assert.equal(r.next.phase, 'OFF');
    const types = r.effects.map((e) => e.type);
    assert.ok(types.includes('clearBadge') && types.includes('stopVoice'));
  }
});

test('③ lessonStart：ARMED → IN_CLASS', () => {
  const s = run([{ type: 'modeEnabled', inClass: false }]);
  assert.equal(reduce(s, { type: 'lessonStart' }).next.phase, 'IN_CLASS');
});

test('④ lessonEnd：任意 → ARMED，并清 DISMISSED', () => {
  const s = run([...READY, { type: 'teacherDismiss' }]);
  const r = reduce(s, { type: 'lessonEnd' });
  assert.equal(r.next.phase, 'ARMED');
  assert.equal(r.next.dismissedThisTrigger, false);
});

test('⑤ triggerDetected：IN_CLASS → READY，并广播就绪', () => {
  const r = reduce(run(ON_CLASS), { type: 'triggerDetected', kind: 'seewo-courseware' });
  assert.equal(r.next.phase, 'READY');
  assert.equal(r.next.trigger, 'seewo-courseware');
  assert.ok(r.effects.some((e) => e.type === 'announceReady'));
});

test('⑥ 不变量1：ARMED（非上课）检测到放映也不进 READY', () => {
  const s = run([{ type: 'modeEnabled', inClass: false }]);
  const r = reduce(s, { type: 'triggerDetected', kind: 'ppt-slideshow' });
  assert.equal(r.next.phase, 'ARMED');
  assert.equal(r.ignored, true);
});

test('⑦ triggerLost：3s 宽限内仍是 READY，过期才回 IN_CLASS', () => {
  const t0 = 100000;
  const s = run([...READY]);
  const lost = reduce(s, { type: 'triggerLost', at: t0 }).next;
  assert.equal(lost.phase, 'READY');

  const early = reduce(lost, { type: 'tick', at: t0 + 1000 });
  assert.equal(early.next.phase, 'READY', '1s 时不该回落');

  const late = reduce(lost, { type: 'tick', at: t0 + TRIGGER_LOST_GRACE_MS + 1 });
  assert.equal(late.next.phase, 'IN_CLASS', '超过宽限应回落');
});

test('⑧ 宽限内重新检测到 → 取消回落', () => {
  const t0 = 100000;
  const lost = reduce(run(READY), { type: 'triggerLost', at: t0 }).next;
  const back = reduce(lost, { type: 'triggerDetected', kind: 'ppt-slideshow' }).next;
  assert.equal(back.lostDeadline, null);
  assert.equal(reduce(back, { type: 'tick', at: t0 + 9999 }).next.phase, 'READY');
});

test('⑨ 不变量3：teacherTap 只在 READY 生效', () => {
  // 反例：IN_CLASS 下点击不该截屏
  const inClass = run(ON_CLASS);
  const r1 = reduce(inClass, { type: 'teacherTap' });
  assert.equal(r1.next.phase, 'IN_CLASS');
  assert.equal(r1.ignored, true);
  assert.ok(!r1.effects.some((e) => e.type === 'capture'), '不该产生截屏 effect');

  // 正例
  const r2 = reduce(run(READY), { type: 'teacherTap' });
  assert.equal(r2.next.phase, 'CAPTURING');
  assert.ok(r2.effects.some((e) => e.type === 'capture'));
});

test('⑩ captureDone / captureFail', () => {
  const cap = run([...READY, { type: 'teacherTap' }]);
  assert.equal(reduce(cap, { type: 'captureDone', imagePath: 'x.png' }).next.phase, 'ANALYZING');
  const fail = reduce(cap, { type: 'captureFail', reason: '权限不足' }).next;
  assert.equal(fail.phase, 'ERROR');
  assert.match(fail.lastError, /权限不足/);
});

test('⑪ analysisDone / analysisFail', () => {
  const ana = run([...READY, { type: 'teacherTap' }, { type: 'captureDone', imagePath: 'x' }]);
  const art = { kind: 'model', sourceAt: 1 };
  const done = reduce(ana, { type: 'analysisDone', artifact: art }).next;
  assert.equal(done.phase, 'RESULT');
  assert.deepEqual(done.lastArtifact, art);
  assert.equal(reduce(ana, { type: 'analysisFail', reason: '超时' }).next.phase, 'ERROR');
});

test('⑫ teacherDismiss：RESULT/READY → DISMISSED；本节点不再提示', () => {
  const res = run([...READY, { type: 'teacherTap' }, { type: 'captureDone', imagePath: 'x' },
                   { type: 'analysisDone', artifact: { kind: 'outline', sourceAt: 1 } }]);
  const dis = reduce(res, { type: 'teacherDismiss' }).next;
  assert.equal(dis.phase, 'DISMISSED');

  // 同一触发源再报，不该重新骚扰
  const again = reduce(dis, { type: 'triggerDetected', kind: 'ppt-slideshow' });
  assert.equal(again.next.phase, 'DISMISSED');
  assert.equal(again.ignored, true);

  // 换了一个触发源，可以重新提示
  const other = reduce(dis, { type: 'triggerDetected', kind: 'seewo-courseware' });
  assert.equal(other.next.phase, 'READY');
});

test('⑬ teacherFollowUp：RESULT → ANALYZING，带上下文', () => {
  const res = run([...READY, { type: 'teacherTap' }, { type: 'captureDone', imagePath: 'x' },
                   { type: 'analysisDone', artifact: { kind: 'diagram', sourceAt: 1 } }]);
  const r = reduce(res, { type: 'teacherFollowUp', text: '再细一点' });
  assert.equal(r.next.phase, 'ANALYZING');
  assert.equal(r.effects.find((e) => e.type === 'analyze')?.followUp, '再细一点');

  // 反例：不在 RESULT 时追问被忽略
  assert.equal(reduce(run(READY), { type: 'teacherFollowUp', text: 'x' }).ignored, true);
});

test('⑭ settingsChanged：不改业务状态（不变量13）', () => {
  for (const seq of [ON_CLASS, READY]) {
    const before = run(seq);
    const after = reduce(before, { type: 'settingsChanged' }).next;
    assert.deepEqual(after, before);
  }
});

test('⑮ 不变量7：失败可恢复 —— ERROR 后能重新开始', () => {
  const err = run([...READY, { type: 'teacherTap' }, { type: 'captureFail', reason: 'x' }]);
  assert.equal(err.phase, 'ERROR');
  const back = reduce(err, { type: 'lessonStart' }).next;
  assert.equal(back.phase, 'IN_CLASS', 'lessonStart 能把 ERROR 拉回来');
});

test('R20：语音三条件（2×2×2 = 8 种组合）', () => {
  let n = 0;
  for (const compatMode of [true, false]) {
    for (const inClass of [true, false]) {
      for (const userEnabled of [true, false]) {
        const got = canListenVoice({ compatMode, inClass, userEnabled });
        assert.equal(got, compatMode && inClass && userEnabled,
          `compat=${compatMode} inClass=${inClass} user=${userEnabled}`);
        n += 1;
      }
    }
  }
  assert.equal(n, 8);
});

test('R21：兼容模式识别只在上课时段；完整模式常开', () => {
  assert.equal(canRunRecognition({ compatMode: true, inClass: true }), true);
  assert.equal(canRunRecognition({ compatMode: true, inClass: false }), false);
  assert.equal(canRunRecognition({ compatMode: false, inClass: false }), true);
});

test('R12 不变量4：答案护栏 —— 好例保留，坏例拦截', () => {
  // 好例：过程性表述不该被拦
  for (const good of ['由勾股定理得 AB = 5', '先分解重力，再求合力方向', '把 P 点移到弧中点观察']) {
    assert.equal(filterAnswer(good).blocked, false, `误拦：${good}`);
  }
  // 坏例：结论性表述必须拦
  for (const bad of ['所以答案是 A', '正确答案是 C', '解得 x = 3', '故选 B', '最终结果是 12']) {
    const r = filterAnswer(bad);
    assert.equal(r.blocked, true, `漏拦：${bad}`);
    assert.ok(!r.text.includes('答案'), '拦截后不能把原文透出去');
  }
});

test('activeModeConsumesTap：只有 READY 之后的阶段才劫持点击', () => {
  assert.equal(activeModeConsumesTap(INITIAL_STATE), false);
  assert.equal(activeModeConsumesTap(run(ON_CLASS)), false, 'IN_CLASS 点击走普通球');
  assert.equal(activeModeConsumesTap(run(READY)), true, 'READY 点击进截屏');
});
