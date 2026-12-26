/**
 * checks.mjs —— AiBAR 真机验收的检查项集合。
 *
 * 每个检查项是一个导出对象：`{ id, title, async run(ctx) }`，
 * run 返回 `{ pass: boolean, detail: string }`（可另带 `status` / `manual` 等扩展字段）。
 *
 * 这一组检查项对应本轮**真实修过**的缺陷 —— 它们的作用是「挡住回归」，
 * 不是「展示功能」。每一条都写成「修前会红、修后会绿」的形式：
 *
 *   1. quote-screen-attached    —— 「引用屏幕」截了图却没挂进 composer（修前 .att-chip 恒为 0）
 *   2. schedule-no-class-today   —— 今天没课时说「放学啦」而不是「今天没有课」，还留一条空条
 *   3. classisland-manual-phase  —— 没装 ClassIsland 时手动指定的「正在上数学」被丢弃
 *   4. schedule-reversed-lesson  —— 起止填反（10:00→09:00）撑出 23 小时的课，整天判「在上课」
 *   5. export-session-contract   —— 导出会话的返回契约必须是 string | null，不能是 undefined
 *   6. backup-secret-redaction   —— 手动导出的备份必须打码；本机自动备份必须保持明文
 *
 * 设计原则：**宁可 skip，绝不假装通过**。
 * 环境不支持（没有屏幕源、打不开原生对话框）时，标 skip 并写清人工验证方式，
 * 让人一眼知道「这条没被自动验证过」，而不是被一条绿色 PASS 骗过去。
 */

import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 验收专用的假 API Key。
 *
 * 为什么要真的写一个 Key 进去：检查项 6 要对比「手动导出的备份」与「自动备份」，
 * 只有当设置里**确实有**一个非空 Key 时，"自动备份里仍有明文" 才是有意义的断言。
 * 这把 Key 只存在于一次性的临时 userData 目录里，跑完即删，绝不会碰到用户真实配置。
 */
export const VERIFY_API_KEY = 'sk-verify-DUMMY-KEY-please-ignore-0123456789';

/* ============================================================ */
/* 结果构造器                                                     */
/* ============================================================ */

/*
 * 附加数据一律塞进 `data` 子对象，**不**平铺到结果顶层。
 * 原因：平铺的话，检查项里任何一个叫 `status` / `pass` / `detail` 的字段
 * （比如「ClassIsland 状态」正好就叫 status）会把结果本身覆盖掉——
 * 汇总表里就会出现 `[object Object]` 这种看不懂的东西，还很难查。
 */

/**
 * @param {string} detail 人话结论
 * @param {Record<string, unknown>} [data] 附加数据（进 `data` 子对象）
 */
const pass = (detail, data = {}) => ({ pass: true, status: 'pass', detail, data });

/**
 * @param {string} detail 人话结论
 * @param {Record<string, unknown>} [data] 附加数据（进 `data` 子对象）
 */
const fail = (detail, data = {}) => ({ pass: false, status: 'fail', detail, data });

/**
 * 跳过：必须写清「为什么跳」与「人工怎么验」。
 * @param {string} detail
 * @param {string} manual 人工验证方式
 * @param {Record<string, unknown>} [data] 附加数据（进 `data` 子对象）
 */
const skip = (detail, manual, data = {}) => ({
  pass: false,
  status: 'skip',
  detail,
  manual,
  data,
});

/* ============================================================ */
/* 工具                                                           */
/* ============================================================ */

/** 把任意值压成一行、限长的人话（用于 detail） */
const brief = (value, max = 160) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

/**
 * 等一个条件成立（轮询）。
 * @param {() => Promise<boolean>} probe
 * @param {number} timeoutMs
 * @param {number} intervalMs
 */
async function until(probe, timeoutMs = 15000, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await probe()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** 读一个 JSON 文件；不存在或坏了返回 null（不抛，避免检查项整体崩掉） */
async function readJsonSafe(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8'));
  } catch {
    return null;
  }
}

/* ============================================================ */
/* 检查项                                                         */
/* ============================================================ */

/**
 * ① 「引用屏幕」接上了。
 *
 * 修前的症状：主进程截了屏、把 PNG 落盘了，却**没有**广播 SHOT_READY，
 * composer 永远收不到附件 —— 用户点「引用屏幕」看着像没反应，.att-chip 恒为 0。
 */
const quoteScreenAttached = {
  id: 'quote-screen-attached',
  title: '「引用屏幕」把截图挂进实况窗 composer（.att-chip ≥ 1）',
  async run(ctx) {
    const live = await ctx.window('live');
    await live.waitForExpression('document.readyState === "complete"', { timeoutMs: 15000 });

    const before = await live.eval("document.querySelectorAll('.att-chip').length");
    await ctx.shot('live', '01-quote-screen-before');

    const quote = await live.eval(`(async () => {
      try {
        const p = await window.aibar.app.quoteScreen();
        return { ok: true, path: typeof p === 'string' ? p : null };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    })()`);

    if (!quote || quote.ok !== true) {
      return fail(`调用 quoteScreen() 直接抛错：${brief(quote?.error ?? quote)}`);
    }
    if (!quote.path) {
      // 截图本身失败（没有可用屏幕源 / 受保护黑屏）——这是环境问题，不是本次缺陷。
      // 如实标 skip，并给出人工验证方式，绝不假装通过。
      return skip(
        'quoteScreen() 返回 null：本机没有可用的屏幕源（截图失败），无法验证附件是否挂上',
        '在有显示器的桌面上手动运行 AiBAR → 点「引用屏幕」→ 看实况窗输入框上方是否出现截图 chip；' +
          '或用 node scripts/verify/run.mjs --only quote-screen-attached 在有显示器的会话里重跑。',
        { beforeChips: before },
      );
    }

    const appeared = await live.waitForExpression(
      "document.querySelectorAll('.att-chip').length",
      { timeoutMs: 12000, intervalMs: 300, until: (n) => typeof n === 'number' && n > 0 },
    );
    const after = appeared.value ?? 0;
    await ctx.shot('live', '01-quote-screen-after');

    const chips = await live.eval(
      "[...document.querySelectorAll('.att-chip')].map(e => (e.innerText || '').replace(/\\s+/g, ' ').trim()).join(' | ')",
    );

    if (!appeared.found || after < 1) {
      return fail(
        `截图已生成（${brief(quote.path)}），但实况窗 .att-chip 数量仍是 ${after}（调用前 ${before}）——` +
          'SHOT_READY 没有被 composer 消费，附件没挂上',
        { beforeChips: before, afterChips: after },
      );
    }
    return pass(
      `quoteScreen() 返回 ${brief(path.basename(quote.path))}，.att-chip 由 ${before} 变为 ${after}` +
        `（${brief(chips, 40)}）`,
      { beforeChips: before, afterChips: after },
    );
  },
};

/**
 * ② 「今天没课」文案 + 不留空条。
 *
 * 修前的症状：主进程在今天一节都没有时也给 phase='after-school'，
 * 渲染层于是永远走「放学啦」分支——周末早上打开课表说「今天的课都上完了」，纯误导；
 * 而且顶栏还留一条只有状态点的空条（.sched-nowbar）。
 */
const scheduleNoClassToday = {
  id: 'schedule-no-class-today',
  title: '今天没课 → 空态说「今天没有课」，且不留空条（.sched-nowbar = 0）',
  async run(ctx) {
    const settings = await ctx.window('settings');
    // 选一个「不是今天」的星期，保证今天确实一节课都没有
    // （需求写的是「只有周一」，这里取「今天的后一天」以适配任意运行日）。
    const today = new Date().getDay();
    const otherDay = (today + 1) % 7;

    await settings.eval(
      `window.aibar.settings.set(${JSON.stringify({
        schedule: {
          enabled: true,
          lessons: [
            {
              id: 'verify-day-1',
              index: 1,
              start: '08:00',
              end: '08:45',
              subject: 'chinese',
              className: '',
              topic: '',
              weekday: otherDay,
            },
            {
              id: 'verify-day-2',
              index: 2,
              start: '08:55',
              end: '09:40',
              subject: 'math',
              className: '',
              topic: '',
              weekday: otherDay,
            },
          ],
        },
      })}).then(() => 'ok')`,
    );

    // 切到「课堂模式」页（课表面板在 ClassIslandGroup 里）
    const clicked = await settings.eval(`(() => {
      const btn = [...document.querySelectorAll('.settings-nav button.nav-item')]
        .find((x) => /课堂模式/.test(x.textContent || ''));
      if (!btn) return 'nav-not-found';
      btn.click();
      return 'clicked';
    })()`);
    if (clicked === 'nav-not-found') {
      return fail('设置窗里找不到「课堂模式」导航项（.settings-nav button.nav-item），课表面板无法打开');
    }

    // 等空态渲染出来（设置回流 + SCHEDULE_CHANGED 广播都要时间）
    const empty = await settings.waitForSelector('.sched-empty-title', { timeoutMs: 15000 });
    if (!empty.found) {
      await ctx.shot('settings', '02-no-class-today-not-found');
      return fail('等不到空态标题 .sched-empty-title（课表面板可能没渲染出来）');
    }
    // 再多等一拍，让顶栏摘要与空态同时稳定
    await new Promise((r) => setTimeout(r, 800));

    const title = await settings.eval(
      "(() => { const e = document.querySelector('.sched-empty-title'); return e ? e.innerText.trim() : ''; })()",
    );
    const sub = await settings.eval(
      "(() => { const e = document.querySelector('.sched-empty-sub'); return e ? e.innerText.trim() : ''; })()",
    );
    const nowbarCount = await settings.eval("document.querySelectorAll('.sched-nowbar').length");
    // 把课表面板滚进视口再截图：否则截到的是「课堂模式」页顶部，看不到被验的那块
    await settings.eval(
      "(() => { const e = document.querySelector('.sched-root'); if (e) e.scrollIntoView({ block: 'start' }); return 1; })()",
    );
    await new Promise((r) => setTimeout(r, 400));
    await ctx.shot('settings', '02-no-class-today');

    if (title !== '今天没有课') {
      return fail(
        `空态标题是「${title}」，期望「今天没有课」（修前这里恒为「放学啦」；副文案：${brief(sub, 40)}）`,
        { title, sub, nowbarCount },
      );
    }
    if (nowbarCount !== 0) {
      return fail(
        `空态文案对了，但顶栏仍留了 ${nowbarCount} 条 .sched-nowbar（没话说时不该留空条）`,
        { title, nowbarCount },
      );
    }
    return pass(`空态标题「今天没有课」，.sched-nowbar 数量 0（课表只排在星期 ${otherDay}，今天 ${today}）`, {
      title,
      sub,
      nowbarCount,
    });
  },
};

/**
 * ③ 手动状态源生效。
 *
 * 修前的症状：没装 / 没启动 ClassIsland 时，`classIslandManualPhase` 与
 * `classIslandManualSubject` 被整条丢掉，status 恒为 phase='disconnected'，
 * 于是「没装 ClassIsland + 手动设了正在上数学」永远触发不了主动模式。
 */
const classislandManualPhase = {
  id: 'classisland-manual-phase',
  title: '手动状态源生效（没装 ClassIsland 时 phase/subject 不被丢弃）',
  async run(ctx) {
    const settings = await ctx.window('settings');
    await settings.eval(
      `window.aibar.settings.set(${JSON.stringify({
        classIslandManualPhase: 'on-class',
        classIslandManualSubject: 'math',
      })}).then(() => 'ok')`,
    );

    // ClassIslandClient 的轮询周期是 5s，但设置变更会立刻触发一次 refresh()；
    // 这里给足余量再判定，避免踩到竞态。
    let status = null;
    const matched = await until(async () => {
      status = await settings.eval(`(async () => {
        const s = await window.aibar.classisland.status();
        return { presence: s.presence, phase: s.phase, subject: s.subject };
      })()`);
      return status && status.phase === 'on-class' && status.subject === 'math';
    }, 20000, 500);

    await ctx.shot('settings', '03-classisland-manual-phase');

    if (!matched) {
      return fail(
        `手动设的 on-class/math 没生效，classisland.status() 返回 ${brief(status)}` +
          '（修前：没装 ClassIsland 时 phase/subject 会被丢弃，恒为 disconnected）',
        { status },
      );
    }
    return pass(
      `classisland.status() 返回 phase='${status.phase}', subject='${status.subject}'` +
        `（presence=${status.presence}：presence 只影响设置页状态点，不影响主动模式门禁）`,
      { status },
    );
  },
};

/**
 * ④ 填反的课被剔除。
 *
 * 修前的症状：主进程把「结束早于开始」一律当跨零点，10:00→09:00 被撑成一节
 * 23 小时的课，于是从早上 7 点起就一直判「正在上课」，悬浮球整夜静音。
 */
const scheduleReversedLesson = {
  id: 'schedule-reversed-lesson',
  title: '起止填反的课被剔除（今天 0 节，phase ≠ on-class）',
  async run(ctx) {
    const settings = await ctx.window('settings');
    await settings.eval(
      `window.aibar.settings.set(${JSON.stringify({
        schedule: {
          enabled: true,
          lessons: [
            {
              id: 'verify-reversed',
              index: 1,
              start: '10:00',
              end: '09:00',
              subject: 'math',
              className: '',
              topic: '',
              weekday: -1, // 每天都上：这样「被剔除」才是唯一能让今天为空的原因
            },
          ],
        },
      })}).then(() => 'ok')`,
    );

    // 设置变更会触发主进程 schedule.refresh()，等它重算完再读
    await new Promise((r) => setTimeout(r, 1500));

    const state = await settings.eval(`(async () => {
      const s = await window.aibar.schedule.get();
      return {
        todayCount: Array.isArray(s.today) ? s.today.length : -1,
        phase: s.phase,
        currentIndex: s.currentIndex,
        next: s.next ? s.next.id : null,
      };
    })()`);

    await settings.eval(
      "(() => { const e = document.querySelector('.sched-root'); if (e) e.scrollIntoView({ block: 'start' }); return 1; })()",
    );
    await new Promise((r) => setTimeout(r, 400));
    await ctx.shot('settings', '04-reversed-lesson');

    if (state.todayCount !== 0) {
      return fail(
        `填反的课没被剔除：schedule.get().today 仍有 ${state.todayCount} 节` +
          '（修前会撑出一节 23 小时的课，整天判「正在上课」）',
        { state },
      );
    }
    if (state.phase === 'on-class') {
      return fail(`填反的课被剔除了，但 phase 仍是 'on-class'（期望不是）`, { state });
    }
    return pass(
      `schedule.get() → today=${state.todayCount} 节、phase='${state.phase}'、currentIndex=${state.currentIndex}` +
        '（填反的 10:00→09:00 已剔除，没撑出 23 小时的课）',
      { state },
    );
  },
};

/**
 * ⑤ 导出契约返回路径。
 *
 * 修前的症状：`exportSession` 可能返回 undefined，调用方拿到 undefined 时
 * 既不是「落盘路径」也不是「用户取消」，UI 只能靠猜。
 * 现在契约必须是 `string | null`：保存 → 绝对路径；取消 → null；**绝不能是 undefined**。
 */
const exportSessionContract = {
  id: 'export-session-contract',
  title: '导出会话返回 string | null（不是 undefined）',
  async run(ctx) {
    const settings = await ctx.window('settings');

    if (!ctx.dialog.available) {
      return skip(
        '拿不到主进程 inspector，无法给原生「保存」对话框打桩（导出路径必然弹窗，无法自动化）',
        '手工验：在实况窗里发一条消息 → 菜单「导出为 Markdown」→ 选路径保存后看提示里有没有文件路径；' +
          '再点一次并「取消」，确认提示是「已取消」而不是空白。',
      );
    }

    const sessionId = await settings.eval(
      `(async () => {
        const s = await window.aibar.sessions.create('验收会话-' + Date.now());
        return s.id;
      })()`,
    );
    if (!sessionId) return fail('建不出验收用会话（window.aibar.sessions.create 返回空）');

    const outFile = path.join(ctx.workDir, 'session-export.md');

    // —— 分支一：用户选了路径 → 必须返回落盘路径（string）——
    await ctx.dialog.setPath(outFile);
    const saved = await settings.eval(`(async () => {
      try {
        const r = await window.aibar.app.exportSession(${JSON.stringify(sessionId)}, 'md');
        return {
          type: typeof r,
          isUndefined: r === undefined,
          isNull: r === null,
          value: typeof r === 'string' ? r : null,
        };
      } catch (e) {
        return { error: String(e) };
      }
    })()`);

    if (saved?.error) {
      return fail(`exportSession(id,'md') 抛错：${brief(saved.error)}`);
    }
    if (saved.isUndefined) {
      return fail(
        'exportSession(id,\'md\') 返回了 undefined——契约要求 string | null（落盘路径或取消）',
        { saved },
      );
    }
    if (saved.type !== 'string' || !saved.value) {
      return fail(
        `exportSession(id,'md') 选了保存路径却没有返回路径字符串（type=${saved.type}）`,
        { saved },
      );
    }
    let fileExists = false;
    try {
      await fs.access(saved.value);
      fileExists = true;
    } catch {
      fileExists = false;
    }
    if (!fileExists) {
      return fail(`exportSession 返回了路径 ${saved.value}，但该文件并不存在`, { saved });
    }

    // —— 分支二：用户取消 → 必须返回 null（同样不能是 undefined）——
    await ctx.dialog.cancel();
    const cancelled = await settings.eval(`(async () => {
      try {
        const r = await window.aibar.app.exportSession(${JSON.stringify(sessionId)}, 'md');
        return {
          type: typeof r,
          isUndefined: r === undefined,
          isNull: r === null,
        };
      } catch (e) {
        return { error: String(e) };
      }
    })()`);

    await ctx.dialog.setPath(outFile); // 复位，别影响后续检查项

    if (cancelled?.error) {
      return fail(`exportSession 取消分支抛错：${brief(cancelled.error)}`);
    }
    if (cancelled.isUndefined) {
      return fail('取消保存时 exportSession 返回了 undefined（应为 null）', { cancelled });
    }
    if (!cancelled.isNull) {
      return fail(`取消保存时 exportSession 返回 type=${cancelled.type}（应为 null）`, { cancelled });
    }

    return pass(
      `保存分支返回落盘路径（${brief(saved.value)}，文件存在），取消分支返回 null——都不是 undefined`,
      { saved, cancelled },
    );
  },
};

/**
 * ⑥ 手动导出的备份打码、自动备份保持明文。
 *
 * 修前的症状：手动「导出备份」会把语言模型 / 视觉 / 语音三处 API Key 明文写进
 * 文件；那份文件是要发给同事、传网盘的，流出去就等于把额度送人。
 * 修后：手动导出打码（Key 置空 + 备份头标 secretsRedacted），
 * 本机自动备份（只落在 userData/backups/）保持明文，恢复后 Key 直接可用。
 */
const backupSecretRedaction = {
  id: 'backup-secret-redaction',
  title: '手动导出的备份没有明文 API Key，自动备份里仍有',
  async run(ctx) {
    const settings = await ctx.window('settings');

    // 先确认设置里确实有 Key，否则「自动备份里仍有」无从谈起
    const currentKey = await settings.eval(
      `(async () => (await window.aibar.settings.get()).apiKey)()`,
    );
    if (currentKey !== ctx.verifyApiKey) {
      return fail(
        `设置里的 API Key 不是验收专用的那把（当前：${brief(currentKey, 20)}），` +
          '无法判断「明文是否还在」',
        { currentKey },
      );
    }

    // —— 手动导出（打码）——
    let manual = null;
    let manualPath = null;
    if (ctx.dialog.available) {
      const manualFile = path.join(ctx.workDir, 'manual-backup.json');
      await ctx.dialog.setPath(manualFile);
      const res = await settings.eval(`(async () => {
        try {
          const p = await window.aibar.app.exportBackup();
          return { ok: true, path: typeof p === 'string' ? p : null };
        } catch (e) {
          return { ok: false, error: String(e) };
        }
      })()`);
      if (!res?.ok) {
        return fail(`exportBackup() 抛错：${brief(res?.error ?? res)}`);
      }
      manualPath = res.path ?? manualFile;
      manual = await readJsonSafe(manualPath);
      if (!manual) {
        return fail(`手动导出的备份读不出来或不是合法 JSON：${manualPath}`);
      }
    }

    // —— 自动备份（明文）——
    const backupsDir = path.join(ctx.userDataDir, 'backups');
    let autoFile = null;
    const found = await until(async () => {
      try {
        const names = (await fs.readdir(backupsDir)).filter(
          (n) => n.startsWith('aibar-backup-') && n.endsWith('.json'),
        );
        if (!names.length) return false;
        autoFile = path.join(backupsDir, names.sort().pop());
        return true;
      } catch {
        return false;
      }
    }, 150000, 1500);
    if (!found) {
      return skip(
        `没等到自动备份产物（${backupsDir} 里一直没有 aibar-backup-*.json），` +
          '无法验证「自动备份仍保留明文」这一半',
        '在设置里打开「自动备份」→ 等待一个备份周期 → 打开 userData/backups/ 下的 ' +
          'aibar-backup-*.json，确认 settings.apiKey 是明文；而「导出备份」另存出来的 json 里 ' +
          'settings.apiKey 必须是空字符串、_aibarBackup.secretsRedacted 必须是 true。',
        { manualChecked: Boolean(manual) },
      );
    }
    const auto = await readJsonSafe(autoFile);
    if (!auto) return fail(`自动备份读不出来或不是合法 JSON：${autoFile}`);

    // —— 断言 ——
    if (!manual) {
      return skip(
        '拿不到主进程 inspector，手动导出的备份弹原生「保存」对话框，无法自动化',
        '设置 → 备份 → 「导出备份」→ 另存为 json → 打开该文件：settings.apiKey 应为空字符串，' +
          '_aibarBackup.secretsRedacted 应为 true。',
        { autoBackup: autoFile },
      );
    }

    const manualKey = manual.settings?.apiKey;
    const manualFlag = manual._aibarBackup?.secretsRedacted;
    const autoKey = auto.settings?.apiKey;

    if (manualKey !== '') {
      return fail(
        `手动导出的备份里仍有明文 API Key（settings.apiKey=${brief(manualKey, 24)}）——` +
          '这份文件会离开本机，必须打码',
        { manualPath, autoFile },
      );
    }
    if (manualFlag !== true) {
      return fail(
        `手动导出的备份头没有标 secretsRedacted（实际 ${brief(manualFlag)}），` +
          '恢复方无法知道这份备份不含 Key',
        { manualPath },
      );
    }
    if (autoKey !== ctx.verifyApiKey) {
      return fail(
        `自动备份里的 API Key 不是明文（settings.apiKey=${brief(autoKey, 24)}）——` +
          '本机自动备份应当保持明文，恢复后 Key 才能直接可用',
        { autoFile },
      );
    }

    return pass(
      `手动导出 ${brief(path.basename(manualPath))}：apiKey 已置空 + secretsRedacted=true；` +
        `自动备份 ${brief(path.basename(autoFile))}：apiKey 仍是明文`,
      { manualPath, autoFile },
    );
  },
};

/* ============================================================ */
/* 导出                                                           */
/* ============================================================ */

/**
 * 全部检查项。顺序有讲究：
 *   - ② 必须在 ④ 之前：② 要断言「今天没课」，④ 会把课表换成填反的课。
 *   - ⑥ 放在最后：它要等自动备份产物落盘（启动后约 20s）。
 */
export const checks = [
  quoteScreenAttached,
  scheduleNoClassToday,
  classislandManualPhase,
  scheduleReversedLesson,
  exportSessionContract,
  backupSecretRedaction,
];

export default checks;
