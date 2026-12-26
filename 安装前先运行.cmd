@echo off
chcp 65001 >nul
title AiBAR Valpha-fix5 安装准备
cd /d "%~dp0"
echo.
echo   AiBAR Valpha-fix5 安装准备
echo   ------------------------------------------------------------
echo   本安装包使用本包自带的自签代码签名证书签名。
echo   下面三步会把证书加入本机信任，让 Windows 把发布者显示为 AiBAR。
echo.

rem  fix5 修复：旧脚本把证书名写死成 aibar-fix3-cert.cer，而包里放的是
rem  aibar-fix4/fix5-cert.cer —— 证书导入那两步其实一直是断的，
rem  老师装完仍会看到「未知发布者」。改成通配符，跟安装包的定位方式一致。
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
powershell -NoProfile -ExecutionPolicy Bypass -Command "Import-Certificate -FilePath '%CERT%' -CertStoreLocation Cert:\CurrentUser\TrustedPublisher -Confirm:$false -ErrorAction SilentlyContinue | Out-Null"

echo   正在 3/3 信任证书链（系统会弹一次确认框，点「是」即可）...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Import-Certificate -FilePath '%CERT%' -CertStoreLocation Cert:\CurrentUser\Root -ErrorAction SilentlyContinue | Out-Null"

echo.
echo   准备完成，正在启动安装程序...
echo.

rem  旧脚本写死 AiBAR-Setup-1.0.0-alpha.exe 导致安装程序不启动，已改通配符。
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
