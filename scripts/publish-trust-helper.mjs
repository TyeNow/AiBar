/**
 * 发布「一键信任 + 解除下载锁定」工具（V1.8.5）。
 *
 * 背景：AiBAR 用的是**自签代码签名证书**（CN=AiBAR，代码签名用途，有效期至 2029-10-29）。
 * 自签证书在别人的电脑上默认不被信任，所以老师第一次装会遇到两种拦截：
 *   ① Windows Defender SmartScreen 的「Windows 已保护你的电脑」蓝屏
 *      —— 根因是文件带「来自互联网」的下载标记（Mark-of-the-Web），与证书无关；
 *   ② 「未知发布者」—— 根因是证书链不被信任。
 *
 * 对策（都不需要管理员权限）：
 *   · Unblock-File 去掉下载标记 → SmartScreen 不再检查，安装不再弹蓝屏；
 *   · 把证书装进**当前用户**的 TrustedPublisher → 「未知发布者」消失，显示发布者 AiBAR；
 *   · 再装进 Root（会弹一次系统确认框，老师点「是」）→ 签名链完整，属性里显示「签名有效」。
 *
 * 事实依据：Windows 的信任是**按机器/按用户**存放的，没有任何工具能让别人的电脑
 * 自动信任一个自签证书 —— 所以「一键信任」是唯一可靠且诚实的做法。
 *
 * 本脚本把工具放到**安装包旁边**（不是装进程序目录）：老师要先拿到这个工具。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

/**
 * 证书位置：本机由 New-SelfSignedCertificate 生成后导出到 %LOCALAPPDATA%\aibar-signing。
 * 注意：部分 shell（Git Bash / 精简版 PowerShell 环境）里 LOCALAPPDATA 是空的，
 * 所以这里按多个候选位置依次找，找到即止。
 */
function resolveCertPath() {
  const name = 'aibar-cert.cer';
  const candidates = [
    process.env.AIBAR_CERT_PATH,
    /*
     * Valpha-fix7：**先认本仓库实际签名用的那张证书**。
     *
     * 签名走的是 `scripts/build-win.mjs` 里的 `cert-fix3/aibar-sign.crt`
     * （Subject: CN=AiBAR Code Signing，2030 到期），而根目录那份 `aibar-cert.cer`
     * 是更早的 CN=AiBAR（2029 到期）——两张不是同一把钥匙。
     * fix7 打包时就是这样：EXE 用新证书签、四件套发的是旧证书，
     * 老师照着「安装前先运行.cmd」导完，安装时照样显示「未知发布者」，
     * 而且没有任何一步会报错。所以顺序必须是「签名证书优先，旧名兜底」，
     * 且 build-win 会把签名证书通过 AIBAR_CERT_PATH 显式传进来。
     */
    path.join(root, 'cert-fix3', 'aibar-sign.crt'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'aibar-signing', name),
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'AppData', 'Local', 'aibar-signing', name),
    process.env.HOME && path.join(process.env.HOME, '.local', 'share', 'aibar-signing', name),
    path.join('C:\\', 'Users', process.env.USERNAME ?? '', 'AppData', 'Local', 'aibar-signing', name),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

/** 从 electron-builder.yml 里读输出目录（那个目录名每次构建都会换，写死会漏） */
function resolveOutputDir() {
  const yml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf-8');
  const m = yml.match(/^\s*output:\s*(\S+)\s*$/m);
  if (!m) throw new Error('electron-builder.yml 里找不到 output 配置');
  return path.join(root, m[1]);
}

/**
 * 批处理脚本：UTF-8 + chcp 65001，中文才能正常显示。
 *
 * fix5：**证书与安装包一律用通配符定位**。旧模板写死 `aibar-cert.cer` 和
 * `AiBAR-Setup-${version}.exe`，而 electron-builder.yml 的 artifactName 用的是
 * displayVersion（`AiBAR-Setup-Valpha-fix5.exe`），pkg.version 只是合法 semver
 * `1.0.0-alpha` —— 自动生成的脚本指向一个根本不存在的 exe，老师双击后毫无反应；
 * 证书同理，交付目录放的是 `aibar-fix5-cert.cer`，写死旧名会让信任导入静默跳过。
 * 交付目录里已实机校验过的脚本就是下面这份模板，二者保持单一真源。
 */
const CMD = `@echo off
chcp 65001 >nul
title AiBAR __DISPLAY_VERSION__ 安装准备
cd /d "%~dp0"
echo.
echo   AiBAR __DISPLAY_VERSION__ 安装准备
echo   ------------------------------------------------------------
echo   本安装包使用本包自带的自签代码签名证书签名。
echo   下面三步会把证书加入本机信任，让 Windows 把发布者显示为 AiBAR。
echo.

set "CERT="
for %%F in ("%~dp0aibar*-cert.cer") do if not defined CERT set "CERT=%%~fF"
if not defined CERT (
  echo   [错误] 同目录下找不到 aibar*-cert.cer 证书文件。
  echo          请确认解压时保留了全部文件，不要只单独复制 exe。
  pause
  exit /b 1
)
echo   找到证书：%CERT%

echo   正在 1/3 解除「来自互联网」的安全标记...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem -LiteralPath '%~dp0' -Filter *.exe | Unblock-File -ErrorAction SilentlyContinue"
echo   正在 2/3 信任 AiBAR 签名证书（发布者显示为 AiBAR）...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Import-Certificate -FilePath '%CERT%' -CertStoreLocation Cert:\\CurrentUser\\TrustedPublisher -Confirm:$false -ErrorAction SilentlyContinue | Out-Null"
echo   正在 3/3 信任证书链（系统会弹一次确认框，点「是」即可）...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Import-Certificate -FilePath '%CERT%' -CertStoreLocation Cert:\\CurrentUser\\Root -ErrorAction SilentlyContinue | Out-Null"

echo.
echo   准备完成，正在启动安装程序...
echo.
set "SETUP="
for %%F in ("%~dp0AiBAR-Setup-*.exe") do if not defined SETUP set "SETUP=%%~fF"
if not defined SETUP (
  echo   [错误] 同目录下没找到 AiBAR-Setup-*.exe 安装包。
  echo          请确认解压时保留了全部文件。
  pause
  exit /b 1
)
echo   找到安装包：%SETUP%
start "" "%SETUP%"
echo.
echo   如果安装程序没有自动弹出，请手动双击同目录下的安装包。
echo   安装时若仍提示「未知发布者」，请重启一次电脑再试。
echo.
pause
`;

const README = `AiBAR 安装说明（老师看这一页就够了）
==========================================

版本：__DISPLAY_VERSION__（Alpha 试用版）
  这是供小范围试用的预发布版本，不是正式发售版。功能还在打磨，
  遇到问题请按最后一节导出诊断包发给我们 —— 你的反馈比什么都值钱。

【第 1 步】双击「安装前先运行.cmd」
  这一次点击会做三件事：解除文件的安全标记、信任 AiBAR 的数字签名、然后自动打开安装程序。
  如果弹出一个证书确认框（标题带「安全警告」），点「是」即可 —— 这是 Windows 在确认
  你信任 AiBAR 自己的签名证书，不会影响电脑安全。

【第 2 步】安装
  安装程序会自己打开，一路「下一步」即可。
  默认装在当前用户目录下，不需要管理员权限。

【第 3 步】首次使用（2 分钟）
  1. 先在网页后台 https://aibar.ty2c.com/console/ 登录（没有账号就注册），
     在「API 密钥」里填一次自己的 Key，再到「我的模型」勾选要用的模型。
  2. 回到 AiBAR 设置 →「模型与 API」→「云端 AI 网关」，用同一组账号密码登录。
     登录后能看到后台下发的可用模型，以及「用量（只读）」里的今日 / 本月 / 累计消耗。
     桌面端不保存任何 API Key，密钥只在服务端。
  3. 悬浮球：拖动可以换位置，拖到屏幕边缘会变成一条细线。
     点球：平时弹出「实况窗」聊天；只有「PPT 正在全屏放映」且「课表显示正在上课」
     时才打开「3D 可互动实验台」（能转视角、拖参数、看实时读数，11 个实验覆盖数理化生）。
     只是开着 PPT 备课、或没接课表，点球都是实况窗；想主动要题解，点球面徽标
     或托盘菜单「实验台」。
  （高级可选项：不走云端时也能在「模型与 API」里本地直连，自己填地址和 Key，
    但那样密钥会留在这台电脑上，一般不需要。）

【接上课表（可选，但强烈建议）】
  AiBAR 不自建课表 —— 课表从你已经在用的 ClassIsland 读。
  Windows 上 ClassIsland 只有 zip 便携版（解压即用），所以要告诉 AiBAR 它在哪：

  1. 安装 / 解压 ClassIsland 到某个目录（官方要求：路径不能含中文）
  2. 打开 AiBAR 设置 →「ClassIsland」
  3. 在「ClassIsland 目录」里填下面任意一种，填完会自动读取：
       · 解压目录本身     例：D:\\ClassIsland
       · 解压目录下的 data 文件夹   例：D:\\ClassIsland\\data
  4. 把「课表来源」选成「从 ClassIsland 自动读取」

  选这一项之后，你在 ClassIsland 里改课、临时调课、单双周轮换，
  AiBAR 都会跟着变 —— 不需要重新导入。

【Alpha 版的已知限制（请知悉，别当成 bug）】
  1. 多屏 / 投影仪插拔：球和聊天窗会记住自己在哪块屏上，但「混合 DPI 缩放」
     （比如笔记本 150% + 投影仪 100%）下的位置精度我们还没在真机上验证过。
     如果球的位置看起来偏了，拖回来一次就会记住。
  2. 旧版 ClassIsland：如果你用的是较旧的发行版，ClassIsland 里「当天临时调课」
     可能读不出来（表现为 AiBAR 不知道今天调过课）。常规周课表不受影响。
  3. 路径含中文：只做了提示文案，没有做强制校验。ClassIsland 官方要求
     运行路径不能含中文，请照它的要求填。
  4. 课表读取是每 30 秒重新读一次文件，不是实时推送。改完课最多等半分钟。
  5. 以下功能仍在实验阶段，可能不稳定：许可询问弹窗、主动模式的按科目触发。
  6. 3D 实验台用本机显卡的 WebGL 渲染；极少数禁用硬件加速的一体机上可能退化为
     中文提示页，此时在 Windows 显示设置里打开硬件加速即可。

【遇到问题？】
  设置 →「关于」→「导出诊断包」，把生成的那个 zip 文件发给我们就行，
  里面包含版本号、系统信息和错误日志（不含任何 API Key）。

  如果问题跟课表有关，请顺手把 ClassIsland 里 Profiles 目录下那个 .json
  文件也发一份（在解压目录的 data\\Profiles 下）—— 那是课表原始数据，
  我们据此能立刻判断是不是版本字段差异。
`;

/** 主流程 */
const outDir = resolveOutputDir();
if (!fs.existsSync(outDir)) {
  console.error(`[trust-helper] 输出目录不存在：${outDir}（是不是还没打包？）`);
  process.exit(1);
}
const CERT_SRC = resolveCertPath();
if (!CERT_SRC) {
  console.error('[trust-helper] 找不到签名证书（cert-fix3/aibar-sign.crt 或 aibar-cert.cer），尝试过的位置：');
  console.error('  %LOCALAPPDATA%\\aibar-signing\\aibar-cert.cer');
  console.error('  %USERPROFILE%\\AppData\\Local\\aibar-signing\\aibar-cert.cer');
  console.error('  或用 AIBAR_CERT_PATH 环境变量指定');
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
const version = pkg.version;
/**
 * 对外展示的版本名（V1.0.0-alpha）。
 * package.json 的 `version` 必须是合法 semver（工具链要求），
 * 老师看到的应是 `displayVersion`（如 Valpha）。
 */
const displayVersion =
  typeof pkg.displayVersion === 'string' && pkg.displayVersion.trim() ? pkg.displayVersion.trim() : version;

// 证书随版本走名：Valpha-fix5 → aibar-fix5-cert.cer，与交付目录四件套一致。
// 脚本里用 aibar*-cert.cer 通配，两种命名都能命中。
const certName = `aibar-${displayVersion.replace(/^Valpha-/, '')}-cert.cer`;

fs.copyFileSync(CERT_SRC, path.join(outDir, certName));
fs.writeFileSync(path.join(outDir, '安装前先运行.cmd'), CMD.replaceAll('__DISPLAY_VERSION__', displayVersion), 'utf-8');
fs.writeFileSync(path.join(outDir, '安装说明.txt'), README.replaceAll('__DISPLAY_VERSION__', displayVersion), 'utf-8');

// 自校验：脚本里那两个通配符必须真的能命中本批产物，否则等于又发了个点不动的 cmd。
// 这是 fix5 的防回潮闸门 —— 以后 artifactName / 证书名再改，这里会当场报错而不是等老师反馈。
const entries = fs.readdirSync(outDir);
const setupHit = entries.find((f) => /^AiBAR-Setup-.*\.exe$/i.test(f) && !f.includes('__uninstaller'));
const certHit = entries.find((f) => /^aibar.*-cert\.cer$/i.test(f));
if (!setupHit || !certHit) {
  console.error('[trust-helper] 通配符自校验失败：');
  if (!setupHit) console.error('  输出目录里没有 AiBAR-Setup-*.exe，脚本会找不到安装包');
  if (!certHit) console.error('  输出目录里没有 aibar*-cert.cer，脚本会跳过证书导入');
  process.exit(1);
}
const generatedCmd = fs.readFileSync(path.join(outDir, '安装前先运行.cmd'), 'utf-8');
if (!generatedCmd.includes('AiBAR-Setup-*.exe') || !generatedCmd.includes('aibar*-cert.cer')) {
  console.error('[trust-helper] 生成的 cmd 仍写死了文件名，拒绝发布');
  process.exit(1);
}

console.log(`[trust-helper] 已放置到 ${outDir}`);
console.log(`[trust-helper]   ${certName}      —— 签名证书（公开部分）`);
console.log('[trust-helper]   安装前先运行.cmd      —— 一键信任 + 解除锁定 + 启动安装');
console.log('[trust-helper]   安装说明.txt          —— 给老师看的三步说明');
console.log(`[trust-helper]   通配符自校验 OK → ${setupHit} / ${certHit}`);
