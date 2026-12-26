/**
 * fix20 桌面端回归：云端网关前置 + 记住配置 + 点球判据诊断带 + 四星组接线。
 *
 * 全部是静态契约断言，不需要启动 Electron；跑前需 npm run build（部分用例读 dist）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* ============================================================
   设置页：云端 AI 网关挪到所有模型最前面
   ============================================================ */
test('云端 AI 网关在「模型与 API」分组的最前面', () => {
  const ui = read('src/renderer/components/settings/ModelGroup.tsx');
  const model = ui.slice(ui.indexOf('export function Model('));
  const gateway = model.indexOf('<CloudGateway s={s} set={set} />');
  const firstLocalField = model.indexOf('<span className="set-label">提供商</span>');
  assert.ok(gateway > 0, 'Model 分组里必须渲染 CloudGateway');
  assert.ok(firstLocalField > 0);
  assert.ok(gateway < firstLocalField, '云端网关必须排在所有本地模型设置之前');
  assert.equal((ui.match(/<CloudGateway s=\{s\} set=\{set\} \/>/g) || []).length, 1,
    '只渲染一次，避免重复卡片');
  assert.match(ui, /classisland-section">云端 AI 网关/);
});

/* ============================================================
   记住配置：草稿不丢，但密码绝不落盘
   ============================================================ */
test('记住配置：切换分组不丢未保存输入，密码只活在当前窗口内存里', () => {
  const ui = read('src/renderer/components/settings/ModelGroup.tsx');
  assert.match(ui, /let cloudFormDraft: CloudFormDraft/);
  assert.match(ui, /useState\(\(\) => cloudFormDraft\.username\)/);
  assert.match(ui, /useState\(\(\) => cloudFormDraft\.password\)/);
  assert.match(ui, /cloudFormDraft\.mode\)/);
  assert.match(code(ui), /cloudFormDraft = \{ username, password, password2, displayName, mode \}/);
  assert.match(ui, /配置会记住/);
  // 密码绝不进 localStorage / sessionStorage / 设置文件
  const draftBlock = ui.slice(ui.indexOf('interface CloudFormDraft'), ui.indexOf('function fmtInt'));
  assert.doesNotMatch(draftBlock, /localStorage|sessionStorage|writeFile|set\(\{/);
  // 网关地址本来就是即时落盘的；登录态与后台模型清单由主进程 settings.cloud 持久化
  assert.match(ui, /cloud: \{ \.\.\.cloud, baseUrl: v \}/);
  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /updateSettings\(\{[\s\S]{0,400}config,/);
});

/* ============================================================
   新增 IPC 三层接线
   ============================================================ */
test('CLOUD_SYNC / CLOUD_REPORT / BALL_DIAG 走完整契约', () => {
  const t = read('src/shared/types.ts');
  for (const c of [
    "CLOUD_SYNC: 'aibar:cloud:sync'",
    "CLOUD_REPORT: 'aibar:cloud:report'",
    "BALL_DIAG: 'aibar:ball:diag'",
  ]) assert.ok(t.includes(c), `缺常量 ${c}`);
  const invoke = t.slice(t.indexOf('export const INVOKE_CHANNELS'), t.indexOf('export const EVENT_CHANNELS'));
  assert.match(invoke, /IPC\.CLOUD_SYNC,/);
  assert.match(invoke, /IPC\.CLOUD_REPORT,/);
  const events = t.slice(t.indexOf('export const EVENT_CHANNELS'));
  assert.match(events, /IPC\.BALL_DIAG,/);
  assert.match(t, /sync\(action: 'push' \| 'pull', payload\?: unknown\): Promise<CloudSyncResult>/);
  assert.match(t, /report\(payload: CloudReportPayload\): Promise<\{ ok: boolean \}>/);
  assert.match(t, /'aibar:ball:diag': BallDiagPayload/);

  const p = read('src/preload/preload.ts');
  assert.match(p, /ipcRenderer\.invoke\(IPC\.CLOUD_SYNC/);
  assert.match(p, /ipcRenderer\.invoke\(IPC\.CLOUD_REPORT/);

  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /ipcMain\.handle\(\s*IPC\.CLOUD_SYNC/);
  assert.match(ipc, /ipcMain\.handle\(\s*IPC\.CLOUD_REPORT/);

  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /async cloudSync\(action: 'push' \| 'pull'/);
  assert.match(ai, /async cloudReport\(payload: CloudReportPayload\)/);
});

/* ============================================================
   ★★★★★ F：点球判据可视化
   ============================================================ */
test('F：诊断带默认关闭，数据与点球判定同源，不吞点击', () => {
  const store = read('src/main/store.ts');
  assert.match(store, /ballDiagStrip: false/);
  assert.match(store, /telemetryOptIn: false/);

  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /ballDiagTick/);
  assert.match(ipc, /if \(deps\.store\.getSettings\(\)\.ballDiagStrip !== true\) return/,
    '开关关着时必须零采样');
  assert.match(ipc, /const det = await deps\.detector\.sampleNow\(\)/);
  assert.match(ipc, /const target = ballTapTarget\(/);
  assert.match(ipc, /windows\.broadcast\(IPC\.BALL_DIAG, payload\)/);
  assert.match(ipc, /probeOk: typeof det\.probeOk === 'boolean' \? det\.probeOk : null/);

  const ball = read('src/renderer/components/Ball.tsx');
  assert.match(ball, /useSettingsStore\(\(s\) => s\.settings\?\.ballDiagStrip === true\)/);
  assert.match(ball, /window\.aibar\.window\.on\(IPC\.BALL_DIAG/);
  assert.match(ball, /aibar-diag-strip/);
  assert.match(ball, /→ 生成题解/);
  assert.match(ball, /→ 实况窗/);
  assert.match(ball, /没检测到对应程序/);

  const css = read('src/renderer/components/Ball.css');
  const strip = css.slice(css.indexOf('.aibar-diag-strip'));
  assert.match(strip, /pointer-events: none/);
  assert.match(strip, /position: absolute/);

  const group = read('src/renderer/components/settings/BallGroup.tsx');
  assert.match(group, /显示点球判据/);
  assert.match(group, /允许上报诊断摘要/);
});

/* ============================================================
   ★★★★ 组：桌面端接线
   ============================================================ */
test('H/A/C/D/G：设置页维护区把云端新能力都露出来了', () => {
  const ui = read('src/renderer/components/settings/ModelGroup.tsx');
  for (const s of [
    '省下的调用与维护', 'usage?.cache?.hits', 'usage?.cache?.savedTokens',
    'usage?.keyHealth', 'usage?.latestVersion', '检查更新', '上传设置',
    '恢复设置', '上报诊断', 'doSync', 'doReport', 'doCheckUpdate',
  ]) assert.ok(ui.includes(s), `设置页缺 ${s}`);
});

test('E：遥测默认关、只发计数、服务端二次白名单', () => {
  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /telemetryOptIn !== true/);
  assert.match(ai, /telemetryCounters/);
  assert.match(ai, /metrics: \{ \.\.\.telemetryCounters/);
  // 计数只累加数字，同一行里绝不出现题目 / 图片 / 返回内容
  assert.doesNotMatch(code(ai), /telemetryCounters[^\n]*(?:content|\btext\b|image)/i);
  const cloud = fs.readFileSync(path.resolve(root, '../../aibar-cloud/src/routes/fix20.js'), 'utf8');
  assert.match(cloud, /if \(!METRIC_KEYS\.has\(k\)\) continue/);
});

test('G：同步载荷由主进程组装，先删令牌再交给服务端二次脱敏', () => {
  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /delete snapshot\.cloud/);
  assert.match(ai, /delete snapshot\.version/);
  assert.match(ai, /const KEYS = \[/);
  assert.match(ai, /updateSettings\(patch as Partial<Settings>\)/);
  const cloud = fs.readFileSync(path.resolve(root, '../../aibar-cloud/src/routes/fix20.js'), 'utf8');
  assert.match(cloud, /stripSecrets/);
  assert.match(cloud, /apiKey\|api_key\|token\|password\|secret/);
});

/* ============================================================
   边界：内部词与旧托管口径
   ============================================================ */
test('桌面端界面不出现点名的内部词与「平台额度」', () => {
  const files = [
    'src/renderer/components/settings/ModelGroup.tsx',
    'src/renderer/components/settings/BallGroup.tsx',
    'src/renderer/components/Ball.tsx',
  ];
  for (const f of files) {
    const s = read(f);
    for (const banned of ['全国推广', '三条硬约束', '认证方式', '认证模式', '租户', '平台额度']) {
      assert.ok(!s.includes(banned), `${f} 不该出现「${banned}」`);
    }
  }
});

/* ============================================================
   B：场景云库（桌面端入口，fix20 补齐）
   ============================================================ */
test('B：场景云库三层契约齐全（types → preload → ipc → ai-service）', () => {
  const types = read('src/shared/types.ts');
  assert.match(types, /CLOUD_SCENES: 'aibar:cloud:scenes'/);
  assert.match(types, /LAB_OPEN_SCENE: 'aibar:lab:open-scene'/);
  assert.match(types, /IPC\.CLOUD_SCENES/);
  assert.match(types, /IPC\.LAB_OPEN_SCENE/);
  assert.match(types, /export interface CloudSceneItem/);
  assert.match(types, /export interface CloudSceneList/);
  assert.match(types, /scenes\(\): Promise<CloudSceneList>/);
  assert.match(types, /openScene\(id: number\)/);

  const pre = read('src/preload/preload.ts');
  assert.match(pre, /ipcRenderer\.invoke\(IPC\.CLOUD_SCENES\)/);
  assert.match(pre, /ipcRenderer\.invoke\(IPC\.LAB_OPEN_SCENE, id\)/);

  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /ipcMain\.handle\(IPC\.CLOUD_SCENES/);
  assert.match(ipc, /ipcMain\.handle\(IPC\.LAB_OPEN_SCENE/);

  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /async cloudScenes\(\): Promise<CloudSceneList>/);
  assert.match(ai, /async cloudSceneBody\(id: number\)/);
});

test('B：载入场景走与「AI 按题生成」同一套校验，不另写一套判断', () => {
  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /const checked = validateLabSceneSpec\(raw\)/);
  assert.match(ipc, /if \(!checked\.ok\) return \{ ok: false/);
  assert.match(ipc, /scene: spec,/);
  assert.match(ipc, /deps\.windows\.showLab\(next\)/);
});

test('B：场景列表只回摘要，正文按 id 单取（渲染层拿不到令牌也拿不到全量正文）', () => {
  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /\/api\/scenes\?scope=mine/);
  assert.match(ai, /\/api\/scenes\?scope=shared/);
  assert.match(ai, /`\/api\/scenes\/\$\{id\}`/);
  const ui = read('src/renderer/components/settings/ModelGroup.tsx');
  // 渲染层不直接发 HTTP，只调主进程桥
  assert.ok(!/fetch\(.*\/api\/scenes/.test(ui), '渲染层不该自己请求场景库');
  assert.match(ui, /bridge\.scenes\(\)/);
  assert.match(ui, /lab\.openScene\(id\)/);
});

test('B：场景云库界面文案不出现内部口径词', () => {
  const ui = read('src/renderer/components/settings/ModelGroup.tsx');
  for (const banned of ['租户', '平台额度', '托管密钥', '全国推广', '三条硬约束', '认证方式', '认证模式']) {
    assert.ok(!ui.includes(banned), `设置页不该出现「${banned}」`);
  }
});

/* ============================================================
   fix21 / D：自动更新下载（自建下载器，不引 electron-updater）
   ============================================================ */
test('D：更新下载器不引 electron-updater（GitHub 在国内学校网络不可靠）', () => {
  const pkg = JSON.parse(read('package.json'));
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  assert.ok(!('electron-updater' in deps), '不应引入 electron-updater');
  // 注释里会解释「为什么不用它」，所以只查代码里没有 import/require
  const upd = read('src/main/updater.ts');
  assert.doesNotMatch(code(upd), /electron-updater/);
});

test('D：下载必须校验 sha256，不匹配就删掉，绝不留下可疑 exe', () => {
  const upd = read('src/main/updater.ts');
  assert.match(upd, /createHash\('sha256'\)/);
  // fix23：sha256 从「全局单一校验」变成「**每个源各自校验**」——
  // 不匹配就作为该源的失败原因，删掉 .part 换下一个源，绝不落盘。
  assert.match(upd, /sha256 不符/);
  assert.match(upd, /actual !== expect/);
  assert.match(upd, /await unlink\(tmp\)/);
  // 校验通过才改名成正式安装包
  assert.match(upd, /await rename\(tmp, dest\)/);
});

test('D：下载完不自动安装，只提示老师自己双击', () => {
  const upd = read('src/main/updater.ts');
  assert.doesNotMatch(upd, /execFile|spawn|child_process/);
  assert.match(upd, /双击安装即可/);
});

test('D：只允许 http(s) 下载，且拒绝空地址', () => {
  const upd = read('src/main/updater.ts');
  assert.match(upd, /no_download_url/);
  // fix23：协议白名单抽到 shared/update-sources.ts（主进程与测试共用同一份口径）
  const src = read('src/shared/update-sources.ts');
  assert.match(src, /u\.protocol !== 'http:' && u\.protocol !== 'https:'/);
  assert.match(src, /file:|javascript:/);
});

test('D：三层契约齐全（types → preload → ipc → updater）', () => {
  const types = read('src/shared/types.ts');
  assert.match(types, /UPDATE_DOWNLOAD: 'aibar:update:download'/);
  assert.match(types, /UPDATE_PROGRESS: 'aibar:update:progress'/);
  assert.match(types, /export interface UpdateManifest/);
  assert.match(types, /export interface UpdateProgress/);
  assert.match(types, /downloadUpdate\(manifest: UpdateManifest\)/);
  assert.match(types, /onUpdateProgress\(cb: \(p: UpdateProgress\)/);
  assert.match(types, /'aibar:update:progress': UpdateProgress/);

  const pre = read('src/preload/preload.ts');
  assert.match(pre, /ipcRenderer\.invoke\(IPC\.UPDATE_DOWNLOAD, manifest\)/);
  assert.match(pre, /subscribe\(IPC\.UPDATE_PROGRESS, cb\)/);

  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /ipcMain\.handle\(\s*IPC\.UPDATE_DOWNLOAD/);
  assert.match(ipc, /downloadUpdate\(manifest, onProgress/);
  assert.match(ipc, /windows\.broadcast\(IPC\.UPDATE_PROGRESS, p\)/);
});

test('D：版本比较抽数字段逐段比，抽不出数字时按字典序', () => {
  // updater.ts 是 TS，用正则确认实现形态；具体行为由云端侧纯函数测试覆盖
  const upd = read('src/main/updater.ts');
  assert.match(upd, /export function isNewerVersion/);
  assert.match(upd, /match\(/);
  assert.match(upd, /ln\[i\] \?\? 0/);
});

/* ============================================================
   fix21 / 校本知识库（桌面端接线）
   ============================================================ */
test('校本知识库：三层契约齐全，桌面端只读摘要不传正文', () => {
  const types = read('src/shared/types.ts');
  assert.match(types, /CLOUD_KNOWLEDGE: 'aibar:cloud:knowledge'/);
  assert.match(types, /export interface CloudKnowledgeItem/);
  assert.match(types, /export interface CloudKnowledgeList/);
  assert.match(types, /knowledge\(\): Promise<CloudKnowledgeList>/);

  const pre = read('src/preload/preload.ts');
  assert.match(pre, /ipcRenderer\.invoke\(IPC\.CLOUD_KNOWLEDGE\)/);

  const ipc = read('src/main/ipc.ts');
  assert.match(ipc, /ipcMain\.handle\(IPC\.CLOUD_KNOWLEDGE/);

  const ai = read('src/main/ai-service.ts');
  assert.match(ai, /async cloudKnowledge\(\): Promise<CloudKnowledgeList>/);
  assert.match(ai, /\/api\/knowledge\?scope=mine/);
});

test('校本知识库：桌面端不上传资料正文（上传在网页后台做）', () => {
  const ai = read('src/main/ai-service.ts');
  const seg = ai.slice(ai.indexOf('async cloudKnowledge('), ai.indexOf('async cloudKnowledge(') + 1200);
  assert.doesNotMatch(seg, /method:\s*'POST'/, '桌面端不该上传资料');
  const ui = read('src/renderer/components/settings/ModelGroup.tsx');
  assert.ok(!/bridge\.knowledge\([^)]*,/.test(ui), '渲染层不该往知识库里塞内容');
  assert.match(ui, /bridge\.knowledge\(\)/);
});

test('校本知识库：界面不出现内部口径词', () => {
  const ui = read('src/renderer/components/settings/ModelGroup.tsx');
  for (const banned of ['租户', '平台额度', '托管密钥', '全国推广', '三条硬约束', '认证方式', '认证模式']) {
    assert.ok(!ui.includes(banned), `设置页不该出现「${banned}」`);
  }
});
