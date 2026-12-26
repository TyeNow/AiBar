/**
 * 真机冒烟检查：连 CDP 看渲染层是否真的渲染出了内容。
 *
 * 为什么需要这个：单元测试跑的是纯函数与 mock，**从没真的启动过应用**。
 * V1.0.0-alpha 首次真机启动时就发现过渲染进程崩溃（后确认是环境 GPU 因素）。
 * 这个脚本是唯一能证明「窗口真的建了、React 真的渲染了」的手段。
 *
 * 用法：先启动应用并带 --remote-debugging-port=9xxx，再 node scripts/smoke-check.mjs 9xxx
 */
const port = process.argv[2] || '9339';

const EXPRESSIONS = {
  rootLen: 'document.getElementById("root") ? document.getElementById("root").innerHTML.length : -1',
  ballCount: 'document.querySelectorAll("[class*=aibar-ball]").length',
  lineCount: 'document.querySelectorAll("[class*=line]").length',
  rootClass: 'document.getElementById("root") && document.getElementById("root").firstElementChild ? document.getElementById("root").firstElementChild.className : "(empty)"',
  bodyText: '(document.body.innerText || "").slice(0, 40)',
};

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('WebSocket 连不上'));
  });
  let seq = 0;
  const ask = (expression) => new Promise((resolve, reject) => {
    // CDP 的 id 必须是**数字**（用字符串时 Chrome 不会回响应，只会静默超时）
    const id = ++seq;
    const timer = setTimeout(() => reject(new Error(`evaluate 超时: ${expression.slice(0, 40)}`)), 10000);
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
        resolve(`<异常: ${m.result.exceptionDetails.text}>`);
      } else {
        resolve(m.result?.result?.value);
      }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  });
  return { ask, close: () => ws.close() };
}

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
  if (!list || list.length === 0) {
    console.log('❌ 连不上 CDP：应用可能没起来');
    process.exit(1);
  }

  console.log(`CDP 目标数：${list.length}`);
  for (const t of list) {
    console.log(`  · ${(t.url.match(/role=(\w+)/) || [, t.url])[1]}`);
  }

  let bad = 0;
  for (const role of ['ball', 'live']) {
    const t = list.find((x) => x.url.includes(`role=${role}`));
    if (!t) {
      console.log(`\n[${role}] ❌ 窗口不存在`);
      bad += 1;
      continue;
    }
    const { ask, close } = await connect(t.webSocketDebuggerUrl);
    const rootLen = await ask(EXPRESSIONS.rootLen);
    const ballCount = await ask(EXPRESSIONS.ballCount);
    const rootClass = await ask(EXPRESSIONS.rootClass);
    const bodyText = await ask(EXPRESSIONS.bodyText);
    close();
    const ok = typeof rootLen === 'number' && rootLen > 100;
    console.log(`\n[${role}] ${ok ? '✅' : '❌'} root.innerHTML = ${rootLen} 字符`);
    console.log(`      首元素 class: ${rootClass}`);
    console.log(`      ball 元素数: ${ballCount}`);
    console.log(`      可见文本: ${JSON.stringify(bodyText)}`);
    if (!ok) bad += 1;
  }
  console.log(bad === 0 ? '\n✅ 冒烟通过' : `\n❌ 有 ${bad} 个窗口渲染异常`);
  process.exit(bad === 0 ? 0 : 1);
}

main().catch((e) => {
  console.log('❌ 冒烟脚本异常：', e.message);
  process.exit(1);
});
