#!/usr/bin/env bash
# AiBAR Cloud · 私有化一键部署脚本
#
# 用法：
#   bash scripts/private-deploy.sh          # 交互式（推荐，会一步步问）
#   bash scripts/private-deploy.sh --env    # 只生成 .env 模板，不启动
#
# 做三件事：
#   ① 生成 .env（随机密钥自动填好，不需要用户想密码）
#   ② docker compose up -d（应用 + MySQL）
#  ③ 打印访问地址与首次登录账号
#
# 幂等：重复跑不会清数据（数据在 docker volume 里）。
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

say() { printf '\033[36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[!]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "找不到 docker。请先装 Docker Desktop / Docker Engine（带 compose 插件）。"
docker compose version >/dev/null 2>&1 || die "docker compose 不可用。请安装 compose 插件（docker-compose-plugin）。"

# ---------- 只生成 env 的模式 ----------
if [ "${1:-}" = "--env" ]; then
  [ -f .env ] && die ".env 已存在，没有覆盖。"
  say "生成 .env 模板"
  cp .env.example .env
  say "已写入 .env —— 请填好里面的值后再跑本脚本。"
  exit 0
fi

# ---------- 1) .env ----------
if [ ! -f .env ]; then
  say "首次部署：生成 .env"
  cp .env.example .env
  # 自动填三个随机值，密钥类的交给机器生成
  gen() { openssl rand -hex "$1" 2>/dev/null || head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }
  sed -i "s|^DB_PASSWORD=.*|DB_PASSWORD=$(gen 16)|" .env
  sed -i "s|^DB_ROOT_PASSWORD=.*|DB_ROOT_PASSWORD=$(gen 16)|" .env
  sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$(gen 32)|" .env
  sed -i "s|^GATEWAY_MASTER_KEY=.*|GATEWAY_MASTER_KEY=$(gen 32)|" .env
  chmod 600 .env
  say "已生成 .env（密钥自动随机填好，权限 600）"
else
  say "沿用已有 .env"
fi

# 读出必要变量
getenv_of() { grep -E "^$1=" .env | head -1 | cut -d= -f2-; }
DB_PASSWORD="$(getenv_of DB_PASSWORD)"
DB_ROOT_PASSWORD="$(getenv_of DB_ROOT_PASSWORD)"
JWT_SECRET="$(getenv_of JWT_SECRET)"
GATEWAY_MASTER_KEY="$(getenv_of GATEWAY_MASTER_KEY)"
BOOTSTRAP_PASSWORD="$(getenv_of AIBAR_BOOTSTRAP_PASSWORD)"
BOOTSTRAP_USERNAME="$(getenv_of AIBAR_BOOTSTRAP_USERNAME)"
APP_PORT="$(getenv_of APP_PORT)"
[ -z "$APP_PORT" ] && APP_PORT=3001

[ -n "$DB_PASSWORD" ] || die "DB_PASSWORD 还是占位值，请在 .env 里填一个。"
[ -n "$JWT_SECRET" ] || die "JWT_SECRET 还是占位值，请在 .env 里填一个。"

if [ "${BOOTSTRAP_PASSWORD}" = "__CHANGE_ME__" ] || [ -z "$BOOTSTRAP_PASSWORD" ]; then
  BOOTSTRAP_PASSWORD="$(gen 12)"
  sed -i "s|^AIBAR_BOOTSTRAP_PASSWORD=.*|AIBAR_BOOTSTRAP_PASSWORD=${BOOTSTRAP_PASSWORD}|" .env
  warn "已为管理员账号生成随机密码：${BOOTSTRAP_PASSWORD}（请记下来，只显示这一次）"
fi

# ---------- 2) 启动 ----------
say "启动容器（首次要拉 MySQL 镜像，可能几分钟）"
docker compose up -d --build

say "等待服务就绪"
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${APP_PORT}/health" >/dev/null 2>&1; then
    say "服务已就绪"
    break
  fi
  [ "$i" = "60" ] && warn "60 秒内没等到 /health 通过。跑 'docker compose logs -f app' 看日志。"
  sleep 2
done

# ---------- 3) 打印结果 ----------
say "部署完成"
cat <<EOF

  访问地址（网页后台）：http://<服务器IP>:${APP_PORT}/console/
  桌面端「网关地址」填：http://<服务器IP>:${APP_PORT}

  首个管理员账号：${BOOTSTRAP_USERNAME}
  初始密码：${BOOTSTRAP_PASSWORD}

  常用命令：
    docker compose logs -f app        看日志
    docker compose restart app       重启
    docker compose down              停止（保留数据）
    docker compose down -v           停止并**删除数据**（慎用）

  备份：
    docker compose exec -T db mysqldump -u root -p"${DB_ROOT_PASSWORD}" \\
      --single-transaction ${DB_NAME:-aibar_cloud} > aibar-backup-$(date +%F).sql

  反向代理建议（Nginx）：
    location / { proxy_pass http://127.0.0.1:${APP_PORT}; proxy_set_header Host $host; }

EOF
