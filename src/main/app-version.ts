import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

/**
 * 应用版本号（V1.8.5）。
 *
 * 为什么不能直接用 app.getVersion()：打包成 exe 之后它返回的是 **exe 的文件版本**
 * （本机打包出来是 "0.0.0"），而不是应用自己的版本号。后果是实打实的：
 * - 设置页「关于」写的是「版本 {s.version}」，于是每个装出去的版本都显示「版本 0.0.0」；
 * - 备份文件头里的 appVersion 同样是 0.0.0，恢复/排查时认不出是哪个版本产的。
 *
 * 取值顺序（任一成功即可）：
 * ① resources/version.json —— 构建期由 scripts/write-version.mjs 从 package.json 派生，
 *    通过 extraResources 放到 asar **之外**，纯 fs 读，打包态一定读得到；
 * ② 应用目录（asar）下的 package.json —— 开发态就是项目根那份；
 * ③ 兜底 app.getVersion()。
 *
 * 读不到时返回 '未知版本'而不是空串：页面上要能看出「读不到」，
 * 空白会让人以为是界面坏了。
 */
export function appVersion(): string {
  const candidates: string[] = [];

  // ① 构建期生成的版本文件（打包态）
  try {
    const res = path.join(process.resourcesPath, 'version.json');
    candidates.push(res);
    const pkg = JSON.parse(fs.readFileSync(res, 'utf-8')) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {
    /* 开发态没有这个文件（或读不到），继续往下试 */
  }

  // ② 应用自己的 package.json（开发态 = 项目根；打包态 = asar 内）
  try {
    const pkgPath = path.join(app.getAppPath(), 'package.json');
    candidates.push(pkgPath);
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {
    /* 读不到就兜底 */
  }

  // ③ 兜底
  try {
    const v = app.getVersion();
    if (v && v !== '0.0.0') return v;
  } catch {
    /* ignore */
  }
  console.error('[app-version] 版本号读取失败，已尝试：', candidates.join(' | '));
  return '未知版本';
}

/**
 * 对外**展示**用的版本名（Vbeta-fix[N]，当前 Vbeta-fix8）。
 *
 * 为什么与 `appVersion()` 分开：
 * - `package.json` 的 `version` 必须是合法 semver（当前 `1.0.0-beta.8`），否则 npm /
 *   electron-builder 直接构建失败；但老师看到的版本名是 `Vbeta-fix8` 这种形式。
 * - 所以内部保留 semver 给工具链，展示值取 `displayVersion`（构建期写进 version.json 的 `display`）。
 *
 * 读不到 `display` 时回落到 `appVersion()` —— 老版本产物的 version.json 没有这个字段。
 */
export function appDisplayVersion(): string {
  try {
    const res = path.join(process.resourcesPath, 'version.json');
    const pkg = JSON.parse(fs.readFileSync(res, 'utf-8')) as { display?: unknown; version?: unknown };
    if (typeof pkg.display === 'string' && pkg.display.trim()) return pkg.display.trim();
  } catch {
    /* 开发态没有这个文件 */
  }
  // 开发态：直接读项目根的 package.json
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf-8')) as {
      displayVersion?: unknown;
    };
    if (typeof pkg.displayVersion === 'string' && pkg.displayVersion.trim()) return pkg.displayVersion.trim();
  } catch {
    /* 读不到就回落 */
  }
  return appVersion();
}
