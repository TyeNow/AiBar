/**
 * tests/helpers/dom.mjs —— 真实 DOM 渲染测试基建（jsdom + React 真实渲染）
 *
 * 为什么需要它：
 * 现有 337 条测试全是「纯函数单测」（logic.ts 抽出来的函数），断言的是数据，
 * 不是**渲染出来的 DOM**。于是一类真缺陷从测试里漏过去了：类名改了、按钮没了、
 * 文案换了、disabled 丢了、条件渲染反了——纯函数测试一条都发现不了。
 * 这里补上「真渲染 → 真 DOM → 查类名/文案/属性」这一层。
 *
 * 设计取舍（重要，写在这里免得后人重复踩坑）：
 * ① 不跑 Vite 构建产物。`dist/renderer` 只有打包后的单文件 JS，里面的组件名与
 *    类名被压缩、也没有独立可 require 的模块边界，断言起来只能靠字符串匹配，
 *    等于又退回「字符串测试」。故改为**直接渲染源码组件**：sucrase 现场把
 *    .ts/.tsx 转成 CJS（纯 JS，无原生依赖），拿到的是**真实组件函数**，
 *    再用 React 官方渲染器渲染——测的正是生产代码本身，不是它的副本。
 * ② 两种渲染模式，各有用途：
 *    - renderStatic()：react-dom/server.renderToStaticMarkup，只跑 render 不跑 effect。
 *      快、确定性高，适合断言「结构 / 文案 / 属性」（例如错误条在不在、按钮 disabled 不）。
 *    - mount()：react-dom/client 真挂载进 jsdom，effect 会跑、事件会绑，
 *      适合断言「点击真的调了 IPC」「倒计时到点后按钮真的解禁」。
 * ③ 不伪造组件。所有断言对象都是组件真实渲染结果；`window.aibar` 是唯一 stub
 *    （渲染层 IPC 桥，测试环境里不存在），且它是**记录型 stub**——既能兜住
 *    effect 里的订阅调用，也能反过来断言「点了按钮到底发了什么 IPC」。
 *
 * 用法：
 *   import { setupDom, loadModule, render, mount } from './helpers/dom.mjs';
 *   setupDom();                                  // 每个测试文件开头一次（同步）
 *   const h = render('src/renderer/components/LessonConsent.tsx', { payload: null, onDecide() {} });
 *   h.exists('.lesson-consent')                  // → false
 */

import Module from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/** 本文件的 require（走 Node 解析，能读到项目根 node_modules） */
const nodeRequire = createRequire(import.meta.url);

/* ============================================================ */
/* 〇、zstd 兼容垫片（Node 22 → jsdom 30 / undici 7 的必需补丁）   */
/* ============================================================ */
/*
 * 为什么需要它：
 * jsdom 30 内置的 undici 7.30 在**模块加载阶段**就会执行：
 *     createZstdDecompress.bind(null, { params: { ... } })
 * 而 `zlib.createZstdDecompress` 是 Node 23.8+ 才提供的 API。
 * 在 Node 22 下它恒为 undefined，于是 `require('jsdom')` 直接抛：
 *     TypeError: Cannot read properties of undefined (reading 'bind')
 * 结果所有 DOM 测试（以及间接依赖 jsdom 的用例）在「加载期」就整片崩溃，
 * 一条业务断言都跑不到。
 *
 * 处理原则：这是「测试基建补环境」，不是改业务行为。
 * DOM 测试不会真的去解压一个 zstd 响应，所以这里只需保证 `.bind` 可用；
 * 万一真被调用，给出明确报错（而不是静默返回坏数据）。
 * Node ≥ 23.8 自带 zstd，本垫片会自动跳过。
 */
{
  const zlib = nodeRequire('node:zlib');
  if (typeof zlib.createZstdDecompress !== 'function') {
    zlib.createZstdDecompress = function createZstdDecompress() {
      throw new Error(
        `zstd 解压需要 Node ≥ 23.8（当前 ${process.version}）；DOM 测试不应触发 zstd 解码`,
      );
    };
  }
}

/** 项目根目录（tests/helpers/dom.mjs → ../..） */
export const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);

/** 源码根目录 */
export const SRC_ROOT = path.join(PROJECT_ROOT, 'src');

/* ============================================================ */
/* 一、编译钩子：.ts/.tsx → CJS，.css/资源 → 空模块              */
/* ============================================================ */

/** 已经装过钩子就不再重复包装（多次 import 本模块 / 多次 setupDom 都安全） */
let hooksInstalled = false;

/** 记录每个文件被编译了几次，便于排查「模块缓存没命中」类问题 */
const compileStats = new Map();

/**
 * 把 TS/TSX 源码转成可在当前 Node 里 require 的 CJS。
 *
 * 用 sucrase 而不是 tsc / esbuild：
 * - tsc 只能整项目编译到 outDir，改不了「按需 require 组件」这个用法；
 * - esbuild 需要额外装二进制包（本轮明确不加原生/二进制新依赖）；
 * - sucrase 是纯 JS，项目里已有（vite 8 链路带入），支持 TS + 自动 JSX 运行时。
 *
 * @param module Node 的 Module 实例（提供 _compile）
 * @param filename 绝对路径
 */
function compileTs(module, filename) {
  const { transform } = nodeRequire('sucrase');
  const source = fs.readFileSync(filename, 'utf8');
  const { code } = transform(source, {
    transforms: ['typescript', 'jsx', 'imports'],
    // 与 tsconfig 的 "jsx": "react-jsx" 对齐：组件文件不 import React 也能渲染
    jsxRuntime: 'automatic',
    production: true,
    filePath: filename,
  });
  compileStats.set(filename, (compileStats.get(filename) ?? 0) + 1);
  module._compile(code, filename);
}

/**
 * 样式与静态资源一律返回空对象。
 * 渲染层组件会 `import './X.css'`——Node 里没有 CSS 加载器，
 * 而这些断言只关心 DOM 结构与文案，不关心样式值（样式值另有 tokens 测试覆盖）。
 */
function compileAsset(module) {
  module.exports = {};
}

/**
 * electron 主进程模块的替身。
 * 只有 `tests/helpers/fixtures.mjs` 为了拿 DEFAULT_SETTINGS 才会 require
 * src/main/store.ts；把它拉进来能保证设置夹具**永远与生产默认值同源**，
 * 不会出现「测试里那份 settings 早就跟真实默认值分叉」的假绿。
 */
const ELECTRON_STUB = {
  app: {
    getPath: () => os.tmpdir(),
    getVersion: () => '0.0.0-test',
    getAppPath: () => PROJECT_ROOT,
    isPackaged: false,
    on: () => undefined,
    once: () => undefined,
    whenReady: () => Promise.resolve(),
    quit: () => undefined,
  },
  dialog: {
    showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: async () => ({ response: 0 }),
  },
  shell: { openPath: async () => '', openExternal: async () => undefined },
  ipcMain: { handle: () => undefined, on: () => undefined, removeHandler: () => undefined },
  ipcRenderer: {
    invoke: async () => undefined,
    send: () => undefined,
    on: () => undefined,
    off: () => undefined,
  },
  BrowserWindow: class BrowserWindowStub {},
  nativeTheme: { shouldUseDarkColors: false, on: () => undefined },
};

/** 装好编译钩子（幂等） */
export function installCompilerHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;

  Module._extensions['.ts'] = compileTs;
  Module._extensions['.tsx'] = compileTs;
  for (const ext of ['.css', '.scss', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff', '.woff2']) {
    Module._extensions[ext] = compileAsset;
  }

  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return ELECTRON_STUB;
    return originalLoad.call(this, request, parent, isMain);
  };
}

/* ============================================================ */
/* 二、jsdom 全局环境                                            */
/* ============================================================ */

/** 当前激活的 jsdom 实例（多次 setupDom 会替换） */
let activeDom = null;

/** 是否需要重新创建 jsdom 的标记（cleanup 后置位） */
let domDirty = true;

/**
 * 把 window 上的一批构造器/单例挂到 globalThis。
 * React DOM 与组件代码会直接引用裸 `document` / `navigator` / `localStorage`，
 * 只设 globalThis.window 是不够的。
 */
const GLOBAL_FROM_WINDOW = [
  'document',
  'navigator',
  'location',
  'history',
  'localStorage',
  'sessionStorage',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLButtonElement',
  'HTMLDivElement',
  'SVGElement',
  'Element',
  'Node',
  'NodeList',
  'DocumentFragment',
  'Event',
  'CustomEvent',
  'MouseEvent',
  'KeyboardEvent',
  'PointerEvent',
  'InputEvent',
  'FocusEvent',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'DOMParser',
  'MutationObserver',
  'XMLSerializer',
];

/**
 * 补齐 jsdom 没有实现、但生产代码真的会调的浏览器 API。
 *
 * 这不是「为了测试而改行为」，而是**补环境**：jsdom 明确不实现布局与滚动
 * （scrollIntoView / scrollTo）、不实现 ResizeObserver / IntersectionObserver、
 * 也不实现指针捕获。组件在这些 API 上只会「发一个请求」，没有可断言的返回值，
 * 所以给最小空实现即可；缺了它们会让 effect 直接抛错（例子：MessageList 的自动滚底，
 * `bottomRef.current?.scrollIntoView(...)` 在 jsdom 里是 undefined.call → TypeError）。
 *
 * @param {Window} window jsdom 的 window
 */
function installMissingBrowserApis(window) {
  const noop = () => undefined;

  if (typeof window.Element.prototype.scrollIntoView !== 'function') {
    window.Element.prototype.scrollIntoView = noop;
  }
  if (typeof window.Element.prototype.scrollTo !== 'function') {
    window.Element.prototype.scrollTo = noop;
  }
  if (typeof window.scrollTo !== 'function') window.scrollTo = noop;
  if (typeof window.scrollBy !== 'function') window.scrollBy = noop;

  // 指针捕获：LiveWindow 的缩放热区会调，jsdom 无实现
  if (typeof window.Element.prototype.setPointerCapture !== 'function') {
    window.Element.prototype.setPointerCapture = noop;
  }
  if (typeof window.Element.prototype.releasePointerCapture !== 'function') {
    window.Element.prototype.releasePointerCapture = noop;
  }
  if (typeof window.Element.prototype.hasPointerCapture !== 'function') {
    window.Element.prototype.hasPointerCapture = () => false;
  }

  // 尺寸观察：面板/列表用它在尺寸变化时重算，测试里不需要触发回调
  if (typeof window.ResizeObserver !== 'function') {
    window.ResizeObserver = class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof window.IntersectionObserver !== 'function') {
    window.IntersectionObserver = class IntersectionObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
  }
}

/**
 * 建一个 jsdom 环境并挂成全局。
 *
 * @param {object} [options]
 * @param {string} [options.url] 初始 URL（设置窗深链靠 ?group=xxx，故可指定）
 * @param {string} [options.html] 初始 HTML
 * @returns {{window: Window, document: Document, dom: object, cleanup: () => void}}
 */
export function setupDom(options = {}) {
  installCompilerHooks();

  const url = options.url ?? 'http://localhost/';
  const html =
    options.html ??
    '<!doctype html><html><head><meta charset="utf-8" /></head><body><div id="root"></div></body></html>';

  const { JSDOM } = nodeRequire('jsdom');
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  const { window } = dom;

  // jsdom 不实现 matchMedia（settings-store 的「跟随系统」会读它），补一个恒浅色的最小实现
  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = (query) => ({
      matches: false,
      media: String(query),
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    });
  }

  // jsdom 的 PointerEvent 支持与真实浏览器有差距；组件只用它做拖动热区，给个兜底构造器
  if (typeof window.PointerEvent !== 'function') {
    window.PointerEvent = window.MouseEvent;
  }

  installMissingBrowserApis(window);

  /**
   * 把 window 上的值挂到 globalThis。
   * 必须用 defineProperty：Node 22 自带只读 getter 的 `navigator`，
   * 直接赋值会抛 "Cannot set property navigator of #<Object> which has only a getter"。
   */
  const defineGlobal = (key, value) => {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      enumerable: false,
      value,
    });
  };

  defineGlobal('window', window);
  defineGlobal('document', window.document);
  for (const key of GLOBAL_FROM_WINDOW) {
    if (window[key] !== undefined) defineGlobal(key, window[key]);
  }
  // PointerEvent 兜底赋值（GLOBAL_FROM_WINDOW 里已包含，但可能仍是 undefined）
  globalThis.PointerEvent = window.PointerEvent;

  // React 18 的 act 需要这个标记才不打印「not wrapped in act」警告
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // 组件里可能读 innerWidth/innerHeight 决定布局；jsdom 默认 1024×768 太大，按实况窗默认尺寸给
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 420 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 640 });

  activeDom = { dom, window, document: window.document, url };
  domDirty = false;

  return {
    window,
    document: window.document,
    dom,
    cleanup: () => {
      window.close();
      activeDom = null;
      domDirty = true;
    },
  };
}

/**
 * 确保有活着的 DOM 环境（测试文件忘了 setupDom 也能跑，不会静默出假绿）。
 * @returns {{window: Window, document: Document}}
 */
function ensureDom() {
  if (domDirty || activeDom === null) setupDom();
  return activeDom;
}

/** 拿当前 jsdom 的 window（未初始化则自动建） */
export function currentWindow() {
  return ensureDom().window;
}

/** 拿当前 jsdom 的 document（未初始化则自动建） */
export function currentDocument() {
  return ensureDom().document;
}

/* ============================================================ */
/* 三、window.aibar 替身（记录型）                                */
/* ============================================================ */

/**
 * 订阅类方法的命名：这些返回退订函数而不是 Promise。
 * 除了 `onXxx` 之外还要覆盖 `window.on(channel, cb)` 与 `settings.onChange(cb)`——
 * 三个都是「订阅即返回 off」的语义，漏掉任何一个都会让 effect 的清理函数拿到 Promise，
 * 卸载时抛 "off is not a function"。
 */
const isSubscribeMethod = (prop) => prop === 'on' || prop === 'onChange' || /^on[A-Z]/.test(prop);

/** 记录型 stub 只要这几个命名空间即可覆盖渲染层全部调用点（对齐 src/preload/preload.ts） */
const AIBAR_NAMESPACES = [
  'settings',
  'sessions',
  'messages',
  'attachments',
  'capture',
  'app',
  'ai',
  'classisland',
  'detection',
  'activeMode',
  'voice',
  'schedule',
  'board',
  'backup',
  // V1.10 本节课许可协议（与 src/preload/preload.ts 的 ai consent 命名空间对齐）
  'consent',
  'window',
];

/**
 * 造一个 `window.aibar` 替身。
 *
 * 行为约定（尽量贴近真实 preload）：
 * - `onXxx(cb)` 返回退订函数，不返回 Promise（组件会在 effect 里 `return off`）；
 * - 其它方法一律 async 函数，返回 Promise.resolve(undefined)；
 * - 每次调用都记进 `calls`，测试可断言「点了按钮到底发了什么 IPC」；
 * - 未知命名空间/未知方法也能被访问（返回同样的 async 函数），
 *   这样一个新 IPC 接线不会让整份 DOM 测试基建崩掉。
 *
 * @param {object} [overrides] 按命名空间覆盖实现，例如 { settings: { get: async () => SETTINGS } }
 * @returns {object} stub 本体，带 calls / reset / find 三个调试用属性
 */
export function createAibarStub(overrides = {}) {
  /** @type {Array<{path: string, args: unknown[]}>} */
  const calls = [];

  const record = (callPath, args) => {
    calls.push({ path: callPath, args });
  };

  const makeNamespace = (name) =>
    new Proxy(Object.create(null), {
      get(_target, prop) {
        if (typeof prop !== 'string') return undefined;
        // thenable 陷阱：任何 `await window.aibar.x` 若命中 then 会变成死循环
        if (prop === 'then' || prop === 'constructor' || prop === 'toString') return undefined;

        const override = overrides[name];
        if (override && typeof override[prop] !== 'undefined') return override[prop];

        const callPath = `${name}.${prop}`;
        if (isSubscribeMethod(prop)) {
          return (cb) => {
            record(callPath, [typeof cb]);
            // 订阅即返回退订函数，语义与 preload 的 subscribe() 一致
            return () => record(`${callPath}.off`, []);
          };
        }
        return (...args) => {
          record(callPath, args);
          return Promise.resolve(undefined);
        };
      },
    });

  const stub = {
    /** 窗口角色：实况窗断言用，默认按实况窗给 */
    role: 'window',
    /** 记录到的全部调用（按发生顺序） */
    get calls() {
      return calls.slice();
    },
    /** 清空调用记录 */
    reset() {
      calls.length = 0;
    },
    /**
     * 按 `命名空间.方法` 查调用记录
     * @param {string} callPath 例如 'window.command'
     * @returns {Array<{path: string, args: unknown[]}>}
     */
    find(callPath) {
      return calls.filter((c) => c.path === callPath);
    },
  };

  for (const name of AIBAR_NAMESPACES) {
    stub[name] = makeNamespace(name);
  }

  // role 等标量覆盖（overrides 里非对象直接透传）
  if (typeof overrides.role === 'string') stub.role = overrides.role;

  return stub;
}

/**
 * 给当前 window 装上 aibar 替身，并返回它。
 * @param {object} [overrides]
 */
export function installAibarStub(overrides = {}) {
  const { window } = ensureDom();
  const stub = createAibarStub(overrides);
  window.aibar = stub;
  globalThis.aibar = stub;
  return stub;
}

/* ============================================================ */
/* 四、模块加载                                                  */
/* ============================================================ */

/**
 * require 一个项目内源码模块（.ts/.tsx 会被现场编译）。
 *
 * @param {string} relPath 相对项目根的路径，如 'src/renderer/components/Composer.tsx'
 * @returns {any} 模块导出
 */
export function loadModule(relPath) {
  installCompilerHooks();
  const abs = path.isAbsolute(relPath) ? relPath : path.join(PROJECT_ROOT, relPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`[dom.mjs] 模块不存在：${abs}`);
  }
  return nodeRequire(abs);
}

/**
 * 从模块导出里挑出要渲染的组件函数。
 *
 * 规则：显式指定优先 → 文件名同名导出 → 唯一的「首字母大写的函数」导出。
 * 挑不出来就抛错（宁可红灯，也不要静默渲染一个错误的组件）。
 *
 * @param {any} mod 模块导出
 * @param {string} exportName 显式指定的导出名
 * @param {string} filePath 模块路径（用于文件名同名匹配与报错信息）
 * @returns {Function} React 组件
 */
function resolveComponent(mod, exportName, filePath) {
  if (exportName) {
    const picked = mod[exportName];
    if (typeof picked !== 'function') {
      throw new Error(`[dom.mjs] ${filePath} 没有导出名为 ${exportName} 的组件`);
    }
    return picked;
  }

  const basename = path.basename(filePath).replace(/\.(tsx|ts|jsx|js)$/, '');
  if (typeof mod[basename] === 'function') return mod[basename];
  if (typeof mod.default === 'function') return mod.default;

  const candidates = Object.keys(mod).filter(
    (key) => /^[A-Z]/.test(key) && typeof mod[key] === 'function',
  );
  if (candidates.length === 1) return mod[candidates[0]];

  throw new Error(
    `[dom.mjs] 无法从 ${filePath} 唯一确定组件，可选：${candidates.join(', ') || '（无）'}；` +
      `请用第三个参数 { export: '组件名' } 指定`,
  );
}

/* ============================================================ */
/* 五、渲染句柄                                                  */
/* ============================================================ */

/**
 * 造一个查询句柄，把「常用断言动作」收成方法，测试文件里就不必重复写 querySelector 三件套。
 *
 * 句柄字段：
 * - document / window：本次渲染的文档与窗口（静态渲染是独立 jsdom 实例）
 * - html：容器 innerHTML
 * - text：容器 textContent（已做空白收敛，断言文案时不必关心换行缩进）
 * - query / queryAll：CSS 选择器
 * - exists / count：在不在 / 有几个
 * - textOf：某选择器的文字
 * - attrOf：某选择器的属性值
 * - click：点某个元素（仅 mount 模式可用）
 * - unmount：卸载（仅 mount 模式可用）
 *
 * @param {object} params
 * @returns {object}
 */
function makeHandle(params) {
  const { document: doc, window: win, container, html, unmount, click, act } = params;
  const requireElement = (selector) => {
    const el = container.querySelector(selector);
    if (!el) throw new Error(`[dom.mjs] 找不到元素：${selector}`);
    return el;
  };

  return {
    document: doc,
    window: win,
    container,
    html,
    get text() {
      return normalizeText(container.textContent ?? '');
    },
    query: (selector) => container.querySelector(selector),
    queryAll: (selector) => Array.from(container.querySelectorAll(selector)),
    exists: (selector) => container.querySelector(selector) !== null,
    count: (selector) => container.querySelectorAll(selector).length,
    textOf(selector) {
      return normalizeText(requireElement(selector).textContent ?? '');
    },
    /** 取某选择器（默认第一个）的属性值；不存在返回 null */
    attrOf(selector, attr) {
      const el = container.querySelector(selector);
      return el ? el.getAttribute(attr) : null;
    },
    /** 选择器命中的元素里，文字完全等于 expected 的那个（找不到返回 null） */
    findByText(selector, expected) {
      const target = normalizeText(String(expected));
      return (
        Array.from(container.querySelectorAll(selector)).find(
          (el) => normalizeText(el.textContent ?? '') === target,
        ) ?? null
      );
    },
    async click(target) {
      if (!click) {
        throw new Error(
          '[dom.mjs] renderStatic() 的句柄不支持 click()——静态渲染没有事件绑定，' +
            '要测点击请改用 mount()',
        );
      }
      const el = typeof target === 'string' ? requireElement(target) : target;
      if (!el) throw new Error('[dom.mjs] click() 需要一个元素或选择器');
      await click(el);
    },
    /**
     * 往受控输入框里「打字」（会真的触发 React 的 onChange）。
     *
     * 关键点：不能只写 `el.value = text`——React 18 在 DOM 节点上装了 value 的
     * 追踪 setter，直接赋值会让 React 认为「值没变」，onChange 不触发。
     * 必须绕过追踪，用原型上的原生 setter 写入，再派发一个会冒泡的 input 事件。
     *
     * @param {string|Element} target 选择器或元素
     * @param {string} text 要输入的内容
     */
    async type(target, text) {
      if (!act) {
        throw new Error('[dom.mjs] type() 需要 mount() 句柄（静态渲染没有事件绑定）');
      }
      const el = typeof target === 'string' ? requireElement(target) : target;
      if (!el) throw new Error('[dom.mjs] type() 需要一个元素或选择器');
      await act(async () => {
        const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
        if (descriptor && typeof descriptor.set === 'function') {
          descriptor.set.call(el, String(text));
        } else {
          el.value = String(text);
        }
        el.dispatchEvent(new win.Event('input', { bubbles: true }));
      });
    },
    async unmount() {
      if (!unmount) return;
      await unmount();
    },
    act: act ?? (async (fn) => (fn ? fn() : undefined)),
    /**
     * 在 act 里轮询等待条件成立。
     * 为什么不用外面的裸 waitFor：真实 interval 触发的 setState 必须被 act 包住，
     * 否则 React 会打印「update not wrapped in act」警告，且断言可能读到未提交的旧树。
     *
     * @param {() => boolean} predicate 条件
     * @param {object} [options] { timeout, interval, label }
     */
    async waitFor(predicate, options = {}) {
      if (!act) {
        throw new Error('[dom.mjs] waitFor 需要 mount() 句柄（静态渲染没有异步更新）');
      }
      const timeout = options.timeout ?? 3000;
      const interval = options.interval ?? 20;
      const startedAt = Date.now();
      for (;;) {
        let ready = false;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, interval));
          ready = predicate() === true;
        });
        if (ready) return;
        if (Date.now() - startedAt > timeout) {
          throw new Error(
            `[dom.mjs] handle.waitFor 超时（${timeout}ms）${options.label ? `：${options.label}` : ''}`,
          );
        }
      }
    },
    /** 卸载并清空容器，测试收尾调用 */
    async destroy() {
      await this.unmount();
      container.innerHTML = '';
    },
  };
}

/**
 * 文案收敛：把连续空白（含换行）压成单个空格并去首尾。
 * React 静态渲染会把多行 JSX 之间的空白保留成换行，肉眼断言会很难写。
 *
 * @param {string} raw
 * @returns {string}
 */
export function normalizeText(raw) {
  return String(raw).replace(/\s+/g, ' ').trim();
}

/**
 * 静态渲染（react-dom/server）：只跑 render，不跑 effect。
 *
 * 适用：结构 / 文案 / 属性断言。因为 effect 不执行，倒计时、订阅这些副作用天然不干扰断言。
 * 不适用：点击、定时器推进（用 mount）。
 *
 * @param {string} componentPath 相对项目根的组件路径
 * @param {object} [props] 组件 props
 * @param {object} [options] { export, url }
 * @returns {object} 查询句柄
 */
export function render(componentPath, props = {}, options = {}) {
  installCompilerHooks();
  const React = nodeRequire('react');
  const { renderToStaticMarkup } = nodeRequire('react-dom/server');

  const mod = loadModule(componentPath);
  const Component = resolveComponent(mod, options.export, componentPath);
  const markup = renderToStaticMarkup(React.createElement(Component, props));

  const { JSDOM } = nodeRequire('jsdom');
  const dom = new JSDOM(
    `<!doctype html><html><head><meta charset="utf-8" /></head><body><div id="root">${markup}</div></body></html>`,
    { url: options.url ?? 'http://localhost/' },
  );
  // 静态渲染出来的文档若被组件 effect 间接读取（本模式下不会），也需要 matchMedia 兜底
  if (typeof dom.window.matchMedia !== 'function') {
    dom.window.matchMedia = (query) => ({
      matches: false,
      media: String(query),
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    });
  }
  const container = dom.window.document.getElementById('root');
  const handle = makeHandle({
    document: dom.window.document,
    window: dom.window,
    container,
    html: markup,
  });
  handle.cleanup = () => dom.window.close();
  return handle;
}

/**
 * 真挂载（react-dom/client）到 jsdom：effect 会跑、事件会绑。
 *
 * 适用：点击 → 断言 IPC、倒计时/定时器推进、需要 effect 初始化状态的场景。
 * 注意：每个测试收尾要 await handle.destroy()，否则上一个渲染的 effect（定时器/订阅）会漏到下一个断言里。
 *
 * @param {string} componentPath 相对项目根的组件路径
 * @param {object} [props] 组件 props
 * @param {object} [options] { export }
 * @returns {Promise<object>} 查询句柄（额外带 act）
 */
export async function mount(componentPath, props = {}, options = {}) {
  installCompilerHooks();
  const React = nodeRequire('react');
  const ReactDOMClient = nodeRequire('react-dom/client');

  const { document: doc, window: win } = ensureDom();
  const mod = loadModule(componentPath);
  const Component = resolveComponent(mod, options.export, componentPath);

  const container = doc.createElement('div');
  container.setAttribute('data-test-root', '');
  doc.body.appendChild(container);

  const root = ReactDOMClient.createRoot(container);
  const act = React.act;

  await act(async () => {
    root.render(React.createElement(Component, props));
  });

  const handle = makeHandle({
    document: doc,
    window: win,
    container,
    html: container.innerHTML,
    act,
    click: async (el) => {
      await act(async () => {
        el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
      });
    },
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
    },
  });
  handle.root = root;
  handle.cleanup = () => container.remove();
  return handle;
}

/* ============================================================ */
/* 六、时间推进工具                                              */
/* ============================================================ */

/**
 * 把「当前时间」往前拨 ms（只改 Date.now 的读数，不动真实定时器）。
 *
 * 为什么不用假定时器：组件里的倒计时用的是「墙钟差 + setInterval 250ms」，
 * 换成假 setTimeout 会连带影响 React 调度器，测试反而更难写。
 * 只拨墙钟则能真实走完 effect → interval 回调 → setState → 重渲染这条链路：
 * 真实 interval 每 250ms 醒一次，读到 elapsed ≥ 5s 就会把 remaining 归零。
 *
 * @param {number} ms 向前拨动的毫秒数
 * @returns {() => void} 恢复函数
 */
export function shiftClock(ms) {
  const realNow = Date.now;
  const offset = ms;
  Date.now = () => realNow() + offset;
  return () => {
    Date.now = realNow;
  };
}

/**
 * 轮询等待条件成立（用于「真实 interval 推进后按钮解禁」这类异步断言）。
 *
 * @param {() => boolean} predicate 条件
 * @param {object} [options] { timeout = 3000, interval = 20, label }
 * @returns {Promise<void>} 成立即返回；超时抛错（带 label 便于定位）
 */
export async function waitFor(predicate, options = {}) {
  const timeout = options.timeout ?? 3000;
  const interval = options.interval ?? 20;
  const startedAt = Date.now();
  while (Date.now() - startedAt <= timeout) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`[dom.mjs] waitFor 超时（${timeout}ms）${options.label ? `：${options.label}` : ''}`);
}

/* ============================================================ */
/* 七、导出统计（排查用）                                        */
/* ============================================================ */

/** 取编译次数表（某个文件被编译多次说明模块缓存没命中，值得看一眼） */
export function getCompileStats() {
  return new Map(compileStats);
}
