/**
 * ClassIsland 缺席时的手动状态源回归测试（V1.8.5）。
 *
 * 背景：types.ts 对 classIslandManualSubject 的承诺是
 * 「auto=自动检测；**未开状态源时用它让每科触发生效**」，
 * 但实现里 ClassIslandClient.poll() 在「ClassIsland 进程没跑」时
 * 把 phase / subject 整条丢掉（永远 disconnected）。
 * 结果：老师不装 ClassIsland、只在设置里手动写了「正在上数学」，
 * 主动模式**永远不会触发**——承诺与实现不符。
 *
 * 本测试用 Module._load 注入 electron / child_process stub，
 * 让「ClassIsland 进程在不在」这件事可被确定性地控制，跑真实编译产物。
 *
 * 运行：npm run build 后执行  node --test tests/classisland-manual.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

/** 控制「ClassIsland 进程在不在」：为 true 时 tasklist 里带 CLASSISLAND.EXE */
let classIslandRunning = false;

/** tasklist /FO CSV /NH 的输出格式 */
const TASKLIST_WITH_CI = '"CLASSISLAND.EXE","1234","Console","1","10,000 K"\n';
const TASKLIST_WITHOUT_CI = '"notepad.exe","5678","Console","1","10,000 K"\n';

const electronStub = {
  net: {
    fetch: async () => {
      throw new Error('本测试不应发起 HTTP 请求');
    },
  },
};

const childProcessStub = {
  execFile: (_cmd, _args, _opts, cb) => {
    const stdout = classIslandRunning ? TASKLIST_WITH_CI : TASKLIST_WITHOUT_CI;
    setImmediate(() => cb(null, stdout, ''));
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  if (request === 'node:child_process') return childProcessStub;
  return origLoad.call(this, request, parent, isMain);
};

const { ClassIslandClient } = require(path.join(here, '..', 'dist-electron', 'main', 'classisland.js'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function settings(over) {
  return {
    classIslandHttpUrl: '',
    classIslandManualPhase: 'auto',
    classIslandManualSubject: 'auto',
    ...over,
  };
}

/** 起一个 client、跑一次轮询、拿状态、停掉（finally 保证定时器被清掉） */
async function statusWith(s, running) {
  classIslandRunning = running;
  const client = new ClassIslandClient(() => s);
  try {
    client.start();
    await sleep(120);
    return client.getStatus();
  } finally {
    client.stop();
  }
}

test('ClassIsland 没运行 + 手动指定了 phase/subject → 手动值必须生效', async () => {
  const st = await statusWith(
    settings({ classIslandManualPhase: 'on-class', classIslandManualSubject: 'math' }),
    false,
  );
  assert.equal(st.phase, 'on-class', '手动指定的上课状态必须生效');
  assert.equal(st.subject, 'math', '手动指定的科目必须生效');
  assert.equal(st.presence, false, 'presence 要如实报 false（ClassIsland 确实没连上）');
});

test('ClassIsland 没运行 + 手动只指定科目（phase 仍是 auto）→ 科目保留，phase 断开', async () => {
  const st = await statusWith(settings({ classIslandManualSubject: 'physics' }), false);
  assert.equal(st.subject, 'physics', '手动科目不应被丢掉');
  assert.equal(st.phase, 'disconnected', '没指定 phase 时不该凭空当成上课');
});

test('ClassIsland 没运行 + 什么都没手动指定 → 仍然是 disconnected / null', async () => {
  const st = await statusWith(settings(), false);
  assert.equal(st.phase, 'disconnected');
  assert.equal(st.subject, null);
});

test('手动指定了非法科目（脏设置）→ 回落成 null，不把非法值透传出去', async () => {
  const st = await statusWith(
    settings({ classIslandManualPhase: 'on-class', classIslandManualSubject: '不存在的科目' }),
    false,
  );
  assert.equal(st.subject, null, '非法科目必须回落成 null');
  assert.equal(st.phase, 'on-class', 'phase 仍按手动值走');
});
