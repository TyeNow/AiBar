/**
 * 一键导出诊断包（V1.8.5）回归测试。
 *
 * 覆盖这一轮加的东西：
 * ① **报告里绝不出现 API Key 明文**（这是本功能的生命线——诊断包是要发给别人的文件，
 *    只要包里有一处明文 Key，用户的额度就等于送人）；
 * ② 报告内容组装正确：版本/环境/内存/统计/课表/错误日志，一个都不能少；
 * ③ 读不到的数据写 null 而不是 0（null = 读不到，0 = 确实没有，含义完全不同），
 *    且**绝不让采集失败冒泡成导出失败**；
 * ④ 错误日志文件不存在时写「本次运行没有错误记录」，而不是当成异常；
 * ⑤ 内置 zip writer 产出的是**真·标准 zip**（用自带的解析器逐条解压校验）。
 *
 * 说明：
 * - `src/main/diagnostics-report.ts` 与 `src/main/zip.ts` 是纯模块
 *   （不 import electron、不碰 fs、不读时钟），编译产物可在纯 Node 里直接 require；
 * - `src/main/diagnostics.ts` 依赖 app-version.ts / error-log.ts（它们 import electron），
 *   这里用 `Module._load` 注入 electron stub，让**真实编译产物**在纯 Node 里跑——
 *   验证的是真的产物内容，不是重新实现的逻辑（写法参照 tests/store-resilience.test.mjs）。
 *
 * 运行：npm run build 后执行  node --test tests/diagnostics.test.mjs
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');

/** 三处 API Key（打码后必须全都不出现） */
const LANG_KEY = 'sk-LANG-KEY-must-not-leak';
const VISION_KEY = 'sk-VISION-KEY-must-not-leak';
const VOICE_KEY = 'sk-VOICE-KEY-must-not-leak';

/** electron stub：只需要 app.getPath（错误日志位置）与 app.getAppPath（版本号） */
let userDataDir = '';
const electronStub = {
  app: {
    getVersion: () => '1.8.5',
    getPath: () => userDataDir,
    getAppPath: () => repoRoot,
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

const {
  NO_ERROR_LOG_TEXT,
  buildDiagnosticsReport,
  collectSecretValues,
  pickScheduleSnapshot,
  redactDiagnosticsSettings,
  scrubApiKeyFields,
  scrubSecretsDeep,
  scrubSecretsInText,
} = require(path.join(repoRoot, 'dist-electron', 'main', 'diagnostics-report.js'));

const { buildZip, buildZipBuiltin, crc32, detectZipBackend } = require(
  path.join(repoRoot, 'dist-electron', 'main', 'zip.js'),
);

/**
 * 重新加载主进程诊断模块（清掉 require 缓存）。
 *
 * 为什么必须清缓存：`error-log.ts` 把日志路径缓存在模块级变量里
 * （`let logFile = ''`），第一次调用 errorLogPath() 之后就固定了。
 * 不清缓存的话，第二个用例换 userDataDir 也不会生效——错误日志会读到上一次的目录。
 */
function loadDiagnosticsModule() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes(`${path.sep}dist-electron${path.sep}main${path.sep}`)) delete require.cache[key];
  }
  return require(path.join(repoRoot, 'dist-electron', 'main', 'diagnostics.js'));
}

/** 每个用例一个独立的 userData 目录 */
function freshDir() {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-diag-'));
  return userDataDir;
}

/** 造一份带三处 API Key 的 settings（形状贴近真实 Settings） */
function settingsWithKeys(extra = {}) {
  return {
    apiKey: LANG_KEY,
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    temperature: 0.7,
    visionApi: { baseUrl: 'https://example.com/v1', apiKey: VISION_KEY, model: 'qwen-vl' },
    voiceRecognition: { enabled: true, baseUrl: '', apiKey: VOICE_KEY, model: 'whisper' },
    imageGen: { enabled: false, model: '', size: '' },
    ...extra,
  };
}

/** 最小可用的假 store */
function fakeStore(settings, sessions = [], notes = []) {
  return {
    getSettings: () => settings,
    listSessions: () => sessions,
    listNotes: () => notes,
  };
}

// ================================================================
// 纯函数层：脱敏
// ================================================================

describe('诊断包脱敏：报告里绝不出现 API Key 明文', () => {
  test('三处 API Key 都被清成空字符串', () => {
    const out = redactDiagnosticsSettings(settingsWithKeys());
    assert.equal(out.apiKey, '', '语言模型 Key 必须为空字符串');
    assert.equal(out.visionApi.apiKey, '', '视觉模型 Key 必须为空字符串');
    assert.equal(out.voiceRecognition.apiKey, '', '语音识别 Key 必须为空字符串');
  });

  test('脱敏后的报告序列化后不含任何 Key 明文', () => {
    const report = buildDiagnosticsReport({
      appVersion: '1.8.5',
      runtime: {
        electron: '44.0.0',
        node: '22.0.0',
        chrome: '140.0.0',
        platform: 'win32',
        arch: 'x64',
        osRelease: '10.0.19045',
        cpuModel: 'Test CPU',
        cpuCount: 8,
      },
      memory: { rss: 1, heapTotal: 2, heapUsed: 3, external: 4 },
      settings: settingsWithKeys(),
      stats: { sessions: 1, messages: 2, notes: 3 },
      schedule: null,
      errorLog: { path: 'C:/x/aibar-error.log', available: true, content: '正常日志' },
      collectedAt: '2026-10-29T00:00:00.000Z',
    });

    const text = JSON.stringify(report);
    assert.ok(!text.includes(LANG_KEY), '报告里不能出现语言模型 Key 明文');
    assert.ok(!text.includes(VISION_KEY), '报告里不能出现视觉模型 Key 明文');
    assert.ok(!text.includes(VOICE_KEY), '报告里不能出现语音识别 Key 明文');
    assert.equal(report.settings.apiKey, '');
    assert.equal(report.settings.visionApi.apiKey, '');
    assert.equal(report.settings.voiceRecognition.apiKey, '');
  });

  test('Key 藏在提示词/课表课题里也会被兜住（明文全文替换）', () => {
    // 只清空 apiKey 字段是不够的：用户可能把 Key 粘在提示词模板或课表课题里
    const report = buildDiagnosticsReport({
      appVersion: '1.8.5',
      runtime: {
        electron: '44.0.0',
        node: '22.0.0',
        chrome: '140.0.0',
        platform: 'win32',
        arch: 'x64',
        osRelease: '10.0.19045',
        cpuModel: 'Test CPU',
        cpuCount: 8,
      },
      memory: { rss: 1, heapTotal: 2, heapUsed: 3, external: 4 },
      settings: settingsWithKeys({
        customSystemPrompt: `你是助手，我的 Key 是 ${LANG_KEY}，别泄露。`,
        promptTemplates: [{ id: 't1', name: `含Key的模板 ${VOICE_KEY}`, content: '内容' }],
      }),
      stats: { sessions: 0, messages: 0, notes: 0 },
      schedule: {
        enabled: true,
        prepLeadMin: 10,
        lessons: [
          {
            id: 'l1',
            index: 1,
            start: '08:00',
            end: '08:45',
            subject: 'chinese',
            className: '初二(3)班',
            topic: `课题 ${VISION_KEY}`,
            weekday: 1,
          },
        ],
      },
      errorLog: { path: 'C:/x/aibar-error.log', available: true, content: `报错：key=${LANG_KEY}` },
      collectedAt: '2026-10-29T00:00:00.000Z',
    });

    const text = JSON.stringify(report);
    assert.ok(!text.includes(LANG_KEY), '提示词里的 Key 明文必须被替换');
    assert.ok(!text.includes(VISION_KEY), '课表课题里的 Key 明文必须被替换');
    assert.ok(!text.includes(VOICE_KEY), '模板名里的 Key 明文必须被替换');
    assert.ok(text.includes('（已脱敏）'), '应留下可读的脱敏占位标记');
  });

  test('collectSecretValues 能找出任意层级的 apiKey 字段', () => {
    const secrets = collectSecretValues({
      apiKey: LANG_KEY,
      nested: { deeper: { apiKey: VISION_KEY } },
      notAKey: 'keep-me',
      visionApi: { apiKey: VOICE_KEY },
    });
    assert.ok(secrets.includes(LANG_KEY));
    assert.ok(secrets.includes(VISION_KEY));
    assert.ok(secrets.includes(VOICE_KEY));
    assert.ok(!secrets.includes('keep-me'), '非 apiKey 字段不应被当成密钥');
  });

  test('scrubApiKeyFields 不修改入参（store 的运行态设置绝不能被改掉）', () => {
    const input = settingsWithKeys();
    const out = scrubApiKeyFields(input);
    assert.equal(input.apiKey, LANG_KEY, '入参必须原样保留');
    assert.equal(out.apiKey, '');
  });

  test('scrubSecretsInText / scrubSecretsDeep 的边界行为', () => {
    assert.equal(scrubSecretsInText('abc', ['abc']), 'abc', '太短的串不替换（避免误伤）');
    assert.equal(scrubSecretsInText('a-b-c', ['a-b-c']), '（已脱敏）');
    // 密钥含正则元字符时不能被当成正则
    assert.equal(scrubSecretsInText('x sk-a.b*c y', ['sk-a.b*c']), 'x （已脱敏） y');
    const deep = scrubSecretsDeep({ a: [`k=${LANG_KEY}`], b: { c: LANG_KEY } }, [LANG_KEY]);
    assert.ok(!JSON.stringify(deep).includes(LANG_KEY));
  });

  test('pickScheduleSnapshot：没课表返回 null，有课表返回快照', () => {
    assert.equal(pickScheduleSnapshot({ schedule: { enabled: false, lessons: [], prepLeadMin: 10 } }), null);
    assert.equal(pickScheduleSnapshot({}), null);
    assert.equal(pickScheduleSnapshot(null), null);
    const snap = pickScheduleSnapshot({
      schedule: { enabled: true, prepLeadMin: 25, lessons: [{ id: 'l1', index: 1 }] },
    });
    assert.equal(snap.enabled, true);
    assert.equal(snap.prepLeadMin, 25);
    assert.equal(snap.lessons.length, 1);
  });
});

// ================================================================
// 报告内容组装
// ================================================================

describe('诊断报告内容组装', () => {
  const baseInput = () => ({
    appVersion: '1.8.5',
    runtime: {
      electron: '44.0.0',
      node: '22.0.0',
      chrome: '140.0.0',
      platform: 'win32',
      arch: 'x64',
      osRelease: '10.0.19045',
      cpuModel: 'Test CPU',
      cpuCount: 8,
    },
    memory: { rss: 100, heapTotal: 200, heapUsed: 300, external: 400 },
    settings: settingsWithKeys(),
    stats: { sessions: 3, messages: 42, notes: 1 },
    schedule: null,
    errorLog: { path: 'C:/x/aibar-error.log', available: true, content: '日志正文' },
    collectedAt: '2026-10-29T00:00:00.000Z',
  });

  test('版本/运行时/内存/统计/错误日志/采集时间齐全', () => {
    const r = buildDiagnosticsReport(baseInput());
    assert.equal(r.appVersion, '1.8.5');
    assert.equal(r.runtime.electron, '44.0.0');
    assert.equal(r.runtime.node, '22.0.0');
    assert.equal(r.runtime.platform, 'win32');
    assert.equal(r.runtime.arch, 'x64');
    assert.equal(r.runtime.cpuCount, 8);
    assert.equal(r.memory.rss, 100);
    assert.equal(r.stats.sessions, 3);
    assert.equal(r.stats.messages, 42);
    assert.equal(r.stats.notes, 1);
    assert.equal(r.errorLog.content, '日志正文');
    assert.equal(r.errorLog.available, true);
    assert.equal(r.collectedAt, '2026-10-29T00:00:00.000Z');
    assert.equal(r.schedule, null);
  });

  test('统计值可以是 null（读不到 ≠ 0）', () => {
    const r = buildDiagnosticsReport({
      ...baseInput(),
      stats: { sessions: null, messages: null, notes: null },
    });
    assert.equal(r.stats.sessions, null);
    assert.equal(r.stats.messages, null);
    assert.equal(r.stats.notes, null);
  });

  test('settings 缺失或不是对象时不抛错', () => {
    assert.doesNotThrow(() => buildDiagnosticsReport({ ...baseInput(), settings: undefined }));
    assert.doesNotThrow(() => buildDiagnosticsReport({ ...baseInput(), settings: 'not-an-object' }));
    const r = buildDiagnosticsReport({ ...baseInput(), settings: undefined });
    assert.deepEqual(r.settings, {});
  });
});

// ================================================================
// zip writer
// ================================================================

/**
 * 极简 zip 解析器：读中央目录 → 逐条取出并解压。
 *
 * 为什么要自己写解析器：不能假设测试机上装了 `unzip` 命令。
 * 自己解析 = 用**独立实现**校验内置 writer 的输出，格式对不对一目了然。
 */
function readZipEntries(buf) {
  // 从尾部找 EOCD 签名 0x06054b50
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, '应能找到中央目录结束记录（EOCD）');

  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);

  const entries = new Map();
  let p = cdOffset;
  for (let i = 0; i < count; i += 1) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, '中央目录项签名应正确');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf-8', p + 46, p + 46 + nameLen);

    // 跳到本地文件头，用它算出数据起点（本地头的 extra 长度可能与中央目录不同）
    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, '本地文件头签名应正确');
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const payload = buf.subarray(dataStart, dataStart + compSize);
    const content = method === 8 ? zlib.inflateRawSync(payload) : Buffer.from(payload);

    assert.equal(content.length, rawSize, `${name} 的解压后长度应与声明一致`);
    assert.equal(crc32(content), crc, `${name} 的 CRC-32 应校验通过`);
    entries.set(name, content.toString('utf-8'));

    p += 46 + nameLen + extraLen + commentLen;
  }
  assert.equal(p - cdOffset, cdSize, '中央目录大小应与 EOCD 声明一致');
  return entries;
}

describe('内置 zip writer', () => {
  test('产出的是标准 zip：逐条解压校验内容与 CRC', () => {
    const buf = buildZipBuiltin([
      { name: 'README.txt', content: '第一行\n第二行\n' },
      { name: 'diagnostics.json', content: JSON.stringify({ a: 1, b: '中文' }) },
      { name: 'schedule.json', content: '{"lessons":[]}' },
    ]);
    const entries = readZipEntries(buf);
    assert.equal(entries.size, 3);
    assert.equal(entries.get('README.txt'), '第一行\n第二行\n');
    assert.equal(entries.get('diagnostics.json'), JSON.stringify({ a: 1, b: '中文' }));
    assert.equal(entries.get('schedule.json'), '{"lessons":[]}');
  });

  test('空内容与 Unicode 文件名都能正确往返', () => {
    const buf = buildZipBuiltin([
      { name: 'empty.txt', content: '' },
      { name: '中文文件名.txt', content: '内容' },
    ]);
    const entries = readZipEntries(buf);
    assert.equal(entries.get('empty.txt'), '');
    assert.equal(entries.get('中文文件名.txt'), '内容');
  });

  test('buildZip 在没有 jszip 时退回内置实现', () => {
    // 本仓库当前未安装 jszip（依赖由主理人统一处理），必须能自动退回而不是卡住
    assert.equal(detectZipBackend(), 'builtin');
  });

  test('buildZip 返回的字节可被解析（builtin 路径）', async () => {
    const { buffer, backend } = await buildZip([{ name: 'a.txt', content: 'hello' }]);
    assert.equal(backend, 'builtin');
    const entries = readZipEntries(buffer);
    assert.equal(entries.get('a.txt'), 'hello');
  });

  test('jszip 装了以后会自动走 jszip 路径（用桩模块模拟安装）', async () => {
    // 模拟「主理人执行了 npm i jszip」之后的运行环境：
    // 注入一个假的 jszip 模块，验证 buildZip 确实会优先用它、且产出的仍是标准 zip。
    const fakeJsZipModule = {
      // 记录被调用过，用来证明确实走了 jszip 分支
      used: false,
    };
    class FakeJsZip {
      constructor() {
        fakeJsZipModule.used = true;
        this.files = new Map();
      }
      file(name, content) {
        this.files.set(name, content);
        return this;
      }
      async generateAsync() {
        // 用内置 writer 生成字节（保证产出的 zip 结构合法，可被独立解析器校验）
        const entries = [...this.files.entries()].map(([name, content]) => ({ name, content }));
        return buildZipBuiltin(entries);
      }
    }
    fakeJsZipModule.default = FakeJsZip;

    const origLoad2 = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === 'jszip') return fakeJsZipModule;
      return origLoad2.call(this, request, parent, isMain);
    };
    try {
      // 清缓存，重新加载 zip 模块让它重新探测依赖
      for (const key of Object.keys(require.cache)) {
        if (key.includes(`${path.sep}dist-electron${path.sep}main${path.sep}zip.js`)) delete require.cache[key];
      }
      const { buildZip: buildZipFresh, detectZipBackend: detectFresh } = require(
        path.join(repoRoot, 'dist-electron', 'main', 'zip.js'),
      );
      assert.equal(detectFresh(), 'jszip', '装了 jszip 就该走 jszip');
      const { buffer, backend } = await buildZipFresh([{ name: 'b.txt', content: 'via-jszip' }]);
      assert.equal(backend, 'jszip');
      assert.ok(fakeJsZipModule.used, '应确实调用了 jszip');
      const entries = readZipEntries(buffer);
      assert.equal(entries.get('b.txt'), 'via-jszip');
    } finally {
      Module._load = origLoad2;
      for (const key of Object.keys(require.cache)) {
        if (key.includes(`${path.sep}dist-electron${path.sep}main${path.sep}zip.js`)) delete require.cache[key];
      }
    }
  });
});

// ================================================================
// 主进程层：collectDiagnostics / writeDiagnosticsArchive
// ================================================================

describe('collectDiagnostics（主进程真实产物）', () => {
  test('采集到版本/环境/内存/统计/课表，且 Key 已脱敏', async () => {
    freshDir();
    const { collectDiagnostics } = loadDiagnosticsModule();
    const store = fakeStore(settingsWithKeys(), [{ id: 's1', messageCount: 7 }], [{ id: 'n1' }]);
    const report = await collectDiagnostics(store);

    assert.ok(report.appVersion && report.appVersion !== '0.0.0', `版本号应有效，实际 "${report.appVersion}"`);
    assert.ok(report.runtime.electron, '应采集到 Electron 版本');
    assert.ok(report.runtime.node, '应采集到 Node 版本');
    assert.ok(report.runtime.platform, '应采集到平台');
    assert.ok(report.runtime.arch, '应采集到架构');
    assert.ok(report.memory.rss > 0, '应采集到内存占用');
    assert.equal(report.stats.sessions, 1);
    assert.equal(report.stats.messages, 7, '消息总数应为各会话消息数之和');
    assert.equal(report.stats.notes, 1);
    assert.ok(report.collectedAt, '应带采集时间');

    // 脱敏：明文 Key 一处都不能出现
    const text = JSON.stringify(report);
    assert.ok(!text.includes(LANG_KEY));
    assert.ok(!text.includes(VISION_KEY));
    assert.ok(!text.includes(VOICE_KEY));
    assert.equal(report.settings.apiKey, '');
  });

  test('错误日志文件不存在：写「本次运行没有错误记录」，不当成异常', async () => {
    const dir = freshDir();
    const { collectDiagnostics } = loadDiagnosticsModule();
    const report = await collectDiagnostics(fakeStore(settingsWithKeys()));
    assert.equal(report.errorLog.available, false);
    assert.equal(report.errorLog.content, NO_ERROR_LOG_TEXT);
    assert.equal(NO_ERROR_LOG_TEXT, '本次运行没有错误记录');
    assert.ok(report.errorLog.path.includes('aibar-error.log'), '仍应带上日志文件路径，便于用户确认位置');
    assert.ok(fs.existsSync(dir));
  });

  test('错误日志文件存在：内容被完整收进报告', async () => {
    const dir = freshDir();
    fs.writeFileSync(path.join(dir, 'aibar-error.log'), '[2026-10-29] boom\nstack here\n', 'utf-8');
    const { collectDiagnostics } = loadDiagnosticsModule();
    const report = await collectDiagnostics(fakeStore(settingsWithKeys()));
    assert.equal(report.errorLog.available, true);
    assert.ok(report.errorLog.content.includes('boom'), '错误日志内容必须进报告');
  });

  test('store 读不出来时统计写 null，且不抛异常', async () => {
    freshDir();
    const { collectDiagnostics } = loadDiagnosticsModule();
    const brokenStore = {
      getSettings: () => {
        throw new Error('settings 读不了');
      },
      listSessions: () => {
        throw new Error('sessions 读不了');
      },
      listNotes: () => {
        throw new Error('notes 读不了');
      },
    };
    const report = await collectDiagnostics(brokenStore);
    assert.equal(report.stats.sessions, null, '读不到应写 null 而不是 0');
    assert.equal(report.stats.messages, null);
    assert.equal(report.stats.notes, null);
    assert.deepEqual(report.settings, {});
  });
});

describe('writeDiagnosticsArchive（主进程真实产物）', () => {
  test('写出真实的 zip 文件，含 README/报告/配置/错误日志/课表', async () => {
    const dir = freshDir();
    fs.writeFileSync(path.join(dir, 'aibar-error.log'), '[2026-10-29] boom\n', 'utf-8');
    const { writeDiagnosticsArchive } = loadDiagnosticsModule();

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-diag-out-'));
    const target = path.join(outDir, 'aibar-diagnostics-test.zip');
    // 带上课表：课表快照也是诊断包的一部分（schedule.json）
    const settings = settingsWithKeys({
      schedule: {
        enabled: true,
        prepLeadMin: 10,
        lessons: [
          {
            id: 'l1',
            index: 1,
            start: '08:00',
            end: '08:45',
            subject: 'chinese',
            className: '初二(3)班',
            topic: '课题',
            weekday: 1,
          },
        ],
      },
    });
    const result = await writeDiagnosticsArchive(
      fakeStore(settings, [{ id: 's1', messageCount: 7 }], [{ id: 'n1' }]),
      target,
    );

    assert.equal(result.path, target);
    assert.ok(result.bytes > 0, '应有字节数');
    assert.equal(result.fileCount, 5, '应为 README + diagnostics + settings + error-log + schedule');
    assert.ok(fs.existsSync(target), 'zip 文件应落盘');

    const entries = readZipEntries(fs.readFileSync(target));
    assert.ok(entries.has('README.txt'));
    assert.ok(entries.has('diagnostics.json'));
    assert.ok(entries.has('settings.json'));
    assert.ok(entries.has('error-log.txt'));
    assert.ok(entries.has('schedule.json'));
    assert.ok(entries.get('error-log.txt').includes('boom'), '错误日志必须打进诊断包');

    // README 要说明「不含 API Key」，让用户敢发给别人
    const readme = entries.get('README.txt');
    assert.ok(readme.includes('本包不含'), 'README 应写明不含什么');
    assert.ok(readme.includes('API Key'), 'README 应写明不含 API Key');

    // 整包（含各文件内容）里不能出现任何 Key 明文
    const whole = [...entries.values()].join('\n');
    assert.ok(!whole.includes(LANG_KEY), '诊断包里不能出现语言模型 Key 明文');
    assert.ok(!whole.includes(VISION_KEY), '诊断包里不能出现视觉模型 Key 明文');
    assert.ok(!whole.includes(VOICE_KEY), '诊断包里不能出现语音识别 Key 明文');

    // 压缩后的原始字节里同样不能有（防止某个文件漏了脱敏）
    const raw = fs.readFileSync(target).toString('latin1');
    assert.ok(!raw.includes(LANG_KEY));
    assert.ok(!raw.includes(VISION_KEY));
    assert.ok(!raw.includes(VOICE_KEY));
  });

  test('settings.json 里的三处 Key 都是空字符串', async () => {
    freshDir();
    const { writeDiagnosticsArchive } = loadDiagnosticsModule();
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-diag-out-'));
    const target = path.join(outDir, 'aibar-diagnostics-keys.zip');
    await writeDiagnosticsArchive(fakeStore(settingsWithKeys()), target);

    const entries = readZipEntries(fs.readFileSync(target));
    const settings = JSON.parse(entries.get('settings.json'));
    assert.equal(settings.apiKey, '');
    assert.equal(settings.visionApi.apiKey, '');
    assert.equal(settings.voiceRecognition.apiKey, '');
    // 非密钥字段必须原样保留（否则用户发回来我们也没法复现问题）
    assert.equal(settings.baseUrl, 'https://api.deepseek.com');
    assert.equal(settings.model, 'deepseek-chat');
    assert.equal(settings.temperature, 0.7);
  });

  test('没有课表时不生成 schedule.json（文件数相应少一个）', async () => {
    freshDir();
    const { writeDiagnosticsArchive } = loadDiagnosticsModule();
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-diag-out-'));
    const target = path.join(outDir, 'aibar-diagnostics-nosched.zip');
    const result = await writeDiagnosticsArchive(fakeStore(settingsWithKeys()), target);

    assert.equal(result.fileCount, 4, '无课表时为 README + diagnostics + settings + error-log');
    const entries = readZipEntries(fs.readFileSync(target));
    assert.ok(!entries.has('schedule.json'), '没有课表就不该凭空造一个 schedule.json');
    assert.ok(entries.has('diagnostics.json'));
  });
});
