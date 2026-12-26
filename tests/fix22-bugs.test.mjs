/**
 * fix22 回归（第二组）：修掉的**真缺陷**必须有测试守着。
 *
 * 覆盖：
 *  ① 课堂只读模式不能「谎报保存成功」；
 *  ② 悬浮球打字呼吸态必须能复位（不能卡到重启）；
 *  ③ 换服务商时旧 API Key 不得带到新服务商；
 *  ④ 「当前这节课」的口径必须统一（节次号 ≠ 数组下标）；
 *  ⑤ 图解 data-step 的解析口径必须唯一；
 *  ⑥ 删除会话失败时不得弹「已删除」撤销条；
 *  ⑦ 命令面板的「当前模型」标记必须随设置刷新。
 *
 * 运行：npm run build 后 node --test tests/fix22-bugs.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const nodeRequire = createRequire(import.meta.url);
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const dist = (rel) => nodeRequire(path.join(root, 'dist-electron', rel));

const schedule = dist('shared/schedule-current.js');
const providers = dist('shared/providers.js');
const diagram = dist('shared/diagram-svg.js');

/* ============================================================
   ④ 当前这节课：节次号 ≠ 数组下标
   ============================================================ */
test('当前科目：按 states 的 current 取，不受节次号跳号影响', () => {
  // 节次号 1/2/5，正在上第 5 节物理 —— today[4] 是 undefined
  const st = {
    states: ['done', 'done', 'current'],
    today: [
      { index: 1, subject: 'chinese' },
      { index: 2, subject: 'math' },
      { index: 5, subject: 'physics' },
    ],
    currentIndex: 5,
  };
  assert.equal(schedule.currentSubjectOf(st), 'physics');
  // 旧口径 today[currentIndex-1] = today[4] = undefined → 取不到
  assert.equal(st.today[st.currentIndex - 1], undefined);
});

test('当前科目：节次号整体偏移时不会取到别的节', () => {
  // today.index = 2/3/4（整体偏移 1），正在上数学（第 3 节）
  const st = {
    states: ['done', 'current', 'upcoming'],
    today: [
      { index: 2, subject: 'chinese' },
      { index: 3, subject: 'math' },
      { index: 4, subject: 'physics' },
    ],
    currentIndex: 3,
  };
  assert.equal(schedule.currentSubjectOf(st), 'math');
});

test('当前科目：课间（states 里没有 current）返回 null，不返回上一节课', () => {
  // 课间时 currentIndex 仍留着上一节课的值（主进程不会清零）
  const st = {
    states: ['done', 'done'],
    today: [
      { index: 1, subject: 'chinese' },
      { index: 2, subject: 'math' },
    ],
    currentIndex: 1,
  };
  assert.equal(schedule.currentSubjectOf(st), null, '课间不能显示上一节课的科目');
});

test('当前科目：states 与 today 长度不一致（脏数据）时按节次号兜底', () => {
  const st = {
    states: ['current'],
    today: [
      { index: 1, subject: 'chinese' },
      { index: 2, subject: 'math' },
    ],
    currentIndex: 2,
  };
  assert.equal(schedule.currentSubjectOf(st), 'math');
});

test('当前节次：与当前科目同源', () => {
  const st = {
    states: ['done', 'current'],
    today: [
      { index: 1, subject: 'chinese' },
      { index: 2, subject: 'math' },
    ],
    currentIndex: 2,
  };
  const lesson = schedule.currentLessonOf(st);
  assert.equal(lesson?.subject, 'math');
  assert.equal(lesson?.index, 2);
});

test('主进程与渲染层共用同一份实现（schedule-fallback 只转发）', () => {
  const main = read('src/main/schedule-fallback.ts');
  assert.match(main, /from '\.\.\/shared\/schedule-current'/);
  // 主进程不再自带一份判定逻辑
  const body = main.slice(main.indexOf('export function currentSubjectOf'));
  assert.match(body, /sharedCurrentSubjectOf\(st\)/);
});

test('渲染层三处取当前科目都走 shared 实现，不再按下标硬取', () => {
  const logic = read('src/renderer/features/schedule/logic.ts');
  const teach = read('src/renderer/teaching/TeachingPanel.tsx');
  const ball = read('src/renderer/components/Ball.tsx');
  assert.match(logic, /currentLessonOf\(schedule\)/);
  assert.match(teach, /currentLessonOf\(s\)/);
  assert.match(ball, /currentSubjectOf\(st\)/);
  // 旧的两处错误取法必须消失
  assert.doesNotMatch(logic, /list\[schedule\.currentIndex - 1\]/);
  assert.doesNotMatch(teach, /s\.today\[s\.currentIndex - 1\]/);
  assert.doesNotMatch(ball, /index\) === Number\(st\?\.currentIndex\)/);
});

/* ============================================================
   ③ 换服务商时旧 Key 不得带走
   ============================================================ */
test('sameOrigin：同源判定（协议 + 主机 + 端口）', () => {
  assert.equal(providers.sameOrigin('https://api.deepseek.com/v1', 'https://api.deepseek.com/chat'), true);
  assert.equal(providers.sameOrigin('https://api.deepseek.com/v1', 'https://api.openai.com/v1'), false);
  assert.equal(providers.sameOrigin('http://api.x.com/v1', 'https://api.x.com/v1'), false);
  assert.equal(providers.sameOrigin('https://api.x.com:8080/v1', 'https://api.x.com/v1'), false);
  // 解析失败时保守（视为不同源），宁可不共用 Key
  assert.equal(providers.sameOrigin('不是地址', 'https://a.com'), false);
  assert.equal(providers.sameOrigin('不是地址', '也不是地址'), false);
});

test('主进程与渲染层共用同一份 sameOrigin', () => {
  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /sharedSameOrigin/);
  assert.match(ai, /from '\.\.\/shared\/providers'/);
});

test('设置页换服务商预设：跨源时清空 API Key', () => {
  const ui = read('src/renderer/components/settings/ModelGroup.tsx');
  // 主模型与模态两处都要有
  const count = (ui.match(/crossOrigin/g) || []).length;
  assert.ok(count >= 6, `两处 applyProvider 都应有跨源判定，实际出现 ${count} 次`);
  assert.match(ui, /apiKey: ''/);
  assert.match(ui, /两家服务商的 Key 不通用/);
});

test('命令面板换模型：跨源时清空 API Key，同源时保留', () => {
  const cp = read('src/renderer/components/CommandPalette.tsx');
  assert.match(cp, /crossOrigin/);
  assert.match(cp, /\.\.\.\(crossOrigin \? \{ apiKey: '' \} : \{\}\)/);
});

/* ============================================================
   ① 课堂只读模式不能谎报成功
   ============================================================ */
test('课堂只读模式：拦截时抛错，调用方能走失败分支', () => {
  const store = read('src/renderer/stores/settings-store.ts');
  const block = store.slice(store.indexOf('if (cur?.classroomMode)'));
  assert.match(block, /throw new Error\(/, '拦截必须抛错，不能静默 return');
  assert.match(block, /课堂只读模式已拦截/);
});

test('课堂只读：其余 void 调用点都补了 catch，不产生 unhandled rejection', () => {
  for (const f of [
    'src/renderer/components/CommandPalette.tsx',
    'src/renderer/components/Onboarding.tsx',
  ]) {
    const src = read(f);
    const calls = src.match(/void useSettingsStore\.getState\(\)\.set\([^;]*\);/g) || [];
    for (const c of calls) {
      assert.match(c, /\.catch\(/, `${f} 里的 set 调用必须有 catch：${c}`);
    }
  }
});

/* ============================================================
   ② 打字呼吸态必须能复位
   ============================================================ */
test('Composer：清空输入 / 卸载时都要发 typing:false', () => {
  const c = read('src/renderer/components/Composer.tsx');
  // 幂等发送器：typing 状态不变时不重复广播（避免呼吸灯每次按键都闪）
  assert.match(c, /typingRef/);
  assert.match(c, /if \(typingRef\.current === typing\) return;/);
  // 三种复位时机：静默超时 / 清空输入 / 卸载
  assert.match(c, /setTimeout\(\(\) => send\(false\), 800\)/); // ① 静默超时
  assert.match(c, /if \(!input\) \{\s*\n\s*send\(false\);/); // ② 清空输入
  assert.match(c, /useEffect\(\s*\(\) => \(\) => \{[\s\S]{0,300}ball-typing', typing: false/); // ③ 卸载兜底
  // cleanup 只清定时器，**不得**再发一次 false（否则每敲一个字闪一次呼吸灯）
  const cleanup = c.match(/return \(\) => clearTimeout\(t\);/);
  assert.ok(cleanup, '主 effect 的 cleanup 应只 clearTimeout');
  assert.doesNotMatch(
    c,
    /clearTimeout\(t\);\s*\n\s*window\.aibar\.window\.command/,
    'cleanup 里不应再无条件发 typing:false',
  );
});

/* ============================================================
   ⑤ 图解 data-step 解析口径唯一
   ============================================================ */
test('parseStepValue：只认 ≥1 的整数', () => {
  assert.equal(diagram.parseStepValue('1'), 1);
  assert.equal(diagram.parseStepValue('12'), 12);
  assert.equal(diagram.parseStepValue('0'), null);
  assert.equal(diagram.parseStepValue('1.5'), null);
  assert.equal(diagram.parseStepValue('-1'), null);
  assert.equal(diagram.parseStepValue('abc'), null);
  assert.equal(diagram.parseStepValue(null), null);
  assert.equal(diagram.parseStepValue(undefined), null);
});

test('svgStepValues 与 DOM 口径一致：0 与小数都不算步号', () => {
  const svg = '<svg><g data-step="0"></g><g data-step="1.5"></g><g data-step="1"></g><g data-step="2"></g></svg>';
  assert.deepEqual(diagram.svgStepValues(svg), [1, 2]);
});

test('DiagramPanel 的 DOM 可见性用同一份 parseStepValue', () => {
  const dp = read('src/renderer/components/DiagramPanel.tsx');
  assert.match(dp, /parseStepValue\(node\.getAttribute\('data-step'\)\)/);
  assert.match(dp, /if \(value == null\) continue;/);
});

/* ============================================================
   ⑥ 删除会话失败时不得弹「已删除」
   ============================================================ */
test('LiveWindow：删除失败时不弹撤销条', () => {
  const lw = read('src/renderer/components/LiveWindow.tsx');
  const fn = lw.slice(lw.indexOf('async function onDelete'));
  assert.match(fn, /const ok = await removeSession\(s\.id\);\s*\n\s*if \(!ok\) return;/);
  // 调用点要 void 化（onDelete 现在是 async）
  assert.match(lw, /onDelete=\{\(\) => void onDelete\(s\)\}/);
});

/* ============================================================
   ⑦ 命令面板「当前模型」标记要刷新
   ============================================================ */
test('CommandPalette：订阅当前模型，而不是取一次快照', () => {
  const cp = read('src/renderer/components/CommandPalette.tsx');
  assert.match(cp, /const currentModel = useSettingsStore\(\(s\) => s\.settings\?\.model\)/);
  assert.match(cp, /rootCommands, currentModel\]/);
});
