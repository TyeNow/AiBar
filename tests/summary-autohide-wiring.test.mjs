/**
 * N13 回归（Valpha-fix3）：摘要浮窗的收起时长必须**读设置**，不能被写死覆盖。
 *
 * ## 缺陷原委
 *
 * `store.ts` / `settings-migrate.ts` / `summary-window.ts` 三处都把
 * `summaryPopover.autoHideMs` 当可配项（默认 4000，0=常驻，夹取 2000–10000），
 * 但 `ipc.ts` 改写回执那一次 `summaryWindow.show({... autoHideMs: 0 })` 把 0 硬编码了。
 * 于是老师在设置里改「收起时长」完全没有效果——控件看得见、点了没反应，
 * 正是用户反复抱怨的那一类「代码在、用户看不见」。
 *
 * 本文件用源码静态对账钉死：改写回执的 show 调用不得出现字面量 0，
 * 且必须引用设置；再测一遍设置迁移的夹取契约没被改坏。
 *
 * 运行：npm run build 后 node --test tests/summary-autohide-wiring.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, '..', rel), 'utf8');
const { clampAutoHideMs, DEFAULT_SUMMARY_POPOVER } = require(
  path.join(here, '..', 'dist-electron', 'shared', 'settings-migrate.js'),
);

test('接线：改写回执的 show 不得把 autoHideMs 写成字面量 0', () => {
  const src = read('src/main/ipc.ts');
  const showCall = src.slice(src.indexOf("title: '课件已改写'"), src.indexOf("title: '课件已改写'") + 900);
  assert.ok(showCall.length > 100, '应能定位到改写回执的 show 调用');
  assert.doesNotMatch(showCall, /autoHideMs:\s*0\b/, '硬编码 0 会覆盖掉老师设置');
  assert.match(showCall, /autoHideMs:\s*[A-Za-z_$]/, '必须取自变量/设置而不是字面量');
});

test('接线：show 之前必须真的读了 summaryPopover 设置', () => {
  const src = read('src/main/ipc.ts');
  assert.match(src, /summaryPopover\?\.autoHideMs|summaryPopover\.autoHideMs/, '要从设置里取时长');
});

test('契约：默认 4000ms，0=唯一常驻哨兵，其余夹到 2000–10000', () => {
  assert.equal(DEFAULT_SUMMARY_POPOVER.autoHideMs, 4000);
  assert.equal(clampAutoHideMs(0), 0, '0 必须保留为常驻，不能被夹成 2000');
  assert.equal(clampAutoHideMs(1000), 2000);
  assert.equal(clampAutoHideMs(99999), 10000);
  assert.equal(clampAutoHideMs(6000), 6000);
  assert.equal(clampAutoHideMs('6000'), 6000, '设置页的 number input 可能给字符串');
  assert.equal(clampAutoHideMs('bad'), 4000);
  assert.equal(clampAutoHideMs(undefined), 4000);
  // 脏值一律回落默认，不再静默变成 2000 或常驻。
  // 0 是唯一的常驻哨兵：若 -1 也算常驻，未来「负值」语义会与定时器判断打架。
  assert.equal(clampAutoHideMs(-1), 4000, '负数按脏值回落默认，不产生负定时器');
  assert.equal(clampAutoHideMs(null), 4000, 'null 曾被 Number(null)=0 夹成 2000');
  assert.equal(clampAutoHideMs(''), 4000, '空串不能被当成 0');
  assert.equal(clampAutoHideMs(false), 4000, '布尔不是时长');
});

test('契约：enabled=false 时整窗可关闭', () => {
  assert.equal(DEFAULT_SUMMARY_POPOVER.enabled, true);
  const src = read('src/main/ipc.ts');
  assert.match(src, /summaryPopover\?\.enabled/, 'show 之前要检查总开关');
});
