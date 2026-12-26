#!/usr/bin/env bash
# 发布一个桌面端安装包（fix23：Gitee 主用源 / GitHub + 自有网站备用）。
#
# 用法：
#   bash scripts/publish-release.sh <安装包路径>
#
# 环境变量：
#   GITEE_TOKEN / GITEE_OWNER / GITEE_REPO   主源（强烈建议配置）
#   GITHUB_TOKEN / GITHUB_REPO               备用源 1（owner/repo）
#   UPLOAD_TO_SITE=1                         才把 96MB 传到自有服务器（默认 0 = 不传）
#   FORCE=1                                  明知没有任何源有实体文件也要强推清单（不推荐）
#   NOTES / VERSION                          版本说明 / 版本号
#
# ## 为什么默认不再上传安装包到自有服务器
# fix21/fix22 把 96MB 安装包放在 public/releases/ 并把 downloadUrl 指回本站，
# 每位老师下载一次就吃掉 96MB 公网出网流量（按量计费）。现在安装包由
# Gitee / GitHub Release 承担带宽，自有服务器只签发一份几百字节的清单，
# 并且只在两家都取不到时才作为**最后一个备用源**被访问。
#
# ## 清单里的顺序就是回退顺序
#   sources[0]  = Gitee（主）
#   sources[1]  = GitHub（备 1）
#   sources[2]  = /releases/xxx.exe（自有网站，最后兜底）
#   downloadUrl = /releases/xxx.exe（本站，仅为兼容只认旧字段的 fix21/fix22 客户端）
# 桌面端会按顺序试，任何一个源的字节都必须匹配 sha256（见 main/updater.ts）。
#
# ## 安全闸门（fix23 补）
# 如果 Gitee / GitHub 附件没传成功、且本站也没有这个版本的安装包，
# 此时绝不能把线上 latest.json 的 version 抬到新版本：老师会看到「有新版」
# 但三个源全部 404，比不发布更糟。这种情况下脚本只写一份待发布清单并退出。
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

EXE="${1:-}"
[ -n "$EXE" ] || { echo "用法：bash scripts/publish-release.sh <安装包路径>"; exit 1; }
[ -f "$EXE" ] || { echo "找不到文件：$EXE"; exit 1; }

DEPLOY_HOST="${DEPLOY_HOST:?请设置 DEPLOY_HOST，例如 root@your-server}"
SSH_PORT="${SSH_PORT:-22}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/aibar_key}"
REMOTE_DIR="${REMOTE_DIR:-/opt/aibar-cloud}"
SSH="ssh -i $SSH_KEY -p $SSH_PORT -o StrictHostKeyChecking=no -o ConnectTimeout=15"

FILE_NAME="$(basename "$EXE")"
# Vbeta：原来只认 `Valpha-xxx`，Vbeta 安装包（AiBAR-Setup-Vbeta.exe）会被直接拒掉。
# 放宽到「V 开头的任意字母/数字/连字符」，Valpha-fixNN / Vbeta / Vbeta-fixN 都能解析。
VERSION="${VERSION:-$(echo "$FILE_NAME" | sed -n -E 's/.*Setup-(V[A-Za-z0-9-]+)\.exe/\1/p')}"
[ -n "$VERSION" ] || { echo "从文件名里看不出版本号（期望 AiBAR-Setup-Valpha-fixNN.exe / AiBAR-Setup-Vbeta.exe），请用 VERSION=xxx 指定"; exit 1; }

SHA="$(sha256sum "$EXE" | cut -d' ' -f1)"
SIZE="$(stat -c%s "$EXE")"
NOTES="${NOTES:-}"

echo "==> 版本：$VERSION"
echo "==> 文件：$FILE_NAME（$(( SIZE / 1024 / 1024 )) MB）"
echo "==> sha256：$SHA"

# 写一份清单到指定路径。第 8 个参数决定写哪——正式上线写 latest.json，
# 缺源保护时写 latest.pending.json，不碰线上。
write_manifest() {
  local OUT="$1"
  python3 - "$VERSION" "$SHA" "$SIZE" "$FILE_NAME" "$NOTES" "$GITEE_URL" "$GITHUB_URL" "$OUT" <<'PY'
import json, sys, datetime
version, sha, size, filename, notes, gitee, github, out = sys.argv[1:9]
p = 'public/update/latest.json'
d = json.load(open(p, encoding='utf-8'))
primary = gitee or f'https://gitee.com/AIBAR/AiBAR/releases/download/{version}/{filename}'
github = github or f'https://github.com/AIBAR/AiBAR/releases/download/{version}/{filename}'
site = f'/releases/{filename}'
# 新客户端读 sources（Gitee 主用）；老客户端只认 downloadUrl，保留一个本站可用地址，
# 否则已经装出去的 fix21/fix22 会因为不认识新字段而完全下不了更新。
sources = [primary, github, site]
d['version'] = version
d['downloadUrl'] = site
d['sources'] = sources
d['mirrors'] = sources[1:]
d['sha256'] = sha
d['size'] = int(size)
d['releasedAt'] = datetime.date.today().isoformat()
if notes:
    d['notes'] = notes
json.dump(d, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(json.dumps(d, ensure_ascii=False, indent=2))
PY
}

# ---------------------------------------------------------------- ① 外部源
GITEE_URL=""
GITHUB_URL=""
GITEE_CONFIRMED=0
GITHUB_CONFIRMED=0
if [ -n "${GITEE_TOKEN:-}${GITEE_OWNER:-}${GITEE_REPO:-}" ] || [ -n "${GITHUB_TOKEN:-}${GITHUB_REPO:-}" ]; then
  echo "==> 上传安装包到 Gitee / GitHub Release"
  UPLOAD_OUT="$(VERSION="$VERSION" NOTES="$NOTES" node scripts/upload-release-assets.mjs "$EXE")" || {
    echo "    外部源上传失败（不阻断清单更新，主源会回退到备用源）" >&2
    UPLOAD_OUT=""
  }
  if echo "$UPLOAD_OUT" | grep '^GITEE_URL=' >/dev/null; then
    GITEE_URL="$(echo "$UPLOAD_OUT" | sed -n 's/^GITEE_URL=//p')"
    GITEE_CONFIRMED=1
  fi
  if echo "$UPLOAD_OUT" | grep '^GITHUB_URL=' >/dev/null; then
    GITHUB_URL="$(echo "$UPLOAD_OUT" | sed -n 's/^GITHUB_URL=//p')"
    GITHUB_CONFIRMED=1
  fi
else
  echo "==> 未配置 Gitee / GitHub 令牌，跳过外部源上传"
  echo "    （请设置 GITEE_TOKEN / GITEE_OWNER / GITEE_REPO 后重跑本脚本，主源才会真正切到 Gitee）"
fi

# 没传成功时，用约定格式先写主源 URL —— 客户端取不到会自动回退到备用源。
# 注意：这两个 URL 只是「推测」，不代表附件真的存在，不参与下面的安全闸门判定。
if [ -z "$GITEE_URL" ] && [ -n "${GITEE_OWNER:-}" ] && [ -n "${GITEE_REPO:-}" ]; then
  GITEE_URL="https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}/releases/download/${VERSION}/${FILE_NAME}"
fi
if [ -z "$GITHUB_URL" ] && [ -n "${GITHUB_REPO:-}" ]; then
  GITHUB_URL="https://github.com/${GITHUB_REPO}/releases/download/${VERSION}/${FILE_NAME}"
fi

# -------------------------------------------------- ② 自有网站（默认不传包）
SITE_CONFIRMED=0
if [ "${UPLOAD_TO_SITE:-0}" = "1" ]; then
  echo "==> UPLOAD_TO_SITE=1：上传安装包到自有服务器（会产生 96MB 出网流量的风险）"
  $SSH "$DEPLOY_HOST" "mkdir -p $REMOTE_DIR/public/releases"
  scp -i "$SSH_KEY" -P "$SSH_PORT" -o StrictHostKeyChecking=no "$EXE" \
    "$DEPLOY_HOST:$REMOTE_DIR/public/releases/$FILE_NAME"
  REMOTE_SHA="$($SSH "$DEPLOY_HOST" "sha256sum '$REMOTE_DIR/public/releases/$FILE_NAME' | cut -d' ' -f1")"
  [ "$REMOTE_SHA" = "$SHA" ] || { echo "哈希不一致！本地 $SHA / 远端 $REMOTE_SHA" >&2; exit 1; }
  echo "    一致 ✓"
  SITE_CONFIRMED=1
else
  echo "==> 不上传安装包到自有服务器（UPLOAD_TO_SITE 默认 0）"
  # 服务器上可能已经有同版本文件（比如之前手动放过），确认一下 sha 是否一致
  REMOTE_SHA="$($SSH "$DEPLOY_HOST" "sha256sum '$REMOTE_DIR/public/releases/$FILE_NAME' 2>/dev/null | cut -d' ' -f1" || true)"
  if [ "$REMOTE_SHA" = "$SHA" ]; then
    echo "    服务器上已存在同版本且哈希一致的文件，兜底源可用 ✓"
    SITE_CONFIRMED=1
  fi
fi

# ------------------------------------------------------------ ③ 安全闸门
if [ "$GITEE_CONFIRMED" = "0" ] && [ "$GITHUB_CONFIRMED" = "0" ] && [ "$SITE_CONFIRMED" = "0" ] && [ "${FORCE:-0}" != "1" ]; then
  echo
  echo "==> ⛔ 拒绝上线：目前没有任何一个源确认含有 ${FILE_NAME}"
  echo "    Gitee 附件未上传、GitHub 附件未上传、自有网站按约定也不传包。"
  echo "    若此时把线上 latest.json 抬到 ${VERSION}，老师点「下载更新」会三个源全部失败。"
  echo "    已改为写一份待发布清单，线上版本保持不变："
  write_manifest public/update/latest.pending.json >/dev/null
  echo "    → public/update/latest.pending.json"
  echo
  echo "    补齐任一项后重跑本脚本即可正式发布："
  echo "      GITEE_TOKEN=xxx GITEE_OWNER=xxx GITEE_REPO=xxx bash scripts/publish-release.sh <安装包>"
  echo "      GITHUB_TOKEN=xxx GITHUB_REPO=owner/repo bash scripts/publish-release.sh <安装包>"
  echo "      UPLOAD_TO_SITE=1 bash scripts/publish-release.sh <安装包>   # 会让自有服务器承担流量"
  echo "      FORCE=1 bash scripts/publish-release.sh <安装包>            # 明知会 404 也强推，慎用"
  exit 2
fi
[ "${FORCE:-0}" != "1" ] || echo "==> ⚠️ FORCE=1：跳过可用源检查，强行上线（请确认你确实放好了文件）"

# ---------------------------------------------------------------- ④ 清单
echo "==> 更新版本清单（主源 Gitee → GitHub → 自有网站）"
write_manifest public/update/latest.json >/dev/null

echo "==> 同步清单到服务器并重启"
tar czf - -C "$ROOT" public/update | $SSH "$DEPLOY_HOST" \
  "tar xzf - -C $REMOTE_DIR && systemctl restart aibar-cloud || true"
sleep 2
# 校验要在服务器本机做，别 curl 本地的 3001（那是发布机自己的端口，永远通过）
$SSH "$DEPLOY_HOST" "curl -fsS http://127.0.0.1:3001/health" >/dev/null 2>&1 \
  && echo "    远端 health 200 ✓" \
  || echo "    ⚠️ 远端 health 暂未通过（服务可能还在重启，清单文件已同步）"

echo "==> 发布完成。清单：$REMOTE_DIR/public/update/latest.json"
echo "==> 主用源（新客户端）：$(python3 -c "import json;print(json.load(open('public/update/latest.json'))['sources'][0])")"
echo "    备用源：$(python3 -c "import json;print(' → '.join(json.load(open('public/update/latest.json'))['sources'][1:]))")"
echo "    旧客户端兜底：downloadUrl 仍是本站（fix21/fix22 不认识 sources 字段）"
