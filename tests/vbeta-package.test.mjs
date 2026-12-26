/**
 * Vbeta / #70 回归：安装包瘦身只许「零功能风险」，别把一体机搞白屏。
 *
 * fix25 安装包 96,082,128 B，Gitee 单附件 100M 上限只剩约 3.9MB。
 * 实测各文件 LZMA 压缩后：LICENSES.chromium.html 19.53MB → 0.18MB（删了没收益还有
 * 合规风险）；三张 PNG 壁纸 3.12MB 因为 PNG 已压缩，LZMA 几乎压不动，等于原样进包。
 * 把壁纸转成高质 JPEG（q=94 / 4:4:4，平均像素误差 < 1）后共 0.49MB，净省约 2.6MB。
 *
 * 同时钉死一条更重要的底线：实验台是 Three.js WebGLRenderer，一体机没硬件加速时
 * 靠 ANGLE + SwiftShader 兜底。trim 脚本里那套「项目 0 处 WebGL 引用、可以删 GPU DLL」
 * 的旧论证是错的，不许再出现（fix19 曾因此回退过一次）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const codeOnly = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
/** yml 只看配置项，注释里提到文件名不算「被打包」 */
const ymlCode = (s) => s.replace(/^\s*#.*$/gm, '');

/* ------------------------------------------------ ① 壁纸 */
test('打包目录里两张壁纸都是 JPEG，总体积远小于原来的 3.12MB PNG', () => {
  const dir = path.join(root, 'build', 'wallpapers');
  const files = fs.readdirSync(dir).filter((f) => !f.startsWith('.'));
  assert.equal(files.length, 2, '深色 / 浅色各一张');
  for (const f of files) {
    assert.match(f, /\.jpg$/i, `${f} 必须是 JPEG（PNG 压不动，会原样进安装包）`);
    // 确认真的能被解码，不是改了扩展名的 PNG
    const buf = fs.readFileSync(path.join(dir, f));
    assert.equal(buf[0], 0xff);
    assert.equal(buf[1], 0xd8);
  }
  const total = files.reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);
  assert.ok(total < 1024 * 1024, `壁纸总量应 < 1MB，实际 ${total} B`);
});

test('原始 PNG 留在打包目录之外，不会被塞回安装包', () => {
  const src = path.join(root, 'build', 'wallpapers-source');
  assert.ok(fs.existsSync(src), '保留无损原图，方便将来换设计时重转');
  assert.ok(fs.readdirSync(src).some((f) => f.endsWith('.png')));
  const yml = read('electron-builder.yml');
  const extra = ymlCode(yml.slice(yml.indexOf('extraResources:'), yml.indexOf('win:')));
  assert.match(extra, /from: build\/wallpapers/);
  assert.doesNotMatch(extra, /wallpapers-source/, '源文件目录不许进 extraResources');
  const filesBlock = ymlCode(yml.slice(yml.indexOf('files:'), yml.indexOf('extraResources:')));
  assert.doesNotMatch(filesBlock, /wallpapers-source/);
});

/* ------------------------------------------------ ② 压缩配置 */
test('NSIS 仍是 maximum + 关掉差分，且只用完整 win32 分发', () => {
  const yml = read('electron-builder.yml');
  assert.match(yml, /compression: maximum/);
  assert.match(yml, /differentialPackage: false/, '差分打包会白交约 10MB，别开回去');
  assert.match(yml, /electronDist: build\/electron-win32-x64/);
  assert.doesNotMatch(yml, /electronDist: build\/electron-dist-min/,
    '精简分发缺 WebGL 软件兜底，一体机上 3D 实验台会退化');
  assert.match(yml, /electronLanguages:[\s\S]*zh-CN[\s\S]*en-US/, '语言包仍只留中英');
});

/* ------------------------------------------------ ③ GPU 底线 */
test('trim 脚本不再删 WebGL 软件渲染兜底 DLL，且承认实验台用 Three.js', () => {
  const trim = read('scripts/trim-electron-dist.mjs');
  assert.match(trim, /THREE\.WebGLRenderer/, '旧注释「0 处 WebGL 引用」必须被纠正');
  assert.match(trim, /不参与正式打包/);
  const executable = codeOnly(trim);
  // 这些名字只能出现在注释里，不能出现在 DROP_EXTRA 的可执行清单里
  for (const dll of [
    'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'd3dcompiler_47.dll',
    'vulkan-1.dll', 'dxcompiler.dll', 'dxil.dll', 'ffmpeg.dll',
  ]) {
    assert.doesNotMatch(executable, new RegExp(`'${dll.replace('.', '\\.')}'`),
      `${dll} 不许再被列进删除清单`);
  }
  assert.match(executable, /'debug\.log'/, '只保留这一个是允许的');
});

test('WebGL 兜底 DLL 在分发源里确实存在（防止源目录被换错）', () => {
  const dist = path.join(root, 'build', 'electron-win32-x64');
  if (!fs.existsSync(path.join(dist, 'electron.exe'))) {
    // 沙箱里可能没预置 win32 分发（真机构建才有），此时只验配置不验文件
    assert.match(read('electron-builder.yml'), /electronDist: build\/electron-win32-x64/);
    return;
  }
  for (const f of ['d3dcompiler_47.dll', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll']) {
    assert.ok(fs.existsSync(path.join(dist, f)), `一体机 WebGL 软件兜底缺 ${f}`);
  }
});
