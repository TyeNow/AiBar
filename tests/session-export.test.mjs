/**
 * 会话导出契约回归测试（V1.8.5）。
 *
 * 修的是什么：
 * IPC.SESSION_EXPORT 一个通道承载了两套调用语义，且 preload 的返回类型断言是错的：
 *   · md 分支走 store.exportSessionMd → 真实返回「落盘路径」（用户取消为 null）
 *   · pdf / docx 分支落盘后**没有 return** → 返回 undefined
 * 于是 preload 把 exportSession 断言成 Promise<void>，md 分支的真实返回值被类型层抹成了
 * undefined —— 调用方永远拿不到「文件存到哪了」。本文件把这条契约钉死。
 *
 * 测法：不 mock 源码，而是直接加载**真实编译产物**：
 *   · dist-electron/main/ipc.js —— 用 Module._load 注入 electron stub，注册全部 handler，
 *     再直接调用 SESSION_EXPORT handler，断言三条分支的返回值（这正是回归的那一行）。
 *     手法与 tests/store-resilience.test.mjs 一致（那里演示了怎么注入 electron stub 跑真实产物）。
 *   · dist-electron/main/store.js —— 同一套 stub 下跑真实的 StoreService，
 *     于是 md 分支是真的「弹框 → 写盘 → 返回路径」，不是假返回值。
 *   · dist-electron/preload/preload.js —— 同样注入 stub，捕获 contextBridge 暴露的 api，
 *     断言 preload 侧的类型契约与 handler 实际返回一致。
 *
 * 运行：npm run build 后执行  node --test "tests/*.test.mjs"
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const mainDist = path.join(here, '..', 'dist-electron', 'main');
const preloadDist = path.join(here, '..', 'dist-electron', 'preload');

// ============ electron stub ============

/** 弹窗「保存对话框」的下一份返回值：undefined = 用户取消 */
let nextSaveFilePath;
/** showSaveDialog 被调用时记录入参 */
const saveDialogCalls = [];
/** preload 侧捕获到的 ipcRenderer.invoke 调用记录 */
const invokeCalls = [];
/** 主进程侧捕获到的 handler（channel → fn） */
const handlers = new Map();
/** preload 暴露到 window 的 api 表（key → api） */
const exposedApis = new Map();
/** 真实 StoreService 需要的 userData 目录（每个用例一份，避免互相污染） */
let userDataDir = '';

/** 隐藏窗口的最小替身：printToPDF 返回固定字节即可，本测试只关心返回路径，不校验 PDF 内容 */
class FakeBrowserWindow {
  constructor() {
    this.webContents = { printToPDF: async () => Buffer.from('%PDF-1.4 fake') };
  }

  async loadFile() {}

  destroy() {}
}

const electronStub = {
  app: {
    getPath: (name) => (name === 'userData' ? userDataDir : os.tmpdir()),
    getVersion: () => '1.8.5',
  },
  dialog: {
    showSaveDialog: async (opts) => {
      saveDialogCalls.push(opts);
      return { canceled: nextSaveFilePath === undefined, filePath: nextSaveFilePath };
    },
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
  ipcMain: {
    handle: (channel, fn) => handlers.set(channel, fn),
  },
  ipcRenderer: {
    invoke: async (...args) => {
      invokeCalls.push(args);
      return 'stub-result';
    },
    on: () => {},
    off: () => {},
  },
  contextBridge: {
    exposeInMainWorld: (key, api) => {
      exposedApis.set(key, api);
    },
  },
  BrowserWindow: FakeBrowserWindow,
  Menu: { buildFromTemplate: () => ({ popup() {} }) },
  net: {},
  screen: { getPrimaryDisplay: () => ({ id: 1 }) },
  shell: {},
  powerMonitor: { on: () => {} },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

// ============ 加载真实编译产物 ============

const { registerIpc } = require(path.join(mainDist, 'ipc.js'));
const { StoreService } = require(path.join(mainDist, 'store.js'));

/**
 * 造一个**真实的** StoreService（含真实会话与消息）。
 * md 分支走 store.exportSessionMd —— 它自己会弹保存框、写盘、返回落盘路径，
 * 所以必须用真 store 才能测到真实行为（而不是一个假返回值）。
 */
async function makeRealStore() {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-export-store-'));
  const store = new StoreService();
  await store.init();
  const session = store.createSession('一元二次方程');
  store.appendMessage(session.id, { role: 'user', content: '讲讲配方法' });
  store.appendMessage(session.id, { role: 'assistant', content: '十字相乘法：先因式分解再配方…' });
  return { store, sessionId: session.id };
}

/** 用指定 store 注册一次 handler，并取出 SESSION_EXPORT 那一个 */
function buildExportHandler(store) {
  handlers.clear();
  registerIpc({
    store,
    windows: {},
    screenshot: {},
    ai: {},
    detector: {},
    // V1.10：registerIpc 在注册期就会挂「本节课许可协议」的两条接线（classisland 状态订阅 +
    // 主动模式的许可读值器），所以这两个替身必须提供被调到的那一个方法。
    // 刻意**不**在 registerIpc 里加 `typeof x === 'function'` 的容错：那样一来真正的接线
    // 被改坏（方法改名/漏注入）时会静默失效，而这个测试存在的意义正是「接线断了要红」。
    classisland: {
      on: () => () => undefined,
      getStatus: () => ({ presence: false, phase: 'disconnected', subject: null }),
    },
    activeMode: { setLessonConsentReader: () => undefined, refresh: () => undefined },
  });
  const handler = handlers.get('aibar:session:export');
  assert.ok(handler, '应能捕获到 SESSION_EXPORT handler');
  return handler;
}

/** 取一个不存在的绝对路径，断言它确实没被写出来 */
function freshPath(name) {
  return path.join(os.tmpdir(), `aibar-export-test-${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
}

// ============ ① 主进程 handler：三条分支的返回值 ============

describe('SESSION_EXPORT handler · 三条分支统一返回「落盘路径 / null」', () => {
  test('md 分支：返回 store.exportSessionMd 给出的落盘路径，文件真的写出来了', async () => {
    const { store, sessionId } = await makeRealStore();
    const handler = buildExportHandler(store);
    const target = freshPath('md');
    nextSaveFilePath = target;

    const result = await handler({}, sessionId, 'md');
    assert.equal(result, target, 'md 分支必须把落盘路径透出给调用方');
    assert.ok(fs.existsSync(target), '文件应当真的被写出来');
    const content = fs.readFileSync(target, 'utf-8');
    assert.ok(content.includes('# 一元二次方程'), '导出内容应当是会话的 Markdown');
    fs.unlinkSync(target);
  });

  test('pdf 分支：落盘后返回 filePath（修复前这里是 undefined）', async () => {
    const { store, sessionId } = await makeRealStore();
    const handler = buildExportHandler(store);
    const target = freshPath('pdf');
    nextSaveFilePath = target;

    const result = await handler({}, sessionId, 'pdf');
    assert.equal(result, target, 'pdf 分支必须返回落盘路径，而不是 undefined');
    assert.ok(fs.existsSync(target), '文件应当真的被写出来');
    fs.unlinkSync(target);
  });

  test('docx 分支：落盘后返回 filePath（修复前这里是 undefined）', async () => {
    const { store, sessionId } = await makeRealStore();
    const handler = buildExportHandler(store);
    const target = freshPath('docx');
    nextSaveFilePath = target;

    const result = await handler({}, sessionId, 'docx');
    assert.equal(result, target, 'docx 分支必须返回落盘路径，而不是 undefined');
    assert.ok(fs.existsSync(target), '文件应当真的被写出来');
    fs.unlinkSync(target);
  });

  test('用户取消保存对话框：三条分支都返回 null（不是 undefined）', async () => {
    const { store, sessionId } = await makeRealStore();
    const handler = buildExportHandler(store);
    nextSaveFilePath = undefined;

    assert.equal(await handler({}, sessionId, 'md'), null, 'md 取消 → null');
    assert.equal(await handler({}, sessionId, 'pdf'), null, 'pdf 取消 → null');
    assert.equal(await handler({}, sessionId, 'docx'), null, 'docx 取消 → null');
  });

  test('会话不存在：返回 null，不抛错', async () => {
    const { store } = await makeRealStore();
    const handler = buildExportHandler(store);
    nextSaveFilePath = freshPath('missing');

    assert.equal(await handler({}, 'no-such-session', 'md'), null, 'md 会话不存在 → null');
    assert.equal(await handler({}, 'no-such-session', 'pdf'), null, 'pdf 会话不存在 → null');
    assert.equal(await handler({}, 'no-such-session', 'docx'), null, 'docx 会话不存在 → null');
  });

  test('不支持的格式：抛错（格式白名单 md / pdf / docx）', async () => {
    const { store } = await makeRealStore();
    const handler = buildExportHandler(store);
    await assert.rejects(() => handler({}, 's1', 'txt'), /不支持的导出格式/);
  });

  test('未传 format 时默认走 md 分支', async () => {
    const { store, sessionId } = await makeRealStore();
    const handler = buildExportHandler(store);
    const target = freshPath('default');
    nextSaveFilePath = target;

    assert.equal(await handler({}, sessionId), target, '不传 format 时应当走 md 分支');
    fs.unlinkSync(target);
  });
});

// ============ ② preload 契约：类型断言必须与 handler 实际返回一致 ============

describe('preload · exportSession / exportMd 的契约', () => {
  test('preload 暴露的 exportSession / exportMd 存在，且 exportMd 显式传 md', async () => {
    // preload.js 顶层读 location.search，Node 里没有 location → 给一个最小替身
    globalThis.location = { search: '' };
    require(path.join(preloadDist, 'preload.js'));
    const api = exposedApis.get('aibar');
    assert.ok(api, 'preload 应通过 contextBridge 暴露 aibar api');

    invokeCalls.length = 0;
    await api.sessions.exportMd('s1');
    const mdCall = invokeCalls.find((c) => c[0] === 'aibar:session:export');
    assert.ok(mdCall, 'exportMd 应走 SESSION_EXPORT 通道');
    assert.equal(mdCall[1], 's1', '会话 id 要传过去');
    assert.equal(mdCall[2], 'md', "exportMd 必须显式传 'md'，不能依赖 handler 的默认值");

    invokeCalls.length = 0;
    await api.app.exportSession('s1', 'pdf', []);
    const sessionCall = invokeCalls.find((c) => c[0] === 'aibar:session:export');
    assert.ok(sessionCall, 'exportSession 应走 SESSION_EXPORT 通道');
    assert.equal(sessionCall[1], 's1');
    assert.equal(sessionCall[2], 'pdf');
  });

  test('preload 的类型断言与 handler 实际返回一致：都是 string | null', async () => {
    // 断言源码里的类型声明（类型层被擦除，编译产物里看不到，只能查源码）
    const src = fs.readFileSync(path.join(here, '..', 'src', 'preload', 'preload.ts'), 'utf-8');
    const typesSrc = fs.readFileSync(path.join(here, '..', 'src', 'shared', 'types.ts'), 'utf-8');

    assert.ok(
      /exportSession:[^;]*as Promise<string \| null>/s.test(src),
      'preload 的 exportSession 必须断言成 Promise<string | null>',
    );
    assert.ok(
      /exportMd:[^;]*as Promise<string \| null>/s.test(src),
      'preload 的 exportMd 必须断言成 Promise<string | null>',
    );
    assert.ok(
      /exportSession\(id: string, format: SessionExportFormat, cards\?: ExportCard\[\]\): Promise<string \| null>;/.test(
        typesSrc,
      ),
      'AiBarApi.exportSession 的签名必须声明为 Promise<string | null>',
    );
    // 旧签名不得残留
    assert.ok(
      !/exportSession\(id: string, format: SessionExportFormat, cards\?: ExportCard\[\]\): Promise<void>;/.test(
        typesSrc,
      ),
      '旧的 Promise<void> 签名不得残留',
    );
  });
});

// ============ ③ 调用点：错误处理不得变成 unhandled rejection ============

describe('渲染层调用点 · 导出失败必须被接住', () => {
  /** 读一个源码文件里某个函数的片段（从函数名起往后取若干字符） */
  function sliceAround(file, needle, chars = 3000) {
    const src = fs.readFileSync(path.join(here, '..', file), 'utf-8');
    const at = src.indexOf(needle);
    assert.ok(at >= 0, `${file} 里应能找到 ${needle}`);
    return src.slice(at, at + chars);
  }

  test('HistoryDrawer 的导出调用被 try/catch 包住，失败走 toast', () => {
    const seg = sliceAround('src/renderer/components/HistoryDrawer.tsx', 'async function onExport', 2000);
    assert.ok(/try\s*\{/.test(seg), 'onExport 必须有 try/catch');
    assert.ok(/catch\s*\(/.test(seg), 'onExport 必须 catch 住导出失败');
    assert.ok(/app\.toast\(/.test(seg), '失败应通过既有 toast 机制提示');
  });

  test('HistoryDrawer 成功时把落盘路径展示出来', () => {
    const seg = sliceAround('src/renderer/components/HistoryDrawer.tsx', 'async function onExport', 2000);
    assert.ok(
      /const filePath = await window\.aibar\.app\.exportSession/.test(seg),
      '必须接住 exportSession 的返回值（落盘路径）',
    );
    assert.ok(/kind:\s*'success'/.test(seg), '成功时应弹一条 success 提示');
  });

  test('teaching-store 的导出调用被 try/catch 包住，错误写进 store state', () => {
    const seg = sliceAround('src/renderer/teaching/teaching-store.ts', 'async exportCard', 4000);
    assert.ok(/try\s*\{/.test(seg), 'exportCard 必须有 try/catch');
    assert.ok(/catch\s*\(/.test(seg), 'exportCard 必须 catch 住导出失败');
    assert.ok(
      /set\(\{[^}]*exportError/s.test(seg),
      '失败必须写进 store state（exportError），而不是静默吞掉',
    );
  });

  test('CommandPalette 的导出调用保持有 .catch（既有正确写法不得被改坏）', () => {
    const seg = sliceAround('src/renderer/components/CommandPalette.tsx', "exportSession(id, 'md')", 600);
    assert.ok(/\.catch\(/.test(seg), 'CommandPalette 的导出调用必须保留 .catch');
  });
});

// ============ ④ cards 参数：保留，但注释要说清三条分支各自怎么用它 ============

describe('cards 参数 · 保留且注释说清语义', () => {
  test('preload 与 shared/types 都保留了 cards 参数', () => {
    const src = fs.readFileSync(path.join(here, '..', 'src', 'preload', 'preload.ts'), 'utf-8');
    const typesSrc = fs.readFileSync(path.join(here, '..', 'src', 'shared', 'types.ts'), 'utf-8');
    assert.ok(/exportSession: \(id: string, format: SessionExportFormat, cards\?: ExportCard\[\]\)/.test(src));
    assert.ok(
      /exportSession\(id: string, format: SessionExportFormat, cards\?: ExportCard\[\]\)/.test(typesSrc),
      'cards 参数不得被删掉（PDF / DOCX 构建函数要用）',
    );
  });

  test('注释写明「只有 PDF / DOCX 分支渲染讲解卡片分节」', () => {
    const src = fs.readFileSync(path.join(here, '..', 'src', 'preload', 'preload.ts'), 'utf-8');
    const typesSrc = fs.readFileSync(path.join(here, '..', 'src', 'shared', 'types.ts'), 'utf-8');
    for (const text of [src, typesSrc]) {
      assert.ok(
        /PDF \/ DOCX/.test(text) && /讲解卡片/.test(text),
        '注释必须写明只有 PDF / DOCX 分支会真正渲染「讲解卡片」分节',
      );
      assert.ok(
        /lectureCardToMarkdown/.test(text),
        '注释必须写明 MD 分支的卡片结构由 lectureCardToMarkdown 保证',
      );
    }
  });
});
