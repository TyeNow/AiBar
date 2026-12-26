/**
 * tests/helpers/fixtures.mjs —— DOM 测试夹具：真实默认设置 + store 播种/复位
 *
 * 为什么不手写一份 settings 假对象：
 * 渲染设置页需要完整的 `Settings`（11 个分组各自读自己的字段）。手抄一份会**立刻分叉**——
 * 生产加了新字段，测试里那份没有，于是设置页在测试里少渲染一块，断言却仍然绿。
 * 所以这里直接从主进程拿 `DEFAULT_SETTINGS`（electron 已由 dom.mjs 换成替身），
 * 保证「测试里的默认设置」永远等于「老师第一次打开软件看到的默认设置」。
 *
 * 依赖前置：调用本文件任何导出前，dom.mjs 的编译钩子必须已装好
 * （loadFixtureSettings 内部会自己装，单独用也没问题）。
 */

import { loadModule, installCompilerHooks } from './dom.mjs';

/** DEFAULT_SETTINGS 缓存（模块级，一个测试文件内只取一次） */
let cachedSettings = null;

/**
 * 取生产代码里的全量默认设置（深拷贝，测试改了也不污染其它用例）。
 *
 * @returns {object} 可直接塞进 useSettingsStore.setState({ settings }) 的对象
 */
export function loadFixtureSettings() {
  if (cachedSettings === null) {
    installCompilerHooks();
    const store = loadModule('src/main/store.ts');
    if (!store || typeof store.DEFAULT_SETTINGS !== 'object' || store.DEFAULT_SETTINGS === null) {
      throw new Error('[fixtures.mjs] src/main/store.ts 没有导出 DEFAULT_SETTINGS');
    }
    cachedSettings = store.DEFAULT_SETTINGS;
  }
  return structuredClone(cachedSettings);
}

/**
 * 在默认设置上打补丁，得到本次用例需要的设置。
 *
 * @param {object} [patch] 浅合并的顶层补丁；嵌套分组请自行展开（如 { classisland: {...} }）
 * @returns {object}
 */
export function makeSettings(patch = {}) {
  return { ...loadFixtureSettings(), ...patch };
}

/* ============================================================ */
/* store 播种 / 复位                                             */
/* ============================================================ */

/**
 * 会话 store 的「干净初态」。
 * 只列 DOM 断言会读到的字段；其余字段（各类 action）保持 store 里原样。
 */
const SESSION_CLEAN = {
  list: [],
  activeId: null,
  messages: [],
  streamingId: null,
  input: '',
  quote: null,
  attachments: [],
  error: null,
  errorNeedsConfig: false,
  sendToken: 0,
  mood: 'idle',
  materialPackage: [],
  unansweredCount: 0,
  readLater: [],
};

/**
 * 把会话 store 复位成干净初态（每个用例前调用，避免上一个用例的 error / messages 漏过来）。
 *
 * @param {object} [patch] 本次用例要预设的字段，如 { messages: [...] }
 * @returns {any} useSessionStore 本身
 */
export function seedSessionStore(patch = {}) {
  const { useSessionStore } = loadModule('src/renderer/stores/session-store.ts');
  useSessionStore.setState({ ...structuredClone(SESSION_CLEAN), ...patch });
  return useSessionStore;
}

/**
 * 播种设置 store。
 *
 * @param {object} [patch] 设置补丁（走 makeSettings 合并默认值）
 * @returns {any} useSettingsStore 本身
 */
export function seedSettingsStore(patch = {}) {
  const { useSettingsStore } = loadModule('src/renderer/stores/settings-store.ts');
  useSettingsStore.setState({ settings: makeSettings(patch) });
  return useSettingsStore;
}

/**
 * 播种 UI store（历史抽屉 / 浮层面板互斥状态）。
 *
 * @param {object} [patch]
 * @returns {any} useUiStore 本身
 */
export function seedUiStore(patch = {}) {
  const { useUiStore } = loadModule('src/renderer/stores/ui-store.ts');
  useUiStore.setState({
    historyOpen: false,
    onboardingOpen: false,
    speakingMessageId: null,
    activePanel: 'none',
    ...patch,
  });
  return useUiStore;
}

/**
 * 一次把所有渲染层 store 复位（渲染整窗组件前最省事的调法）。
 *
 * @param {object} [options] { session, settings, ui } 三份补丁
 */
export function seedStores(options = {}) {
  seedSettingsStore(options.settings ?? {});
  seedSessionStore(options.session ?? {});
  seedUiStore(options.ui ?? {});
}

/**
 * 造一条助手/用户消息（LiveWindow 的「非空会话」对照用例需要）。
 *
 * @param {object} [patch]
 * @returns {object}
 */
export function makeMessage(patch = {}) {
  return {
    id: 'm1',
    role: 'user',
    content: '这道题怎么讲？',
    createdAt: 1_700_000_000_000,
    ...patch,
  };
}

/**
 * 造一条会话摘要（侧边栏列表用）。
 *
 * @param {object} [patch]
 * @returns {object}
 */
export function makeSessionSummary(patch = {}) {
  return {
    id: 's1',
    title: '一次会话',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    messageCount: 1,
    pinned: false,
    ...patch,
  };
}
