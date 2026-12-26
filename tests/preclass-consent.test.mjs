/**
 * N09：课前预授权（上课前 N 分钟）。
 *
 * 用户原话三连：「课前两分钟不弹；开了授权就不弹；检测不到就不弹」。
 * 这组测试守的就是第一条——**时刻必须是"上课前"而不是"下课前"**，
 * 以及「不看有没有检测到 PPT」「全局授权不豁免」这两条结构约束
 * （后两条在 ipc 接线层，这里用纯函数把判定部分钉住）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const mod = nodeRequire(path.join(here, '..', 'dist-electron', 'main', 'lesson-consent.js'));
const { resolveClassStart, shouldAskLessonConsent, normalizeMinutesToClassStart } = mod;

/** 一份典型作息：第 1 节 08:00-08:45，第 2 节 08:55-09:40，第 3 节 10:00-10:45 */
const POINTS = [
  { index: 1, start: '08:00', end: '08:45' },
  { index: 2, start: '08:55', end: '09:40' },
  { index: 3, start: '10:00', end: '10:45' },
];

const at = (h, m, s = 0) => new Date(2026, 10, 4, h, m, s);

// ---------------- resolveClassStart ----------------

test('resolveClassStart：课间时能算出距下一节还有几分钟', () => {
  const r = resolveClassStart(POINTS, at(8, 46));
  assert.equal(r.lessonIndex, 2);
  assert.equal(r.minutesToClassStart, 9); // 08:46 → 08:55
});

test('resolveClassStart：整点边界（08:55:00）该节已开始，指向再下一节', () => {
  const r = resolveClassStart(POINTS, at(8, 55, 0));
  assert.equal(r.lessonIndex, 3, '08:55 已经开课，下一节应指向第 3 节');
});

test('resolveClassStart：向上取整（8:53:30 → 2 分钟，不是 1）', () => {
  const r = resolveClassStart(POINTS, at(8, 53, 30));
  assert.equal(r.minutesToClassStart, 2);
});

test('resolveClassStart：全部课程都已开始 → null（不猜）', () => {
  const r = resolveClassStart(POINTS, at(11, 30));
  assert.equal(r.minutesToClassStart, null);
  assert.equal(r.lessonIndex, 0);
});

test('resolveClassStart：空课表 / 脏数据不崩', () => {
  assert.equal(resolveClassStart([], at(8, 0)).minutesToClassStart, null);
  assert.equal(resolveClassStart(null, at(8, 0)).minutesToClassStart, null);
  assert.equal(resolveClassStart([{ index: 1, start: 'oops', end: '08:45' }], at(8, 0)).minutesToClassStart, null);
});

// ---------------- normalizeMinutesToClassStart ----------------

test('normalizeMinutesToClassStart：undefined/null 都当"没给"（这是课前分支的开关）', () => {
  assert.equal(normalizeMinutesToClassStart(undefined), null);
  assert.equal(normalizeMinutesToClassStart(null), null);
  assert.equal(normalizeMinutesToClassStart('3'), 3);
});

// ---------------- 课前分支判定 ----------------

const base = {
  activeMode: true,
  phase: 'breaking', // 课前就是 breaking
  subject: 'physics',
  date: '2026-11-04',
  memory: { date: '2026-11-04', asked: [] },
  pending: false,
};

test('N09：课前 2 分钟、phase=breaking 也要弹（旧口径会因 not-on-class 不弹）', () => {
  const r = shouldAskLessonConsent({
    ...base,
    minutesToClassStart: 2,
    allowPreclass: true,
    leadMinutes: 2,
  });
  assert.equal(r.ask, true);
  assert.equal(r.reason, 'ok');
});

test('N09：离上课还有 10 分钟 → too-early 不弹', () => {
  const r = shouldAskLessonConsent({
    ...base,
    minutesToClassStart: 10,
    allowPreclass: true,
    leadMinutes: 2,
  });
  assert.equal(r.ask, false);
  assert.equal(r.reason, 'too-early');
});

test('N09：不传 allowPreclass 时行为与旧版逐字一致（breaking → not-on-class）', () => {
  const r = shouldAskLessonConsent({ ...base, minutesToClassStart: 2 });
  assert.equal(r.ask, false);
  assert.equal(r.reason, 'not-on-class');
});

test('N09：全局授权（pptAuthorized）不参与这个判定——它只看时间与主科', () => {
  // 判定函数里根本没有 pptAuthorized 入参；这条用"传了也不影响"来钉住结构：
  const withFlag = shouldAskLessonConsent({
    ...base,
    minutesToClassStart: 1,
    allowPreclass: true,
    leadMinutes: 2,
    pptAuthorized: true,
  });
  const without = shouldAskLessonConsent({
    ...base,
    minutesToClassStart: 1,
    allowPreclass: true,
    leadMinutes: 2,
  });
  assert.deepEqual(withFlag, without);
});

// fix4b（老师 2026-11-06 纠正）：「那个协议是只有主课会弹出，并且必须打开主动模式，
// 这个你应该不能改」。fix4 曾对 `allowPreclass` 分支放宽这两闸，属于擅自改产品语义，整段回滚。
// 「课前没弹」只能靠修数据源 / 提高诊断可见性解决，不许再动闸门。
test('fix4b 口径恢复：非主科（体育）课前不弹，也不伪造主科 key', () => {
  const r = shouldAskLessonConsent({
    ...base,
    subject: 'pe',
    minutesToClassStart: 1,
    allowPreclass: true,
    leadMinutes: 2,
  });
  assert.equal(r.ask, false, '自习/班会/体育这类节次不弹许可协议');
  assert.equal(r.reason, 'subject-not-primary');
  assert.equal(r.subject, null, '不能拿 math 之类稳定 key 把非主科伪装成主科');
  assert.equal(r.subjectLabel, undefined, '不弹时也不该产出显示标签');
});

test('fix4b 口径恢复：科目认不出（null / 脏值）课前同样不弹', () => {
  for (const bad of [null, undefined, 'self-study', 7, {}]) {
    const r = shouldAskLessonConsent({
      ...base,
      subject: bad,
      minutesToClassStart: 1,
      allowPreclass: true,
      leadMinutes: 2,
    });
    assert.equal(r.ask, false, `subject=${JSON.stringify(bad)} 不该弹`);
    assert.equal(r.reason, 'subject-not-primary');
  }
});

test('N09：今天这一科已问过 → 课前不再问', () => {
  const r = shouldAskLessonConsent({
    ...base,
    memory: { date: '2026-11-04', asked: ['physics'] },
    minutesToClassStart: 1,
    allowPreclass: true,
    leadMinutes: 2,
  });
  assert.equal(r.ask, false);
  assert.equal(r.reason, 'asked-today');
});

test('N09：已在等答复 → 不重复弹', () => {
  const r = shouldAskLessonConsent({
    ...base,
    pending: true,
    minutesToClassStart: 1,
    allowPreclass: true,
    leadMinutes: 2,
  });
  assert.equal(r.ask, false);
  assert.equal(r.reason, 'already-pending');
});

test('fix4b 口径恢复：主动模式没开，课前一律不弹（allowPreclass 不是豁免）', () => {
  const r = shouldAskLessonConsent({
    ...base,
    activeMode: false,
    minutesToClassStart: 1,
    allowPreclass: true,
    leadMinutes: 2,
  });
  assert.equal(r.ask, false, '主动模式是无条件第一闸，课前分支没有例外');
  assert.equal(r.reason, 'active-mode-off');
});

test('fix4b 护栏：两闸对课中旧链与课前分支同时生效', () => {
  const off = shouldAskLessonConsent({
    ...base,
    activeMode: false,
    phase: 'on-class',
    minutesToClassEnd: 1,
  });
  assert.equal(off.ask, false);
  assert.equal(off.reason, 'active-mode-off');

  const nonMain = shouldAskLessonConsent({
    ...base,
    subject: 'pe',
    phase: 'on-class',
    minutesToClassEnd: 1,
  });
  assert.equal(nonMain.ask, false);
  assert.equal(nonMain.reason, 'subject-not-primary');
});

/**
 * 防回潮：这两条是**产品口径**，不是实现细节。
 * 以后再遇到「课前没弹」，正确的修法是查课表数据源 / 官方课间字段 / 诊断可见性，
 * 而不是把 activeMode 或九主科白名单条件化。这条静态断言就是那道刹车。
 */
test('fix4b 防回潮：activeMode 第一闸与九主科收敛不许被条件化', () => {
  const fs = nodeRequire('node:fs');
  const src = fs.readFileSync(path.join(here, '..', 'src', 'main', 'lesson-consent.ts'), 'utf8');
  const start = src.indexOf('export function shouldAskLessonConsent');
  const end = src.indexOf('export function validateConsentDecision');
  assert.ok(start > 0 && end > start, '能定位到 shouldAskLessonConsent 函数体');
  const body = src.slice(start, end);
  // 只看真实代码行，别被解释性注释里的字样误伤
  const code = body
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n');

  assert.match(
    code,
    /const subject: SubjectKey \| null = isPrimarySubject\(input\.subject\) \? input\.subject : null;/,
    '科目必须一律收敛到九门主科',
  );
  assert.match(
    code,
    /if \(input\.activeMode !== true\) return \{ ask: false, reason: 'active-mode-off', subject \};/,
    '主动模式必须是无条件 return，不能带 allowPreclass 之类的条件',
  );
  assert.ok(
    code.indexOf('input.activeMode !== true') < code.indexOf('input.allowPreclass === true'),
    '主动模式判定必须排在课前分支之前（否则课前会绕过它）',
  );
  assert.doesNotMatch(code, /subject:\s*'math'/, '不许用固定主科 key 伪装非主科');
  assert.doesNotMatch(code, /subjectLabel:\s*'本节课'/, '不许给非主科伪造通用标签');
  assert.doesNotMatch(
    code,
    /activeMode\s*[!=]==?.*allowPreclass|allowPreclass.*activeMode\s*[!=]==?/,
    '不许把主动模式判定写成依赖课前分支的条件表达式',
  );
});

test('N09：提前量可配置（leadMinutes=5 时 4 分钟就该弹）', () => {
  const r = shouldAskLessonConsent({
    ...base,
    minutesToClassStart: 4,
    allowPreclass: true,
    leadMinutes: 5,
  });
  assert.equal(r.ask, true);
});
