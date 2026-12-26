/**
 * 备份打码（V1.8.5）回归测试。
 *
 * 覆盖这一轮修掉的一件事：**手动「导出备份」写出的文件里不能有明文 API Key**。
 *
 * 为什么必须打码：备份文件是要发给同事、传网盘、换机用的。文件一旦离开本机，
 * 明文写着的三处 API Key（语言模型 / 视觉 / 语音）就等于把用户额度送人。
 * 产品决策：
 * - 本机自动备份（userData/backups/，只有自己能看见）→ **保持明文**，恢复后 Key 直接可用；
 * - 手动「导出备份」（用户自己选保存路径，文件会离开这台机器）→ **必须打码**。
 *
 * 说明：
 * - `src/main/backup-redact.ts` 是纯函数模块（不 import electron、不碰 fs、不读时钟），
 *   编译产物 `dist-electron/main/backup-redact.js` 可在纯 Node 里直接 require。
 * - 手动导出 / 自动备份两条落盘路径都在 `backup-service.ts`（它 import 了 electron），
 *   这里用 `Module._load` 注入 electron stub，让**真实编译产物**在纯 Node 里跑——
 *   验证的是真的落盘文件内容，不是重新实现的逻辑。
 *
 * 运行：npm run build 后执行  node --test tests/backup-redact.test.mjs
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

/** 手动导出 / 自动备份用到的三处 API Key（打码后必须全都不出现） */
const LANG_KEY = 'sk-LANG-KEY-must-not-leak';
const VISION_KEY = 'sk-VISION-KEY-must-not-leak';
const VOICE_KEY = 'sk-VOICE-KEY-must-not-leak';

/** electron stub：只需要 app.getVersion / app.getPath（备份落盘用） */
let userDataDir = '';
const electronStub = {
  app: {
    getVersion: () => '1.8.5',
    // 每个用例换一个独立 userData：否则多个 StoreService 会共用同一份 settings.json，
    // 互相污染，断言就成了「碰巧通过」。
    getPath: () => userDataDir,
  },
  powerMonitor: { getSystemIdleTime: () => 9999 },
  dialog: { showSaveDialog: async () => ({ canceled: true }) },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

const { redactBackupSecrets, hasRedactedSecrets } = require(
  path.join(here, '..', 'dist-electron', 'main', 'backup-redact.js'),
);
const { buildBackupHeader, readBackupMetaFromText } = require(
  path.join(here, '..', 'dist-electron', 'main', 'backup-meta.js'),
);
const { writeBackupFile, BackupService } = require(
  path.join(here, '..', 'dist-electron', 'main', 'backup-service.js'),
);
const { StoreService } = require(path.join(here, '..', 'dist-electron', 'main', 'store.js'));

/** 一份带三处 Key 的设置（其余字段用于验证「其它内容一字不改」） */
function makeSettings() {
  return {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: LANG_KEY,
    model: 'deepseek-chat',
    temperature: 0.7,
    visionApi: { baseUrl: 'https://api.qwen.com/v1', apiKey: VISION_KEY, model: 'qwen-vl-max' },
    voiceRecognition: { enabled: true, baseUrl: 'https://api.openai.com/v1', apiKey: VOICE_KEY, model: 'whisper-1' },
    promptTemplates: [{ id: 'tpl-pro', name: '专业顾问', text: '你是一位严谨专业的顾问。' }],
    assistantName: 'AiBAR',
    schedule: { enabled: true, lessons: [{ id: 'l1', subject: 'chinese' }], prepLeadMin: 10 },
  };
}

/** 一份完整备份产物（三类数据都在，用于验证「只有三处 Key 被动」） */
function makePayload() {
  return {
    settings: makeSettings(),
    sessions: [{ id: 's1', title: '备课', messages: [{ role: 'user', content: '讲讲二次函数' }] }],
    appState: { activeSessionId: 's1', notes: [{ id: 'n1', text: '记得带教案' }] },
  };
}

/** 临时目录（每个用例独立，避免互相污染） */
function freshDir() {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-redact-'));
  return userDataDir;
}

/**
 * 一个全新的「机器」：独立的 userData 目录 + 已初始化的 store。
 * 用例里要两个 store（导出一份、导入到另一份）时必须各要一个——
 * 共用同一个 userData 会让 settings.json 互相覆盖，断言就成了「碰巧通过」。
 */
async function newStore() {
  freshDir();
  const store = new StoreService();
  await store.init();
  return store;
}

/** 临时文件路径（不建目录，写入时自己 mkdir） */
function tempFile(name) {
  return path.join(freshDir(), name);
}

/* ==================== 打码函数本身 ==================== */

describe('redactBackupSecrets · 三处 API Key 被清空', () => {
  test('语言模型 / 视觉 / 语音三处 Key 全部置空字符串', () => {
    const out = redactBackupSecrets(makePayload());
    assert.equal(out.settings.apiKey, '');
    assert.equal(out.settings.visionApi.apiKey, '');
    assert.equal(out.settings.voiceRecognition.apiKey, '');
  });

  test('清空的是空字符串，不是 sk-**** 这类占位串（否则恢复后会拿字面量去请求接口）', () => {
    const out = redactBackupSecrets(makePayload());
    for (const v of [out.settings.apiKey, out.settings.visionApi.apiKey, out.settings.voiceRecognition.apiKey]) {
      assert.equal(v, '');
      assert.ok(!String(v).includes('sk-'), '不得残留任何形似 Key 的占位串');
    }
  });

  test('其余字段一字不改：baseUrl / model / temperature / promptTemplates / schedule', () => {
    const before = makePayload();
    const after = redactBackupSecrets(before);
    assert.equal(after.settings.baseUrl, before.settings.baseUrl);
    assert.equal(after.settings.model, before.settings.model);
    assert.equal(after.settings.temperature, before.settings.temperature);
    assert.equal(after.settings.assistantName, before.settings.assistantName);
    assert.deepStrictEqual(after.settings.promptTemplates, before.settings.promptTemplates);
    assert.deepStrictEqual(after.settings.schedule, before.settings.schedule);
    // 视觉 / 语音组里的非 Key 字段也不能动
    assert.equal(after.settings.visionApi.baseUrl, before.settings.visionApi.baseUrl);
    assert.equal(after.settings.visionApi.model, before.settings.visionApi.model);
    assert.equal(after.settings.voiceRecognition.enabled, true);
    assert.equal(after.settings.voiceRecognition.baseUrl, before.settings.voiceRecognition.baseUrl);
    assert.equal(after.settings.voiceRecognition.model, before.settings.voiceRecognition.model);
  });

  test('sessions / appState 原样透传（会话与便签是备份的主体，绝不能被顺手改掉）', () => {
    const before = makePayload();
    const after = redactBackupSecrets(before);
    assert.deepStrictEqual(after.sessions, before.sessions);
    assert.deepStrictEqual(after.appState, before.appState);
  });

  test('不改入参：原对象的 Key 仍在（调用方的运行态设置不能被这里改掉）', () => {
    const before = makePayload();
    redactBackupSecrets(before);
    assert.equal(before.settings.apiKey, LANG_KEY);
    assert.equal(before.settings.visionApi.apiKey, VISION_KEY);
    assert.equal(before.settings.voiceRecognition.apiKey, VOICE_KEY);
  });

  test('幂等：对已经是空的再打一次不报错，结果不变', () => {
    const once = redactBackupSecrets(makePayload());
    const twice = redactBackupSecrets(once);
    assert.deepStrictEqual(twice, once);
    assert.equal(twice.settings.apiKey, '');
    assert.equal(twice.settings.visionApi.apiKey, '');
    assert.equal(twice.settings.voiceRecognition.apiKey, '');
  });

  test('本来就为空的 Key 也照样清空，不抛异常', () => {
    const payload = makePayload();
    payload.settings.apiKey = '';
    payload.settings.visionApi.apiKey = '';
    payload.settings.voiceRecognition.apiKey = '';
    const out = redactBackupSecrets(payload);
    assert.equal(out.settings.apiKey, '');
    assert.equal(out.settings.visionApi.apiKey, '');
    assert.equal(out.settings.voiceRecognition.apiKey, '');
  });
});

describe('redactBackupSecrets · 非预期结构不抛异常', () => {
  test('settings 缺失 → 原样返回，不凭空造出 settings 层', () => {
    const payload = { sessions: [{ id: 's1' }] };
    const out = redactBackupSecrets(payload);
    assert.equal('settings' in out, false);
    assert.deepStrictEqual(out, payload);
  });

  test('visionApi 不存在 → 不凭空造出 visionApi 组', () => {
    const out = redactBackupSecrets({ settings: { apiKey: LANG_KEY } });
    assert.equal('visionApi' in out.settings, false);
    assert.equal(out.settings.apiKey, '');
  });

  test('voiceRecognition 不存在 → 不凭空造出该组', () => {
    const out = redactBackupSecrets({ settings: { apiKey: LANG_KEY } });
    assert.equal('voiceRecognition' in out.settings, false);
  });

  test('apiKey 不是字符串（数字 / null / 对象）→ 清成空串，不抛异常', () => {
    for (const bad of [123, null, { a: 1 }, ['x']]) {
      const out = redactBackupSecrets({
        settings: { apiKey: bad, visionApi: { apiKey: bad }, voiceRecognition: { apiKey: bad } },
      });
      assert.equal(out.settings.apiKey, '');
      assert.equal(out.settings.visionApi.apiKey, '');
      assert.equal(out.settings.voiceRecognition.apiKey, '');
    }
  });

  test('settings 不是对象（字符串 / 数组 / null）→ 原样返回', () => {
    for (const bad of ['nope', [1, 2], null, 42]) {
      const payload = { settings: bad, sessions: [] };
      const out = redactBackupSecrets(payload);
      assert.deepStrictEqual(out, payload);
    }
  });

  test('整个 payload 不是对象（null / 数组 / 字符串）→ 原样返回，不抛异常', () => {
    for (const bad of [null, [], 'text', 7]) {
      assert.deepStrictEqual(redactBackupSecrets(bad), bad);
    }
  });
});

describe('hasRedactedSecrets · 只认备份头里明写的 true', () => {
  test('头部明写 secretsRedacted: true → true', () => {
    assert.equal(hasRedactedSecrets({ _aibarBackup: { secretsRedacted: true } }), true);
  });

  test('头部没有该字段（自动备份 / 旧备份）→ false', () => {
    assert.equal(hasRedactedSecrets({ _aibarBackup: { contents: ['settings'], auto: true } }), false);
    assert.equal(hasRedactedSecrets({ settings: {} }), false);
  });

  test('头部明写 false → false', () => {
    assert.equal(hasRedactedSecrets({ _aibarBackup: { secretsRedacted: false } }), false);
  });

  test('字段是别的东西（字符串 "true" / 数字 1）→ false（宁可漏报也不误报）', () => {
    assert.equal(hasRedactedSecrets({ _aibarBackup: { secretsRedacted: 'true' } }), false);
    assert.equal(hasRedactedSecrets({ _aibarBackup: { secretsRedacted: 1 } }), false);
  });

  test('读不懂（没有头 / 头不是对象）→ false，绝不凭空造 true', () => {
    assert.equal(hasRedactedSecrets({}), false);
    assert.equal(hasRedactedSecrets({ _aibarBackup: 'nope' }), false);
    assert.equal(hasRedactedSecrets({ _aibarBackup: [] }), false);
    assert.equal(hasRedactedSecrets(null), false);
  });
});

/* ==================== 落盘产物（最关键的回归点） ==================== */

describe('手动导出 vs 自动备份 · 落盘文件里有没有明文 Key', () => {
  test('手动导出的文件：不含任何明文 Key，三处都被清空，头里标记 secretsRedacted', async () => {
    const store = await newStore();
    await store.updateSettings({
      apiKey: LANG_KEY,
      visionApi: { baseUrl: 'https://api.qwen.com/v1', apiKey: VISION_KEY, model: 'qwen-vl-max' },
      voiceRecognition: { enabled: true, baseUrl: '', apiKey: VOICE_KEY, model: 'whisper-1' },
    });
    const file = tempFile('exported.json');

    await writeBackupFile(file, store);

    const raw = fs.readFileSync(file, 'utf-8');
    // 整份文件里都不能出现明文 Key
    assert.ok(!raw.includes(LANG_KEY), '手动导出件里不得出现语言模型 Key');
    assert.ok(!raw.includes(VISION_KEY), '手动导出件里不得出现视觉模型 Key');
    assert.ok(!raw.includes(VOICE_KEY), '手动导出件里不得出现语音模型 Key');

    const parsed = JSON.parse(raw);
    assert.equal(parsed.settings.apiKey, '');
    assert.equal(parsed.settings.visionApi.apiKey, '');
    assert.equal(parsed.settings.voiceRecognition.apiKey, '');
    // 头里必须标记「本次导出已打码」，恢复方才知道要提示用户
    assert.equal(parsed._aibarBackup.secretsRedacted, true);
    assert.equal(parsed._aibarBackup.auto, false);
  });

  test('手动导出的文件：非 Key 的内容一字不少（会话 / 便签 / 提示词 / baseUrl / model）', async () => {
    const store = await newStore();
    await store.updateSettings({
      apiKey: LANG_KEY,
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      promptTemplates: [{ id: 'tpl-pro', name: '专业顾问', text: '你是一位严谨专业的顾问。' }],
    });
    const session = store.createSession('二次函数备课');
    store.appendMessage(session.id, { role: 'user', content: '讲讲顶点式' });
    const file = tempFile('exported.json');

    await writeBackupFile(file, store);

    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.equal(parsed.settings.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(parsed.settings.model, 'deepseek-chat');
    assert.deepStrictEqual(parsed.settings.promptTemplates, [
      { id: 'tpl-pro', name: '专业顾问', text: '你是一位严谨专业的顾问。' },
    ]);
    assert.equal(parsed.sessions.length, 1);
    assert.equal(parsed.sessions[0].title, '二次函数备课');
    assert.equal(parsed.sessions[0].messages.length, 1);
    assert.equal(parsed.sessions[0].messages[0].content, '讲讲顶点式');
  });

  test('自动备份的文件：仍然含明文 Key（本机自留，恢复后直接可用）', async () => {
    const store = await newStore();
    await store.updateSettings({
      apiKey: LANG_KEY,
      visionApi: { baseUrl: '', apiKey: VISION_KEY, model: '' },
      voiceRecognition: { enabled: false, baseUrl: '', apiKey: VOICE_KEY, model: 'whisper-1' },
    });

    // buildPayload 在 TS 里是 private（编译后仍是普通方法），直接调它拿到
    // 自动备份的真实载荷——比走 runAuto 起定时器/写目录更可控，验的却是同一段代码
    const svc = new BackupService(store, { broadcast: () => {} });
    const payload = svc.buildPayload(['sessions', 'prompts', 'settings', 'notes']);

    assert.ok(payload.includes(LANG_KEY), '自动备份必须保留明文语言模型 Key');
    assert.ok(payload.includes(VISION_KEY), '自动备份必须保留明文视觉模型 Key');
    assert.ok(payload.includes(VOICE_KEY), '自动备份必须保留明文语音模型 Key');

    const parsed = JSON.parse(payload);
    assert.equal(parsed.settings.apiKey, LANG_KEY);
    assert.equal(parsed.settings.visionApi.apiKey, VISION_KEY);
    assert.equal(parsed.settings.voiceRecognition.apiKey, VOICE_KEY);
    // 自动备份的头里不该出现打码标记
    assert.equal(parsed._aibarBackup.auto, true);
    assert.equal(parsed._aibarBackup.secretsRedacted, undefined);
    assert.equal(hasRedactedSecrets(parsed), false);
  });

  test('两条路径的产物互为反例：同一份 store，手动打码、自动不码', async () => {
    const store = await newStore();
    await store.updateSettings({ apiKey: LANG_KEY });

    const manualFile = tempFile('manual.json');
    await writeBackupFile(manualFile, store);
    const manual = fs.readFileSync(manualFile, 'utf-8');
    const svc = new BackupService(store, { broadcast: () => {} });
    const auto = svc.buildPayload(['sessions', 'prompts', 'settings', 'notes']);

    assert.ok(!manual.includes(LANG_KEY), '手动导出必须打码');
    assert.ok(auto.includes(LANG_KEY), '自动备份必须保持明文');
    assert.equal(hasRedactedSecrets(JSON.parse(manual)), true);
    assert.equal(hasRedactedSecrets(JSON.parse(auto)), false);
  });
});

/* ==================== 恢复链路 ==================== */

describe('恢复链路 · importAll 回报「这份备份不含 Key」', () => {
  test('导入手动导出件（打码）→ secretsRedacted=true，且恢复后 Key 确实为空', async () => {
    const src = await newStore();
    await src.updateSettings({ apiKey: LANG_KEY, model: 'deepseek-chat' });
    const file = tempFile('exported.json');
    await writeBackupFile(file, src);

    // 另一台机器：独立的 userData，它自己的旧 Key 不该影响「备份里没有 Key」这件事
    const dst = await newStore();
    await dst.updateSettings({ apiKey: 'sk-EXISTING-KEY' });
    const outcome = await dst.importAll(fs.readFileSync(file, 'utf-8'));

    assert.equal(outcome.secretsRedacted, true, '恢复方必须知道这份备份不含 Key');
    assert.equal(dst.getSettings().apiKey, '', '恢复后 Key 确实是空的');
    assert.equal(dst.getSettings().model, 'deepseek-chat', '非 Key 的设置照常恢复');
  });

  test('导入自动备份（明文）→ secretsRedacted=false，Key 照常可用', async () => {
    const src = await newStore();
    await src.updateSettings({ apiKey: LANG_KEY });
    const svc = new BackupService(src, { broadcast: () => {} });
    const autoFile = tempFile('auto.json');
    fs.writeFileSync(autoFile, svc.buildPayload(['sessions', 'prompts', 'settings', 'notes']), 'utf-8');

    const dst = await newStore();
    const outcome = await dst.importAll(fs.readFileSync(autoFile, 'utf-8'));

    assert.equal(outcome.secretsRedacted, false, '明文备份不得谎称打码');
    assert.equal(dst.getSettings().apiKey, LANG_KEY, '明文备份恢复后 Key 直接可用');
  });

  test('导入旧格式备份（没有 _aibarBackup 头）→ secretsRedacted=false，不误报', async () => {
    const dst = await newStore();
    const outcome = await dst.importAll(JSON.stringify({ settings: { apiKey: LANG_KEY } }));
    assert.equal(outcome.secretsRedacted, false);
    assert.equal(dst.getSettings().apiKey, LANG_KEY);
  });
});

/* ==================== 备份头字段与三态判定 ==================== */

describe('BackupHeader.secretsRedacted · 不破坏 readBackupMetaFromText 的三态判定', () => {
  test('buildBackupHeader 默认不写该键（自动备份的产物与本版本之前逐字节一致）', () => {
    const header = buildBackupHeader(['settings'], true, '1.8.5', 123);
    assert.equal('secretsRedacted' in header, false);
    assert.deepStrictEqual(header, { contents: ['settings'], auto: true, ts: 123, appVersion: '1.8.5' });
  });

  test('buildBackupHeader 显式传 true → 头里写入 secretsRedacted: true', () => {
    const header = buildBackupHeader(['settings'], false, '1.8.5', 123, true);
    assert.equal(header.secretsRedacted, true);
  });

  test('readBackupMetaFromText 读到带 secretsRedacted 的头 → 三态判定不受影响', () => {
    const raw = JSON.stringify({
      _aibarBackup: { contents: ['sessions', 'settings'], auto: false, ts: 1, appVersion: '1.8.5', secretsRedacted: true },
      sessions: [{ id: 's1' }],
    });
    const meta = readBackupMetaFromText(raw);
    assert.deepStrictEqual(meta.contents, ['sessions', 'settings']);
    assert.equal(meta.auto, false);
    assert.equal(meta.metaOk, true);
    assert.deepStrictEqual(meta.summary, { sessions: 1, prompts: undefined, notes: undefined });
  });

  test('读不懂的备份 → 仍是 metaOk=false / auto=false / contents=[]（不回落全四项）', () => {
    for (const raw of ['', 'not json', 'null', '[]', '{"_aibarBackup":{"auto":true}}']) {
      const meta = readBackupMetaFromText(raw);
      assert.equal(meta.metaOk, false, `不得把 ${JSON.stringify(raw)} 判成读得懂`);
      assert.equal(meta.auto, false);
      assert.deepStrictEqual(meta.contents, []);
    }
  });

  test('读不懂时不得凭空造出 secretsRedacted:true（否则会对没打码的备份谎称不含 Key）', () => {
    // 即使 raw 里出现了 secretsRedacted 字样，只要整体读不懂就不作数
    const meta = readBackupMetaFromText('{"_aibarBackup": {"secretsRedacted": true}');
    assert.equal(meta.metaOk, false);
    // 头缺 contents → 读不懂 → 也不作数
    const meta2 = readBackupMetaFromText('{"_aibarBackup": {"secretsRedacted": true}}');
    assert.equal(meta2.metaOk, false);
    assert.equal(hasRedactedSecrets(JSON.parse('{"_aibarBackup": {"secretsRedacted": true}}')), true);
  });

  test('带 secretsRedacted 的头不影响 auto 的判定（auto 只认明写 true）', () => {
    const meta = readBackupMetaFromText(
      JSON.stringify({ _aibarBackup: { contents: ['settings'], auto: false, secretsRedacted: true } }),
    );
    assert.equal(meta.auto, false);
    assert.equal(meta.metaOk, true);
  });
});
