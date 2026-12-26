#!/usr/bin/env node
/**
 * 图解面板真机自动化探针 —— 注入一份「标记全齐」的 SVG，用真实鼠标事件点一圈，断言 DOM。
 *
 * 为什么必须真机：这三类交互（滚轮缩放 / 拖动平移 / 动点帧 / 拆件 / 图层）全部是
 * 「事件 → DOM 属性」的链路，单测只能测纯函数，测不到「监听器挂在哪、事件冒泡到不到、
 * 点完 React 有没有重渲染」。人眼验证一次要开应用、等模型、手点，关机前根本来不及。
 *
 * 用法（两条命令都要先起应用，且必须带 --inspect，否则注入不进真事件）：
 *
 *   1) 起一个独立配置的应用（开发态）：
 *        unset ELECTRON_RUN_AS_NODE
 *        ./node_modules/electron/dist/electron.exe . \
 *          --remote-debugging-port=9377 --inspect=9378 \
 *          --user-data-dir="C:\Users\你\AppData\Local\Temp\aibar-probe"
 *      （已安装版同理：release-Valpha-3/win-unpacked/AiBAR.exe 后面跟同样的参数）
 *
 *   2) 跑探针：
 *        node scripts/diagram-probe.cjs                     # 默认 9377 / 9378
 *        node scripts/diagram-probe.cjs --port 9377 --main-port 9378
 *        node scripts/diagram-probe.cjs --keep              # 跑完不自动关面板
 *
 * 为什么注入要 `--inspect`（主进程调试口）：
 *   面板只由「主进程广播 aibar:diagram:ready」这一条路挂载（Ball.tsx:1459 订阅），
 *   而 preload 的 window.aibar 是 contextBridge 暴露的**不可写**对象
 *   （实测 Object.getOwnPropertyDescriptor(window,'aibar').writable === false），
 *   渲染层既拿不到 ipcRenderer 也改不了 window.on，所以「纯前端伪造一个事件」这条路是死的。
 *   只能连主进程 inspector，用 webContents.send 发一条**真事件**——这也正是"广播假事件"的本意：
 *   事件是真的，内容是我们造的。
 *
 * 退出码：0 = 全部断言通过；1 = 有断言失败；2 = 面板根本没挂起来（环境问题，不是产品判定）。
 */
const { SVG, EXPECT } = require('./diagram-fixture.cjs');

// ---------------- 参数 ----------------
function argValue(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
const PORT = Number(argValue('port', 9377));
const MAIN_PORT = Number(argValue('main-port', PORT + 1));
const KEEP_PANEL = Boolean(argValue('keep', false));
const STAMP = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => console.log(...a);

// ---------------- CDP 小工具 ----------------
/**
 * 连一个调试口并返回 { send, evaluate, close }。
 * 注意：CDP 的 id **必须是数字**（字符串会让 Chrome 静默吞掉，不报错也不回包）。
 */
async function openCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('WebSocket 连接失败'));
  });
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(`${msg.error.message}（code ${msg.error.code}）`));
    else p.resolve(msg.result);
  });
  const send = (method, params = {}, timeout = 20000) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression, { awaitPromise = true } = {}) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (r?.exceptionDetails) {
      const d = r.exceptionDetails.exception?.description || r.exceptionDetails.text;
      throw new Error(`页面异常：${d}`);
    }
    return r?.result?.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

async function fetchJson(url, tries = 24, gap = 250) {
  let lastErr = null;
  for (let i = 0; i < tries; i += 1) {
    try {
      return await (await fetch(url)).json();
    } catch (e) {
      lastErr = e;
      await sleep(gap);
    }
  }
  throw new Error(`连不上 ${url}：${lastErr && lastErr.message}`);
}

/** 连渲染层：优先球窗，退化到 live 窗（球窗被点开时会短暂重载） */
async function connectRenderer() {
  const list = await fetchJson(`http://127.0.0.1:${PORT}/json/list`);
  const target = list.find((t) => t.url.includes('role=ball')) || list.find((t) => t.url.includes('role=live'));
  if (!target) throw new Error(`端口 ${PORT} 上没有 ball / live 目标（现有：${list.map((t) => t.url).join(', ')}）`);
  const cdp = await openCdp(target.webSocketDebuggerUrl);
  return { cdp, url: target.url };
}

/** 连主进程 inspector（没有就返回 null，由调用方决定降级） */
async function connectMain() {
  try {
    const list = await fetchJson(`http://127.0.0.1:${MAIN_PORT}/json/list`, 4, 200);
    if (!Array.isArray(list) || list.length === 0 || !list[0].webSocketDebuggerUrl) return null;
    return await openCdp(list[0].webSocketDebuggerUrl);
  } catch {
    return null;
  }
}

// ---------------- 注入 ----------------
/**
 * 路线 A（首选）：主进程 inspector → 把夹具写进 <userData>/aibar-files → webContents.send 真事件。
 * 走的是产品自己的链路：preload 订阅 → Ball 设 state → DiagramPanel 用 attachments.dataUrl 读文件
 * → sanitizeSvg 二次净化 → innerHTML。也就是说这条路上任何一环坏了，探针都会照出来。
 */
async function mountViaMain(main) {
  const infoRaw = await main.evaluate(
    `(() => {
      const e = process.mainModule.require('electron');
      return JSON.stringify({
        userData: e.app.getPath('userData'),
        wins: e.BrowserWindow.getAllWindows().map((w) => ({ id: w.id, url: w.webContents.getURL() })),
      });
    })()`,
  );
  const info = JSON.parse(infoRaw);
  if (!info.wins.some((w) => w.url.includes('role=ball'))) {
    throw new Error(`主进程里没有 ball 窗（现有：${info.wins.map((w) => w.url).join(', ')}）`);
  }
  const expr = `(() => {
    const fs = process.mainModule.require('fs');
    const p = process.mainModule.require('path');
    const e = process.mainModule.require('electron');
    const dir = p.join(e.app.getPath('userData'), 'aibar-files');
    fs.mkdirSync(dir, { recursive: true });
    const file = p.join(dir, 'probe-diagram-${STAMP}.svg');
    fs.writeFileSync(file, ${JSON.stringify(SVG)}, 'utf8');
    const w = e.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('role=ball'));
    if (!w) return JSON.stringify({ ok: false, reason: '找不到球窗' });
    w.webContents.send('aibar:diagram:ready', {
      subject: 'physics',
      text: '图解探针注入 ${STAMP}（不是模型生成）',
      imagePath: file,
    });
    return JSON.stringify({ ok: true, file });
  })()`;
  const r = JSON.parse(await main.evaluate(expr));
  if (!r.ok) throw new Error(r.reason);
  return r.file;
}

/**
 * 路线 B（降级）：渲染层调 request-diagram。
 * 主动模式没开时主进程会回一条「仅在理科主动模式下可用」，面板能挂起来但**没有 SVG**。
 * 只能验证「面板本身能开、失败态不白屏」，三类交互一律无法验证——探针会如实标 ⚠️。
 */
async function mountViaRequest(cdp) {
  await cdp.evaluate(`window.aibar.window.command({ cmd: 'request-diagram' }).then(() => 'ok')`);
}

/** 路线 C（降级）：面板已经在（比如老师刚开过图），直接把 .diagram-svg 的 innerHTML 换掉 */
async function mountViaDom(cdp) {
  return Boolean(
    await cdp.evaluate(
      `(() => { const host = document.querySelector('.diagram-svg'); if (!host) return false; host.innerHTML = ${JSON.stringify(SVG)}; return true; })()`,
    ),
  );
}

async function waitFor(cdp, expression, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if (await cdp.evaluate(expression)) return true;
    } catch {
      /* 面板重渲染期间偶发异常，继续等 */
    }
    await sleep(200);
  }
  return false;
}

// ---------------- 真实鼠标 ----------------
function findButtonExpr(text) {
  // 图标按钮（关闭）没有文案，只有 title/aria-label，所以三处都认
  return `(() => {
    const key = ${JSON.stringify(text)};
    const bs = [...document.querySelectorAll('.diagram-panel button')];
    const b = bs.find((x) => x.textContent.trim().includes(key) || (x.getAttribute('title') || '').includes(key) || (x.getAttribute('aria-label') || '').includes(key));
    if (!b) return null;
    const r = b.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), label: b.textContent.trim() || b.getAttribute('title') || '', disabled: !!b.disabled };
  })()`;
}

async function pointOf(cdp, text) {
  try {
    return await cdp.evaluate(findButtonExpr(text));
  } catch {
    return null;
  }
}

/** 一次完整的真实点击：moved → pressed → released（CDP Input 发出的是 trusted 事件） */
async function clickAt(cdp, pt) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'none', buttons: 0 });
  await sleep(40);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(60);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(360); // 等 React 重渲染 + CSS 过渡（translate 260ms / opacity 240ms）
}

/**
 * 按文案点按钮：先位置点击（真事件，能验出「按钮被别的元素盖住 / pointer-events:none」这类问题），
 * 位置点不到才退化成 el.click()，并在备注里写明降级——两种结果的含义完全不同。
 */
async function clickButton(cdp, text) {
  const pt = await pointOf(cdp, text);
  if (pt && !pt.disabled) {
    await clickAt(cdp, pt);
    return { ok: true, how: '真事件', label: pt.label };
  }
  const res = await cdp.evaluate(`(() => {
    const b = [...document.querySelectorAll('.diagram-panel button')].find((x) => x.textContent.trim().includes(${JSON.stringify(text)}));
    if (!b) return 'missing';
    if (b.disabled) return 'disabled';
    b.click();
    return 'clicked';
  })()`);
  await sleep(360);
  if (res === 'clicked') return { ok: true, how: 'JS click（位置点击失败，说明按钮可能被遮挡或不可见）', label: text };
  return { ok: false, how: res === 'disabled' ? '按钮 disabled' : '找不到按钮', label: text };
}

// ---------------- 断言 ----------------
const results = [];
function record(name, pass, detail) {
  results.push({ name, pass, detail });
  const mark = pass === true ? '✅' : pass === false ? '❌' : '⚠️';
  out(`${mark} ${name}\n     实际：${detail}`);
}

const num = (v) => Number.parseFloat(String(v));

/** 从 transform 里取缩放（matrix(a,b,c,d,e,f) 的 a；取不到按 1 算） */
function scaleOf(xf) {
  const t = xf?.transform || '';
  if (!t || t === 'none') {
    const s = num(xf?.scale);
    return Number.isFinite(s) && s > 0 ? s : 1;
  }
  const m = /matrix\(([^)]+)\)/.exec(t);
  if (m) {
    const parts = m[1].split(',').map(Number);
    return Math.hypot(parts[0], parts[1]) || 1;
  }
  const m3 = /matrix3d\(([^)]+)\)/.exec(t);
  if (m3) {
    const p = m3[1].split(',').map(Number);
    return Math.hypot(p[0], p[1]) || 1;
  }
  return 1;
}

/** 平移量（transform 的 e,f 或者独立的 translate 属性） */
function translateOf(xf) {
  const tr = xf?.translate || '';
  if (tr && tr !== 'none') {
    const n = tr.split(/\s+/).map(num).filter((x) => Number.isFinite(x));
    return { x: n[0] || 0, y: n[1] || 0, raw: tr };
  }
  const t = xf?.transform || '';
  const m = /matrix\(([^)]+)\)/.exec(t);
  if (m) {
    const p = m[1].split(',').map(Number);
    return { x: p[4] || 0, y: p[5] || 0, raw: t };
  }
  return { x: 0, y: 0, raw: tr || t || 'none' };
}

const READ_XF = `(() => {
  const stage = document.querySelector('.diagram-stage');
  const svg = document.querySelector('.diagram-svg');
  const pick = (el) => el ? {
    transform: getComputedStyle(el).transform,
    translate: getComputedStyle(el).translate,
    scale: getComputedStyle(el).scale,
  } : null;
  return { stage: pick(stage), svg: pick(svg) };
})()`;

async function runAssertions(cdp) {
  // ---- 1. 面板与 SVG 是否真的进来了 ----
  const dom = await cdp.evaluate(`(() => {
    const panel = document.querySelector('.diagram-panel');
    const host = document.querySelector('.diagram-svg');
    const svg = host ? host.querySelector('svg') : null;
    return {
      panel: !!panel,
      title: panel ? (panel.querySelector('.diagram-title')?.textContent || '').trim() : '',
      host: !!host,
      svg: !!svg,
      frames: svg ? [...svg.querySelectorAll('[data-frame]')].map((n) => n.getAttribute('data-frame')) : [],
      parts: svg ? [...svg.querySelectorAll('[data-part]')].map((n) => n.getAttribute('data-part')) : [],
      layers: svg ? [...svg.querySelectorAll('[data-layer]')].map((n) => n.getAttribute('data-layer')) : [],
      buttons: panel ? [...panel.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean) : [],
    };
  })()`);
  record('面板已挂载', dom.panel, dom.panel ? `标题「${dom.title}」` : '找不到 .diagram-panel');
  record(
    '夹具 SVG 已内联渲染',
    dom.svg && dom.frames.length === 3 && dom.parts.length === 2 && dom.layers.length === 3,
    `.diagram-svg=${dom.host} svg=${dom.svg}｜data-frame=${JSON.stringify(dom.frames)} data-part=${JSON.stringify(dom.parts)} data-layer=${JSON.stringify(dom.layers)}`,
  );
  if (!dom.panel || !dom.svg) {
    out('     面板按钮：', JSON.stringify(dom.buttons));
    // 没 SVG 就等于三类交互全都没法验：明确记成「无法验证」，别让汇总数字骗人
    record('帧控件存在（「最小」+「最大」）', null, '没有内联 SVG，控件不会出现');
    record('frame 与 step 控件互斥（不出上一步/下一步/自动播放）', null, '没有内联 SVG，无法判定');
    record('点「到最大」后只有 data-frame="3" 可见', null, '没有帧控件');
    record('拆件按钮出现（有 data-part）', null, '没有内联 SVG');
    record('点「拆分」后每块 translate 等于其 data-explode', null, '没有拆件按钮');
    record('点「合起」后每块 translate 回 0', null, '没有合起按钮');
    record('图层 chip 出现（读 data-label）', null, '没有内联 SVG');
    record('点「重力 G」后 F1=1、其余=0.15', null, '没有图层 chip');
    record('再点同一 chip 后三层都回 1', null, '没有图层 chip');
    record('滚轮后缩放比例变化（1×→更大）', null, '没有 .diagram-svg，无法定位坐标');
    record('拖动后平移量变化', null, '没有 .diagram-svg，无法定位坐标');
    record('双击后复位（scale≈1 且位移≈0）', null, '没有 .diagram-svg，无法定位坐标');
    return;
  }

  // ---- 2. 帧控件是否出现 ----
  const hasMin = dom.buttons.some((t) => t.includes('最小'));
  const hasMax = dom.buttons.some((t) => t.includes('最大'));
  const hasArrow = dom.buttons.some((t) => t.includes('◀') || t.includes('▶') || t.includes('←') || t.includes('→'));
  record(
    '帧控件存在（「到最小」+「到最大」）',
    hasMin && hasMax,
    `最小=${hasMin} 最大=${hasMax} 箭头=${hasArrow}｜面板按钮：${JSON.stringify(dom.buttons)}`,
  );
  // 契约：有 data-frame 就不该出现 data-step 的分步控件。
  // 注意不能拿 `.diagram-step` 这个类名判——它被「第 n/N 帧」的标签复用了（误报过一次），
  // 只能认分步专属的按钮文案。
  const stepBtns = dom.buttons.filter((t) => /上一步|下一步|自动播放|暂停步进/.test(t));
  record('frame 与 step 控件互斥（不出上一步/下一步/自动播放）', stepBtns.length === 0, `分步按钮=${JSON.stringify(stepBtns)}`);

  // ---- 3. 点「到最大」→ 只有第 3 帧可见 ----
  if (hasMax) {
    const click = await clickButton(cdp, '到最大');
    const ops = await cdp.evaluate(`(() => {
      const gs = [...document.querySelectorAll('.diagram-svg [data-frame]')];
      return gs.map((n) => ({ id: n.getAttribute('data-frame'), opacity: getComputedStyle(n).opacity, inline: n.style.opacity }));
    })()`);
    const byId = Object.fromEntries(ops.map((o) => [o.id, o]));
    const ok = byId['3'] && byId['3'].opacity === '1' && byId['2'] && byId['2'].opacity === '0' && byId['1'] && byId['1'].opacity === '0';
    record(
      '点「到最大」后只有 data-frame="3" 可见',
      ok === true,
      `${click.how}｜` + ops.map((o) => `frame${o.id}=${o.opacity}${o.inline ? `(inline:${o.inline})` : ''}`).join(' '),
    );
  } else {
    record('点「到最大」后只有 data-frame="3" 可见', null, '「到最大」按钮不存在，无法点击');
  }

  // ---- 4. 拆分 → translate 等于 data-explode ----
  const hasSplit = dom.buttons.some((t) => t.includes('拆分'));
  record('拆件按钮出现（有 data-part）', hasSplit, `按钮：${JSON.stringify(dom.buttons)}`);
  if (hasSplit) {
    const click = await clickButton(cdp, '拆分');
    const got = await cdp.evaluate(`(() => {
      const gs = [...document.querySelectorAll('.diagram-svg [data-part]')];
      return gs.map((n) => ({
        id: n.getAttribute('data-part'),
        explode: n.getAttribute('data-explode'),
        inlineTranslate: n.style.translate,
        computedTranslate: getComputedStyle(n).translate,
        transform: getComputedStyle(n).transform,
      }));
    })()`);
    const detail = got
      .map((g) => `part${g.id} data-explode="${g.explode}" → translate="${g.inlineTranslate || g.computedTranslate}"(${g.computedTranslate || '—'})`)
      .join('｜');
    let ok = got.length === EXPECT.parts.length;
    for (const g of got) {
      const want = String(g.explode || '').split(',').map(num);
      const numSrc = g.computedTranslate && g.computedTranslate !== 'none' ? g.computedTranslate : g.inlineTranslate;
      const has_ = numSrc ? String(numSrc).split(/\s+/).map(num) : [];
      if (!(Math.abs((has_[0] || 0) - want[0]) < 0.6 && Math.abs((has_[1] || 0) - want[1]) < 0.6)) ok = false;
    }
    record('点「拆分」后每块 translate 等于其 data-explode', ok, `${click.how}｜${detail}`);

    // 4b. 再点「合起」→ 位移必须回 0（不是清空内联值：清空会让过渡失效）
    const hasMerge = (await cdp.evaluate(`[...document.querySelectorAll('.diagram-panel button')].some((b) => b.textContent.trim().includes('合起'))`)) === true;
    if (hasMerge) {
      const c2 = await clickButton(cdp, '合起');
      const back = await cdp.evaluate(`(() => [...document.querySelectorAll('.diagram-svg [data-part]')].map((n) => n.style.translate || getComputedStyle(n).translate))()`);
      record(
        '点「合起」后每块 translate 回 0',
        back.every((v) => /^0(px)?(\s+0(px)?)?$/.test(String(v).trim())),
        `${c2.how}｜${JSON.stringify(back)}`,
      );
    } else {
      record('点「合起」后每块 translate 回 0', null, '没有「合起」按钮');
    }
  } else {
    record('点「拆分」后每块 translate 等于其 data-explode', null, '没有「拆分」按钮');
  }

  // ---- 5. 点图层 chip「重力 G」→ F1 亮，其余淡 ----
  const chip = dom.buttons.find((t) => t.includes('重力 G')) || null;
  record('图层 chip 出现（读 data-label）', Boolean(chip), `找到「${chip || '无'}」｜按钮：${JSON.stringify(dom.buttons)}`);
  if (chip) {
    const click = await clickButton(cdp, '重力 G');
    const ops = await cdp.evaluate(`(() => {
      const gs = [...document.querySelectorAll('.diagram-svg [data-layer]')];
      return gs.map((n) => ({ id: n.getAttribute('data-layer'), opacity: getComputedStyle(n).opacity }));
    })()`);
    const byId = Object.fromEntries(ops.map((o) => [o.id, Number(o.opacity)]));
    const others = EXPECT.layers.map((l) => l.id).filter((id) => id !== 'F1');
    const ok = byId.F1 === 1 && others.every((id) => Math.abs(byId[id] - 0.15) < 0.02);
    record(
      '点「重力 G」后 F1=1、其余=0.15',
      ok,
      `${click.how}｜` + ops.map((o) => `${o.id}=${o.opacity}`).join(' '),
    );

    // 5b. 再点同一个 chip → 恢复全部
    const click2 = await clickButton(cdp, '重力 G');
    const ops2 = await cdp.evaluate(`(() => [...document.querySelectorAll('.diagram-svg [data-layer]')].map((n) => ({ id: n.getAttribute('data-layer'), opacity: getComputedStyle(n).opacity })))()`);
    record(
      '再点同一 chip 后三层都回 1',
      ops2.every((o) => Number(o.opacity) === 1),
      `${click2.how}｜` + ops2.map((o) => `${o.id}=${o.opacity}`).join(' '),
    );
  } else {
    record('点「重力 G」后 F1=1、其余=0.15', null, '没有图层 chip');
  }

  // ---- 6. 滚轮缩放 ----
  const box = await cdp.evaluate(`(() => {
    const el = document.querySelector('.diagram-svg');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
  })()`);
  if (box) {
    // 先挂一个捕获期计数器：用来区分「事件没送到」和「送到了但面板没响应」——
    // 这两种失败的归因完全不同（前者是探针/环境问题，后者是产品缺失）。
    await cdp.evaluate(`(() => {
      if (window.__diagramProbeWheelHandler) {
        window.removeEventListener('wheel', window.__diagramProbeWheelHandler, true);
      }
      window.__diagramProbeWheel = { total: 0, trusted: 0 };
      window.__diagramProbeWheelHandler = (e) => {
        window.__diagramProbeWheel.total += 1;
        if (e.isTrusted) window.__diagramProbeWheel.trusted += 1;
      };
      window.addEventListener('wheel', window.__diagramProbeWheelHandler, true);
      return true;
    })()`);
    const before = await cdp.evaluate(READ_XF);
    let how = 'CDP Input.dispatchMouseEvent(mouseWheel)';
    for (let i = 0; i < 4; i += 1) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: box.x,
        y: box.y,
        deltaX: 0,
        deltaY: -120,
        button: 'none',
        buttons: 0,
      });
      await sleep(90);
    }
    await sleep(320);
    let after = await cdp.evaluate(READ_XF);
    const delivered = (await cdp.evaluate(`window.__diagramProbeWheel`)) || { total: 0, trusted: 0 };
    if (Math.abs(scaleOf(after.stage) - scaleOf(before.stage)) < 0.01 && Math.abs(scaleOf(after.svg) - scaleOf(before.svg)) < 0.01) {
      // 退化成脚本构造的 WheelEvent（任务书里的写法），再测一次
      how = `CDP 滚轮已送达 ${delivered.total} 次（trusted ${delivered.trusted} 次）但无变化，退化为 JS WheelEvent`;
      await cdp.evaluate(`(() => {
        const el = document.querySelector('.diagram-svg');
        const r = el.getBoundingClientRect();
        for (let i = 0; i < 3; i += 1) {
          el.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true, cancelable: true }));
        }
        return true;
      })()`);
      await sleep(360);
      after = await cdp.evaluate(READ_XF);
    }
    const s0 = scaleOf(before.stage) !== 1 ? scaleOf(before.stage) : scaleOf(before.svg);
    const s1 = scaleOf(after.stage) !== 1 ? scaleOf(after.stage) : scaleOf(after.svg);
    record(
      '滚轮后缩放比例变化（1×→更大）',
      Math.abs(s1 - s0) > 0.01,
      `${how}｜scale ${s0.toFixed(3)} → ${s1.toFixed(3)}｜stage.transform=${after.stage?.transform} svg.transform=${after.svg?.transform}`,
    );

    // ---- 7. 拖动平移 ----
    const xf0 = await cdp.evaluate(READ_XF);
    const t0 = translateOf(xf0.stage);
    const t0b = translateOf(xf0.svg);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, button: 'none', buttons: 0 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 });
    const steps = 8;
    for (let i = 1; i <= steps; i += 1) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(box.x + (70 * i) / steps),
        y: Math.round(box.y + (45 * i) / steps),
        button: 'left',
        buttons: 1,
      });
      await sleep(35);
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x + 70, y: box.y + 45, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(400);
    const xf1 = await cdp.evaluate(READ_XF);
    const t1 = translateOf(xf1.stage);
    const t1b = translateOf(xf1.svg);
    const dStage = Math.hypot(t1.x - t0.x, t1.y - t0.y);
    const dSvg = Math.hypot(t1b.x - t0b.x, t1b.y - t0b.y);
    record(
      '拖动后平移量变化',
      dStage > 2 || dSvg > 2,
      `stage ${t0.raw} → ${t1.raw}（Δ${dStage.toFixed(1)}）｜svg ${t0b.raw} → ${t1b.raw}（Δ${dSvg.toFixed(1)}）`,
    );

    // ---- 8. 双击复位（缩放 1× + 位移归零）----
    // clickCount=2 的那一对 pressed/released 才会让 Chrome 合成 dblclick
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(80);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 2 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', buttons: 0, clickCount: 2 });
    await sleep(420);
    const xf2 = await cdp.evaluate(READ_XF);
    const s2 = scaleOf(xf2.stage) !== 1 ? scaleOf(xf2.stage) : scaleOf(xf2.svg);
    const t2 = scaleOf(xf2.stage) !== 1 ? translateOf(xf2.stage) : translateOf(xf2.svg);
    record(
      '双击后复位（scale≈1 且位移≈0）',
      Math.abs(s2 - 1) < 0.02 && Math.hypot(t2.x, t2.y) < 2,
      `scale=${s2.toFixed(3)} translate=${t2.raw}｜stage=${xf2.stage?.transform} svg=${xf2.svg?.transform}`,
    );
  } else {
    record('滚轮后缩放比例变化（1×→更大）', null, '找不到 .diagram-svg，无法定位坐标');
    record('拖动后平移量变化', null, '找不到 .diagram-svg，无法定位坐标');
    record('双击后复位（scale≈1 且位移≈0）', null, '找不到 .diagram-svg，无法定位坐标');
  }
}

// ---------------- 主流程 ----------------
(async () => {
  out(`\n=== 图解面板探针 ===  渲染口 ${PORT} / 主进程口 ${MAIN_PORT}\n`);

  let renderer;
  try {
    renderer = await connectRenderer();
    out(`渲染层目标：${renderer.url}`);
  } catch (e) {
    out(`❌ 连不上渲染层：${e.message}\n   先起应用：electron . --remote-debugging-port=${PORT} --inspect=${MAIN_PORT} --user-data-dir=<临时目录>`);
    process.exit(2);
  }
  const cdp = renderer.cdp;

  // 已开着面板就不再重复注入
  const alreadyOpen = await cdp.evaluate(`Boolean(document.querySelector('.diagram-panel'))`);
  let mountHow = null;
  let mountErr = null;

  // 顺序很重要：**先试真事件（路线 A）**。
  // 面板如果已经开着（上一个探针没关、或者老师刚点开过），必须先关掉再重开：
  // 否则 React 里还是上一份图的状态，控件是旧的，断言会给出「假失败」——
  // 这一点实测踩到过：拿 step 图残留的面板去断 frame，四条全红，但产品是对的。
  const main = await connectMain();
  if (main) {
    out(`· 主进程 inspector 已连上（${MAIN_PORT}）`);
    if (alreadyOpen) {
      out('· 面板已经开着，先关掉再重新注入（避免拿上一份图的 React 状态做断言）');
      await cdp.evaluate(`(() => { const b = document.querySelector('.diagram-close'); if (b) b.click(); return true; })()`);
      await sleep(600);
    }
    try {
      const file = await mountViaMain(main);
      mountHow = '路线 A：主进程广播 aibar:diagram:ready（真事件 + 真附件加载）';
      out(`· ${mountHow}\n  夹具已写入 ${file}`);
    } catch (e) {
      mountErr = e.message;
      out(`· 路线 A 失败：${e.message}`);
    } finally {
      main.close();
    }
  } else {
    out(`· 主进程 inspector 连不上（${MAIN_PORT}）——注入真事件这条路走不通，退化为降级路线`);
  }

  if (!mountHow && alreadyOpen) {
    // 面板在、但发不了真事件：只能直塞 DOM。控件不会跟着出现，结论只能当参考。
    const injected = await mountViaDom(cdp);
    if (injected) {
      mountHow = '路线 C：DOM 直塞 .diagram-svg（⚠️ 降级：React 状态没变，控件类断言不可信）';
      out(`· ${mountHow}`);
      await sleep(300);
    }
  }

  if (!mountHow) {
    // 降级：让主进程自己回一条（没有 SVG 的结果也至少能把面板挂起来）
    try {
      await mountViaRequest(cdp);
      mountHow = '路线 B：request-diagram 降级挂载（无 SVG，仅能验面板不白屏）';
      out(`· ${mountHow}`);
    } catch (e) {
      out(`· 路线 B 也失败：${e.message}`);
    }
  }

  if (!mountHow) {
    const injected = await mountViaDom(cdp);
    if (injected) {
      mountHow = '路线 C：DOM 直塞 .diagram-svg（⚠️ 降级）';
      out(`· ${mountHow}`);
    }
  }

  if (!mountHow) {
    out(`\n❌ 面板挂不起来：所有注入路线都失败${mountErr ? `（主进程：${mountErr}）` : ''}`);
    out('   最可能的原因：应用启动时没带 --inspect=<port>，且主动模式没开，所以主进程不会广播 diagram:ready。');
    cdp.close();
    process.exit(2);
  }

  out(`\n注入路径：${mountHow}\n`);
  await waitFor(cdp, `Boolean(document.querySelector('.diagram-svg svg'))`, 9000);
  await sleep(400); // 面板挂载会 set-ball-size 420，等窗口重排完成再量坐标

  await runAssertions(cdp);

  // ---- 控制条宽度：420px 卡片里按钮多，早前实测「重画」被挤到第二行 ----
  const ctrlRaw = await cdp.evaluate(`(() => {
    const c = document.querySelector('.diagram-controls');
    if (!c) return null;
    // chips 是单独一行的图层按钮，不算进「主控制行」
    const btns = [...c.querySelectorAll('button')].filter((b) => !b.closest('.diagram-chips'));
    if (!btns.length) return null;
    const tops = new Set(btns.map((b) => Math.round(b.getBoundingClientRect().top)));
    return JSON.stringify({
      rows: tops.size,
      text: btns.map((b) => (b.textContent || '').trim()),
      overflow: c.scrollWidth > c.clientWidth + 1,
      width: Math.round(c.getBoundingClientRect().width),
    });
  })()`);
  if (!ctrlRaw) {
    record('控制条按钮排在一行（不把「重画」挤到第二行）', null, '没有 .diagram-controls');
  } else {
    const ctrl = JSON.parse(ctrlRaw);
    record(
      '控制条按钮排在一行（不把「重画」挤到第二行）',
      ctrl.rows === 1 && !ctrl.overflow,
      `行数=${ctrl.rows} 溢出=${ctrl.overflow} 宽度=${ctrl.width}px｜按钮=${JSON.stringify(ctrl.text)}`,
    );
  }

  // 收尾：把面板关掉（它会恢复球尺寸），除非 --keep
  if (!KEEP_PANEL) {
    const pt = await pointOf(cdp, '关闭图解');
    if (pt) await clickAt(cdp, pt);
    else await cdp.evaluate(`(() => { const b = document.querySelector('.diagram-close'); if (b) b.click(); return true; })()`);
    await sleep(200);
  }

  const failed = results.filter((r) => r.pass === false).length;
  const skipped = results.filter((r) => r.pass === null).length;
  out(`\n=== 汇总：${results.length} 项，通过 ${results.filter((r) => r.pass === true).length}，失败 ${failed}，无法验证 ${skipped} ===`);
  out(`注入路径：${mountHow}`);
  if (mountHow.includes('降级')) {
    out('⚠️ 本次走的是降级注入：帧 / 拆件 / 图层这三类控件由 React 状态驱动，DOM 直塞或纯文字挂载下它们本来就不会出现，');
    out('   所以上面这些 ❌ 不能当作产品判定。要判定请给应用加 --inspect=<主进程口> 再跑。');
  }
  cdp.close();
  process.exit(failed > 0 ? 1 : 0);
})().catch((e) => {
  console.log(`\n❌ 探针自身出错（不是产品判定）：${e && e.message}`);
  console.log(e && e.stack);
  process.exit(2);
});
