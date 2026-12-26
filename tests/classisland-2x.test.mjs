/**
 * ClassIsland 2.1.0.1 解析回归测试（V1.8.5）。
 *
 * 验证 AiBAR 的 parseProfileText 能正确解析 ClassIsland 2.1（Avalonia 重写版）真实档案格式。
 *  fixture 为 `tests/fixtures/classisland-2.1-profile.json`，字段名/序列化方式均对照
 *  ClassIsland 2.1.0.1 发布的 ClassIsland.Core.dll 源码（TimeLayout/TimeLayoutItem/
 *  ClassPlan/ClassInfo/Subject/TimeRule）。
 *
 *  可移植性修复（Valpha-fix3）：原稿写死 `C:/Users/TIGER/AppData/Local/Temp/ci/app/data/Profiles/Default.json`
 *  ——那是上一轮真机的临时生成物，**没随交接包交付**，换台机器这个测试必然 ENOENT 直接崩，
 *  24 项断言一条都跑不到。现改为包内相对路径，样本内容与断言一字未改。
 *
 * 运行：npm run build 后  node --test tests/classisland-2x.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { parseProfileText, toScheduleLessons } = require(path.join(here, '..', 'dist-electron', 'main', 'classisland-schedule.js'));

const FIXTURE = path.join(here, 'fixtures', 'classisland-2.1-profile.json');
const text = fs.readFileSync(FIXTURE, 'utf8');

test('2.1 档案解析：节次总数与星期映射正确', () => {
  const parsed = parseProfileText(text);
  // 3 个课表 × 8 节 = 24
  assert.equal(parsed.length, 24, `应有 24 节，实际 ${parsed.length}`);

  const monday = parsed.filter((l) => l.weekday === 1);
  const thursday = parsed.filter((l) => l.weekday === 4);
  const friday = parsed.filter((l) => l.weekday === 5);
  assert.equal(monday.length, 8, '周一 8 节');
  assert.equal(thursday.length, 8, '周四 8 节');
  assert.equal(friday.length, 8, '周五 8 节');

  // WeekDay=1 必须映射到 weekday=1（周一），而不是 0（周日）
  assert.ok(monday.every((l) => l.weekday === 1));
});

test('2.1 档案解析：TimeSpan "HH:mm:ss" 时间正确', () => {
  const parsed = parseProfileText(text);
  const monday = parsed.filter((l) => l.weekday === 1).sort((a, b) => a.startMin - b.startMin);
  // 第一节 08:00-08:45
  assert.equal(monday[0].startMin, 8 * 60, `第一节开始应为 08:00，实际 ${monday[0].startMin}`);
  assert.equal(monday[0].endMin, 8 * 60 + 45, `第一节结束应为 08:45，实际 ${monday[0].endMin}`);
  // 第六节 14:00 起（午休后）
  assert.equal(monday[5].startMin, 14 * 60, `第六节开始应为 14:00，实际 ${monday[5].startMin}`);
});

test('2.1 档案解析：科目名 → SubjectKey 映射正确（含别名/空节）', () => {
  const parsed = parseProfileText(text);
  const monday = parsed.filter((l) => l.weekday === 1).sort((a, b) => a.startMin - b.startMin);
  const expectMonday = ['chinese', 'math', 'english', 'physics', 'chemistry', 'biology', 'history', 'geography'];
  monday.forEach((l, i) => {
    assert.equal(l.subject, expectMonday[i], `周一第 ${i + 1} 节科目应为 ${expectMonday[i]}，实际 ${l.subject}`);
    assert.equal(l.subjectName, ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理'][i]);
  });

  const friday = parsed.filter((l) => l.weekday === 5).sort((a, b) => a.startMin - b.startMin);
  // 周五：语文 英语 物理 体育(null) 政治 自习(null) 地理 通用技术(null)
  assert.equal(friday[0].subject, 'chinese');
  assert.equal(friday[3].subject, null, '体育应映射为空节(null)');
  assert.equal(friday[3].subjectName, '体育');
  assert.equal(friday[5].subject, null, '自习应映射为空节(null)');
  assert.equal(friday[5].subjectName, '自习');
  // 「通用技术」在 AiBAR 里没有对应 SubjectKey：科目为 null，但原始名字必须留着
  assert.equal(friday[7].subject, null, '通用技术无对应 SubjectKey');
  assert.equal(friday[7].subjectName, '通用技术', '原始科目名必须保留，不能丢');
});

test('2.1 档案解析：toScheduleLessons 把原始科目名带进 ScheduleLesson', () => {
  const parsed = parseProfileText(text);
  const lessons = toScheduleLessons(parsed);
  // 有 SubjectKey 的节次：subjectName 也应带出真实名字（渲染层优先用 subject 标签）
  const chinese = lessons.find((l) => l.subject === 'chinese');
  assert.equal(chinese.subjectName, '语文');
  // 无 SubjectKey 的节次：subject 为 null，但 subjectName 必须存在，渲染层才能显示真名而不是「自习」
  const unmapped = lessons.filter((l) => l.subject === null);
  assert.ok(unmapped.length >= 3, `周五至少 3 节无 SubjectKey，实际 ${unmapped.length}`);
  assert.ok(
    unmapped.every((l) => typeof l.subjectName === 'string' && l.subjectName.length > 0),
    '每个 subject=null 的节次都必须带原始科目名',
  );
  const names = unmapped.map((l) => l.subjectName);
  assert.ok(names.includes('体育'), `应含「体育」，实际 ${names.join('/')}`);
  assert.ok(names.includes('自习'), `应含「自习」，实际 ${names.join('/')}`);
  assert.ok(names.includes('通用技术'), `应含「通用技术」，实际 ${names.join('/')}`);
});

test('2.1 档案解析：toScheduleLessons 每天内节次重编号', () => {
  const parsed = parseProfileText(text);
  const lessons = toScheduleLessons(parsed);
  const monday = lessons.filter((l) => l.weekday === 1).sort((a, b) => a.index - b.index);
  assert.equal(monday.length, 8);
  monday.forEach((l, i) => assert.equal(l.index, i + 1, `周一第 ${i + 1} 节 index 应为 ${i + 1}`));
});

test('2.1 档案解析：损坏/空输入不抛异常，返回空数组', () => {
  assert.deepEqual(parseProfileText('{不是合法json'), []);
  assert.deepEqual(parseProfileText('{}'), []);
  assert.deepEqual(parseProfileText(''), []);
});
