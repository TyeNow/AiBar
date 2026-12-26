/**
 * 课表时间规则的单测（V1.8.5）。
 *
 * 这套规则原先在主进程与渲染层各写了一份，两边打架：
 * - 主进程拒绝 "24:00"，渲染层却算出 1440；
 * - 渲染层把「结束早于开始」一律判错 → 合法的夜课（23:30→00:10）被误报；
 * - 主进程把「结束早于开始」一律当跨零点 → 填反的 10:00→09:00 撑出 23 小时的课。
 * 现在收敛到 shared/lesson-time，本文件把规则钉住，防止两边再分叉。
 *
 * 运行：npm run build 后执行  node --test tests/lesson-time.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const {
  parseLessonHm,
  isCrossMidnight,
  lessonDurationMinutes,
  isValidLessonRange,
  lessonEndOnAxis,
} = require(path.join(here, '..', 'dist-electron', 'shared', 'lesson-time.js'));

test('parseLessonHm：正常值、"24:00"、以及各种非法输入', () => {
  assert.equal(parseLessonHm('08:00'), 480);
  assert.equal(parseLessonHm('00:00'), 0);
  assert.equal(parseLessonHm('23:59'), 1439);
  // 24:00 = 1440，课表里表示「到午夜」
  assert.equal(parseLessonHm('24:00'), 1440);
  // 非法
  assert.equal(parseLessonHm('24:30'), null);
  assert.equal(parseLessonHm('25:00'), null);
  assert.equal(parseLessonHm('08:60'), null);
  assert.equal(parseLessonHm('0800'), null);
  assert.equal(parseLessonHm(''), null);
  assert.equal(parseLessonHm('abc'), null);
  assert.equal(parseLessonHm(undefined), null);
});

test('isCrossMidnight：只认「深夜开始 + 凌晨结束」，填反的不算', () => {
  // 23:30 → 00:10 是正经夜课
  assert.equal(isCrossMidnight(23 * 60 + 30, 10), true);
  // 21:00 → 01:00 也是夜课
  assert.equal(isCrossMidnight(21 * 60, 60), true);
  // 10:00 → 09:00 是**填反**（会撑出 23 小时的课），绝不能当夜课
  assert.equal(isCrossMidnight(10 * 60, 9 * 60), false);
  // 结束不早于开始 → 普通节
  assert.equal(isCrossMidnight(8 * 60, 8 * 60 + 45), false);
  // 傍晚填反（21:30 → 21:00）也不该被当成夜课
  assert.equal(isCrossMidnight(21 * 60 + 30, 21 * 60), false);
});

test('lessonDurationMinutes：夜课按跨零点算，普通节按差值算', () => {
  assert.equal(lessonDurationMinutes(23 * 60 + 30, 10), 40);
  assert.equal(lessonDurationMinutes(8 * 60, 8 * 60 + 45), 45);
  // 21:00 → 01:00 是 4 小时（1440 - 1260 + 60）
  assert.equal(lessonDurationMinutes(21 * 60, 60), 240);
});

test('isValidLessonRange：合法夜课通过，时间填反被拒', () => {
  assert.equal(isValidLessonRange('23:30', '00:10'), true, '合法夜课必须通过');
  assert.equal(isValidLessonRange('08:00', '08:45'), true);
  assert.equal(isValidLessonRange('09:00', '24:00'), true, '24:00 结束时间必须可用');
  assert.equal(isValidLessonRange('10:00', '09:00'), false, '填反的时间必须被判无效');
  assert.equal(isValidLessonRange('21:30', '21:00'), false);
  assert.equal(isValidLessonRange('08:00', ''), false);
  assert.equal(isValidLessonRange('', '08:00'), false);
  assert.equal(isValidLessonRange('08:00', '25:00'), false);
});

test('lessonEndOnAxis：跨零点的结束时刻展平到次日', () => {
  assert.equal(lessonEndOnAxis(23 * 60 + 30, 10), 1450);
  assert.equal(lessonEndOnAxis(8 * 60, 8 * 60 + 45), 525);
});
