/**
 * 可见性审计脚本的自测（N18）。
 *
 * 被测对象：`scripts/audit-visibility.cjs` 导出的纯函数（parseRegistry / parseInventory / audit）。
 * 为什么要单独测一个「审计脚本」：审计红绿本身也是代码，它要是永远返回 ok，
 * 就等于给设置页发了一张免检通行证——比没有审计更危险。
 *
 * 运行：`node --test tests/visibility-audit.test.mjs`（不依赖 build）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const auditMod = require(path.join(here, '..', 'scripts', 'audit-visibility.cjs'));

const { audit, parseRegistry, parseInventory, readSettingsSourceText } = auditMod;

/** 造一份最小总表源码（必须是字面量写法，与 registry.ts 同构） */
function registryWith(rows) {
  return [
    'export const SETTINGS_REGISTRY: SettingDescriptor[] = [',
    ...rows.map(
      (r) =>
        `  { id: '${r.id}', group: '${r.group ?? 'general'}', label: '${r.label}', defaultVisible: ${r.defaultVisible === false ? 'false' : 'true'} },`,
    ),
    '];',
  ].join('\n');
}

/** 造一份清单 JSON */
function inventoryWith(rows) {
  return JSON.stringify({
    controls: rows.map((r) => ({
      id: r.id,
      label: `${r.label}（清单）`,
      group: r.group ?? 'general',
      defaultVisible: r.defaultVisible !== false,
    })),
  });
}

/* ① 三段差集都要能被检出 ------------------------------------------ */

test('差集能被检出：registry-only / inventory-only / not-rendered 各命中一条', () => {
  const registrySrc = registryWith([
    { id: 'a', label: '甲' }, // 在 JSX 里存在
    { id: 'b', label: '乙' }, // 清单里没有 → registry-only
    { id: 'c', label: '丙' }, // JSX 里没有 → not-rendered
  ]);
  const inventoryText = inventoryWith([
    { id: 'a', label: '甲' }, // 表里也有 → 一致
    { id: 'c', label: '丙' }, // 表里也有 → 会在 not-rendered 里出现
    { id: 'd', label: '丁' }, // 表里没有 → inventory-only
  ]);
  const sourceText =
    'const x = <span data-setting-id="a">甲</span>;<span data-setting-id="b">乙</span>;';

  const r = audit({ registrySrc, inventoryText, sourceText });

  assert.deepEqual(r.registryOnly, ['b']);
  assert.deepEqual(r.inventoryOnly, ['d']);
  assert.equal(r.notRendered.length, 1);
  assert.ok(r.notRendered[0].startsWith('c'), `not-rendered 应包含 c，实际 ${r.notRendered[0]}`);
  assert.equal(r.ok, false, '有差集就不能算通过');
});

/* ② 全空时通过 ---------------------------------------------------- */

test('三段全空 → ok=true（这是允许提交的唯一状态）', () => {
  const registrySrc = registryWith([{ id: 'gen.a', label: '甲' }]);
  const inventoryText = inventoryWith([{ id: 'gen.a', label: '甲' }]);
  const sourceText = '<label data-setting-id="gen.a">甲</label>';

  const r = audit({ registrySrc, inventoryText, sourceText });
  assert.equal(r.ok, true);
  assert.deepEqual(r.registryOnly, []);
  assert.deepEqual(r.inventoryOnly, []);
  assert.deepEqual(r.notRendered, []);
  assert.equal(r.total, 1);
});

test('证据等级：优先 data-setting-id，退到 settingId，再退到文案', () => {
  const registrySrc = registryWith([
    { id: 'x.one', label: '一' },
    { id: 'x.two', label: '二' },
    { id: 'x.three', label: '三' },
  ]);
  const inventoryText = inventoryWith([
    { id: 'x.one', label: '一' },
    { id: 'x.two', label: '二' },
    { id: 'x.three', label: '三' },
  ]);
  const sourceText = [
    '<div data-setting-id="x.one">一</div>',
    '<Toggle settingId="x.two" label="二" />',
    '<span>三</span>',
  ].join('\n');

  const r = audit({ registrySrc, inventoryText, sourceText });
  const map = Object.fromEntries(r.evidence.map((e) => [e.id, e.evidence]));
  assert.equal(map['x.one'], 'data-setting-id');
  assert.equal(map['x.two'], 'settingId');
  assert.equal(map['x.three'], 'label');
  assert.equal(r.ok, true);
});

/* ③ 坏 JSON 必须报错，不能退化成「一堆差集」 ------------------------ */

test('清单 JSON 解析失败 → 抛出带文件名的错误（不能让假差集淹没真因）', () => {
  assert.throws(
    () => parseInventory('{ "controls": [ oops ] }'),
    /docs\/ui-inventory\.json 不是合法 JSON/,
  );
  assert.throws(() => parseInventory('[]'), /顶层必须是 \{ "controls": \[\.\.\.\] \}/);
  assert.throws(() => parseInventory('{ "controls": [ {} ] }'), /缺少 id/);
});

/* ④ 重复 id 必须报警 ---------------------------------------------- */

test('总表里 id 重复 → duplicates 非空且 ok=false（否则一个控件消失会被另一个顶替）', () => {
  const registrySrc = registryWith([
    { id: 'dup', label: '甲' },
    { id: 'dup', label: '乙' },
  ]);
  const inventoryText = inventoryWith([{ id: 'dup', label: '甲' }]);
  const sourceText = '<div data-setting-id="dup">甲</div>乙';

  const r = audit({ registrySrc, inventoryText, sourceText });
  assert.equal(r.duplicates.length, 1);
  assert.match(r.duplicates[0], /^dup（出现 2 次）/);
  assert.equal(r.ok, false);

  const parsed = parseRegistry(registrySrc);
  assert.equal(parsed.entries.length, 2);
});

/* ⑤ 真实仓库：现在必须绿 ------------------------------------------ */

test('真实仓库当前状态：总表 / 清单 / JSX 三方一致（审计退出码 0 的依据）', () => {
  const registrySrc = fs.readFileSync(auditMod.REGISTRY_PATH, 'utf8');
  const inventoryText = fs.readFileSync(auditMod.INVENTORY_PATH, 'utf8');
  const sourceText = readSettingsSourceText();

  const r = audit({ registrySrc, inventoryText, sourceText });
  assert.equal(r.ok, true, `审计应为绿：${JSON.stringify({ registryOnly: r.registryOnly, inventoryOnly: r.inventoryOnly, notRendered: r.notRendered, duplicates: r.duplicates })}`);
  assert.ok(r.total >= 80, `总表应登记了全部设置控件（当前 ${r.total} 项）`);
});

/* ⑥ 人为删掉一个控件 → 审计必须变红 -------------------------------- */

test('人为删掉「运行时隐藏球的程序」整块 → not-rendered 立刻变红', () => {
  const registrySrc = fs.readFileSync(auditMod.REGISTRY_PATH, 'utf8');
  const inventoryText = fs.readFileSync(auditMod.INVENTORY_PATH, 'utf8');
  const sourceText = readSettingsSourceText();

  // 模拟「代码被删干净」：连 data-setting-id 带可见文案一起删掉
  const broken = sourceText
    .split('data-setting-id="hideRules.programs"')
    .join('')
    .split('运行时隐藏球的程序')
    .join('');

  const r = audit({ registrySrc, inventoryText, sourceText: broken });
  assert.equal(r.ok, false, '控件被删掉后审计必须红');
  assert.ok(
    r.notRendered.some((x) => x.startsWith('hideRules.programs')),
    `not-rendered 应点名 hideRules.programs，实际：${r.notRendered.join(' | ')}`,
  );
});
