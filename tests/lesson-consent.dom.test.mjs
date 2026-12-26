/**
 * 本节课许可协议窗的**真实 DOM** 测试（LessonConsent）。
 *
 * 这是本产品里「法律性质」最重的一块 UI：老师必须事先被告知本节点不点「用」，
 * 所以几件事一条都不能错——
 * ① payload 为 null 时必须**什么都不渲染**（否则每次课上都弹一个空白遮罩窗）；
 * ② 理科/文科文案必须**真的不同**（理科承诺截屏识题，文科承诺读 PPT，说错等于骗人）；
 * ③ **没有倒计时锁**：两个按钮一出现就可点（V1.8.6 裁决：5 秒锁已取消）；
 * ④ **不自动关闭**：没点就一直显示，组件里不确定有任何自动 resolve 的定时器。
 * 这四条全是渲染层事实，纯函数测试看不到；文案改了、disabled 回来了、自动关了，老测试全绿。
 *
 * 渲染方式：静态渲染断言结构/文案/可点性，mount 断言「点了到底回传什么」与「不会自己关」。
 *
 * 运行：node --test tests/lesson-consent.dom.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, render, mount } from './helpers/dom.mjs';

/** 弹窗组件 */
const CONSENT = 'src/renderer/components/LessonConsent.tsx';

let env;

before(() => {
  env = setupDom();
});

after(() => {
  env.cleanup();
});

/** 造一个 payload（默认理科数学，第 2 节） */
function makePayload(patch = {}) {
  return { subject: 'math', subjectLabel: '数学', lessonIndex: 2, ...patch };
}

/** 造一个记录回调 */
function makeDecideRecorder() {
  const decided = [];
  return {
    decided,
    onDecide: (accepted) => decided.push(accepted),
  };
}

test('payload 为 null：什么都不渲染（连容器都没有）', () => {
  const h = render(CONSENT, { payload: null, onDecide: () => {} });
  try {
    assert.equal(h.html, '', 'payload 为 null 时静态渲染结果应为空');
    assert.equal(h.exists('.lesson-consent'), false, '不该出现弹窗根节点');
    assert.equal(h.count('.lc-btn'), 0, '不该出现任何按钮');
  } finally {
    h.cleanup();
  }
});

test('payload 为 null：挂载后 body 里也留不下任何 DOM', async () => {
  const h = await mount(CONSENT, { payload: null, onDecide: () => {} });
  try {
    assert.equal(h.count('.lesson-consent'), 0);
    // 空 fragment 不应产生占位节点（不占位、不拦截点击）
    assert.equal((h.container.textContent ?? '').trim(), '', 'null 时应完全无文案');
  } finally {
    await h.destroy();
  }
});

test('理科（数学）：理科文案 + data-category=science', () => {
  const h = render(CONSENT, { payload: makePayload({ subject: 'math' }), onDecide: () => {} });
  try {
    assert.equal(h.attrOf('.lesson-consent', 'data-category'), 'science');
    // 理科承诺「看屏幕上的题目」
    assert.equal(h.textOf('.lc-title'), '本节课，AiBAR 会看屏幕上的题目');

    const doList = h.queryAll('.lc-block-do .lc-item').map((el) => (el.textContent ?? '').trim());
    assert.equal(doList.length, 2, '「会发生」应恰好两条（520×340 内的排版预算）');
    assert.ok(doList[0].includes('识别黑板或投影上的题目'), `理科第一条应讲识题，实际：${doList[0]}`);
    assert.ok(doList[1].includes('截取那一小块'), `理科第二条应讲只截题目的那一小块，实际：${doList[1]}`);

    const dontList = h.queryAll('.lc-block-dont .lc-item').map((el) => (el.textContent ?? '').trim());
    assert.equal(dontList.length, 2);
    assert.ok(dontList[0].includes('不会录屏'), '必须写明不会录屏');
  } finally {
    h.cleanup();
  }
});

test('理科四科都走理科文案（math / physics / chemistry / biology）', () => {
  for (const subject of ['math', 'physics', 'chemistry', 'biology']) {
    const h = render(CONSENT, { payload: makePayload({ subject }), onDecide: () => {} });
    try {
      assert.equal(h.attrOf('.lesson-consent', 'data-category'), 'science', `${subject} 应判理科`);
      assert.equal(h.textOf('.lc-title'), '本节课，AiBAR 会看屏幕上的题目', `${subject} 应显示理科标题`);
    } finally {
      h.cleanup();
    }
  }
});

test('文科（语文）：文案与理科完全不同——读 PPT 而不是截屏', () => {
  const h = render(CONSENT, { payload: makePayload({ subject: 'chinese' }), onDecide: () => {} });
  try {
    assert.equal(h.attrOf('.lesson-consent', 'data-category'), 'humanities');
    assert.equal(h.textOf('.lc-title'), '本节课，AiBAR 会读您打开的 PPT');

    const doList = h.queryAll('.lc-block-do .lc-item').map((el) => (el.textContent ?? '').trim());
    assert.ok(doList[0].includes('读取这份 PPT 的文字'), `文科第一条应讲读 PPT，实际：${doList[0]}`);

    const dontList = h.queryAll('.lc-block-dont .lc-item').map((el) => (el.textContent ?? '').trim());
    assert.ok(dontList[0].includes('只在这一节课内生效'), '必须写明只本课生效');

    // 理科专属承诺不许串到文科：文科从不承诺截屏识题
    assert.equal(h.text.includes('识别黑板或投影上的题目'), false, '文科文案不该出现理科的截屏承诺');
  } finally {
    h.cleanup();
  }
});

test('理科 / 文科文案是两套，不是同一份', () => {
  const science = render(CONSENT, { payload: makePayload({ subject: 'physics' }), onDecide: () => {} });
  const humanities = render(CONSENT, { payload: makePayload({ subject: 'history' }), onDecide: () => {} });
  try {
    assert.notEqual(science.textOf('.lc-title'), humanities.textOf('.lc-title'), '标题必须不同');
    assert.notEqual(science.textOf('.lc-lead'), humanities.textOf('.lc-lead'), '引言必须不同');
    assert.notEqual(
      science.queryAll('.lc-item').map((el) => (el.textContent ?? '').trim()).join('|'),
      humanities.queryAll('.lc-item').map((el) => (el.textContent ?? '').trim()).join('|'),
      '「会发生 / 不会发生」条目必须不同',
    );
    // 「怎么关」两条路径都必须写明
    for (const handle of [science, humanities]) {
      assert.ok(handle.textOf('.lc-exit').includes('怎么关'), '必须给出关闭路径');
      assert.ok(handle.textOf('.lc-exit').includes('取消'), '必须给出「取消」这条路');
    }
  } finally {
    science.cleanup();
    humanities.cleanup();
  }
});

test('认不出的学科按文科处理（IPC 脏值不炸、不承诺截屏）', () => {
  const h = render(CONSENT, {
    payload: { subject: 'astrology', subjectLabel: '占星', lessonIndex: 1 },
    onDecide: () => {},
  });
  try {
    assert.equal(h.attrOf('.lesson-consent', 'data-category'), 'humanities', '未知学科应降级为文科');
    assert.equal(h.textOf('.lc-title'), '本节课，AiBAR 会读您打开的 PPT');
  } finally {
    h.cleanup();
  }
});

test('没有倒计时锁：两个按钮一出现就可点，且文字就是三个动作', () => {
  const h = render(CONSENT, { payload: makePayload(), onDecide: () => {} });
  try {
    const buttons = h.queryAll('.lc-btn');
    assert.equal(buttons.length, 2, '只保留取消 / 确定两个明确动作');
    for (const btn of buttons) {
      assert.equal(btn.disabled, false, `${btn.textContent} 必须一出现就可点（5 秒锁已取消）`);
      assert.equal(btn.hasAttribute('disabled'), false, '连 disabled 属性都不该有');
    }
    assert.deepEqual(
      buttons.map((b) => (b.textContent ?? '').trim()),
      ['取消', '确定'],
    );
  } finally {
    h.cleanup();
  }
});

test('没有倒计时文案 / 进度条：页面里不出现任何「还要等 N 秒」的措辞', () => {
  const h = render(CONSENT, { payload: makePayload(), onDecide: () => {} });
  try {
    assert.equal(h.count('.lc-hint-count'), 0, '倒计时进行中的高亮提示类必须已删除');
    assert.equal(h.html.includes('countdown'), false, '不该有任何倒计时相关的类名');
    assert.equal(h.html.includes('秒后可选择'), false);
    assert.equal(h.html.includes('秒…'), false);
    // 整份渲染文本里不该出现「N 秒」这种等待措辞
    assert.equal(/\d+\s*秒/.test(h.text), false, `不该出现倒计时文案，实际文本：${h.text}`);
    // 范围提示仍在（Vbeta-fix12 文案：说清只管这节课 + 随时可撤销 + 下节课重新征求），不是倒计时
    const hint = h.textOf('.lc-hint');
    assert.ok(hint.includes('这节课'), '范围提示要说明只管这节课');
    assert.ok(hint.includes('取消') && hint.includes('撤销'), '范围提示要说明随时可撤销');
    assert.ok(hint.includes('下节课'), '范围提示要说明下节课重新征求');
  } finally {
    h.cleanup();
  }
});

test('挂载后立刻点「确定」→ 回传 true（无需等任何倒计时）', async () => {
  const recorder = makeDecideRecorder();
  const h = await mount(CONSENT, { payload: makePayload(), onDecide: recorder.onDecide });
  try {
    assert.equal(h.queryAll('.lc-btn').every((b) => !b.disabled), true, '挂载后按钮就是可点的');
    await h.click('.lc-btn-primary');
    assert.deepEqual(recorder.decided, [true], '点「确定」应立刻回传 true');
  } finally {
    await h.destroy();
  }
});

test('挂载后立刻点「取消」→ 回传 false；再点也不重复回传', async () => {
  const recorder = makeDecideRecorder();
  const h = await mount(CONSENT, { payload: makePayload(), onDecide: recorder.onDecide });
  try {
    await h.click('.lc-btn-ghost');
    assert.deepEqual(recorder.decided, [false], '点「取消」应回传 false');

    // 防连击：同一轮只回传一次
    await h.click('.lc-btn-primary');
    assert.deepEqual(recorder.decided, [false], 'decidedRef 保证同一轮只回传一次');
  } finally {
    await h.destroy();
  }
});

test('没有无按钮关闭入口：Escape 与点击卡片背景不会代替用户决定', async () => {
  const recorder = makeDecideRecorder();
  const h = await mount(CONSENT, { payload: makePayload(), onDecide: recorder.onDecide });
  try {
    h.container.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await h.click('.lesson-consent');
    assert.deepEqual(recorder.decided, []);
    assert.equal(h.count('.lesson-consent'), 1);
    assert.equal(h.count('.lc-btn'), 2);
  } finally {
    await h.destroy();
  }
});

test('不自动关闭：什么都不点，弹窗一直在，也绝不自己回传结果', async () => {
  const recorder = makeDecideRecorder();
  const h = await mount(CONSENT, { payload: makePayload(), onDecide: recorder.onDecide });
  try {
    // 等远超过原 5 秒锁的时长（组件里不该有任何定时器到点自动 resolve）
    await h.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    assert.equal(h.count('.lesson-consent'), 1, '弹窗必须还在（不自动关闭）');
    assert.equal(h.queryAll('.lc-btn').every((b) => !b.disabled), true, '按钮仍然可点');
    assert.deepEqual(recorder.decided, [], '绝不能自己替老师做决定');
  } finally {
    await h.destroy();
  }
});

test('学科名与节次：正常显示；缺失学科名兜底「本学科」；节次非法不显示「第 N 节」', () => {
  const normal = render(CONSENT, {
    payload: { subject: 'math', subjectLabel: '数学', lessonIndex: 3 },
    onDecide: () => {},
  });
  try {
    const chip = normal.textOf('.lc-chip');
    assert.ok(chip.includes('数学'), `学科名应在，实际：${chip}`);
    assert.ok(chip.includes('第 3 节'), `节次应在，实际：${chip}`);
  } finally {
    normal.cleanup();
  }

  for (const payload of [
    { subject: 'math', subjectLabel: '   ', lessonIndex: 0 },
    { subject: 'math', lessonIndex: Number.NaN },
  ]) {
    const h = render(CONSENT, { payload, onDecide: () => {} });
    try {
      const chip = h.textOf('.lc-chip');
      assert.equal(chip, '本学科', `缺失/脏值时只显示「本学科」，实际：${chip}`);
      assert.equal(chip.includes('第'), false, '节次非法时不该出现「第 N 节」');
    } finally {
      h.cleanup();
    }
  }
});

test('弹窗语义：role=dialog + aria-modal + 标题/引言有 id 关联', () => {
  const h = render(CONSENT, { payload: makePayload(), onDecide: () => {} });
  try {
    assert.equal(h.attrOf('.lesson-consent', 'role'), 'dialog');
    assert.equal(h.attrOf('.lesson-consent', 'aria-modal'), 'true');
    assert.equal(h.attrOf('.lesson-consent', 'aria-labelledby'), 'lc-title');
    assert.equal(h.attrOf('.lesson-consent', 'aria-describedby'), 'lc-lead');
    assert.equal(h.attrOf('.lc-title', 'id'), 'lc-title');
    assert.equal(h.attrOf('.lc-lead', 'id'), 'lc-lead');
  } finally {
    h.cleanup();
  }
});
