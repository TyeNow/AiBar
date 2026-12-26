/**
 * 会话回收站（「最近删除」）单测。
 *
 * 覆盖三件事：
 * ① `src/main/recycle-bin.ts` 的纯函数（表驱动，直接 require 编译产物）；
 * ② `StoreService` 的回收站行为：**先落回收站再删原记录**、恢复能读回完整会话、
 *    写不进去时删除必须失败（不能出现「列表没了、回收站也没有」的中间态）、
 *    启动时按 30 天保留期清理；
 * ③ 本轮最关键的一条：**新默认值（自动备份默认开）不覆盖老用户的配置**。
 *
 * 说明：store.ts 依赖 electron 的 app.getPath / getVersion，这里用 Module._load 注入 stub，
 * 让**真实编译产物** dist-electron/main/store.js 在纯 Node 里跑（与 store-resilience.test.mjs 同法）。
 * 运行：npm run build 后执行  node --test tests/recycle-bin.test.mjs
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');

const pure = require(path.join(here, '..', 'dist-electron', 'main', 'recycle-bin.js'));
const {
  DAY_MS,
  RECYCLE_RETENTION_DAYS,
  RECYCLE_RETENTION_MS,
  buildRecycleMeta,
  buildRecycleRecord,
  deletedDaysAgo,
  expiredMetas,
  expiresAtOf,
  isExpired,
  liveMetas,
  parseRecycleRecord,
  recycleFileName,
  remainingDays,
  safeSessionId,
  sessionIdFromFileName,
  snapshotTitle,
  summarizeRecycle,
} = pure;

/** 每个用例一个独立的 userData 目录 */
let userDataDir = '';
const electronStub = {
  app: {
    getPath: () => userDataDir,
    getVersion: () => '1.8.5',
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
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-recycle-'));
  return userDataDir;
}

/** 等落盘队列真的排空（store 的写入是串行排队的，固定 sleep 不可靠） */
async function drainWriteQueue(store) {
  const tail = store.writeQueue;
  if (tail && typeof tail.then === 'function') await tail.catch(() => undefined);
}

const recycleDirOf = (dir) => path.join(dir, 'recycle', 'sessions');
const recycleFileOf = (dir, id) => path.join(recycleDirOf(dir), `${id}.json`);

/** 一份最小可用的会话对象（字段与 shared/types 的 Session 对齐） */
function makeSession(id, title, messageCount = 0, updatedAt = 1_700_000_000_000) {
  return {
    id,
    title,
    pinned: false,
    createdAt: updatedAt,
    updatedAt,
    messages: Array.from({ length: messageCount }, (_, i) => ({
      id: `${id}-m${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `消息 ${i}`,
      createdAt: updatedAt + i,
    })),
  };
}

/** 手写一份回收站文件（模拟老版本留下的 / 已过期 的记录） */
function writeRecycleFile(dir, session, deletedAt) {
  fs.mkdirSync(recycleDirOf(dir), { recursive: true });
  fs.writeFileSync(recycleFileOf(dir, session.id), JSON.stringify(buildRecycleRecord(session, deletedAt), null, 2), 'utf-8');
}

/* ============================================================
 * 一、纯函数
 * ============================================================ */

describe('recycle-bin · 文件名与 id 校验', () => {
  test('safeSessionId 只放行 UUID 那套字符，路径分隔符一律拒绝', () => {
    assert.equal(safeSessionId('3f2a9c1e-0000-4444-8888-abcdefabcdef'), '3f2a9c1e-0000-4444-8888-abcdefabcdef');
    assert.equal(safeSessionId('  abc_123-XYZ  '), 'abc_123-XYZ', '首尾空白要 trim，不 trim 会写出带空格的文件名');
    for (const bad of ['', '   ', '../escape', 'a/b', 'a\\b', 'a b', null, undefined, 42, { id: 'x' }]) {
      assert.equal(safeSessionId(bad), null, `非法 id 必须被拒：${String(bad)}`);
    }
    assert.equal(safeSessionId('a'.repeat(129)), null, '超长 id 也要拒（避免文件名超过 WIN32 上限）');
  });

  test('recycleFileName / sessionIdFromFileName 互为反函数；外来文件名一律 null', () => {
    const id = 'abc-123';
    assert.equal(recycleFileName(id), 'abc-123.json');
    assert.equal(sessionIdFromFileName('abc-123.json'), id);
    for (const bad of ['abc-123.txt', '.json', 'abc.json.bak', '../abc-123.json', 'a/b.json', 7]) {
      assert.equal(sessionIdFromFileName(bad), null, `不该认作回收站文件：${String(bad)}`);
    }
    assert.equal(recycleFileName('../escape'), null);
  });

  test('snapshotTitle：空标题回落「未命名会话」，超长截断', () => {
    assert.equal(snapshotTitle('  周测复盘  '), '周测复盘');
    assert.equal(snapshotTitle(''), '未命名会话');
    assert.equal(snapshotTitle(undefined), '未命名会话');
    assert.equal(snapshotTitle('x'.repeat(200)).length, 121, '120 字 + 省略号');
  });
});

describe('recycle-bin · 保留期', () => {
  const session = makeSession('s1', '会话一', 3, 1_700_000_000_000);

  test('buildRecycleMeta：到期时间 = 删除时间 + 30 天，条数取消息数', () => {
    const meta = buildRecycleMeta(session, 1_700_000_100_000);
    assert.equal(meta.schema, 1);
    assert.equal(meta.id, 's1');
    assert.equal(meta.title, '会话一');
    assert.equal(meta.messageCount, 3);
    assert.equal(meta.sessionUpdatedAt, 1_700_000_000_000);
    assert.equal(meta.deletedAt, 1_700_000_100_000);
    assert.equal(meta.expiresAt, 1_700_000_100_000 + 30 * DAY_MS);
    assert.equal(RECYCLE_RETENTION_DAYS, 30);
    assert.equal(RECYCLE_RETENTION_MS, 30 * DAY_MS);
  });

  test('isExpired 边界：到期那一刻就算过期，前一毫秒不算', () => {
    const meta = { deletedAt: 0, expiresAt: 30 * DAY_MS };
    assert.equal(isExpired(meta, 30 * DAY_MS - 1), false);
    assert.equal(isExpired(meta, 30 * DAY_MS), true, '满 30 天整点即过期（保留期是上限，不是下限）');
    assert.equal(isExpired(meta, 30 * DAY_MS + 1), true);
  });

  test('expiresAtOf：字段缺失/脏值时按 deletedAt 现算，绝不产出 NaN', () => {
    assert.equal(expiresAtOf({ deletedAt: 1000, expiresAt: 5000 }), 5000);
    assert.equal(expiresAtOf({ deletedAt: 1000, expiresAt: undefined }), 1000 + RECYCLE_RETENTION_MS);
    assert.equal(expiresAtOf({ deletedAt: 1000, expiresAt: Number.NaN }), 1000 + RECYCLE_RETENTION_MS);
    assert.ok(Number.isFinite(expiresAtOf({ deletedAt: Number.NaN, expiresAt: undefined })));
  });

  test('remainingDays / deletedDaysAgo 的取整方向', () => {
    const meta = { deletedAt: 0, expiresAt: 30 * DAY_MS };
    assert.equal(remainingDays(meta, 0), 30);
    assert.equal(remainingDays(meta, 30 * DAY_MS - 1), 1, '还剩不到 1 天要显示「1 天」，不能显示 0 却还能点');
    assert.equal(remainingDays(meta, 30 * DAY_MS), 0);
    assert.equal(remainingDays(meta, 30 * DAY_MS + 999), 0, '过期后不得出现负数');
    assert.equal(deletedDaysAgo({ deletedAt: 0 }, 23 * 60 * 60 * 1000), 0, '删了 23 小时算今天');
    assert.equal(deletedDaysAgo({ deletedAt: 0 }, DAY_MS), 1);
    assert.equal(deletedDaysAgo({ deletedAt: 0 }, -5), 0, '时钟回拨不得产出负数');
  });

  test('liveMetas 只留未过期且按删除时间倒序；expiredMetas 是它的补集', () => {
    const metas = [
      { id: 'old', deletedAt: 100, expiresAt: 100 + RECYCLE_RETENTION_MS },
      { id: 'new', deletedAt: 300, expiresAt: 300 + RECYCLE_RETENTION_MS },
      { id: 'mid', deletedAt: 200, expiresAt: 200 + RECYCLE_RETENTION_MS },
      { id: 'gone', deletedAt: 0, expiresAt: 10 },
    ];
    const now = 1000;
    assert.deepEqual(liveMetas(metas, now).map((m) => m.id), ['new', 'mid', 'old']);
    assert.deepEqual(expiredMetas(metas, now).map((m) => m.id), ['gone']);
  });

  test('summarizeRecycle：统计 3 天内会被清理的条数', () => {
    const now = 100 * DAY_MS;
    const metas = [
      { id: 'a', deletedAt: now - 29 * DAY_MS, expiresAt: now + 1 * DAY_MS, title: 'a', messageCount: 0, sessionUpdatedAt: 0, schema: 1 },
      { id: 'b', deletedAt: now - 1 * DAY_MS, expiresAt: now + 29 * DAY_MS, title: 'b', messageCount: 0, sessionUpdatedAt: 0, schema: 1 },
      { id: 'c', deletedAt: now - 40 * DAY_MS, expiresAt: now - 10 * DAY_MS, title: 'c', messageCount: 0, sessionUpdatedAt: 0, schema: 1 },
    ];
    assert.deepEqual(summarizeRecycle(metas, now), { total: 2, expiringSoon: 1 });
  });
});

describe('recycle-bin · parseRecycleRecord 三态', () => {
  const session = makeSession('s1', '会话一', 2);

  test('自洽的记录解析成功，条数以会话本体为准', () => {
    const record = buildRecycleRecord(session, 5000);
    // 故意把 meta 里的条数写歪：列表要显示点进去能看到的那个数
    record._aibarRecycle.messageCount = 99;
    const parsed = parseRecycleRecord(JSON.stringify(record));
    assert.ok(parsed);
    assert.equal(parsed._aibarRecycle.messageCount, 2, 'meta 与本体冲突时以本体为准');
    assert.equal(parsed._aibarRecycle.title, '会话一');
    assert.equal(parsed.session.messages.length, 2);
  });

  test('读不懂一律 null（不猜、不修）', () => {
    assert.equal(parseRecycleRecord(''), null);
    assert.equal(parseRecycleRecord('{ 不是 json'), null);
    assert.equal(parseRecycleRecord('[]'), null);
    assert.equal(parseRecycleRecord(JSON.stringify({ session })), null, '缺 meta');
    assert.equal(parseRecycleRecord(JSON.stringify({ _aibarRecycle: { id: 's1', deletedAt: 1 } })), null, '缺 session');
    // meta.id 非法
    assert.equal(
      parseRecycleRecord(JSON.stringify({ _aibarRecycle: { id: '../x', deletedAt: 1 }, session })),
      null,
    );
    // meta 与 session 的 id 对不上：恢复哪一份都是错的，直接判读不懂
    assert.equal(
      parseRecycleRecord(
        JSON.stringify({ _aibarRecycle: { id: 'other', deletedAt: 1 }, session }),
      ),
      null,
    );
    // messages 不是数组
    assert.equal(
      parseRecycleRecord(
        JSON.stringify({ _aibarRecycle: { id: 's1', deletedAt: 1 }, session: { id: 's1', title: 't', messages: null } }),
      ),
      null,
    );
  });
});

/* ============================================================
 * 二、StoreService：删除 → 回收站 → 恢复
 * ============================================================ */

describe('StoreService · 会话回收站', () => {
  test('删除先落回收站再删原记录；恢复能从回收站读回完整会话', async () => {
    const dir = freshDir();
    const store = new StoreService();
    await store.init();

    const created = store.createSession('周测复盘');
    store.appendMessage(created.id, { role: 'user', content: '第一题怎么做' });
    await drainWriteQueue(store);

    store.removeSession(created.id);

    // ① 回收站里已经有一份完整快照（含元信息）
    const file = recycleFileOf(dir, created.id);
    assert.ok(fs.existsSync(file), `删除后回收站应有记录：${file}`);
    const snapshot = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.equal(snapshot._aibarRecycle.id, created.id);
    assert.equal(snapshot._aibarRecycle.title, '周测复盘');
    assert.equal(snapshot._aibarRecycle.messageCount, 1);
    assert.equal(
      snapshot._aibarRecycle.expiresAt - snapshot._aibarRecycle.deletedAt,
      RECYCLE_RETENTION_MS,
      '保留期必须是 30 天',
    );
    assert.equal(snapshot.session.messages.length, 1);

    // ② 原记录已经不在列表里，也不在 sessions.json 里
    assert.equal(store.listSessions().find((s) => s.id === created.id), undefined);
    await drainWriteQueue(store);
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'sessions.json'), 'utf-8'));
    assert.equal(onDisk.find((s) => s.id === created.id), undefined, 'sessions.json 里也必须已经删掉');

    // ③ 恢复：从回收站读回完整会话（走的是既有 restore 通道的同一段逻辑）
    const back = store.restoreSession(created.id);
    assert.equal(back.id, created.id);
    assert.equal(back.messages.length, 1);
    assert.equal(back.messages[0].content, '第一题怎么做');
    assert.ok(store.listSessions().some((s) => s.id === created.id));
    assert.equal(fs.existsSync(file), false, '恢复后回收站那份要清掉，否则「最近删除」里会留幽灵行');
  });

  test('回收站写不进去时删除必须失败，原会话原样保留', async () => {
    const dir = freshDir();
    // 把 recycle 路径占成一个普通文件：mkdir 必然失败 → 回收站不可用
    fs.writeFileSync(path.join(dir, 'recycle'), 'not a directory', 'utf-8');

    const store = new StoreService();
    await store.init(); // 不得抛异常（应用照常启动）
    const created = store.createSession('不能丢的会话');
    await drainWriteQueue(store);

    assert.throws(() => store.removeSession(created.id), /回收站/, '写不进回收站时必须抛错，而不是硬删');
    assert.ok(
      store.listSessions().some((s) => s.id === created.id),
      '删除失败后会话必须还在列表里（绝不能出现「列表没了、回收站也没有」）',
    );
    await drainWriteQueue(store);
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'sessions.json'), 'utf-8'));
    assert.ok(onDisk.some((s) => s.id === created.id), '盘上的 sessions.json 也不能少这一条');
  });

  test('启动时清理超过 30 天的记录，未过期的保留', async () => {
    const dir = freshDir();
    const now = Date.now();
    writeRecycleFile(dir, makeSession('expired-1', '过期了', 1), now - 31 * DAY_MS);
    writeRecycleFile(dir, makeSession('fresh-1', '还新鲜', 2), now - 1 * DAY_MS);

    const store = new StoreService();
    await store.init();

    assert.equal(fs.existsSync(recycleFileOf(dir, 'expired-1')), false, '超过 30 天的必须清掉');
    assert.ok(fs.existsSync(recycleFileOf(dir, 'fresh-1')), '没到期的不能被清');

    const list = await store.listRecycledSessions();
    assert.deepEqual(list.map((m) => m.id), ['fresh-1']);
    assert.equal(list[0].messageCount, 2);
  });

  test('listRecycledSessions 按删除时间倒序，且跳过读不懂的文件', async () => {
    const dir = freshDir();
    const now = Date.now();
    writeRecycleFile(dir, makeSession('a-old', '早删的', 1), now - 5 * DAY_MS);
    writeRecycleFile(dir, makeSession('b-new', '刚删的', 3), now - 1 * DAY_MS);
    writeRecycleFile(dir, makeSession('c-mid', '中间删的', 2), now - 3 * DAY_MS);
    // 一个坏文件：不能让它把整份清单变成空的
    fs.writeFileSync(recycleFileOf(dir, 'broken'), '{ 坏掉的 json', 'utf-8');
    // 一个不属于回收站的文件：绝不能出现在清单里
    fs.writeFileSync(path.join(recycleDirOf(dir), 'notes.txt'), 'hello', 'utf-8');

    const store = new StoreService();
    await store.init();
    const list = await store.listRecycledSessions();
    assert.deepEqual(list.map((m) => m.id), ['b-new', 'c-mid', 'a-old']);
  });

  test('purgeRecycledSession 彻底删除后不可再恢复', async () => {
    const dir = freshDir();
    const store = new StoreService();
    await store.init();
    const created = store.createSession('要彻底删掉的');
    await drainWriteQueue(store);
    store.removeSession(created.id);

    assert.equal(await store.purgeRecycledSession(created.id), true);
    assert.equal(fs.existsSync(recycleFileOf(dir, created.id)), false);
    assert.equal(await store.purgeRecycledSession(created.id), false, '重复彻底删除返回 false，不抛错');

    // 同一个进程里 5s 墓碑还在（那是独立的撤销路径，与回收站无关）；
    // 真正要证明的是「重启之后再也捞不回来」——所以新起一个 StoreService 来验。
    // 先等写队列排空，否则新实例可能读到「删除还没落盘」的 sessions.json 而误判会话仍在。
    await drainWriteQueue(store);
    const restarted = new StoreService();
    await restarted.init();
    assert.throws(() => restarted.restoreSession(created.id), /无法恢复/);
    assert.equal(await restarted.listRecycledSessions().then((l) => l.length), 0);
  });

  test('「退出时清空历史」连回收站副本一起清（隐私开关不能留副本）', async () => {
    const dir = freshDir();
    const store = new StoreService();
    await store.init();
    const created = store.createSession('上完课就清');
    await drainWriteQueue(store);
    store.removeSession(created.id);
    assert.ok(fs.existsSync(recycleFileOf(dir, created.id)));

    await store.updateSettings({ clearHistoryOnQuit: true });
    await store.onQuit();
    assert.equal(fs.existsSync(recycleFileOf(dir, created.id)), false, 'clearHistoryOnQuit 时回收站副本也必须删掉');
  });
});

/* ============================================================
 * 三、默认值：自动备份默认开，且**不覆盖老用户**
 * ============================================================ */

describe('默认值 · 自动备份默认开', () => {
  test('全新安装：默认开启，1 小时、保留 5 份', async () => {
    const dir = freshDir();
    const store = new StoreService();
    await store.init();

    assert.deepEqual(store.getSettings().autoBackup, { enabled: true, intervalMin: 60, keepCount: 5 });
    // 盘上也必须是开着的（store 在文件不存在时会把默认值写出去）
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8'));
    assert.equal(onDisk.autoBackup.enabled, true, '新装用户的 settings.json 里 autoBackup.enabled 应为 true');
  });

  test('老用户（盘上已写了 enabled:false、间隔 30、保留 3 份）：升级后一个字都没变', async () => {
    const dir = freshDir();
    // 老版本写出来的配置：只要曾经启动过一次，settings.json 里就必然有这一组
    const legacy = {
      apiKey: 'sk-OLD-KEY',
      model: 'deepseek-chat',
      autoBackup: { enabled: false, intervalMin: 30, keepCount: 3 },
    };
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(legacy, null, 2), 'utf-8');
    const before = fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8');

    const store = new StoreService();
    await store.init();

    // ① 内存里的三项全部保留：默认值（true）**打不过**用户盘上的 false
    assert.deepEqual(
      store.getSettings().autoBackup,
      { enabled: false, intervalMin: 30, keepCount: 3 },
      '老用户的「关」必须还是「关」——升级不能偷偷替用户打开自动备份',
    );
    // ② 其它老字段也照旧（证明这次改动只碰了默认值，没有顺手动别的）
    assert.equal(store.getSettings().apiKey, 'sk-OLD-KEY');
    assert.equal(store.getSettings().model, 'deepseek-chat');
    // ③ 盘上的文件逐字节没变：init 只读不写（写盘只发生在用户真的改设置时）
    assert.equal(
      fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8'),
      before,
      '老用户的 settings.json 不得在这次升级里被改写',
    );
  });

  test('盘上整组缺失（更老的配置）：才吃到新默认值 true', async () => {
    const dir = freshDir();
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ apiKey: 'sk-OLD-KEY' }, null, 2),
      'utf-8',
    );
    const store = new StoreService();
    await store.init();
    assert.equal(store.getSettings().autoBackup.enabled, true, '没有 autoBackup 这个键时才用新默认值');
    assert.equal(store.getSettings().apiKey, 'sk-OLD-KEY', '其余老字段不受影响');
  });

  test('部分字段缺失：缺的补默认值，写了的照旧', async () => {
    const dir = freshDir();
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ autoBackup: { enabled: false } }, null, 2),
      'utf-8',
    );
    const store = new StoreService();
    await store.init();
    assert.deepEqual(store.getSettings().autoBackup, { enabled: false, intervalMin: 60, keepCount: 5 });
  });
});
