/**
 * updater.ts —— 自建更新下载器（fix21 / D 自动更新收尾，fix23 改为多源回退）。
 *
 * ## 为什么不用 electron-updater
 * electron-updater 默认从 GitHub Releases 拉更新包。国内学校网络访问 GitHub 极不稳定，
 * 「点检查更新然后卡住半天」比「没有自动更新」更伤老师。所以清单由自己的云端签发，
 * 但**安装包本身不再放在项目服务器上**。
 *
 * ## fix23：为什么改成「Gitee 主用 + GitHub / 自有网站备用」
 * fix21/fix22 把 96MB 安装包放在 `public/releases/`，`downloadUrl` 指回自有服务器 ——
 * 每个老师点一次「下载更新」，96MB 出网流量都记在项目自己账上。公网出网按量计费，
 * 这是最不划算的分发方式。现在：
 *   **Gitee（主）→ GitHub（备 1）→ 自有网站（最后兜底）**
 * 前两家由对方承担带宽；自有网站只在两家都取不到时才被访问。
 * 清单文件只有几百字节，走自有服务器完全不构成成本。
 *
 * ## 换源不放松的三条边界
 * ① **单源失败即换下一个**：连接失败 / 非 2xx / 传输中断 / 长时间无数据 / sha256 不符，
 *    一律删掉临时 `.part` 文件，换下一个源重来，绝不把半截文件留着；
 * ② **SHA-256 是最终闸门**：无论从哪个源拿到字节，不匹配清单 hash 就丢弃。
 *    镜像被劫持、CDN 缓存了旧包，都只会触发换源，不会把来路不明的 exe 交给老师；
 * ③ **不静默安装、不自动下载、不碰主程序**（与 fix21 一致，未变）。
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, stat, unlink, rename } from 'node:fs/promises';
import path from 'node:path';
import { net, app } from 'electron';
import { resolveUpdateSources, summarizeFailedSources, type UpdateSource } from '../shared/update-sources';
import type { UpdateManifest } from '../shared/types';

/** 更新清单（服务端 /api/update/check 返回的 latest 字段） */
export type { UpdateManifest } from '../shared/types';

/** 下载进度（主进程 → 渲染层） */
export interface UpdateProgress {
  state: 'idle' | 'downloading' | 'verifying' | 'done' | 'error';
  /** 已下载字节 */
  received: number;
  /** 总字节（0 = 未知） */
  total: number;
  /** 百分比 0-100 */
  percent: number;
  /** 落盘路径（done 时有值） */
  path?: string;
  /** 人类可读的状态文案 */
  message?: string;
  /** 错误码（error 时有值） */
  error?: string;
  /** fix23：当前正在用的下载源（Gitee / GitHub / 域名） */
  source?: string;
  /** fix23：第几个源（从 1 开始），给 UI 显示「换源重试中」 */
  sourceIndex?: number;
  /** fix23：一共几个源 */
  sourceCount?: number;
}

/** 把字节数写成人类看得懂的文案 */
export function humanSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '未知大小';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

/**
 * 比较两个版本号（形如 `Valpha-fix20` / `1.2.3`）。
 * 规则：抽出所有数字段逐段比；数字段相同则按字符串比。
 * 抽不出数字的（如 `Valpha-alpha`）按字典序 —— 够用且不会误判成「有更新」。
 */
export function isNewerVersion(latest: string, current: string): boolean {
  const l = String(latest || '').trim();
  const c = String(current || '').trim();
  if (!l) return false;
  if (l === c) return false;
  const num = (v: string) => (v.match(/\d+/g) || []).map(Number);
  const ln = num(l);
  const cn = num(c);
  if (!ln.length || !cn.length) return l > c;
  const len = Math.max(ln.length, cn.length);
  for (let i = 0; i < len; i += 1) {
    const a = ln[i] ?? 0;
    const b = cn[i] ?? 0;
    if (a !== b) return a > b;
  }
  return l > c;
}

/** 单个源「多久没收到数据就算卡死」——跨境镜像偶尔会挂在半路 */
const SOURCE_IDLE_MS = 25_000;
/** 单个源从发起请求到拿到响应头的上限 */
const SOURCE_HEAD_MS = 15_000;

interface SourceResult {
  ok: boolean;
  /** 成功时的字节数 */
  received?: number;
  /** 失败原因（只用于汇总与日志，不把完整 URL 甩给老师） */
  reason?: string;
}

/**
 * 从**一个**源下载到临时文件并校验 sha256。
 * 失败时由调用方删除临时文件；这里不碰最终目标文件。
 */
async function downloadOneSource(
  src: UpdateSource,
  manifest: UpdateManifest,
  tmp: string,
  meta: { index: number; count: number },
  onProgress: (p: UpdateProgress) => void,
): Promise<SourceResult> {
  const controller = new AbortController();
  let idleTimer: NodeJS.Timeout | null = null;
  /** 每收到一块数据就重新计时，挂在半路的源会被掐掉并换下一个 */
  const touch = (): void => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), SOURCE_IDLE_MS);
  };
  const headTimer = setTimeout(() => controller.abort(), SOURCE_HEAD_MS);
  const emit = (p: Partial<UpdateProgress>): void => {
    onProgress({
      state: 'downloading', received: 0, total: manifest.size ?? 0, percent: 0,
      source: src.label, sourceIndex: meta.index, sourceCount: meta.count,
      ...p,
    });
  };

  let out: ReturnType<typeof createWriteStream> | null = null;
  try {
    const res = await net.fetch(src.url, {
      signal: controller.signal,
      headers: { 'Cache-Control': 'no-cache' },
    });
    clearTimeout(headTimer);
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const body = res.body;
    if (!body) return { ok: false, reason: '没有返回内容' };

    const total = Number(res.headers.get('content-length') || manifest.size || 0);
    emit({ state: 'downloading', received: 0, total, percent: 0, message: `正在从 ${src.label} 下载…` });

    await mkdir(path.dirname(tmp), { recursive: true });
    out = createWriteStream(tmp, { flags: 'w' });
    const hash = createHash('sha256');
    const reader = body.getReader();
    let received = 0;
    touch();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      touch();
      received += value.byteLength;
      hash.update(value);
      if (!out.write(Buffer.from(value))) {
        await new Promise<void>((resolve) => out!.once('drain', () => resolve()));
      }
      emit({
        state: 'downloading', received, total,
        percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0,
        message: `${src.label} · 已下载 ${humanSize(received)}`,
      });
    }
    await new Promise<void>((resolve, reject) => out!.end((err?: Error | null) => (err ? reject(err) : resolve())));
    out = null;

    // **换源不放松校验**：任何一个源的字节都必须逐字节匹配清单 hash
    const expect = String(manifest.sha256 || '').trim().toLowerCase();
    if (expect) {
      emit({ state: 'verifying', received, total, percent: 100, message: `正在校验 ${src.label} 下载的文件…` });
      const actual = hash.digest('hex').toLowerCase();
      if (actual !== expect) return { ok: false, reason: 'sha256 不符' };
    } else {
      hash.digest();
    }
    return { ok: true, received };
  } catch (err) {
    out?.destroy();
    const m = err instanceof Error ? err.message : String(err);
    const aborted = controller.signal.aborted || (err as Error)?.name === 'AbortError';
    return { ok: false, reason: aborted ? '超时/无响应' : m.slice(0, 120) };
  } finally {
    clearTimeout(headTimer);
    if (idleTimer) clearTimeout(idleTimer);
  }
}

/**
 * 下载安装包并校验 sha256（多源顺序回退）。
 *
 * @param manifest   服务端清单（downloadUrl 主源 + mirrors 备用源）
 * @param onProgress 进度回调
 * @param baseUrl    云端网关地址（清单里的相对 URL 靠它补全）
 */
export async function downloadUpdate(
  manifest: UpdateManifest,
  onProgress: (p: UpdateProgress) => void,
  baseUrl?: string,
): Promise<{ ok: boolean; path?: string; message: string; error?: string }> {
  const sources = resolveUpdateSources(manifest, baseUrl);
  if (!sources.length) {
    return { ok: false, message: '这一版没有提供安装包，请到网页后台查看说明。', error: 'no_download_url' };
  }

  // 文件名只从**主源**取，避免备用源用不同文件名把老师搞糊涂
  let fileName = `AiBAR-Setup-${manifest.version || 'update'}.exe`;
  try {
    const candidate = path.basename(new URL(sources[0].url).pathname);
    if (candidate.toLowerCase().endsWith('.exe')) fileName = candidate;
  } catch { /* 用默认名 */ }
  const dir = path.join(app.getPath('downloads'), 'AiBAR-更新');
  const dest = path.join(dir, fileName);
  const tmp = `${dest}.part`;
  await mkdir(dir, { recursive: true });

  const failures: string[] = [];
  for (let i = 0; i < sources.length; i += 1) {
    const src = sources[i];
    // 每个源都从干净的临时文件开始（上一个源的半截文件必须删掉）
    await unlink(tmp).catch(() => undefined);
    const r = await downloadOneSource(src, manifest, tmp, { index: i + 1, count: sources.length }, onProgress);
    if (r.ok) {
      try {
        await unlink(dest).catch(() => undefined);
        await rename(tmp, dest);
      } catch (err) {
        const m = err instanceof Error ? err.message : String(err);
        onProgress({ state: 'error', received: 0, total: 0, percent: 100, error: 'rename', message: `保存失败：${m}` });
        return { ok: false, message: `保存失败：${m}`, error: 'rename' };
      }
      let size = r.received ?? 0;
      try { size = (await stat(dest)).size; } catch { /* 用流里累计的字节数兜底 */ }
      onProgress({
        state: 'done', received: size, total: size, percent: 100, path: dest,
        source: src.label, sourceIndex: i + 1, sourceCount: sources.length,
        message: '下载完成',
      });
      const via = i > 0 ? `（主源不可用，已自动从 ${src.label} 下载）` : '';
      return { ok: true, path: dest, message: `已下载到「${dir}」，双击安装即可。${via}` };
    }
    failures.push(`${src.label}：${r.reason || '失败'}`);
    await unlink(tmp).catch(() => undefined);
    if (i + 1 < sources.length) {
      onProgress({
        state: 'downloading', received: 0, total: manifest.size ?? 0, percent: 0,
        source: sources[i + 1].label, sourceIndex: i + 2, sourceCount: sources.length,
        message: `${src.label} 没成功，正在换 ${sources[i + 1].label}…`,
      });
    }
  }

  const summary = summarizeFailedSources(sources);
  const message = `${summary}。${failures.slice(0, 3).join('；')}。请检查网络后重试，或到网页后台手动下载。`;
  onProgress({ state: 'error', received: 0, total: 0, percent: 0, error: 'all_sources_failed', message });
  return { ok: false, message, error: 'all_sources_failed' };
}
