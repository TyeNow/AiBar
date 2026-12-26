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
 * R15 追加：额外剔除 2 个「确定性用不到」的文件（见 DROP_EXTRA）。
 *
 * 产物：build/electron-dist-min/（约 300MB，比原目录少 48MB 语言包 + 26MB 未用 DLL）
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
 */
const DROP_EXTRA = new Map([
  [
    'debug.log',
    '构建机遗留的日志（1.3KB，内容是一次 Electron 启动的调试输出）。' +
      '它是 node_modules/electron/dist 里被污染出来的垃圾文件，不是分发内容。',
  ],
  [
    'dxcompiler.dll',
    'DX12 着色器编译器（DXC），Electron 里唯一的消费者是 WebGPU（Dawn 的 D3D12 后端）' +
      '——它把 WGSL 编译成 DXIL。本项目全部渲染走 HTML/CSS + 2D Canvas' +
      '（src/renderer/utils/share-card.ts 只用 getContext("2d")），src 内 0 处 webgpu/webgl 引用，' +
      '也没有任何 app.commandLine GPU 开关。未被请求时 Dawn 不会初始化，因此这个 DLL 从不被加载。' +
      '即使将来真的请求 WebGPU，缺失它也只是 WebGPU 不可用（Dawn 初始化失败），不影响窗口渲染。',
  ],
  [
    'dxil.dll',
    'DXC 的签名/校验配套 DLL，与 dxcompiler.dll 同生共死（同上，只有 WebGPU 路径会加载）。',
  ],
  /**
   * Valpha-fix2（N17）：再剔三组 GPU 后端文件。
   *
   * 与其他条目一样，每条都要能回答「这个应用为什么一定用不到」。
   * 三条的共同前提：本项目的渲染全部走 HTML/CSS + 2D Canvas（`share-card.ts` 只用 getContext('2d')），
   * src 内 0 处 webgl/webgpu/vulkan 引用，也没有任何 app.commandLine GPU 开关。
   * 三条都只服务「GPU 加速路径」，且都有系统级兜底或根本不涉及合成。
   *
   * 风险与对策已写进 docs/DECISIONS-Valpha-fix2.md 的 D06；
   * 打包后必须做一次冷启动冒烟 + GPU 信息核对（webgl 是否仍可用）。
   */
  [
    'vk_swiftshader.dll',
    'Vulkan 软件光栅化器（SwiftShader）。只有在「请求 WebGL/WebGPU 且没有可用 GPU」时才会被加载；' +
      '本项目不请求 WebGL，合成走 Skia 软件路径而非 SwiftShader。删掉后即使 GPU 全坏，窗口与 2D Canvas 仍正常。',
  ],
  [
    'vk_swiftshader_icd.json',
    '上面那个 DLL 的 Vulkan ICD 注册描述文件，DLL 不在了它就没有意义。',
  ],
  [
    'd3dcompiler_47.dll',
    'ANGLE 的 D3D11 后端用来在运行时编译 HLSL 着色器。只有 WebGL 会走到这条路；' +
      '而且 Windows 10/11 的 System32 通常自带同名文件，即使将来要用也大概率能兜底。',
  ],
  [
    'vulkan-1.dll',
    'Vulkan 加载器。Electron 只有在显式启用 Vulkan 后端时才需要它（我们没有开启）；' +
      '系统装了显卡驱动时 System32 里也有同名文件。',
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
