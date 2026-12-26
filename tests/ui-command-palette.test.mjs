/**
 * 命令面板（CommandPalette）渲染层逻辑的单测。
 *
 * 覆盖三块：
 * ① 命令清单：有哪些命令、顺序、关键词（用户按记忆里的词搜不到命令 = 功能没了）；
 * ② 模糊检索：子串与子序列匹配；
 * ③ 反馈分支：「引用屏幕 / 导出备份 / 导入备份」成功失败各说什么——
 *    这三条命令的结果原来被整个丢掉，用户点了没反馈。
 *
 * 跑真实编译产物 dist-electron/renderer/features/command-palette/logic.js。
 * 运行：npm run build 后执行  node --test tests/ui-command-palette.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const logic = require(
  path.join(here, '..', 'dist-electron', 'renderer', 'features', 'command-palette', 'logic.js'),
);

const {
  ROOT_COMMANDS,
  buildModelItems,
  buildProviderItems,
  commandSearchText,
  errorMessage,
  exportBackupToast,
  exportSessionToast,
  filterCommands,
  fuzzyMatch,
  importBackupToast,
  quoteScreenToast,
} = logic;

/** 按 id 取命令 */
function byId(id) {
  const hit = ROOT_COMMANDS.find((c) => c.id === id);
  assert.ok(hit, `清单里应有 ${id}`);
  return hit;
}

test('命令清单：17 条、id 唯一、顺序固定', () => {
  // Vbeta / #66：实况窗「课堂」chip 删除后，新增 class-minutes 作为教学面板的直达入口
  assert.equal(ROOT_COMMANDS.length, 17);
  const ids = ROOT_COMMANDS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'id 不能重复');
  assert.equal(ids[0], 'quiz');
  assert.equal(ids[ids.length - 1], 'onboarding');
  assert.ok(ids.includes('quote'));
  assert.ok(ids.includes('export'));
  assert.ok(ids.includes('import'));
  assert.ok(ids.includes('class-minutes'), '课堂纪要必须仍能从命令面板直达');
});

test('课堂纪要：搜「课堂 / 课后 / 本节课」都能找到', () => {
  const c = byId('class-minutes');
  assert.equal(c.label, '课堂纪要');
  for (const k of ['课堂', '纪要', '课后', '本节课', '总结']) {
    assert.ok(c.keywords.includes(k), `课堂纪要缺关键词「${k}」`);
  }
  assert.ok(filterCommands(ROOT_COMMANDS, '课堂纪要').some((x) => x.id === 'class-minutes'));
  assert.ok(filterCommands(ROOT_COMMANDS, '课后').some((x) => x.id === 'class-minutes'));
  assert.ok(filterCommands(ROOT_COMMANDS, '本节课').some((x) => x.id === 'class-minutes'));
});

test('命令清单：每条都带关键词（否则用户没法检索到它）', () => {
  for (const c of ROOT_COMMANDS) {
    assert.ok(c.keywords.length > 0, `${c.id} 没有关键词`);
    assert.ok(c.label.length > 0, `${c.id} 没有标题`);
  }
});

test('命令清单：关键词覆盖用户会搜的词', () => {
  assert.ok(byId('quote').keywords.includes('引用'));
  assert.ok(byId('quote').keywords.includes('屏幕'));
  assert.ok(byId('export').keywords.includes('备份'));
  assert.ok(byId('import').keywords.includes('导入'));
  assert.ok(byId('new-session').keywords.includes('新建'));
  assert.ok(byId('settings').keywords.includes('设置'));
  assert.ok(byId('onboarding').keywords.includes('引导'));
});

test('命令清单：只有「更换模型」是导航型（选中后面板不关）', () => {
  const keepOpen = ROOT_COMMANDS.filter((c) => c.keepOpen).map((c) => c.id);
  assert.deepEqual(keepOpen, ['model']);
});

test('模糊检索：子串、子序列、大小写都认', () => {
  assert.equal(fuzzyMatch('', '备份'), true);
  assert.equal(fuzzyMatch('   ', '备份'), true);
  assert.equal(fuzzyMatch('备份', '导出备份'), true);
  assert.equal(fuzzyMatch('BACKUP', 'backup'), true, '应忽略大小写');
  assert.equal(fuzzyMatch('bck', 'backup'), true, '子序列也算命中');
  assert.equal(fuzzyMatch('zzz', 'backup'), false);
});

test('模糊检索：检索文本 = 标题 + 全部关键词', () => {
  assert.equal(commandSearchText(byId('export')), '导出备份 export backup 导出 备份');
});

test('模糊检索：搜「备份」能搜到导出与导入两条', () => {
  const hits = filterCommands(ROOT_COMMANDS, '备份').map((c) => c.id);
  assert.deepEqual(hits, ['export', 'import']);
});

test('模糊检索：搜「引用」只命中引用屏幕', () => {
  const hits = filterCommands(ROOT_COMMANDS, '引用').map((c) => c.id);
  assert.deepEqual(hits, ['quote']);
});

test('二级菜单：提供商列表（无接口地址时提示「自定义接口」）', () => {
  const providers = [
    { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['a'], defaultModel: 'a' },
    { id: 'custom', name: '自定义', baseUrl: '', models: [], defaultModel: '' },
  ];
  const items = buildProviderItems(providers, '');
  assert.equal(items.length, 2);
  assert.equal(items[0].id, 'provider-deepseek');
  assert.equal(items[0].label, 'DeepSeek');
  assert.equal(items[0].hint, 'https://api.deepseek.com/v1');
  assert.deepEqual(items[0].keywords, ['deepseek', 'DeepSeek']);
  assert.equal(items[0].keepOpen, true);
  assert.equal(items[1].hint, '自定义接口');
  assert.deepEqual(buildProviderItems(providers, 'zzz'), [], '搜不到就空列表');
});

test('二级菜单：模型列表标出当前正在用的那个', () => {
  const items = buildModelItems(['gpt-4o', 'qwen-max'], '', 'qwen-max');
  assert.equal(items.length, 2);
  assert.equal(items[0].id, 'model-gpt-4o');
  assert.equal(items[0].current, false);
  assert.equal(items[1].id, 'model-qwen-max');
  assert.equal(items[1].current, true);
  const filtered = buildModelItems(['gpt-4o', 'qwen-max'], 'qwen', 'qwen-max');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'model-qwen-max');
});

test('引用屏幕：截到了不弹 toast（附件自己会挂进输入坞）', () => {
  assert.equal(quoteScreenToast({ ok: true, value: 'C:\\shot.png' }), null);
});

test('引用屏幕：没截到 → 明确报错并说清原因', () => {
  const t = quoteScreenToast({ ok: true, value: null });
  assert.equal(t.id, 'quote-screen');
  assert.equal(t.kind, 'error');
  assert.equal(t.title, '引用屏幕失败');
  assert.equal(t.message, '没能截到屏幕内容（可能是受保护的画面，或没有可用的屏幕源）。');
});

test('引用屏幕：抛异常 → 把异常信息原样带给用户', () => {
  const t = quoteScreenToast({ ok: false, error: new Error('受保护的画面') });
  assert.equal(t.kind, 'error');
  assert.equal(t.message, '受保护的画面');
  assert.equal(quoteScreenToast({ ok: false, error: '受保护的画面' }).message, '受保护的画面');
});

test('导出备份：成功 → 告诉用户存到哪了', () => {
  const t = exportBackupToast({ ok: true, value: 'D:\\aibar-backup.json' });
  assert.equal(t.id, 'export-backup');
  assert.equal(t.kind, 'success');
  assert.equal(t.title, '已导出备份');
  assert.equal(t.message, 'D:\\aibar-backup.json');
});

test('导出备份：用户取消（无路径）→ 不打扰；抛异常 → 报错', () => {
  assert.equal(exportBackupToast({ ok: true, value: null }), null);
  const t = exportBackupToast({ ok: false, error: new Error('EACCES') });
  assert.equal(t.kind, 'error');
  assert.equal(t.title, '导出备份失败');
  assert.equal(t.message, 'EACCES');
});

test('导入备份：打码过的备份 → 提醒用户重新填 API Key', () => {
  const t = importBackupToast({ ok: true, value: { path: 'D:\\b.json', secretsRedacted: true } });
  assert.equal(t.kind, 'warn');
  assert.equal(t.title, '已导入备份');
  assert.equal(
    t.message,
    '出于安全，该备份不含模型 API Key，请到「模型与 API」重新填写。\nD:\\b.json',
  );
});

test('导入备份：含明文 Key 的备份 → 普通成功提示', () => {
  const t = importBackupToast({ ok: true, value: { path: 'D:\\b.json', secretsRedacted: false } });
  assert.equal(t.kind, 'success');
  assert.equal(t.message, 'D:\\b.json');
});

test('导入备份：用户取消 → 不打扰；选了非 AiBAR 的文件 → 报错且不吞异常', () => {
  assert.equal(importBackupToast({ ok: true, value: null }), null);
  const t = importBackupToast({ ok: false, error: new Error('不是 AiBAR 的备份') });
  assert.equal(t.id, 'import-backup');
  assert.equal(t.kind, 'error');
  assert.equal(t.title, '导入备份失败');
  assert.equal(t.message, '不是 AiBAR 的备份');
});

test('导出会话失败：Error 用它的信息，其它异常兜底「会话导出失败」', () => {
  const t = exportSessionToast(new Error('磁盘空间不足'));
  assert.equal(t.id, 'export-fail');
  assert.equal(t.kind, 'error');
  assert.equal(t.title, '导出失败');
  assert.equal(t.message, '磁盘空间不足');
  assert.equal(exportSessionToast('磁盘空间不足').message, '会话导出失败');
});

test('异常 → 人话：Error 取 message，其它一律 String 化', () => {
  assert.equal(errorMessage(new Error('boom')), 'boom');
  assert.equal(errorMessage('boom'), 'boom');
  assert.equal(errorMessage(404), '404');
});

/* ============================================================ */
/* V1.0.0-alpha：导入备份失败要说人话                              */
/* ============================================================ */
/*
 * `store.importAll` 对坏文件先 `JSON.parse`，所以选到非 AiBAR 的 JSON 时
 * 抛的是 `Expected property name or '}' in JSON at position 2` 这种英文技术错误。
 * 老师在「导入备份」这个救数据的场景下看到它只会更慌 —— 得翻成能行动的话。
 */

const { explainImportError } = logic;

test('导入失败：JSON 解析错误翻成中文可行动提示', () => {
  const cases = [
    "Expected property name or '}' in JSON at position 2 (line 1 column 3)",
    'Unexpected token < in JSON',
    'JSON.parse: unexpected character',
  ];
  for (const raw of cases) {
    const msg = explainImportError(raw);
    assert.match(msg, /不是有效的备份|重新导出/, `"${raw}" 应翻成中文提示`);
    assert.doesNotMatch(msg, /JSON at position|Unexpected token/, '不许把英文技术错误直接甩给老师');
  }
});

test('导入失败：文件不存在 / 无权限也给可行动的话', () => {
  assert.match(explainImportError('ENOENT: no such file or directory'), /找不到这个文件|已移动|已删除/);
  assert.match(explainImportError('EACCES: permission denied'), /没有权限|复制到桌面/);
});

test('导入失败：空错误消息也给一句人话（不留空白气泡）', () => {
  const msg = explainImportError('');
  assert.ok(msg.length > 0, '不能返回空串');
  assert.match(msg, /备份/);
});

test('导入失败：认不出来的错误原样透传（不吞掉真实原因）', () => {
  const raw = '备份里的 sessions 字段类型不对';
  assert.equal(explainImportError(raw), raw, '已可读的错误不该被改写');
});

test('导入失败：toast 里的 message 走的是这套翻译（接线对齐）', () => {
  const t = importBackupToast({ ok: false, error: new Error("Unexpected token } in JSON at position 5") });
  assert.equal(t.kind, 'error');
  assert.equal(t.title, '导入备份失败');
  assert.doesNotMatch(t.message, /Unexpected token/, 'toast 实际文案不该含英文技术错误');
});
