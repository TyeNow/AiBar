#!/usr/bin/env node
/**
 * settings-fix7-check.mjs —— Valpha-fix7 四项设置改动的**真实浏览器验收**。
 *
 * ## 为什么不用单测代替它
 *
 * `tests/fix7-settings.test.mjs` 验的是数据与源码结构，它证明不了两件事：
 * ① 设置页真的**画出来了**（控件在 DOM 里、位置对、能点、能拖）；
 * ② 拖滑块真的**改变了要落盘的值**（而不是只动了个数字标签）。
 * 这两件恰恰是老师反馈"没加上"的那个层面，所以单独起真 Chromium 逐项点。
 *
 * ## 一个必须讲清的坑：设置页是 draft / committed 双状态（R16）
 *
 * 拖完滑块**不会立刻**写盘——先改草稿，点「应用」才 `settings.set(patch)`。
 * 所以断言分成两段：拖完先看**页面上看得见的变化**（徽标 / data-level / 未保存计数），
 * 点「应用」后再看**真的发出去的补丁**。只断言前者会漏掉"徽标动了但补丁是空的"，
 * 只断言后者会漏掉"补丁对但老师根本看不到"。另外切分组时若草稿有未保存改动会弹二次确认，
 * 脚本必须在切页前先「应用」，否则测到的是确认框不是目标页。
 *
 * ## 十项验收
 *
 * ①「课件」在左侧导航的「课堂」分区里，且「常用」里已经没有；
 * ②「课堂」分区默认展开，「课件」不用点两下才看得到；
 * ③ 课件页：九科滑块都在、范围 0..5、拖动后徽标与 data-level 同步、应用后补丁值正确（4 与 0 双向）；
 * ④ 课件页：「九科一起设」一次写成同一档；
 * ⑤ 课件页：0–5 档说明表在页面上，六档齐全；
 * ⑥ 课堂模式页：三个新控件都在，且真的能改值 / 能调用；
 * ⑦ 打开调试模式后，危险提示与「白板一并放宽」条件渲染真的出现；
 * ⑧ 清除弹窗记忆后把主进程回的话原样上屏（不假成功）；
 * ⑨ 全程无 console error / pageerror。
 *
 * 用法：
 *   xvfb-run -a -s "-screen 0 1280x900x24" node scripts/settings-fix7-check.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DIST = path.join(ROOT, 'dist', 'renderer');
const OUT_DIR = path.resolve(ROOT, '..', 'evidence');
const CHROME = process.argv[2] || process.env.CHROME_PATH || '/usr/bin/chromium';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 失败路径也必须收摊：留着 Chromium 与 HTTP server 不关，node 进程不会退出，
 * 外层看到的就只是一次「跑了几分钟没动静」的超时——真实错因被埋掉。
 * 这两个引用只用于兜底清理，正常路径仍由 main 自己关。
 */
let browserRef = null;
let serverRef = null;

async function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.join(DIST, rel);
    if (!file.startsWith(DIST) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port };
}

async function main() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    throw new Error(`找不到构建产物 ${DIST}，请先 npm run build`);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { server, port } = await serve();
  serverRef = server;

  const headless = process.env.SETTINGS_HEADLESS !== '0';
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--window-size=1280,900',
    ],
    env: { ...process.env, LIBGL_ALWAYS_SOFTWARE: '1' },
  });
  browserRef = browser;
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });

  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  /**
   * 注入 window.aibar stub。
   *
   * 关键点：`settings.get()` 必须返回一份**结构完整**的 Settings —— 设置页会读几十个字段，
   * 少一个就在渲染时抛错（这正是"只在真浏览器里才暴露"的一类 bug）。
   * `settings.set` 必须**维护内部状态并返回合并后的全量设置**：渲染层用返回值直接覆盖
   * store（`apply(next); set({settings: next})`），若每次都从初始快照合并，
   * 第二次应用就会把第一次的改动悄悄冲掉——那是假通过。
   */
  await page.evaluateOnNewDocument(() => {
    const listeners = [];
    const writes = [];
    const base = {
      autoStart: true, closeToTray: true, clearHistoryOnQuit: false, selectionWatch: true,
      dockToLine: true, dockAutoHide: false, ballAlwaysVisible: true, liveShowInTaskbar: true,
      labDefaultExperiment: 'auto', labAutoAi: true,
      shortcuts: { live: 'Alt+Space', screenshot: 'Alt+S', quickAsk: 'Alt+Q', command: 'Alt+K' },
      aiMode: 'mock', baseUrl: '', apiKey: '', model: 'gpt-4o-mini', temperature: 0.7,
      visionApi: { baseUrl: '', apiKey: '', model: '' },
      diagramApi: { baseUrl: '', apiKey: '', model: '' },
      translateTargetLang: '中文', polishStyle: '简洁',
      theme: 'light', palette: 'amber', accent: 'ink', pageTheme: 'paper', contrast: 'normal',
      fontScale: 1, ballStyle: 'orb', ballMaterial: 'obsidian', ballSize: 56, ballOpacity: 0.9,
      ballBreathe: true, assistantName: '小助手', customSystemPrompt: '', promptTemplates: [],
      activeTemplateId: null, redactSensitive: true, classroomMode: false,
      classIslandCompat: false, activeMode: true, detectBoardEnabled: true, pptAuthorized: true,
      activeModeDisableDrag: false,
      activeSubjectModes: {},
      activeSubjectTriggers: {},
      pptRewrite: {
        bySubject: {
          chinese: 0, math: 0, english: 0, physics: 0, chemistry: 0,
          biology: 0, politics: 0, history: 0, geography: 0,
        },
        highlight: true, silent: false, allowWhenBallHidden: true,
      },
      hideRules: { duringClass: false, programs: [] },
      summaryPopover: { enabled: true, autoHideMs: 4000 },
      passiveMode: { enabled: false },
      preclassConsent: { enabled: true, leadSeconds: 120, askAgainNextLesson: false },
      debugMode: { enabled: false, includeWhiteboard: false },
      mainSubjects: [],
      classIslandHttpUrl: '', classIslandManualPhase: 'auto', classIslandManualSubject: 'auto',
      classIslandDirPath: '',
      schedule: { enabled: true, lessons: [], prepLeadMin: 10 },
      scheduleSource: 'imported',
      quietInClass: true, voiceInputEnabled: false,
      themeSchedule: { enabled: false, lightTime: '07:00', darkTime: '19:00' },
      autoBackup: { enabled: true, intervalMin: 30, keep: 10, contents: [] },
      imageGen: { enabled: false, model: '', size: '1024x1024' },
      answerStyle: {}, onboarded: true, version: 'Valpha-fix7',
    };

    const clone = (v) => JSON.parse(JSON.stringify(v));
    /** 只做一层深合并：补丁里的子树是整块替换（与主进程 mergeSettings 的口径一致） */
    const merge = (cur, patch) => {
      const next = { ...cur };
      for (const k of Object.keys(patch)) {
        const pv = patch[k];
        const cv = cur[k];
        next[k] =
          pv && typeof pv === 'object' && !Array.isArray(pv) && cv && typeof cv === 'object' && !Array.isArray(cv)
            ? merge(cv, pv)
            : pv;
      }
      return next;
    };
    let current = clone(base);

    const noop = () => () => {};
    window.__aibarWrites = writes;
    window.aibar = {
      role: 'settings',
      settings: {
        get: async () => clone(current),
        set: async (patch) => {
          writes.push(clone(patch));
          current = merge(current, patch);
          return clone(current);
        },
        onChange: (cb) => {
          listeners.push(cb);
          return () => {};
        },
      },
      /* `main.tsx` 在非轻量窗口里无条件调 useSessionStore.load()，缺了会留一条 rejection */
      sessions: {
        list: async () => [],
        get: async () => null,
        create: async () => ({}),
        remove: async () => undefined,
        onChange: noop,
      },
      messages: { list: async () => [], onChange: noop },
      app: {
        toast: async () => undefined,
        openReceiptLog: async () => 'C:/Users/t/Documents/AiBAR/rewrite-log',
        onToast: noop,
        onBackupStatus: noop,
        backupStatus: async () => null,
      },
      window: {
        command: async () => undefined,
        on: noop,
        setClickThrough: async () => undefined,
      },
      backup: { list: async () => [], restore: async () => ({ ok: false, message: '' }) },
      classisland: {
        status: async () => ({ presence: false, phase: 'disconnected', subject: null }),
        detect: async () => ({ found: false, dir: '', feasible: false, reason: 'stub', candidates: [], lessons: [] }),
        onChange: noop,
        schedule: async () => ({ enabled: true, lessons: [] }),
        setSchedule: async () => undefined,
        importSchedule: async () => ({ ok: false, lessons: [], reason: 'stub' }),
        timeLayout: async () => ({ points: [] }),
      },
      activeMode: {
        status: async () => ({
          active: false, phase: 'disconnected', subject: null, trigger: null,
          reason: '未开启主动模式', questionDetected: false,
        }),
        onChange: noop,
        diag: async () => '',
      },
      detection: {
        status: async () => ({ ppt: false, seewoWhiteboard: false, seewoVisualizer: false }),
        onChange: noop,
      },
      consent: { clearMemory: async () => '已清除：当天「已问过」记录。下一节课会重新弹。' },
      prompts: { gallery: async () => [] },
    };
  });

  await page.goto(`http://127.0.0.1:${port}/index.html?role=settings`, { waitUntil: 'networkidle0' });
  /*
   * 等根节点时必须自带诊断：之前这里只吐一句 TimeoutError，真实原因藏在 DOM 里
   * （`.settings-empty` = 设置镜像没加载成功；「界面出错了：xxx」= ErrorBoundary 接住了渲染异常）。
   * 与其猜 API 名，不如把页面自己说的话打出来。
   */
  try {
    await page.waitForSelector('.settings-root', { timeout: 15000 });
  } catch (err) {
    const diag = await page.evaluate(() => ({
      text: document.body.innerText.slice(0, 400),
      hasEmpty: !!document.querySelector('.settings-empty'),
      hasAibar: typeof window.aibar === 'object' && window.aibar !== null,
    }));
    console.error('设置页没渲染出来，页面自述：', JSON.stringify(diag, null, 2));
    if (errors.length) console.error('页面错误：', errors.slice(0, 5));
    throw err;
  }
  await sleep(300);

  /* —— ① / ② 导航：课件在「课堂」分区里 —— */
  const navInfo = await page.evaluate(() => {
    const sections = [...document.querySelectorAll('.nav-section')].map((sec) => {
      const titleEl = sec.querySelector('.nav-section-title');
      const title = (titleEl?.textContent ?? '').replace(/[▸▾\s]/g, '');
      const items = [...sec.querySelectorAll('.nav-item')]
        .map((n) => (n.textContent ?? '').trim())
        .filter((t) => t.length > 0);
      return { title, items, collapsed: !!sec.querySelector('.nav-section-toggle') };
    });
    return sections;
  });
  const classroomSec = navInfo.find((s) => s.title.includes('课堂'));
  const commonSec = navInfo.find((s) => s.title.includes('常用'));
  check(
    '① 「课件」在「课堂」分区里',
    !!classroomSec && classroomSec.items.some((t) => t === '课件'),
    classroomSec ? classroomSec.items.join(' / ') : '找不到「课堂」分区',
  );
  check(
    '① 「常用」分区里已经没有「课件」',
    !!commonSec && !commonSec.items.some((t) => t === '课件'),
    commonSec ? commonSec.items.join(' / ') : '找不到「常用」分区',
  );
  check(
    '② 「课堂」分区默认展开（不是折叠按钮）',
    !!classroomSec && !classroomSec.collapsed,
    classroomSec ? (classroomSec.collapsed ? '仍是折叠态' : '已展开') : '',
  );

  /* —— 导航与「应用」两个动作的公共封装 —— */
  const clickNav = async (label) => {
    const ok = await page.evaluate((text) => {
      const nodes = [...document.querySelectorAll('.nav-item')];
      const target = nodes.find((n) => (n.textContent ?? '').trim() === text);
      if (!target) return false;
      target.click();
      return true;
    }, label);
    await sleep(250);
    return ok;
  };
  /** 点「应用」= 把草稿真正提交给主进程；返回本次发出的补丁（没有则 null） */
  const clickApply = async () => {
    const clicked = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('.settings-actionbar .set-btn')].find((b) =>
        (b.getAttribute('title') ?? '').startsWith('保存并生效'),
      );
      if (!btn) return false;
      window.__aibarWrites.length = 0;
      btn.click();
      return true;
    });
    await sleep(400);
    if (!clicked) return null;
    return page.evaluate(() => (window.__aibarWrites ?? []).slice(-1)[0] ?? null);
  };
  /** 页面上「N 项未保存」的提示（证明草稿真的脏了，不是只改了标签） */
  const dirtyText = () =>
    page.evaluate(() => (document.querySelector('.set-actionbar-dirty')?.textContent ?? '').trim());

  const opened = await clickNav('课件');
  check('② 能从导航点进「课件」页', opened, opened ? '' : '导航项点不到');

  /* —— ③ 九科滑块 —— */
  const sliderInfo = await page.evaluate(() => {
    const sliders = [...document.querySelectorAll('input.courseware-slider')];
    return sliders.map((el) => ({
      min: el.getAttribute('min'),
      max: el.getAttribute('max'),
      step: el.getAttribute('step'),
      value: el.value,
      subject: el.getAttribute('aria-label'),
    }));
  });
  check('③ 九科滑块都在页面上', sliderInfo.length === 9, `实际 ${sliderInfo.length} 个`);
  check(
    '③ 滑块范围就是 0..5 step 1',
    sliderInfo.every((s) => s.min === '0' && s.max === '5' && s.step === '1'),
    sliderInfo.length ? `${sliderInfo[0].min}..${sliderInfo[0].max}/${sliderInfo[0].step}` : '',
  );

  /** 把某一科拖到指定档位（React 受控 input 必须走原生 setter + input 事件） */
  const dragSubject = async (subjectName, level) => {
    const ok = await page.evaluate(
      (name, val) => {
        const el = [...document.querySelectorAll('input.courseware-slider')].find((n) =>
          (n.getAttribute('aria-label') ?? '').includes(name),
        );
        if (!el) return false;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, String(val));
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      },
      subjectName,
      level,
    );
    await sleep(250);
    return ok;
  };
  const rowState = (subjectId) =>
    page.evaluate((id) => {
      const row = [...document.querySelectorAll(`[data-setting-id="${id}"]`)].pop();
      return {
        badge: (row?.querySelector('.courseware-level-badge')?.textContent ?? '').trim(),
        dataLevel: row?.getAttribute('data-level'),
        sliderValue: row?.querySelector('input.courseware-slider')?.value,
      };
    }, subjectId);

  await dragSubject('数学', 4);
  const draft4 = await rowState('pptRewrite.bySubject.math');
  check('③ 拖到 4 档：徽标变成「4 · 较大」', draft4.badge.includes('4'), `徽标「${draft4.badge}」`);
  check('③ 拖到 4 档：行上的 data-level 同步', draft4.dataLevel === '4', `实际 ${draft4.dataLevel}`);
  check('③ 拖完先变草稿（未保存计数出现）', (await dirtyText()).includes('未保存'), await dirtyText());

  const patch4 = await clickApply();
  check(
    '③ 点「应用」后真的把 math=4 提交出去（不是只动数字）',
    patch4?.pptRewrite?.bySubject?.math === 4,
    `补丁 math=${patch4?.pptRewrite?.bySubject?.math}`,
  );
  check('③ 应用后未保存计数清空', (await dirtyText()) === '', `残留「${await dirtyText()}」`);

  await dragSubject('数学', 0);
  const draft0 = await rowState('pptRewrite.bySubject.math');
  check('③ 拖回 0 档：徽标显示「不改」', draft0.badge === '不改', `实际「${draft0.badge}」`);
  const patch0 = await clickApply();
  check(
    '③ 再应用一次把 math 写回 0（双向都能存）',
    patch0?.pptRewrite?.bySubject?.math === 0,
    `补丁 math=${patch0?.pptRewrite?.bySubject?.math}`,
  );

  /* —— ④ 档位说明表 —— */
  const tierHelp = await page.evaluate(() => {
    const box = document.querySelector('.courseware-tier-help');
    const items = [...(box?.querySelectorAll('.courseware-tier-list > li') ?? [])].map((li) =>
      (li.textContent ?? '').replace(/\s+/g, ' ').trim(),
    );
    return { exists: !!box, count: items.length, items };
  });
  check('④ 页面上有 0–5 档说明表', tierHelp.exists && tierHelp.count === 6, `${tierHelp.count} 条`);
  check(
    '④ 说明表六档名称齐全',
    ['不改', '极轻', '较轻', '标准', '较大', '最大'].every((n) => tierHelp.items.join('').includes(n)),
    tierHelp.items.map((s) => s.slice(0, 8)).join(' | '),
  );
  const tierText = await page.evaluate(
    () => (document.querySelector('.courseware-tier-help')?.textContent ?? '').replace(/\s+/g, ' '),
  );
  check(
    '④ 说明表写清了两端与轴心（1 档 88 / 5 档 35 / 3 档 = 该科常规）',
    tierText.includes('88') && tierText.includes('35') && tierText.includes('3 档 = 该科的常规幅度'),
    '只写「轻/重」等于没说，老师无法判断「4 档到底多大」',
  );

  /* —— ⑤「九科一起设」 —— */
  const bulkClicked = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.courseware-bulk-btn')];
    if (btns.length === 0) return { ok: false, count: 0 };
    btns[btns.length - 1].click(); // 最后一颗 = 5 档
    return { ok: true, count: btns.length };
  });
  await sleep(250);
  const bulkBadges = await page.evaluate(() =>
    [...document.querySelectorAll('.courseware-level-badge')].map((n) => (n.textContent ?? '').trim()),
  );
  const patchBulk = await clickApply();
  const bulkApplied = Object.values(patchBulk?.pptRewrite?.bySubject ?? {});
  check('③ 页面上有「九科一起设」按钮组', bulkClicked.count >= 6, `${bulkClicked.count} 颗`);
  check(
    '③ 「九科一起设·最大」把九个徽标一次刷成 5',
    bulkBadges.length === 9 && bulkBadges.every((t) => t.includes('5')),
    bulkBadges.join(' / '),
  );
  check(
    '③ 「九科一起设」应用后九科补丁都是 5',
    bulkApplied.length === 9 && bulkApplied.every((v) => v === 5),
    `补丁值 ${JSON.stringify(bulkApplied)}`,
  );

  await page.screenshot({ path: path.join(OUT_DIR, 'fix7-settings-courseware.png') });

  /* —— ⑥ 课堂模式页 —— */
  const navClass = await clickNav('课堂模式');
  check('⑥ 能切到「课堂模式」页（草稿已清，不弹二次确认）', navClass);
  await page.waitForSelector('[data-setting-id="debugMode.enabled"]', { timeout: 8000 });

  const classroomUi = await page.evaluate(() => {
    const q = (id) => document.querySelector(`[data-setting-id="${id}"]`);
    const debug = q('debugMode.enabled');
    const askAgain = q('preclassConsent.askAgainNextLesson');
    const clear = q('preclassConsent.clearMemory');
    return {
      hasDebug: !!debug,
      hasAskAgain: !!askAgain,
      hasClear: !!clear,
      debugText: (debug?.textContent ?? '').slice(0, 40),
      askAgainText: (askAgain?.textContent ?? '').slice(0, 30),
      clearBtnText: (clear?.querySelector('button')?.textContent ?? '').trim(),
      // 关闭时不该出现「白板放宽」与提示条（条件渲染的负向断言）
      hasBoardInitially: !!q('debugMode.includeWhiteboard'),
      hasWarnInitially: !!document.querySelector('.am-debug-warn'),
    };
  });
  check('⑥ 调试模式开关在页面上', classroomUi.hasDebug, classroomUi.debugText);
  check('⑥ 拒绝后继续弹开关在页面上', classroomUi.hasAskAgain, classroomUi.askAgainText);
  check('⑥ 清除弹窗记忆按钮在页面上', classroomUi.hasClear, classroomUi.clearBtnText);
  check(
    '⑥ 调试模式默认关着时，不显示白板放宽与警示条',
    !classroomUi.hasBoardInitially && !classroomUi.hasWarnInitially,
    `board=${classroomUi.hasBoardInitially} warn=${classroomUi.hasWarnInitially}`,
  );

  /* 真点：打开调试模式（先看条件渲染，再应用） */
  await page.evaluate(() => {
    const row = document.querySelector('[data-setting-id="debugMode.enabled"]');
    row.querySelector('button[role="switch"]').click();
  });
  await sleep(250);
  const afterDebug = await page.evaluate(() => ({
    warn: !!document.querySelector('.am-debug-warn'),
    warnText: (document.querySelector('.am-debug-warn')?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 40),
    hasBoard: !!document.querySelector('[data-setting-id="debugMode.includeWhiteboard"]'),
  }));
  check('⑦ 打开后立刻出现显眼提示条', afterDebug.warn, afterDebug.warnText);
  check('⑦ 打开后出现「白板一并放宽」开关', afterDebug.hasBoard);
  const patchDebug = await clickApply();
  check(
    '⑦ 应用后 debugMode.enabled 真的写回 true',
    patchDebug?.debugMode?.enabled === true,
    JSON.stringify(patchDebug?.debugMode ?? null),
  );

  /* 真点：白板放宽（仅在调试模式开着时才存在） */
  await page.evaluate(() => {
    const row = document.querySelector('[data-setting-id="debugMode.includeWhiteboard"]');
    row.querySelector('button[role="switch"]').click();
  });
  await sleep(200);
  const patchBoard = await clickApply();
  check(
    '⑦ 白板放宽写回 includeWhiteboard=true 且没把 enabled 弄丢',
    patchBoard?.debugMode?.includeWhiteboard === true && patchBoard?.debugMode?.enabled === true,
    JSON.stringify(patchBoard?.debugMode ?? null),
  );

  /* 真点：拒绝后继续弹 */
  await page.evaluate(() => {
    const row = document.querySelector('[data-setting-id="preclassConsent.askAgainNextLesson"]');
    row.querySelector('button[role="switch"]').click();
  });
  await sleep(200);
  const patchAsk = await clickApply();
  check(
    '⑥ 打开「拒绝后下一节继续弹」写回正确',
    patchAsk?.preclassConsent?.askAgainNextLesson === true && patchAsk?.preclassConsent?.enabled === true,
    JSON.stringify(patchAsk?.preclassConsent ?? null),
  );

  /* 真点：清除弹窗记忆 → 必须把主进程回的话显示出来 */
  await page.evaluate(() => {
    const row = document.querySelector('[data-setting-id="preclassConsent.clearMemory"]');
    row.querySelector('button').click();
  });
  await sleep(400);
  const clearState = await page.evaluate(() => {
    const box = document.querySelector('.am-clear-result');
    return {
      hasBox: !!box,
      ok: !!box && box.classList.contains('is-ok'),
      text: (box?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    };
  });
  check(
    '⑧ 清除弹窗记忆后把结果原样上屏（不假成功）',
    clearState.hasBox && clearState.text.includes('已清除：当天'),
    clearState.text.slice(0, 40),
  );
  check('⑧ 结果单独成块并带成功样式（不是混在说明段落末尾）', clearState.ok, '缺 .am-clear-result.is-ok');

  await page.screenshot({ path: path.join(OUT_DIR, 'fix7-settings-classroom.png') });

  /* —— ⑨ 无错误 —— */
  check('⑨ 全程无 console error / pageerror', errors.length === 0, errors.slice(0, 3).join(' | '));

  const passed = checks.filter((c) => c.ok).length;
  const summary = { version: 'Valpha-fix7', at: new Date().toISOString(), passed, total: checks.length, checks, errors };
  fs.writeFileSync(path.join(OUT_DIR, 'fix7-settings-check.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(`\n==== ${passed}/${checks.length} 通过 ====`);
  await browser.close();
  server.close();
  if (passed !== checks.length) process.exitCode = 1;
}

main().catch(async (err) => {
  console.error('验收脚本自身失败：', err);
  // 兜底收摊：不让一次失败变成「进程挂着不退」的假超时
  try {
    await browserRef?.close();
  } catch {
    /* 已关或没起来 */
  }
  try {
    serverRef?.close();
  } catch {
    /* 同上 */
  }
  process.exitCode = 2;
});
