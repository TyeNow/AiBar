#!/usr/bin/env node
/**
 * 体积构成分析器（R15 瘦身用，零依赖）。
 *
 * 用法：
 *   node scripts/analyze-bundle.cjs [win-unpacked 目录]
 *   默认目录：release-Valpha-5/win-unpacked
 *
 * 输出三段：
 *   1) win-unpacked 根目录/一级目录的体积排行（谁在吃磁盘）
 *   2) 按扩展名聚合（哪类文件最贵）
 *   3) resources/app.asar 内部明细（asar 头里带每个 entry 的原始大小，不需要解包）
 *
 * 注意：这里量的都是「解压后」体积。安装包（NSIS/LZMA）压缩率依内容差异极大
 * （文本能到 10%，PE 二进制约 30-35%，png/pak 几乎不变），所以删之前要看类型。
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const target = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(root, 'release-Valpha-5', 'win-unpacked');

const MIB = 1048576;
const fmt = (bytes) => `${(bytes / MIB).toFixed(2).padStart(9)} MiB`;

if (!fs.existsSync(target)) {
  console.error(`[analyze] 找不到目录：${target}`);
  process.exit(1);
}

/** 递归收集所有文件 { rel, size } */
function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else {
      let size = 0;
      try {
        size = fs.statSync(p).size;
      } catch {
        /* 被占用/无权限，记 0 */
      }
      out.push({ rel: path.relative(base, p).split(path.sep).join('/'), size });
    }
  }
  return out;
}

/**
 * 最小 asar 读取：只读头，不进数据区。
 * 头部结构：[0..3]=4, [4..7]=size, [8..11]=?, [12..15]=jsonLen, [16..]=json
 */
function readAsarHeader(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const jsonLen = head.readUInt32LE(12);
    if (!jsonLen || jsonLen > 64 * MIB) return null;
    const buf = Buffer.alloc(jsonLen);
    fs.readSync(fd, buf, 0, jsonLen, 16);
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** 把 asar 头的树拍平 */
function flattenAsar(node, prefix = '', out = []) {
  if (!node || typeof node !== 'object') return out;
  for (const [name, child] of Object.entries(node.files || {})) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (child && child.files) flattenAsar(child, rel, out);
    else out.push({ rel, size: child.size || 0, unpacked: Boolean(child.unpacked) });
  }
  return out;
}

const files = walk(target);
const total = files.reduce((s, f) => s + f.size, 0);

// ---------- 1) 一级分组 ----------
const groups = new Map();
for (const f of files) {
  const top = f.rel.includes('/') ? f.rel.slice(0, f.rel.indexOf('/')) + '/' : f.rel;
  groups.set(top, (groups.get(top) || 0) + f.size);
}
const groupRows = [...groups.entries()].sort((a, b) => b[1] - a[1]);

// ---------- 2) 扩展名聚合 ----------
const exts = new Map();
for (const f of files) {
  const ext = path.extname(f.rel).toLowerCase() || '(无扩展名)';
  const cur = exts.get(ext) || { size: 0, count: 0 };
  cur.size += f.size;
  cur.count += 1;
  exts.set(ext, cur);
}
const extRows = [...exts.entries()].sort((a, b) => b[1].size - a[1].size);

console.log(`\n===== 1) 一级分组（共 ${fmt(total)}，${files.length} 个文件）=====`);
console.log('  体积          占比        条目');
for (const [name, size] of groupRows.slice(0, 24)) {
  console.log(`${fmt(size)}  ${((size / total) * 100).toFixed(1).padStart(5)}%   ${name}`);
}

console.log(`\n===== 2) 扩展名聚合（Top 20）=====`);
console.log('  体积        占比      文件数   扩展名');
for (const [ext, v] of extRows.slice(0, 20)) {
  console.log(
    `${fmt(v.size)}  ${((v.size / total) * 100).toFixed(1).padStart(5)}%  ${String(v.count).padStart(6)}   ${ext}`,
  );
}

// ---------- 3) app.asar 明细 ----------
const asarPath = path.join(target, 'resources', 'app.asar');
console.log(`\n===== 3) resources/app.asar 内部（Top 20）=====`);
if (!fs.existsSync(asarPath)) {
  console.log('(没有 app.asar)');
} else {
  const header = readAsarHeader(asarPath);
  if (!header) {
    console.log('(asar 头解析失败)');
  } else {
    const entries = flattenAsar(header).sort((a, b) => b.size - a.size);
    const asarTotal = entries.reduce((s, e) => s + e.size, 0);
    console.log(`  asar 磁盘大小 ${fmt(fs.statSync(asarPath).size)}，内部共 ${fmt(asarTotal)}，${entries.length} 个 entry`);
    for (const e of entries.slice(0, 20)) {
      console.log(`${fmt(e.size)}  ${e.rel}`);
    }
    // 一级目录聚合
    const dirs = new Map();
    for (const e of entries) {
      const top = e.rel.includes('/') ? e.rel.slice(0, e.rel.indexOf('/')) + '/' : e.rel;
      dirs.set(top, (dirs.get(top) || 0) + e.size);
    }
    console.log('\n  -- asar 内一级分组 --');
    for (const [name, size] of [...dirs.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`${fmt(size)}  ${name}`);
    }
  }
}

console.log(`\n[analyze] 目标目录：${target}`);
console.log(`[analyze] 解压后总体积：${total} bytes (${(total / MIB).toFixed(2)} MiB)\n`);
