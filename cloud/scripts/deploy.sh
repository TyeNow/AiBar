#!/usr/bin/env bash
# AiBAR Cloud · Vbeta —— 一键部署（账号密码 + Halo 身份源 + 网页后台）
# 用法：bash deploy.sh
# 前置：~/.ssh/aibar_key 可免密 SSH 到部署机；部署机为 systemd 托管的 aibar-cloud（端口 3001）。
# 注意：aibar.ty2c.com 解析到 CDN/WAF（只通 80/443），SSH 必须走 ECS 真实 IP + 自定义端口。
set -euo pipefail

DEPLOY_HOST="${DEPLOY_HOST:?请设置 DEPLOY_HOST，例如 root@your-server}"
SSH_PORT="${SSH_PORT:-22}"
SSH_KEY="${SSH_KEY:-~/.ssh/aibar_key}"
REMOTE_DIR="${REMOTE_DIR:-/opt/aibar-cloud}"
LOCAL_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-3001}"
PUBLIC_URL="${PUBLIC_URL:-https://aibar.ty2c.com}"

SSH="ssh -i $SSH_KEY -p $SSH_PORT -o StrictHostKeyChecking=no -o ConnectTimeout=15"

echo "==> [1/8] 同步 src + public + data + 种子/验收脚本 到 $DEPLOY_HOST:$REMOTE_DIR"
# 注意：**不**同步 public/releases（那是几十 MB 的安装包，用 scripts/publish-release.sh 单独传，
# 且传一次就够 —— 每次部署都重传 96MB 太浪费带宽）。
# scripts 只挑必要的几个文件同步：整个目录里有历史运维脚本，没必要每次都覆盖远端。
# fix25：种子脚本换成 seed-shared-experiments.mjs（发布到 scene_library 共享库），
# 旧的 seed-community.mjs 会往 community_samples 写伪样本 + 依赖已删除的 fallback，不再使用。
# Vbeta：带上两份线上验收脚本，部署完可在服务器上直接跑（见末尾提示）。
tar czf - -C "$LOCAL_DIR" --exclude='public/releases' src public data \
  scripts/seed-shared-experiments.mjs scripts/verify-fix25.mjs scripts/verify-vbeta.mjs \
  | $SSH "$DEPLOY_HOST" "mkdir -p $REMOTE_DIR && tar xzf - -C $REMOTE_DIR && echo SYNC_OK"

echo "==> [2/8] 本地语法自检"
for f in $(find "$LOCAL_DIR/src" -name '*.js'); do node --check "$f"; done && echo "SYNTAX_OK"

echo "==> [3/8] 远端执行迁移（幂等，含 0009 失败报告表）"
$SSH "$DEPLOY_HOST" "cd $REMOTE_DIR && node src/migrate.js"

echo "==> [4/8] 发布官方共享实验到共享库（幂等，不动 use_count，顺带清理 fix24 错位伪样本）"
$SSH "$DEPLOY_HOST" "cd $REMOTE_DIR && node scripts/seed-shared-experiments.mjs"

echo "==> [5/8] 检查 .env 新配置项（只提示，不覆盖现有值）"
$SSH "$DEPLOY_HOST" "cd $REMOTE_DIR && for k in HALO_AUTH_MODE HALO_BASE_URL HALO_VERIFY_STRICT AIBAR_BOOTSTRAP_USERNAME AIBAR_BOOTSTRAP_PASSWORD GATEWAY_MASTER_KEY JWT_SECRET; do grep -q \"^\$k=\" .env && echo \"  \$k: OK\" || echo \"  \$k: 缺失（请补）\"; done"
# Vbeta / #69：这三个都有安全默认值（4096 / 8192 / 0.2），不配也能正常跑。
# 列出来只是让运维知道「上游模型输出上限不够时可以按模型调」，不强制、不覆盖 .env。
echo "     Vbeta 可选配置（不配即用默认值）：GATEWAY_SCENE_OUTPUT_TOKENS=4096 / GATEWAY_SCENE_OUTPUT_TOKENS_CAP=8192 / GATEWAY_SCENE_TEMPERATURE=0.2"

echo "==> [6/8] 重启服务"
$SSH "$DEPLOY_HOST" "systemctl restart aibar-cloud || (pm2 restart aibar-cloud 2>/dev/null) || true"
sleep 3
$SSH "$DEPLOY_HOST" "systemctl is-active aibar-cloud || echo 'service-not-active-check-manually'"

echo "==> [7/8] /health 自检"
$SSH "$DEPLOY_HOST" "curl -s http://127.0.0.1:$PORT/health"
echo
$SSH "$DEPLOY_HOST" "curl -s -o /dev/null -w 'console HTTP %{http_code}\n' http://127.0.0.1:$PORT/console/"

echo "==> [8/8] 可选：带 TOKEN 复测 /api/v1/quota（证伪 CDN 缓存）"
TOKEN="${TOKEN:-}"
if [ -n "$TOKEN" ]; then
  curl -s -i "$PUBLIC_URL/api/v1/quota" -H "Authorization: Bearer $TOKEN" | grep -iE 'cache-control|used|quota'
else
  echo "（未传 TOKEN，跳过鉴权复测。可在网页后台登录后用 /api/v1/config 自检）"
fi

echo "==> 部署完成。网页后台：$PUBLIC_URL/console/"
echo "==> 线上端到端验收（在服务器上跑，会自建并清理临时数据）："
echo "    cd $REMOTE_DIR && node scripts/verify-vbeta.mjs && node scripts/verify-fix25.mjs"
