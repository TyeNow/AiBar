/**
 * 输入坞（Composer）渲染层逻辑的单测。
 *
 * 覆盖三处：
 * ① 附件 chip 的渲染数据（图标、截断后的名字、要不要出缩略图）；
 * ② 发送按钮的禁用条件（有输入 / 有附件 / 有引用，三者任一即可发）；
 * ③ 语音识别错误的人话收敛与分类（IPC 会把真实信息包在
 *    "Error invoking remote method 'x': Error: <真实信息>" 里）。
 *
 * 跑真实编译产物 dist-electron/renderer/features/composer/logic.js。
 * 运行：npm run build 后执行  node --test tests/ui-composer.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const logic = require(
  path.join(here, '..', 'dist-electron', 'renderer', 'features', 'composer', 'logic.js'),
);

const {
  attachmentChip,
  classifyVoiceError,
  readableVoiceError,
  sendDisabled,
} = logic;

/** 造一个附件 */
function attachment(over) {
  return {
    id: 'a1',
    kind: 'screenshot',
    name: 'shot.png',
    path: 'C:\\aibar-files\\shot.png',
    size: 1024,
    createdAt: 0,
    ...over,
  };
}

test('附件 chip：截图用 📷 并出缩略图', () => {
  const chip = attachmentChip(attachment({ kind: 'screenshot' }));
  assert.equal(chip.id, 'a1');
  assert.equal(chip.icon, '📷');
  assert.equal(chip.text, '📷 shot.png');
  assert.equal(chip.showThumb, true);
});

test('附件 chip：图片用 📎 但仍出缩略图', () => {
  const chip = attachmentChip(attachment({ kind: 'image', name: '题目.png' }));
  assert.equal(chip.icon, '📎');
  assert.equal(chip.text, '📎 题目.png');
  assert.equal(chip.showThumb, true);
});

test('附件 chip：文档与文件用 📎 且不出缩略图', () => {
  for (const kind of ['pdf', 'document', 'file']) {
    const chip = attachmentChip(attachment({ kind, name: '讲义.pdf' }));
    assert.equal(chip.icon, '📎', `${kind} 应是 📎`);
    assert.equal(chip.showThumb, false, `${kind} 不该出缩略图`);
  }
});

test('附件 chip：名字只显示前 12 个字符', () => {
  const chip = attachmentChip(attachment({ kind: 'file', name: '这是一个非常长的文件名.txt' }));
  assert.equal(chip.text, '📎 这是一个非常长的文件名.');
  assert.equal(chip.text.length, '📎 '.length + 12);
});

test('发送按钮：什么都没有 → 禁用', () => {
  assert.equal(sendDisabled('', 0, false), true);
  assert.equal(sendDisabled('   ', 0, false), true, '只有空白也算没有输入');
});

test('发送按钮：有输入 / 有附件 / 有引用，任一即可发送', () => {
  assert.equal(sendDisabled('讲评这道题', 0, false), false);
  assert.equal(sendDisabled('', 1, false), false);
  assert.equal(sendDisabled('', 0, true), false);
});

test('语音错误：只保留 IPC 包装后的最后一段真实信息', () => {
  const raw = "Error invoking remote method 'voice.transcribe': Error: 401 未授权";
  assert.equal(readableVoiceError(new Error(raw)), '401 未授权');
});

test('语音错误：字符串原样、其它类型给兜底', () => {
  assert.equal(readableVoiceError('直接一句错误'), '直接一句错误');
  assert.equal(readableVoiceError(123), '未知错误');
  assert.equal(readableVoiceError(undefined), '未知错误');
});

test('语音错误：全是空白 → 兜底「语音识别失败」', () => {
  assert.equal(readableVoiceError(new Error('   ')), '语音识别失败');
});

test('语音错误分类：鉴权 / 未配置 / 超时 / 其它', () => {
  assert.equal(classifyVoiceError('API Key 无效或缺失'), 'auth');
  assert.equal(classifyVoiceError('401 未授权'), 'auth');
  assert.equal(classifyVoiceError('unauthorized'), 'auth');
  assert.equal(classifyVoiceError('语音识别未配置'), 'unconfigured');
  assert.equal(classifyVoiceError('转写服务超时'), 'timeout');
  assert.equal(classifyVoiceError('设备掉了'), 'generic');
});

test('语音错误分类：鉴权优先于未配置（两者都出现时按鉴权提示）', () => {
  assert.equal(classifyVoiceError('未配置且返回 401'), 'auth');
});
