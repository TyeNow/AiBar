#!/usr/bin/env bash
# ============================================================================
# AiBAR Cloud · Halo 身份源兼容性自检
# ----------------------------------------------------------------------------
# 作用：在部署机上一键判定「这台 Halo 能不能用 halo-basic」，并给出明确结论。
#       同时检查端口连通性，避免把 curl 000（服务没起来）误判成认证结果。
#
# 安全：口令不会回显、不会打印、不会出现在 ps 命令行里（走 curl --config - 从 stdin 读）。
#       支持三种提供方式，建议用临时测试账号，别用真实管理员：
#         ① 交互式（最推荐，连 shell history 都不留）：直接跑，脚本会 read -s
#         ② HALO_TEST_PASS_FILE=/path/to/file（文件权限设 600）
#         ③ HALO_TEST_PASS=xxx（会留在 shell history，仅临时用）
#
# 用法（在 /opt/aibar-cloud 目录里跑）：
#   HALO_TEST_USER=临时账号 ./scripts/probe-halo.sh          # 交互式输密码
#   HALO_TEST_USER=x HALO_TEST_PASS_FILE=/root/.halo-test ./scripts/probe-halo.sh
#   HALO_BASE_URL=http://127.0.0.1:8090 HALO_TEST_USER=x ./scripts/probe-halo.sh
#
# 退出码：0 = 可以用 halo-basic；1 = 不可用；2 = Halo 不可达
# ============================================================================
set -uo pipefail

BASE_URL="${HALO_BASE_URL:-http://127.0.0.1:8090}"
VERIFY_PATH="${HALO_VERIFY_PATH:-/apis/api.console.halo.run/v1alpha1/users/-}"
URL="${BASE_URL%/}${VERIFY_PATH}"
TEST_USER="${HALO_TEST_USER:-}"
TEST_PASS="${HALO_TEST_PASS:-}"
# 优先从 600 权限的文件读，其次交互式 read -s；两者都不把口令暴露在 history / ps 里
if [ -z "$TEST_PASS" ] && [ -n "${HALO_TEST_PASS_FILE:-}" ] && [ -r "$HALO_TEST_PASS_FILE" ]; then
  TEST_PASS=$(< "$HALO_TEST_PASS_FILE")
fi
if [ -z "$TEST_PASS" ] && [ -t 0 ]; then
  read -rsp "Halo 测试账号密码（输入不回显）: " TEST_PASS
  echo
fi
TIMEOUT=10

echo "==> 目标端点: $URL"
echo

# ---------- 工具：从响应体里读出「这次到底是谁」 ----------
# 优先用 node 精确解析（服务器上跑 aibar-cloud 就有 node），没有就退回 grep。
extract_name() {
  local file="$1"
  if command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("fs");
      let j;
      try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); }
      catch { process.stdout.write("NOT_JSON"); process.exit(0); }
      const roots = [j.user, j.data && j.data.user, j.result && j.result.user, j.data, j.result, j];
      for (const r of roots) {
        if (!r || typeof r !== "object") continue;
        const u = (r.user && typeof r.user === "object") ? r.user : r;
        const n = (u.metadata && u.metadata.name) || u.username || u.name;
        if (n && n !== "-") { process.stdout.write(String(n)); process.exit(0); }
      }
      process.stdout.write("NO_NAME");
    ' "$file" 2>/dev/null && return
  fi
  grep -o '"name":"[^"]*"' "$file" 2>/dev/null | head -1 | cut -d'"' -f4 || echo "NO_NAME"
}

is_anon() {
  grep -qE '"name":"anonymousUser"|hidden-user":"true"|"displayName":"Anonymous User"' "$1" 2>/dev/null
}

# ---------- 0) 连通性 ----------
# 注意：curl 连接失败时 -w 本身就会输出 "000" 且退出码非 0。
# 不能再写 `|| echo 000`，否则命令替换里会拼成 "000000"，让下面的判断失效。
code0=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "$URL" 2>/dev/null)
[ -z "$code0" ] && code0=000
if [ "$code0" = "000" ]; then
  echo "✗ 连不上 Halo（curl 000 = 连接失败，不是认证失败）。8090 现在没有服务在监听。"
  echo
  echo "  先恢复 Halo，建议按这个顺序查："
  echo "    ss -lntp | grep 8090"
  echo "    ps -ef | grep -i '[h]alo' | head -10"
  echo "    docker ps -a --format '{{.Names}} {{.Status}} {{.Ports}}' 2>/dev/null"
  echo "    systemctl status halo --no-pager 2>/dev/null | head -25"
  echo "    journalctl -u halo -n 80 --no-pager 2>/dev/null | tail -80"
  echo "    docker logs --tail 80 <halo容器名> 2>&1 | tail -80"
  echo "    cat ~/.halo2/application.yaml"
  echo
  echo "  若改配置后起不来，先把新加的 basic-auth 段注释掉、重启恢复网站，"
  echo "  再按官方口径用「启动参数」方式加： --halo.security.basic-auth.disabled=false"
  exit 2
fi
echo "[0] 连通性: HTTP $code0"

# ---------- 1~3) 三组对照 ----------
# 用关联数组按英文 key 存结果，避免中文 label 做文件名时被清洗成同名互相覆盖。
declare -A PROBE_CODE PROBE_WHO PROBE_ANON
probe() {
  local key="$1" label="$2" cred="${3:-}"
  shift 3
  local body code who anon esc
  body=$(mktemp)
  if [ -n "$cred" ]; then
    # curl config 文件语法：双引号内 \ 和 " 需转义。通过 stdin 传入，
    # 口令不出现在 argv（ps 看不到），也不进 history。
    esc=${cred//\\/\\\\}
    esc=${esc//\"/\\\"}
    code=$(printf 'user = "%s"\n' "$esc" | curl --config - -s -o "$body" -w '%{http_code}' --max-time "$TIMEOUT" "$@" "$URL" 2>/dev/null)
  else
    code=$(curl -s -o "$body" -w '%{http_code}' --max-time "$TIMEOUT" "$@" "$URL" 2>/dev/null)
  fi
  [ -z "$code" ] && code=000
  who=$(extract_name "$body")
  if is_anon "$body"; then anon="ANON"; else anon="REAL"; fi
  PROBE_CODE[$key]="$code"
  PROBE_WHO[$key]="$who"
  PROBE_ANON[$key]="$anon"
  printf '%-14s HTTP %-4s 用户=%-22s %s\n' "$label" "$code" "$who" "$anon"
  rm -f "$body"
}

echo
echo "==> 三组对照"
probe none "无认证" ""
probe wrong "错误密码" 'no-such-user-xyz:wrong-pass-xyz'

if [ -z "$TEST_USER" ] || [ -z "$TEST_PASS" ]; then
  echo "真实账号      跳过（未提供 HALO_TEST_USER / 口令）"
  echo
  echo "结论：信息不足，无法判定。请补上临时测试账号重跑。"
  exit 1
fi
probe real "真实账号" "${TEST_USER}:${TEST_PASS}"

real_code="${PROBE_CODE[real]}"
real_who="${PROBE_WHO[real]}"
real_anon="${PROBE_ANON[real]}"
wrong_code="${PROBE_CODE[wrong]}"
wrong_who="${PROBE_WHO[wrong]}"
wrong_anon="${PROBE_ANON[wrong]}"
none_code="${PROBE_CODE[none]}"
none_anon="${PROBE_ANON[none]}"

echo
echo "==> 判定"
if [ "$real_anon" = "ANON" ]; then
  echo "✗ 不可用：真实 Halo 账号带 Basic 也返回 anonymousUser —— Basic Auth 仍未生效。"
  echo "  Halo 2.20+ 默认关闭，且这个开关是【启动参数】，不是运行时热配置："
  echo "    JAR:      java -jar halo.jar --halo.security.basic-auth.disabled=false \\"
  echo "              --spring.config.additional-location=optional:file:\$HOME/.halo2/"
  echo "    Compose:  command: [ ..., \"--halo.security.basic-auth.disabled=false\" ]"
  echo "  改完必须重启 Halo，再用本脚本复测。"
  echo "  期间 AiBAR 请保持 HALO_AUTH_MODE=local，不影响主链路。"
  exit 1
fi
if [ "$real_who" != "$TEST_USER" ]; then
  echo "✗ 不可用：真实账号返回的用户是「${real_who}」，与登录名「${TEST_USER}」不一致。"
  echo "  若老师习惯用邮箱登录，请把这个结果贴给管理员调整匹配规则，别直接放宽校验。"
  exit 1
fi
if [ "$wrong_anon" = "REAL" ] && [ "$wrong_who" = "$real_who" ]; then
  echo "✗ 高危：错误密码竟然也返回了真实用户 ${wrong_who}，端点没在验凭据。"
  exit 1
fi
if [ "$wrong_code" = "200" ] && [ "$wrong_anon" = "ANON" ] && [ "$none_anon" = "ANON" ] && [ "$none_code" = "200" ]; then
  echo "  注：无认证 / 错误密码回 200 + anonymousUser 是可接受的 ——"
  echo "      网关已把 anonymousUser 设为硬底线，这两种情况一律拒绝登录。"
fi

echo "✅ 可以切 HALO_AUTH_MODE=halo-basic"
echo "   .env 里补： HALO_AUTH_MODE=halo-basic / HALO_VERIFY_STRICT=true"
echo "   然后 systemctl restart aibar-cloud，用网页后台账号密码登录实测一次。"
exit 0
