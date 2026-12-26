/**
 * 图解面板「眼见为实」截图：把整个主屏拍成 PNG。
 *
 * 为什么还要截图：探针能断言 DOM 的 opacity / translate / transform，
 * 但读不到「人眼看到的是不是一团糊」——图被裁掉了、白底白线、控件压在图上、
 * SVG 撑出了球窗之外，这些都只有看图才知道。
 *
 * 用法（必须用 electron 跑，不能用 node）：
 *   unset ELECTRON_RUN_AS_NODE
 *   ./node_modules/electron/dist/electron.exe scripts/diagram-shot.cjs <debugPort> <outPng>
 *
 * 例：
 *   node scripts/diagram-probe.cjs --keep           # 先把面板留在屏幕上
 *   ./node_modules/electron/dist/electron.exe scripts/diagram-shot.cjs 9377 C:/tmp/diagram.png
 *
 * 参数：
 *   argv[2]  CDP 端口（应用启动时的 --remote-debugging-port）
 *   argv[3]  输出 PNG 路径（相对路径按当前工作目录解析）
 */
const { app, desktopCapturer, screen, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const port = Number(process.argv[2] || 9377);
const out = path.resolve(process.argv[3] || 'diagram-shot.png');

app.disableHardwareAcceleration();

/** 用 CDP 问一下面板当前状态，截图前先确认「值得拍」 */
async function probePanelState() {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const ball = list.find((t) => t.url.includes('role=ball'));
    if (!ball) return { error: '端口上没有 ball 目标（应用没起或没开调试口）' };
    const ws = new WebSocket(ball.webSocketDebuggerUrl);
    await new Promise((r) => {
      ws.onopen = r;
    });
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
          if (m.result?.exceptionDetails) resolve(null);
          else resolve(m.result?.result?.value);
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
      });
    const state = await ask(`(() => {
      const p = document.querySelector('.diagram-panel');
      const host = document.querySelector('.diagram-svg');
      return JSON.stringify({
        panel: !!p,
        title: p ? (p.querySelector('.diagram-title')?.textContent || '').trim() : '',
        svg: !!host,
        svgRect: host ? (() => { const r = host.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; })() : null,
        win: [outerWidth, outerHeight],
      });
    })()`);
    ws.close();
    return state ? JSON.parse(state) : { error: 'evaluate 无返回' };
  } catch (e) {
    return { error: e.message };
  }
}

app.whenReady().then(async () => {
  const state = await probePanelState();
  if (state.error) {
    console.log(`⚠️ 读不到面板状态：${state.error}`);
  } else if (!state.panel) {
    console.log('⚠️ 球窗里没有 .diagram-panel —— 现在拍的只会是普通桌面/球，不是图解面板');
  } else {
    console.log(`面板状态：${JSON.stringify(state)}`);
  }

  const d = screen.getPrimaryDisplay();
  const sf = d.scaleFactor;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(d.bounds.width * sf), height: Math.round(d.bounds.height * sf) },
  });
  if (!sources.length) throw new Error('没有屏幕源（desktopCapturer 返回空）');

  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, sources[0].thumbnail.toPNG());
  const size = sources[0].thumbnail.getSize();
  console.log(`已截图：${out}（${size.width}×${size.height} 物理像素，缩放 ${sf}×）`);
  app.quit();
}).catch((e) => {
  console.log(`❌ 截图失败：${e.message}`);
  app.quit();
});
