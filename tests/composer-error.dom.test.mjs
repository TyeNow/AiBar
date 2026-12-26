/**
 * 输入坞错误条的**真实 DOM** 测试（V1.8.5「去填写」直达路径）。
 *
 * 为什么值得单独立一个 DOM 测试：
 * 这条错误条的全部价值都在「条件渲染 + 一个能点的按钮 + 点完发什么 IPC」上。
 * 纯函数测试完全覆盖不到——把 `errorNeedsConfig &&` 这段条件删掉、
 * 或把 className 改成 `composer-error-btn`，337 条老测试一条都不会红，
 * 但老师会遇到「每条错误后面都挂着一个点了没用的『去填写』」。
 *
 * 渲染方式：mount（react-dom/client 真挂载）。
 * 因为要断言「点击真的调了 window.aibar.window.command」，静态渲染没有事件绑定，测不了。
 *
 * 运行：node --test tests/composer-error.dom.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, mount, installAibarStub } from './helpers/dom.mjs';
import { seedStores } from './helpers/fixtures.mjs';

/** 组件路径：直接渲生产源码组件（sucrase 现场编译），不是构建产物副本 */
const COMPOSER = 'src/renderer/components/Composer.tsx';

/** 当前测试文件的 jsdom 环境句柄 */
let env;
/** 记录型 window.aibar 替身 */
let aibar;

before(() => {
  // 一个测试文件一个 jsdom 环境：store 单例、React 实例都在这个 window 下
  env = setupDom();
  aibar = installAibarStub();
});

after(() => {
  env.cleanup();
});

beforeEach(() => {
  // 每个用例都从「干净 store + 空调用记录」开始，避免上一个用例的 error 漏过来
  aibar.reset();
});

test('配置阻塞：错误条渲染出「去填写」按钮', async () => {
  seedStores({
    session: { error: '还没有配置模型密钥，先去设置里填一下', errorNeedsConfig: true },
  });

  const h = await mount(COMPOSER, {});
  try {
    // 整条错误条在，且是 role=alert（屏读器要能念出来）
    assert.equal(h.exists('.composer-error'), true, '配置阻塞时应渲染错误条');
    assert.equal(h.attrOf('.composer-error', 'role'), 'alert');

    // 错误正文来自 store.error，一字不改地渲染出来
    assert.equal(h.textOf('.composer-error-text'), '还没有配置模型密钥，先去设置里填一下');

    // 关键断言：配置阻塞时必须有这一颗「去填写」按钮
    assert.equal(h.exists('.composer-error-action'), true, '配置阻塞时应出现「去填写」按钮');
    assert.equal(h.textOf('.composer-error-action'), '去填写');
    assert.equal(
      h.attrOf('.composer-error-action', 'disabled'),
      null,
      '「去填写」在配置阻塞场景下必须是可点的',
    );
  } finally {
    await h.destroy();
  }
});

test('配置阻塞：点「去填写」发出 show-settings + group=model 的 IPC', async () => {
  seedStores({
    session: { error: '还没有配置模型密钥', errorNeedsConfig: true },
  });

  const h = await mount(COMPOSER, {});
  try {
    assert.equal(aibar.find('window.command').length, 0, '渲染阶段不该自己发 IPC');

    await h.click('.composer-error-action');

    const commands = aibar.find('window.command');
    assert.equal(commands.length, 1, '点一次只该发一条 window.command');
    // 直达「模型与API」：老师不该在 11 个分组里自己找哪儿填密钥
    assert.deepEqual(commands[0].args[0], { cmd: 'show-settings', group: 'model' });
  } finally {
    await h.destroy();
  }
});

test('非配置阻塞：错误条在，但不出「去填写」按钮', async () => {
  seedStores({ session: { error: '请求超时，请重试', errorNeedsConfig: false } });

  const h = await mount(COMPOSER, {});
  try {
    assert.equal(h.exists('.composer-error'), true, '普通错误仍然要显示错误条');
    assert.equal(h.textOf('.composer-error-text'), '请求超时，请重试');

    // 关键断言：网络错误 / 超时这类「填密钥也治不好」的错误，不许出「去填写」
    assert.equal(
      h.count('.composer-error-action'),
      0,
      '非配置阻塞时不该出现「去填写」按钮（否则是把老师往错误的路上引）',
    );

    // 关闭按钮始终在：错误条必须能关掉
    assert.equal(h.exists('.composer-error-x'), true, '错误条应有关闭按钮');
    assert.equal(h.attrOf('.composer-error-x', 'title'), '关闭');
  } finally {
    await h.destroy();
  }
});

test('没有错误：整条错误条都不渲染', async () => {
  seedStores({ session: { error: null, errorNeedsConfig: false } });

  const h = await mount(COMPOSER, {});
  try {
    assert.equal(h.count('.composer-error'), 0, '无错误时不该出现错误条');
    assert.equal(h.exists('.composer-error-action'), false);
    // 输入坞本体还在（别把整块 UI 一起丢了）
    assert.equal(h.exists('.composer'), true);
    assert.equal(h.exists('textarea'), true, '输入框应在');
  } finally {
    await h.destroy();
  }
});

test('点关闭按钮调 clearError，错误条随之消失', async () => {
  seedStores({ session: { error: '网络断了', errorNeedsConfig: false } });

  const h = await mount(COMPOSER, {});
  try {
    assert.equal(h.exists('.composer-error'), true);
    await h.click('.composer-error-x');
    // clearError 是同步 setState：act 内已提交，重新查询即应消失
    assert.equal(h.count('.composer-error'), 0, '点关闭后错误条应消失');
  } finally {
    await h.destroy();
  }
});
