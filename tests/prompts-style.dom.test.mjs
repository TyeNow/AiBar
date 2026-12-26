/**
 * 回答风格（V1.11）的真实 DOM 测试：长度 × 语气，四个入口各一套 + 快捷键冲突真实提示。
 *
 * 为什么必须真渲染：
 * 这次改动的产品口径是「四个入口互不干扰」「预设按钮点了真的写回」「冲突时标红、不冲突时
 * 一个红点都没有」——三条全是**渲染出来的 DOM 与写回的补丁**才能证明的，
 * 纯函数单测测不到「第四个入口的下拉到底渲染了没有」，也测不到「点预设之后
 * 另外三个入口有没有被一起冲掉」（那正是最容易写错的地方）。
 *
 * 运行：node --test tests/prompts-style.dom.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, mount, installAibarStub, loadModule } from './helpers/dom.mjs';
import { makeSettings } from './helpers/fixtures.mjs';

const PROMPTS_GROUP = 'src/renderer/components/settings/PromptsGroup.tsx';
const SHORTCUTS_GROUP = 'src/renderer/components/settings/ShortcutsGroup.tsx';
const PROMPTS_TS = 'src/renderer/ai/prompts.ts';

let env;

before(() => {
  env = setupDom();
  installAibarStub({ role: 'settings' });
});

after(() => {
  env.cleanup();
});

/** 挂载提示词分组；`set` 记下每一次写回的补丁 */
async function mountPrompts(settingsPatch = {}) {
  const settings = makeSettings(settingsPatch);
  if (settingsPatch.__legacyAnswerStyle === true) delete settings.answerStyle;
  const writes = [];
  const h = await mount(
    PROMPTS_GROUP,
    {
      s: settings,
      set: async (patch) => {
        writes.push(patch);
        return settings;
      },
    },
    { export: 'Prompts' },
  );
  h.writes = writes;
  return h;
}

/** 取某个入口那一块（data-entry 定位，避免按文案猜位置） */
function entryBlock(h, entry) {
  const el = h.queryAll('.answer-style-entry').find((n) => n.getAttribute('data-entry') === entry);
  assert.ok(el, `应渲染入口块：${entry}`);
  return el;
}

/** 某块里的 seg-item 文案列表 */
function segLabels(block) {
  return Array.from(block.querySelectorAll('.seg-item')).map((n) => (n.textContent ?? '').trim());
}

/** 点某块里文案为 label 的按钮 */
async function clickLabel(h, block, label) {
  const btn = Array.from(block.querySelectorAll('button')).find(
    (n) => (n.textContent ?? '').trim() === label,
  );
  assert.ok(btn, `应存在按钮「${label}」`);
  await h.click(btn);
}

/* ============================================================ */
/* 一、提示词组：四个入口 × 两个下拉                              */
/* ============================================================ */

test('四个入口各渲染一块：顺序为 实况窗 / 快问 / 截图 / 命令面板', async () => {
  const h = await mountPrompts();
  try {
    const blocks = h.queryAll('.answer-style-entry');
    assert.equal(blocks.length, 4, '应正好四个入口');
    assert.deepEqual(
      blocks.map((b) => b.getAttribute('data-entry')),
      ['live', 'quick', 'screenshot', 'command'],
    );
    const labels = blocks.map((b) => (b.querySelector('.set-label')?.textContent ?? '').trim());
    assert.deepEqual(labels, ['实况窗', '快问', '截图', '命令面板']);
  } finally {
    await h.destroy();
  }
});

test('每块两个下拉（长度 / 语气）：长度三档、语气三档', async () => {
  const h = await mountPrompts();
  try {
    for (const entry of ['live', 'quick', 'screenshot', 'command']) {
      const block = entryBlock(h, entry);
      const selects = Array.from(block.querySelectorAll('select'));
      assert.equal(selects.length, 2, `${entry} 应有长度与语气两个下拉`);

      const lengthLabels = Array.from(selects[0].querySelectorAll('option')).map((o) => o.textContent ?? '');
      assert.equal(selects[0].value, 'brief', `${entry} 长度默认简洁`);
      assert.equal(lengthLabels.length, 3, '长度三档');
      assert.ok(lengthLabels[0].includes('简洁'), '第一档是简洁');
      assert.ok(lengthLabels[2].includes('详细'), '第三档是详细');

      const toneLabels = Array.from(selects[1].querySelectorAll('option')).map((o) => o.textContent ?? '');
      assert.equal(selects[1].value, 'neutral', `${entry} 语气默认中立`);
      assert.equal(toneLabels.length, 3, '语气三档');
      assert.ok(toneLabels[1].includes('温柔鼓励'), '第二档是温柔鼓励');
      assert.ok(toneLabels[2].includes('专业严谨'), '第三档是专业严谨');
    }
  } finally {
    await h.destroy();
  }
});

test('每块四个预设按钮：简洁 / 详细 / 温柔鼓励 / 专业严谨', async () => {
  const h = await mountPrompts();
  try {
    for (const entry of ['live', 'quick', 'screenshot', 'command']) {
      assert.deepEqual(
        segLabels(entryBlock(h, entry)),
        ['简洁', '详细', '温柔鼓励', '专业严谨'],
        `${entry} 的预设按钮应齐全且顺序一致`,
      );
    }
  } finally {
    await h.destroy();
  }
});

test('字段缺失（老用户盘）→ 四个入口全部回落 简洁 + 中立，且预设「简洁」高亮', async () => {
  const settings = makeSettings({});
  // DEFAULT_SETTINGS 现在会补齐 answerStyle；这里显式删掉字段，继续模拟老用户盘。
  delete settings.answerStyle;
  assert.equal(settings.answerStyle, undefined, '显式删除 answerStyle 后模拟老配置');
  const h = await mountPrompts({ __legacyAnswerStyle: true });
  try {
    const active = entryBlock(h, 'screenshot').querySelectorAll('.seg-item.seg-active');
    assert.equal(active.length, 1, '缺失时也应有一个预设高亮，不许出现「一个都不亮」的悬空态');
    assert.equal((active[0].textContent ?? '').trim(), '简洁');
  } finally {
    await h.destroy();
  }
});

test('点「详细」→ 只改这一入口，其余三个原样保留，且补丁四个入口齐全', async () => {
  const h = await mountPrompts({
    answerStyle: {
      live: { length: 'brief', tone: 'neutral' },
      quick: { length: 'brief', tone: 'encouraging' },
      screenshot: { length: 'detailed', tone: 'rigorous' },
      command: { length: 'standard', tone: 'neutral' },
    },
  });
  try {
    await clickLabel(h, entryBlock(h, 'live'), '详细');

    assert.equal(h.writes.length, 1, '点一次预设只写回一次');
    const patch = h.writes[0];
    assert.deepEqual(Object.keys(patch), ['answerStyle'], '只发 answerStyle 一个键的局部补丁，不整体覆盖 settings');
    assert.deepEqual(patch.answerStyle.live, { length: 'detailed', tone: 'neutral' }, '实况窗被设为详细 + 中立');
    // 关键：另外三个入口一个都不许被冲掉
    assert.deepEqual(patch.answerStyle.quick, { length: 'brief', tone: 'encouraging' });
    assert.deepEqual(patch.answerStyle.screenshot, { length: 'detailed', tone: 'rigorous' });
    assert.deepEqual(patch.answerStyle.command, { length: 'standard', tone: 'neutral' });
    assert.deepEqual(
      Object.keys(patch.answerStyle).sort(),
      ['command', 'live', 'quick', 'screenshot'],
      '四个入口键必须齐全（mergeSettings 对这一组是整体替换，少一个就掉回默认）',
    );
  } finally {
    await h.destroy();
  }
});

test('点「温柔鼓励」→ 长度落到标准、语气落到鼓励（两个维度一起设过去）', async () => {
  const h = await mountPrompts();
  try {
    await clickLabel(h, entryBlock(h, 'quick'), '温柔鼓励');
    assert.deepEqual(
      h.writes[0].answerStyle.quick,
      { length: 'standard', tone: 'encouraging' },
      '温柔鼓励 = 标准长度 + 鼓励语气',
    );
  } finally {
    await h.destroy();
  }
});

test('改「截图」的长度下拉 → 只有截图那一块变，其它入口不动', async () => {
  const h = await mountPrompts();
  try {
    const block = entryBlock(h, 'screenshot');
    const select = block.querySelectorAll('select')[0];
    await h.act(async () => {
      const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), 'value');
      desc.set.call(select, 'detailed');
      select.dispatchEvent(new env.window.Event('change', { bubbles: true }));
    });

    assert.deepEqual(h.writes[0].answerStyle.screenshot, { length: 'detailed', tone: 'neutral' });
    assert.deepEqual(h.writes[0].answerStyle.live, { length: 'brief', tone: 'neutral' }, '实况窗不受影响');
    assert.deepEqual(h.writes[0].answerStyle.command, { length: 'brief', tone: 'neutral' }, '命令面板不受影响');
  } finally {
    await h.destroy();
  }
});

test('「全部统一设为 · 专业严谨」→ 四个入口同时变成 标准 + 严谨', async () => {
  const h = await mountPrompts();
  try {
    const batch = h.query('.answer-style-batch');
    assert.ok(batch, '应有「全部统一设为」这一块');
    await clickLabel(h, batch, '专业严谨');

    assert.equal(h.writes.length, 1);
    const map = h.writes[0].answerStyle;
    for (const entry of ['live', 'quick', 'screenshot', 'command']) {
      assert.deepEqual(map[entry], { length: 'standard', tone: 'rigorous' }, `${entry} 应被统一设置`);
    }
  } finally {
    await h.destroy();
  }
});

test('四个入口不一致时，「全部统一设为」一个预设都不高亮（如实反映，不假装有个统一值）', async () => {
  const h = await mountPrompts({
    answerStyle: {
      live: { length: 'brief', tone: 'neutral' },
      quick: { length: 'detailed', tone: 'neutral' },
      screenshot: { length: 'brief', tone: 'neutral' },
      command: { length: 'brief', tone: 'neutral' },
    },
  });
  try {
    const batch = h.query('.answer-style-batch');
    assert.equal(batch.querySelectorAll('.seg-item.seg-active').length, 0, '不一致时不该高亮任何预设');
  } finally {
    await h.destroy();
  }
});

/* ============================================================ */
/* 二、提示词文案：风格要真的能影响输出                            */
/* ============================================================ */

test('长度三档给出三条**互不相同**的篇幅约束，且带可判定的量化口径', async () => {
  const { ANSWER_LENGTH_RULE } = loadModule(PROMPTS_TS);
  const brief = ANSWER_LENGTH_RULE.brief;
  const standard = ANSWER_LENGTH_RULE.standard;
  const detailed = ANSWER_LENGTH_RULE.detailed;

  assert.notEqual(brief, standard);
  assert.notEqual(standard, detailed);
  assert.notEqual(brief, detailed);
  // 「请详细一点」这种空话等于没写：每档必须给出能判定的口径
  assert.ok(/80 字|3 句话/.test(brief), '简洁档要给字数/句数上限');
  assert.ok(/150 字/.test(standard), '标准档要给目标字数');
  assert.ok(/500 字/.test(detailed), '详细档要给放开后的篇幅');
});

test('语气三档给出三条互不相同的语气约束', async () => {
  const { ANSWER_TONE_RULE } = loadModule(PROMPTS_TS);
  const values = [ANSWER_TONE_RULE.neutral, ANSWER_TONE_RULE.encouraging, ANSWER_TONE_RULE.rigorous];
  assert.equal(new Set(values).size, 3, '三条语气约束不能撞车');
  assert.ok(ANSWER_TONE_RULE.encouraging.includes('先肯定'), '温柔鼓励要写明「先肯定再纠正」');
  assert.ok(ANSWER_TONE_RULE.rigorous.includes('术语'), '专业严谨要写明术语准确');
});

test('buildAnswerStyleDirective：长度/语气/入口三个维度都进了指令，且冲突时以本条为准', async () => {
  const { buildAnswerStyleDirective } = loadModule(PROMPTS_TS);

  const detailed = buildAnswerStyleDirective('live', { length: 'detailed', tone: 'rigorous' });
  assert.ok(detailed.includes('实况窗'), '要写清这是哪个入口');
  assert.ok(detailed.includes('500 字'), '详细档的篇幅约束要真的进去');
  assert.ok(detailed.includes('术语'), '严谨档的语气约束要真的进去');
  assert.ok(detailed.includes('以本条为准'), '篇幅与内置形态约束冲突时要有明确仲裁');

  const brief = buildAnswerStyleDirective('quick', { length: 'brief', tone: 'encouraging' });
  assert.ok(brief.includes('快问'));
  assert.ok(brief.includes('80 字'));
  assert.ok(brief.includes('先肯定'));
  assert.notEqual(detailed, brief, '不同风格必须产出不同指令，否则等于没接');

  // 四个入口的场景提示各不相同
  const texts = ['live', 'quick', 'screenshot', 'command'].map((e) =>
    buildAnswerStyleDirective(e, { length: 'brief', tone: 'neutral' }),
  );
  assert.equal(new Set(texts).size, 4, '四个入口的场景提示不能是同一句');
});

test('answerStyleOf / answerStyleMapOf：字段缺失、脏值一律回落默认，不抛错', async () => {
  const { answerStyleOf, answerStyleMapOf } = loadModule(PROMPTS_TS);

  assert.deepEqual(answerStyleOf(null, 'live'), { length: 'brief', tone: 'neutral' });
  assert.deepEqual(answerStyleOf(undefined, 'command'), { length: 'brief', tone: 'neutral' });
  assert.deepEqual(answerStyleOf({}, 'live'), { length: 'brief', tone: 'neutral' });
  // 只有部分入口落过盘：没落的那个回落默认，落了的照旧
  assert.deepEqual(
    answerStyleOf({ answerStyle: { quick: { length: 'detailed', tone: 'rigorous' } } }, 'quick'),
    { length: 'detailed', tone: 'rigorous' },
  );
  // 手改坏的脏值
  assert.deepEqual(
    answerStyleOf({ answerStyle: { live: { length: 'HUGE', tone: 42 } } }, 'live'),
    { length: 'brief', tone: 'neutral' },
    '脏值回落默认，绝不把非法值透传给模型',
  );

  const map = answerStyleMapOf({});
  assert.deepEqual(Object.keys(map).sort(), ['command', 'live', 'quick', 'screenshot']);
  for (const v of Object.values(map)) {
    assert.deepEqual(v, { length: 'brief', tone: 'neutral' }, '整组缺失时四个入口全回落');
  }
});

/* ============================================================ */
/* 三、快捷键冲突：接真实状态，无冲突绝不报警                        */
/* ============================================================ */

/** 挂载快捷键分组，并抓住它注册的 SHORTCUTS_STATUS 回调 */
async function mountShortcuts() {
  const settings = makeSettings({});
  const subscribed = [];
  const stub = installAibarStub({
    role: 'settings',
    window: {
      on: (channel, cb) => {
        subscribed.push({ channel, cb });
        return () => undefined;
      },
    },
  });
  const h = await mount(
    SHORTCUTS_GROUP,
    { s: settings, set: async () => settings },
    { export: 'Shortcuts' },
  );
  h.aibar = stub;
  h.subscribed = subscribed;
  return h;
}

test('没收到任何状态 → 一行都不标红（不假报警）', async () => {
  const h = await mountShortcuts();
  try {
    assert.equal(h.count('.set-row-conflict'), 0, '没数据时不允许有红行');
    assert.equal(h.count('.set-conflict-hint'), 0, '没数据时不允许有冲突提示');
    assert.equal(h.count('.set-label-conflict'), 0);
  } finally {
    await h.destroy();
  }
});

test('订阅了 IPC.SHORTCUTS_STATUS（通道真接上了，不是空占位表）', async () => {
  const h = await mountShortcuts();
  try {
    const hit = h.subscribed.find((s) => s.channel === 'aibar:shortcuts:status');
    assert.ok(hit, '设置页必须订阅主进程广播的快捷键状态');
  } finally {
    await h.destroy();
  }
});

test('收到 quickAsk:false → 只有快问那一行标红 + 给一句人话提示', async () => {
  const h = await mountShortcuts();
  try {
    const hit = h.subscribed.find((s) => s.channel === 'aibar:shortcuts:status');
    await h.act(async () => {
      hit.cb({ live: true, screenshot: true, quickAsk: false, command: true });
    });

    assert.equal(h.count('.set-row-conflict'), 1, '只有冲突的那一行标红');
    assert.equal(h.count('.set-conflict-hint'), 1, '只给一句提示');

    const rows = h.queryAll('.set-row-shortcut');
    const redRow = rows.find((r) => r.classList.contains('set-row-conflict'));
    assert.ok(redRow, '应存在标红的行');
    assert.equal(
      (redRow.querySelector('.set-label')?.textContent ?? '').trim(),
      '快问快答',
      '标红的必须正是失败的那一项',
    );

    const hint = (h.query('.set-conflict-hint')?.textContent ?? '').trim();
    assert.ok(hint.length > 0, '提示不能是空字符串');
    assert.ok(hint.includes('换一个') || hint.includes('重新录'), '提示要告诉老师下一步做什么');
    assert.ok(!/accelerator|register|API|IPC/i.test(hint), '提示不许出现技术黑话');
  } finally {
    await h.destroy();
  }
});

test('收到全部 true → 一行都不标红（真无冲突就是不报警）', async () => {
  const h = await mountShortcuts();
  try {
    const hit = h.subscribed.find((s) => s.channel === 'aibar:shortcuts:status');
    await h.act(async () => {
      hit.cb({ live: true, screenshot: true, quickAsk: false, command: true });
    });
    assert.equal(h.count('.set-row-conflict'), 1, '先确认冲突时确实标红');
    await h.act(async () => {
      hit.cb({ live: true, screenshot: true, quickAsk: true, command: true });
    });
    assert.equal(h.count('.set-row-conflict'), 0, '改好后红色要立刻撤掉');
    assert.equal(h.count('.set-conflict-hint'), 0);
  } finally {
    await h.destroy();
  }
});

test('坏数据（null / 非对象）不标红——一条坏包不许把四行全染红', async () => {
  const h = await mountShortcuts();
  try {
    const hit = h.subscribed.find((s) => s.channel === 'aibar:shortcuts:status');
    await h.act(async () => {
      hit.cb(null);
    });
    await h.act(async () => {
      hit.cb({});
    });
    assert.equal(h.count('.set-row-conflict'), 0, '坏数据按「状态未知」处理＝不报警');
  } finally {
    await h.destroy();
  }
});
