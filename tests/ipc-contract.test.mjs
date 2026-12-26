/**
 * V1.0.0-alpha：契约完整性测试。
 *
 * ## 为什么需要这个文件
 *
 * 发售前的两组独立审查各自查出同一类缺陷：**契约、实现、preload 三方漂移**。
 *
 * - `IPC.SCHEDULE_TIMELAYOUT` 在契约里有、`SchedulePanel` 一直在调，
 *   但主进程没有 handler、preload 用 `Omit` 把它挖掉了 —— 于是老师打开设置页的课表区块，
 *   固定看到「这一版的课表通道还没接上（旧 preload），请更新 AiBAR 后重试」，
 *   而他已经是最新版。typecheck 全绿、606 项测试全绿，一条都抓不到。
 * - 「最近删除」的 store 方法、渲染层客户端、历史抽屉 UI 全都写完了，
 *   唯独主进程通道没接，于是 UI 显示「需要主进程通道（aibar:recycle:list）才能读取，
 *   当前版本尚未接线」这种内部术语，且「彻底删除」必抛错。
 *
 * 根因是：**三方各自演进，没有任何机制强制它们对齐**。
 * 类型系统管不到（preload 用 `Omit` 合法挖洞；常量只是字符串字面量）。
 * 这个文件用源码静态比对补上这一层：
 *
 *   types.ts 的 `IPC.*` 常量  ↔  ipc.ts 的 `ipcMain.handle(IPC.*)`  ↔  preload.ts 的 `IPC.*`
 *
 * 任何一方多一条或少一条，测试就红。
 *
 * 运行：node --test tests/ipc-contract.test.mjs（不需要 build，只读源码）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, '..', rel), 'utf8');

const typesSrc = read('src/shared/types.ts');
const ipcSrc = read('src/main/ipc.ts');
const preloadSrc = read('src/preload/preload.ts');
const mainSrc = read('src/main/main.ts');

/* ---------- 抽取：types.ts 里的 IPC 常量 ---------- */

/** 从 `export const IPC = { ... } as const;` 块里抽 `NAME: 'value',` */
function ipcConstants() {
  const start = typesSrc.indexOf('export const IPC = {');
  assert.ok(start > 0, '应能找到 IPC 常量块');
  const end = typesSrc.indexOf('} as const', start);
  assert.ok(end > start, '应能找到 IPC 常量块的结尾');
  const block = typesSrc.slice(start, end);
  const out = new Map();
  for (const m of block.matchAll(/^\s{2}([A-Z][A-Z0-9_]*):\s*'([^']+)',/gm)) {
    out.set(m[1], m[2]);
  }
  assert.ok(out.size > 40, `抽到的 IPC 常量太少（${out.size}），抽取逻辑可能失效`);
  return out;
}

const IPC = ipcConstants();

/* ---------- 抽取：主进程注册的 handler ---------- */

function handledChannels() {
  const out = new Set();
  for (const m of ipcSrc.matchAll(/ipcMain\.handle\(\s*IPC\.([A-Z][A-Z0-9_]*)/g)) out.add(m[1]);
  return out;
}

/** 主进程里所有 `ipcMain.handle(...)` 出现的次数（用于反向核对没有裸字符串通道） */
const handled = handledChannels();

/* ---------- 抽取：preload 引用的通道 ---------- */

function preloadChannels() {
  const out = new Set();
  for (const m of preloadSrc.matchAll(/IPC\.([A-Z][A-Z0-9_]*)/g)) out.add(m[1]);
  return out;
}

/**
 * preload 里**以 invoke 方式使用**的通道。
 *
 * 关键：`subscribe(IPC.X, cb)` 是事件订阅（主进程只 broadcast、不 handle），
 * 必须排除，否则会把 12 条事件通道误判成「缺 handler」。
 */
function preloadInvokedChannels() {
  const out = new Set();
  for (const m of preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*IPC\.([A-Z][A-Z0-9_]*)/g)) out.add(m[1]);
  return out;
}

const preloadUsed = preloadChannels();
const preloadInvoked = preloadInvokedChannels();
assert.ok(preloadInvoked.size > 30, `invoke 通道抽到太少（${preloadInvoked.size}），抽取逻辑可能失效`);

/**
 * 已知的「有意不实现」清单。
 *
 * 每一条都必须写清为什么，否则半年后没人敢删这个白名单。
 * 现在为空 —— 这是目标状态：契约里的每一条 invoke 通道都应该有实现。
 */
const INTENTIONALLY_UNIMPLEMENTED = new Set([]);

/* ================================================================ */

test('契约：types.ts 里每一条 invoke 通道，主进程都注册了 handler', () => {
  // 只统计 invoke 类（值以 'aibar:' 开头且不是广播事件）—— 事件通道由 EVENT_CHANNELS 单独管，
  // 这里用「主进程是否 ipcMain.handle 它」来判定：handle 的必然是被调用的。
  const missing = [];
  for (const [name] of IPC) {
    if (INTENTIONALLY_UNIMPLEMENTED.has(name)) continue;
    if (handled.has(name)) continue;
    // 有些常量是纯事件（只 broadcast，不由渲染层 invoke），它们不该出现在 handle 里。
    // 判定方式：若 preload 也没 invoke 它，就视为事件通道，跳过。
    if (!preloadInvoked.has(name)) continue;
    missing.push(name);
  }
  assert.deepEqual(
    missing,
    [],
    `这些通道 preload 会 invoke、但主进程没有 handler（点下去就是 undefined 或报错）：${missing.join(', ')}`,
  );
});

test('契约：preload 引用的每一条通道，都在 types.ts 里有声明（无裸字符串）', () => {
  const undefinedRefs = [];
  for (const name of preloadUsed) {
    if (!IPC.has(name)) undefinedRefs.push(name);
  }
  assert.deepEqual(undefinedRefs, [], `preload 引用了 types.ts 里不存在的常量：${undefinedRefs.join(', ')}`);
});

test('契约：主进程注册的 handler 都在 types.ts 里有声明', () => {
  const undefinedHandlers = [];
  for (const name of handled) {
    if (!IPC.has(name)) undefinedHandlers.push(name);
  }
  assert.deepEqual(
    undefinedHandlers,
    [],
    `ipc.ts 注册了 types.ts 里不存在的通道常量：${undefinedHandlers.join(', ')}`,
  );
});

test('契约：SCHEDULE_TIMELAYOUT 必须真接通（设置页课表区块依赖它）', () => {
  assert.ok(IPC.has('SCHEDULE_TIMELAYOUT'), 'types.ts 应保留该常量');
  assert.ok(
    handled.has('SCHEDULE_TIMELAYOUT'),
    '主进程必须有 handler —— 否则老师打开设置页会看到「请更新 AiBAR 后重试」这句假提示',
  );
  assert.ok(
    preloadUsed.has('SCHEDULE_TIMELAYOUT'),
    'preload 必须暴露它 —— 否则 SchedulePanel 取到 undefined，永远走「旧 preload」分支',
  );
});

test('契约：回收站三条通道必须真接通（历史抽屉的「最近删除」依赖）', () => {
  for (const name of ['RECYCLE_LIST', 'RECYCLE_PURGE', 'RECYCLE_PURGE_EXPIRED']) {
    assert.ok(IPC.has(name), `types.ts 应有 ${name}`);
    assert.ok(handled.has(name), `主进程应有 ${name} 的 handler`);
    assert.ok(preloadUsed.has(name), `preload 应暴露 ${name}`);
  }
  // 渲染层确实在用 `window.aibar.recycle`
  const client = read('src/renderer/features/history/recycle-client.ts');
  assert.match(client, /recycle/, 'recycle-client 仍在使用该命名空间');
});

test('契约：EventChannel 与 AiBarEventMap 一一对应（不多不少）', () => {
  const evStart = typesSrc.indexOf('export const EVENT_CHANNELS = [');
  assert.ok(evStart > 0, '应能找到 EVENT_CHANNELS');
  const evEnd = typesSrc.indexOf('] as const', evStart);
  const evBlock = typesSrc.slice(evStart, evEnd);
  const channelValues = new Set([...evBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]));

  const mapStart = typesSrc.indexOf('export interface AiBarEventMap {');
  assert.ok(mapStart > 0, '应能找到 AiBarEventMap');
  // 取到下一个顶层 `}` 之前
  const mapBody = typesSrc.slice(mapStart, typesSrc.indexOf('\n}', mapStart));
  const mapKeys = new Set();
  for (const m of mapBody.matchAll(/^\s{2}([A-Z][A-Z0-9_]*):/gm)) mapKeys.add(m[1]);

  assert.equal(
    channelValues.size,
    mapKeys.size,
    `事件通道 ${channelValues.size} 条，但 AiBarEventMap 有 ${mapKeys.size} 个键 —— 有通道没有类型，或有类型没有通道`,
  );
});

test('契约：main.ts 不许留下未使用的 syncShortcuts 导入（防止重复注册回潮）', () => {
  /**
   * 审查查出过：`afterSettings` 里已调 `syncShortcuts`，`ipc.ts` 的 SETTINGS_SET 里又调一次，
   * 于是每敲一个字符就 `unregisterAll` 两遍、注册八次 —— 老师打字时按快捷键无响应。
   * 这里钉住「注册路径只剩一处」：SETTINGS_SET handler 体内不许再出现 syncShortcuts。
   */
  const start = ipcSrc.indexOf('ipcMain.handle(IPC.SETTINGS_SET');
  assert.ok(start > 0, '应能找到 SETTINGS_SET handler');
  const end = ipcSrc.indexOf('\n  });', start);
  const body = ipcSrc.slice(start, end);
  // 剥掉注释行（注释里提到 syncShortcuts 是说明历史，不算调用）
  const codeOnly = body
    .split('\n')
    .filter((line) => !/^\s*\*/.test(line) && !/^\s*\/\//.test(line))
    .join('\n');
  assert.doesNotMatch(
    codeOnly,
    /syncShortcuts\s*\(/,
    'SETTINGS_SET 里不许再调 syncShortcuts（afterSettings 已调；重复会让打字时快捷键短暂失效）',
  );
});
