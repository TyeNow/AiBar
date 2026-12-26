/**
 * backup-meta 单测（V1.8 T05 可测性改造 + T05b 缺陷回归）。
 *
 * 说明：`src/main/backup-meta.ts` 是纯函数模块（不 import electron、不碰 fs、不读时钟），
 * 编译产物 `dist-electron/main/backup-meta.js` 可在纯 Node 里直接 require。
 * `backup-service.ts` 虽然 import 了 electron，但 require 到纯 Node 时 electron 只导出一个路径字符串，
 * 模块顶层不碰 `app.xxx`，所以 require 本身不会炸——`normalizeContents` / `classifyError`
 * 因此也能被直连（V1.8 T05 给它们加 export 就是为了这个）。
 *
 * 运行：npm test（= npm run build && node --test tests/）
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { readBackupMetaFromText } = require(path.join(here, '..', 'dist-electron', 'main', 'backup-meta.js'));
const { normalizeContents, classifyError } = require(
  path.join(here, '..', 'dist-electron', 'main', 'backup-service.js'),
);

const ALL_FOUR = ['sessions', 'prompts', 'settings', 'notes'];

/** 一份「我们自己的」全量备份（BackupService.buildPayload 的形状） */
const FULL_BACKUP = JSON.stringify({
  _aibarBackup: { contents: ALL_FOUR, auto: true, ts: 1, appVersion: '1.8.0' },
  sessions: [{ id: 's1' }, { id: 's2' }, { id: 's3' }],
  prompts: [{ id: 'p1' }],
  settings: {},
  notes: [],
});

/** 一份手动导出的老格式备份（store.exportAll 的形状，没有 _aibarBackup 头） */
const LEGACY_BACKUP = JSON.stringify({ sessions: [{ id: 's1' }], prompts: [{ id: 'p1' }, { id: 'p2' }] });

describe('readBackupMetaFromText · 三态判定表', () => {
  test('① 声明了非空合法数组 → 用声明值，metaOk=true（非法项被过滤掉）', () => {
    const raw = JSON.stringify({
      _aibarBackup: { contents: ['sessions', 'notes', 'garbage', 42], auto: true },
      sessions: [{ id: 'a' }, { id: 'b' }],
      notes: [],
    });
    const meta = readBackupMetaFromText(raw);
    assert.deepStrictEqual(meta, {
      contents: ['sessions', 'notes'],
      auto: true,
      metaOk: true,
      summary: { sessions: 2, prompts: undefined, notes: 0 },
    });
  });

  test('② 声明为空数组 → contents=[] 但 metaOk=true（这份读得懂，只是声明为空）', () => {
    const meta = readBackupMetaFromText(JSON.stringify({ _aibarBackup: { contents: [], auto: false } }));
    assert.deepStrictEqual(meta, { contents: [], auto: false, metaOk: true, summary: undefined });
    // 与「读不懂」的区别就在这个 true 上：UI 据此显示「空备份」而不是「元信息不可读」
    assert.equal(meta.metaOk, true);
  });

  test('③ 解析成功但没有 _aibarBackup（老格式 / 手动导出） → contents=[] metaOk=false auto 不得为 true', () => {
    const meta = readBackupMetaFromText(LEGACY_BACKUP);
    assert.deepStrictEqual(meta.contents, []);
    assert.equal(meta.metaOk, false);
    assert.equal(meta.auto, false); // 修复前这里是 true：手动导出被标成了「自动备份」
    // 数据本体还在，条数摘要照给——回滚看的是文件内容
    assert.deepStrictEqual(meta.summary, { sessions: 1, prompts: 2, notes: undefined });
  });

  test('④ 有 _aibarBackup 但没有 contents 字段 → metaOk=false，不替它猜装了什么', () => {
    const meta = readBackupMetaFromText(JSON.stringify({ _aibarBackup: { auto: true }, sessions: [] }));
    assert.deepStrictEqual(meta.contents, []);
    assert.equal(meta.metaOk, false);
    assert.equal(meta.auto, false);
  });

  test('⑤ 解析失败（非法 JSON）→ contents=[] metaOk=false auto=false summary=undefined', () => {
    const meta = readBackupMetaFromText('{"_aibarBackup": {"contents": ["ses');
    assert.deepStrictEqual(meta, { contents: [], auto: false, metaOk: false, summary: undefined });
  });

  test('⑥ 空文本 / 纯空白 → 同上（对照场景：文件被清空、读盘失败后 ipc 传入空串）', () => {
    for (const raw of ['', '   ', '\n']) {
      const meta = readBackupMetaFromText(raw);
      assert.deepStrictEqual(meta, { contents: [], auto: false, metaOk: false, summary: undefined });
    }
  });

  test('⑦ 边界：JSON 合法但不是对象（null / 数组 / 裸字符串）→ metaOk=false', () => {
    for (const raw of ['null', '[]', '"hello"', '123']) {
      assert.equal(readBackupMetaFromText(raw).metaOk, false);
      assert.deepStrictEqual(readBackupMetaFromText(raw).contents, []);
    }
  });

  test('⑧ 边界：auto 未声明时不许标成「自动备份」（没写 = 不知道，不知道就按手动）', () => {
    const meta = readBackupMetaFromText(JSON.stringify({ _aibarBackup: { contents: ['prompts'] } }));
    assert.equal(meta.metaOk, true);
    assert.equal(meta.auto, false);
  });

  test('⑨ 边界：声明项全部非法 → contents=[] 且 metaOk=true（有声明，只是没有一个能认的分类）', () => {
    const meta = readBackupMetaFromText(JSON.stringify({ _aibarBackup: { contents: ['nope', 7] } }));
    assert.deepStrictEqual(meta.contents, []);
    assert.equal(meta.metaOk, true);
  });

  test('⑩ 护栏：任何输入都不得回落「全四项」——这是 V1.8 T05b 修的那句谎话', () => {
    const inputs = [
      FULL_BACKUP, // 真·全量：唯一允许出现全四项的输入（而且得是它自己声明的）
      LEGACY_BACKUP,
      '{"_aibarBackup": {"contents": []}}',
      '{"_aibarBackup": {"auto": true}}',
      'not json at all',
      '',
      'null',
    ];
    for (const raw of inputs) {
      const meta = readBackupMetaFromText(raw);
      if (raw === FULL_BACKUP) {
        assert.deepStrictEqual(meta.contents, ALL_FOUR, '真全量备份应当保留它自己声明的全四项');
        assert.equal(meta.metaOk, true);
      } else {
        assert.deepStrictEqual(meta.contents, [], `不得回落全四项：${JSON.stringify(raw)}`);
        // 读不懂的一律不带「自动」徽标，也不得有分类
        if (meta.metaOk === false) assert.equal(meta.auto, false);
      }
    }
  });

  test('⑪ 纯函数：同一输入两次调用结果相等，且不看时钟', () => {
    const a = readBackupMetaFromText(FULL_BACKUP);
    const b = readBackupMetaFromText(FULL_BACKUP);
    assert.deepStrictEqual(a, b);
    assert.notStrictEqual(a.contents, b.contents, '每次都应返回新数组，调用方改它不影响下一次');
  });
});

describe('backup-meta.js 保持「可在纯 Node 里 require」', () => {
  test('编译产物里不得出现 require("electron")（抽函数的全部意义所在）', () => {
    const src = fs.readFileSync(path.join(here, '..', 'dist-electron', 'main', 'backup-meta.js'), 'utf-8');
    assert.equal(/require\("electron"\)/.test(src), false);
    assert.equal(/node:fs/.test(src), false);
  });
});

describe('normalizeContents · 写入侧语义（V1.8 T05 加 export 只为把它钉住）', () => {
  test('null → 全四项：写入语境里「空 = 全选」是对的，必须保持', () => {
    assert.deepStrictEqual(normalizeContents(null), ALL_FOUR);
  });

  test('undefined / 非数组 → 同样回落全四项', () => {
    assert.deepStrictEqual(normalizeContents(undefined), ALL_FOUR);
    assert.deepStrictEqual(normalizeContents('sessions'), ALL_FOUR);
  });

  test('空数组 → 全四项（与展示侧的「声明为空」相反：写备份宁可多备，不能漏备）', () => {
    assert.deepStrictEqual(normalizeContents([]), ALL_FOUR);
  });

  test('合法项保留顺序，非法项过滤掉', () => {
    assert.deepStrictEqual(normalizeContents(['notes', 'sessions', 'nope']), ['notes', 'sessions']);
  });

  test('返回新数组：调用方篡改结果不会污染下一次调用', () => {
    const first = normalizeContents(null);
    first.length = 0;
    assert.deepStrictEqual(normalizeContents(null), ALL_FOUR);
  });
});

describe('classifyError · 备份失败要说清原因', () => {
  const err = (code) => Object.assign(new Error(`boom:${code}`), { code });

  test('ENOSPC → 磁盘空间不足', () => {
    assert.equal(classifyError(err('ENOSPC')), '磁盘空间不足，请清理后重试');
  });

  test('EACCES → 备份路径没有写入权限', () => {
    assert.equal(classifyError(err('EACCES')), '备份路径没有写入权限，请在设置里换一个位置');
  });

  test('ENOENT → 备份路径不存在或已被删除', () => {
    assert.equal(classifyError(err('ENOENT')), '备份路径不存在或已被删除');
  });

  test('EPERM 与 EACCES 同一句文案（Windows 上更常见的是 EPERM）', () => {
    assert.equal(classifyError(err('EPERM')), '备份路径没有写入权限，请在设置里换一个位置');
  });

  test('未知 code → 回落原始 message，不丢信息', () => {
    assert.equal(classifyError(err('EWEIRD')), 'boom:EWEIRD');
  });
});
