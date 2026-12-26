/**
 * zip-read.ts —— 极简 ZIP 读取器（ppt-rewrite 专用）。
 *
 * 为什么自己写：`src/main/zip.ts` 只有写入能力，而 pptx 改写必须先读出来。
 * 本仓库约束是「不加依赖、不改 package.json」，`node:zlib` 已能解 deflate，
 * 因此这里手写解析，只覆盖 pptx 实际会出现的形态：
 *   - 普通 zip（非 zip64）：中央目录 + EOCD；
 *   - 压缩方法 0（stored）与 8（deflate）。
 *
 * 为什么不「尽力兜底」：解析失败时**必须抛错**。若静默返回空 Map，
 * 上层会以为「这份 pptx 没有幻灯片」，进而把整个文件写成空的——
 * 那是比报错严重得多的数据损失。
 */
import zlib from 'node:zlib';

/** 本地文件头签名：PK\x03\x04 */
const LOCAL_SIG = 0x04034b50;
/** 中央目录项签名：PK\x01\x02 */
const CENTRAL_SIG = 0x02014b50;
/** 中央目录结束记录签名：PK\x05\x06 */
const EOCD_SIG = 0x06054b50;
/** 通用标志位 bit0：加密 */
const FLAG_ENCRYPTED = 0x0001;
/** 通用标志位 bit11：文件名为 UTF-8 */
const FLAG_UTF8 = 0x0800;
/** EOCD 固定区 22 字节 + 注释最长 65535 */
const EOCD_MAX_TAIL = 22 + 0xffff;

/** 定位中央目录结束记录：从尾部往前找，取最后一个合法命中 */
function findEocd(buf: Buffer): number {
  const stop = Math.max(0, buf.length - EOCD_MAX_TAIL);
  for (let pos = buf.length - 22; pos >= stop; pos -= 1) {
    if (buf.readUInt32LE(pos) !== EOCD_SIG) continue;
    const commentLen = buf.readUInt16LE(pos + 20);
    // 注释长度必须刚好落在文件内，否则是把数据区里的巧合字节当成 EOCD 了
    if (pos + 22 + commentLen <= buf.length) return pos;
  }
  throw new Error('不是有效的 zip/pptx：找不到中央目录结束记录（文件可能已损坏或被截断）');
}

/**
 * 读取一个 zip，返回「归档内路径 → 文件原始字节」。
 *
 * 路径统一用 `/` 分隔（zip 规范就是这么存的，不做 Windows 反斜杠转换，
 * 因为上层是按 `ppt/slides/slideN.xml` 精确匹配的）。
 *
 * @param buf 完整 zip 字节
 * @returns 以归档路径为键的字节映射
 * @throws 结构损坏 / 加密 / zip64 / 不支持的压缩方法时抛可读错误
 */
export function readZip(buf: Buffer): Map<string, Buffer> {
  if (buf.length < 22) {
    throw new Error('不是有效的 zip/pptx：文件长度不足 22 字节');
  }

  const eocd = findEocd(buf);
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);

  // zip64 的「溢出标记」：支持它会带出一整套 64 位结构，当前 pptx 场景用不到，
  // 明确报错比读出一堆错位数据安全。
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('暂不支持 zip64 格式的 pptx（条目数或偏移溢出 32 位）');
  }
  if (cdOffset + cdSize > buf.length) {
    throw new Error('zip 结构损坏：中央目录偏移超出文件长度');
  }

  const files = new Map<string, Buffer>();
  let pos = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (pos + 46 > buf.length) {
      throw new Error(`zip 结构损坏：第 ${i + 1} 个中央目录项越界`);
    }
    if (buf.readUInt32LE(pos) !== CENTRAL_SIG) {
      throw new Error(`zip 结构损坏：第 ${i + 1} 个中央目录项签名不匹配`);
    }

    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);

    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > buf.length) {
      throw new Error(`zip 结构损坏：第 ${i + 1} 个条目的文件名越界`);
    }
    // bit11 未置位时规范上属于历史编码（cp437/latin1），这里用 latin1 兜底，
    // 保证不会因为非 UTF-8 字节而抛异常、也不会把字节丢掉。
    const name = buf.toString(flags & FLAG_UTF8 ? 'utf-8' : 'latin1', nameStart, nameEnd);

    if ((flags & FLAG_ENCRYPTED) !== 0) {
      throw new Error(`不支持加密的 zip 条目：${name}`);
    }
    if (compSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error(`暂不支持 zip64 条目：${name}`);
    }

    if (localOffset + 30 > buf.length) {
      throw new Error(`zip 结构损坏：${name} 的本地文件头越界`);
    }
    if (buf.readUInt32LE(localOffset) !== LOCAL_SIG) {
      throw new Error(`zip 结构损坏：${name} 的本地文件头签名不匹配`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) {
      throw new Error(`zip 数据被截断：${name} 声明 ${compSize} 字节，实际不足`);
    }

    const raw = buf.subarray(dataStart, dataEnd);
    if (method === 0) {
      // stored：直接切片，必须复制一份，否则返回的 Buffer 仍指向整个 zip
      files.set(name, Buffer.from(raw));
    } else if (method === 8) {
      try {
        files.set(name, zlib.inflateRawSync(raw));
      } catch {
        throw new Error(`zip 条目解压失败（deflate 数据损坏）：${name}`);
      }
    } else {
      throw new Error(`不支持的 zip 压缩方法 ${method}：${name}`);
    }

    // 中央目录项之间是紧凑排列的，靠长度字段推进，不能靠签名搜索——
    // 文件名里完全可能出现 "PK\x01\x02" 之类的字节。
    pos = nameEnd + extraLen + commentLen;
  }

  return files;
}
