/**
 * 真机验证：把球依次贴到四条边，读回窗口在屏幕上的实际位置。
 *
 * 用法：
 *   1) 先启动应用并开调试端口：
 *      AiBAR.exe --remote-debugging-port=9366 --user-data-dir=%TEMP%\aibar-probe
 *   2) node scripts/probe-dock.cjs 9366
 *
 * 为什么必须真机：贴边几何只在纯函数层测过（computeLineWindowRect 的返回值），
 * 但**窗口最终落在屏幕哪里**取决于 Electron 的 setBounds + Windows 的 DPI 取整。
 * 老师报的「贴到屏幕最底部细线没出现」只能在真实窗口上复现。
 */
const port = Number(process.argv[2] || 9366);

async function main() {
  let list = null;
  for (let i = 0; i < 24; i += 1) {
    try {
      list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (list.length > 0) break;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  const ball = (list || []).find((t) => t.url.includes('role=ball'));
  if (!ball) {
    console.log('❌ 找不到球窗');
    process.exit(1);
  }

  const ws = new WebSocket(ball.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let seq = 0;
  const ask = (expression) =>
    new Promise((resolve, reject) => {
      const id = ++seq; // CDP 的 id 必须是数字
      const timer = setTimeout(() => reject(new Error('evaluate 超时')), 8000);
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
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });

  const env = await ask(
    `JSON.stringify({
      dpr: devicePixelRatio,
      inner: [innerWidth, innerHeight],
      screen: [screen.width, screen.height],
      avail: [screen.availWidth, screen.availHeight],
    })`,
  );
  console.log('环境：', env);

  const cases = [
    { edge: 'top', placement: { x: 760, y: 4 } },
    { edge: 'bottom', placement: { x: 760, y: 1030 } },
    { edge: 'left', placement: { x: 4, y: 500 } },
    { edge: 'right', placement: { x: 1910, y: 500 } },
  ];

  for (const c of cases) {
    await ask(
      `window.aibar.window.command({cmd:'dock-ball', edge:${JSON.stringify(c.edge)}, placement:${JSON.stringify(c.placement)}}).then(()=>'ok').catch(e=>'err:'+e.message)`,
    );
    await new Promise((r) => setTimeout(r, 400));
    const got = await ask(
      `JSON.stringify({
        screenX, screenY,
        screenLeft, screenTop,
        inner: [innerWidth, innerHeight],
        outer: [outerWidth, outerHeight],
      })`,
    );
    // 窗口下/右边缘 = screenY + outerHeight
    const parsed = typeof got === 'string' ? JSON.parse(got) : got;
    if (parsed && parsed.screenY != null) {
      parsed.bottomEdge = parsed.screenY + (parsed.outer?.[1] ?? 0);
      parsed.rightEdge = parsed.screenX + (parsed.outer?.[0] ?? 0);
    }
    console.log(`\n[${c.edge}] placement(${c.placement.x},${c.placement.y})`);
    console.log('  ', JSON.stringify(parsed));
  }

  ws.close();
}

main().catch((e) => {
  console.log('❌ 失败：', e.message);
  process.exit(1);
});
