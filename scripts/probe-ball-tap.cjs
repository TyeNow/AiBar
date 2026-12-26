/**
 * 真机验证：点球的落点窗口（Valpha-fix11）。
 *
 * 验的是用户的原话：「非主动模式下面点击球应该弹出实况窗，你怎么弹出的是实验台？」
 * 这里不用源码正则、不 mock：在虚拟显示里真跑 Electron，向球窗派发**真实鼠标事件**，
 * 然后去看哪个 BrowserWindow 真的变成了可见状态。
 *
 * 关键在于「先把两个窗都藏起来再点」——
 * 否则实况窗启动时本来就可见，点不点都是 visible，测试等于什么都没验。
 *
 * 用法（沙箱内）：
 *   xvfb-run -a npx electron . --no-sandbox --remote-debugging-port=9366 --user-data-dir=/tmp/aibar-tap-probe
 *   node scripts/probe-ball-tap.cjs 9366
 */
const port = Number(process.argv[2] || 9366);

const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();

/** 极简 CDP 客户端：只用来 evaluate / 派发输入 */
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const ready = new Promise((r) => (ws.onopen = r));
  let seq = 0;
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => reject(new Error(`${method} 超时`)), 15000);
      const onMsg = (ev) => {
        let m;
        try {
          m = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (m.id !== id) return;
        clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        if (m.error) reject(new Error(`${method}: ${m.error.message}`));
        else resolve(m.result);
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return `<异常: ${r.exceptionDetails.text}>`;
    return r.result?.value;
  };
  return { ready, call, evaluate, close: () => ws.close() };
}

async function targetOf(role) {
  return (await list()).find((t) => t.url.includes(`role=${role}`)) ?? null;
}

async function withWindow(role, fn) {
  const t = await targetOf(role);
  if (!t) return null;
  const c = connect(t.webSocketDebuggerUrl);
  await c.ready;
  try {
    return await fn(c);
  } finally {
    c.close();
  }
}

/** 读窗口可见性（hide 掉的 BrowserWindow 在 Chromium 里是 hidden） */
async function visibility(role) {
  const state = await withWindow(role, (c) => c.evaluate('document.visibilityState'));
  return state === null ? { exists: false, state: '未创建' } : { exists: true, state };
}

/** 从球窗下发命令（球窗有完整的 window.aibar 通道） */
async function commandFromBall(cmd) {
  return withWindow('ball', (c) =>
    c.evaluate(`window.aibar.window.command(${JSON.stringify(cmd)}).then(() => 'ok').catch(e => 'err:' + e.message)`),
  );
}

/** 向球窗的球体派发一次真实左键点击（按下 + 抬起） */
async function clickBall() {
  return withWindow('ball', async (c) => {
    const rect = await c.evaluate(
      `(() => { const el = document.querySelector('.aibar-ball-slot');
        if (!el) return null; const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`,
    );
    if (!rect) throw new Error('球体 DOM 不存在（.aibar-ball-slot）');
    const base = { x: Math.round(rect.x), y: Math.round(rect.y), button: 'left', clickCount: 1 };
    await c.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
    await new Promise((r) => setTimeout(r, 60));
    await c.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
    return rect;
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function state() {
  const s = await withWindow('ball', (c) =>
    c.evaluate('window.aibar.activeMode.status().then(s => JSON.stringify(s))'),
  );
  return JSON.parse(s);
}

async function main() {
  if (!(await targetOf('ball'))) throw new Error('球窗没起来，先用 xvfb 启动应用');

  console.log('=== A) 非主动模式：点球应弹实况窗 ===');
  let st = await state();
  console.log(`activeMode.active = ${st.active}（${st.reason}）`);
  if (st.active) throw new Error('这个 profile 的主动模式是开着的，换一个干净的 --user-data-dir 再验');

  // 先把两个窗都藏起来，确保「点击前不可见」，下一次可见一定是这次点击造成的
  await commandFromBall({ cmd: 'close-live' });
  await commandFromBall({ cmd: 'close-lab' });
  await sleep(700);
  console.log('点击前：live =', (await visibility('live')).state, '| lab =', (await visibility('lab')).state);

  const rect = await clickBall();
  await sleep(1200);
  const liveA = await visibility('live');
  const labA = await visibility('lab');
  console.log(`点击球心 ${JSON.stringify({ x: rect.x, y: rect.y })} 后：live = ${liveA.state} | lab = ${labA.state}`);
  const okA = liveA.state === 'visible' && labA.state !== 'visible';
  console.log(okA ? '✅ 非主动模式 → 实况窗，实验台没被创建/显示' : '❌ 非主动模式点球落点不对');

  console.log('\n=== B) 主动模式：点球应弹实验台 ===');
  // 用「手动课堂状态 + 调试模式」把主动模式真正点亮（不动许可协议那道闸）
  await withWindow('ball', (c) =>
    c.evaluate(
      `window.aibar.settings.set({ activeMode: true, classIslandManualPhase: 'on-class', classIslandManualSubject: 'physics', debugMode: { enabled: true, includeWhiteboard: true } }).then(() => 'ok')`,
    ),
  );
  await sleep(1200);
  st = await state();
  console.log(`activeMode.active = ${st.active}（${st.reason}）`);

  if (!st.active) {
    /**
     * 主动模式的判定依赖 Windows 侧的「PPT 进程 + 全屏放映窗口」检测（见 window-probe.ts：
     * 非 win32 直接返回 ok:false），Linux 沙箱里点不亮。这里退一步，验**分流目标本身可用**：
     * `ball-tap` 判定为 lab 时会调 `handleOpenLab`，而 `open-lab` 走的正是同一个 handler。
     * 于是「目标能开」由这条实测保证，「何时判定为 lab」由单测 ballTapTarget(true)==='lab' 保证。
     */
    console.log('（本机检测源不可用，改为验证 lab 分支的目标：open-lab 能否真的把实验台显示出来）');
    await commandFromBall({ cmd: 'open-lab' });
    await sleep(2500);
    const labFallback = await visibility('lab');
    console.log(`open-lab 后：lab = ${labFallback.state}`);
    console.log(labFallback.state === 'visible' ? '✅ lab 分支目标可用' : '❌ lab 分支打不开（handleOpenLab 有问题）');
    if (labFallback.state !== 'visible') process.exitCode = 1;
  } else {
    await commandFromBall({ cmd: 'close-live' });
    await commandFromBall({ cmd: 'close-lab' });
    await sleep(700);
    console.log('点击前：live =', (await visibility('live')).state, '| lab =', (await visibility('lab')).state);
    await clickBall();
    await sleep(1500);
    const liveB = await visibility('live');
    const labB = await visibility('lab');
    console.log(`点击后：live = ${liveB.state} | lab = ${labB.state}`);
    const okB = labB.state === 'visible';
    console.log(okB ? '✅ 主动模式 → 实验台' : '❌ 主动模式点球没进实验台');
    if (!okB) process.exitCode = 1;
  }

  // 还原现场，避免污染下一次探测
  await withWindow('ball', (c) =>
    c.evaluate(
      `window.aibar.settings.set({ activeMode: false, classIslandManualPhase: 'auto', classIslandManualSubject: 'auto', debugMode: { enabled: false, includeWhiteboard: false } }).then(() => 'ok')`,
    ),
  );
  if (!okA) process.exitCode = 1;
}

main().catch((e) => {
  console.error('❌', e.message);
  process.exitCode = 1;
});
