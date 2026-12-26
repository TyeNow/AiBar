/**
 * seewo-probe.ts —— 希沃课件探测（N11 后半）。
 *
 * 老师的诉求是「希沃也要检查」。这句话不能理解成「希沃也要改写」：
 * 希沃白板课的容器格式（.enbx / 内部 .zip + 私有 xml）没有公开规范，
 * 我们**没有任何把握把改过的字节写回去还能被希沃打开**。
 * 一旦写坏，老师的课件就没了 —— 那是不可挽回的损失，比「不支持」严重得多。
 *
 * 所以这里的能力边界是刻意画死的：
 *   - 能读 → 尽力读（只用于「只读展示 / 检查」）；
 *   - 能不能改写 → `canRewrite` 恒为 `false`，不是「这轮先不做」，是「不做」。
 *
 * 为什么要探测而不是直接拒绝：如果文件其实是个标准 zip（不少希沃/101 导出的
 * 课件就是 pptx 换了后缀），我们完全有能力读它，却对老师说「不支持」，
 * 老师只会觉得这个工具很笨。探测就是为了区分「读不了」和「能读但不能写」。
 */
import { readZip } from './zip-read';

/** 探测结论的分类 */
export type SeewoKind = 'pptx-like-zip' | 'zip-with-xml' | 'not-zip' | 'encrypted-or-proprietary';

/** 探测结果 */
export interface SeewoProbeResult {
  kind: SeewoKind;
  /** 能不能读出内容（只读展示用） */
  canRead: boolean;
  /**
   * 能不能改写：恒为 false。
   *
   * 类型写成字面量 `false` 而不是 `boolean`，是为了在调用方把
   * 「`canRewrite` 为真才允许写回」编译期就锁死——以后有人想加改写通道，
   * TS 会先在所有分支上报错，逼他重新审一遍风险。
   */
  canRewrite: false;
  /** 人话原因（要能直接展示给老师） */
  reason: string;
  /** 包内条目数（能列出来时给） */
  entries?: number;
  /** 能抽到的可读文本（最多 5 条，每条 ≤80 字，已去标签） */
  sampleTexts?: string[];
}

/** 单条示例文本的上限（给弹窗展示，太长会把界面撑爆） */
const MAX_SAMPLE_LEN = 80;
/** 最多给几条示例 */
const MAX_SAMPLES = 5;

/** zip 魔数：本地文件头 / 空归档的 EOCD */
function looksLikeZip(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  // PK\x03\x04：普通条目；PK\x05\x06：空归档（22 字节 EOCD）。
  // 空归档也认，否则「一份什么都没打包的希沃导出」会被误判成「不是压缩包」。
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return true;
  return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x05 && buf[3] === 0x06;
}

/** 是否可能是「有字的」文本（用来过滤 Content_Types 这类纯 schema 噪音） */
function hasReadable(text: string): boolean {
  return /[\u4e00-\u9fff]{2,}|[A-Za-z]{4,}/.test(text);
}

/** 一段 xml/json 里能抽出来的文本片段（优先取 `<a:t>`，其次去标签后的整段） */
function textsOf(raw: string): string[] {
  const runs: string[] = [];
  const re = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g;
  for (;;) {
    const m = re.exec(raw);
    if (!m) break;
    const t = m[1].replace(/&[a-zA-Z#0-9]+;/g, ' ').replace(/\s+/g, ' ').trim();
    if (t) runs.push(t);
  }
  if (runs.length > 0) return runs;

  // 没有 a:t：去掉所有标签后取整段（希沃的私有 xml、json 走这条）
  const plain = raw
    .replace(/<\?[\s\S]*?\?>/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-zA-Z#0-9]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain ? [plain] : [];
}

/** 抽样例文本：去重、截断、限量 */
function collectSamples(raws: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of raws) {
    for (const t of textsOf(raw)) {
      if (!hasReadable(t)) continue;
      const cut = t.length > MAX_SAMPLE_LEN ? `${t.slice(0, MAX_SAMPLE_LEN)}…` : t;
      if (seen.has(cut)) continue;
      seen.add(cut);
      out.push(cut);
      if (out.length >= MAX_SAMPLES) return out;
    }
  }
  return out;
}

/**
 * 探测一份「可能是希沃课件」的字节。
 *
 * 这个函数**绝不 throw**，也**绝不写回**：它只回答三个问题——
 * 这是什么、能不能读、能不能改。
 *
 * @param buf 文件完整字节
 */
export function probeSeewo(buf: Buffer): SeewoProbeResult {
  if (!buf || buf.length === 0) {
    return {
      kind: 'not-zip',
      canRead: false,
      canRewrite: false,
      reason: '文件是空的，读不到任何内容',
    };
  }

  if (!looksLikeZip(buf)) {
    return {
      kind: 'not-zip',
      canRead: false,
      canRewrite: false,
      reason: '这不是标准压缩包格式（可能是希沃私有容器），暂不支持读取',
    };
  }

  let files: Map<string, Buffer>;
  try {
    files = readZip(buf);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      kind: 'encrypted-or-proprietary',
      canRead: false,
      canRewrite: false,
      reason: `压缩包读不出来（${detail}），可能是加密包或希沃私有结构，暂不支持读取`,
    };
  }

  const names: string[] = [];
  files.forEach((_v, name) => names.push(name));

  const textParts: string[] = [];
  let isPptx = false;
  for (const name of names) {
    if (name === 'ppt/presentation.xml') isPptx = true;
    if (!/\.(xml|json)$/i.test(name)) continue;
    // 单个部件过大（内嵌媒体 xml）不值得解成字符串来抽样例
    const part = files.get(name) as Buffer;
    if (part.length > 2_000_000) continue;
    textParts.push(part.toString('utf8'));
  }

  const sampleTexts = collectSamples(textParts);

  if (isPptx) {
    return {
      kind: 'pptx-like-zip',
      canRead: true,
      canRewrite: false,
      reason: '这其实是一份标准 pptx（只是后缀不同），可以读取；改写请用 pptx 通道，本条只做检查',
      entries: names.length,
      ...(sampleTexts.length > 0 ? { sampleTexts } : {}),
    };
  }

  if (sampleTexts.length > 0) {
    return {
      kind: 'zip-with-xml',
      canRead: true,
      canRewrite: false,
      reason: '能读出里面的文字，但这是希沃私有结构，为免写坏课件，本轮不做改写',
      entries: names.length,
      sampleTexts,
    };
  }

  return {
    kind: 'encrypted-or-proprietary',
    canRead: false,
    canRewrite: false,
    reason: '压缩包里没有可读文字（条目可能全是图片或被加密），暂不支持读取',
    entries: names.length,
  };
}

/* ============================================================ */
/* 用户可见的能力矩阵                                            */
/* ============================================================ */

/** 能力：支持 / 不支持 / 部分支持 */
export type SupportLevel = 'yes' | 'no' | 'partial';

/** 能力矩阵的一行 */
export interface SupportMatrixRow {
  /** 文件类型（展示给老师的说法） */
  type: string;
  read: SupportLevel;
  rewrite: SupportLevel;
  note: string;
}

/**
 * 能力矩阵（纯数据）。
 *
 * 为什么要把「不支持」写进产品界面：老师最反感的是"点了没反应"。
 * 与其让他在希沃课件上试三次，不如一开始就告诉他「这个能读不能改」。
 */
export const SUPPORT_MATRIX: SupportMatrixRow[] = [
  {
    type: '.pptx',
    read: 'yes',
    rewrite: 'yes',
    note: '完整支持：逐页定位答案段落，改写后加深橙高亮，并在写回前做三道自检',
  },
  {
    type: '.ppt',
    read: 'no',
    rewrite: 'no',
    note: '旧版二进制格式，请先用 PowerPoint 或 WPS「另存为 .pptx」，再回来改写',
  },
  {
    type: '希沃课件 .enbx',
    read: 'partial',
    rewrite: 'no',
    note: '能试着读出文字用于检查，但绝不写回（私有容器，写坏就打不开了）',
  },
  {
    type: '图片 / 扫描件',
    read: 'no',
    rewrite: 'no',
    note: '文字在图里，需要先 OCR；这类课件改写后也只是换了一张图，意义不大',
  },
];

/** 能力等级的中文说法（渲染用） */
const LEVEL_LABEL: Record<SupportLevel, string> = {
  yes: '支持',
  no: '不支持',
  partial: '部分支持',
};

/**
 * 把能力矩阵渲染成一段可展示的文本（设置页/提示弹窗直接用）。
 *
 * 用文本而不是让界面自己拼：矩阵是产品口径，口径只该有一份。
 */
export function renderSupportMatrix(rows: SupportMatrixRow[] = SUPPORT_MATRIX): string {
  return rows
    .map((r) => `${r.type}：读取${LEVEL_LABEL[r.read]} · 改写${LEVEL_LABEL[r.rewrite]}\n  ${r.note}`)
    .join('\n');
}
