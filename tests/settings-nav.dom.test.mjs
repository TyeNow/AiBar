/**
 * 设置窗左侧导航的**真实 DOM** 测试（V1.8.5 分区折叠）。
 *
 * 这几条是纯函数测不到的：折叠是一段「三态优先级」的 JSX 条件渲染
 * （常用常显 / 搜索中全展开 / 当前项所在分区不许收起），
 * 判据全是 DOM 上的 class、aria-expanded 和 ▸ 指示符。
 * 以前只测得到 NAV_SECTIONS 这个数据数组，测不到「数据有没有真的画成可点的导航」。
 *
 * 渲染方式：mount。要测「点标题真的展开」（setState → 重渲染），静态渲染做不到。
 *
 * 运行：node --test tests/settings-nav.dom.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, mount, installAibarStub, loadModule } from './helpers/dom.mjs';
import { seedStores, seedSettingsStore } from './helpers/fixtures.mjs';

/** 设置窗壳（标题栏 + 左侧导航 + 右侧分组） */
const SETTINGS_WINDOW = 'src/renderer/components/SettingsWindow.tsx';

/** 常显分区：不折叠、默认就摊开 */
const PINNED_TITLE = '常用';
/** Valpha-fix7：「课堂」也升为常显（「课件」搬进来了，折叠就等于又把它藏起来一次） */
const PINNED_TITLES = ['常用', '课堂'];
/** 默认收起的分区（与 NAV_SECTIONS 一致）；Vbeta：「其它」改名「账号与维护」 */
const COLLAPSED_TITLES = ['外观与交互', '账号与维护'];
/**
 * 「常用」里常驻的三项。Vbeta 重整：模型与 API 提到第一位——新机器装完第一件事就是
 * 配 Key / 登录云端网关，之前压在「通用」后面，老师会先翻一堆看不懂的开关。
 */
const COMMON_ITEMS = ['模型与 API', '通用', '提示词'];
/** 「课堂」里的三项（顺序即使用频率：先开开关，再调课件，最后备份） */
const CLASSROOM_ITEMS = ['课堂模式', '课件', '备份'];

let env;

before(() => {
  env = setupDom();
  installAibarStub();
});

after(() => {
  env.cleanup();
});

/** 挂载设置窗（每次都先播好完整默认设置，否则组件只渲染「加载中…」） */
async function mountSettings() {
  seedStores({ settings: {} });
  return mount(SETTINGS_WINDOW, {});
}

test('导航分区标题齐全：四个 .nav-section 各有一个标题', async () => {
  const h = await mountSettings();
  try {
    const sections = h.queryAll('.nav-section');
    assert.ok(sections.length >= 4, `至少应有 4 个分区，实际 ${sections.length}`);

    const titles = h.queryAll('.nav-section-name').map((el) => (el.textContent ?? '').trim());
    assert.deepEqual(titles.slice(0, 4), [...PINNED_TITLES, ...COLLAPSED_TITLES]);
    // 每个分区标题都要有文字，空标题等于分区「消失」
    for (const title of titles) {
      assert.notEqual(title, '', '分区标题不该为空');
    }
  } finally {
    await h.destroy();
  }
});

test('「常用」区默认展开：三个常用分组直接可见，且标题不带折叠箭头', async () => {
  const h = await mountSettings();
  try {
    const pinnedSection = h.queryAll('.nav-section').find(
      (sec) => (sec.querySelector('.nav-section-name')?.textContent ?? '').trim() === PINNED_TITLE,
    );
    assert.ok(pinnedSection, '应存在「常用」分区');

    // 常显分区用 <div class="nav-section-title">，不是可折叠的 button
    assert.equal(
      pinnedSection.querySelectorAll('.nav-section-toggle').length,
      0,
      '「常用」不该是可折叠的（它天天要用，折叠没有意义）',
    );
    assert.equal(
      pinnedSection.querySelectorAll('.nav-caret')[0]?.textContent?.trim() ?? '',
      '',
      '「常用」保留指示符位置但不画箭头',
    );

    const items = Array.from(pinnedSection.querySelectorAll('.nav-item')).map((el) =>
      (el.textContent ?? '').trim(),
    );
    // Valpha-fix7：「课件」按老师要求搬到「课堂」分区，这里只剩三项
    assert.deepEqual(items, COMMON_ITEMS, '「常用」三项应默认展开可见');
    assert.ok(!items.includes('课件'), '「课件」不该再留在「常用」里（会变成两个入口）');
  } finally {
    await h.destroy();
  }
});

test('「课堂」区默认展开：课堂模式 / 课件 / 备份 直接可见，且不是折叠按钮', async () => {
  const h = await mountSettings();
  try {
    const sec = h.queryAll('.nav-section').find(
      (el) => (el.querySelector('.nav-section-name')?.textContent ?? '').trim() === '课堂',
    );
    assert.ok(sec, '应存在「课堂」分区');
    assert.equal(
      sec.querySelectorAll('.nav-section-toggle').length,
      0,
      '「课堂」不该可折叠：折起来「课件」就又藏起来了（N05 修过的同一类缺陷）',
    );
    const items = Array.from(sec.querySelectorAll('.nav-item')).map((el) => (el.textContent ?? '').trim());
    assert.deepEqual(items, CLASSROOM_ITEMS, '「课堂」三项应默认展开可见');
  } finally {
    await h.destroy();
  }
});

test('默认收起的分区：标题带 ▸、aria-expanded=false、子项一个都不渲染', async () => {
  const h = await mountSettings();
  try {
    const toggles = h.queryAll('.nav-section-toggle');
    const toggleTitles = toggles.map((el) =>
      (el.querySelector('.nav-section-name')?.textContent ?? '').trim(),
    );
    assert.deepEqual(toggleTitles, COLLAPSED_TITLES, '可折叠的分区应正好是这几个');

    for (const toggle of toggles) {
      assert.equal(toggle.getAttribute('aria-expanded'), 'false', '默认应为收起');
      assert.equal(
        (toggle.querySelector('.nav-caret')?.textContent ?? '').trim(),
        '▸',
        '收起态要画出 ▸ 指示符',
      );
      assert.equal(
        toggle.getAttribute('type'),
        'button',
        '折叠标题必须是真正的 button（键盘可达）',
      );
    }

    // 收起 = 子项根本不进 DOM（不是 display:none），否则 tab 键会走到看不见的项上
    const expandedItems = h.queryAll('.nav-item').map((el) => (el.textContent ?? '').trim());
    assert.deepEqual(
      expandedItems,
      [...COMMON_ITEMS, ...CLASSROOM_ITEMS],
      '收起的分区不该渲染子项（「常用」「课堂」六个常显项除外）',
    );
  } finally {
    await h.destroy();
  }
});

test('当前分组高亮：默认落在「通用」，且只有一个 nav-active', async () => {
  const h = await mountSettings();
  try {
    const active = h.queryAll('.nav-item.nav-active').map((el) => (el.textContent ?? '').trim());
    assert.deepEqual(active, ['通用'], '默认应高亮「通用」，且不许同时高亮多个');
  } finally {
    await h.destroy();
  }
});

test('点折叠标题 → 真的展开：aria-expanded=true、▸ 保留、子项出现；再点收起', async () => {
  const h = await mountSettings();
  try {
    const lookToggle = h
      .queryAll('.nav-section-toggle')
      .find((el) => (el.querySelector('.nav-section-name')?.textContent ?? '').trim() === '外观与交互');
    assert.ok(lookToggle, '应存在「外观与交互」分区的折叠标题');

    await h.click(lookToggle);

    const openedToggle = h
      .queryAll('.nav-section-toggle')
      .find((el) => (el.querySelector('.nav-section-name')?.textContent ?? '').trim() === '外观与交互');
    assert.equal(openedToggle.getAttribute('aria-expanded'), 'true', '点开后 aria-expanded 应为 true');
    assert.equal(
      (openedToggle.querySelector('.nav-caret')?.textContent ?? '').trim(),
      '▸',
      '指示符仍是 ▸（本次改动只做折叠，不换图形）',
    );

    const itemsAfterOpen = h.queryAll('.nav-item').map((el) => (el.textContent ?? '').trim());
    assert.ok(itemsAfterOpen.includes('外观'), '展开后应出现「外观」');
    assert.ok(
      itemsAfterOpen.length > COMMON_ITEMS.length + CLASSROOM_ITEMS.length,
      '展开一个分区后，可见项必须比常显的多',
    );

    // 再点一次收起
    await h.click(openedToggle);
    const itemsAfterClose = h.queryAll('.nav-item').map((el) => (el.textContent ?? '').trim());
    assert.deepEqual(
      itemsAfterClose,
      [...COMMON_ITEMS, ...CLASSROOM_ITEMS],
      '再点应收起，回到「常用」+「课堂」六个常显项',
    );
  } finally {
    await h.destroy();
  }
});

test('点可见的导航项 → 切换分组并高亮过去', async () => {
  const h = await mountSettings();
  try {
    const model = h.queryAll('.nav-item').find((el) => (el.textContent ?? '').trim() === '模型与 API');
    assert.ok(model, '「模型与 API」应在「常用」里可见');

    await h.click(model);

    const active = h.queryAll('.nav-item.nav-active').map((el) => (el.textContent ?? '').trim());
    assert.deepEqual(active, ['模型与 API'], '点哪一项就应高亮哪一项');

    // 右侧内容跟着切（模型分组一定有自己的表单），不该停在「加载中…」
    assert.equal(h.count('.settings-empty'), 0, '设置已就绪，不该停在加载态');
    assert.ok(h.exists('.settings-content'), '右侧内容区应存在');
  } finally {
    await h.destroy();
  }
});

test('搜索命中 → 分区强制展开且标题退回纯文本（收起的分区里搜到等于没搜到）', async () => {
  const h = await mountSettings();
  try {
    await h.type('.settings-search-input', 'api');

    // 命中「模型与 API」：只剩含该项的分区，且必须是展开的
    const items = h.queryAll('.nav-item').map((el) => (el.textContent ?? '').trim());
    assert.deepEqual(items, ['模型与 API'], '搜 api 应只命中「模型与 API」');
    assert.equal(h.count('.nav-section-toggle'), 0, '搜索时一律不提供折叠，标题退回纯文本');
  } finally {
    await h.destroy();
  }
});

test('搜索无命中 → 给出「没有匹配的分组」，不是留一片空白', async () => {
  const h = await mountSettings();
  try {
    await h.type('.settings-search-input', 'zzzz-not-exist');

    assert.equal(h.count('.nav-section'), 0, '无命中时不该渲染分区');
    assert.equal(h.textOf('.settings-search-empty'), '没有匹配的分组');
  } finally {
    await h.destroy();
  }
});

test('设置未加载（settings 为 null）→ 渲染「加载中…」而不是白屏崩溃', async () => {
  // 先播好再打回 null：模拟「窗口已开、settings 还没从主进程拉回来」的那一帧
  const settingsStore = seedSettingsStore();
  settingsStore.setState({ settings: null });

  const h = await mount(SETTINGS_WINDOW, {});
  try {
    assert.equal(h.count('.settings-root'), 0, '未加载时不该渲染完整壳');
    assert.equal(h.textOf('.settings-empty'), '加载中…');
  } finally {
    await h.destroy();
  }
});

test('「统计」分组已下线（决策 #48）：导航里没有这一项，也没有「用量」残留', async () => {
  const h = await mountSettings();
  try {
    // 统计原本与关于同处「其它」区；Vbeta 这个分区改名「账号与维护」
    const otherToggle = h
      .queryAll('.nav-section-toggle')
      .find((el) => (el.querySelector('.nav-section-name')?.textContent ?? '').trim() === '账号与维护');
    assert.ok(otherToggle, '应存在「账号与维护」分区');
    await h.click(otherToggle);

    const labels = h.queryAll('.nav-item').map((el) => (el.textContent ?? '').trim());
    assert.ok(!labels.includes('统计'), '「统计」分组已下线，导航里不该再出现');
    assert.deepEqual(labels.slice(-1), ['关于'], '「账号与维护」分区只剩「关于」，且它必须还在');

    // 决策 #56：用量小字整个删掉，关于页不能再有 .about-usage 这个残留节点
    const aboutItem = h.queryAll('.nav-item').find((el) => (el.textContent ?? '').trim() === '关于');
    assert.ok(aboutItem, '应能找到「关于」导航项');
    await h.click(aboutItem);
    assert.ok(h.exists('.settings-content'), '「关于」页应正常渲染');
    assert.equal(h.count('.about-usage'), 0, '「本次安装已对话 N 次」已删除，不该再有 .about-usage');
  } finally {
    await h.destroy();
  }
});

test('搜「版本」命中「关于」（决策 #56：用量/次数关键词随用量小字一起下架）', async () => {
  const h = await mountSettings();
  try {
    await h.type('.settings-search-input', '用量');
    assert.deepEqual(
      h.queryAll('.nav-item').map((el) => (el.textContent ?? '').trim()),
      [],
      '「用量」已无对应内容，不该再命中「关于」',
    );

    await h.type('.settings-search-input', '版本');
    const items = h.queryAll('.nav-item').map((el) => (el.textContent ?? '').trim());
    assert.deepEqual(items, ['关于'], '「版本」仍应命中「关于」');
  } finally {
    await h.destroy();
  }
});

test('深链 ?group=stats 已失效：normalizeGroup 回落到「通用」，不留死分支', async () => {
  // 分组键从 Group 联合类型里删掉后，主进程仍可能送旧值（老快捷方式 / 旧版深链）
  const { normalizeGroup, NAV_SECTIONS } = loadModule('src/renderer/components/settings/types.ts');

  assert.equal(normalizeGroup('stats'), 'general', '已下线的分组键必须回落到「通用」，不能白屏');
  assert.equal(normalizeGroup('about'), 'about', '仍然存在的分组不受影响');

  const keys = NAV_SECTIONS.flatMap((sec) => sec.items.map((it) => it.key));
  assert.ok(!keys.includes('stats'), 'NAV_SECTIONS 里不该再有 stats');
  // 删掉统计后是 10 个分组；N05 新增「课件」→ 11 个。数量写死是有意的：
  // 分组增减必须同时改这条断言，避免「悄悄多/少一个分组」没人发现。
  assert.equal(keys.length, 11, '删掉统计、加上课件后正好 11 个分组');
});

test('「模型与 API」高级设置默认收起（决策 #39）：常用项平铺、温度与视觉/语音模型各就各位', async () => {
  const h = await mountSettings();
  try {
    const modelItem = h.queryAll('.nav-item').find((el) => (el.textContent ?? '').trim() === '模型与 API');
    assert.ok(modelItem, '「模型与 API」应在「常用」里可见');
    await h.click(modelItem);

    const toggle = h.queryAll('.model-advanced-toggle')[0];
    assert.ok(toggle, '应有「高级设置」折叠标题');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false', '高级设置默认收起');

    const collapsedText = h.textOf('.settings-content');
    // 默认可见：接口地址 / API Key / 模型 / 测试连接
    for (const label of ['接口地址', 'API Key', '模型', '测试连接']) {
      assert.ok(collapsedText.includes(label), `默认应能看到「${label}」`);
    }
    // 默认收起：温度不在 DOM 里（不是 display:none）
    assert.ok(!collapsedText.includes('温度'), '温度应收在高级设置里，默认不渲染');
    // 视觉 / 语音识别模型绝不能折进去（它们不是高级参数）
    assert.ok(collapsedText.includes('视觉（图像识别）模型'), '视觉模型块应始终可见');
    assert.ok(collapsedText.includes('语音识别模型'), '语音识别模型块应始终可见');

    await h.click(toggle);
    const expandedText = h.textOf('.settings-content');
    assert.ok(expandedText.includes('温度'), '展开后应出现温度');
    assert.ok(expandedText.includes('翻译目标语言'), '展开后应出现翻译目标语言');
    assert.ok(expandedText.includes('润色风格'), '展开后应出现润色风格');
    assert.equal(
      h.queryAll('.model-advanced-toggle')[0].getAttribute('aria-expanded'),
      'true',
      '展开后 aria-expanded 应为 true',
    );
  } finally {
    await h.destroy();
  }
});

test('「提示词」页有四个入口各自的回答风格，默认简洁 + 中立（V1.11 取代决策 #40 的两档）', async () => {
  const h = await mountSettings();
  try {
    const promptsItem = h.queryAll('.nav-item').find((el) => (el.textContent ?? '').trim() === '提示词');
    assert.ok(promptsItem, '「提示词」应在「常用」里可见');
    await h.click(promptsItem);

    const blocks = h.queryAll('.settings-content .answer-style-entry');
    assert.equal(blocks.length, 4, '四个提问入口各一块，互不干扰');
    assert.deepEqual(
      blocks.map((b) => b.getAttribute('data-entry')),
      ['live', 'quick', 'screenshot', 'command'],
    );

    for (const block of blocks) {
      const selects = Array.from(block.querySelectorAll('select'));
      assert.equal(selects.length, 2, '每块两个下拉：长度 / 语气');
      // 字段缺失（老用户盘上没有 settings.answerStyle）时一律回落 简洁 + 中立
      assert.equal(selects[0].value, 'brief', '长度默认简洁');
      assert.equal(selects[1].value, 'neutral', '语气默认中立');
      const presets = Array.from(block.querySelectorAll('.seg-item')).map((el) =>
        (el.textContent ?? '').trim(),
      );
      assert.deepEqual(presets, ['简洁', '详细', '温柔鼓励', '专业严谨'], '四个常用预设');
    }

    assert.ok(h.exists('.answer-style-batch'), '应有「全部统一设为」批量操作');
  } finally {
    await h.destroy();
  }
});

