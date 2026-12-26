/**
 * update-sources.ts —— 更新包下载源的**唯一口径**（fix23）。
 *
 * ## 为什么从「一个 downloadUrl」改成「主源 + 备用源列表」
 *
 * fix21/fix22 把 96MB 的安装包放在自有服务器 `public/releases/` 下，清单里
 * `downloadUrl: "/releases/xxx.exe"`。这意味着**每一位老师点一次「下载更新」，
 * 96MB 的出网流量都记在项目自己的服务器上**。国内云主机公网出网是按量计费的，
 * 用自有服务器分发大文件是最不划算的一种做法 —— 学校用户一多，账单就跟着涨。
 *
 * fix23 起改为：
 *   **Gitee 主用源 → GitHub 备用 → 自有网站最后兜底**
 * Gitee / GitHub 的 Release 附件由对方承担带宽，自有服务器只在两家都取不到时
 * 才被访问（而且清单文件本身只有几百字节，不占流量）。
 *
 * ## 安全边界（换源不放松）
 *
 * 换源最危险的是「随便一个镜像就能把 exe 塞给老师」。所以**源只影响从哪拉字节，
 * 不影响信任判定**：无论从哪个源下载，最终都必须逐字节匹配清单里的 sha256
 * （见 main/updater.ts）。镜像挂了、被劫持了、返回了半截文件，都只会被丢弃并换下一个源。
 * 这里额外做两件事：
 *   ① 只放行 http(s) 绝对地址，挡掉 file: / javascript: / 内网探测；
 *   ② 相对地址只允许用**清单签发方**的 baseUrl 补全，不接受源里塞裸协议相对 URL。
 */
import type { UpdateManifest } from './types';

/** 一个可尝试的下载源 */
export interface UpdateSource {
  /** 绝对 URL */
  url: string;
  /** 给老师看的短名字（进度条上显示「正在从 Gitee 下载」） */
  label: string;
}

/** 源的显示名：按 hostname 归类，认不出来就用主机名 */
export function sourceLabelOf(url: string): string {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return '下载源';
  }
  if (host === 'gitee.com' || host.endsWith('.gitee.com')) return 'Gitee';
  if (host === 'github.com' || host.endsWith('.github.com')) return 'GitHub';
  if (host === 'githubusercontent.com' || host.endsWith('.githubusercontent.com')) return 'GitHub';
  if (host.includes('gitee')) return 'Gitee';
  return host || '下载源';
}

/**
 * 把清单解析成一个**有序、去重、协议安全**的源列表。
 *
 * 顺序即优先级（fix23）：
 *   ① `sources` 非空 → **直接按它来**（新客户端，Gitee 主源写在这里）；
 *   ② 否则 → `downloadUrl`（主）+ `mirrors`（备用），兼容只认这两个字段的老客户端。
 * 服务端清单里的 `downloadUrl` 仍指向自有网站，专门留给已经装出去的 fix21/fix22 ——
 * 它们不认识新字段，直接换掉会让那批客户端完全下不了更新。
 * 相对 URL（如 `/releases/x.exe`）用 `baseUrl` 补全 —— 那是云端网关地址，
 * 由桌面端设置里的可信配置给出，不接受清单自己指定别的域名。
 *
 * @returns 至少包含 0 个源；调用方拿到空数组就报「这一版没有提供安装包」。
 */
export function resolveUpdateSources(manifest: UpdateManifest | null | undefined, baseUrl?: string): UpdateSource[] {
  if (!manifest) return [];
  const rawList: string[] = [];
  const modern = Array.isArray(manifest.sources) ? manifest.sources : [];
  if (modern.length > 0) {
    for (const s of modern) {
      const v = typeof s === 'string' ? s.trim() : '';
      if (v) rawList.push(v);
    }
  } else {
    const primary = String(manifest.downloadUrl ?? '').trim();
    if (primary) rawList.push(primary);
    const mirrors = Array.isArray(manifest.mirrors) ? manifest.mirrors : [];
    for (const m of mirrors) {
      const v = typeof m === 'string' ? m.trim() : '';
      if (v) rawList.push(v);
    }
  }

  const out: UpdateSource[] = [];
  const seen = new Set<string>();
  for (const raw of rawList) {
    let url = '';
    try {
      // 绝对地址直接用；相对地址只认「以 / 开头」的路径，且必须有 baseUrl
      const isAbsolute = /^[a-z][a-z0-9+.-]*:/i.test(raw);
      if (isAbsolute) {
        const u = new URL(raw);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') continue; // 挡 file:/javascript:
        url = u.toString();
      } else {
        if (!baseUrl || !raw.startsWith('/')) continue;
        const u = new URL(raw, baseUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
        url = u.toString();
      }
    } catch {
      continue; // 坏 URL 跳过，不让一条脏数据挡住其余源
    }
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, label: sourceLabelOf(url) });
  }
  return out;
}

/**
 * 给「全部源都失败」拼一句人能看懂的报错。
 * 不把完整 URL 铺开（老师看不懂还容易抄错），只列源名。
 */
export function summarizeFailedSources(sources: readonly UpdateSource[]): string {
  if (!sources.length) return '这一版没有提供安装包，请到网页后台查看说明。';
  const names = sources.map((s) => s.label);
  return `已尝试 ${names.length} 个下载源（${names.join(' → ')}）都没成功`;
}
