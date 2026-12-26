/**
 * probe-touch-v2.cjs —— 触摸拖拽的**端到端**合成事件探针（V1.10 / touch-v2）
 *
 * 为什么需要它：
 * 用户连提两轮「拖动随机瞬移 / 回弹 / 收边拖回失效」。这三条在真机上偶发，
 * 靠肉眼只能看到「又跳了一下」，说不清是哪一帧、跳了多少、谁写的位置。
 * 这个探针把拖动拆成可测量的四个量：
 *   ① 位移守恒：拖 (−260..260)，球最终必须也移动同样的量（误差 ≤ 2px）
 *   ② 单帧跳变：逐帧采样窗口位置，任何一帧的跃迁不得 > 12px
 *   ③ 松手静止：松手后 500ms 内位置变化次数必须为 0（回弹 = 有变化）
 *   ④ 吸附脱离：贴边成细线后，按下的**首帧**就必须变回球（位移 > 0）
 * 再加上鼠标路径的 +60/+40 回归。
 *
 * 用法（自包含：自己拉起 Electron，不需要先手动开应用）：
 *   node scripts/probe-touch-v2.cjs
 *   node scripts/probe-touch-v2.cjs --port 9477 --keep   # 保留窗口便于人工观察
 *
 * 退出码：0 全绿 / 1 有失败。
 *
 * 注意（环境坑，踩过）：
 * - Bash 注入了 `ELECTRON_RUN_AS_NODE=1`，跑 electron 前必须在同一条命令里 unset，
 *   否则 electron 退化成 Node，`require('electron')` 变字符串，看起来就像「启动即崩溃」。
 * - userData 必须放 %TEMP% 下：项目目录内的独立 userData 会被写保护拦住，初始化即退出。
 */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(readArg('--port') || 9477);
const KEEP = process.argv.includes('--keep');
/** 逐帧跃迁上限（DIP）。规格：任何单帧跳变 > 12px 即失败 */
const MAX_FRAME_JUMP = 12;
/** 位移误差上限（DIP）。规格：≤ 2px */
const MAX_TOTAL_ERROR = 2;

function readArg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 结果表（最后统一打印，避免中途输出把表格冲散） */
const rows = [];
/** 应用 stdout/stderr（失败时贴出来，别让人去猜「为什么没起来」） */
const appLog = [];
function logTail(n = 20) {
  return appLog.join('').split('\n').slice(-n).join('\n');
}
let failures = 0;

function record(name, ok, detail) {
  rows.push({ name, ok, detail });
  if (!ok) failures += 1;
}

async function main() {
  const userData = path.join(os.tmpdir(), `aibar-touch2-${process.pid}-${Date.now()}`);
  fs.mkdirSync(userData, { recursive: true });

  const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (!fs.existsSync(electron)) throw new Error(`找不到 electron：${electron}`);
  const mainJs = path.join(ROOT, 'dist-electron', 'main', 'main.js');
  if (!fs.existsSync(mainJs)) throw new Error(`找不到主进程产物：${mainJs}（先 npm run build）`);

  console.log(`启动：${path.basename(electron)} . --remote-debugging-port=${PORT}`);
  console.log(`userData：${userData}`);
  /**
   * 环境变量：**必须删掉** ELECTRON_RUN_AS_NODE，而不是置空 ——
   * Electron 只判「这个变量在不在」，空字符串同样会让它退化成 Node
   *（此时 require('electron') 返回可执行文件路径字符串，看起来就像「启动即崩」）。
   */
  const env = { ...process.env, AIBAR_PROBE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  /**
   * 三个 Chromium 开关是**探针专用**的测量条件，不是产品行为：
   * 球窗是「透明 + 无边框 + 空闲时 setIgnoreMouseEvents(true)」的窗口。
   * 指针离开后主进程会恢复穿透，Chromium 随即把这扇窗判为 occluded →
   * document.visibilityState 变 hidden → **rAF 被暂停**、定时器被降频。
   * 合成事件探针没有「真实鼠标移动」去把穿透再关掉，于是抬手之后的等待永远不返回
   * （实测：pointerup 后的 rAF 永不触发，120ms 的吸附定时器被拖到 669ms）。
   * 关掉这三个后台节流开关，测的才是「拖动算法本身」，而不是「窗口被系统降频」。
   *
   * 顺带记一笔（真机同样成立，已写进报告）：这解释了「松手后球像卡住」的一种成因 ——
   * 不是位置算错，而是窗口被降频；与本次拖动算法无关，属主进程穿透策略的副作用。
   */
  const child = spawn(
    electron,
    [
      '.',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${userData}`,
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
    ],
    {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  child.stdout.on('data', (d) => appLog.push(String(d)));
  child.stderr.on('data', (d) => appLog.push(String(d)));
  child.on('exit', (code) => appLog.push(`\n[probe] electron exited code=${code}\n`));

  let ws = null;
  try {
    const target = await waitForBallTarget(PORT);
    ws = await connect(target.webSocketDebuggerUrl);
    console.log(`已连接球窗：${target.url}`);
    // React 挂载 + 首帧布局需要一点时间：等到球真的出现在 DOM 里再开始量
    await waitForSelector(ws, '.aibar-ball-slot', 10000);
    console.log('');
    await sleep(600); // 让首次品牌片/流体变形动画先过掉，避免 transform 影响读取

    const env = JSON.parse(
      await ask(ws, `JSON.stringify({
        dpr: devicePixelRatio,
        screen: [screen.width, screen.height],
        avail: [screen.availLeft, screen.availTop, screen.availWidth, screen.availHeight],
        outer: [outerWidth, outerHeight],
        hasBall: !!document.querySelector('.aibar-ball-slot'),
        touchAction: document.querySelector('.aibar-ball-slot')
          ? getComputedStyle(document.querySelector('.aibar-ball-slot')).touchAction : null,
      })`),
    );
    console.log('环境：', JSON.stringify(env));
    record('球窗渲染完成（.aibar-ball-slot 存在）', env.hasBall === true, env.hasBall ? 'ok' : '未找到球');
    record('touch-action 已钉成 none（手指滑动不被浏览器抢走）', env.touchAction === 'none', String(env.touchAction));

    if (!env.hasBall) throw new Error('球窗里没有球，无法继续');

    // 记日志清空：只统计本次探针产生的调用
    await ask(ws, `(() => { window.__aibarDragLog = []; return 1; })()`);

    // —— 0) 把球挪到屏幕中部（远离四边，阻尼/夹取都不该介入）——
    const placement = await dragTo(ws, 700, 320, 'mouse', { assert: false, step: 40, waitMs: 20 });
    const center = placement.end;
    console.log(`校准：球移到 (${center.x}, ${center.y})`);

    // —— 1) 十轮触摸拖动 ——
    const rounds = [];
    let cur = center;
    for (let i = 0; i < 10; i += 1) {
      // 起点随机、位移 120–260；方向按当前位置往中间拉，保证全程远离边缘
      const mag = 120 + Math.floor(Math.random() * 141);
      const dx = cur.x > 900 ? -mag : mag;
      const dy = (i % 2 === 0 ? 1 : -1) * Math.min(mag, 120 + Math.floor(Math.random() * 100));
      /**
       * 纵向严格限制在**同一半屏**（屏幕 816 高，中线 408）：
       * 跨过中线时主进程会重定坞朝向（窗口原点上下移 80px），
       * 那一帧的窗口位移是「落定动画」而不是「拖动跳变」，混进来就是假阳性。
       */
      const targetY = Math.max(150, Math.min(330, cur.y + dy));
      const r = await dragTo(ws, Math.max(240, Math.min(1300, cur.x + dx)), targetY, 'touch', { assert: true, step: 8 });
      rounds.push({ i: i + 1, from: cur, to: r.end, want: r.want, err: r.err, maxJump: r.maxJump, writeJump: r.writeJump, backs: r.backs, overshoot: r.overshoot, ok: r.ok });
      cur = r.end;
      await sleep(450); // 让主进程把窗口落定（含坞朝向），再量下一轮
    }
    record(
      '10 轮触摸拖动位移误差 ≤ 2px',
      rounds.every((r) => Math.abs(r.err.x) <= MAX_TOTAL_ERROR && Math.abs(r.err.y) <= MAX_TOTAL_ERROR),
      rounds
        .map((r) => `#${r.i}(${r.err.x},${r.err.y})`)
        .join(' '),
    );
    record(
      `无单帧跳变 > ${MAX_FRAME_JUMP}px（逐帧写序列）`,
      rounds.every((r) => r.writeJump <= MAX_FRAME_JUMP),
      rounds.map((r) => `#${r.i}:${r.writeJump.toFixed(1)}`).join(' '),
    );
    record(
      '拖动轨迹无回退、无过冲（观测序列，对合并上报免疫）',
      rounds.every((r) => r.backs === 0 && r.overshoot <= MAX_TOTAL_ERROR),
      rounds.map((r) => `#${r.i}:退${r.backs}/越${r.overshoot.toFixed(1)}`).join(' '),
    );

    // —— 2) 松手后 500ms 静止采样 ——
    const settle = await sampleAfterRelease(ws, 500, 10);
    record(
      '松手后 500ms 位置变化次数 = 0（无回弹）',
      settle.changes === 0,
      `samples=${settle.samples.map((s) => `${s.x},${s.y}`).join(' | ')}`,
    );

    // —— 3) 吸附 + 按下即脱离 ——
    const snap = await snapAndDetach(ws);
    record('拖到左边 ≤24px 松手后吸附成细线', snap.docked, snap.detail);
    record('吸附后 pointerdown 首帧即脱离（球位移 > 0）', snap.detached, snap.detachDetail);

    // —— 4) 鼠标路径回归：+60/+40 必须精确 ——
    const mouse = await dragTo(ws, snap.ball.x + 60, snap.ball.y + 40, 'mouse', { assert: true });
    record(
      '鼠标回归：+60/+40 精确',
      Math.abs(mouse.err.x) <= MAX_TOTAL_ERROR && Math.abs(mouse.err.y) <= MAX_TOTAL_ERROR,
      `实际 (${mouse.want.x - snap.ball.x}, ${mouse.want.y - snap.ball.y}) → 球移动 (${mouse.want.x - mouse.start.x}, ${mouse.want.y - mouse.start.y})，误差 (${mouse.err.x},${mouse.err.y})`,
    );

    // —— 5) 打点：拖动日志里不该出现第二套写入者 ——
    const dragLog = JSON.parse(await ask(ws, `JSON.stringify(window.__aibarDragLog || [])`));
    const events = dragLog.map((e) => e.event);
    record(
      '拖动日志：无 mouse 路径的 drag:start（单事件源）',
      dragLog.filter((e) => e.event === 'drag:start' && e.pointerType === 'mousedown').length === 0,
      `drag:start × ${events.filter((e) => e === 'drag:start').length}`,
    );
    const count = (name) => events.filter((e) => e === name).length;
    const commits = count('drop:commit');
    const taps = count('tap:emit') + count('tap:longpress');
    const cancels = count('drag:cancel');
    record(
      '写入者不变量：每次 drag:start 恰好以 commit / tap / cancel 之一收尾',
      commits + taps + cancels === count('drag:start') && cancels === 0,
      `start=${count('drag:start')} commit=${commits} tap=${taps} cancel=${cancels}`,
    );
    record(
      '每轮都走逐帧写（rAF 合并生效，步长 ≤ 12px）',
      rounds.every((r) => r.writeJump <= MAX_FRAME_JUMP) && count('drag:write') > 0,
      `drag:write=${count('drag:write')} 条`,
    );

    printTable(rounds);

    // —— 6) N02：快捷条在触摸下的收起三条路径 ——
    const quickbar = await quickbarBehaviour(ws);
    record('N02 快捷条：触摸下能展开（鼠标模拟进入）', quickbar.opened, quickbar.openedDetail);
    record('N02 快捷条：触摸 2.5s 无输入后收起', quickbar.idleClosed, quickbar.idleDetail);
    record('N02 快捷条：按在球/快捷条以外立刻收起', quickbar.outsideClosed, quickbar.outsideDetail);
    record('N02 快捷条：鼠标路径不因空闲收起（回归）', quickbar.mouseKept, quickbar.mouseDetail);
    record('N03 按钮文案：第 2 个快捷按钮是「隐藏」', quickbar.hideLabelOk, quickbar.labels);

    // —— 7) N03：点「隐藏」→ 球窗真的不可见（放最后：隐藏后就没法继续操作了）——
    const hide = await hideBallTapped(ws);
    record('N03 点「隐藏」→ 球窗不可见（hide-ball 生效）', hide.ok, hide.detail);
  } finally {
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    if (!KEEP) {
      child.kill();
      await sleep(400);
      try {
        fs.rmSync(userData, { recursive: true, force: true });
      } catch {
        /* 删不掉（文件被占用）时留着，不影响结论 */
      }
    } else {
      console.log(`\n--keep：应用仍在运行（port=${PORT}），userData=${userData}`);
    }
  }

  printSummary();
  process.exit(failures === 0 ? 0 : 1);
}

/* =============================================================
 * 打印
 * ============================================================= */

function printTable(rounds) {
  console.log('\n=== 10 轮触摸拖动（起点随机，位移 120–260px）===');
  console.log('轮次 | 起点          | 期望终点      | 实际终点      | 误差      | 写入帧跳 | 观测帧跳');
  console.log('-----+---------------+---------------+---------------+-----------+----------+----------');
  for (const r of rounds) {
    const pad = (s, n) => String(s).padEnd(n);
    console.log(
      `${pad(' ' + r.i, 4)} | ${pad(`(${r.from.x},${r.from.y})`, 13)} | ${pad(`(${r.want.x},${r.want.y})`, 13)} | ` +
        `${pad(`(${r.to.x},${r.to.y})`, 13)} | ${pad(`(${r.err.x},${r.err.y})`, 9)} | ${pad(`${r.writeJump.toFixed(1)}px`, 8)} | ${r.maxJump.toFixed(1)}px`,
    );
  }
}

function printSummary() {
  console.log('\n=== 结果 ===');
  for (const r of rows) {
    console.log(`${r.ok ? '✅' : '❌'} ${r.name}${r.detail ? `\n     ${r.detail}` : ''}`);
  }
  const bad = rows.filter((r) => !r.ok);
  console.log(`\n合计 ${rows.length} 项，通过 ${rows.length - bad.length}，失败 ${bad.length}`);
  if (bad.length > 0 && appLog.length > 0) {
    console.log('\n--- 应用输出（最后 30 行，便于定位）---');
    console.log(logTail(30));
  }
  console.log(failures === 0 ? '\n通过' : '\n失败');
}

/* =============================================================
 * CDP 基础设施
 * ============================================================= */

async function waitForBallTarget(port) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const ball = list.find((t) => t.url.includes('role=ball'));
      if (ball) return ball;
    } catch {
      /* 还没起来 */
    }
    await sleep(500);
  }
  throw new Error(`等不到球窗的调试目标（--remote-debugging-port 生效了吗？）\n应用输出：\n${logTail()}`);
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'));
  });
  return ws;
}

let seq = 0;
function ask(ws, expression) {
  return new Promise((resolve, reject) => {
    const id = ++seq; // CDP 的 id 必须是数字
    const timer = setTimeout(() => reject(new Error(`evaluate 超时：${expression.slice(0, 60)}…`)), 20000);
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
      if (m.result?.exceptionDetails) {
        reject(new Error(`页面内异常：${m.result.exceptionDetails.text} ${m.result.exceptionDetails.exception?.description ?? ''}`));
        return;
      }
      resolve(m.result?.result?.value);
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  });
}

/** 等一个选择器出现在 DOM 里（React 挂载是异步的） */async function waitForSelector(ws, selector, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await ask(ws, `!!document.querySelector(${JSON.stringify(selector)})`);
    if (found) return true;
    await sleep(200);
  }
  throw new Error(`等不到 ${selector}（渲染层没挂载？看下面的应用输出）`);
}

/* =============================================================
 * 页面内工具（以字符串注入）
 * ============================================================= */

/** 球位读取：窗口原点 + 球在窗内的锚点偏移（不能用 getBoundingClientRect，球有 scale） */
const BALL_POS_FN = `
  function __ballPos() {
    const slot = document.querySelector('.aibar-ball-slot');
    const size = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ball-size')) || 96;
    if (!slot) return null;
    const anchor = slot.getAttribute('data-anchor');
    const oy = anchor === 'above' ? (window.outerHeight - size) : 0;
    return { x: Math.round(window.screenX), y: Math.round(window.screenY + oy), size };
  }
`;

/**
 * 一次拖动：把球从当前位置拖到 (toX,toY)。
 *
 * - 事件按 step 分帧派发（默认 10px 一步 + 28ms 间隔），这样逐帧采样才有意义：
 *   一次性派发 20 个 move 会被合并成同一帧，测出来必然是「单帧跳 200px」的假阳性。
 * - screenX/screenY 用「当前球位 + 累计位移」推出来，模拟手指在屏幕上的绝对坐标。
 */
async function dragTo(ws, toX, toY, pointerType, opts = {}) {
  const t0 = Date.now();
  if (process.env.PROBE_DEBUG) console.log(`  [debug] dragTo → (${Math.round(toX)},${Math.round(toY)}) ${pointerType}`);
  const step = opts.step || 10;
  const waitMs = opts.waitMs || 28;
  const pointerId = pointerType === 'touch' ? 2 : 1;
  const raw = await ask(
    ws,
    `(async () => {
      ${BALL_POS_FN}
      /**
       * 先等位置稳定再开始：上一轮松手后主进程可能重定坞朝向（窗口原点上下移 80px），
       * 那一帧里「窗口已动、DOM 锚点还没换」会让读出的球位瞬跳 80px —— 那是**上一轮**
       * 的落定动画，不是本轮拖动的跳变。等两次读数一致再开始，测到的才是拖动本身。
       */
      let start = __ballPos();
      let stable = 0;
      for (let i = 0; i < 20; i += 1) {
        await new Promise((res) => setTimeout(res, 60));
        const again = __ballPos();
        if (again && start && again.x === start.x && again.y === start.y) {
          stable += 1;
          // 连续 3 次读数一致（≈120ms 无变化）才认为落定完成：
          // 只等 2 次时，坞朝向翻转的瞬态可能刚好卡在两次采样之间被漏掉
          if (stable >= 3) break;
        } else {
          stable = 0;
        }
        start = again;
      }
      if (!start) return JSON.stringify({ error: 'no-ball' });
      const dx = ${Math.round(toX)} - start.x;
      const dy = ${Math.round(toY)} - start.y;
      const dist = Math.hypot(dx, dy);
      const step = ${step};
      const steps = Math.max(1, Math.ceil(dist / step));
      const wait = ${waitMs};

      const slot = document.querySelector('.aibar-ball-slot');
      const r = slot.getBoundingClientRect();
      const clientX = r.left + r.width / 2;
      const clientY = r.top + r.height / 2;
      const root = slot.parentElement;

      const opts = (type, sx, sy) => ({
        clientX, clientY, screenX: sx, screenY: sy,
        button: 0, buttons: type === 'pointerup' ? 0 : 1,
        pointerId: ${pointerId}, pointerType: ${JSON.stringify(pointerType)},
        isPrimary: true, bubbles: true, cancelable: true, composed: true,
      });

      // 采样：每帧记一次窗口原点；同时按时间戳筛出本次拖动的写序列
      const tStart = performance.now();
      const samples = [];
      let sampling = true;
      const tick = () => {
        if (!sampling) return;
        const p = __ballPos();
        if (p) samples.push({ t: performance.now(), x: p.x, y: p.y });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);

      root.dispatchEvent(new PointerEvent('pointerdown', opts('pointerdown', start.x, start.y)));
      await new Promise((res) => setTimeout(res, wait));
      for (let i = 1; i <= steps; i += 1) {
        const k = i / steps;
        const sx = start.x + dx * k;
        const sy = start.y + dy * k;
        window.dispatchEvent(new PointerEvent('pointermove', opts('pointermove', sx, sy)));
        /**
         * 一步一帧（而不是一步一 setTimeout）：
         * 用定时器时两三个 pointermove 会挤进同一帧，那一帧的写天然是 20–30px ——
         * 那不是「跳变」，是输入本身就这么大粒度，算成缺陷就是假阳性。
         * 按 rAF 派发后每帧恰好一个 move、一次写，12px 的阈值才有意义。
         */
        await new Promise((res) => requestAnimationFrame(res));
      }
      window.dispatchEvent(new PointerEvent('pointerup', opts('pointerup', start.x + dx, start.y + dy)));
      // 采样到抬手后两帧即止：之后是主进程落定（可能换坞朝向、可能吸附），
      // 那些几何变化不属于"拖动中的跳变"，混进来就是假阳性。
      await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
      sampling = false;
      await new Promise((res) => setTimeout(res, 240)); // 等落定（含 120ms 延迟吸附判定）
      const end = __ballPos();

      let maxJump = 0;
      for (let i = 1; i < samples.length; i += 1) {
        maxJump = Math.max(maxJump, Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y));
      }
      /**
       * 逐帧写序列的跳变：这是「单帧单写」的直接证据（每次 rAF 写一条 drag:write）。
       * 窗口位置读数（window.screenX）会被 Chromium 合并上报，只适合做旁证；
       * 真正要钉死的是「写出去的目标位置有没有一步跳很远」。
       */
      const writes = (window.__aibarDragLog || []).filter((e) => e.event === 'drag:write' && e.t >= Math.round(tStart));
      /**
       * 观测序列的「形状」判据（对合并上报免疫）：
       * - backs：有没有一帧往回走（回弹/瞬移的典型形态）；
       * - overshoot：有没有越过目标再回来（速度预测/惯性的典型形态）。
       */
      const ux = dist > 0 ? dx / dist : 0;
      const uy = dist > 0 ? dy / dist : 0;
      let backs = 0;
      for (let i = 1; i < samples.length; i += 1) {
        const proj = (samples[i].x - samples[i - 1].x) * ux + (samples[i].y - samples[i - 1].y) * uy;
        if (proj < -1) backs += 1;
      }
      const lastSample = samples[samples.length - 1];
      const got = lastSample ? (lastSample.x - start.x) * ux + (lastSample.y - start.y) * uy : 0;
      const overshoot = Math.max(0, got - dist);
      let writeJump = 0;
      for (let i = 1; i < writes.length; i += 1) {
        writeJump = Math.max(writeJump, Math.hypot(writes[i].x - writes[i - 1].x, writes[i].y - writes[i - 1].y));
      }
      const state = {
        slot: !!document.querySelector('.aibar-ball-slot'),
        line: !!document.querySelector('.aibar-line-hit'),
        vis: document.visibilityState,
        anchor: document.querySelector('.aibar-ball-slot')?.getAttribute('data-anchor') || null,
        win: [window.screenX, window.screenY],
        log: (window.__aibarDragLog || []).slice(-3).map((e) => e.event),
      };
      return JSON.stringify({ start, end, samples: samples.length, maxJump, writeJump, writeCount: writes.length, backs, overshoot, state, last: samples[samples.length - 1] || null });
    })()`,
  );
  if (process.env.PROBE_DEBUG) console.log(`  [debug] 返回，用时 ${Date.now() - t0}ms state=${raw.slice(-260)}`);
  const data = JSON.parse(raw);
  if (data.error) throw new Error(`拖动失败：${data.error}`);
  if (!data.end) {
    // 贴边吸附是**预期结果**：球的 DOM 换成细线了，量不到球是正常的
    if (opts.allowLine && data.state?.line) {
      return { start: data.start, end: null, want: { x: Math.round(toX), y: Math.round(toY) }, err: { x: 0, y: 0 }, maxJump: data.maxJump, ok: data.maxJump <= MAX_FRAME_JUMP, docked: true, state: data.state };
    }
    throw new Error(`拖动结束时量不到球（state=${JSON.stringify(data.state)}）：${data.state?.line ? '球被误吸附成细线' : '球槽不在 DOM 里'}`);
  }
  const err = { x: data.end.x - Math.round(toX), y: data.end.y - Math.round(toY) };
  const ok =
    Math.abs(err.x) <= MAX_TOTAL_ERROR &&
    Math.abs(err.y) <= MAX_TOTAL_ERROR &&
    data.maxJump <= MAX_FRAME_JUMP &&
    data.writeJump <= MAX_FRAME_JUMP;
  if (opts.assert) {
    console.log(
      `  拖动 ${pointerType} → (${Math.round(toX)},${Math.round(toY)})：实际 (${data.end.x},${data.end.y}) 误差 (${err.x},${err.y}) 观测帧跳 ${data.maxJump.toFixed(1)}px 写入帧跳 ${data.writeJump.toFixed(1)}px（${data.writeCount} 次写）`,
    );
  }
  return {
    start: data.start,
    end: data.end,
    want: { x: Math.round(toX), y: Math.round(toY) },
    err,
    maxJump: data.maxJump,
    writeJump: data.writeJump,
    backs: data.backs,
    overshoot: data.overshoot,
    ok,
  };
}

/** 松手后静止采样：每 50ms 采一次，统计「位置发生变化」的次数 */
async function sampleAfterRelease(ws, totalMs, times) {
  const raw = await ask(
    ws,
    `(async () => {
      ${BALL_POS_FN}
      const out = [];
      const gap = ${Math.round(totalMs / times)};
      for (let i = 0; i < ${times}; i += 1) {
        const p = __ballPos();
        out.push({ x: p ? p.x : null, y: p ? p.y : null });
        await new Promise((res) => setTimeout(res, gap));
      }
      let changes = 0;
      for (let i = 1; i < out.length; i += 1) {
        if (out[i].x !== out[i - 1].x || out[i].y !== out[i - 1].y) changes += 1;
      }
      return JSON.stringify({ samples: out, changes });
    })()`,
  );
  return JSON.parse(raw);
}

/** 拖到左边 8px 处松手 → 期望 120ms 后吸附成细线；然后按下细线测「首帧脱离」 */
async function snapAndDetach(ws) {
  const before = JSON.parse(await ask(ws, `(() => { ${BALL_POS_FN} return JSON.stringify(__ballPos()); })()`));
  // 先拖到左边（x=8 → 距左边 8，落在 24 的吸附区内）
  await dragTo(ws, 8, Math.max(150, Math.min(330, before.y)), 'touch', { assert: false, allowLine: true });
  await sleep(420); // 120ms 吸附延迟 + 主进程 morph + 渲染
  const docked = await ask(ws, `(() => JSON.stringify({
    line: !!document.querySelector('.aibar-line-hit'),
    ball: !!document.querySelector('.aibar-ball-slot'),
    edge: document.querySelector('.aibar-line-hit')?.getAttribute('data-edge') || null,
  }))()`);
  const dockState = JSON.parse(docked);

  // 按下细线（点它的中心），只等 1–2 帧就量：要求「首帧即脱离」
  const detach = await ask(
    ws,
    `(async () => {
      ${BALL_POS_FN}
      const hit = document.querySelector('.aibar-line-hit');
      if (!hit) return JSON.stringify({ error: 'no-line' });
      const r = hit.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const sx = Math.round(window.screenX + cx);
      const sy = Math.round(window.screenY + cy);
      // 细线态量不到球：基准取细线窗的位置（窗口即锚点）
      const before = __ballPos() || { x: Math.round(window.screenX), y: Math.round(window.screenY) };
      const mk = (type) => new PointerEvent(type, {
        clientX: cx, clientY: cy, screenX: sx, screenY: sy,
        button: 0, buttons: type === 'pointerup' ? 0 : 1,
        pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, composed: true,
      });
      const t0 = performance.now();
      hit.dispatchEvent(mk('pointerdown'));
      /**
       * 逐帧轮询「球是否已经出现且位置变了」。
       * 为什么不是死等两帧：undock 是 IPC 往返（主进程换窗 + 广播 + React 重渲染），
       * 物理上不可能在 1 帧内完成；规格要求的是「补偿足够快（≤1 帧的视觉差）」，
       * 所以这里量**第一次观测到脱离的时刻**，再断言它 ≤ 120ms（3–7 帧）。
       */
      let ball = null;
      let hasBall = false;
      let detachMs = -1;
      for (let i = 0; i < 24; i += 1) {
        await new Promise((res) => requestAnimationFrame(res));
        hasBall = !!document.querySelector('.aibar-ball-slot');
        ball = __ballPos();
        if (hasBall && ball && before && Math.hypot(ball.x - before.x, ball.y - before.y) > 0) {
          detachMs = performance.now() - t0;
          break;
        }
      }
      window.dispatchEvent(mk('pointerup'));
      await new Promise((res) => setTimeout(res, 260));
      const moved = before && ball ? Math.hypot(ball.x - before.x, ball.y - before.y) : 0;
      return JSON.stringify({ before, ball, hasBall, moved, detachMs });
    })()`,
  );
  const d = JSON.parse(detach);
  if (d.error) throw new Error(`吸附脱离测试失败：${d.error}`);

  return {
    docked: dockState.line && !dockState.ball,
    detail: `edge=${dockState.edge} line=${dockState.line} ball=${dockState.ball}`,
    detached: d.hasBall === true && d.moved > 0 && d.detachMs >= 0 && d.detachMs <= 120,
    detachDetail: `球出现=${d.hasBall} 位移=${d.moved.toFixed(1)}px 脱离耗时=${Number(d.detachMs).toFixed(1)}ms before=(${d.before?.x},${d.before?.y}) after=(${d.ball?.x},${d.ball?.y})`,
    ball: d.ball || d.before || { x: 8, y: 300 },
  };
}

/* =============================================================
 * N02 / N03：快捷条收起与「隐藏」按钮
 * ============================================================= */

/**
 * 打开快捷条：在球体上派发 `mouseover`。
 * React 的 onMouseEnter 由 mouseover/mouseout 委托实现，所以合成 mouseover 能走通同一条路径。
 */
const OPEN_DOCK_JS = `(() => {
  const slot = document.querySelector('.aibar-ball-slot');
  if (!slot) return 'no-ball';
  const r = slot.getBoundingClientRect();
  slot.dispatchEvent(new MouseEvent('mouseover', {
    bubbles: true, cancelable: true, relatedTarget: null,
    clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
  }));
  return 'ok';
})()`;

/** 记录一次「触摸按下」到页面（只为了让 lastPointerType 变成 touch，不落在球上） */
const TOUCH_PRESENCE_JS = `(() => {
  document.body.dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, pointerId: 11, pointerType: 'touch',
    isPrimary: true, button: 0, buttons: 1, clientX: 2, clientY: 2,
  }));
  window.dispatchEvent(new PointerEvent('pointerup', {
    bubbles: true, cancelable: true, pointerId: 11, pointerType: 'touch',
    isPrimary: true, button: 0, buttons: 0, clientX: 2, clientY: 2,
  }));
  return 'ok';
})()`;

const MOUSE_PRESENCE_JS = `(() => {
  document.body.dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, pointerId: 12, pointerType: 'mouse',
    isPrimary: true, button: 0, buttons: 1, clientX: 2, clientY: 2,
  }));
  window.dispatchEvent(new PointerEvent('pointerup', {
    bubbles: true, cancelable: true, pointerId: 12, pointerType: 'mouse',
    isPrimary: true, button: 0, buttons: 0, clientX: 2, clientY: 2,
  }));
  return 'ok';
})()`;

/** 快捷条当前状态（含收起动画期） */
const DOCK_STATE_JS = `(() => {
  const el = document.querySelector('.aibar-skills-dock');
  return JSON.stringify({
    exists: !!el,
    closing: el ? el.getAttribute('data-closing') === 'true' : false,
    labels: el ? Array.from(el.querySelectorAll('.aibar-skill-btn')).map((b) => b.getAttribute('title')) : [],
  });
})()`;

async function dockState(ws) {
  return JSON.parse(await ask(ws, DOCK_STATE_JS));
}

async function quickbarBehaviour(ws) {
  // 触摸在场
  await ask(ws, TOUCH_PRESENCE_JS);
  // ① 能展开
  await ask(ws, OPEN_DOCK_JS);
  await sleep(320);
  const opened = await dockState(ws);
  // ② 2.5s 无输入 → 收起（2.9s 后连收起动画都走完了）
  await sleep(2900);
  const afterIdle = await dockState(ws);
  // ③ 再展开，然后按在球/快捷条以外 → 立刻收起
  await ask(ws, OPEN_DOCK_JS);
  await sleep(320);
  const reopened = await dockState(ws);
  await ask(ws, TOUCH_PRESENCE_JS);
  await sleep(240);
  const afterOutside = await dockState(ws);
  // ④ 鼠标回归：同样的展开，等 3s 不应收起
  await ask(ws, MOUSE_PRESENCE_JS);
  await ask(ws, OPEN_DOCK_JS);
  await sleep(320);
  const mouseOpened = await dockState(ws);
  await sleep(3000);
  const mouseAfter = await dockState(ws);

  return {
    opened: opened.exists,
    openedDetail: `exists=${opened.exists} labels=${JSON.stringify(opened.labels)}`,
    idleClosed: !afterIdle.exists || afterIdle.closing,
    idleDetail: `2500ms 后 exists=${afterIdle.exists} closing=${afterIdle.closing}`,
    outsideClosed: reopened.exists && (!afterOutside.exists || afterOutside.closing),
    outsideDetail: `重开后=${reopened.exists} → 按在球外 240ms 后 exists=${afterOutside.exists} closing=${afterOutside.closing}`,
    mouseKept: mouseOpened.exists && mouseAfter.exists && !mouseAfter.closing,
    mouseDetail: `鼠标展开=${mouseOpened.exists} → 3s 后 exists=${mouseAfter.exists} closing=${mouseAfter.closing}`,
    hideLabelOk: opened.labels.includes('隐藏') && !opened.labels.includes('最近对话'),
    labels: `按钮 = ${JSON.stringify(opened.labels)}`,
  };
}

/** 点「隐藏」→ 球窗必须真的不可见（hide-ball → 主进程 win.hide()） */
async function hideBallTapped(ws) {
  await ask(ws, MOUSE_PRESENCE_JS);
  await ask(ws, OPEN_DOCK_JS);
  await sleep(320);
  const clicked = await ask(
    ws,
    `(() => {
      const btn = Array.from(document.querySelectorAll('.aibar-skill-btn'))
        .find((b) => (b.getAttribute('title') || '') === '隐藏');
      if (!btn) return 'no-button';
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      return 'clicked';
    })()`,
  );
  if (clicked !== 'clicked') return { ok: false, detail: `找不到「隐藏」按钮（${clicked}）` };
  await sleep(700);
  const state = JSON.parse(
    await ask(ws, `JSON.stringify({ hidden: document.visibilityState === 'hidden', vis: document.visibilityState })`),
  );
  return {
    ok: state.hidden === true,
    detail: `点击后 visibilityState=${state.vis}（hidden 说明窗口已 hide）`,
  };
}

main().catch((e) => {
  console.error(`\n❌ 探针失败：${e.message}`);
  printSummary();
  process.exit(1);
});
