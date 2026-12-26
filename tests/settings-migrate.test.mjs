/**
 * Valpha-fix2 配置迁移（N07/N05/N06/N13/N14/N09 的结构变更）。
 *
 * 这一组守的是「用户装完设置全没了」——比任何功能 bug 都严重。
 * 三条口径：纯函数、幂等、未知键不删。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const m = nodeRequire(path.join(here, '..', 'dist-electron', 'shared', 'settings-migrate.js'));

const {
  triggersFromLegacy,
  sanitizeTriggers,
  migrateSubjectTriggers,
  resolveSubjectTriggers,
  sanitizeRewrite,
  sanitizeHidePrograms,
  clampAutoHideMs,
  clampLeadSeconds,
  migrateSettingsV2,
  SUBJECT_KEYS,
} = m;

test('triggersFromLegacy：单值 ppt → [ppt]', () => {
  assert.deepEqual(triggersFromLegacy('ppt'), ['ppt']);
});

test('triggersFromLegacy：always → 三个检测源（老语义展开）', () => {
  const r = triggersFromLegacy('always');
  assert.equal(r.length, 3);
  assert.ok(r.includes('ppt') && r.includes('seewo-whiteboard') && r.includes('seewo-visualizer'));
});

test('triggersFromLegacy：off / 脏值 → 空数组（不自动触发）', () => {
  assert.deepEqual(triggersFromLegacy('off'), []);
  assert.deepEqual(triggersFromLegacy(123), []);
  assert.deepEqual(triggersFromLegacy(undefined), []);
});

test('sanitizeTriggers：去非法值、去重、保持顺序', () => {
  assert.deepEqual(sanitizeTriggers(['ppt', 'ppt', 'off', 'always', 'seewo-whiteboard', 5]), [
    'ppt',
    'seewo-whiteboard',
  ]);
});

test('sanitizeTriggers：非数组 → 空数组', () => {
  assert.deepEqual(sanitizeTriggers('ppt'), []);
  assert.deepEqual(sanitizeTriggers(null), []);
});

test('migrateSubjectTriggers：九科全覆盖，老值被包成数组', () => {
  const r = migrateSubjectTriggers({ math: 'ppt', physics: 'off' }, null);
  assert.equal(Object.keys(r.triggers).length, 9);
  assert.deepEqual(r.triggers.math, ['ppt']);
  assert.deepEqual(r.triggers.physics, []);
});

test('migrateSubjectTriggers：新字段已存在时以新字段为准（幂等）', () => {
  const legacy = { math: 'ppt' };
  const existing = { math: ['seewo-whiteboard'] };
  const r = migrateSubjectTriggers(legacy, existing);
  assert.deepEqual(r.triggers.math, ['seewo-whiteboard'], '新字段不得被旧值覆盖');
});

test('migrateSubjectTriggers：重复跑两次结果逐字相同（幂等）', () => {
  const legacy = { math: 'always', chinese: 'seewo-visualizer' };
  const a = migrateSubjectTriggers(legacy, null);
  const b = migrateSubjectTriggers(legacy, a.triggers);
  assert.deepEqual(b.triggers, a.triggers);
});

test('migrateSubjectTriggers：脏值被替换并记一条 warning', () => {
  const r = migrateSubjectTriggers({ math: 'blah' }, null);
  assert.deepEqual(r.triggers.math, []);
  assert.equal(r.warnings.length, 1);
  assert.ok(r.warnings[0].includes('math'));
});

test('resolveSubjectTriggers：新字段优先', () => {
  const s = { activeSubjectTriggers: { math: ['ppt'] }, activeSubjectModes: { math: 'seewo-whiteboard' } };
  assert.deepEqual(resolveSubjectTriggers(s, 'math'), ['ppt']);
});

test('resolveSubjectTriggers：新字段没有该科时回落旧字段', () => {
  const s = { activeSubjectTriggers: {}, activeSubjectModes: { math: 'ppt' } };
  assert.deepEqual(resolveSubjectTriggers(s, 'math'), ['ppt']);
});

test('resolveSubjectTriggers：两个字段都没有 → 空（不自动触发）', () => {
  assert.deepEqual(resolveSubjectTriggers(null, 'math'), []);
  assert.deepEqual(resolveSubjectTriggers({}, 'math'), []);
});

test('sanitizeRewrite：旧三档迁到 0–5（不报警），真非法值回落 0 并记 warning，缺科补 0', () => {
  const r = sanitizeRewrite({ bySubject: { math: 'major', physics: 'huge', chinese: 'minor' } });
  // 旧三档是正常升级路径，不是脏数据：major→3、minor→2，都不该产生 warning
  assert.equal(r.value.bySubject.math, 3);
  assert.equal(r.value.bySubject.chinese, 2);
  // 'huge' 是真非法：安全侧回落 0，且必须留痕（否则静默丢设置没人知道）
  assert.equal(r.value.bySubject.physics, 0);
  assert.equal(r.warnings.length, 1);
  assert.equal(Object.keys(r.value.bySubject).length, 9);
});

test('sanitizeRewrite：highlight 默认 true，显式 false 才关', () => {
  assert.equal(sanitizeRewrite({}).value.highlight, true);
  assert.equal(sanitizeRewrite({ highlight: false }).value.highlight, false);
});

test('sanitizeHidePrograms：空串必须被丢弃（空串会命中一切程序）', () => {
  const r = sanitizeHidePrograms(['notepad.exe', '  ', '', '   ']);
  assert.deepEqual(r.value, ['notepad.exe']);
});

test('sanitizeHidePrograms：去重（大小写不敏感）、去掉两侧空白', () => {
  const r = sanitizeHidePrograms([' Notepad.exe ', 'notepad.EXE']);
  assert.deepEqual(r.value, ['Notepad.exe']);
});

test('sanitizeHidePrograms：超长项被忽略并记 warning', () => {
  const r = sanitizeHidePrograms(['a'.repeat(80)]);
  assert.deepEqual(r.value, []);
  assert.equal(r.warnings.length, 1);
});

test('sanitizeHidePrograms：非数组 → 空 + warning', () => {
  const r = sanitizeHidePrograms('notepad');
  assert.deepEqual(r.value, []);
  assert.equal(r.warnings.length, 1);
});

test('clampAutoHideMs：0=常驻；越界夹到 2000–10000；非数字回落默认', () => {
  assert.equal(clampAutoHideMs(0), 0);
  assert.equal(clampAutoHideMs(500), 2000);
  assert.equal(clampAutoHideMs(99999), 10000);
  assert.equal(clampAutoHideMs('abc'), 4000);
});

test('clampLeadSeconds：夹到 60–300', () => {
  assert.equal(clampLeadSeconds(10), 60);
  assert.equal(clampLeadSeconds(9999), 300);
  assert.equal(clampLeadSeconds('x'), 120);
});

test('migrateSettingsV2：全新配置补齐六组，且改动的键被列出', () => {
  const r = migrateSettingsV2({});
  assert.ok(r.data.activeSubjectTriggers);
  assert.ok(r.data.pptRewrite);
  assert.ok(r.data.hideRules);
  assert.ok(r.data.summaryPopover);
  assert.ok(r.data.passiveMode);
  assert.ok(r.data.preclassConsent);
  assert.ok(r.changed.length >= 6, `changed 应至少 6 条，实际 ${r.changed.length}`);
});

test('migrateSettingsV2：未知键原样保留（降级安装不丢配置）', () => {
  const r = migrateSettingsV2({ someFutureKey: { a: 1 }, another: 'x' });
  assert.deepEqual(r.data.someFutureKey, { a: 1 });
  assert.equal(r.data.another, 'x');
});

test('migrateSettingsV2：幂等（跑两次结果一致）', () => {
  const once = migrateSettingsV2({ activeSubjectModes: { math: 'ppt' } });
  const twice = migrateSettingsV2(once.data);
  assert.deepEqual(twice.data.activeSubjectTriggers, once.data.activeSubjectTriggers);
  assert.deepEqual(twice.data.pptRewrite, once.data.pptRewrite);
});

test('migrateSettingsV2：已有 activeSubjectTriggers 时不覆盖、不重复标记 changed', () => {
  const existing = Object.fromEntries(SUBJECT_KEYS.map((k) => [k, ['ppt']]));
  const r = migrateSettingsV2({ activeSubjectTriggers: existing });
  assert.deepEqual(r.data.activeSubjectTriggers, existing);
  assert.ok(!r.changed.some((c) => c.startsWith('activeSubjectTriggers')));
});

test('migrateSettingsV2：不改入参（纯函数）', () => {
  const input = { activeSubjectModes: { math: 'ppt' } };
  migrateSettingsV2(input);
  assert.equal(input.activeSubjectTriggers, undefined);
});
