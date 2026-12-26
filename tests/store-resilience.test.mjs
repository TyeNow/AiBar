/**
 * Store 持久化韧性回归测试（V1.8.5）。
 *
 * 覆盖这轮修掉的三类「静默丢数据」：
 * ① readJson 读失败/损坏时**不再用默认值覆盖原文件**（Windows 上文件被 OneDrive/杀软占用
 *    就把用户的 API Key 永久抹掉，且现场也没了）——现在坏内容留档成 .corrupt-<ts>。
 * ② updateSettings 改走 mergeSettings 深合并：局部更新不再把整个嵌套组抹掉，
 *    恢复旧备份时新版本新增的键（shortcuts.command / activeSubjectModes.biology）不再消失。
 * ③ writeJson 用唯一临时名：并发写不再因抢同一个 .tmp 而静默失败（unhandled rejection）。
 * ④ importAll 恢复前留快照：恢复中途失败时能捞回原状态。
 *
 * 说明：src/main/store.ts 依赖 electron 的 app.getPath/app.getVersion，
 * 这里用 Module._load 注入 stub，让**真实编译产物** dist-electron/main/store.js 可在纯 Node 里跑。
 * 运行：npm run build 后执行  node --test tests/store-resilience.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

/** 每个用例一个独立的 userData 目录 */
let userDataDir = '';
const repoRoot = path.join(here, '..');
const electronStub = {
  app: {
    getPath: () => userDataDir,
    getVersion: () => '1.8.5',
    /** V1.8.5：appVersion() 会读应用自己的 package.json（打包态是 asar 里那份） */
    getAppPath: () => repoRoot,
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

const { StoreService } = require(path.join(here, '..', 'dist-electron', 'main', 'store.js'));

function freshDir() {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-store-'));
  return userDataDir;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 等写队列**真的排空**。
 *
 * 为什么不能用固定 sleep：store 的落盘是**串行排队**的（StoreService.enqueueWrite 把每次
 * 写挂到 writeQueue 尾部依次执行）。而 createSession 一次会触发两次排队
 * （flushSessions + flushAppState），所以 24 次并发 createSession 实际排了 **48** 轮
 * write+rename。机器一忙（并行跑其它测试文件、杀软扫描、OneDrive 同步），固定等 600ms
 * 根本保证不了队列已排空——此时盘上还留着一个正在写的 .tmp，「不应残留临时文件」就会偶发变红。
 * 那是**用例自己定时不准**，与被测逻辑无关（被测逻辑恰恰是在证明「不再抢同一个 .tmp」）。
 *
 * 这里改成等条件本身成立：writeQueue 是串行链，它的尾部 promise 落定就意味着
 * 「此前排队的所有写都已完成」。TS 的 private 只是编译期约束，运行时就是普通实例属性，
 * 所以这里可以直接 await 它（与本文件用 Module._load 跑真实产物的思路一致）。
 */
async function drainWriteQueue(store) {
  // 队列尾随每次入队而更新，所以要在**所有写都排完之后**再取尾部
  const tail = store.writeQueue;
  if (tail && typeof tail.then === 'function') {
    await tail.catch(() => undefined);
  }
}

test('损坏的 settings.json：坏内容留档，原路径重建为默认值，应用照常启动', async () => {
  const dir = freshDir();
  const broken = '{ 这不是合法 json';
  fs.writeFileSync(path.join(dir, 'settings.json'), broken, 'utf-8');

  const store = new StoreService();
  await store.init(); // 不得抛异常

  const files = fs.readdirSync(dir);
  const kept = files.find((f) => f.startsWith('settings.json.corrupt-'));
  assert.ok(kept, `损坏内容应留档，实际目录：${files.join(', ')}`);
  assert.equal(fs.readFileSync(path.join(dir, kept), 'utf-8'), broken, '留档内容必须与坏原文逐字节一致');

  // 原路径现在是可解析的默认值（应用能继续跑）
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8'));
  assert.equal(onDisk.apiKey, '');
  assert.equal(store.getSettings().apiKey, '');
});

test('读不到的文件（占用/权限类错误）原文件不被覆盖', async () => {
  const dir = freshDir();
  // 用一个同名「目录」制造读失败（EISDIR）：修复前这里会用默认值把它覆写成文件
  fs.mkdirSync(path.join(dir, 'settings.json'));

  const store = new StoreService();
  await store.init(); // 不得抛异常

  const st = fs.statSync(path.join(dir, 'settings.json'));
  assert.ok(st.isDirectory(), '读失败时原对象必须原样保留，不能被默认值覆盖');
  assert.equal(store.getSettings().apiKey, '');
});

test('updateSettings 局部更新不再抹掉整个嵌套组', async () => {
  const dir = freshDir();
  const store = new StoreService();
  await store.init();

  await store.updateSettings({
    apiKey: 'sk-KEEP',
    schedule: {
      enabled: true,
      prepLeadMin: 25,
      lessons: [{ id: 'l1', index: 1, start: '08:00', end: '08:45', subject: 'chinese', className: '', topic: '', weekday: 1 }],
    },
  });

  // 只改一个子字段：其余字段必须还在
  const next = await store.updateSettings({ schedule: { enabled: false } });
  assert.equal(next.schedule.enabled, false);
  assert.equal(next.schedule.prepLeadMin, 25, '提前量不能被抹掉');
  assert.equal(next.schedule.lessons.length, 1, '课表不能被抹掉');
  assert.equal(next.apiKey, 'sk-KEEP', '其它顶层字段不能被抹掉');

  // 落盘也要对得上
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8'));
  assert.equal(onDisk.schedule.prepLeadMin, 25);
  assert.equal(onDisk.schedule.lessons.length, 1);
});

test('mergeSettings 补齐的嵌套组：局部更新保留同级键', async () => {
  freshDir();
  const store = new StoreService();
  await store.init();

  await store.updateSettings({ shortcuts: { live: 'F9' } });
  const s = await store.updateSettings({});
  assert.equal(s.shortcuts.live, 'F9', '改过的快捷键要留下');
  assert.ok(s.shortcuts.screenshot, '同组其它快捷键必须保留（此前整组被替换）');
  assert.ok(s.shortcuts.command, 'command 是后续版本新增的键，必须保留');

  assert.ok(s.themeSchedule && typeof s.themeSchedule.enabled === 'boolean', 'themeSchedule 必须有值');
  assert.equal(Object.keys(s.activeSubjectModes).length, 9, '九个学科的触发方式都要在');
});

test('恢复旧备份：新增字段不丢，且恢复前留下快照', async () => {
  const dir = freshDir();
  const store = new StoreService();
  await store.init();
  await store.updateSettings({ apiKey: 'sk-BEFORE-RESTORE' });

  // 模拟一份「旧版本」备份：没有 shortcuts.command，也没有 biology 的触发方式
  const oldBackup = JSON.stringify({
    settings: {
      apiKey: 'sk-FROM-BACKUP',
      shortcuts: { live: 'F1', screenshot: 'F2', quickAsk: 'F3' },
      activeSubjectModes: { chinese: 'off', math: 'off', english: 'off', physics: 'off', chemistry: 'off', politics: 'off', history: 'off', geography: 'off' },
    },
  });

  await store.importAll(oldBackup);

  const s = store.getSettings();
  assert.equal(s.apiKey, 'sk-FROM-BACKUP', '备份里的值要生效');
  assert.ok(s.shortcuts.command, '旧备份缺 command，但新版本的键不能因此消失');
  assert.ok('biology' in s.activeSubjectModes, '旧备份缺 biology，新版本这一科不能消失');

  // 恢复前留了快照，且快照里是「恢复前」的状态
  const snaps = fs.readdirSync(dir).filter((f) => f.startsWith('pre-restore-'));
  assert.equal(snaps.length, 1, `应留下 1 份恢复前快照，实际 ${snaps.join(', ')}`);
  const snap = JSON.parse(fs.readFileSync(path.join(dir, snaps[0]), 'utf-8'));
  assert.equal(snap.settings.apiKey, 'sk-BEFORE-RESTORE', '快照里必须是恢复前的状态');
});

test('并发写不再因抢同一个 .tmp 而静默失败', async () => {
  const dir = freshDir();
  const store = new StoreService();
  await store.init();

  let rejections = 0;
  const onRej = () => { rejections += 1; };
  process.on('unhandledRejection', onRej);

  // createSession 内部是 `void this.flushSessions()`（不 await），并发下最容易撞车
  for (let i = 0; i < 24; i += 1) store.createSession(`并发会话 ${i}`);
  // 等写队列真的排空，而不是盲等 600ms（见 drainWriteQueue 的说明）
  await drainWriteQueue(store);

  process.off('unhandledRejection', onRej);

  assert.equal(rejections, 0, `并发写不应产生未处理 rejection，实际 ${rejections} 次`);
  const left = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
  assert.equal(left.length, 0, `不应残留临时文件，实际 ${left.join(', ')}`);
  const sessions = JSON.parse(fs.readFileSync(path.join(dir, 'sessions.json'), 'utf-8'));
  assert.equal(sessions.length, 24, `24 个会话都要落盘，实际 ${sessions.length}`);
});

test('版本号读应用自己的 package.json（打包后 app.getVersion() 会返回 exe 文件版本 0.0.0）', async () => {
  const { appVersion } = require(path.join(here, '..', 'dist-electron', 'main', 'app-version.js'));
  const v = appVersion();
  assert.ok(v && v !== '0.0.0', `版本号不应为空或 0.0.0，实际 "${v}"`);
  assert.equal(v, require(path.join(here, '..', 'package.json')).version);
});

test('V1.12 课表来源：老配置里没有这个键 → 读出来是 imported（升级不改老用户行为）', async () => {
  const dir = freshDir();
  // 模拟老用户的 settings.json：**根本没有** scheduleSource 这个键
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({
      schedule: {
        enabled: true,
        prepLeadMin: 10,
        lessons: [{ id: 'l1', index: 1, start: '08:00', end: '08:45', subject: 'chinese', className: '', topic: '', weekday: 1 }],
      },
    }),
    'utf8',
  );

  const store = new StoreService();
  await store.init();
  const s = store.getSettings();
  assert.equal(s.scheduleSource, 'imported', '老配置必须按 imported 读，绝不自动切到实时模式');
  assert.equal(s.schedule.lessons.length, 1, '老用户的课表快照必须原样还在');
  assert.equal(s.schedule.enabled, true, '老用户的课表开关必须原样还在');
});

test('V1.12 课表来源：选了 classisland 能存住；脏值一律回落 imported', async () => {
  const dir = freshDir();
  const store = new StoreService();
  await store.init();

  const next = await store.updateSettings({ scheduleSource: 'classisland' });
  assert.equal(next.scheduleSource, 'classisland');
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8'));
  assert.equal(onDisk.scheduleSource, 'classisland', '要真的落盘（重启后仍是实时模式）');

  // 脏值（手改过 settings.json / 别的程序写坏的）不能把用户切到实时模式
  const dirty = await store.updateSettings({ scheduleSource: '乱写的值' });
  assert.equal(dirty.scheduleSource, 'imported', '认不出来的值一律按 imported');
});


/* ============================================================ */
/* V1.0.0-alpha：脏值收敛（发售前审查查出的两类静默失效）           */
/* ============================================================ */

test('脏值：ballSize 传 NaN 不会落盘成 null（下次启动非法 CSS / set-ball-size 报错）', async () => {
  const dir = freshDir();
  try {
    const store = new StoreService();
    await store.init();
    const before = store.getSettings().ballSize;
    const next = await store.updateSettings({ ballSize: NaN });
    assert.equal(Number.isFinite(next.ballSize), true, 'ballSize 必须是有限数');
    assert.equal(next.ballSize, before, '认不出来的值应保持原值，而不是写成 NaN');
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    assert.notEqual(onDisk.ballSize, null, '磁盘上不许出现 null（JSON 会把 NaN 序列化成 null）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('脏值：ballSize 越界会被夹进合法区间', async () => {
  const dir = freshDir();
  try {
    const store = new StoreService();
    await store.init();
    const big = await store.updateSettings({ ballSize: 9999 });
    assert.ok(big.ballSize <= 200, `ballSize 应被夹到上限（实际 ${big.ballSize}）`);
    const small = await store.updateSettings({ ballSize: 1 });
    assert.ok(small.ballSize >= 48, `ballSize 应被夹到下限（实际 ${small.ballSize}）`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('脏值：schedule.lessons 传字符串必须回落成数组（否则课表引擎每 30s 静默抛错并冻结）', async () => {
  const dir = freshDir();
  try {
    const store = new StoreService();
    await store.init();
    const next = await store.updateSettings({ schedule: { lessons: 'not-an-array' } });
    assert.equal(Array.isArray(next.schedule.lessons), true, 'lessons 必须始终是数组');
    // 课表引擎真的能跑（不抛 TypeError）
    const { ScheduleService } = require(path.join(here, '..', 'dist-electron', 'main', 'schedule-service.js'));
    const svc = new ScheduleService(() => store.getSettings());
    assert.doesNotThrow(() => svc.compute(new Date(2026, 9, 26, 10, 0)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('脏值：schedule 整组不是对象时回落成原值', async () => {
  const dir = freshDir();
  try {
    const store = new StoreService();
    await store.init();
    const next = await store.updateSettings({ schedule: 'junk' });
    assert.equal(typeof next.schedule, 'object', 'schedule 必须是对象');
    assert.equal(Array.isArray(next.schedule.lessons), true, 'lessons 必须是数组');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
