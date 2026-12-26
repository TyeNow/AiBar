/**
 * Vbeta 设置页重型重整回归：描述覆盖 / 可用性 / 分组顺序 / 描述自动补齐 / 搜索兜底。
 *
 * 老师要求：「对设置里的每一个选项、项目类目进行重型优化与重整重排，
 * 对设置每个项都要添加描述并且检查是否可用」。
 * 这几条专门盯住「说明有没有真的出现在页面上」——纯数据测试抓不到 DOM 注入。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupDom, mount, installAibarStub, loadModule } from './helpers/dom.mjs';
import { seedStores } from './helpers/fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY = path.join(ROOT, 'src/renderer/components/settings/registry.ts');
const SETTINGS_WINDOW = 'src/renderer/components/SettingsWindow.tsx';

let env;

before(() => {
  env = setupDom();
  installAibarStub();
});
after(() => env.cleanup());

function registrySource() {
  return fs.readFileSync(REGISTRY, 'utf8');
}

async function mountSettings() {
  seedStores({ settings: {} });
  return mount(SETTINGS_WINDOW, {});
}

test('总表：104 项全部有描述、有 wiredTo、id 不重复', async () => {
  const src = registrySource();
  const { parseDescriptors } = await import('./../scripts/audit-settings.mjs');
  const list = parseDescriptors(src);
  assert.equal(list.length, 104, 'Vbeta 补登 5 项后应为 104 项');
  const ids = new Set();
  for (const d of list) {
    assert.ok(!ids.has(d.id), `重复 id：${d.id}`);
    ids.add(d.id);
    assert.ok(d.description && d.description.trim().length >= 12, `${d.id} 缺描述或描述太短`);
    assert.ok(d.description.trim() !== d.label.trim(), `${d.id} 描述不能只是复读标题`);
    assert.ok(d.wiredTo, `${d.id} 缺 wiredTo`);
  }
});

test('审计脚本：描述覆盖 + 无死开关 + 反向对账，退出码 0', () => {
  const out = execFileSync(process.execPath, ['scripts/audit-settings.mjs'], {
    cwd: ROOT, encoding: 'utf8',
  });
  assert.match(out, /描述覆盖 100%/);
  assert.match(out, /未发现死开关/);
  assert.match(out, /结论：OK/);
  // 说明性条目必须被单独识别，不能再被当成「开关」
  assert.match(out, /说明性条目 1 项/);
});

test('可见性三方对账：104 项全部在清单与 JSX 里落地', () => {
  const out = execFileSync(process.execPath, ['scripts/audit-visibility.cjs'], {
    cwd: ROOT, encoding: 'utf8',
  });
  assert.match(out, /总表 104 项/);
  assert.match(out, /结论：OK/);
});

test('可用性核查真的抓得到死开关（不是永远通过的摆设）', async () => {
  const mod = await import('./../scripts/audit-settings.mjs');
  const sources = {
    main: [], shared: [], renderer: [], preload: [],
    ui: [{ path: 'x.tsx', text: 'set({ ghostSwitch: true })' }],
  };
  assert.equal(mod.probeWiredTo('ghostSwitch', sources).level, 'ui-only');
  assert.equal(mod.probeWiredTo('realSwitch', {
    ...sources, main: [{ path: 'main.ts', text: 'if (s.realSwitch) ...' }],
  }).level, 'ok');
  assert.equal(mod.probeWiredTo('note:anything', sources).level, 'note');
  const missing = mod.unregisteredIds(
    { ui: [{ path: 'x.tsx', text: '<Toggle settingId="ghost.id" />' }] },
    [{ id: 'known.id' }],
  );
  assert.ok(missing.has('ghost.id'), 'JSX 里写了未登记的 id 必须被报出来');
});

test('类目重整：模型与 API 排第一、悬浮球在个性化之前、「其它」改名且每项有说明', () => {
  const { NAV_SECTIONS } = loadModule('src/renderer/components/settings/types.ts');
  const common = NAV_SECTIONS.find((s) => s.title === '常用');
  assert.equal(common.items[0].key, 'model', '新机器装完第一件事是配 Key，模型与 API 必须排第一');
  const look = NAV_SECTIONS.find((s) => s.title === '外观与交互');
  const keys = look.items.map((i) => i.key);
  assert.ok(keys.indexOf('ball') < keys.indexOf('personal'), '悬浮球与个性化相邻，拖动类设置先出现');
  assert.ok(NAV_SECTIONS.some((s) => s.title === '账号与维护'), '「其它」已改名');
  assert.ok(!NAV_SECTIONS.some((s) => s.title === '其它'));
  for (const sec of NAV_SECTIONS) {
    for (const it of sec.items) {
      assert.ok(it.summary && it.summary.length > 20, `${it.label} 应有页头说明`);
    }
  }
});

test('DOM：分组页头渲染，且没有说明的设置行被自动补齐描述', async () => {
  const h = await mountSettings();
  try {
    const intro = h.queryAll('.settings-group-intro');
    assert.equal(intro.length, 1, '每页一个页头');
    assert.ok(h.exists('.settings-group-intro-summary'), '页头要有「这页管什么」');
    assert.ok(h.exists('.settings-group-intro-count'), '页头要显示本页项数');

    // 通用页里至少有一行原本没有描述、由 SettingHelp 补上的
    const auto = h.queryAll('.set-desc-auto');
    assert.ok(auto.length > 0, `应有自动补齐的描述，实际 ${auto.length} 条`);
    for (const el of auto) {
      assert.ok((el.textContent ?? '').trim().length >= 12, '补上的说明不能是空话');
      assert.ok(el.getAttribute('data-auto-desc-for'), '补上的说明要能追溯到登记 id');
    }
  } finally {
    await h.destroy();
  }
});

test('DOM：自动补齐幂等——已有说明的行不覆盖，重复扫描不叠加', async () => {
  const h = await mountSettings();
  try {
    const mod = loadModule('src/renderer/components/settings/SettingHelp.tsx');
    const root = h.queryAll('.settings-content')[0];
    assert.ok(root, '内容区应存在');
    const before = root.querySelectorAll('.set-desc-auto').length;
    assert.equal(typeof mod.fillSettingDescriptions, 'function');
    assert.equal(mod.fillSettingDescriptions(root), 0, '第二次扫描不应再插入任何节点');
    const after = root.querySelectorAll('.set-desc-auto').length;
    assert.equal(after, before, '描述不许叠加');
    // 手写具体文案的行（如隐私三开关）必须保留原文案，不能被总表覆盖
    const text = h.textOf('.settings-content');
    assert.ok(text.includes('默认关闭'), '组件自带的具体说明应保留');
  } finally {
    await h.destroy();
  }
});

test('搜索：说明里的词也能找到分组（「指纹」→ 通用），但「api」仍只命中模型与 API', async () => {
  const h = await mountSettings();
  try {
    await h.type('.settings-search-input', '指纹');
    assert.deepEqual(
      h.queryAll('.nav-item').map((el) => (el.textContent ?? '').trim()),
      ['通用'],
      '「指纹」只出现在隐私项说明里，应能兜底命中通用',
    );

    await h.type('.settings-search-input', 'api');
    assert.deepEqual(
      h.queryAll('.nav-item').map((el) => (el.textContent ?? '').trim()),
      ['模型与 API'],
      '分组名/关键词有明确命中时，不许被一堆含 API Key 的说明炸开',
    );
  } finally {
    await h.destroy();
  }
});

test('实况窗「课堂」chip 已删除，教学面板只从命令面板「课堂纪要」直达', () => {
  const live = fs.readFileSync(path.join(ROOT, 'src/renderer/components/LiveWindow.tsx'), 'utf8');
  const store = fs.readFileSync(path.join(ROOT, 'src/renderer/stores/ui-store.ts'), 'utf8');
  const logic = fs.readFileSync(path.join(ROOT, 'src/renderer/features/command-palette/logic.ts'), 'utf8');
  const palette = fs.readFileSync(path.join(ROOT, 'src/renderer/components/CommandPalette.tsx'), 'utf8');
  assert.ok(!live.includes('data-live-class-action="open-teaching"'));
  assert.doesNotMatch(store, /'teaching'/);
  assert.match(logic, /label: '课堂纪要'/);
  assert.match(palette, /useTeachingStore\.getState\(\)\.openPanel\('minutes'\)/);
});
