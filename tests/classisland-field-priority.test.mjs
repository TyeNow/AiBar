/**
 * `fieldOf` 必须按**候选优先级**取值，且跳过空值。
 *
 * ## 这条测试守的是「ClassIsland 课堂模式整体不可用」的真事故
 *
 * 老师报「无法识别课堂模式 classisland 配置」。用他真实的档案实测
 * （`data/Profiles/Default.json`，ClassIsland 2.0.0.2）：
 *
 *   counts: { plans: 19, appliedPlans: 0, slots: 242, lessons: 0, timeErrors: 77 }
 *
 * 77 个节次全部 `bad-start`，`rawStart` 是空串。根因是 `TimeLayoutItem` 同时序列化：
 *
 *   { "StartSecond": "", "EndSecond": "", "StartTime": "07:20:00", "EndTime": "07:50:00" }
 *
 * 原实现遍历**对象键顺序**、命中即返回 → 永远拿到 `StartSecond` 的空串，
 * `StartTime` 一次也没被读过。候选列表里 `StartTime` 明明排第一，形同虚设。
 *
 * 修复后：plans 19 → appliedPlans 6 / lessons 77 / timeErrors 0。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);

/**
 * 用**编译产物**而不是源码抽取：`fieldOf` 带 TS 类型注解，塞进 `new Function` 会语法报错。
 * `npm test` 与 `npm run dist` 都先跑 build，dist-electron 一定存在。
 */
const { fieldOf } = nodeRequire(path.join(here, '..', 'dist-electron', 'main', 'classisland-parse.js'));

test('ClassIsland 2.x：StartSecond 为空串时，必须取到 StartTime', () => {
  // 真实键顺序（StartSecond 在 StartTime 之前）——这是 bug 的触发条件
  const item = {
    StartSecond: '',
    EndSecond: '',
    StartTime: '07:20:00',
    EndTime: '07:50:00',
    TimeType: 0,
  };
  assert.equal(fieldOf(item, ['StartTime', 'Start', 'StartSecond', 'From']), '07:20:00');
  assert.equal(fieldOf(item, ['EndTime', 'End', 'EndSecond', 'To']), '07:50:00');
});

test('候选优先级高于键顺序：低优先级字段有值也不能抢先', () => {
  const obj = { Zeta: 'from-zeta', Alpha: 'from-alpha' };
  assert.equal(fieldOf(obj, ['Alpha', 'Zeta']), 'from-alpha', 'Alpha 优先级更高，应胜出');
  assert.equal(fieldOf(obj, ['Zeta', 'Alpha']), 'from-zeta', '反过来也一样');
});

test('空值视为「没有」：null / 空串 都继续找下一个候选', () => {
  assert.equal(fieldOf({ A: '', B: 'ok' }, ['A', 'B']), 'ok');
  assert.equal(fieldOf({ A: null, B: 'ok' }, ['A', 'B']), 'ok');
  assert.equal(fieldOf({ A: '', B: '' }, ['A', 'B']), undefined);
});

test('大小写不敏感（ClassIsland 序列化命名策略变过）', () => {
  assert.equal(fieldOf({ starttime: '09:00:00' }, ['StartTime']), '09:00:00');
  assert.equal(fieldOf({ StartTime: '09:00:00' }, ['starttime']), '09:00:00');
});

test('回归：一个候选都没有时返回 undefined，不抛异常', () => {
  assert.equal(fieldOf({}, ['StartTime']), undefined);
  assert.equal(fieldOf({ Other: 1 }, ['StartTime']), undefined);
});
