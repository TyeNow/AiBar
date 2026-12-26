/**
 * 端到端验证「拖到底部松手是否真的变成细线」。
 *
 * 为什么需要：`probe-dock.cjs` 是**直接调 dock-ball 命令**，绕过了吸附判定
 * （`finishPlacement` 里那串距离比较）。老师报的「底部细线还是看不到」，
 * 如果判定没触发，dock 根本没被调用，探针永远测不到。
 *
 * 做法：用合成 Pointer 事件模拟一次真实拖动（pointerdown → pointermove → pointerup），
 * 然后看球窗是否变成细线窗（尺寸从 ballSize+DOCK_H 变成 120×~38）。
 *
 * 用法：node scripts/probe-drag-bottom.cjs <debugPort>
 */
const port = Number(process.argv[2] || 9420);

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

  const before = await ask(
    `JSON.stringify({
      winY: window.screenY, winX: window.screenX,
      winH: outerHeight, winW: outerWidth,
      anchor: document.querySelector('.aibar-ball-slot')?.getAttribute('data-anchor'),
      availH: screen.availHeight,
      inner: [innerWidth, innerHeight],
    })`,
  );
  console.log('拖动前：', before);

  // 设置：确认「停靠为细线」开着（关着的话本来就不该有细线）
  const cfg = await ask(
    `window.aibar.settings.get().then(s => JSON.stringify({ dockToLine: s.dockToLine, ballSize: s.ballSize, dragDisabled: s.activeModeDisableDrag }))`,
  );
  console.log('设置：', cfg);

  /**
   * 模拟一次真实拖动：
   * - 起点 client 落在球槽中心（pressedOnBall 用 clientX/Y 判定）
   * - 起点 screenY 用「窗口 y + anchor 偏移」推算球位，保证 delta 正确
   * - 终点让球位远超工作区底，交给主进程 clamp
   */
  const result = await ask(`
    (() => {
      const slot = document.querySelector('.aibar-ball-slot');
      if (!slot) return 'NO_SLOT';
      const r = slot.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;

      // 球位（屏幕坐标）：窗口 y + 坞偏移（anchor=above 时球贴窗口底，偏移 = 窗口高 - 球高）
      const ballDom = document.querySelector('.aibar-ball');
      const ballH = ballDom ? ballDom.getBoundingClientRect().height : 96;
      const anchor = slot.getAttribute('data-anchor');
      const offsetY = anchor === 'above' ? (window.outerHeight - ballH) : 0;
      const ballY = window.screenY + offsetY;
      const ballX = window.screenX + (window.outerWidth - ballH) / 2;

      const root = slot.parentElement;
      const mk = (type, screenX, screenY, target) => {
        const ev = new PointerEvent(type, {
          clientX: cx, clientY: cy,
          screenX, screenY,
          button: 0, buttons: type === 'pointerup' ? 0 : 1,
          pointerId: 1, pointerType: 'mouse',
          bubbles: true, cancelable: true,
        });
        (target || root).dispatchEvent(ev);
      };

      mk('pointerdown', ballX, ballY);
      // 先横向移到屏幕中间，再纵向拖到底部以外。
      // 为什么必须横移：球默认在右下角，如果只动 y，判定链里 right 会先命中
      // （W - (x+objW) <= 24 成立），结果是 edge=right 而不是 bottom ——
      // 这正是我第一次测出来的假阴性。
      // 注意：这段代码在模板字符串里，注释不能出现反引号，否则会截断字符串。
      const midX = Math.round(screen.width / 2);
      mk('pointermove', ballX, ballY + 40, window);
      mk('pointermove', midX, ballY + 40, window);
      mk('pointermove', midX, ballY + 300, window);
      mk('pointermove', midX, screen.height + 50, window);
      mk('pointerup', midX, screen.height + 50, window);
      return JSON.stringify({ ballX, ballY, offsetY, anchor, startClient: [cx, cy] });
    })()
  `);
  console.log('模拟拖动：', result);

  await new Promise((r) => setTimeout(r, 900));

  const after = await ask(
    `JSON.stringify({
      winY: window.screenY, winX: window.screenX,
      winH: outerHeight, winW: outerWidth,
      inner: [innerWidth, innerHeight],
      hasLineEl: !!document.querySelector('.aibar-line-hit'),
      edge: document.querySelector('.aibar-line-hit')?.getAttribute('data-edge') ?? null,
      availH: screen.availHeight,
    })`,
  );
  console.log('拖动后：', after);

  const p = JSON.parse(after);
  const becameLine = p.inner[1] < 60 || p.hasLineEl;
  console.log('');
  console.log(becameLine ? '✅ 已变成细线' : '❌ 仍是球态 —— 底部吸附没触发');
  if (becameLine) {
    const bottom = p.winY + p.winH;
    console.log(`   细线窗：y=${p.winY} 高=${p.winH} 下沿=${bottom}（工作区底 ${p.availH}）`);
    console.log(`   越界：${bottom > p.availH ? '是（会被裁掉）' : '否'}`);
    console.log(`   data-edge：${p.edge}`);
  }
  ws.close();
}

main().catch((e) => {
  console.log('❌ 失败：', e.message);
  process.exit(1);
});
