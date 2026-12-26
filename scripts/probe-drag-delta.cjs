/**
 * 精确验证拖动：移动已知距离，看球是否**精确**跟随（不多不少）。
 *
 * 为什么需要：老师报「拖动一开始就偏」（偶尔），而我前面所有改动都没有在真实指针路径上
 * 端到端验证过「位移量是否守恒」。
 *
 * 判据：把球放到屏幕中间（避免被 clamp），模拟拖动 (+60, +40)，
 * 球位必须也正好移动 (+60, +40)。差多少就是偏移量，一眼能看出。
 *
 * 用法：node scripts/probe-drag-delta.cjs <debugPort>
 */
const port = Number(process.argv[2] || 9450);

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ball = list.find((t) => t.url.includes('role=ball'));
  if (!ball) throw new Error('找不到球窗');
  const ws = new WebSocket(ball.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let seq = 0;
  const ask = (expression) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => reject(new Error('evaluate 超时')), 12000);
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
        if (m.result?.exceptionDetails) resolve(`<异常: ${m.result.exceptionDetails.text}>`);
        else resolve(m.result?.result?.value);
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });

  /** 由窗口位置 + 锚点推出球位（与 Ball.tsx 的换算口径一致） */
  const readBall = () =>
    ask(`(() => {
      const slot = document.querySelector('.aibar-ball-slot');
      if (!slot) return null;
      // 尺寸必须取 CSS 变量 --ball-size，不能用 getBoundingClientRect()：
      // 拖动/悬停时球有 transform: scale()，DOM 尺寸会被放大（实测 96 -> 101），
      // 拿它算球位会凭空产生 5px 的偏差，把真实结果掩盖掉。
      // 注意：本段在模板字符串里，注释不能出现反引号，否则会截断字符串。
      const size = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ball-size')) || 96;
      const anchor = slot.getAttribute('data-anchor');
      /**
       * 球位口径（与 CSS 一致，**不是居中**）：
       *   .aibar-ball-slot { left: 0 }              → 水平贴窗口左边
       *   [data-anchor='above'] { bottom: 0 }      → 垂直贴窗口底边
       * 主进程 ballWinOffset().dx 恒为 0 正是基于这个布局；
       * 我之前按「居中」推算，凭空造出一个 92px 的假偏移。
       */
      const offsetY = anchor === 'above' ? (window.outerHeight - size) : 0;
      return JSON.stringify({
        ballX: Math.round(window.screenX),
        ballY: Math.round(window.screenY + offsetY),
        winX: window.screenX, winY: window.screenY,
        winW: window.outerWidth, winH: window.outerHeight,
        anchor, size,
      });
    })()`);

  console.log('初始：', await readBall());

  /**
   * 先把球拖到屏幕中间。
   *
   * **不能用 move-ball 命令代替**：那是绕过拖动流程直接让主进程设位置，
   * 渲染层的 `ballPosRef` 不会更新（它只在 move-ball 的回话里更新）。
   * 于是下一次拖动的基准还是旧值，测出来必然是「偏 700 多像素」——
   * 那是我第一次测出的假阳性。
   */
  const cur = JSON.parse(await readBall());
  const toMidX = 768 - cur.ballX;
  const toMidY = 360 - cur.ballY;
  await ask(`
    (() => {
      const slot = document.querySelector('.aibar-ball-slot');
      const r = slot.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const root = slot.parentElement;
      const mk = (type, sx, sy, target) => (target || root).dispatchEvent(new PointerEvent(type, {
        clientX: cx, clientY: cy, screenX: sx, screenY: sy,
        button: 0, buttons: type === 'pointerup' ? 0 : 1,
        pointerId: 1, pointerType: 'mouse', isPrimary: true, isPrimary: true, bubbles: true, cancelable: true,
      }));
      const sx0 = ${cur.ballX}, sy0 = ${cur.ballY};
      mk('pointerdown', sx0, sy0);
      // 分几步走，模拟真实拖动，最后一步到达目标
      mk('pointermove', sx0 + ${toMidX} * 0.4, sy0 + ${toMidY} * 0.4, window);
      mk('pointermove', sx0 + ${toMidX} * 0.8, sy0 + ${toMidY} * 0.8, window);
      mk('pointermove', sx0 + ${toMidX}, sy0 + ${toMidY}, window);
      mk('pointerup', sx0 + ${toMidX}, sy0 + ${toMidY}, window);
      return 'moved';
    })()
  `);
  await new Promise((r) => setTimeout(r, 800));
  const before = JSON.parse(await readBall());
  console.log('移到中间后：', JSON.stringify(before));
  if (before.ballX !== 768 || before.ballY !== 360) {
    console.log(`⚠️ 期望 (768,360)，实际 (${before.ballX},${before.ballY}) —— 主进程夹取或换算有偏差`);
  }

  const DX = 60;
  const DY = 40;
  const res = await ask(`
    (() => {
      const slot = document.querySelector('.aibar-ball-slot');
      const r = slot.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const root = slot.parentElement;
      const mk = (type, sx, sy, target) => (target || root).dispatchEvent(new PointerEvent(type, {
        clientX: cx, clientY: cy, screenX: sx, screenY: sy,
        button: 0, buttons: type === 'pointerup' ? 0 : 1,
        pointerId: 1, pointerType: 'mouse', isPrimary: true, isPrimary: true, bubbles: true, cancelable: true,
      }));
      // 起点用**刚测到的真实球位**（球位口径靠左），保证 delta 可算
      const sx0 = ${before.ballX}, sy0 = ${before.ballY};
      mk('pointerdown', sx0, sy0);
      mk('pointermove', sx0 + ${DX / 2}, sy0 + ${DY / 2}, window);
      mk('pointermove', sx0 + ${DX}, sy0 + ${DY}, window);
      return 'dragged';
    })()
  `);
  console.log('拖动：', res);
  await new Promise((r) => setTimeout(r, 700));

  const after = JSON.parse(await readBall());
  console.log('拖动后：', JSON.stringify(after));

  const ddx = after.ballX - before.ballX;
  const ddy = after.ballY - before.ballY;
  console.log('');
  console.log(`鼠标移动 (+${DX}, +${DY})，球移动 (+${ddx}, +${ddy})`);
  const okX = Math.abs(ddx - DX) <= 2;
  const okY = Math.abs(ddy - DY) <= 2;
  console.log(`  X：${okX ? '✅ 精确' : `❌ 偏 ${ddx - DX}`}`);
  console.log(`  Y：${okY ? '✅ 精确' : `❌ 偏 ${ddy - DY}`}`);

  // 松手，避免留下拖动状态
  await ask(
    `(() => { const slot=document.querySelector('.aibar-ball-slot'); const r=slot.getBoundingClientRect(); window.dispatchEvent(new PointerEvent('pointerup',{clientX:r.left+r.width/2,clientY:r.top+r.height/2,screenX:${768 + DX},screenY:${360 + DY},button:0,pointerId:1,pointerType:'mouse',bubbles:true})); return 'up'; })()`,
  );
  ws.close();
}

main().catch((e) => {
  console.log('❌ 失败：', e.message);
  process.exit(1);
});
