/**
 * 「最近删除」与「恢复前预览」的界面文案单测。
 *
 * 被测对象是 src/renderer/features/history/logic.ts 的纯函数（编译产物
 * dist-electron/renderer/features/history/logic.js）。
 *
 * 为什么这些字符串值得一组用例：
 * 它们全都长在「救数据」的路径上，写错了**不会报错**——
 * 「还剩 0 天」却还能点恢复、「未知」被写成「0 条」、预览卡把读不懂的备份说成
 * 「包含会话/提示词」，用户都会照着这句话做决定。所以逐条钉死。
 *
 * 运行：npm run build 后执行  node --test tests/ui-history-recycle.test.mjs
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const logic = require(
  path.join(here, '..', 'dist-electron', 'renderer', 'features', 'history', 'logic.js'),
);

const {
  DAY_MS,
  RECYCLE_RETENTION_DAYS,
  backupPreviewFields,
  backupPreviewHeadline,
  backupSummaryLine,
  deletedAgoText,
  describeBackupContents,
  expiresAtOf,
  formatBackupTime,
  formatBytes,
  isExpired,
  isExpiringSoon,
  normalizeRecycleEntries,
  purgeConfirmText,
  purgedText,
  recycleEmptyText,
  recycleErrorText,
  recycleHintText,
  recycleRowMeta,
  recycleSectionTitle,
  recycleUnavailableText,
  remainingDays,
  remainingText,
  restoreConfirmText,
  restoredText,
  visibleRecycle,
} = logic;

const NOW = new Date(2026, 9, 17, 15, 2, 0).getTime(); // 本地时间 2026-10-17 15:02

/** 造一条「最近删除」记录：deletedDaysAgo 天前删的 */
function item(id, { title = id, messageCount = 0, deletedDaysAgo = 1, leftDays = 29 } = {}) {
  return {
    id,
    title,
    messageCount,
    deletedAt: NOW - deletedDaysAgo * DAY_MS,
    expiresAt: NOW + leftDays * DAY_MS,
  };
}

/* ============================================================
 * 一、保留期与筛选
 * ============================================================ */

describe('最近删除 · 保留期筛选', () => {
  test('保留期常量与主进程同口径（30 天）', () => {
    assert.equal(RECYCLE_RETENTION_DAYS, 30);
    assert.equal(DAY_MS, 86_400_000);
  });

  test('expiresAtOf 缺字段时按 deletedAt + 30 天现算', () => {
    assert.equal(expiresAtOf({ deletedAt: 0, expiresAt: 1000 }), 1000);
    assert.equal(expiresAtOf({ deletedAt: 0 }), 30 * DAY_MS);
    assert.equal(expiresAtOf({ deletedAt: 0, expiresAt: Number.NaN }), 30 * DAY_MS);
  });

  test('isExpired 边界：到点即过期', () => {
    assert.equal(isExpired({ deletedAt: 0, expiresAt: 10 }, 9), false);
    assert.equal(isExpired({ deletedAt: 0, expiresAt: 10 }, 10), true);
  });

  test('visibleRecycle 丢掉过期项并按删除时间倒序（同刻按 id 稳定排序）', () => {
    const list = [
      item('a', { deletedDaysAgo: 5, leftDays: 25 }),
      item('b', { deletedDaysAgo: 1, leftDays: 29 }),
      item('c', { deletedDaysAgo: 31, leftDays: -1 }), // 已过期
      item('d', { deletedDaysAgo: 5, leftDays: 25 }), // 与 a 同刻
    ];
    assert.deepEqual(visibleRecycle(list, NOW).map((x) => x.id), ['b', 'a', 'd']);
  });

  test('剩余天数 / 剩余文案：向上取整，过期不显示负数', () => {
    assert.equal(remainingDays({ deletedAt: 0, expiresAt: NOW + 30 * DAY_MS }, NOW), 30);
    assert.equal(remainingDays({ deletedAt: 0, expiresAt: NOW + 0.2 * DAY_MS }, NOW), 1);
    assert.equal(remainingDays({ deletedAt: 0, expiresAt: NOW - 1 }, NOW), 0);
    assert.equal(remainingText({ deletedAt: 0, expiresAt: NOW + 27 * DAY_MS }, NOW), '还有 27 天清理');
    assert.equal(remainingText({ deletedAt: 0, expiresAt: NOW - 1 }, NOW), '即将清理');
  });

  test('deletedAgoText：刚刚 / 今天 / 昨天 / N 天前', () => {
    assert.equal(deletedAgoText(NOW, NOW), '刚刚删除');
    assert.equal(deletedAgoText(NOW + 5000, NOW), '刚刚删除', '时钟回拨不得出现负数天');
    assert.equal(deletedAgoText(NOW - 3 * 60 * 60 * 1000, NOW), '今天删除');
    assert.equal(deletedAgoText(NOW - DAY_MS, NOW), '昨天删除');
    assert.equal(deletedAgoText(NOW - 3 * DAY_MS, NOW), '3 天前删除');
  });

  test('recycleRowMeta：三段拼装，绝不出现 undefined', () => {
    assert.equal(
      recycleRowMeta(item('a', { messageCount: 5, deletedDaysAgo: 1, leftDays: 29 }), NOW),
      '5 条消息 · 昨天删除 · 还有 29 天清理',
    );
    assert.equal(
      recycleRowMeta({ id: 'x', title: 'x', messageCount: Number.NaN, deletedAt: NOW, expiresAt: NOW + DAY_MS }, NOW),
      '0 条消息 · 刚刚删除 · 还有 1 天清理',
    );
  });

  test('isExpiringSoon / recycleHintText：3 天内到期要单独提醒', () => {
    assert.equal(isExpiringSoon(item('a', { leftDays: 2 }), NOW), true);
    assert.equal(isExpiringSoon(item('a', { leftDays: 3 }), NOW), true);
    assert.equal(isExpiringSoon(item('a', { leftDays: 4 }), NOW), false);
    assert.equal(isExpiringSoon(item('a', { leftDays: 0 }), NOW), false, '已过期的不算「快到期」，它是没了');

    const soon = [item('a', { leftDays: 1 }), item('b', { leftDays: 20 })];
    assert.equal(recycleHintText(soon, NOW), '保留 30 天，其中 1 条不到 3 天就会被清理。');
    assert.equal(recycleHintText([item('b', { leftDays: 20 })], NOW), '保留 30 天，到期自动清理。');
  });
});

describe('最近删除 · 标题与确认文案', () => {
  test('recycleSectionTitle 带条数，空时不带', () => {
    assert.equal(recycleSectionTitle(0), '最近删除');
    assert.equal(recycleSectionTitle(2), '最近删除（2）');
    assert.equal(recycleSectionTitle(Number.NaN), '最近删除');
  });

  test('空态 / 不可用 / 读取失败的文案都不撒谎', () => {
    assert.match(recycleEmptyText(), /30 天/, '空态要说明保留期');
    /**
     * V1.0.0-alpha：这条断言原来要求「未接线时要说明缺哪个通道」，即让文案里出现
     * `aibar:recycle:list` 这种内部通道名。但那段文案是**给老师看的** ——
     * 他既不知道 channel 是什么，也做不了任何事。
     * 真正的意图是「不能把『读不到』伪装成『没有已删除的会话』」，所以改成守这个意图：
     * 必须能看出是读取出了问题、并且给得出一句可行动的话。
     */
    assert.doesNotMatch(recycleUnavailableText(), /aibar:[a-z:-]+/i, '不许把内部通道名甩给老师');
    assert.match(recycleUnavailableText(), /重启|诊断包|稍后|再试/, '要给出可行动的话');
    assert.doesNotMatch(recycleUnavailableText(), /没有已删除/, '未接线时绝不能声称「没有已删除的会话」');
    assert.match(recycleErrorText('磁盘忙'), /磁盘忙/);
    assert.match(recycleErrorText('   '), /读取失败/);
  });

  test('彻底删除要二次确认并点名会话', () => {
    assert.equal(purgeConfirmText('周测复盘'), '「周测复盘」将从回收站里彻底删除，无法再恢复。确定吗？');
    assert.match(purgeConfirmText('  '), /未命名会话/);
  });

  test('恢复 / 彻底删除的成功提示', () => {
    assert.equal(restoredText('周测复盘'), '已恢复会话「周测复盘」');
    assert.equal(purgedText('周测复盘'), '已彻底删除「周测复盘」');
  });
});

describe('最近删除 · IPC 返回值收敛', () => {
  test('逐字段校验，坏条目丢弃；默认标题兜底；结果按时间倒序', () => {
    const raw = [
      { id: 'a', title: 'A', messageCount: 2, deletedAt: NOW - DAY_MS, expiresAt: NOW + 29 * DAY_MS },
      { id: 'b', title: '   ', messageCount: 1.7, deletedAt: NOW - 2 * DAY_MS, expiresAt: NOW + 28 * DAY_MS },
      { id: '', title: '空 id', deletedAt: NOW }, // 丢弃
      { id: 'c', deletedAt: Number.NaN }, // 丢弃
      { id: 'd', title: '过期', deletedAt: NOW - 40 * DAY_MS, expiresAt: NOW - 10 * DAY_MS }, // 过期丢弃
      null,
      'x',
    ];
    const out = normalizeRecycleEntries(raw, NOW);
    assert.deepEqual(out.map((x) => x.id), ['a', 'b']);
    assert.equal(out[1].title, '未命名会话', '空白标题兜底');
    assert.equal(out[1].messageCount, 1, '条数取整');
  });

  test('非数组输入返回空数组（不抛错）', () => {
    for (const bad of [null, undefined, 'x', 42, {}]) {
      assert.deepEqual(normalizeRecycleEntries(bad, NOW), []);
    }
  });
});

/* ============================================================
 * 二、恢复备份预览
 * ============================================================ */

/** 造一份备份条目（BackupEntry 的子集） */
function entry(overrides = {}) {
  return {
    file: 'aibar-backup-2026-10-17-15-02-00-000.json',
    size: 4096,
    ts: NOW,
    contents: ['sessions', 'prompts', 'settings', 'notes'],
    auto: true,
    metaOk: true,
    summary: { sessions: 3, prompts: 8, notes: 0 },
    ...overrides,
  };
}

describe('恢复备份 · 字段与文案', () => {
  test('formatBytes 三档 + 脏数据不产出 NaN', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(1023), '1023 B');
    assert.equal(formatBytes(1024), '1.0 KB');
    assert.equal(formatBytes(1536), '1.5 KB');
    assert.equal(formatBytes(1024 * 1024), '1.0 MB');
    assert.equal(formatBytes(2.5 * 1024 * 1024), '2.5 MB');
    assert.equal(formatBytes(Number.NaN), '0 B');
    assert.equal(formatBytes(-5), '0 B');
  });

  test('formatBackupTime 固定格式（不依赖系统 locale）', () => {
    assert.equal(formatBackupTime(new Date(2026, 9, 17, 15, 2, 30).getTime()), '2026-10-17 15:02');
    assert.equal(formatBackupTime(new Date(2026, 0, 5, 9, 7, 0).getTime()), '2026-01-05 09:07');
    assert.equal(formatBackupTime(Number.NaN), '时间未知');
  });

  test('describeBackupContents：读不懂时绝不列四项', () => {
    assert.equal(describeBackupContents(entry()), '会话 · 提示词 · 设置 · 便签');
    assert.equal(describeBackupContents(entry({ contents: ['sessions'] })), '会话');
    assert.equal(
      describeBackupContents(entry({ metaOk: false, contents: [] })),
      '元信息不可读，恢复以文件内容为准',
    );
    assert.equal(
      describeBackupContents(entry({ metaOk: undefined, contents: ['sessions', 'notes'] })),
      '会话 · 便签',
      'metaOk 缺失（老主进程）不等于读不懂，有声明就照实显示',
    );
    assert.equal(describeBackupContents(entry({ contents: [] })), '这份备份未声明包含内容');
    assert.equal(describeBackupContents(entry({ contents: ['bogus'] })), '这份备份未声明包含内容');
  });

  test('backupSummaryLine：缺项写「未知」，不写 0', () => {
    assert.equal(backupSummaryLine(entry()), '3 条会话 · 8 条提示词 · 0 条便签');
    assert.equal(backupSummaryLine(entry({ summary: { sessions: 3 } })), '3 条会话 · 未知条提示词 · 未知条便签');
    assert.equal(backupSummaryLine(entry({ summary: undefined })), '未知条会话 · 未知条提示词 · 未知条便签');
  });

  test('backupPreviewFields：字段顺序与内容（预览卡就是按这个顺序渲染）', () => {
    const fields = backupPreviewFields(entry());
    assert.deepEqual(
      fields.map((f) => f.label),
      ['备份时间', '文件大小', '会话', '提示词', '便签', '包含内容', '来源', '文件名'],
    );
    const byLabel = Object.fromEntries(fields.map((f) => [f.label, f.value]));
    assert.equal(byLabel['备份时间'], '2026-10-17 15:02');
    assert.equal(byLabel['文件大小'], '4.0 KB');
    assert.equal(byLabel['会话'], '3 条');
    assert.equal(byLabel['提示词'], '8 条');
    assert.equal(byLabel['便签'], '0 条');
    assert.equal(byLabel['包含内容'], '会话 · 提示词 · 设置 · 便签');
    assert.equal(byLabel['来源'], '自动备份');
    assert.equal(byLabel['文件名'], 'aibar-backup-2026-10-17-15-02-00-000.json');

    assert.equal(backupPreviewFields(entry({ auto: false }))[6].value, '手动导出');
    assert.equal(backupPreviewFields(entry({ auto: undefined }))[6].value, '未知');
  });

  test('backupPreviewHeadline：读不懂的备份要说清「以文件内容为准」', () => {
    assert.match(backupPreviewHeadline(entry()), /2026-10-17 15:02/);
    assert.match(backupPreviewHeadline(entry()), /3 条会话/);
    assert.match(backupPreviewHeadline(entry({ metaOk: false })), /元信息读不懂/);
  });

  test('restoreConfirmText：必须同时说清「覆盖」与「无法撤销」', () => {
    const text = restoreConfirmText(entry());
    assert.match(text, /覆盖/);
    assert.match(text, /无法撤销/);
    assert.match(text, /2026-10-17 15:02/);
    assert.match(text, /4\.0 KB/);
    assert.match(text, /3 条会话/);
  });
});
