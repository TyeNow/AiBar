/**
 * Vbeta 发布链路回归（#71 / #72）。
 *
 * 出 Vbeta 版时发现一个真阻塞：publish-release.sh 和 upload-release-assets.mjs
 * 的版本提取正则写死了 `Valpha-xxx`，`AiBAR-Setup-Vbeta.exe` 会被判成
 * 「从文件名里看不出版本号」直接退出。等老师把 Gitee/GitHub 令牌给过来时，
 * 发布脚本会当场失败 —— 必须在交付前修掉并用可执行的测试钉住。
 *
 * 同时守住两条成本/安全底线（fix23 用户明确要求）：
 *   - 默认不把 96MB 安装包传到自有服务器；
 *   - 三源都没有实体文件时，绝不把线上 latest.json 抬到新版本。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const sh = read('scripts/publish-release.sh');
const mjs = read('scripts/upload-release-assets.mjs');

/** 直接执行 publish-release.sh 里那行 VERSION=...，而不只是在测试里重写一个正则 */
function versionFromShell(fileName) {
  const line = sh.split('\n').find((l) => l.startsWith('VERSION="${VERSION:-'));
  assert.ok(line, 'publish-release.sh 里找不到版本提取行');
  return execFileSync('bash', [
    '-c', `FILE_NAME="${fileName}"; ${line}; printf '%s' "$VERSION"`,
  ], { encoding: 'utf8' }).trim();
}

test('publish-release.sh：Vbeta 安装包能解析出版本号', () => {
  assert.equal(versionFromShell('AiBAR-Setup-Vbeta.exe'), 'Vbeta');
  assert.equal(versionFromShell('AiBAR-Setup-Vbeta-fix1.exe'), 'Vbeta-fix1');
});

test('publish-release.sh：旧的 Valpha-fixNN 命名仍然兼容，没被改坏', () => {
  assert.equal(versionFromShell('AiBAR-Setup-Valpha-fix22.exe'), 'Valpha-fix22');
  assert.equal(versionFromShell('AiBAR-Setup-Valpha-fix25.exe'), 'Valpha-fix25');
});

test('upload-release-assets.mjs：源码里的正则同样认 Vbeta', () => {
  const m = mjs.match(/fileName\.match\((\/[^/]+\/)\)\?\.\[1\]/);
  assert.ok(m, '找不到版本提取正则');
  const re = Function(`return ${m[1]};`)();
  assert.equal('AiBAR-Setup-Vbeta.exe'.match(re)?.[1], 'Vbeta');
  assert.equal('AiBAR-Setup-Valpha-fix25.exe'.match(re)?.[1], 'Valpha-fix25');
});

test('两个脚本都不再有写死 Valpha- 的版本提取写法', () => {
  assert.doesNotMatch(sh, /Setup-\\\(Valpha-/);
  assert.doesNotMatch(mjs, /Setup-\(Valpha-/);
  assert.match(sh, /V\[A-Za-z0-9-\]\+/);
  assert.match(mjs, /V\[A-Za-z0-9-\]\+/);
});

test('成本底线：默认不上传安装包到自有服务器', () => {
  assert.match(sh, /UPLOAD_TO_SITE:-0/, '默认必须是 0');
  assert.match(sh, /不上传安装包到自有服务器/);
});

test('安全底线：三源都没有实体文件时只写 pending，不碰线上 latest.json', () => {
  assert.match(sh, /拒绝上线/);
  assert.match(sh, /latest\.pending\.json/);
  assert.match(sh, /FORCE:-0/, 'FORCE 仍应是显式开关，不能默认放行');
});

test('Gitee 100M 单附件上限闸门仍在（Vbeta 包 93MB，余量只有 6MB 多）', () => {
  assert.match(mjs, /GITEE_ASSET_LIMIT/);
  assert.match(mjs, /100_000_000/);
});
