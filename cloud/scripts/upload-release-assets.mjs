/**
 * upload-release-assets.mjs —— 把安装包传到 Gitee（主源）与 GitHub（备用源）。
 *
 * ## 为什么需要这个脚本
 * fix21/fix22 把 96MB 安装包放在自有服务器 `public/releases/`，每个老师下载一次
 * 就吃掉 96MB 公网出网流量（按量计费）。fix23 起改为：
 *   Gitee Release 附件（主）→ GitHub Release 附件（备 1）→ 自有网站（最后兜底）
 * 前两家由对方承担带宽。清单仍然由自有云端签发（只有几百字节）。
 *
 * ## 用法（全部走环境变量，令牌不落盘、不进日志）
 *   GITEE_TOKEN=xxx GITEE_OWNER=xxx GITEE_REPO=xxx \
 *   GITHUB_TOKEN=xxx GITHUB_REPO=owner/repo \
 *   node scripts/upload-release-assets.mjs <安装包路径>
 *
 * 任何一个源没配就跳过（不报错），但**至少配一个**才算发布成功。
 * 输出每行 `KEY=VALUE`，供 publish-release.sh 读回去拼清单。
 *
 * ## 接口依据
 * - Gitee 创建 Release：POST /api/v5/repos/{owner}/{repo}/releases
 *   （必须带 target_commitish，否则报 "target_commitish is missing"）
 * - Gitee 上传附件：POST /api/v5/repos/{owner}/{repo}/releases/{id}/attach_files
 *   （multipart，字段 access_token + file）
 * - Gitee 附件公开直链：https://gitee.com/{owner}/{repo}/releases/download/{tag}/{file}
 *   （匿名可下载；仓库 raw 链接对 >5MB 文件会要求登录，**不能用 raw**）
 * - GitHub：POST /repos/{owner}/{repo}/releases + uploads.github.com 上传 asset
 */
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('用法：node scripts/upload-release-assets.mjs <安装包路径>');
  process.exit(1);
}
const fileName = path.basename(file);
// Vbeta：与 publish-release.sh 同口径，Valpha-fixNN / Vbeta / Vbeta-fixN 都认。
const version = process.env.VERSION || fileName.match(/Setup-(V[A-Za-z0-9-]+)\.exe/)?.[1] || '';
if (!version) {
  console.error('从文件名解析不出版本号，请用 VERSION=Vbeta（或 Valpha-fixNN）指定');
  process.exit(1);
}
const notes = process.env.NOTES || `AiBAR ${version}`;
const bytes = fs.readFileSync(file);

/*
 * Gitee 单个 Release 附件上限 100M（普通项目；GVP 项目 200M），
 * 且**每个仓库附件总量上限 1G**（仓库附件 + 所有 Release 附件一起算）。
 * 安装包已经贴着上限走，先在本地挡住，别等传了 90 多 MB 才被 API 拒。
 * 依据：Gitee 帮助中心「创建 Release」https://help.gitee.com/repository/release/create
 */
const GITEE_ASSET_LIMIT = 100_000_000;
if (bytes.length > GITEE_ASSET_LIMIT) {
  console.error(
    `安装包 ${bytes.length} 字节超过 Gitee 单附件上限 ${GITEE_ASSET_LIMIT} 字节（100M）。` +
    'Gitee 主源必然失败，请先瘦身安装包或改走分卷；不要直接把令牌交上来白跑一趟。',
  );
  process.exit(3);
}
if (bytes.length > GITEE_ASSET_LIMIT * 0.95) {
  console.error(
    `[warn] 安装包 ${bytes.length} 字节已用掉 Gitee 单附件限额的 ` +
    `${Math.round(bytes.length / GITEE_ASSET_LIMIT * 100)}%，且仓库附件总量上限 1G，` +
    '攒约 10 个版本就会撑爆；发新版前记得删旧 Release 附件。',
  );
}

/* ------------------------------------------------------------------ Gitee */
async function giteeReleaseUrl() {
  const { GITEE_TOKEN: token, GITEE_OWNER: owner, GITEE_REPO: repo } = process.env;
  if (!token || !owner || !repo) {
    console.error('[gitee] 未配置 GITEE_TOKEN / GITEE_OWNER / GITEE_REPO，跳过');
    return null;
  }
  const api = `https://gitee.com/api/v5/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const tag = version;

  // ① 找已存在的同 tag Release（重跑脚本时不能重复建）
  let release = null;
  const listRes = await fetch(`${api}/releases?access_token=${encodeURIComponent(token)}&per_page=100`);
  if (listRes.ok) {
    const list = await listRes.json();
    if (Array.isArray(list)) release = list.find((r) => r.tag_name === tag) || null;
  }
  // ② 没有就创建
  if (!release) {
    const createRes = await fetch(`${api}/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        access_token: token,
        tag_name: tag,
        name: `AiBAR ${version}`,
        body: notes,
        target_commitish: process.env.GITEE_BRANCH || 'master',
        prerelease: false,
      }),
    });
    const text = await createRes.text();
    if (!createRes.ok) throw new Error(`[gitee] 创建 Release 失败 ${createRes.status}：${text.slice(0, 300)}`);
    release = JSON.parse(text);
  }
  if (!release?.id) throw new Error('[gitee] 拿不到 Release id');

  // ③ 同名附件已存在就先删（Gitee 允许同名多份，会让直链指向不确定的那份）
  const assets = Array.isArray(release.assets) ? release.assets : [];
  for (const a of assets.filter((x) => x.name === fileName)) {
    await fetch(`${api}/releases/${release.id}/attach_files/${a.id}?access_token=${encodeURIComponent(token)}`, {
      method: 'DELETE',
    }).catch(() => undefined);
  }

  // ④ 上传附件（multipart：access_token + file）
  const form = new FormData();
  form.append('access_token', token);
  form.append('file', new Blob([bytes], { type: 'application/octet-stream' }), fileName);
  const upRes = await fetch(`${api}/releases/${release.id}/attach_files`, { method: 'POST', body: form });
  const upText = await upRes.text();
  if (!upRes.ok) throw new Error(`[gitee] 上传附件失败 ${upRes.status}：${upText.slice(0, 300)}`);
  console.error(`[gitee] ✓ ${fileName}（${(bytes.length / 1024 / 1024).toFixed(1)} MB）`);
  return `https://gitee.com/${owner}/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`;
}

/* ----------------------------------------------------------------- GitHub */
async function githubReleaseUrl() {
  const { GITHUB_TOKEN: token, GITHUB_REPO: repo } = process.env;
  if (!token || !repo) {
    console.error('[github] 未配置 GITHUB_TOKEN / GITHUB_REPO，跳过');
    return null;
  }
  const api = `https://api.github.com/repos/${repo}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'aibar-release-script',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const tag = version;
  let release = null;
  const existRes = await fetch(`${api}/releases/tags/${encodeURIComponent(tag)}`, { headers });
  if (existRes.ok) release = await existRes.json();
  if (!release) {
    const createRes = await fetch(`${api}/releases`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: tag, name: `AiBAR ${version}`, body: notes, prerelease: false }),
    });
    const text = await createRes.text();
    if (!createRes.ok) throw new Error(`[github] 创建 Release 失败 ${createRes.status}：${text.slice(0, 300)}`);
    release = JSON.parse(text);
  }
  for (const a of (release.assets || []).filter((x) => x.name === fileName)) {
    await fetch(`${api}/releases/assets/${a.id}`, { method: 'DELETE', headers }).catch(() => undefined);
  }
  const upRes = await fetch(
    `https://uploads.github.com/repos/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(fileName)}`,
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/octet-stream' },
      body: bytes,
    },
  );
  const upText = await upRes.text();
  if (!upRes.ok) throw new Error(`[github] 上传附件失败 ${upRes.status}：${upText.slice(0, 300)}`);
  console.error(`[github] ✓ ${fileName}`);
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`;
}

const results = {};
for (const [key, fn] of [['GITEE_URL', giteeReleaseUrl], ['GITHUB_URL', githubReleaseUrl]]) {
  try {
    const url = await fn();
    if (url) results[key] = url;
  } catch (err) {
    // 单个源失败不阻断另一个源；但要在 stderr 明确报错，不能静默
    console.error(`[upload] ${key} 失败：${err instanceof Error ? err.message : String(err)}`);
  }
}
if (!results.GITEE_URL && !results.GITHUB_URL) {
  console.error('[upload] 一个外部源都没传成功：请检查令牌与仓库坐标（或稍后手动上传 Release 附件）');
  process.exit(2);
}
for (const [k, v] of Object.entries(results)) console.log(`${k}=${v}`);
