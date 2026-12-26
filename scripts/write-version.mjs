/**
 * 构建期生成版本号文件（V1.8.5）。
 *
 * 为什么要单独生成一份：打包成 exe 之后 `app.getVersion()` 返回的是 **exe 的文件版本**
 * （本机打包出来是 "0.0.0"），于是设置页「关于」写的是「版本 0.0.0」，
 * 备份文件头里的 appVersion 也是 0.0.0（1.8.4 / 1.8.5 实测都是 NotSigned 之外的另一个老问题）。
 *
 * 运行时从 asar 里读 package.json 理论上可行（Electron 给 fs 打过补丁），
 * 但那条路在打包态并不稳；所以构建期把版本号抽成一份独立文件，
 * 通过 extraResources 放到 resources/version.json —— 那是**asar 之外**的普通文件，
 * 纯 fs 读，一定读得到。
 *
 * 从 package.json 派生，不会出现「改了版本号忘了同步这里」的问题。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
const version = typeof pkg.version === 'string' ? pkg.version.trim() : '';
if (!version) {
  console.error('[write-version] package.json 里没有 version，版本文件将不生成');
  process.exit(1);
}

/**
 * V1.0.0-alpha：除了 semver 还要写出「显示版本」。
 *
 * 为什么要分开：老师看到的版本名是 `Valpha`，但 `package.json` 的 `version`
 * **必须是合法 semver**（npm / electron-builder 都按 semver 解析，写成 `Valpha` 会直接构建失败）。
 * 所以内部保留 `1.0.0-alpha` 供工具链用，对外展示用 `displayVersion`。
 */
const display =
  typeof pkg.displayVersion === 'string' && pkg.displayVersion.trim()
    ? pkg.displayVersion.trim()
    : version;

const outDir = path.join(root, 'build');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'version.json');
fs.writeFileSync(outFile, `${JSON.stringify({ version, display }, null, 2)}\n`, 'utf-8');
console.log(`[write-version] 已生成 ${path.relative(root, outFile)} → ${version}（显示为 ${display}）`);
