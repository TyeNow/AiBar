/**
 * 课表进度广播回归测试（V1.8.5）。
 *
 * 修的问题：sameState() 漏比较 progress，导致**当天最后一节课**期间
 * （minutesToNext 恒为 null、currentIndex / phase / states 都不变）
 * 「当前时刻指示线」整节课冻结不动，只在下课那一刻才跳到终点。
 * 有下一节时不暴露（minutesToNext 每分钟递减会顺带广播），所以很容易漏测。
 *
 * 做法：把全局 Date 换成可控时钟，构造「一节正在上的课（也是当天最后一节）」，
 * 推进 1 分钟后 refresh()，必须重新广播（progress 变了）。
 *
 * 运行：npm run build 后执行  node --test tests/schedule-progress.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { ScheduleService } = require(path.join(here, '..', 'dist-electron', 'main', 'schedule-service.js'));

const RealDate = Date;
let fakeNow = null;

/** 可控时钟：只接管无参 new Date() 与 Date.now()，其余行为与真实 Date 一致 */
class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(fakeNow.getTime());
    else super(...args);
  }
  static now() {
    return fakeNow.getTime();
  }
}
globalThis.Date = FakeDate;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 2026-10-29 是周四（weekday=4） */
function at(h, m) {
  fakeNow = new RealDate(2026, 9, 29, h, m, 0, 0);
  return fakeNow;
}

test('最后一节课进行中：进度变化必须重新广播（指示线不能冻结）', async () => {
  at(10, 0);

  const settings = {
    schedule: {
      enabled: true,
      prepLeadMin: 10,
      // 当天只有这一节 → 它既是「正在上」也是「最后一节」，minutesToNext 恒为 null
      lessons: [
        { id: 'l1', index: 1, start: '09:00', end: '11:00', subject: 'math', className: '', topic: '', weekday: 4 },
      ],
    },
  };

  const service = new ScheduleService(() => settings);
  const seen = [];
  service.on('change', (s) => seen.push(s));

  // 必须 try/finally：service.start() 起了 interval 定时器，
  // 断言一旦抛错而没走到 dispose()，进程会被定时器吊住不退出（测试挂死）。
  try {
    service.start();
    await sleep(80);

    assert.equal(seen.length, 1, '首次应广播一次');
    const first = seen[0];
    assert.equal(first.phase, 'on-class', '此刻应处于上课中');
    assert.equal(first.currentIndex, 1, '当前应是第 1 节');
    assert.equal(first.minutesToNext, null, '没有下一节，minutesToNext 应为 null');
    assert.ok(first.progress != null, '进度应有值');

    // 推进 1 分钟：除了 progress，其它字段全都一模一样
    at(10, 1);
    service.refresh();
    await sleep(80);

    assert.equal(seen.length, 2, `progress 变了就必须广播（修复前这里只有 1 次），实际 ${seen.length} 次`);
    assert.notEqual(seen[1].progress, first.progress, '广播出去的 progress 应是新的');
    assert.ok(seen[1].progress > first.progress, '进度应随时间推进');

    // 同一分钟内重复 refresh 不应重复广播（不能变成广播风暴）
    service.refresh();
    service.refresh();
    await sleep(80);
    assert.equal(seen.length, 2, `同一时刻不应重复广播，实际 ${seen.length} 次`);
  } finally {
    service.dispose();
  }
});

test('当天没有课：today 为空、phase 为 after-school（渲染层据此说「今天没有课」）', async () => {
  at(8, 0);

  const settings = {
    schedule: {
      enabled: true,
      prepLeadMin: 10,
      // 星期设成周一（1），今天周四（4）→ 今天没课
      lessons: [
        { id: 'l1', index: 1, start: '09:00', end: '10:00', subject: 'math', className: '', topic: '', weekday: 1 },
      ],
    },
  };

  const service = new ScheduleService(() => settings);
  const seen = [];
  service.on('change', (s) => seen.push(s));
  try {
    service.start();
    await sleep(80);

    assert.equal(seen.length, 1);
    assert.equal(seen[0].today.length, 0, '今天不该有课');
    assert.equal(seen[0].phase, 'after-school');
  } finally {
    service.dispose();
  }
});
