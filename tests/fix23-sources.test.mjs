/**
 * fix23 回归：更新分发「Gitee 主用 / GitHub + 自有网站备用」必须守住的边界。
 *
 * 背景：fix21/fix22 把 96MB 安装包放在自有服务器并把 downloadUrl 指回本站，
 * 每位老师下载一次就吃掉 96MB 公网出网流量。fix23 把大文件分发出去，
 * 但**换源不能放松信任**：任何源的字节都必须匹配清单 sha256。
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
const sources = dist('shared/update-sources.js');
const cloudRoot = path.join(root, '..', '..', 'aibar-cloud');
const cloudRead = (rel) => fs.readFileSync(path.join(cloudRoot, rel), 'utf8');

const manifest = (over = {}) => ({
  version: 'Valpha-fix23',
  downloadUrl: '/releases/AiBAR.exe',
  sources: [
    'https://gitee.com/u/r/releases/download/v1/AiBAR.exe',
    'https://github.com/u/r/releases/download/v1/AiBAR.exe',
    '/releases/AiBAR.exe',
  ],
  mirrors: [
    'https://github.com/u/r/releases/download/v1/AiBAR.exe',
    '/releases/AiBAR.exe',
  ],
  sha256: 'abc',
  size: 100,
  ...over,
});

/* ------------------------------------------------ ① 顺序即优先级 */
test('源顺序：Gitee 主 → GitHub 备 → 自有网站兜底', () => {
  const list = sources.resolveUpdateSources(manifest(), 'https://aibar.ty2c.com');
  assert.equal(list.length, 3);
  assert.equal(list[0].label, 'Gitee');
  assert.equal(list[1].label, 'GitHub');
  assert.equal(list[2].url, 'https://aibar.ty2c.com/releases/AiBAR.exe');
  assert.match(list[2].label, /aibar\.ty2c\.com/);
});

test('清单里 sources 的顺序：Gitee 主 → GitHub 备 → 自有网站兜底', () => {
  const d = JSON.parse(cloudRead('public/update/latest.json'));
  assert.ok(Array.isArray(d.sources) && d.sources.length >= 3, '新客户端必须读 sources');
  assert.match(d.sources[0], /gitee\.com/, '主源必须是 Gitee');
  assert.match(d.sources[1], /github\.com/, '备用源 1 必须是 GitHub');
  assert.equal(d.sources[d.sources.length - 1], '/releases/AiBAR-Setup-Valpha-fix22.exe',
    '自有网站必须是最后一个兜底，不能当主源');
  assert.ok(Array.isArray(d.mirrors) && d.mirrors.length >= 2, 'mirrors 与 sources 后两段一致');
  assert.equal(d.sha256.length, 64, '清单必须带 sha256');
  // 向后兼容：已经装出去的 fix21/fix22 只认 downloadUrl，必须留一个能用的本站地址
  assert.equal(d.downloadUrl, '/releases/AiBAR-Setup-Valpha-fix22.exe');
});

test('新客户端优先读 sources；没有 sources 时才回退到 downloadUrl + mirrors', () => {
  const modern = sources.resolveUpdateSources(manifest(), 'https://aibar.ty2c.com');
  assert.equal(modern[0].label, 'Gitee', 'sources 存在时不应被 downloadUrl 覆盖');
  const legacy = sources.resolveUpdateSources(manifest({ sources: undefined }), 'https://aibar.ty2c.com');
  assert.equal(legacy[0].url, 'https://aibar.ty2c.com/releases/AiBAR.exe');
  assert.equal(legacy[1].label, 'GitHub');
});

/* ------------------------------------------------ ② 协议与相对地址安全 */
test('只放行 http(s)，挡掉 file: / javascript: / data:', () => {
  const list = sources.resolveUpdateSources(manifest({
    sources: undefined,
    downloadUrl: 'file:///C:/Windows/System32/evil.exe',
    mirrors: ['javascript:alert(1)', 'data:text/plain,hi', 'https://github.com/u/r/a.exe'],
  }), 'https://aibar.ty2c.com');
  assert.equal(list.length, 1);
  assert.equal(list[0].label, 'GitHub');
});

test('相对地址必须有 baseUrl，且只认 / 开头', () => {
  const legacy = (over) => ({ version: 'v1', ...over });
  assert.equal(sources.resolveUpdateSources(legacy({ downloadUrl: '/releases/a.exe', mirrors: [] })).length, 0);
  assert.equal(sources.resolveUpdateSources(legacy({
    downloadUrl: 'releases/a.exe', mirrors: [],
  }), 'https://aibar.ty2c.com').length, 0);
  assert.equal(sources.resolveUpdateSources(legacy({
    downloadUrl: '/releases/a.exe', mirrors: [],
  }), 'https://aibar.ty2c.com')[0].url, 'https://aibar.ty2c.com/releases/a.exe');
});

test('坏 URL 与重复 URL 都不会挡住其余源', () => {
  const list = sources.resolveUpdateSources(manifest({
    sources: undefined,
    downloadUrl: 'https://gitee.com/u/r/a.exe',
    mirrors: ['not a url', 'https://gitee.com/u/r/a.exe', 'https://github.com/u/r/a.exe'],
  }));
  assert.equal(list.length, 2, '重复源应去重');
  assert.equal(list[0].label, 'Gitee');
  assert.equal(list[1].label, 'GitHub');
});

test('空清单 / 空 mirrors 不崩', () => {
  assert.deepEqual(sources.resolveUpdateSources(null), []);
  assert.deepEqual(sources.resolveUpdateSources({ version: 'v1' }), []);
  const one = sources.resolveUpdateSources({ version: 'v1', downloadUrl: 'https://gitee.com/u/r/a.exe' });
  assert.equal(one.length, 1);
});

test('sourceLabelOf 识别常见源，认不出来退回主机名', () => {
  assert.equal(sources.sourceLabelOf('https://gitee.com/a/b'), 'Gitee');
  assert.equal(sources.sourceLabelOf('https://github.com/a/b'), 'GitHub');
  assert.equal(sources.sourceLabelOf('https://objects.githubusercontent.com/x'), 'GitHub');
  assert.equal(sources.sourceLabelOf('https://mirror.example.com/x'), 'mirror.example.com');
  assert.equal(sources.sourceLabelOf('坏字符串'), '下载源');
});

test('全部源失败时给出可读汇总，不铺开完整 URL', () => {
  const list = sources.resolveUpdateSources(manifest());
  const s = sources.summarizeFailedSources(list);
  assert.match(s, /Gitee → GitHub/);
  assert.doesNotMatch(s, /https?:\/\//);
  assert.match(sources.summarizeFailedSources([]), /没有提供安装包/);
});

/* ------------------------------------------------ ③ 下载器：换源 + 校验 */
test('updater：逐源回退、每源删 .part、sha256 是每个源的最终闸门', () => {
  const u = read('src/main/updater.ts');
  assert.match(u, /resolveUpdateSources/, '必须走 shared 的唯一口径');
  assert.match(u, /for \(let i = 0; i < sources\.length; i \+= 1\)/, '必须顺序遍历所有源');
  assert.match(u, /await unlink\(tmp\)/, '换源前必须删掉上一个源的半截文件');
  assert.match(u, /actual !== expect/, 'sha256 必须逐源校验');
  assert.match(u, /hash\.digest\('hex'\)/, '必须对下载字节算哈希');
  assert.match(u, /sha256 不符/, '校验不过要作为该源失败原因');
  assert.match(u, /all_sources_failed/, '全失败要有明确错误码');
  assert.match(u, /SOURCE_IDLE_MS|超时\/无响应/, '挂在半路的源必须能被掐掉');
});

test('updater：不静默安装、不自动下载这两条边界没被改掉', () => {
  const u = read('src/main/updater.ts');
  assert.match(u, /不静默安装/);
  assert.match(u, /不自动下载/);
  assert.doesNotMatch(u, /child_process|exec\(|spawn\(/, '下载器不许执行任何下载到的文件');
});

/* ------------------------------------------------ ④ 发布脚本：不再把 96MB 推到自己服务器 */
test('publish-release.sh 默认不上传安装包到自有服务器', () => {
  const s = cloudRead('scripts/publish-release.sh');
  assert.match(s, /UPLOAD_TO_SITE:-\s*0/, '默认必须关闭');
  assert.match(s, /UPLOAD_TO_SITE:-0/, '实际判据必须是默认 0');
  assert.match(s, /d\['mirrors'\]/, '清单必须写 mirrors');
  assert.match(s, /gitee/, '主源必须指向 Gitee');
  assert.match(s, /upload-release-assets\.mjs/, '要有外部源上传脚本');
});

test('upload-release-assets.mjs：Gitee 用 Release 附件而不是仓库 raw（>5MB 要登录）', () => {
  const s = cloudRead('scripts/upload-release-assets.mjs');
  assert.match(s, /attach_files/, '必须走 Release 附件接口');
  assert.match(s, /target_commitish/, 'Gitee 创建 Release 缺这个参数会直接报错');
  assert.match(s, /releases\/download/, '输出必须是公开直链');
  assert.doesNotMatch(s, /\/raw\//, 'raw 链接对大文件要求登录，不能用');
  assert.match(s, /GITEE_TOKEN/, '令牌从环境变量读，不落盘');
});
