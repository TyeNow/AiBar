/**
 * cdp.mjs —— AiBAR 真机验收用的极简 CDP（Chrome DevTools Protocol）客户端。
 *
 * 为什么要有这个文件：
 * 本轮缺陷验收原本靠临时目录（%TEMP%\aibar-cdp\）里一堆一次性的 .mjs 脚本，
 * 每次开发都要重写、命名随意、跑完就没了。这份模块把那套
 * 「WebSocket + Runtime.evaluate」的做法抽出来沉淀进仓库，作为可复用工具的底座。
 *
 * 它只做三件事，刻意不做更多：
 *   1. 连接到一个 target（渲染进程页面，或主进程的 Node inspector）；
 *   2. 在目标里求值（Runtime.evaluate，等 Promise、支持 awaitPromise）；
 *   3. 截图（Page.captureScreenshot）与「等某个元素出现/某个条件成立」。
 *
 * 刻意不引入任何依赖：Node 22 自带全局 WebSocket 与 fetch，够用了。
 *
 * ⚠️ 踩过的坑（别改）：
 *   - 本机 Bash 注入 ELECTRON_RUN_AS_NODE=1，会让 electron 退化成纯 Node 模式。
 *     这个文件不负责启动应用，但 run.mjs 启动时必须把它从子进程 env 里摘掉。
 *   - 主进程 target 是 **Node inspector**，它没有 Page 域：
 *     连上去只能 Runtime.enable，不能 Page.enable / captureScreenshot。
 *     所以这里把两件事拆成 enablePage() 与 enableRuntime() 两个方法。
 */

/** 等待若干毫秒 */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 一个 CDP 连接。
 *
 * 典型用法：
 * ```js
 * const c = new CdpClient(wsUrl, 'live');
 * await c.connect();
 * await c.enablePage();
 * const chips = await c.eval("document.querySelectorAll('.att-chip').length");
 * ```
 */
export class CdpClient {
  /**
   * @param {string} url target 的 webSocketDebuggerUrl
   * @param {string} [label] 人类可读的标签（报错时用）
   */
  constructor(url, label = 'target') {
    this.url = url;
    this.label = label;
    /** @type {WebSocket | null} */
    this.ws = null;
    this.nextId = 0;
    /** @type {Map<number, {resolve: Function, reject: Function}>} */
    this.pending = new Map();
    this.closed = false;
  }

  /**
   * 建立连接。超时或握手失败都 reject，绝不静默挂起。
   * @param {number} [timeoutMs]
   */
  async connect(timeoutMs = 15000) {
    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`[${this.label}] CDP 连接超时（${timeoutMs}ms）：${this.url}`));
      }, timeoutMs);
      try {
        this.ws = new WebSocket(this.url);
      } catch (err) {
        clearTimeout(timer);
        settled = true;
        reject(new Error(`[${this.label}] CDP 连接失败：${err instanceof Error ? err.message : String(err)}`));
        return;
      }
      this.ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      this.ws.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`[${this.label}] CDP 连接出错：${this.url}`));
      };
      this.ws.onclose = () => {
        this.closed = true;
        // 连接断了：所有在途请求立刻失败，避免调用方干等
        for (const [, entry] of this.pending) {
          entry.reject(new Error(`[${this.label}] CDP 连接已关闭`));
        }
        this.pending.clear();
      };
      this.ws.onmessage = (event) => this.#onMessage(event);
    });
    return this;
  }

  /** @param {MessageEvent} event */
  #onMessage(event) {
    let msg;
    try {
      msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
    } catch {
      return; // 非 JSON 的消息直接忽略（不该出现）
    }
    if (typeof msg.id !== 'number') return; // 事件（无 id）不参与请求-响应配对
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    if (msg.error) {
      entry.reject(new Error(`[${this.label}] CDP ${msg.error.message ?? '未知错误'}`));
    } else {
      entry.resolve(msg.result ?? {});
    }
  }

  /**
   * 发一条 CDP 命令。
   * @param {string} method
   * @param {object} [params]
   * @param {number} [timeoutMs]
   */
  send(method, params = {}, timeoutMs = 30000) {
    if (!this.ws || this.closed) {
      return Promise.reject(new Error(`[${this.label}] CDP 未连接，无法调用 ${method}`));
    }
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`[${this.label}] CDP ${method} 超时（${timeoutMs}ms）`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`[${this.label}] CDP ${method} 发送失败：${err instanceof Error ? err.message : String(err)}`));
      }
    });
  }

  /**
   * 渲染进程页面专用：开 Page + Runtime 两个域。
   * 主进程 Node inspector **不能**调这个（没有 Page 域）。
   */
  async enablePage() {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
  }

  /** 任何 target 都能用：只开 Runtime 域 */
  async enableRuntime() {
    await this.send('Runtime.enable');
  }

  /**
   * 在目标里求值，返回值（按值序列化）。
   * 表达式抛异常时 reject，并把异常摘要带进错误信息——排查时能直接看到是
   * 「window.aibar 不存在」还是「业务断言失败」。
   *
   * @param {string} expression
   * @param {{awaitPromise?: boolean}} [options]
   */
  async eval(expression, options = {}) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: options.awaitPromise !== false,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const d = result.exceptionDetails;
      const text =
        d.exception?.description ?? d.exception?.value?.message ?? d.text ?? '未知异常';
      throw new Error(`[${this.label}] 求值抛异常：${String(text).split('\n')[0]}`);
    }
    return result.result?.value;
  }

  /**
   * 截图存盘（仅渲染进程页面可用）。
   * @param {string} filePath
   * @returns {Promise<string>} 落盘路径
   */
  async screenshot(filePath) {
    const result = await this.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
    });
    const data = result.data;
    if (!data) throw new Error(`[${this.label}] 截图失败：返回体里没有 data`);
    const { writeFile, mkdir } = await import('node:fs/promises');
    const { dirname } = await import('node:path');
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, Buffer.from(data, 'base64'));
    return filePath;
  }

  /**
   * 轮询一个表达式，直到它满足条件。
   *
   * @param {string} expression 在目标里求值的表达式
   * @param {{timeoutMs?: number, intervalMs?: number, until?: (value: any) => boolean}} [options]
   * @returns {Promise<{found: boolean, value: any}>} 超时返回 found=false，并带上最后一次的值
   */
  async waitForExpression(expression, options = {}) {
    const { timeoutMs = 10000, intervalMs = 250 } = options;
    const until = options.until ?? ((value) => Boolean(value));
    const deadline = Date.now() + timeoutMs;
    let value;
    for (;;) {
      try {
        value = await this.eval(expression);
      } catch {
        value = undefined; // 目标正在导航/重载时求值会失败，等下一轮
      }
      if (until(value)) return { found: true, value };
      if (Date.now() >= deadline) return { found: false, value };
      await sleep(intervalMs);
    }
  }

  /**
   * 等某个 CSS 选择器命中至少一个元素。
   * @param {string} selector
   * @param {{timeoutMs?: number, intervalMs?: number, minCount?: number}} [options]
   */
  async waitForSelector(selector, options = {}) {
    const { minCount = 1 } = options;
    const expr = `document.querySelectorAll(${JSON.stringify(selector)}).length`;
    const res = await this.waitForExpression(expr, {
      ...options,
      until: (value) => typeof value === 'number' && value >= minCount,
    });
    return { found: res.found, count: typeof res.value === 'number' ? res.value : 0 };
  }

  /** 断开连接（关闭时会把在途请求全部 reject） */
  close() {
    try {
      this.ws?.close();
    } catch {
      /* 已经断了 */
    }
    this.closed = true;
  }
}

/**
 * 列出某个调试端口上的全部 target。
 * @param {number} port
 * @returns {Promise<Array<{type: string, url: string, webSocketDebuggerUrl: string}>>}
 */
export async function listTargets(port) {
  const base = `http://127.0.0.1:${port}`;
  for (const path of ['/json/list', '/json']) {
    try {
      const res = await fetch(`${base}${path}`);
      if (!res.ok) continue;
      const data = await res.json();
      if (Array.isArray(data)) return data;
    } catch {
      /* 端口还没起来，换下一个路径再试 */
    }
  }
  throw new Error(`连不上调试端口 ${port}`);
}

/**
 * 按窗口角色找 target。AiBAR 的 URL 形如 `aibar-file://app/index.html?role=live`。
 * @param {Array<{type: string, url: string}>} targets
 * @param {string} role
 */
export function findTargetByRole(targets, role) {
  return targets.find(
    (t) => t && t.type === 'page' && typeof t.url === 'string' && t.url.includes(`role=${role}`),
  );
}

/**
 * 找一个没人占用的高位端口。
 *
 * 为什么不用固定端口：固定端口会被别的进程占着，表现为「应用起不来 / CDP 连不上」，
 * 极难和真实缺陷区分开。这里绑定 127.0.0.1 试一下，通了就立刻关掉。
 *
 * @param {number} start
 * @param {number} end
 */
export async function pickFreePort(start, end) {
  const net = await import('node:net');
  for (let port = start; port <= end; port += 1) {
    const free = await new Promise((resolve) => {
      const server = net.createServer();
      const done = (value) => {
        server.removeAllListeners();
        try {
          server.close();
        } catch {
          /* 本来就没开 */
        }
        resolve(value);
      };
      server.once('error', () => done(false));
      server.once('listening', () => done(true));
      server.listen(port, '127.0.0.1');
    });
    if (free) return port;
  }
  throw new Error(`${start}~${end} 之间没有可用端口`);
}
