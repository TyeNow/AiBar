/**
 * 实况窗空会话态的**真实 DOM** 测试（V1.8.6：8 个起手式按钮整体下线）。
 *
 * 为什么必须有这条：
 * V1.8.6 把提问场景（解释/翻译/总结/润色/改写/扩写/纠错/追问）整条链路下线了，
 * 连同空态那 8 个起手式按钮一起删。删除类改动的风险不是「删错」，是**删不干净**：
 * 只要还有一个按钮留在 DOM 里，用户点下去就是一条死路（点了没反应）。
 * 纯函数测试对「DOM 里还有没有 8 个按钮」一无所知，故这里直接数按钮。
 *
 * 同时补一条**反向对照**：有消息时不该再渲染空态。
 * 只测「空会话没有按钮」而不测「非空会话有消息」，等于只测了一半条件渲染——
 * 把 messages.length===0 的条件写反（!== 0），前一半测试照样绿。
 *
 * 渲染方式：mount。整窗依赖三个 zustand store + window.aibar，静态渲染会漏掉
 * effect 里的行为（自动滚底等），mount 才是它的真实运行方式。
 *
 * 运行：node --test tests/live-empty.dom.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, mount, installAibarStub } from './helpers/dom.mjs';
import { seedStores, makeMessage } from './helpers/fixtures.mjs';

/** 实况窗（完整模式主窗） */
const LIVE_WINDOW = 'src/renderer/components/LiveWindow.tsx';

/**
 * V1.8.6 下线的 8 个起手式按钮文案。
 * 逐个列出来而不是只数按钮个数：以后若有人换个名字把这 8 个「快捷提问」加回来，
 * 数按钮个数可能还是 0（被包进别的容器），但关键词一定会命中。
 */
const RETIRED_STARTERS = ['解释', '翻译', '总结', '润色', '改写', '扩写', '纠错', '追问'];

/** 空态里应保留的能力引导（两条） */
const GUIDE_ITEMS = ['截图即问', '随时唤起'];

let env;

before(() => {
  env = setupDom();
  installAibarStub();
});

after(() => {
  env.cleanup();
});

/** 挂载实况窗（先播好 store：未播种时 LiveWindow 会读 undefined 而崩） */
async function mountLive(sessionPatch = {}) {
  seedStores({ session: { messages: [], list: [], activeId: null, ...sessionPatch } });
  return mount(LIVE_WINDOW, {});
}

test('空会话：渲染空态主体（标题 + 引导文案）', async () => {
  const h = await mountLive();
  try {
    assert.equal(h.exists('.live-empty'), true, '空会话应渲染空态');
    assert.equal(h.textOf('.empty-title'), 'AiBAR 实况窗');
    // V1.8.4 起空态不再承诺「选中文字」（划词气泡已下线）
    assert.equal(h.textOf('.empty-sub'), '直接输入就行，也可以截图、或把文件拖进来');
    assert.equal(h.text.includes('选中文字'), false, '不该再承诺「选中文字」这种做不到的事');
  } finally {
    await h.destroy();
  }
});

test('空会话：不再渲染 8 个起手式按钮（一个 button 都没有）', async () => {
  const h = await mountLive();
  try {
    // 关键断言：空态内部不允许有任何按钮——8 个起手式是「点击即死路」的那批
    const buttons = h.queryAll('.live-empty button');
    assert.deepEqual(
      buttons.map((b) => (b.textContent ?? '').trim()),
      [],
      `空态里不该有任何按钮，实际：${buttons.map((b) => b.textContent).join(' / ')}`,
    );
    assert.equal(h.count('.live-empty button'), 0);

    // 关键词兜底：即使被塞进非 button 的可点容器，文案也会命中
    const emptyText = h.textOf('.live-empty');
    for (const starter of RETIRED_STARTERS) {
      assert.equal(
        emptyText.includes(starter),
        false,
        `空态里不该再出现已下线的起手式「${starter}」`,
      );
    }
  } finally {
    await h.destroy();
  }
});

test('空会话：保留两条能力引导（去掉了按钮，但没把引导一起删掉）', async () => {
  const h = await mountLive();
  try {
    const items = h.queryAll('.empty-guide-item').map((el) => (el.textContent ?? '').trim());
    assert.equal(items.length, 2, `应保留 2 条能力引导，实际 ${items.length}`);
    for (const keyword of GUIDE_ITEMS) {
      assert.ok(
        items.some((line) => line.includes(keyword)),
        `引导里应包含「${keyword}」`,
      );
    }
  } finally {
    await h.destroy();
  }
});

test('空会话：输入坞仍在（空态不能把提问入口一起吞掉）', async () => {
  const h = await mountLive();
  try {
    assert.equal(h.exists('.composer'), true, '空态下输入坞必须可见');
    assert.equal(h.exists('textarea'), true, '空态下输入框必须可用');
  } finally {
    await h.destroy();
  }
});

test('非空会话：不渲染空态，改渲染消息列表（条件渲染方向正确）', async () => {
  const h = await mountLive({
    activeId: 's1',
    messages: [makeMessage({ id: 'm1', content: '这道题怎么讲？' })],
  });
  try {
    assert.equal(h.count('.live-empty'), 0, '有消息时不该再渲染空态');
    assert.equal(h.exists('.live-body'), true, '有消息时应渲染消息区');
    assert.ok(h.text.includes('这道题怎么讲'), '消息正文应真的出现在 DOM 里');
  } finally {
    await h.destroy();
  }
});
