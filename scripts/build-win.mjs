#!/usr/bin/env node
/**
 * build-win.mjs —— Linux 沙箱里交叉打 Windows 安装包（V1.8.5 起的实际发布路径）。
 *
 * 为什么单独一个脚本：`npm run dist` 那串里有两步只在 Windows 构建机上有意义
 * （trim 依赖 node_modules/electron/dist、sign-artifacts 依赖 signtool + Windows 证书库），
 * 在本沙箱里前者会因为目录不存在直接 exit(1)、后者根本跑不起来。
 * 于是「实际发布路径」一直靠手工敲命令，容易漏步、也复现不了。
 *
 * 这条路径做四件事：
 *   ① 构建（write-version → tsc → vite）
 *   ② 准备 electron 分发目录（有 node_modules/electron/dist 就重新精简，没有就复用 build/electron-dist-min）
 *   ③ electron-builder --win nsis x64 交叉打包（signAndEditExecutable:false，签名交给下一步）
 *   ④ osslsigncode 三处显式签名（win-unpacked/AiBAR.exe、elevate.exe、Setup.exe）
 *   ⑤ 生成随包的四件套（证书 / 安装前先运行.cmd / 安装说明.txt 由 publish-trust-helper 产出）
 *
 * 用法：node scripts/build-win.mjs [--skip-build]
 * 退出码 0 = 全流程成功且签名验过；非 0 = 有失败（不吞错）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const skipBuild = process.argv.includes('--skip-build');

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
  if (r.status !== 0) {
    console.error(`[build-win] 失败：${cmd} ${args.join(' ')}（exit ${r.status}）`);
    process.exit(1);
  }
}

function readOutputDir() {
  const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf-8');
  const m = yml.match(/^\s*output:\s*(\S+)\s*$/m);
  if (!m) throw new Error('electron-builder.yml 里找不到 output 配置');
  return path.join(ROOT, m[1]);
}

// ① 构建
if (!skipBuild) {
  console.log('[build-win] ① 构建 renderer / main / version');
  sh('npm', ['run', 'build']);
} else {
  console.log('[build-win] ① 跳过构建（--skip-build）');
}

// ② electron 分发目录
const DIST_MIN = path.join(ROOT, 'build', 'electron-dist-min');
const ELECTRON_DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');
/** 预先下载好的 win32-x64 分发（Linux 沙箱交叉打包的正确来源） */
const WIN_DIST = path.join(ROOT, 'build', 'electron-win32-x64');
const electronExe = path.join(DIST_MIN, 'electron.exe');
/*
 * Valpha-fix7：只要手头有 win32 分发，就优先用它，**不要**再去读 node_modules/electron/dist。
 * 那个目录在本沙箱里是 Linux 版（npm install 按当前平台装的），拿它精简出来的
 * 安装包会带着 ELF 可执行文件与 .so，打出来 141MB，装完双击没反应。
 * trim 里也加了同样的判据（缺 electron.exe 直接失败），这里先选对来源。
 */
if (!process.env.AIBAR_ELECTRON_DIST_SRC && fs.existsSync(path.join(WIN_DIST, 'electron.exe'))) {
  process.env.AIBAR_ELECTRON_DIST_SRC = WIN_DIST;
  console.log('[build-win] ② 分发源：build/electron-win32-x64（win32-x64）');
}
if (process.env.AIBAR_ELECTRON_DIST_SRC) {
  console.log('[build-win] ② 重新精简 electron 分发目录（源：' + path.relative(ROOT, process.env.AIBAR_ELECTRON_DIST_SRC) + '）');
  sh('node', ['scripts/trim-electron-dist.mjs']);
} else if (fs.existsSync(ELECTRON_DIST)) {
  console.log('[build-win] ② 重新精简 electron 分发目录');
  sh('node', ['scripts/trim-electron-dist.mjs']);
} else if (fs.existsSync(electronExe)) {
  console.log('[build-win] ② 复用已有的 build/electron-dist-min（源目录不存在，无需再精简）');
} else {
  console.error('[build-win] ② 既没有 node_modules/electron/dist，也没有 build/electron-dist-min，先 npm install');
  process.exit(1);
}

// ③ Windows 交叉打包
console.log('[build-win] ③ electron-builder --win nsis x64');
sh('npx', ['electron-builder', '--win', 'nsis', '--x64', '--config', 'electron-builder.yml']);

const outDir = readOutputDir();
const exePath = path.join(outDir, 'win-unpacked', 'AiBAR.exe');
if (!fs.existsSync(exePath)) {
  console.error(`[build-win] ③ 打包后找不到 ${path.relative(ROOT, exePath)}`);
  process.exit(1);
}

// ④ osslsigncode 三处签名
// 用 crt + key 而不是 p12：p12 的导入密码不在任何文档里，而这份 key 是明文的、能直接用。
// （上一版 fix5 的包就是这个证书签的，Subject 一致：CN=AiBAR Code Signing, O=AiBAR, C=CN）
const crt = path.join(ROOT, 'cert-fix3', 'aibar-sign.crt');
const key = path.join(ROOT, 'cert-fix3', 'aibar-sign.key');
if (!fs.existsSync(crt) || !fs.existsSync(key)) {
  console.error(`[build-win] ④ 缺少签名材料：${path.relative(ROOT, crt)} / ${path.relative(ROOT, key)}`);
  process.exit(1);
}

const setupExe = fs.readdirSync(outDir).find((f) => /^AiBAR-Setup-.*\.exe$/i.test(f) && !f.includes('__uninstaller'));
const signTargets = [
  exePath,
  path.join(outDir, 'win-unpacked', 'resources', 'elevate.exe'),
  ...(setupExe ? [path.join(outDir, setupExe)] : []),
];

/**
 * Vbeta-fix1：时间戳服务是**外部依赖**，不能让它决定这次能不能交付 EXE。
 * 线上实测 http://timestamp.digicert.com 返回 404；sectigo / mesign / globalsign 可达。
 * 策略：首选可达的时间戳；一旦失败就整批降级为「无时间戳签名」——
 * Authenticode 签名本身依然有效、验签照样通过，只是没有 RFC3161 计数器签名，
 * 不影响老师双击安装，也不影响「未知发布者」的解决（那靠随包证书）。
 * 可用 AIBAR_TS_URL 覆盖；设为空字符串可强制不带时间戳。
 */
const TS_URL = process.env.AIBAR_TS_URL ?? 'http://timestamp.sectigo.com';
let tsUrl = TS_URL;

const signOne = (target, ts) => {
  const signed = `${target}.signed`;
  try { fs.unlinkSync(signed); } catch { /* 清掉上次失败残留，避免覆盖时报文件已存在 */ }
  const args = [
    'sign', '-certs', crt, '-key', key, '-h', 'sha256',
    '-n', 'AiBAR', '-i', 'https://aibar.local',
    ...(ts ? ['-ts', ts] : []),
    '-in', target, '-out', signed,
  ];
  const r = spawnSync('osslsigncode', args, { cwd: ROOT, encoding: 'utf-8' });
  if (r.status !== 0) {
    console.warn(
      `[build-win] 签名未成功${ts ? `（时间戳 ${ts}）` : ''}：` +
      `${String(r.stderr ?? r.stdout ?? '').trim().slice(0, 300)}`,
    );
    return false;
  }
  fs.renameSync(signed, target);
  return true;
};

console.log('[build-win] ④ osslsigncode 签名');
for (const target of signTargets) {
  if (!fs.existsSync(target)) {
    console.warn(`[build-win] 跳过（不存在）：${path.relative(ROOT, target)}`);
    continue;
  }
  let ok = signOne(target, tsUrl);
  if (!ok && tsUrl) {
    console.warn('[build-win] 时间戳服务不可用 → 降级为无时间戳签名（Authenticode 仍有效，验签照常做）');
    tsUrl = '';
    ok = signOne(target, '');
  }
  if (!ok) {
    console.error(`[build-win] ④ 签名失败：${path.relative(ROOT, target)}`);
    process.exit(1);
  }
  // 立即验签：签了但验不过等于没签（fix3 的教训）
  const v = spawnSync('osslsigncode', ['verify', '-CAfile', crt, target], { encoding: 'utf-8' });
  const good = /Succeeded/i.test(`${v.stdout}${v.stderr}`);
  console.log(`[build-win] ${good ? '✓' : '✗'} ${path.relative(ROOT, target)}`);
  if (!good) {
    console.error(v.stdout ?? '', v.stderr ?? '');
    process.exit(1);
  }
}

// ⑤ 四件套
// 必须把**这次签名用的证书**显式传下去：helper 以前按固定名找 `aibar-cert.cer`，
// 而仓库里那份是更早的另一张证书（CN=AiBAR / 2029），签这张包的是
// `cert-fix3/aibar-sign.crt`（CN=AiBAR Code Signing / 2030）。
// 发错证书的后果不是报错，是老师导完仍然显示「未知发布者」——静默失效，最难查。
console.log('[build-win] ⑤ 生成随包四件套');
sh('node', ['scripts/publish-trust-helper.mjs'], { env: { ...process.env, AIBAR_CERT_PATH: crt } });

// ⑤' 证书一致性自校验：四件套里发出去的那张必须与签名用的那张逐字节相同。
// 「签了但验不过等于没签」的同一条道理：发了不等于发对。
const shippedCert = fs.readdirSync(outDir).find((f) => /^aibar-.*-cert\.cer$/.test(f));
if (!shippedCert) {
  console.error('[build-win] ⑤ 自校验失败：交付目录里没有 aibar-*-cert.cer');
  process.exit(1);
}
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const certSha = sha(crt);
const shippedSha = sha(path.join(outDir, shippedCert));
if (certSha !== shippedSha) {
  console.error('[build-win] ⑤ 自校验失败：交付的证书与签名证书不是同一张');
  console.error(`  签名用：${path.relative(ROOT, crt)} → ${certSha}`);
  console.error(`  交付的：${shippedCert} → ${shippedSha}`);
  process.exit(1);
}
console.log(`[build-win] ✓ 证书一致性：${shippedCert} == ${path.relative(ROOT, crt)}`);

console.log('[build-win] 完成。产物目录：', path.relative(ROOT, outDir));
