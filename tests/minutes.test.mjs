/**
 * R02：随堂测验下线后新增的「课堂纪要」。
 *
 * 这里守的是 buildMinutes 的四条规则——排序、同分钟同来源合并、空白摘要兜底、超限保留最近。
 * 这四条都是「看起来显然、实现起来容易错」的地方，且出错后老师看到的是**错的时间线**，
 * 比崩溃更难被发现，所以逐条钉死。
 *
 * 时间一律用 UTC + 显式 tzOffsetMinutes，避免断言随开发机时区漂移。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const {
  buildMinutes,
  minutesToMarkdown,
  formatHhmm,
  MINUTES_DEFAULT_LIMIT,
  MINUTES_EMPTY_SUMMARY,
  MINUTES_FALLBACK_SUBJECT,
} = nodeRequire(path.join(here, '..', 'dist-electron', 'shared', 'minutes.js'));

/** 固定基准：2026-03-02 08:00:00 UTC（周一早上，模拟第一节课） */
const T0 = Date.UTC(2026, 2, 2, 8, 0, 0);
const MIN = 60_000;

/** 造一条事件 */
function ev(at, text, source, subject = '物理') {
  return { at, text, source, subject };
}

test('按 at 升序排序（乱序输入也要排正）', () => {
  const out = buildMinutes([
    ev(T0 + 2 * MIN, '第三件事', 'question'),
    ev(T0, '第一件事', 'question'),
    ev(T0 + MIN, '第二件事', 'question'),
  ]);
  assert.deepEqual(out.map((e) => e.summary), ['第一件事', '第二件事', '第三件事']);
  assert.deepEqual(out.map((e) => e.hhmm), ['08:00', '08:01', '08:02']);
});

test('同一分钟内、同一来源的相邻事件合并成一条', () => {
  const out = buildMinutes([
    ev(T0, '要点甲', 'outline'),
    ev(T0 + 20_000, '要点乙', 'outline'),
    ev(T0 + 40_000, '要点丙', 'outline'),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].source, 'outline');
  assert.equal(out[0].summary, '要点甲；要点乙；要点丙');
});

test('合并摘要最多 3 段，超出用省略号收口', () => {
  const out = buildMinutes([
    ev(T0, '一', 'outline'),
    ev(T0 + 1000, '二', 'outline'),
    ev(T0 + 2000, '三', 'outline'),
    ev(T0 + 3000, '四', 'outline'),
    ev(T0 + 4000, '五', 'outline'),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].summary, '一；二；三…');
  assert.ok(!out[0].summary.includes('四'), '第 4 段起不该出现');
});

test('同一分钟但来源不同 → 不合并', () => {
  const out = buildMinutes([
    ev(T0, '板书一句', 'board'),
    ev(T0 + 10_000, '学生问一句', 'question'),
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((e) => e.source), ['board', 'question']);
});

test('同一来源但跨分钟 → 不合并', () => {
  const out = buildMinutes([
    ev(T0 + 59_999, '分钟末', 'question'),
    ev(T0 + 60_000, '分钟首', 'question'),
  ]);
  assert.equal(out.length, 2);
});

test('跨小时/跨零点的相邻事件不会被算成同一分钟', () => {
  const midnight = Date.UTC(2026, 2, 2, 23, 59, 30);
  const out = buildMinutes([
    ev(midnight, '今天最后一问', 'question'),
    ev(midnight + MIN, '零点后一问', 'question'),
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((e) => e.hhmm), ['23:59', '00:00']);
});

test('摘要为空串 → 兜底「（无摘要）」', () => {
  const out = buildMinutes([ev(T0, '', 'question')]);
  assert.equal(out.length, 1);
  assert.equal(out[0].summary, MINUTES_EMPTY_SUMMARY);
});

test('摘要为纯空白 → 兜底「（无摘要）」', () => {
  const out = buildMinutes([ev(T0, ' \n\t  ', 'board')]);
  assert.equal(out[0].summary, MINUTES_EMPTY_SUMMARY);
});

test('整组合并后仍然没有有效摘要 → 兜底「（无摘要）」', () => {
  const out = buildMinutes([ev(T0, '  ', 'outline'), ev(T0 + 5000, '\n', 'outline')]);
  assert.equal(out.length, 1);
  assert.equal(out[0].summary, MINUTES_EMPTY_SUMMARY);
});

test('limit 默认 200，超出时保留最近的（尾部）', () => {
  assert.equal(MINUTES_DEFAULT_LIMIT, 200);
  const events = [];
  // 每条间隔 1 分钟，保证不会被合并
  for (let i = 0; i < 250; i += 1) events.push(ev(T0 + i * MIN, `第 ${i} 条`, 'question'));
  const out = buildMinutes(events);
  assert.equal(out.length, 200);
  assert.equal(out[0].summary, '第 50 条', '应保留尾部 200 条，丢掉最早的 50 条');
  assert.equal(out[199].summary, '第 249 条');
});

test('显式 limit 生效，limit=0 返回空数组', () => {
  const events = [ev(T0, 'a', 'question'), ev(T0 + MIN, 'b', 'question'), ev(T0 + 2 * MIN, 'c', 'question')];
  assert.deepEqual(buildMinutes(events, { limit: 2 }).map((e) => e.summary), ['b', 'c']);
  assert.equal(buildMinutes(events, { limit: 0 }).length, 0);
});

test('limit 传非法值（NaN / Infinity）回落到默认 200', () => {
  const out = buildMinutes([ev(T0, 'a', 'question')], { limit: Number.NaN });
  assert.equal(out.length, 1);
  const out2 = buildMinutes([ev(T0, 'a', 'question')], { limit: Number.POSITIVE_INFINITY });
  assert.equal(out2.length, 1);
});

test('时间格式化默认按 UTC（不依赖本机时区）', () => {
  assert.equal(formatHhmm(T0), '08:00');
  assert.equal(buildMinutes([ev(T0, 'x', 'question')])[0].hhmm, '08:00');
});

test('tzOffsetMinutes 按「东为正」偏移（+480 → 东八区 16:00）', () => {
  assert.equal(formatHhmm(T0, 480), '16:00');
  assert.equal(buildMinutes([ev(T0, 'x', 'question')], { tzOffsetMinutes: 480 })[0].hhmm, '16:00');
  // 西五区：08:00 UTC → 03:00
  assert.equal(formatHhmm(T0, -300), '03:00');
});

test('时区偏移只改显示，不改「同一分钟」的合并判定（偏移恒为整分钟）', () => {
  // 15:59:30Z 与 16:00:30Z：UTC 下跨分钟，东八区（+480）下也跨分钟，只是显示成 23:59 / 00:00。
  // 这一点写进测试是为了防止有人把分组用的「分钟桶」改成按本机时区算，导致合并规则随时区漂移。
  const before = Date.UTC(2026, 2, 2, 15, 59, 30);
  const after = Date.UTC(2026, 2, 2, 16, 0, 30);
  const events = [ev(before, '甲', 'question'), ev(after, '乙', 'question')];
  const utc = buildMinutes(events);
  assert.equal(utc.length, 2, 'UTC 下跨分钟');
  const east8 = buildMinutes(events, { tzOffsetMinutes: 480 });
  assert.equal(east8.length, 2, '东八区下同样跨分钟');
  assert.deepEqual(east8.map((e) => e.hhmm), ['23:59', '00:00']);
});

test('学科缺省 / 纯空白 → 兜底「课堂」，显式学科原样保留', () => {
  const out = buildMinutes([
    { at: T0, text: '没写学科', source: 'question' },
    { at: T0 + 2 * MIN, text: '空白学科', source: 'question', subject: '   ' },
    { at: T0 + 4 * MIN, text: '写了学科', source: 'question', subject: ' 数学 ' },
  ]);
  assert.deepEqual(out.map((e) => e.subject), [MINUTES_FALLBACK_SUBJECT, MINUTES_FALLBACK_SUBJECT, '数学']);
});

test('组内后一条带学科时补上，不整条显示「课堂」', () => {
  const out = buildMinutes([
    { at: T0, text: '甲', source: 'outline' },
    { at: T0 + 1000, text: '乙', source: 'outline', subject: '化学' },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].subject, '化学');
});

test('空事件数组 → 空纪要', () => {
  assert.deepEqual(buildMinutes([]), []);
  assert.deepEqual(buildMinutes([], { limit: 5, tzOffsetMinutes: 480 }), []);
});

test('at 非有限值的脏数据被丢弃（不出现 1970 年的假时间）', () => {
  const out = buildMinutes([
    { at: Number.NaN, text: '脏数据', source: 'question' },
    ev(T0, '正常一条', 'question'),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].summary, '正常一条');
});

test('合并不打乱入参顺序：同一毫秒的多条按传入顺序连接', () => {
  const out = buildMinutes([
    ev(T0, '先来的', 'question'),
    ev(T0, '后到的', 'question'),
  ]);
  assert.equal(out[0].summary, '先来的；后到的');
});

test('minutesToMarkdown：表头 + 每行一条 + 单元格转义', () => {
  const md = minutesToMarkdown([
    { at: T0, hhmm: '08:00', subject: '物理', summary: 'a|b\nc', source: 'question' },
    { at: T0 + MIN, hhmm: '08:01', subject: '物理', summary: '浮力复习', source: 'outline' },
  ]);
  assert.ok(md.startsWith('# 课堂纪要'));
  assert.ok(md.includes('| 时间 | 学科 | 来源 | 摘要 |'));
  assert.ok(md.includes('| 08:00 | 物理 | 提问 | a\\|b c |'), '摘要里的竖线要转义、换行要压平');
  assert.ok(md.includes('| 08:01 | 物理 | 提纲 | 浮力复习 |'));
});

test('minutesToMarkdown：空纪要给出可读文案而不是空表格', () => {
  const md = minutesToMarkdown([]);
  assert.ok(md.includes('还没有课堂记录'));
  assert.ok(!md.includes('| 时间 |'), '空纪要不该输出表头');
});
