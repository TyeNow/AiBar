/**
 * 课堂纪律三件套单测（V1.8 T10/T11 逻辑层）——随机点名 B1 / 抢答 B2 / 计时器 B3。
 *
 * 说明：`src/renderer/features/classroom/*.ts` 是纯 TypeScript 源码（渲染层，无独立编译产物）。
 * Node 22 内置 TS 类型擦除（type stripping）可直接 import `.ts`；唯一缺的是「扩展名补全」——
 * 源码里 `import './pick-random'` 是打包器风格的无扩展名写法，Node ESM 不认，
 * 所以这里用 `module.registerHooks` 注册一个只做「补 .ts」的 resolve 钩子（不引入任何新依赖）。
 *
 * 运行：npm run build && node --test tests/classroom.test.mjs
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/dom.mjs';

/*
 * 加载方式（为什么不用 module.registerHooks）：
 * 源码是纯 TS（渲染层，无独立编译产物）。早先这里用 `module.registerHooks` +
 * Node 原生 TS 擦除加载，但那套依赖 Node ≥ 22.15 的实验 API，在 Node 22.13 上直接
 * SyntaxError（registerHooks 不存在），整份测试连一条断言都跑不到。
 * 现改为复用项目既有的 DOM 测试基建 `loadModule`：
 *   - sucrase 现场把 .ts 编译成 CJS；
 *   - `.ts` 扩展名钩子让 `import './pick-random'` 这种无扩展名写法由 CJS 解析器自动补全；
 *   - 不引入任何新依赖，Node 22 全版本可用。
 */
const pickRandomMod = loadModule('src/renderer/features/classroom/pick-random.ts');
const timerMod = loadModule('src/renderer/features/classroom/timer.ts');
const drillMod = loadModule('src/renderer/features/classroom/drill.ts');
const storeMod = loadModule('src/renderer/features/classroom/classroom-store.ts');

const { pickRandomStudent, candidateStudents, isRoundComplete } = pickRandomMod;
const {
  remainingMs,
  startTimerState,
  tickTimerState,
  pauseTimerState,
  resumeTimerState,
  stopTimerState,
  EMPTY_TIMER,
} = timerMod;
const { rankResults, buzzState, startDrillState, stopDrillState } = drillMod;
const { useClassroomStore, setRosterGateway, setTimerHost, timerHandle } = storeMod;

const store = useClassroomStore;

// ============ 测试替身 ============

/** 名单构造 */
function makeRoster(id, className, names) {
  return {
    id,
    className,
    students: names.map((name, i) => ({ id: `${id}-s${i + 1}`, name })),
    createdAt: 0,
    updatedAt: 0,
  };
}

/** 40 人名单（T11 完成判定第 2 条：点 40 次不重复） */
const NAMES_40 = Array.from({ length: 40 }, (_, i) => `学生${i + 1}`);
const ROSTER_A = makeRoster('A', '初二(3)班', NAMES_40);
const ROSTER_B = makeRoster('B', '初二(4)班', ['乙一', '乙二', '乙三', '乙四', '乙五']);

/**
 * 假时钟 + 假 interval 宿主。
 * `activeCount()` 是 B3 的取证点：> 0 就说明还有 interval 在跑（漏清理）。
 */
function makeFakeHost(startNow = 1_700_000_000_000) {
  let now = startNow;
  let seq = 0;
  const timers = new Map();
  const cleared = [];
  return {
    host: {
      setInterval(cb, ms) {
        seq += 1;
        timers.set(seq, { cb, ms });
        return seq;
      },
      clearInterval(handle) {
        if (handle === null || handle === undefined) return;
        cleared.push(handle);
        timers.delete(handle);
      },
      now: () => now,
    },
    /** 推进虚拟时间：按 1s tick 逐个触发（与真实 setInterval 1s 对齐） */
    advance(ms) {
      const steps = Math.floor(ms / 1000);
      for (let i = 0; i < steps; i += 1) {
        now += 1000;
        for (const t of [...timers.values()]) t.cb();
      }
      now += ms % 1000;
    },
    advanceQuiet(ms) {
      now += ms; // 只走时钟，不触发回调（用于「暂停后时间照走」）
    },
    now: () => now,
    activeCount: () => timers.size,
    clearedCount: () => cleared.length,
  };
}

/** 每个用例前把 store 打回干净状态（store 是模块单例，必须显式重置） */
function resetStore() {
  const s = store.getState();
  s.disposeTimer();
  s.stopTimer();
  s.resetDrill();
  store.setState({
    rosters: [],
    activeRosterId: null,
    calledIds: [],
    lastPicked: null,
    timer: { ...EMPTY_TIMER },
    drill: { running: false, startedAt: null, results: [] },
  });
}

function mountRosters(...rosters) {
  store.setState({ rosters, activeRosterId: rosters[0]?.id ?? null, calledIds: [], lastPicked: null });
}

/** 假持久化通道（验证 saveRoster 走网关且不动 calledIds） */
function makeGateway(initial = []) {
  const saved = [...initial];
  const removed = [];
  return {
    gateway: {
      list: async () => [...saved],
      save: async (r) => {
        const i = saved.findIndex((x) => x.id === r.id);
        if (i >= 0) saved[i] = r;
        else saved.push(r);
        return r;
      },
      remove: async (id) => {
        const i = saved.findIndex((x) => x.id === id);
        if (i >= 0) saved.splice(i, 1);
        removed.push(id);
      },
    },
    saved,
    removed,
  };
}

// ============ 随机点名 · B1 ============

describe('随机点名 · B1 一轮不重复 / 换班清空 / 编辑不清', () => {
  test('40 人名单连点 40 次不重复，第 41 次返回 null（不是空串）', () => {
    resetStore();
    mountRosters(ROSTER_A);
    const seen = new Set();
    for (let i = 0; i < 40; i += 1) {
      const s = store.getState().pickRandom();
      assert.ok(s, `第 ${i + 1} 次应当抽到人`);
      assert.equal(typeof s.name, 'string');
      assert.ok(!seen.has(s.id), `第 ${i + 1} 次抽到了重复的人：${s.name}`);
      seen.add(s.id);
    }
    assert.equal(seen.size, 40);
    assert.equal(store.getState().calledIds.length, 40);
    // 第 41 次：本轮点完 → null，绝不返回 ''（空串会被渲染成一张空白卡）
    const extra = store.getState().pickRandom();
    assert.equal(extra, null);
    assert.notEqual(extra, '');
    assert.equal(isRoundComplete(ROSTER_A.students, store.getState().calledIds), true);
  });

  test('setActiveRoster 必须清 calledIds（否则会点出别班学生）', () => {
    resetStore();
    mountRosters(ROSTER_A, ROSTER_B);
    for (let i = 0; i < 5; i += 1) store.getState().pickRandom();
    assert.equal(store.getState().calledIds.length, 5);

    store.getState().setActiveRoster('B');
    assert.deepEqual(store.getState().calledIds, [], '切班后本轮已点必须清空');
    assert.equal(store.getState().activeRosterId, 'B');

    // B 班 5 人能全部点到，且抽出来的必须都是 B 班的人
    const bIds = new Set(ROSTER_B.students.map((s) => s.id));
    const picked = [];
    for (let i = 0; i < 5; i += 1) {
      const s = store.getState().pickRandom();
      assert.ok(s && bIds.has(s.id), `点到了非 B 班学生：${JSON.stringify(s)}`);
      picked.push(s.id);
    }
    assert.equal(new Set(picked).size, 5);
  });

  test('saveRoster 不清 calledIds（改个错别字不该清掉本轮记录）', async () => {
    resetStore();
    const gw = makeGateway([ROSTER_A]);
    setRosterGateway(gw.gateway);
    mountRosters(ROSTER_A);
    for (let i = 0; i < 12; i += 1) store.getState().pickRandom();
    const before = [...store.getState().calledIds];
    assert.equal(before.length, 12);

    // 修正一个错别字后保存
    const fixed = {
      ...ROSTER_A,
      students: ROSTER_A.students.map((s) => (s.name === '学生7' ? { ...s, name: '学生柒' } : s)),
      updatedAt: 123,
    };
    await store.getState().saveRoster(fixed);
    assert.deepEqual(store.getState().calledIds, before, 'saveRoster 绝不能清本轮已点');
    assert.equal(store.getState().rosters[0].students[6].name, '学生柒');
    // 改完之后仍能继续点（本轮记录继续生效）
    const next = store.getState().pickRandom();
    assert.ok(next && !before.includes(next.id));
    setRosterGateway(null);
  });

  test('1 人名单：反复调用都返回此人且不抛', () => {
    resetStore();
    const one = makeRoster('ONE', '单人班', ['独苗']);
    mountRosters(one);
    const first = store.getState().pickRandom();
    assert.ok(first && first.name === '独苗');
    // 纯函数口径（不喂 calledIds）：怎么抽都是这一个人
    for (let i = 0; i < 5; i += 1) {
      assert.equal(pickRandomStudent(one.students, [], {}).name, '独苗');
    }
    // store 口径：默认排除已点 → 第二次是 null（B1「抽完返回 null」），resetCalled 后可再点
    assert.equal(store.getState().pickRandom(), null);
    store.getState().resetCalled();
    assert.equal(store.getState().pickRandom().name, '独苗');
  });

  test('0 人名单：返回 null 而不是空字符串', () => {
    resetStore();
    mountRosters(makeRoster('EMPTY', '空班', []));
    const got = store.getState().pickRandom();
    assert.equal(got, null);
    assert.notEqual(got, '');
    assert.equal(pickRandomStudent([], [], {}), null);
    assert.equal(candidateStudents([], [], true).length, 0);
  });

  test('stale id 被自然吸收（名单换血后旧 calledIds 不阻塞抽签）', () => {
    resetStore();
    mountRosters(ROSTER_A);
    store.setState({ calledIds: ['A-s1', 'A-s2', '已转学-xyz'] });
    const s = store.getState().pickRandom();
    assert.ok(s && !['A-s1', 'A-s2'].includes(s.id));
    assert.equal(candidateStudents(ROSTER_A.students, ['A-s1', '已转学-xyz'], true).length, 39);
  });

  test('removeRoster 删掉当前班时一并作废本轮记录', async () => {
    resetStore();
    const gw = makeGateway([ROSTER_A]);
    setRosterGateway(gw.gateway);
    mountRosters(ROSTER_A);
    store.getState().pickRandom();
    await store.getState().removeRoster('A');
    assert.deepEqual(store.getState().rosters, []);
    assert.equal(store.getState().activeRosterId, null);
    assert.deepEqual(store.getState().calledIds, []);
    assert.deepEqual(gw.removed, ['A']);
    setRosterGateway(null);
  });
});

// ============ 计时器 · B3 ============

describe('计时器 · B3 目标时刻差值 / 所有终止路径清 interval / dispose 幂等', () => {
  test('remainingMs = 目标时刻 − 当前时刻，到 0 后 clamp 不出现负数', () => {
    assert.equal(remainingMs(1000, 5000), 0); // 不能是 -4000
    assert.equal(remainingMs(5000, 1000), 4000);
    assert.equal(remainingMs(null, 1000), 0);
    assert.equal(remainingMs(3000, 3000), 0);
    // 状态机层面：到 0 之后继续 tick 不再递减
    let st = startTimerState(2, 'x', 10_000);
    st = tickTimerState(st, 11_000);
    assert.equal(st.leftSec, 1);
    st = tickTimerState(st, 12_000);
    assert.equal(st.leftSec, 0);
    assert.equal(st.running, false);
    st = tickTimerState(st, 99_000);
    assert.equal(st.leftSec, 0, '到 0 后必须 clamp，不再递减');
    assert.ok(st.leftSec >= 0);
  });

  test('start(180s) → 跑 30s → pause → 等 30s 剩余不变 → resume → 继续递减', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);

    store.getState().startTimer(180, '随堂练习');
    let t = store.getState().timer;
    assert.equal(t.running, true);
    assert.equal(t.leftSec, 180);
    assert.equal(t.endTs, fake.now() + 180_000);
    assert.equal(fake.activeCount(), 1, 'startTimer 必须起一个 interval');

    fake.advance(30_000);
    assert.equal(store.getState().timer.leftSec, 150);

    store.getState().pauseTimer();
    t = store.getState().timer;
    assert.equal(t.running, false);
    assert.equal(t.leftSec, 150);
    assert.equal(t.endTs, null);
    // ★ 本轮最阴险的一条：pauseTimer 必须真的清掉 interval
    assert.equal(fake.activeCount(), 0, 'pauseTimer 后不得还有 interval 在跑');
    assert.equal(timerHandle(), null);

    fake.advanceQuiet(30_000); // 时间照走 30 秒
    assert.equal(store.getState().timer.leftSec, 150, '暂停期间剩余时间必须冻结');

    store.getState().resumeTimer();
    t = store.getState().timer;
    assert.equal(t.running, true);
    assert.equal(t.endTs, fake.now() + 150_000);
    assert.equal(fake.activeCount(), 1);

    fake.advance(10_000);
    assert.equal(store.getState().timer.leftSec, 140, '恢复后继续递减');

    setTimerHost(null);
    resetStore();
  });

  test('startTimer 重复调用先清旧再起新（不留两个 tick）', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    store.getState().startTimer(60);
    store.getState().startTimer(60);
    store.getState().startTimer(30);
    assert.equal(fake.activeCount(), 1, '重复 start 不得留下多个 interval');
    assert.ok(fake.clearedCount() >= 2);
    fake.advance(5_000);
    assert.equal(store.getState().timer.leftSec, 25, '只应有最后一个计时器在推进');
    setTimerHost(null);
    resetStore();
  });

  test('倒计时自然到 0：清 interval + running=false + endedAt 写入', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    store.getState().startTimer(3, '抢答');
    assert.equal(fake.activeCount(), 1);
    fake.advance(5_000);
    const t = store.getState().timer;
    assert.equal(t.leftSec, 0);
    assert.equal(t.running, false);
    assert.ok(typeof t.endedAt === 'number' && t.endedAt > 0, 'endedAt 应写入归零时刻');
    assert.equal(fake.activeCount(), 0, '自然到 0 也必须清 interval');
    setTimerHost(null);
    resetStore();
  });

  test('stopTimer 清 interval 并归零，之后可重新 start 不残留', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    store.getState().startTimer(60, '第一轮的标签');
    fake.advance(10_000);
    store.getState().stopTimer();
    assert.equal(fake.activeCount(), 0, 'stopTimer 必须清 interval');
    assert.deepEqual(store.getState().timer, { ...EMPTY_TIMER }, '停止后状态完全归零');

    store.getState().startTimer(45);
    const t = store.getState().timer;
    assert.equal(t.running, true);
    assert.equal(t.totalSec, 45);
    assert.equal(t.leftSec, 45);
    assert.equal(t.label, '', '上一轮的标签不应残留');
    assert.equal(fake.activeCount(), 1);
    fake.advance(5_000);
    assert.equal(store.getState().timer.leftSec, 40);
    setTimerHost(null);
    resetStore();
  });

  test('disposeTimer 幂等（连调 3 次不抛），且确实清掉 interval', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    store.getState().startTimer(120);
    fake.advance(20_000);
    assert.equal(fake.activeCount(), 1);

    assert.doesNotThrow(() => {
      store.getState().disposeTimer();
      store.getState().disposeTimer();
      store.getState().disposeTimer();
    });
    assert.equal(fake.activeCount(), 0);
    assert.equal(store.getState().timer.running, false, 'dispose 后不应还显示运行中');
    assert.equal(store.getState().timer.leftSec, 100, 'dispose 保留剩余，重开面板可继续');

    // 未 start 时直接 dispose（面板打开即关闭的常见路径）也不抛
    resetStore();
    assert.doesNotThrow(() => {
      store.getState().disposeTimer();
      store.getState().disposeTimer();
    });
    setTimerHost(null);
    resetStore();
  });

  test('真实定时器取证：pauseTimer 之后 interval 不再 tick（不是只停显示）', async () => {
    resetStore();
    setTimerHost(null); // 真实时钟 + 真实 setInterval
    store.getState().startTimer(60, '真机验证');
    await new Promise((r) => setTimeout(r, 1_100));
    const afterStart = store.getState().timer.leftSec;
    assert.ok(afterStart <= 59, `真机上应当已经走过一秒，实际 leftSec=${afterStart}`);

    store.getState().pauseTimer();
    const paused = store.getState().timer;
    assert.equal(paused.running, false);
    await new Promise((r) => setTimeout(r, 1_200));
    // 若 pauseTimer 只置 running=false 而 interval 还在跑，leftSec 会继续掉——这里必须一模一样
    assert.equal(
      store.getState().timer.leftSec,
      paused.leftSec,
      'pauseTimer 之后剩余必须冻结：说明 interval 真的被清了',
    );
    assert.equal(timerHandle(), null);
    store.getState().disposeTimer();
    resetStore();
  });
});

// ============ 抢答 · B2 ============

describe('抢答 · B2 只在 running 收人 / 同名只算第一次 / stop 保留成绩', () => {
  test('开始 → 连续 5 次举手 → 按耗时升序排名', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    store.getState().startDrill();
    assert.equal(store.getState().drill.running, true);
    ['甲', '乙', '丙', '丁', '戊'].forEach((n, i) => {
      fake.advanceQuiet(i === 0 ? 300 : 120); // 300 / 420 / 540 / 660 / 780
      store.getState().buzz(n);
    });
    const ranked = rankResults(store.getState().drill.results);
    assert.deepEqual(
      ranked.map((r) => r.name),
      ['甲', '乙', '丙', '丁', '戊'],
    );
    assert.deepEqual(ranked.map((r) => r.ms), [300, 420, 540, 660, 780]);
    assert.deepEqual(ranked.map((r) => r.rank), [1, 2, 3, 4, 5]);
    setTimerHost(null);
    resetStore();
  });

  test('同毫秒两人 → 按 buzz 调用顺序给 1/2 名（tie-break 固定）', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    store.getState().startDrill();
    fake.advanceQuiet(500);
    store.getState().buzz('先举手');
    store.getState().buzz('后举手'); // 同一毫秒
    const rs = store.getState().drill.results;
    assert.equal(rs.length, 2);
    assert.equal(rs[0].ms, rs[1].ms, '两次举手毫秒数相同');
    const ranked = rankResults(rs);
    assert.equal(ranked[0].name, '先举手');
    assert.equal(ranked[0].rank, 1);
    assert.equal(ranked[1].name, '后举手');
    assert.equal(ranked[1].rank, 2);
    // 同一份数据排两次结果必须一致（否则每次刷新顺序不同）
    assert.deepEqual(rankResults(rs), ranked);
    setTimerHost(null);
    resetStore();
  });

  test('running=false 时 buzz 被忽略（未开始 / 已停止都算）', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    // 未开始
    store.getState().buzz('小明');
    assert.deepEqual(store.getState().drill.results, []);
    // 已停止
    store.getState().startDrill();
    store.getState().buzz('小明');
    store.getState().stopDrill();
    const before = store.getState().drill;
    store.getState().buzz('小红');
    assert.equal(store.getState().drill, before, '停止后 buzz 必须是 no-op（连对象都不换）');
    assert.equal(store.getState().drill.results.length, 1);
    setTimerHost(null);
    resetStore();
  });

  test('同名重复 buzz 忽略并保留首次 ms（老师手快双击）', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    store.getState().startDrill();
    fake.advanceQuiet(400);
    store.getState().buzz('小明');
    fake.advanceQuiet(900);
    store.getState().buzz('小明');
    store.getState().buzz(' 小明 '); // 前后空白视作同名
    const rs = store.getState().drill.results;
    assert.equal(rs.length, 1, '同名重复不得产生第二条');
    assert.equal(rs[0].ms, 400, '必须保留首次 ms');
    setTimerHost(null);
    resetStore();
  });

  test('startDrill 重复调用幂等，不重置 startedAt', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    store.getState().startDrill();
    const first = store.getState().drill.startedAt;
    fake.advanceQuiet(2_000);
    store.getState().startDrill();
    assert.equal(store.getState().drill.startedAt, first, '误点「开始」不得让大家重新计时');
    fake.advanceQuiet(1_000);
    store.getState().buzz('甲');
    assert.equal(store.getState().drill.results[0].ms, 3_000, '计时仍从最初 startedAt 起算');
    // 纯函数层面同样幂等
    const st = { running: true, startedAt: 1000, results: [] };
    assert.equal(startDrillState(st, 9999), st);
    setTimerHost(null);
    resetStore();
  });

  test('stopDrill 保留 results 与 startedAt；resetDrill 全清', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    store.getState().startDrill();
    const startedAt = store.getState().drill.startedAt;
    fake.advanceQuiet(600);
    store.getState().buzz('甲');
    store.getState().stopDrill();
    const stopped = store.getState().drill;
    assert.equal(stopped.running, false);
    assert.equal(stopped.results.length, 1, '成绩必须保留（要给学生看）');
    assert.equal(stopped.startedAt, startedAt, 'startedAt 必须保留（显示总时长）');

    store.getState().resetDrill();
    assert.deepEqual(store.getState().drill, { running: false, startedAt: null, results: [] });
    setTimerHost(null);
    resetStore();
  });

  test('无人 buzz 就 stopDrill → 空结果（不是 00:00 第一名）', () => {
    resetStore();
    setTimerHost(makeFakeHost().host);
    store.getState().startDrill();
    store.getState().stopDrill();
    assert.deepEqual(store.getState().drill.results, []);
    assert.deepEqual(rankResults(store.getState().drill.results), []);
    setTimerHost(null);
    resetStore();
  });

  test('name 为空 → 自动命名「N 号举手」且不与显式名字冲突', () => {
    resetStore();
    const fake = makeFakeHost();
    setTimerHost(fake.host);
    store.getState().startDrill();
    store.getState().buzz('');
    fake.advanceQuiet(100);
    store.getState().buzz('   ');
    fake.advanceQuiet(100);
    store.getState().buzz('小刚');
    fake.advanceQuiet(100);
    store.getState().buzz();
    const names = store.getState().drill.results.map((r) => r.name);
    assert.deepEqual(names, ['1 号举手', '2 号举手', '小刚', '4 号举手']);
    // 纯函数口径
    let st = { running: true, startedAt: 0, results: [] };
    st = buzzState(st, '', 100, 'x1');
    assert.equal(st.results[0].name, '1 号举手');
    assert.equal(stopDrillState(st).running, false);
    setTimerHost(null);
    resetStore();
  });
});

// ============ 收尾：不得把 interval 泄漏出测试进程 ============

before(() => {
  setRosterGateway(null);
  setTimerHost(null);
});

after(() => {
  store.getState().disposeTimer();
  setTimerHost(null);
  setRosterGateway(null);
  assert.equal(timerHandle(), null, '测试结束时不得残留 interval');
});
