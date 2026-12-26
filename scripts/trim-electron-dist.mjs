/**
 * 生成「精简版 electron 分发目录」（V1.8.5 瘦身，R15 继续瘦身）。
 *
 * 为什么不用 electron-builder 的 electronLanguages：
 * 那个选项的实现在 ElectronFramework.deleteNonMatchedLanguages —— 它是
 * **先把整个 electron dist 复制过去，再把不要的语言包删掉**。
 * 本机 WorkBuddy 的 safe-delete 守卫对「一轮里删超过 50 个文件」会 fail-closed 拒绝，
 * 于是这一步直接让构建失败（locales 目录 55 个文件）。
 *
 * 所以改成「复制时就只带需要的语言」：一个文件都不删，天然绕开守卫，
 * 而且在任何机器上都能复现（不依赖 WorkBuddy 的内部开关）。
 *
 * Vbeta / #70：GPU / 媒体 DLL 一律不再剔除（理由见 DROP_EXTRA 上方说明）；
 * 只删非中英语言包与一个构建垃圾文件。
 *
 * 产物：build/electron-dist-min/（比原目录少约 48MB 语言包）。
 * 该产物目前**不参与正式打包**，见下方 DROP_EXTRA 注释，别把它配成 electronDist。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

/** 只保留这两种语言：界面是中文，英文兜底 */
const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak']);

/**
 * 除了「非中英语言包」之外，额外不复制的内容。
 * 每条都必须写清「为什么这个应用一定用不到」，否则不要加进来。
 *
 * Vbeta / #70 纠错：这里原来还列了 6 个 GPU / 媒体 DLL，理由是
 * 「src 内 0 处 webgl/webgpu 引用，全部渲染走 2D Canvas」。这个论断**早已过时且是错的**：
 * 实验台 src/renderer/components/LabWindow.tsx 是 `import * as THREE from 'three'` +
 * `new THREE.WebGLRenderer({ canvas, ... })`，3D 实验全靠 WebGL。一体机 GPU 环境千奇百怪，
 * 没有硬件加速时 WebGL 要靠 ANGLE + SwiftShader 软件兜底，下面这几件缺一不可：
 *   d3dcompiler_47.dll            —— ANGLE D3D11 后端运行时编译 HLSL
 *   vk_swiftshader.dll / _icd.json / vulkan-1.dll —— ANGLE Vulkan 软件后端
 * dxcompiler.dll / dxil.dll 理论上只服务 WebGPU（D3D12/DXC），但既然无法在 Windows
 * 一体机上逐一实测各种驱动组合，也不为省几 MB 冒「实验台白屏」的风险，一律保留。
 * ffmpeg.dll 同理：语音识别走 getUserMedia → AudioContext → 手写 WAV，但教学一体机上
 * 仍可能播放媒体，删掉无法在 Linux 沙箱里验证。
 *
 * 另外：electron-builder.yml 的 electronDist 指向的是**完整分发**
 * build/electron-win32-x64，本脚本产物 build/electron-dist-min 目前并不参与正式打包；
 * 保留脚本只为历史兼容。千万不要把它配回 electronDist（fix19 曾因此回退过）。
 */
const DROP_EXTRA = new Map([
  [
    'debug.log',
    '构建机遗留的日志（1.3KB，内容是一次 Electron 启动的调试输出）。' +
      '它是 node_modules/electron/dist 里被污染出来的垃圾文件，不是分发内容。',
  ],
]);

/**
 * fix3：Linux 沙箱交叉打包时 `node_modules/electron/dist` 是 Linux 版（或根本没下载），
 * 用 AIBAR_ELECTRON_DIST_SRC 指向预先下载的 win32-x64 Electron 发行目录。
 * 不设这个变量时行为与原来完全一致（真机 Windows 构建走默认路径）。
 */
const SRC = process.env.AIBAR_ELECTRON_DIST_SRC
  ? path.resolve(process.env.AIBAR_ELECTRON_DIST_SRC)
  : path.join(root, 'node_modules', 'electron', 'dist');
const DST = path.join(root, 'build', 'electron-dist-min');

if (!fs.existsSync(SRC)) {
  console.error(`[trim-electron] 找不到 electron 分发目录：${SRC}`);
  console.error('[trim-electron] 先执行 npm install。');
  process.exit(1);
}

/*
 * Valpha-fix7：源目录必须真的是 **Windows** 分发。
 *
 * 踩过的坑：Linux 沙箱里跑过一次 `node node_modules/electron/install.js`，
 * 它按当前平台装了 **Linux** 版；于是这个脚本把 Linux 分发「精简」成
 * build/electron-dist-min，electron-builder 拿着它打出一个 141MB、里面塞着
 * `electron`（ELF）与 `libvk_swiftshader.so` 的安装包 —— 安装不报错，双击打不开。
 * 只认 electron.exe 一条判据就够，代价是一秒，收益是避免发一个跑不起来的包。
 */
if (!fs.existsSync(path.join(SRC, 'electron.exe'))) {
  const sample = fs
    .readdirSync(SRC)
    .filter((n) => /\.(so|exe|dll)$/.test(n) || n === 'electron')
    .slice(0, 6)
    .join(', ');
  console.error(`[trim-electron] 源目录不是 Windows 版 electron 分发（缺 electron.exe）：${SRC}`);
  console.error(`[trim-electron] 目录里看到：${sample || '(空)'}`);
  console.error('[trim-electron] Linux 沙箱请用 AIBAR_ELECTRON_DIST_SRC 指向 win32-x64 发行目录，例如：');
  console.error('  AIBAR_ELECTRON_DIST_SRC=build/electron-win32-x64 node scripts/build-win.mjs');
  process.exit(1);
}

fs.mkdirSync(path.dirname(DST), { recursive: true });

let skipped = 0;
const dropped = new Map();

/**
 * 过滤：locales 目录里只要 zh-CN / en-US，其余 .pak 一律不复制；
 * DROP_EXTRA 里的文件也不复制。
 * 注意是「不复制」而不是「复制完再删」——删除会撞上 safe-delete 的批量闸门。
 */
function filter(src) {
  const rel = path.relative(SRC, src).split(path.sep).join('/');
  if (rel.startsWith('locales/') && rel.endsWith('.pak') && !KEEP_LOCALES.has(path.basename(rel))) {
    skipped += 1;
    return false;
  }
  if (DROP_EXTRA.has(rel)) {
    dropped.set(rel, (dropped.get(rel) || 0) + 1);
    return false;
  }
  return true;
}

fs.cpSync(SRC, DST, { recursive: true, force: true, filter });

/**
 * 兜底清理：
 * ① 若上一轮留下了别的语言包（改过 KEEP_LOCALES 才会发生）；
 * ② DROP_EXTRA 里的文件（上一轮还没进清单时被复制进来的）。
 * 逐个删 —— 单轮删除数远低于守卫的 50 个阈值。
 */
let removed = 0;
const unlinkQuietly = (p) => {
  try {
    fs.unlinkSync(p);
    removed += 1;
  } catch (err) {
    console.warn(`[trim-electron] 删不掉 ${path.relative(root, p)}：${err.message}`);
  }
};

const localesDir = path.join(DST, 'locales');
if (fs.existsSync(localesDir)) {
  for (const name of fs.readdirSync(localesDir)) {
    if (name.endsWith('.pak') && !KEEP_LOCALES.has(name)) {
      unlinkQuietly(path.join(localesDir, name));
    }
  }
}
for (const rel of DROP_EXTRA.keys()) {
  const p = path.join(DST, ...rel.split('/'));
  if (fs.existsSync(p)) unlinkQuietly(p);
}

const sizeOf = (dir) => {
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        try {
          total += fs.statSync(p).size;
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(dir);
  return (total / 1048576).toFixed(0);
};

const droppedList = [...DROP_EXTRA.keys()].filter((rel) => !fs.existsSync(path.join(DST, ...rel.split('/'))));
console.log(
  `[trim-electron] ${path.relative(root, DST)} 就绪：跳过 ${skipped} 个语言包` +
    `，剔除未用文件 ${droppedList.length} 个（${droppedList.join(', ')}）` +
    (removed ? `，清理残留 ${removed} 个` : '') +
    `，体积 ${sizeOf(DST)} MB（源 ${sizeOf(SRC)} MB）`,
);
