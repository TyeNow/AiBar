/**
 * 打包后给产物签名（V1.8.5）。
 *
 * 为什么不交给 electron-builder 自带的签名：
 * 它在「找证书」这一步要跑
 *   powershell.exe -NoProfile -NonInteractive -Command "Get-ChildItem -Recurse Cert: -CodeSigningCert ..."
 * 而本机 shell 的 PATH 里没有 powershell.exe（要手动补），PATH 不对时它拿不到证书，
 * 表现是**构建照样成功、但产物根本没签**（Get-AuthenticodeSignature 报 NotSigned）——
 * 极容易被误判成「签了」。时间戳服务器同理（默认 http://timestamp.digicert.com）。
 *
 * 所以改成打包后显式调用 signtool：路径固定、参数固定、失败即报错。
 * signtool 用的是 @electron/windows-sign 自带的那份（node_modules 里，无需联网下载）。
 *
 * 证书：自签代码签名证书 CN=AiBAR（代码签名用途，有效期至 2029-10-29），
 * 私钥在本机 Windows 证书库 CurrentUser\My。
 * 老师那边首次安装会看到「未知发布者」，随包的「安装前先运行.cmd」解决。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

/** signtool 优先用 @electron/windows-sign 自带的那份 */
const SIGNTOOL_CANDIDATES = [
  path.join(root, 'node_modules', '@electron', 'windows-sign', 'vendor', 'signtool.exe'),
  path.join(root, 'node_modules', 'electron-winstaller', 'vendor', 'signtool.exe'),
];

const signtool = SIGNTOOL_CANDIDATES.find((p) => fs.existsSync(p));
if (!signtool) {
  console.error('[sign] 找不到 signtool.exe（node_modules/@electron/windows-sign/vendor/signtool.exe）');
  process.exit(1);
}

/** 证书指纹：可用 AIBAR_CERT_THUMBPRINT 覆盖；默认取我们自建的那张 CN=AiBAR */
const THUMBPRINT = process.env.AIBAR_CERT_THUMBPRINT ?? 'B5FB180D1CB71C99826AA62382739DF25F45B4A0';

/** 从 electron-builder.yml 读输出目录 */
function resolveOutputDir() {
  const yml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf-8');
  const m = yml.match(/^\s*output:\s*(\S+)\s*$/m);
  if (!m) throw new Error('electron-builder.yml 里找不到 output 配置');
  return path.join(root, m[1]);
}

/** 时间戳服务器：加上它，签名才能证明「签的时候确实存在」；不可达时自动退回无时间戳签名 */
const TIMESTAMP_URL = process.env.AIBAR_TIMESTAMP_URL ?? 'http://timestamp.digicert.com';

function run(args) {
  const r = spawnSync(signtool, args, { encoding: 'utf-8', windowsHide: true });
  return { code: r.status ?? -1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

/** 签一个文件：先带时间戳，失败（多半是服务器连不上）就退回不带时间戳 */
function signFile(file) {
  if (!fs.existsSync(file)) {
    console.warn(`[sign] 跳过（不存在）：${path.relative(root, file)}`);
    return false;
  }
  const base = ['sign', '/sha1', THUMBPRINT, '/fd', 'SHA256'];
  const withTs = run([...base, '/tr', TIMESTAMP_URL, '/td', 'SHA256', file]);
  if (withTs.code === 0) {
    console.log(`[sign] ✓ ${path.relative(root, file)}（含时间戳）`);
    return true;
  }
  console.warn(`[sign] 带时间戳签名失败，退回无时间戳：\n${withTs.out}`);
  const plain = run([...base, file]);
  if (plain.code === 0) {
    console.log(`[sign] ✓ ${path.relative(root, file)}（无时间戳）`);
    return true;
  }
  console.error(`[sign] ✗ 签名失败：${path.relative(root, file)}\n${plain.out}`);
  return false;
}

const outDir = resolveOutputDir();
if (!fs.existsSync(outDir)) {
  console.error(`[sign] 输出目录不存在：${outDir}（是不是还没打包？）`);
  process.exit(1);
}

/** 要签的产物：主程序、提权助手、NSIS 安装包与卸载器 */
const targets = [
  path.join(outDir, 'win-unpacked', 'AiBAR.exe'),
  path.join(outDir, 'win-unpacked', 'resources', 'elevate.exe'),
  ...fs
    .readdirSync(outDir)
    .filter((f) => f.endsWith('.exe') || f.endsWith('.__uninstaller.exe'))
    .map((f) => path.join(outDir, f)),
];

let ok = 0;
let failed = 0;
for (const t of targets) {
  if (signFile(t)) ok += 1;
  else failed += 1;
}

console.log(`[sign] 完成：${ok} 个已签，${failed} 个失败`);
if (failed > 0) process.exit(1);
