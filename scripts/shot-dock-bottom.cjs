/**
 * 眼见为实：让应用把球贴到底部，然后**截取整个屏幕**存成 PNG。
 *
 * 为什么需要：CDP 只能读到「窗口矩形」和「DOM 是否存在」，读不到「人眼是否看得见」。
 * 老师报「底部细线看不到」，而我所有几何验证都通过（y=774、下沿 813 < 工作区 816）。
 * 那就只能把屏幕拍下来看一眼 —— 可能是被任务栏/阴影盖住，可能是太淡，也可能确实没有。
 *
 * 用法：
 *   node scripts/shot-dock-bottom.cjs <debugPort> <outPng> [top|bottom|left|right]
 */
const { app, desktopCapturer, screen } = require('electron');
const fs = require('node:fs');

const port = Number(process.argv[2] || 9440);
const out = process.argv[3] || 'dock-bottom.png';
const edge = process.argv[4] || 'bottom';

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  // 1) 先通过 CDP 让被测应用贴到指定边
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ball = list.find((t) => t.url.includes('role=ball'));
  if (!ball) throw new Error('找不到球窗');

  const ws = new WebSocket(ball.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let seq = 0;
  const ask = (expression) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => reject(new Error('evaluate 超时')), 10000);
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
        resolve(m.result?.result?.value);
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });

  const info = await ask(
    `JSON.stringify({ availH: screen.availHeight, availW: screen.availWidth, dpr: devicePixelRatio })`,
  );
  const env = JSON.parse(info);
  console.log('环境：', info);

  // 沿边中心取工作区中点，placement 就用它
  const placement =
    edge === 'top' || edge === 'bottom'
      ? { x: Math.round(env.availW / 2), y: edge === 'top' ? 4 : env.availH - 4 }
      : { x: edge === 'left' ? 4 : env.availW - 4, y: Math.round(env.availH / 2) };

  await ask(
    `window.aibar.window.command({cmd:'dock-ball', edge:${JSON.stringify(edge)}, placement:${JSON.stringify(placement)}}).then(()=>'ok').catch(e=>'err:'+e.message)`,
  );
  await new Promise((r) => setTimeout(r, 700));
  console.log('已贴边：', edge, JSON.stringify(placement), '→', await ask('JSON.stringify({y:screenY,h:outerHeight,edge:document.querySelector(".aibar-line-hit")?.getAttribute("data-edge")})'));
  ws.close();

  // 2) 截整个屏幕
  const d = screen.getPrimaryDisplay();
  const sf = d.scaleFactor;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(d.bounds.width * sf), height: Math.round(d.bounds.height * sf) },
  });
  if (!sources.length) throw new Error('没有屏幕源');
  fs.writeFileSync(out, sources[0].thumbnail.toPNG());
  console.log(`已截图：${out}（${sources[0].thumbnail.getSize().width}×${sources[0].thumbnail.getSize().height} 物理像素）`);
  app.quit();
}).catch((e) => {
  console.log('❌ 失败：', e.message);
  app.quit();
});
