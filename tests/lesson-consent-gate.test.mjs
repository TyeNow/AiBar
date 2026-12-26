/**
 * 「本节课许可协议」纯逻辑单测。
 *
 * 这块逻辑踩错任何一条，后果都不是「界面难看」，而是**把老师的东西动了却没告知**：
 *   ① 该不该弹 —— 弹错科目（体育课弹「我会看你的屏幕」）＝ 骗人；该弹没弹 ＝ 合规失守；
 *   ② 触发时刻 —— 下课时间只能从 ClassIsland 的作息反推，猜出来的时间会和铃声对不上；
 *   ③ 按节次记忆 —— 「本次不用」之后又弹一遍 ＝ 老师明确拒绝过还去打扰；
 *   ④ 迟到答复校验 —— 唯一防线，判松了就是「上一节课的答复激活了下一节课」。
 * 四条全是纯逻辑，所以在这里真单测（跑的是真实编译产物 dist-electron/main/lesson-consent.js，
 * 不是副本：该模块不 import electron / fs，可被 Node 直接 require）。
 *
 * 运行：npm run build 后执行  node --test tests/lesson-consent-gate.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const lc = require(path.join(here, '..', 'dist-electron', 'main', 'lesson-consent.js'));

const {
  PRIMARY_SUBJECTS,
  SUBJECT_LABELS,
  isPrimarySubject,
  subjectLabelOf,
  emptyConsentMemory,
  normalizeConsentMemory,
  isAskedToday,
  markAsked,
  markGranted,
  consentVerdict,
  shouldAskLessonConsent,
  normalizeLessonIndex,
  validateConsentDecision,
  LessonConsentGate,
  LEAD_MINUTES,
  normalizeMinutesToClassEnd,
  resolveClassEnd,
  lessonKeyOf,
} = lc;

/** 今天 / 明天（固定日期，避免用例依赖运行时刻） */
const TODAY = '2026-10-17';
const TOMORROW = '2026-10-18';

/** 本地时间构造 Date（日期键按本地时区算，用 UTC 字符串会差一天） */
function atLocal(dateKey, hh = 9, mm = 5) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0);
}

/** 造一份「今天已问过」记录 */
function memoryOf(date, asked = [], granted = []) {
  return { date, asked, granted };
}

/**
 * 造一个闸门 + 全套探针。
 *
 * `state.minutes` 是「距下课还有几分钟」的注入值：默认 30（离下课还早），
 * 用例把它拨到 LEAD_MINUTES 以内才触发弹窗——这正是新口径的形状。
 *
 * @param {object} [overrides] 覆盖 activeMode / lessonIndex / now / memory / minutes / busy
 */
function makeGate(overrides = {}) {
  const state = {
    activeMode: true,
    lessonIndex: 2,
    memory: memoryOf(TODAY),
    now: atLocal(TODAY),
    minutes: 30,
    busy: false,
    ...overrides,
  };
  const shows = [];
  const hides = [];
  const grants = [];
  const writes = [];
  const logs = [];
  let seq = 0;
  const gate = new LessonConsentGate({
    readSettings: () => ({ activeMode: state.activeMode }),
    readMemory: () => state.memory,
    writeMemory: (m) => {
      state.memory = m;
      writes.push(m);
    },
    show: (request) => shows.push(request),
    hide: () => hides.push('hide'),
    onGranted: (subject, lessonIndex, date) => grants.push({ subject, lessonIndex, date }),
    readLessonIndex: () => state.lessonIndex,
    now: () => state.now,
    newRequestId: (date, subject, lessonIndex) => `req-${++seq}-${date}-${subject}-${lessonIndex}`,
    log: (m) => logs.push(m),
    queuedRetryMs: 10,
  });
  gate.setBusyReader(() => state.busy === true);
  /**
   * 判一次（默认：正在上数学、第 2 节、距下课 state.minutes 分钟）。
   * 覆盖项透传给 evaluate，用例据此改科目 / 改距下课分钟数 / 改节次。
   */
  const ask = (patch = {}) =>
    gate.evaluate({
      phase: 'on-class',
      subject: 'math',
      minutesToClassEnd: state.minutes,
      lessonIndex: state.lessonIndex,
      ...patch,
    });
  return { gate, state, shows, hides, grants, writes, logs, ask };
}

/* ============================================================ */
/* 一、主课清单（口径 2）                                         */
/* ============================================================ */

test('主课清单就是内部 SubjectKey 的九科，且每科都有中文名', () => {
  assert.equal(PRIMARY_SUBJECTS.length, 9, '必须是九门主课');
  assert.deepEqual(
    [...PRIMARY_SUBJECTS].sort(),
    ['biology', 'chemistry', 'chinese', 'english', 'geography', 'history', 'math', 'physics', 'politics'],
    '九科 key 一个不多一个不少',
  );
  for (const key of PRIMARY_SUBJECTS) {
    assert.equal(typeof SUBJECT_LABELS[key], 'string', `${key} 必须有中文名`);
    assert.ok(SUBJECT_LABELS[key].length > 0, `${key} 的中文名不能为空`);
  }
  assert.equal(new Set(PRIMARY_SUBJECTS).size, 9, '清单内不得重复');
});

test('九门主课被认出来，非主课与脏值一律不认', () => {
  for (const key of PRIMARY_SUBJECTS) assert.equal(isPrimarySubject(key), true, `${key} 应认作主课`);
  for (const bad of ['pe', 'art', 'music', 'self-study', 'class-meeting', 'information', 'PE', '', '数学', null, undefined, 0, 42, {}, []]) {
    assert.equal(isPrimarySubject(bad), false, `${JSON.stringify(bad)} 不该认作主课`);
  }
});

test('学科展示名：主课给中文名，认不出的给「本学科」而不是空串', () => {
  assert.equal(subjectLabelOf('math'), '数学');
  assert.equal(subjectLabelOf('geography'), '地理');
  assert.equal(subjectLabelOf('pe'), '本学科');
  assert.equal(subjectLabelOf(null), '本学科');
  assert.equal(subjectLabelOf(undefined), '本学科');
});

/* ============================================================ */
/* 二、按天记忆（口径 3 / 9）                                     */
/* ============================================================ */

test('空记录：date 空串、两列都空，任何时候读都会被当成「今天没问过」', () => {
  const empty = emptyConsentMemory();
  assert.deepEqual(empty, { date: '', asked: [], granted: [] });
  assert.equal(isAskedToday(empty, TODAY, 'math'), false);
  assert.equal(consentVerdict(empty, TODAY, 'math'), null);
});

test('脏记录收敛：非对象 / 数组 / 缺字段都不会炸，日期对不上就整份作废', () => {
  for (const raw of [undefined, null, 'x', 42, [], { date: TODAY }, { date: 5 }]) {
    const got = normalizeConsentMemory(raw, TODAY);
    assert.equal(got.date, TODAY, 'date 恒等于今天');
    assert.deepEqual(got.asked, []);
    assert.deepEqual(got.granted, []);
  }
  // 昨天的记录 → 今天读出来是空的（跨天自动清零，不依赖任何定时器）
  const yesterday = memoryOf(TOMORROW, ['math'], ['math']);
  const normalized = normalizeConsentMemory(yesterday, TODAY);
  assert.equal(normalized.date, TODAY);
  assert.deepEqual(normalized.asked, [], '跨天的记录必须清零，否则第二天整天不弹');
  assert.equal(isAskedToday(yesterday, TODAY, 'math'), false);
});

test('记录里的脏值被剔除、重复项被去重（只认九门主课）', () => {
  const raw = memoryOf(TODAY, ['math', 'pe', 'math', null, '数学'], ['math', 'pe']);
  const got = normalizeConsentMemory(raw, TODAY);
  assert.deepEqual(got.asked, ['math'], '非主课与重复项必须被剔除');
  assert.deepEqual(got.granted, ['math']);
});

test('markAsked：记一次即可，重复记幂等，且不动 granted', () => {
  const once = markAsked(memoryOf(TODAY), TODAY, 'math');
  assert.deepEqual(once.asked, ['math']);
  assert.deepEqual(once.granted, []);
  const twice = markAsked(once, TODAY, 'math');
  assert.deepEqual(twice.asked, ['math'], '重复记不该出现两条');
  assert.equal(isAskedToday(twice, TODAY, 'math'), true);
});

test('markAsked：跨天写入时自动换成新的一天（不会把昨天的记录带过来）', () => {
  const yesterday = markAsked(memoryOf(TODAY), TODAY, 'math');
  const today = markAsked(yesterday, TOMORROW, 'chinese');
  assert.equal(today.date, TOMORROW);
  assert.deepEqual(today.asked, ['chinese'], '新的一天只留新记的这一科');
});

test('markGranted：同时进 asked 与 granted；只 asked 不 granted = 老师选了「本次不用」', () => {
  const granted = markGranted(memoryOf(TODAY), TODAY, 'math');
  assert.deepEqual(granted.asked, ['math']);
  assert.deepEqual(granted.granted, ['math']);
  assert.equal(consentVerdict(granted, TODAY, 'math'), 'granted');

  const askedOnly = markAsked(memoryOf(TODAY), TODAY, 'math');
  assert.equal(consentVerdict(askedOnly, TODAY, 'math'), 'denied', '问过但没确认 → 本节不启用');

  assert.equal(consentVerdict(memoryOf(TODAY), TODAY, 'physics'), null, '没问过的科目不干预');
  assert.equal(consentVerdict(granted, TOMORROW, 'math'), null, '跨天不再生效');
  assert.equal(consentVerdict(granted, TODAY, 'pe'), null, '非主课永远不干预');
});

/* ============================================================ */
/* 三、下课时间推导（时间一律来自 ClassIsland 作息）                */
/* ============================================================ */

/** 造一份作息时间点（默认上午两节 + 下午一节） */
function pointsOf(patch = []) {
  return [
    { start: '08:00', end: '08:45', index: 1, subject: 'math', subjectName: '' },
    { start: '08:55', end: '09:40', index: 2, subject: 'chinese', subjectName: '' },
    { start: '10:00', end: '10:45', index: 3, subject: 'physics', subjectName: '' },
    ...patch,
  ];
}

test('提前量常量就是产品裁决的 2 分钟（写死一处，全链路共用）', () => {
  assert.equal(LEAD_MINUTES, 2);
});

test('resolveClassEnd：正落在某一节内 → 距下课分钟数 + 节次', () => {
  // 08:43 在第 1 节（08:00–08:45）内 → 还有 2 分钟下课
  const inside = resolveClassEnd(pointsOf(), new Date(2026, 9, 17, 8, 43, 0, 0));
  assert.equal(inside.lessonIndex, 1);
  assert.equal(inside.minutesToClassEnd, 2);

  // 08:00 整 → 还有 45 分钟
  const start = resolveClassEnd(pointsOf(), new Date(2026, 9, 17, 8, 0, 0, 0));
  assert.equal(start.lessonIndex, 1);
  assert.equal(start.minutesToClassEnd, 45);
});

test('resolveClassEnd：课间 / 已下课 → 负数（表示已经下课了）', () => {
  // 08:50 在第 1 节下课后、第 2 节上课前
  const between = resolveClassEnd(pointsOf(), new Date(2026, 9, 17, 8, 50, 0, 0));
  assert.equal(between.lessonIndex, 1, '取最近一节已结束的课');
  assert.ok(between.minutesToClassEnd < 0, `应是负数，实际 ${between.minutesToClassEnd}`);

  // 11:00 三节课都上完了
  const afterSchool = resolveClassEnd(pointsOf(), new Date(2026, 9, 17, 11, 0, 0, 0));
  assert.equal(afterSchool.lessonIndex, 3);
  assert.ok(afterSchool.minutesToClassEnd < 0);
});

test('resolveClassEnd：还没上第一节 → 给一个大到必然判「还早」的值，节次未知', () => {
  const early = resolveClassEnd(pointsOf(), new Date(2026, 9, 17, 7, 0, 0, 0));
  assert.equal(early.lessonIndex, 0, '还没上课就没有「第几节」');
  assert.ok(early.minutesToClassEnd > LEAD_MINUTES);
});

test('resolveClassEnd：读不到时间点（空数组 / 脏值）→ null，绝不猜一个作息出来', () => {
  for (const bad of [[], null, undefined, 'x', {}, [{ start: 'x', end: 'y', index: 1 }]]) {
    const got = resolveClassEnd(bad, new Date(2026, 9, 17, 8, 43, 0, 0));
    assert.equal(got.minutesToClassEnd, null, `${JSON.stringify(bad)} 不该推出下课时间`);
    assert.equal(got.lessonIndex, 0);
  }
});

test('resolveClassEnd：跨零点的夜课（23:50 → 00:10）按次日分钟数算，不会算成负数', () => {
  const night = resolveClassEnd(
    [{ start: '23:50', end: '00:10', index: 1, subject: null, subjectName: '' }],
    new Date(2026, 9, 17, 23, 55, 0, 0),
  );
  assert.equal(night.lessonIndex, 1);
  assert.equal(night.minutesToClassEnd, 15, '23:55 距 00:10 还有 15 分钟');
});

test('normalizeMinutesToClassEnd：数字原样，脏值一律 null（读不到就不弹）', () => {
  assert.equal(normalizeMinutesToClassEnd(2), 2);
  assert.equal(normalizeMinutesToClassEnd(-3), -3);
  assert.equal(normalizeMinutesToClassEnd(0), 0);
  assert.equal(normalizeMinutesToClassEnd('2'), 2);
  assert.equal(normalizeMinutesToClassEnd(null), null);
  assert.equal(normalizeMinutesToClassEnd(undefined), null);
  assert.equal(normalizeMinutesToClassEnd(Number.NaN), null);
  assert.equal(normalizeMinutesToClassEnd(''), null);
  assert.equal(normalizeMinutesToClassEnd({}), null);
});

test('本节次指纹 = 日期键 + 节次（节次非法收敛为 0）', () => {
  assert.equal(lessonKeyOf(TODAY, 2), `${TODAY}#2`);
  assert.equal(lessonKeyOf(TODAY, 0), `${TODAY}#0`);
  assert.equal(lessonKeyOf(TODAY, Number.NaN), `${TODAY}#0`);
  assert.notEqual(lessonKeyOf(TODAY, 2), lessonKeyOf(TOMORROW, 2), '换一天就是另一节');
});

/* ============================================================ */
/* 四、该不该弹（口径 1–9）                                       */
/* ============================================================ */

/** 一份「所有条件都满足」的判定输入（距下课 1 分钟 = 已在提前量窗口内） */
function askInput(patch = {}) {
  return {
    activeMode: true,
    phase: 'on-class',
    subject: 'math',
    date: TODAY,
    memory: memoryOf(TODAY),
    pending: false,
    minutesToClassEnd: 1,
    lessonIndex: 2,
    lessonSkip: null,
    ...patch,
  };
}

test('条件齐备（距下课 1 分钟）：该弹，且给出收敛后的科目', () => {
  const result = shouldAskLessonConsent(askInput());
  assert.equal(result.ask, true);
  assert.equal(result.reason, 'ok');
  assert.equal(result.subject, 'math');
});

test('距下课还有 5 分钟 → 不弹（too-early）', () => {
  const result = shouldAskLessonConsent(askInput({ minutesToClassEnd: 5 }));
  assert.equal(result.ask, false);
  assert.equal(result.reason, 'too-early', '新口径：下课前 2 分钟才弹，5 分钟太早');
  // 恰好等于提前量的那一刻就该弹了
  assert.equal(shouldAskLessonConsent(askInput({ minutesToClassEnd: LEAD_MINUTES })).ask, true);
  assert.equal(shouldAskLessonConsent(askInput({ minutesToClassEnd: LEAD_MINUTES + 0.5 })).ask, false);
});

test('读不到下课时间（null / 脏值）→ 不弹（no-class-end）', () => {
  for (const bad of [null, undefined, Number.NaN, 'x', {}]) {
    const result = shouldAskLessonConsent(askInput({ minutesToClassEnd: bad }));
    assert.equal(result.ask, false, `${JSON.stringify(bad)} 不该弹`);
    assert.equal(result.reason, 'no-class-end', '不知道几点下课就不能弹');
  }
});

test('设置里关掉主动模式 → 不弹（口径 4）', () => {
  const result = shouldAskLessonConsent(askInput({ activeMode: false }));
  assert.equal(result.ask, false);
  assert.equal(result.reason, 'active-mode-off');
});

test('不在上课（课间 / 放学 / 未连接 / 脏值）→ 不弹（口径 1）', () => {
  for (const phase of ['breaking', 'after-school', 'disconnected', '', 'ON-CLASS', null, undefined]) {
    const result = shouldAskLessonConsent(askInput({ phase }));
    assert.equal(result.ask, false, `phase=${String(phase)} 不该弹`);
    assert.equal(result.reason, 'not-on-class', `phase=${String(phase)} 的原因应是「不在上课」`);
  }
});

test('非主课（体育/信息/美术/自习/班会）与认不出的科目 → 一律不弹（口径 2）', () => {
  for (const subject of ['pe', 'information', 'art', 'self-study', 'class-meeting', 'pe', null, undefined, 7, {}]) {
    const result = shouldAskLessonConsent(askInput({ subject }));
    assert.equal(result.ask, false, `subject=${JSON.stringify(subject)} 不该弹`);
    assert.equal(result.reason, 'subject-not-primary');
    assert.equal(result.subject, null);
  }
});

test('已经在等答复 → 不重复发问（reason=already-pending）', () => {
  const result = shouldAskLessonConsent(askInput({ pending: true }));
  assert.equal(result.ask, false);
  assert.equal(result.reason, 'already-pending');
});

test('本节迟到进入（首次观测就在提前量窗口内）→ 不弹（口径 6）', () => {
  const result = shouldAskLessonConsent(askInput({ lessonSkip: 'late-entry' }));
  assert.equal(result.ask, false);
  assert.equal(result.reason, 'late-entry');
});

test('本节已选过「本次不用」→ 不弹（口径 5）', () => {
  const declined = shouldAskLessonConsent(askInput({ lessonSkip: 'lesson-declined' }));
  assert.equal(declined.ask, false);
  assert.equal(declined.reason, 'lesson-declined');
  // 即便「今天问过」的记录被清了（写盘失败 / 重启丢状态），本节级记录仍要挡住
  assert.equal(
    shouldAskLessonConsent(askInput({ lessonSkip: 'lesson-declined', memory: memoryOf(TODAY) })).reason,
    'lesson-declined',
  );
});

test('这一科今天问过 → 不弹（口径 3 / 9：上午下午都有数学，只问上午那次）', () => {
  const result = shouldAskLessonConsent(askInput({ memory: memoryOf(TODAY, ['math']) }));
  assert.equal(result.ask, false);
  assert.equal(result.reason, 'asked-today');
  // 换一科照样弹
  assert.equal(shouldAskLessonConsent(askInput({ subject: 'physics', memory: memoryOf(TODAY, ['math']) })).ask, true);
});

test('判定优先级：先「主动模式关了」，再「不在上课」，再「非主课」，再「本节已不弹」', () => {
  assert.equal(
    shouldAskLessonConsent(askInput({ activeMode: false, phase: 'breaking', subject: 'pe' })).reason,
    'active-mode-off',
  );
  assert.equal(shouldAskLessonConsent(askInput({ phase: 'breaking', subject: 'pe' })).reason, 'not-on-class');
  assert.equal(shouldAskLessonConsent(askInput({ subject: 'pe', pending: true })).reason, 'subject-not-primary');
  assert.equal(shouldAskLessonConsent(askInput({ pending: true, lessonSkip: 'late-entry' })).reason, 'already-pending');
  assert.equal(
    shouldAskLessonConsent(askInput({ lessonSkip: 'late-entry', minutesToClassEnd: 30 })).reason,
    'late-entry',
    '本节已判过不弹 → 不再看时间',
  );
  assert.equal(
    shouldAskLessonConsent(askInput({ memory: memoryOf(TODAY, ['math']), minutesToClassEnd: 30 })).reason,
    'asked-today',
  );
});

/* ============================================================ */
/* 五、迟到答复校验（口径「迟到的答复不能误激活下一节」）            */
/* ============================================================ */

/** 一份待答提问 */
function pendingOf(patch = {}) {
  return { requestId: 'req-1', subject: 'math', subjectLabel: '数学', lessonIndex: 2, date: TODAY, ...patch };
}

/** 一份老师回传的答复 */
function decisionOf(patch = {}) {
  return { requestId: 'req-1', accepted: true, subject: 'math', lessonIndex: 2, date: TODAY, ...patch };
}

test('校验通过：接受与拒绝都算「有效答复」', () => {
  const accepted = validateConsentDecision(pendingOf(), decisionOf(), TODAY);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.reason, 'ok');
  assert.equal(accepted.accepted, true);

  const rejected = validateConsentDecision(pendingOf(), decisionOf({ accepted: false }), TODAY);
  assert.equal(rejected.ok, true);
  assert.equal(rejected.accepted, false);
});

test('没有待答提问 → 丢掉（no-pending）', () => {
  const result = validateConsentDecision(null, decisionOf(), TODAY);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'no-pending');
  assert.equal(result.accepted, false);
});

test('载荷形状不对 → 丢掉（bad-decision）', () => {
  for (const bad of [null, undefined, 'ok', 42, [], {}, { accepted: true }, { requestId: 'req-1' }, { requestId: 1, accepted: true }]) {
    const result = validateConsentDecision(pendingOf(), bad, TODAY);
    assert.equal(result.ok, false, `载荷 ${JSON.stringify(bad)} 不该通过`);
    assert.equal(result.reason, 'bad-decision');
  }
});

test('requestId 对不上（上一节课的迟到答复）→ 丢掉，且不改动当前待答', () => {
  const pending = pendingOf();
  const result = validateConsentDecision(pending, decisionOf({ requestId: 'req-0' }), TODAY);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'stale-request');
  assert.equal(result.accepted, false);
  assert.equal(result.pending, pending, '待答必须原样带回，不能顺手清掉');
});

test('科目 / 节次对不上 → 丢掉（双重保险，防 requestId 巧合）', () => {
  assert.equal(validateConsentDecision(pendingOf(), decisionOf({ subject: 'chinese' }), TODAY).reason, 'subject-mismatch');
  assert.equal(validateConsentDecision(pendingOf(), decisionOf({ lessonIndex: 3 }), TODAY).reason, 'lesson-mismatch');
});

test('日期对不上 / 待答本身是昨天的 → 丢掉（stale-date）', () => {
  assert.equal(validateConsentDecision(pendingOf(), decisionOf({ date: TOMORROW }), TODAY).reason, 'stale-date');
  assert.equal(
    validateConsentDecision(pendingOf({ date: TOMORROW }), decisionOf({ date: TOMORROW }), TODAY).reason,
    'stale-date',
    '待答跨天了，即便答复自洽也必须作废',
  );
});

test('节次规范化：非正整数一律 0；小数向下取整（与弹窗显示口径一致）', () => {
  assert.equal(normalizeLessonIndex(2), 2);
  assert.equal(normalizeLessonIndex(2.7), 2);
  assert.equal(normalizeLessonIndex('3'), 3);
  assert.equal(normalizeLessonIndex(0), 0);
  assert.equal(normalizeLessonIndex(-4), 0);
  assert.equal(normalizeLessonIndex(Number.NaN), 0);
  assert.equal(normalizeLessonIndex(null), 0);
  // 2.7 与待答 2 视为同一节
  assert.equal(validateConsentDecision(pendingOf(), decisionOf({ lessonIndex: 2.7 }), TODAY).ok, true);
});

/* ============================================================ */
/* 六、闸门：接线后的真实行为                                     */
/* ============================================================ */

test('闸门：离下课还早 → 不弹；走到下课前 2 分钟 → 弹一次（先记后弹）', () => {
  const { gate, ask, shows, writes, state } = makeGate({ minutes: 5 });
  const early = ask();
  assert.equal(early.ask, false);
  assert.equal(early.reason, 'too-early');
  assert.equal(shows.length, 0, '离下课 5 分钟不该弹');
  assert.equal(writes.length, 0);

  state.minutes = LEAD_MINUTES;
  const onTime = ask();
  assert.equal(onTime.ask, true);
  assert.equal(shows.length, 1, '到下课前 2 分钟弹一次');
  const request = shows[0];
  assert.equal(request.subject, 'math');
  assert.equal(request.subjectLabel, '数学');
  assert.equal(request.lessonIndex, 2, '节次取自接线方');
  assert.equal(request.date, TODAY);
  assert.equal(typeof request.requestId, 'string');
  assert.ok(request.requestId.length > 0);
  // 「先记后弹」：写盘发生在 show 之前（writes 已有一条，且 asked 命中）
  assert.equal(writes.length, 1);
  assert.deepEqual(state.memory.asked, ['math']);
  assert.deepEqual(gate.getPending(), {
    requestId: request.requestId,
    subject: 'math',
    subjectLabel: '数学',
    lessonIndex: 2,
    date: TODAY,
  });
});

test('闸门：同一节重复判定 → 只重新显示，不换 requestId（不打断老师正在读的内容）', () => {
  const { ask, shows } = makeGate({ minutes: 30 });
  ask({ minutesToClassEnd: 5 }); // 提前量窗口外
  ask({ minutesToClassEnd: LEAD_MINUTES }); // 到点，弹
  const first = shows[0].requestId;

  const again = ask({ minutesToClassEnd: LEAD_MINUTES });
  assert.equal(again.ask, false);
  assert.equal(again.reason, 'already-pending');
  assert.equal(shows.length, 2, '窗口可能被 hide 了，要重新亮出来');
  assert.equal(shows[1].requestId, first, 'requestId 必须不变');
});

test('闸门：读不到下课时间 → 不弹也不写（不猜时间）', () => {
  const { ask, shows, writes } = makeGate({ minutes: null });
  const result = ask();
  assert.equal(result.ask, false);
  assert.equal(result.reason, 'no-class-end');
  assert.equal(shows.length, 0);
  assert.equal(writes.length, 0);
});

test('闸门：迟到进入（首次观测就已临近下课）→ 本节课全程不弹', () => {
  const { ask, shows } = makeGate({ minutes: 1 });
  const first = ask();
  assert.equal(first.ask, false);
  assert.equal(first.reason, 'late-entry');
  assert.equal(shows.length, 0, '中途才看到这节课 → 按「已关闭」处理');

  // 之后时间继续走（含已下课）也不弹
  const later = ask({ minutesToClassEnd: 0 });
  assert.equal(later.reason, 'late-entry');
  const ended = ask({ minutesToClassEnd: -5 });
  assert.equal(ended.reason, 'late-entry');
  assert.equal(shows.length, 0, '本节课一次都不能弹');
});

test('闸门：已下课才首次观测到（负数）→ 同样按迟到进入处理', () => {
  const { ask, shows } = makeGate({ minutes: -3 });
  assert.equal(ask().reason, 'late-entry');
  assert.equal(shows.length, 0);
});

test('闸门：老师点「允许」→ 记 granted + 收窗 + 触发主动模式重算', () => {
  const { ask, gate, shows, hides, grants, state } = makeGate({ minutes: 30 });
  ask({ minutesToClassEnd: 5 });
  ask({ minutesToClassEnd: LEAD_MINUTES });
  const result = gate.decide({
    requestId: shows[0].requestId,
    accepted: true,
    subject: 'math',
    lessonIndex: 2,
    date: TODAY,
  });

  assert.equal(result.ok, true);
  assert.equal(result.accepted, true);
  assert.deepEqual(state.memory.granted, ['math']);
  assert.equal(gate.getVerdict('math'), 'granted');
  assert.equal(hides.length, 1, '答复后必须收窗');
  assert.deepEqual(grants, [{ subject: 'math', lessonIndex: 2, date: TODAY }]);
  assert.equal(gate.getPending(), null, '答过就不再有待答');
});

test('闸门：老师点「本次不用」→ 本节课不再弹，但明天照问（按天清零）', () => {
  const { ask, gate, shows, hides, grants, state } = makeGate({ minutes: 30 });
  ask({ minutesToClassEnd: 5 });
  ask({ minutesToClassEnd: LEAD_MINUTES });
  const result = gate.decide({
    requestId: shows[0].requestId,
    accepted: false,
    subject: 'math',
    lessonIndex: 2,
    date: TODAY,
  });

  assert.equal(result.ok, true);
  assert.equal(result.accepted, false);
  assert.deepEqual(state.memory.granted, [], '不能写任何「已确认」');
  assert.deepEqual(state.memory.asked, ['math'], '只留「问过」的痕');
  assert.equal(gate.getVerdict('math'), 'denied', '本节不激活');
  assert.equal(hides.length, 1);
  assert.deepEqual(grants, [], '不能触发主动模式重算');

  // 本节课（同一个日期 + 节次）不再弹：即便时间还在窗口内
  const sameLesson = ask({ minutesToClassEnd: 0 });
  assert.equal(sameLesson.ask, false);
  assert.equal(sameLesson.reason, 'lesson-declined', '老师已经说过「本次不用」，不能再去打扰');
  assert.equal(shows.length, 1, '一次都没有再弹');

  // 明天照问（跨天后按天 + 按节次的状态一起清零）
  state.now = atLocal(TOMORROW);
  state.minutes = 30;
  ask({ minutesToClassEnd: 5 });
  const nextDay = ask({ minutesToClassEnd: LEAD_MINUTES });
  assert.equal(nextDay.ask, true, '新的一天必须重新问');
  assert.equal(shows.length, 2);
  assert.equal(shows[1].date, TOMORROW);
});

test('闸门：迟到的答复被丢弃——不收窗、不激活、待答原样保留', () => {
  const { ask, gate, shows, hides, grants } = makeGate({ minutes: 30 });
  ask({ minutesToClassEnd: 5 });
  ask({ minutesToClassEnd: LEAD_MINUTES });
  const live = shows[0].requestId;

  const stale = gate.decide({
    requestId: 'req-old',
    accepted: true,
    subject: 'math',
    lessonIndex: 2,
    date: TODAY,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'stale-request');
  assert.equal(hides.length, 0, '迟到答复绝不能把窗口收了（老师还没答这一节）');
  assert.deepEqual(grants, [], '迟到答复绝不能激活主动模式');
  assert.equal(gate.getPending().requestId, live, '当前待答不受影响');

  // 真正的那一条仍然有效
  const good = gate.decide({ requestId: live, accepted: true, subject: 'math', lessonIndex: 2, date: TODAY });
  assert.equal(good.ok, true);
});

test('闸门：换课不能绕过按钮，旧问题保持显示，过期确认只释放锁不激活', () => {
  const { ask, gate, shows, hides, grants, state } = makeGate({ minutes: 30 });
  ask({ minutesToClassEnd: 5 });
  ask({ minutesToClassEnd: LEAD_MINUTES });
  const pending = gate.getPending();
  const next = ask({ subject: 'chinese', minutesToClassEnd: LEAD_MINUTES });
  assert.equal(next.reason, 'already-pending');
  assert.equal(hides.length, 0);
  assert.equal(shows.at(-1).requestId, pending.requestId);
  assert.deepEqual(state.memory.asked, ['math']);
  const decision = gate.decide({ ...pending, accepted: true });
  assert.equal(decision.ok, true);
  assert.equal(decision.accepted, false);
  assert.equal(hides.length, 1);
  assert.deepEqual(grants, []);
});

test('闸门：跨天仍需按钮，匹配旧问题的答复可解锁但不授予新一天许可', () => {
  const { ask, gate, hides, grants, state } = makeGate({ minutes: 30 });
  ask({ minutesToClassEnd: 5 });
  ask({ minutesToClassEnd: LEAD_MINUTES });
  const pending = gate.getPending();
  state.now = atLocal(TOMORROW);
  assert.equal(ask({ minutesToClassEnd: 5 }).reason, 'already-pending');
  assert.equal(hides.length, 0);
  assert.equal(gate.decide({ ...pending, accepted: false }).ok, true);
  assert.equal(hides.length, 1);
  assert.deepEqual(grants, []);
});

test('闸门：最高优先级接线不读取其他功能窗忙态', () => {
  const { ask, gate, shows } = makeGate({ minutes: 30, busy: true });
  gate.setBusyReader(null);
  ask({ minutesToClassEnd: 5 });
  assert.equal(ask({ minutesToClassEnd: LEAD_MINUTES }).ask, true);
  assert.equal(shows.length, 1);
});

test('闸门：老师正忙 → 挂起排队（不抢焦点），空闲后补弹', async () => {
  const { ask, shows, state } = makeGate({ minutes: 30, busy: true });
  ask({ minutesToClassEnd: 5 });
  const queued = ask({ minutesToClassEnd: LEAD_MINUTES });
  assert.equal(queued.ask, false);
  assert.equal(queued.reason, 'busy');
  assert.equal(shows.length, 0, '忙的时候绝不能抢焦点');

  // 复查时还在忙 → 继续排队
  assert.equal(ask({ minutesToClassEnd: LEAD_MINUTES }).reason, 'busy');
  assert.equal(shows.length, 0);

  // 老师空下来了：闸门内部的复查定时器会补弹（这里等两拍，不依赖调用方主动复查）
  state.busy = false;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(shows.length, 1, '空闲后必须补弹（不能因为排队就永远不问）');
  assert.equal(shows[0].subject, 'math');
});

test('闸门：排队期间调用方复查到空闲 → 当次就补弹（两条路都能落地）', () => {
  const { ask, shows, state } = makeGate({ minutes: 30, busy: true });
  ask({ minutesToClassEnd: 5 });
  assert.equal(ask({ minutesToClassEnd: LEAD_MINUTES }).reason, 'busy');
  state.busy = false;
  const flushed = ask({ minutesToClassEnd: LEAD_MINUTES });
  assert.equal(flushed.ask, true);
  assert.equal(shows.length, 1);
});

test('闸门：排队等到下课都过去了 → 这一轮作废，不再补弹', () => {
  const { ask, shows, state } = makeGate({ minutes: 30, busy: true });
  ask({ minutesToClassEnd: 5 });
  assert.equal(ask({ minutesToClassEnd: LEAD_MINUTES }).reason, 'busy');
  // 时间往后走 10 分钟（课早下完了），老师才空下来
  state.busy = false;
  state.now = new Date(state.now.getTime() + 10 * 60_000);
  const expired = ask({ minutesToClassEnd: -8 });
  assert.equal(expired.ask, false);
  assert.equal(shows.length, 0, '不能为十分钟前那节课弹许可协议');
});

test('闸门：主动模式关掉 / 不在上课 / 非主课 / 离下课还早 → 一次都不弹，也不写记录', () => {
  const off = makeGate({ activeMode: false, minutes: 30 });
  off.ask({ minutesToClassEnd: 5 });
  off.ask({ minutesToClassEnd: LEAD_MINUTES });
  assert.equal(off.shows.length, 0);
  assert.equal(off.writes.length, 0);

  const breaking = makeGate({ minutes: 30 });
  assert.equal(breaking.ask({ phase: 'breaking' }).reason, 'not-on-class');
  assert.equal(breaking.shows.length, 0);
  assert.equal(breaking.writes.length, 0);

  const pe = makeGate({ minutes: 30 });
  pe.ask({ subject: 'pe', minutesToClassEnd: 5 });
  pe.ask({ subject: 'pe', minutesToClassEnd: LEAD_MINUTES });
  assert.equal(pe.shows.length, 0);
  assert.equal(pe.writes.length, 0);

  const early = makeGate({ minutes: 30 });
  assert.equal(early.ask().reason, 'too-early');
  assert.equal(early.shows.length, 0);
  assert.equal(early.writes.length, 0);
});

test('闸门：跨天后重新问（昨天确认过不影响今天，节次状态也一起清零）', () => {
  const { ask, gate, state, shows } = makeGate({
    memory: memoryOf(TODAY, ['math'], ['math']),
    minutes: 30,
  });
  assert.equal(gate.getVerdict('math'), 'granted');
  ask({ minutesToClassEnd: 5 }); // 提前量窗口外先观测一次（否则算迟到进入）
  assert.equal(ask({ minutesToClassEnd: LEAD_MINUTES }).reason, 'asked-today');

  // 时间来到第二天
  state.now = atLocal(TOMORROW);
  assert.equal(gate.getVerdict('math'), null, '昨天的确认不该延续到今天');
  ask({ minutesToClassEnd: 5 });
  const next = ask({ minutesToClassEnd: LEAD_MINUTES });
  assert.equal(next.ask, true, '新的一天必须重新问');
  assert.equal(shows.length, 1);
  assert.equal(shows[0].date, TOMORROW);
});

test('闸门：跨天也能清掉「本节已拒绝 / 迟到进入」的节次状态', () => {
  const { ask, gate, shows, state } = makeGate({ minutes: 30 });
  ask({ minutesToClassEnd: 5 });
  ask({ minutesToClassEnd: LEAD_MINUTES });
  gate.decide({ requestId: shows[0].requestId, accepted: false, subject: 'math', lessonIndex: 2, date: TODAY });
  assert.equal(ask({ minutesToClassEnd: 0 }).reason, 'lesson-declined');

  // 第二天同一节次（第 2 节）应当重新问
  state.now = atLocal(TOMORROW);
  state.minutes = 30;
  ask({ minutesToClassEnd: 5 });
  const nextDay = ask({ minutesToClassEnd: LEAD_MINUTES });
  assert.equal(nextDay.ask, true, '新的一天的第 2 节不该被昨天那一票否决');
});

test('闸门：重启后当天不再弹（记录来自磁盘，不是内存）', () => {
  const first = makeGate({ minutes: 30 });
  first.ask({ minutesToClassEnd: 5 });
  first.ask({ minutesToClassEnd: LEAD_MINUTES });
  const persisted = first.state.memory;

  // 模拟重启：新闸门实例，只带盘上那份记录
  const second = makeGate({ memory: persisted, minutes: 30 });
  second.ask({ minutesToClassEnd: 5 });
  const result = second.ask({ minutesToClassEnd: LEAD_MINUTES });
  assert.equal(result.ask, false);
  assert.equal(result.reason, 'asked-today');
  assert.equal(second.shows.length, 0, '重启后同一「日期+科目」不能再弹');
  assert.equal(second.gate.getVerdict('math'), 'denied', '没确认过 → 本节不启用（安全侧）');
});

test('闸门：落盘失败也要继续弹与激活（只降级「当天不再问」，不能卡住老师）', () => {
  const shows = [];
  const hides = [];
  const grants = [];
  let seq = 0;
  const gate = new LessonConsentGate({
    readSettings: () => ({ activeMode: true }),
    readMemory: () => memoryOf(TODAY),
    writeMemory: () => {
      throw new Error('磁盘满了');
    },
    show: (request) => shows.push(request),
    hide: () => hides.push('hide'),
    onGranted: (subject, lessonIndex, date) => grants.push({ subject, lessonIndex, date }),
    readLessonIndex: () => 1,
    now: () => atLocal(TODAY),
    newRequestId: () => `req-x-${++seq}`,
    log: () => undefined,
    queuedRetryMs: 10,
  });
  // 先在下课前 30 分钟观测一次（否则「首次观测就在提前量窗口内」= 迟到进入，本节不弹）
  gate.evaluate({ phase: 'on-class', subject: 'math', minutesToClassEnd: 30, lessonIndex: 1 });
  const asked = gate.evaluate({ phase: 'on-class', subject: 'math', minutesToClassEnd: LEAD_MINUTES, lessonIndex: 1 });
  assert.equal(asked.ask, true, '写盘失败不能拦住弹窗');
  assert.equal(shows.length, 1);

  const decided = gate.decide({ requestId: shows[0].requestId, accepted: true, subject: 'math', lessonIndex: 1, date: TODAY });
  assert.equal(decided.ok, true);
  assert.equal(grants.length, 1, '写盘失败也要让本节生效（老师已经同意了）');
});

test('闸门：dispose 清掉排队定时器，之后不再自动补弹', async () => {
  const { ask, gate, shows, state } = makeGate({ minutes: 30, busy: true });
  ask({ minutesToClassEnd: 5 });
  assert.equal(ask({ minutesToClassEnd: LEAD_MINUTES }).reason, 'busy');
  gate.dispose();
  state.busy = false;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(shows.length, 0, 'dispose 之后不该再有定时器把弹窗放出来');
});
