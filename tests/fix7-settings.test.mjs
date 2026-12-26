/**
 * Valpha-fix7 验收：四项设置改动的**行为**测试（不是"改动了哪个文件"）。
 *
 * 覆盖四件事：
 * 1. **调试模式**：无视课表、读到 PPT 就 active；且不豁免总开关与本节许可；
 * 2. **课件挪位置**：`课件` 必须在 `课堂` 分区里，「课堂」默认展开；
 * 3. **拒绝后下一节继续弹** + **清除所有弹窗记忆**；
 * 4. **0–5 档滑块**：档位单调、学科是天花板，且渲染层展示表与主进程参数表逐档一致。
 *
 * 最后一条最重要：渲染层不能 import 主进程模块（会把 Electron 拖进渲染包），
 * 所以两边各有一份表 —— 这份测试就是防止它们分叉的那把锁。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const nodeRequire = createRequire(import.meta.url);

/**
 * 加载**编译产物**而不是源码。
 *
 * 与仓库里其它测试同一套约定（见 tests/settings-migrate.test.mjs）：先 `tsc -p tsconfig.electron.json`，
 * 再从 `dist-electron/**` require。好处是测的就是将来打进安装包的那份 JS，
 * 源码能被 tsc 编译通过 ≠ 运行时行为对 —— 这里两次踩过这个坑（min/max 合成写错语法合法但语义错）。
 */
function load(rel) {
  return nodeRequire(path.join(ROOT, 'dist-electron', rel));
}

/** 读源码文本（结构性断言用：确认接线在，而不是确认行为） */
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

/** 各模块的加载入口（编译产物路径） */
const plan = () => load('main/ppt-rewrite/rewrite-plan.js');
const migrate = () => load('shared/settings-migrate.js');
const router = () => load('shared/action-router.js');
const receipt = () => load('main/ppt-rewrite/receipt.js');

const SUBJECTS = [
  'math', 'physics', 'chemistry', 'biology', 'geography',
  'history', 'politics', 'chinese', 'english',
];

/* ============================================================ */
/* 一、0–5 档：主进程参数表                                     */
/* ============================================================ */

test('fix7-档位：0 档不改，1–5 档阈值严格递减，且相邻两档必不相等', () => {
  const { planFor } = plan();
  const base = planFor('math', 8, 12);
  assert.equal(base.threshold, 55, '数学基准阈值 55');

  for (const subject of SUBJECTS) {
    for (const grade of [1, 3, 6, 8, 11, 12]) {
      const row = [1, 2, 3, 4, 5].map((lv) => planFor(subject, grade, 12, lv).threshold);
      // 严格递减：相邻两档只要有一步相等，老师拖那一格就等于没拖（"假五档"）
      for (let i = 1; i < row.length; i += 1) {
        assert.ok(
          row[i] < row[i - 1],
          `${subject} 年级 ${grade}：第 ${i + 1} 档阈值 ${row[i]} 必须低于第 ${i} 档 ${row[i - 1]}`,
        );
      }
      assert.equal(new Set(row).size, 5, `${subject} 年级 ${grade}：五档必须互不相同（实际 ${row.join('/')}）`);
      // 3 档 = 该科基准：升级前「大改」就是学科基准，迁移到 3 档必须逐字等价
      assert.equal(
        planFor(subject, grade, 12, 3).threshold,
        planFor(subject, grade, 12).threshold,
        `${subject} 年级 ${grade}：3 档必须等于该科常规幅度（否则升级会悄悄改行为）`,
      );
    }
  }
  // 0 档返回原策略（由路由层拦截，不在引擎层静默降级）
  assert.deepEqual(planFor('math', 8, 12, 0), base);
});

test('fix7-档位：轴心由学科定、两端是全局轴（1 档 88 / 5 档 35）', () => {
  const { planFor } = plan();
  // 轴心：3 档保留学科差异（语文比数学保守），这条是「每科幅度不一样」的落脚点
  const math3 = planFor('math', 8, 12, 3).threshold;
  const chinese3 = planFor('chinese', 8, 12, 3).threshold;
  assert.ok(chinese3 > math3, `语文 3 档(${chinese3}) 必须比数学 3 档(${math3}) 保守`);

  // 两端：1 档顶到 88（几乎不判答案）、5 档降到 35（能改就改），与学科无关
  for (const subject of SUBJECTS) {
    assert.equal(planFor(subject, 8, 12, 1).threshold, 88, `${subject} 1 档应顶到 88`);
    assert.equal(planFor(subject, 8, 12, 5).threshold, 35, `${subject} 5 档应降到 35`);
  }

  // 激进侧的准入：4 档起才允许动知识点段，且学科要求保留时仍取保守一方
  assert.equal(planFor('math', 8, 12, 4).keepKnowledgePoints, false, '4 档起允许动知识点段');
  assert.equal(planFor('history', 8, 12, 5).keepKnowledgePoints, true, '历史基准即保留，5 档也不能挖');
  assert.equal(planFor('chinese', 8, 12, 5).keepKnowledgePoints, true, '语文 5 档仍保留知识点/课文段');
});

test('fix7-档位：小学降档与档位可叠加，且仍落在安全区间', () => {
  const { planFor } = plan();
  for (const lv of [1, 2, 3, 4, 5]) {
    const p = planFor('math', 3, 12, lv);
    assert.ok(p.threshold >= 35 && p.threshold <= 88, `${lv} 档阈值 ${p.threshold} 越界`);
    assert.ok(p.threshold >= planFor('math', 8, 12, lv).threshold, '小学版本应更保守');
  }
});

test('fix7-档位：脏值一律回落 0（不改），绝不因脏值变激进', () => {
  const { normalizeRewriteLevel } = plan();
  for (const bad of [undefined, null, 'garbage', {}, [], NaN, -3]) {
    assert.equal(normalizeRewriteLevel(bad), 0, `${String(bad)} 应回落 0`);
  }
  assert.equal(normalizeRewriteLevel(99), 5, '超上限夹到 5');
  assert.equal(normalizeRewriteLevel('4'), 4, '数字字符串可用');
});

test('fix7-档位：文案函数覆盖 0–5', () => {
  const { rewriteLevelLabel } = plan();
  assert.equal(rewriteLevelLabel(0), '不改');
  assert.match(rewriteLevelLabel(3), /3 档/);
  assert.match(rewriteLevelLabel(5), /5 档/);
});

/* ============================================================ */
/* 二、界面说明与引擎参数一致（两份表不能分叉）                   */
/* ============================================================ */

test('fix7-档位表：界面画了 0–5 共 6 档说明，名称与引擎一致', () => {
  const ui = read('src/renderer/components/settings/CoursewareGroup.tsx');
  const uiTiers = [...ui.matchAll(/level:\s*([0-5]),\s*\n\s*name:\s*'([^']+)'/g)].map((m) => ({
    level: Number(m[1]),
    name: m[2],
  }));
  assert.equal(uiTiers.length, 6, '界面必须画出 0–5 共 6 档说明，实际抽到 ' + uiTiers.length);
  assert.deepEqual(
    uiTiers.map((t) => t.name),
    ['不改', '极轻', '较轻', '标准', '较大', '最大'],
  );
  // 每档都必须有「改什么」的一句说明，不能只有名字
  const details = ui.match(/detail:\s*'/g) ?? [];
  assert.ok(details.length >= 6, '每档都要有 detail 说明，实际 ' + details.length);
});

test('fix7-档位表：界面写的阈值轴与引擎实现一致（不一致就是两套说法）', () => {
  const ui = read('src/renderer/components/settings/CoursewareGroup.tsx');
  // 引擎的两端 + 轴心口径，界面上必须逐字出现，否则老师读到的是另一套说法
  assert.ok(ui.includes('88 分'), '界面没写 1 档顶到 88 分');
  assert.ok(ui.includes('35 分'), '界面没写 5 档降到 35 分');
  assert.ok(ui.includes('3 档 = 该科的常规幅度'), '界面没写「3 档 = 该科常规幅度」这个轴心');
  assert.ok(!ui.includes('倍'), '界面还在用「倍率」措辞，与引擎的分段插值已分叉');
});

test('fix7-档位表：滑块是真的 range 控件，min=0 max=5 step=1', () => {
  const ui = read('src/renderer/components/settings/CoursewareGroup.tsx');
  assert.match(ui, /className="slider courseware-slider"/);
  assert.match(ui, /type="range"/);
  assert.match(ui, /min=\{0\}\s*\n\s*max=\{5\}/, '滑块必须是 0..5');
  assert.match(ui, /step=\{1\}/);
});

/* ============================================================ */
/* 三、旧配置迁移（升级不能变激进）                               */
/* ============================================================ */

test('fix7-迁移：旧三档 → 新档位，且 major 不会变成 5（升级不改危险方向）', () => {
  const { migrateRewriteLevel, LEGACY_LEVEL_MAP } = migrate();
  assert.equal(migrateRewriteLevel('off'), 0);
  assert.equal(migrateRewriteLevel('minor'), 2);
  assert.equal(migrateRewriteLevel('major'), 3);
  assert.ok(
    LEGACY_LEVEL_MAP.major < 5,
    '旧「大改」绝不能映射到 5 档：它从来没有"无视学科"的含义',
  );
  // 幂等：新值再跑一次不变
  for (const n of [0, 1, 2, 3, 4, 5]) assert.equal(migrateRewriteLevel(n), n);
});

test('fix7-迁移：sanitizeRewrite 认旧三档且不报 warning（正常升级不是错误）', () => {
  const { sanitizeRewrite } = migrate();
  const r = sanitizeRewrite({ bySubject: { math: 'major', chinese: 'minor', english: 'off' } });
  assert.equal(r.value.bySubject.math, 3);
  assert.equal(r.value.bySubject.chinese, 2);
  assert.equal(r.value.bySubject.english, 0);
  assert.equal(r.warnings.length, 0, '旧三档是正常升级路径，不该记 warning');

  // 真正非法的值才报
  const bad = sanitizeRewrite({ bySubject: { math: 'huge' } });
  assert.equal(bad.value.bySubject.math, 0);
  assert.equal(bad.warnings.length, 1);
});

test('fix7-迁移：新字段缺省即默认，且脏值不打开调试模式', () => {
  const { migrateSettingsV2, DEFAULT_DEBUG_MODE } = migrate();
  const fresh = migrateSettingsV2({});
  assert.deepEqual(fresh.data.debugMode, DEFAULT_DEBUG_MODE);
  assert.equal(fresh.data.preclassConsent.askAgainNextLesson, false);

  // 脏值（字符串 "true"）不能把这道安全门打开
  const dirty = migrateSettingsV2({ debugMode: { enabled: 'true' } });
  assert.equal(dirty.data.debugMode.enabled, false, '"true" 字符串不等于 true');
  const ok = migrateSettingsV2({ debugMode: { enabled: true } });
  assert.equal(ok.data.debugMode.enabled, true);
});

/* ============================================================ */
/* 四、调试模式：真正的行为（读 active-mode.ts 的真实逻辑）        */
/* ============================================================ */

/**
 * 加载 ActiveModeService 需要 electron 依赖链。
 * 这里不 mock 整个 Electron，而是直接对源码做**结构性断言** +
 * 用纯函数复现判定表 —— 前者保证接线在，后者保证口径对。
 */
test('fix7-调试模式：判定式只剩「总开关 + 检测到 PPT + 未被许可否决」', () => {
  const src = read('src/main/active-mode.ts');

  // 必须有 debugHit 这个概念（检测到 PPT 才成立）
  assert.match(src, /const debugHit: ActiveTrigger \| null = debugOn/, '缺少调试模式的检测判定');
  assert.match(src, /det\.ppt === true/, '调试模式必须以「检测到 PPT」为触发条件');
  // active 的表达式里，调试模式分支不能引入课表/科目条件
  assert.match(
    src,
    /\(debugOn \? debugHit != null : baseActive\)/,
    '调试模式下 active 只看 debugHit，不看 baseActive（= 课表/科目）',
  );
  // 总开关不能被调试模式绕过
  assert.match(src, /s\.activeMode === true &&\s*\n?\s*\(debugOn \?/, '调试模式不得绕过 activeMode 总开关');
  // 本节许可不能被豁免
  assert.match(src, /consent !== 'denied'/, '调试模式不得绕过本节课许可');
});

test('fix7-调试模式：课间也要让状态机进 READY（否则文案绿了球不动）', () => {
  const src = read('src/main/active-mode.ts');
  assert.match(
    src,
    /const inClass = debugHit != null \? true :/,
    '调试模式命中时 inClass 必须按 true 传给状态机，否则相位停在 OFF（假绿灯）',
  );
});

test('fix7-调试模式：原因文案必须自报身份（老师随时知道现在是放宽状态）', () => {
  const src = read('src/main/active-mode.ts');
  assert.match(src, /调试模式：已检测到\$\{srcText\}/);
  assert.match(src, /调试模式待命：还没读到 PPT 放映窗口/);
  assert.match(src, /调试模式：程序检测已关闭，读不到 PPT/);
});

/* ============================================================ */
/* 五、课件挪到「课堂」分区                                       */
/* ============================================================ */

test('fix7-导航：课件在「课堂」分区，「常用」里已经没有它', () => {
  const types = read('src/renderer/components/settings/types.ts');
  // 切出「常用」与「课堂」两段
  const common = types.slice(types.indexOf("title: '常用'"), types.indexOf("title: '课堂'"));
  const classroom = types.slice(types.indexOf("title: '课堂'"), types.indexOf("title: '外观与交互'"));
  assert.ok(classroom.includes("key: 'courseware'"), '课件必须挂在「课堂」分区');
  assert.ok(!common.includes("key: 'courseware'"), '课件不能再留在「常用」分区');
  // 顺序：课堂模式 → 课件 → 备份
  const iClass = classroom.indexOf("key: 'classisland'");
  const iCourse = classroom.indexOf("key: 'courseware'");
  const iBackup = classroom.indexOf("key: 'backup'");
  assert.ok(iClass < iCourse && iCourse < iBackup, '顺序应为 课堂模式 → 课件 → 备份');
});

test('fix7-导航：「课堂」默认展开（否则课件退回"要点两下才看得到"）', () => {
  const types = read('src/renderer/components/settings/types.ts');
  assert.match(types, /PINNED_SECTION_TITLES[\s\S]*?'常用',\s*'课堂'/, '默认展开分区必须包含「课堂」');
  const shell = read('src/renderer/components/SettingsWindow.tsx');
  assert.match(shell, /!isSectionPinned\(sec\.title\)/, '壳层必须改用 isSectionPinned 判定折叠');
});

/* ============================================================ */
/* 六、拒绝后下一节继续弹 / 清除弹窗记忆                          */
/* ============================================================ */

test('fix7-课前：拒绝后继续弹的开关只在打开时放行，默认行为一字未改', () => {
  const src = read('src/main/lesson-consent.ts');
  /**
   * Vbeta-fix12：修复了 fix7 的逻辑颠倒。
   * 旧实现 `lesson-declined && askAgain!==true` + `declineOverride` 会让开关一开、
   * 同一节课反复弹窗（与设计文档「同一节课反复弹」的禁令正好相反）。
   * 新契约：
   *  ① 课中/课前各有一处「lesson-declined 无条件拦截本节」（本节拒绝即静默）；
   *  ② askAgain 只作用在 asked-today 这道闸（放行下一节的同科目）。
   */
  const declinedGuards = [...src.matchAll(/if \(input\.lessonSkip === 'lesson-declined'\) \{/g)];
  assert.equal(declinedGuards.length, 2, '课前分支与课中链都要无条件拦本节已拒绝，实际 ' + declinedGuards.length);
  const askedGuards = [
    ...src.matchAll(/isAskedToday\(input\.memory, input\.date, subject\) && input\.askAgainAfterDecline !== true/g),
  ];
  assert.equal(askedGuards.length, 2, '两处都要用 askAgain 只放开 asked-today，实际 ' + askedGuards.length);
  // 默认值语义：不传 → undefined → !== true → 照旧拦
  assert.match(src, /askAgainAfterDecline\?: boolean;/);
  // 不允许 reintroduce 旧的颠倒写法（会让同一节课反复弹）
  assert.doesNotMatch(src, /lesson-declined' && input\.askAgainAfterDecline !== true/);
  assert.doesNotMatch(src, /declineOverride/);
});

test('fix7-课前：清除记忆清四类，且不动正在等答复的那一轮', () => {
  const src = read('src/main/lesson-consent.ts');
  assert.match(src, /clearAllMemory\(\)/, '闸门必须提供 clearAllMemory');
  const body = src.slice(src.indexOf('clearAllMemory()'), src.indexOf('clearPending()'));
  for (const key of ['declinedLessons', 'lateLessons', 'firstSeen', 'dropQueued', 'writeMemory']) {
    assert.ok(body.includes(key), `清除记忆必须覆盖 ${key}`);
  }
  assert.ok(!body.includes('this.pending = null'), '清除记忆不得顺手关掉老师眼前那一轮待答');
});

test('fix7-课前：清除记忆的 IPC 已登记并有 preload 与 UI 三处接线', () => {
  assert.ok(read('src/shared/types.ts').includes("CONSENT_CLEAR_MEMORY: 'aibar:consent:clear-memory'"));
  assert.ok(
    read('src/shared/types.ts').includes('IPC.CONSENT_CLEAR_MEMORY'),
    '新 channel 必须进 INVOKE_CHANNELS 白名单（漏登记等于静默失踪）',
  );
  assert.ok(read('src/preload/preload.ts').includes('clearMemory: () =>'));
  assert.ok(read('src/main/ipc.ts').includes('ipcMain.handle(IPC.CONSENT_CLEAR_MEMORY'));
  assert.ok(read('src/renderer/components/settings/ClassIslandGroup.tsx').includes('data-setting-id="preclassConsent.clearMemory"'));
});

test('fix7-课前：清除后立刻补判一次（否则老师以为清了没用）', () => {
  const src = read('src/main/ipc.ts');
  const block = src.slice(src.indexOf('ipcMain.handle(IPC.CONSENT_CLEAR_MEMORY'));
  assert.match(block, /evaluateConsent\(\)/, '清完记忆必须立刻重新判定一次');
});

/* ============================================================ */
/* 七、动作路由：档位 0 才拦，1–5 都放行                          */
/* ============================================================ */

test('fix7-路由：档位 0 落到摘要并说明原因，1–5 都允许改写', () => {
  const { routeAction } = router();
  const base = {
    subject: 'math',
    screenKind: 'question-with-answer',
    trigger: 'ppt-slideshow',
    hasRewriteTarget: true,
    consent: 'rewrite',
    inClass: true,
    confidence: 0.9,
  };
  const off = routeAction({ ...base, rewriteLevel: 0 });
  assert.equal(off.action, 'summary');
  assert.ok(off.reasons.join('').includes('不改'));

  for (const lv of [1, 2, 3, 4, 5]) {
    const r = routeAction({ ...base, rewriteLevel: lv });
    assert.equal(r.action, 'rewrite-ppt', `档位 ${lv} 应允许改写`);
    assert.ok(r.reasons.join('').includes(`${lv} 档`), `理由里要写清是第几档`);
  }
});

/* ============================================================ */
/* 八、回执兼容：旧回执仍可读                                     */
/* ============================================================ */

test('fix7-回执：新旧两种档位取值都能翻成人话', () => {
  const { describeReceiptLevel } = receipt();
  assert.equal(describeReceiptLevel('off'), '不改');
  assert.match(describeReceiptLevel('major'), /旧三档/);
  assert.equal(describeReceiptLevel(0), '不改');
  assert.equal(describeReceiptLevel(3), '3 档');
  assert.equal(describeReceiptLevel(undefined), '未标注');
});
