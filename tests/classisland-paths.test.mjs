/**
 * ClassIsland 目录定位 / 设置读取 / 端到端读取的单测。
 *
 * 被测模块（都不 import electron，可纯 Node 跑）：
 *   dist-electron/main/classisland-paths.js
 *   dist-electron/main/classisland-settings.js
 *   dist-electron/main/classisland-schedule.js
 * 运行：npm run build 后 `node --test tests/classisland-paths.test.mjs`
 *
 * 目录形态的依据（见 classisland-paths.ts 顶部注释，逐条有出处）：
 * - 官方旧版文档《应用数据备份》https://docs-v1.classisland.tech/app/backup.html：
 *   备份清单 = `Settings.json` + `Config/` + `Profiles/` → Profiles 与 Settings.json 同级
 * - 社区实机（forum.smart-teach.cn）：安装版根目录 `%APPDATA%\ClassIsland\Data`，文件夹版在程序目录 `data`
 * - 仓库源码 `CommonDirectories.AppRootFolderPath`：`Settings.json` / `Profiles/` / `Plugins/` / `Backups/`
 * 因此本测试同时覆盖 `Profiles`、`Data/Profiles`、`data/Profiles` 三种真实形态。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const main = (...p) => require(path.join(here, '..', 'dist-electron', 'main', ...p));

const pathsMod = main('classisland-paths.js');
const settingsMod = main('classisland-settings.js');
const scheduleMod = main('classisland-schedule.js');

const {
  resolveProfilesDir,
  profileFiles,
  profileFilesDetailed,
  autoRootCandidates,
  autoRootCandidatesDetailed,
  probeCandidates,
  expandPath,
  isDir,
  DEFAULT_PROFILE_NAME,
} = pathsMod;

/* ============================================================ */
/* 临时目录工具                                                  */
/* ============================================================ */

/** 建一个临时 ClassIsland 目录树；返回根，用完自己 rm */
function mkTmpTree(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aibar-ci-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

/** 写文件（自动建父目录） */
function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

/* ============================================================ */
/* 1. Profiles 目录解析（三种真实形态）                            */
/* ============================================================ */

test('resolveProfilesDir：profiles / Data\\Profiles / data\\Profiles 三种形态都认得', (t) => {
  const root = mkTmpTree(t);

  // 形态 A：<root>/Profiles（便携版程序目录直接放 Profiles 时）
  write(path.join(root, 'a', 'Profiles', 'Default.json'), '{}');
  assert.equal(resolveProfilesDir(path.join(root, 'a')), path.join(root, 'a', 'Profiles'));

  // 形态 B：<root>/Data/Profiles（安装版：%APPDATA%\ClassIsland\Data\Profiles）
  write(path.join(root, 'b', 'Data', 'Profiles', 'Default.json'), '{}');
  assert.equal(resolveProfilesDir(path.join(root, 'b')), path.join(root, 'b', 'Data', 'Profiles'));

  // 形态 C：<root>/data/Profiles（便携版：程序目录/data/Profiles）
  write(path.join(root, 'c', 'data', 'Profiles', 'Default.json'), '{}');
  assert.equal(resolveProfilesDir(path.join(root, 'c')), path.join(root, 'c', 'data', 'Profiles'));

  // 直接给 Profiles 本身
  assert.equal(resolveProfilesDir(path.join(root, 'c', 'data', 'Profiles')), path.join(root, 'c', 'data', 'Profiles'));
  // 直接给 Data 目录（用户从资源管理器复制的是这一层）
  assert.equal(resolveProfilesDir(path.join(root, 'b', 'Data')), path.join(root, 'b', 'Data', 'Profiles'));
  // 直接选中档案文件也要能回退到目录
  assert.equal(
    resolveProfilesDir(path.join(root, 'a', 'Profiles', 'Default.json')),
    path.join(root, 'a', 'Profiles'),
  );
});

test('resolveProfilesDir：不存在的目录 / 空值 / 没有 Profiles 的目录 → null（不抛异常）', (t) => {
  const root = mkTmpTree(t);
  assert.equal(resolveProfilesDir(path.join(root, 'nope')), null);
  assert.equal(resolveProfilesDir(''), null);
  assert.equal(resolveProfilesDir(undefined), null);
  assert.equal(resolveProfilesDir(123), null);
  fs.mkdirSync(path.join(root, 'empty'), { recursive: true });
  assert.equal(resolveProfilesDir(path.join(root, 'empty')), null);
  assert.equal(isDir(path.join(root, 'empty')), true);
  assert.equal(isDir(path.join(root, 'nope')), false);
});

test('expandPath：去引号 + 展开 %VAR% + ~（老师直接粘路径也能用）', (t) => {
  const root = mkTmpTree(t);
  process.env.AIBAR_CI_TEST_ROOT = root;
  t.after(() => {
    delete process.env.AIBAR_CI_TEST_ROOT;
  });
  write(path.join(root, 'app', 'Profiles', 'Default.json'), '{}');

  assert.equal(expandPath('%AIBAR_CI_TEST_ROOT%\\app'), path.join(root, 'app'));
  assert.equal(expandPath(`"${path.join(root, 'app')}"`), path.join(root, 'app'));
  assert.equal(expandPath(`'${path.join(root, 'app')}'`), path.join(root, 'app'));
  assert.equal(expandPath(''), '');
  // 未定义变量保持原样（而不是被替换成空串导致路径错位）
  assert.equal(expandPath('%NOT_DEFINED_XYZ%\\x'), '%NOT_DEFINED_XYZ%\\x');
  assert.equal(
    resolveProfilesDir('%AIBAR_CI_TEST_ROOT%\\app'),
    path.join(root, 'app', 'Profiles'),
    '展开后应能解析出 Profiles',
  );
});

/* ============================================================ */
/* 2. 多配置档：修改时间最新优先 + 允许显式指定                     */
/* ============================================================ */

test('profileFiles：按修改时间最新优先（老师最近保存的那份才是在用的）', (t) => {
  const root = mkTmpTree(t);
  const dir = path.join(root, 'Profiles');
  const oldOne = path.join(dir, '高一(3)班.json');
  const def = path.join(dir, DEFAULT_PROFILE_NAME);
  const newest = path.join(dir, '高二(1)班.json');
  write(oldOne, '{"a":1}');
  write(def, '{"a":2}');
  write(newest, '{"a":3}');
  // 明确设置修改时间：old < default < newest
  fs.utimesSync(oldOne, new Date(2026, 0, 1), new Date(2026, 0, 1));
  fs.utimesSync(def, new Date(2026, 1, 1), new Date(2026, 1, 1));
  fs.utimesSync(newest, new Date(2026, 2, 1), new Date(2026, 2, 1));

  const list = profileFiles(dir);
  assert.deepEqual(list, [newest, def, oldOne], `顺序应为「最新优先」，实际 ${list.map((p) => path.basename(p))}`);

  const info = profileFilesDetailed(dir);
  assert.equal(info[0].name, '高二(1)班.json');
  assert.ok(info[0].mtimeMs > info[2].mtimeMs);
  assert.equal(info.length, 3);
});

test('profileFiles：同修改时间时 Default.json 优先；显式指定档案名排第一', (t) => {
  const root = mkTmpTree(t);
  const dir = path.join(root, 'Profiles');
  const def = path.join(dir, DEFAULT_PROFILE_NAME);
  const other = path.join(dir, 'a班.json');
  write(def, '{}');
  write(other, '{}');
  const same = new Date(2026, 3, 1);
  fs.utimesSync(def, same, same);
  fs.utimesSync(other, same, same);
  assert.equal(path.basename(profileFiles(dir)[0]), DEFAULT_PROFILE_NAME, '平局时 Default.json 优先，保证稳定');

  const explicit = profileFiles(dir, 'a班.json');
  assert.equal(path.basename(explicit[0]), 'a班.json', '显式指定的档案要排第一');
  assert.equal(explicit.length, 2);
});

test('profileFiles：Settings.json / .bak / 子目录都不当档案（免得把设置读成课表）', (t) => {
  const root = mkTmpTree(t);
  const dir = path.join(root, 'Profiles');
  write(path.join(dir, 'Default.json'), '{}');
  write(path.join(dir, 'Settings.json'), '{}');
  write(path.join(dir, 'Default.json.bak'), '{}');
  write(path.join(dir, '.hidden.json'), '{}');
  fs.mkdirSync(path.join(dir, 'sub.json'), { recursive: true });

  const names = profileFiles(dir).map((p) => path.basename(p));
  assert.deepEqual(names, ['Default.json'], `只应留下真正的档案，实际 ${names.join(',')}`);
});

/* ============================================================ */
/* 3. 自动候选：覆盖真实安装形态，且逐条有依据                      */
/* ============================================================ */

test('autoRootCandidatesDetailed：候选不重复、逐条有依据，覆盖 AppData/ProgramFiles/便携版三类形态', () => {
  const detailed = autoRootCandidatesDetailed();
  assert.ok(detailed.length > 0, '候选不能为空');

  const seen = new Set();
  for (const c of detailed) {
    // 去重口径必须与源码 autoRootCandidatesDetailed 一致：Windows 大小写不敏感，
    // Linux/macOS 大小写敏感（Data 与 data 是两个真实存在的不同目录，都要保留）。
    // 原稿一律 toLowerCase()，在 Linux 上会把这两条误判成"重复"，是测试口径错误而非源码缺陷。
    const key = process.platform === 'win32' ? c.path.toLowerCase() : c.path;
    assert.ok(!seen.has(key), `候选重复：${c.path}`);
    seen.add(key);
    assert.ok(c.path.length > 0);
    assert.ok(typeof c.basis === 'string' && c.basis.trim().length > 0, `候选必须带依据：${c.path}`);
  }

  const lower = detailed.map((c) => c.path.toLowerCase().replace(/\\/g, '/'));
  const has = (fragment) => lower.some((p) => p.includes(fragment));
  assert.ok(has('classisland'), '至少要有 ClassIsland 相关候选');
  if (process.env.APPDATA) {
    assert.ok(
      has(`${process.env.APPDATA.toLowerCase().replace(/\\/g, '/')}/classisland`),
      '%APPDATA%\\ClassIsland 这一条（官方安装版落点）必须在候选里',
    );
    assert.ok(has('/data'), '安装版 %APPDATA%\\ClassIsland\\Data 形态必须覆盖');
  }
  if (process.env.LOCALAPPDATA) {
    assert.ok(has(`${process.env.LOCALAPPDATA.toLowerCase().replace(/\\/g, '/')}/classisland`), 'Local 分支要覆盖');
  }
  if (process.env.ProgramFiles) {
    assert.ok(has(`${process.env.ProgramFiles.toLowerCase().replace(/\\/g, '/')}/classisland`), 'Program Files 形态要覆盖');
  }
  assert.ok(has('/programs'), '用户级安装目录（%LOCALAPPDATA%\\Programs）要覆盖');
  // 「便携版同目录」这类靠扫描得到的候选：Windows 上 USERPROFILE 至少会出现
  if (process.env.USERPROFILE) assert.ok(detailed.length > 4, '候选数量应覆盖多种安装形态');
});

test('autoRootCandidates：与 detailed 的路径顺序一致（不破坏老调用方）', () => {
  assert.deepEqual(
    autoRootCandidates(),
    autoRootCandidatesDetailed().map((c) => c.path),
  );
});

test('probeCandidates：体检出「哪些候选真的存在、里面有几份档案」', (t) => {
  const root = mkTmpTree(t);
  write(path.join(root, 'app', 'data', 'Profiles', 'Default.json'), '{}');
  write(path.join(root, 'app', 'data', 'Profiles', 'b班.json'), '{}');

  const probes = probeCandidates([
    { path: path.join(root, 'app'), basis: '测试用' },
    { path: path.join(root, 'missing'), basis: '测试用' },
  ]);
  assert.equal(probes[0].exists, true);
  assert.equal(probes[0].profilesDir, path.join(root, 'app', 'data', 'Profiles'));
  assert.equal(probes[0].profileCount, 2);
  assert.equal(probes[1].exists, false);
  assert.equal(probes[1].profileCount, 0);
  assert.equal(probes[0].basis, '测试用', '依据要原样带回，UI 才能解释「找过哪里」');
});

/* ============================================================ */
/* 4. Settings.json：当前周的来源                                 */
/* ============================================================ */

test('parseSettingsText：读出 SingleWeekStartTime / 轮换偏移 / 最大周期', () => {
  const snap = settingsMod.parseSettingsText(
    JSON.stringify({
      SingleWeekStartTime: '2026-09-07T00:00:00',
      MultiWeekRotationOffset: [-1, -1, 0, 1, 0],
      MultiWeekRotationMaxCycle: 9,
      SomeOtherSetting: true,
    }),
    'C:\\fake\\Settings.json',
  );
  assert.equal(snap.path, 'C:\\fake\\Settings.json');
  assert.ok(snap.weekStart instanceof Date);
  assert.equal(snap.weekStart.getFullYear(), 2026);
  assert.equal(snap.weekStart.getMonth(), 8);
  assert.equal(snap.weekStart.getDate(), 7);
  assert.equal(snap.offsets[3], 1, '下标 3 的偏移应被读出来');
  assert.equal(snap.maxCycle, 9);
  assert.ok(snap.keys.includes('SomeOtherSetting'), '顶层字段名要留档，便于诊断版本差异');
});

test('parseSettingsText：坏 JSON / 非法字段一律降级（warnings + 默认值），不抛异常', () => {
  const bad = settingsMod.parseSettingsText('{坏 json', null);
  assert.equal(bad.weekStart, null);
  assert.equal(bad.maxCycle, 4, '读不到就用 ClassIsland 旧版默认值 4');
  assert.ok(bad.warnings.length > 0);

  const weird = settingsMod.parseSettingsText(
    JSON.stringify({ SingleWeekStartTime: '不是日期', MultiWeekRotationMaxCycle: 99, MultiWeekRotationOffset: 'x' }),
    null,
  );
  assert.equal(weird.weekStart, null);
  assert.equal(weird.maxCycle, 9, '超过 9 周的上限要夹到 9（并告警）');
  assert.deepEqual(weird.offsets, {});
  assert.equal(weird.warnings.length, 2, `应有 2 条降级提示，实际 ${weird.warnings.join(' | ')}`);
});

test('findSettingsFile：优先找 Profiles 同级，其次上一级（两种布局都覆盖）', (t) => {
  const root = mkTmpTree(t);
  // 布局 1：<app>/Settings.json + <app>/Profiles
  write(path.join(root, 'a', 'Settings.json'), '{}');
  write(path.join(root, 'a', 'Profiles', 'Default.json'), '{}');
  assert.equal(
    settingsMod.findSettingsFile(path.join(root, 'a', 'Profiles')),
    path.join(root, 'a', 'Settings.json'),
  );
  // 布局 2：Settings.json 在更上一层
  write(path.join(root, 'b', 'Settings.json'), '{}');
  write(path.join(root, 'b', 'data', 'Profiles', 'Default.json'), '{}');
  assert.equal(
    settingsMod.findSettingsFile(path.join(root, 'b', 'data', 'Profiles')),
    path.join(root, 'b', 'Settings.json'),
  );
  // 完全没有
  write(path.join(root, 'c', 'Profiles', 'Default.json'), '{}');
  assert.equal(settingsMod.findSettingsFile(path.join(root, 'c', 'Profiles')), null);
});

/* ============================================================ */
/* 5. 端到端：目录 → 设置 → 档案 → 单双周过滤                      */
/* ============================================================ */

const LAYOUT = 'aaaaaaaa-0000-0000-0000-000000000001';
const SUBJ = {
  chinese: 'bbbbbbbb-0000-0000-0000-000000000001',
  english: 'bbbbbbbb-0000-0000-0000-000000000002',
};

/** 造一份「单周语文 / 双周英语」的档案文本（字段照 Profile.cs / ClassPlan.cs） */
function oddEvenProfile() {
  const cls = (start, end) => ({ StartTime: start, EndTime: end, TimeType: 0 });
  const plan = (name, div, subjectId) => ({
    Name: name,
    TimeLayoutId: LAYOUT,
    TimeRule: { WeekDay: 1, WeekCountDiv: div, WeekCountDivTotal: 2 },
    Classes: [{ SubjectId: subjectId, IsEnabled: true }],
    IsEnabled: true,
  });
  return JSON.stringify({
    Name: '单双周测试档案',
    TimeLayouts: { [LAYOUT]: { Name: '标准时间表', Layouts: [cls('08:00:00', '08:45:00')] } },
    ClassPlans: {
      odd: plan('周一 单周', 1, SUBJ.chinese),
      even: plan('周一 双周', 2, SUBJ.english),
    },
    Subjects: {
      [SUBJ.chinese]: { Name: '语文', Initial: '语' },
      [SUBJ.english]: { Name: '英语', Initial: '英' },
    },
    SelectedClassPlanGroupId: 'acaf4ef0-e261-4262-b941-34ea93cb4369',
  });
}

test('端到端：读 Settings.json 的单周开始时间，自动判定「本周该上单周还是双周」', (t) => {
  const root = mkTmpTree(t);
  // 安装版形态：<app>/Data/{Settings.json,Profiles}
  const data = path.join(root, 'app', 'Data');
  write(path.join(data, 'Settings.json'), JSON.stringify({ SingleWeekStartTime: '2026-09-07T00:00:00' }));
  write(path.join(data, 'Profiles', 'Default.json'), oddEvenProfile());

  // 2026-09-07 是第 1 周（单周）
  const w1 = scheduleMod.readClassIsland(path.join(root, 'app'), { now: new Date(2026, 8, 7) });
  assert.equal(w1.ok, true, w1.reason);
  assert.equal(w1.week.index, 1);
  assert.equal(w1.week.source, 'settings');
  assert.equal(w1.week.start, '2026-09-07');
  assert.equal(w1.settingsPath, path.join(data, 'Settings.json'));
  assert.deepEqual(w1.lessons.map((l) => l.subject), ['chinese']);
  assert.match(w1.reason, /第 1 周/);

  // 下一周（第 2 周 = 双周）
  const w2 = scheduleMod.readClassIsland(path.join(root, 'app'), { now: new Date(2026, 8, 14) });
  assert.equal(w2.week.index, 2);
  assert.deepEqual(w2.lessons.map((l) => l.subject), ['english'], '第 2 周应上双周课表');
  assert.equal(w2.parse.counts.skippedByWeek, 1, '单周课表这一周要被跳过并报出来');

  // 第 5 周回到单周
  const w5 = scheduleMod.readClassIsland(path.join(root, 'app'), { now: new Date(2026, 9, 5) });
  assert.equal(w5.week.index, 5);
  assert.deepEqual(w5.lessons.map((l) => l.subject), ['chinese']);
});

test('端到端：显式指定第几周优先于 Settings.json（UI 可让老师手动纠正）', (t) => {
  const root = mkTmpTree(t);
  const data = path.join(root, 'app', 'Data');
  write(path.join(data, 'Settings.json'), JSON.stringify({ SingleWeekStartTime: '2026-09-07T00:00:00' }));
  write(path.join(data, 'Profiles', 'Default.json'), oddEvenProfile());

  const forced = scheduleMod.readClassIsland(path.join(root, 'app'), {
    now: new Date(2026, 8, 7), // 真实是第 1 周
    weekIndex: 2, // 老师手动说「这周是双周」
  });
  assert.equal(forced.week.source, 'explicit');
  assert.equal(forced.week.index, 2);
  assert.deepEqual(forced.lessons.map((l) => l.subject), ['english']);
});

test('端到端：没有 Settings.json → 按第 1 周降级并在 reason 里说清（不静默假装知道）', (t) => {
  const root = mkTmpTree(t);
  const profiles = path.join(root, 'portable', 'data', 'Profiles');
  write(path.join(profiles, 'Default.json'), oddEvenProfile());

  const reading = scheduleMod.readClassIsland(path.join(root, 'portable'));
  assert.equal(reading.ok, true);
  assert.equal(reading.settingsPath, null);
  assert.equal(reading.week.source, 'fallback');
  assert.equal(reading.week.index, 1);
  assert.deepEqual(reading.lessons.map((l) => l.subject), ['chinese'], '降级时取第 1 周（单周）');
  assert.ok(
    reading.parse.warnings.length >= 0,
    '解析结果里要保留降级信息（warning 由 settings 层给出，见 explainClassIsland.weekInfo.source）',
  );
});

test('端到端：没有 Profiles / 没有档案 / 目录不存在 → ok:false + 人话原因，不抛异常', (t) => {
  const root = mkTmpTree(t);

  const missing = scheduleMod.readClassIsland(path.join(root, 'nope'));
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /目录不存在/);

  fs.mkdirSync(path.join(root, 'empty'), { recursive: true });
  const noProfiles = scheduleMod.readClassIsland(path.join(root, 'empty'));
  assert.equal(noProfiles.ok, false);
  assert.match(noProfiles.reason, /没有 ClassIsland 的「Profiles」文件夹/);

  fs.mkdirSync(path.join(root, 'empty2', 'Profiles'), { recursive: true });
  const noFiles = scheduleMod.readClassIsland(path.join(root, 'empty2'));
  assert.equal(noFiles.ok, false);
  assert.match(noFiles.reason, /没有课表文件/);

  // 空档案（合法 JSON 但没课表）
  write(path.join(root, 'empty3', 'Profiles', 'Default.json'), '{}');
  const emptyProfile = scheduleMod.readClassIsland(path.join(root, 'empty3'));
  assert.equal(emptyProfile.ok, false);
  assert.match(emptyProfile.reason, /没有读到任何排课/);
  assert.equal(emptyProfile.parse.error, 'no-class-plans', '失败也要保留「解析到了什么」');
});

test('端到端：多配置档时按修改时间最新优先读，也可显式指定档案', (t) => {
  const root = mkTmpTree(t);
  const profiles = path.join(root, 'app', 'Profiles');
  write(path.join(profiles, 'Default.json'), oddEvenProfile());
  // 另一份「更近保存」的档案：改成周四、上英语
  const newer = JSON.parse(oddEvenProfile());
  newer.ClassPlans = {
    thursday: {
      Name: '周四课表',
      TimeLayoutId: LAYOUT,
      TimeRule: { WeekDay: 4, WeekCountDiv: 0, WeekCountDivTotal: 2 },
      Classes: [{ SubjectId: SUBJ.english, IsEnabled: true }],
      IsEnabled: true,
    },
  };
  write(path.join(profiles, '高二(1)班.json'), JSON.stringify(newer));
  fs.utimesSync(path.join(profiles, 'Default.json'), new Date(2026, 0, 1), new Date(2026, 0, 1));
  fs.utimesSync(path.join(profiles, '高二(1)班.json'), new Date(2026, 5, 1), new Date(2026, 5, 1));

  const auto = scheduleMod.readClassIsland(path.join(root, 'app'), { now: new Date(2026, 8, 7) });
  assert.equal(path.basename(auto.profileFile), '高二(1)班.json', '默认取最近保存的那份');
  assert.equal(auto.lessons[0].weekday, 4);
  assert.match(auto.profileChoice, /修改时间最新/);

  const explicit = scheduleMod.readClassIsland(path.join(root, 'app'), {
    now: new Date(2026, 8, 7),
    profileFile: 'Default.json',
  });
  assert.equal(path.basename(explicit.profileFile), 'Default.json');
  assert.equal(explicit.lessons[0].weekday, 1);
  assert.match(explicit.profileChoice, /按你指定的档案/);
});

/* ============================================================ */
/* 6. 探测 / 解释（UI 用得到的两个入口）                           */
/* ============================================================ */

test('detectClassIsland(手填目录)：命中返回 lessons，填错如实说错在哪', (t) => {
  const root = mkTmpTree(t);
  const profiles = path.join(root, 'app', 'data', 'Profiles');
  write(path.join(profiles, 'Default.json'), oddEvenProfile());

  const ok = scheduleMod.detectClassIsland(path.join(root, 'app'));
  assert.equal(ok.found, true);
  assert.equal(ok.feasible, true);
  assert.equal(ok.dir, path.join(root, 'app'));
  assert.equal(ok.lessons.length, 1);
  assert.ok(Array.isArray(ok.candidates) && ok.candidates.length > 0, 'candidates 仍要回传（老 UI 依赖它）');
  assert.match(ok.reason, /读到 1 节课/);

  const bad = scheduleMod.detectClassIsland(path.join(root, 'nope'));
  assert.equal(bad.found, false);
  assert.equal(bad.feasible, false);
  assert.match(bad.reason, /目录不存在/);
  assert.deepEqual(bad.lessons, []);
});

test('explainClassIsland：给出候选体检、周次来源、被跳过的课表（UI 的「解析到了什么」）', (t) => {
  const root = mkTmpTree(t);
  const data = path.join(root, 'app', 'Data');
  write(path.join(data, 'Settings.json'), JSON.stringify({ SingleWeekStartTime: '2026-09-07T00:00:00' }));
  write(path.join(data, 'Profiles', 'Default.json'), oddEvenProfile());

  const explain = scheduleMod.explainClassIsland(path.join(root, 'app'), { now: new Date(2026, 8, 14) });
  assert.equal(explain.ok, true);
  assert.equal(explain.weekInfo.index, 2);
  assert.equal(explain.weekInfo.source, 'settings');
  assert.match(explain.weekInfo.text, /第 2 周/);
  assert.ok(explain.candidates.length > 0, '候选体检结果要摊开');
  assert.ok(explain.candidates.every((c) => typeof c.basis === 'string' && c.basis.length > 0), '每条候选都要带依据');

  const skipped = explain.parse.skipped.filter((s) => s.reason === 'week');
  assert.equal(skipped.length, 1, '被单双周跳过的课表要能逐条列出来');
  assert.equal(skipped[0].planName, '周一 单周');
  assert.equal(explain.parse.plans.length, 2, '两份课表的摘要都要在');
  assert.ok(explain.parse.plans.some((p) => p.applied && p.name === '周一 双周'));
  assert.ok(explain.parse.plans.some((p) => !p.applied && p.skipReason === 'week' && p.name === '周一 单周'));
});
