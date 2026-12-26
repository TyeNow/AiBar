/**
 * zip.ts —— 纯 JS 的最小 ZIP 写入器（V1.8.5 诊断包）。
 *
 * 为什么自己写而不用现成库：
 * - 约束是「不引入任何需要 node-gyp 编译的依赖」。`jszip` 本身是纯 JS（合规），
 *   但本仓库的依赖统一由主理人管理，本次不允许改 package.json、也不允许 npm install，
 *   所以这里默认走**内置实现**，不阻塞功能交付；
 * - 内置实现只依赖 Node 自带的 `node:zlib`（deflate）与 `node:module`，
 *   没有原生扩展、没有 node-gyp，打包成 exe 后行为一致。
 *
 * 如果主理人后续执行了 `npm i jszip`，`buildZip()` 会**自动**改走 jszip
 * （见 loadJsZip）——两条路径产出的都是标准 zip，外部解压工具都能打开。
 *
 * ZIP 结构（只写最常见的部分，不做 zip64 / 数据描述符）：
 *   [本地文件头 + 文件数据] × N  →  [中央目录项] × N  →  [中央目录结束记录]
 * 详见 APPNOTE.TXT 4.3.7 ~ 4.3.16。
 */
import zlib from 'node:zlib';
import path from 'node:path';
import { createRequire } from 'node:module';

/** 一个待打包的文件 */
export interface ZipEntry {
  /** 归档内的相对路径（统一用 / 分隔） */
  name: string;
  /** 文件内容 */
  content: string | Uint8Array;
}

/** 本地文件头签名 */
const LOCAL_HEADER_SIG = 0x04034b50;
/** 中央目录项签名 */
const CENTRAL_HEADER_SIG = 0x02014b50;
/** 中央目录结束记录签名 */
const EOCD_SIG = 0x06054b50;

/** 通用标志位 bit11：文件名为 UTF-8 */
const FLAG_UTF8 = 0x0800;

/** CRC-32 查表（延迟生成，只用一次） */
let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  crcTable = table;
  return table;
}

/**
 * CRC-32（IEEE 802.3 多项式 0xedb88320），ZIP 格式强制要求。
 * @param buf 待校验字节
 * @returns 无符号 32 位校验值
 */
export function crc32(buf: Uint8Array): number {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** JS Date → DOS 日期/时间（ZIP 用的是 DOS 那套时间格式） */
function toDosDateTime(d: Date): { time: number; date: number } {
  // ZIP 的 DOS 时间从 1980 年开始，早于 1980 会越界，这里兜底到 1980
  const year = Math.max(d.getFullYear(), 1980);
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() / 2) & 0x1f);
  const date = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, date };
}

/** 把内容统一转成 Buffer */
function toBuffer(content: string | Uint8Array): Buffer {
  return typeof content === 'string' ? Buffer.from(content, 'utf-8') : Buffer.from(content);
}

/**
 * 用内置实现打一个 zip（不依赖任何第三方库）。
 *
 * 压缩策略：默认 deflate（method 8）；若压缩后反而更大（极短或已是压缩数据），
 * 自动退回 store（method 0）——两者都是标准 ZIP 方法，任何解压工具都认。
 *
 * @param entries 待打包的文件列表
 * @param now 归档时间（写入 ZIP 的修改时间字段）
 * @returns 完整的 zip 文件字节
 */
export function buildZipBuiltin(entries: ZipEntry[], now: Date = new Date()): Buffer {
  const { time, date } = toDosDateTime(now);
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf-8');
    const raw = toBuffer(entry.content);
    const crc = crc32(raw);

    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const payload = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;

    // —— 本地文件头（30 字节固定区 + 文件名）——
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_HEADER_SIG, 0);
    local.writeUInt16LE(20, 4); // 解压所需版本 2.0
    local.writeUInt16LE(FLAG_UTF8, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // 扩展字段长度
    localChunks.push(local, nameBuf, payload);

    // —— 中央目录项（46 字节固定区 + 文件名）——
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_HEADER_SIG, 0);
    central.writeUInt16LE(20, 4); // 生成版本
    central.writeUInt16LE(20, 6); // 解压所需版本
    central.writeUInt16LE(FLAG_UTF8, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // 扩展字段长度
    central.writeUInt16LE(0, 32); // 文件注释长度
    central.writeUInt16LE(0, 34); // 起始磁盘号
    central.writeUInt16LE(0, 36); // 内部属性
    central.writeUInt32LE(0, 38); // 外部属性
    central.writeUInt32LE(offset, 42); // 本地头偏移
    centralChunks.push(central, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);

  // —— 中央目录结束记录（22 字节）——
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4); // 本磁盘号
  eocd.writeUInt16LE(0, 6); // 中央目录起始磁盘号
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12); // 中央目录大小
  eocd.writeUInt32LE(offset, 16); // 中央目录偏移
  eocd.writeUInt16LE(0, 20); // 注释长度
  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

/** jszip 构造器的最小结构（只声明本文件用到的那几个方法，避免强依赖其类型定义） */
interface JsZipLike {
  file(name: string, content: string): JsZipLike;
  generateAsync(options: { type: 'nodebuffer'; compression?: string }): Promise<Buffer>;
}

/** 判断一个值是不是可用的 jszip 构造器（有 generateAsync 才算真能用） */
function isJsZipCtor(value: unknown): value is new () => JsZipLike {
  if (typeof value !== 'function') return false;
  const proto = (value as { prototype?: unknown }).prototype;
  if (!proto || typeof proto !== 'object') return false;
  return typeof (proto as { generateAsync?: unknown }).generateAsync === 'function';
}

/**
 * 尝试加载 jszip（**可选依赖**）。
 *
 * 用 `createRequire` + 变量形式的模块名：这样 TypeScript 不会把它当硬依赖去解析类型，
 * 没装的时候也只是抛 MODULE_NOT_FOUND，被下面的 catch 吞掉并退回内置实现。
 *
 * 试三种解析路径，覆盖开发态与打包态：
 * ① 以本文件为基准（开发态：项目根 node_modules；打包态：app.asar/node_modules——
 *    electron-builder 会把 production dependencies 打进 asar，路径能向上找到）；
 * ② 以 Electron 应用目录为基准；
 * ③ 以当前工作目录为基准。
 *
 * @returns jszip 构造器；没装 / 加载失败时返回 null
 */
function loadJsZip(): (new () => JsZipLike) | null {
  const spec = ['js', 'zip'].join('');
  const bases: string[] = [];
  try {
    bases.push(__filename);
  } catch {
    /* 极端环境没有 __filename，跳过这条 */
  }
  try {
    bases.push(path.join(process.resourcesPath ?? '', 'app.asar'));
  } catch {
    /* 非 Electron 环境没有 resourcesPath */
  }
  bases.push(path.join(process.cwd(), 'index.js'));

  for (const base of bases) {
    try {
      const req = createRequire(base);
      const mod = req(spec) as unknown;
      const ctor = (mod as { default?: unknown })?.default ?? mod;
      if (isJsZipCtor(ctor)) return ctor;
    } catch {
      /* 这条路径找不到就试下一条 */
    }
  }
  return null;
}

/**
 * 探测可用的 zip 实现：装了 jszip 就用 jszip，否则用内置 zlib 实现。
 *
 * 单独导出是为了让调用方（诊断包）能**提前**知道用的是哪条路径，
 * 好把它写进包内的 README.txt——事后才知道就来不及了。
 *
 * @returns 'jszip' | 'builtin'
 */
export function detectZipBackend(): 'jszip' | 'builtin' {
  return loadJsZip() ? 'jszip' : 'builtin';
}

/**
 * 打一个 zip：**优先用 jszip**（若已安装），否则退回内置 zlib 实现。
 *
 * 两条路径产出的都是标准 zip，外部解压工具（Windows 资源管理器、7-Zip、unzip）都能打开。
 *
 * @param entries 待打包的文件列表
 * @param now 归档时间
 * @param backend 强制指定实现；不传则自动探测
 * @returns zip 字节 + 实际使用的后端
 */
export async function buildZip(
  entries: ZipEntry[],
  now: Date = new Date(),
  backend: 'jszip' | 'builtin' = detectZipBackend(),
): Promise<{ buffer: Buffer; backend: 'jszip' | 'builtin' }> {
  if (backend === 'jszip') {
    const JsZipCtor = loadJsZip();
    if (JsZipCtor) {
      try {
        const zip = new JsZipCtor();
        for (const entry of entries) {
          zip.file(
            entry.name,
            typeof entry.content === 'string' ? entry.content : toBuffer(entry.content).toString('base64'),
          );
        }
        const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
        return { buffer, backend: 'jszip' };
      } catch {
        // jszip 装坏了也不能挡住导出：退回内置实现
      }
    }
  }
  return { buffer: buildZipBuiltin(entries, now), backend: 'builtin' };
}
