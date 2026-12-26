#!/usr/bin/env bash
# ============================================================================
# AiBAR Cloud · Vbeta 真实模型初始化脚本
# ----------------------------------------------------------------------------
# 作用：把真实视觉模型接进网关、为各学科配好策略，并端到端验证
#       网关 → 真实模型 → 场景 JSON（桌面端 parseLabSceneSpec 能吃的那种）。
#
# 默认接 硅基流动（SiliconFlow）的 Qwen3-VL-32B-Instruct（OpenAI 兼容）。
# 换供应商只需改 ROUTE_* / PROVIDER_*（DeepSeek / 百炼 / 智谱 / Kimi 同协议）。
#
# fix20 / P0 口径：**平台托管密钥已停用**。
#   以前本脚本会把 SILICONFLOW_API_KEY 注册成平台共享 Key，让没填 Key 的用户静默兜底，
#   钱从平台账号出。用户明确要求取消——脚本不再注册任何平台 Key，
#   只初始化「模型路由 + 学科策略」；真实调用必须每位用户在网页「API 密钥」里填自己的 Key。
#
# 前置：
#   1) 服务器已部署 fix20 代码、跑过 0006 迁移并重启。
#   2) .env 已配 AIBAR_BOOTSTRAP_USERNAME / AIBAR_BOOTSTRAP_PASSWORD（引导管理员）、
#      JWT_SECRET、GATEWAY_MASTER_KEY。
#   3) 端到端复测时，用网页后台给自己账号填一把 SiliconFlow Key 并勾选模型。
#
# 用法（在 /opt/aibar-cloud 目录里跑）：
#   ./scripts/setup-real-model.sh
#   TOKEN=eyJ... ./scripts/setup-real-model.sh  # 跳过登录
# ============================================================================
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3001}"

PROVIDER="siliconflow"
PROVIDER_LABEL="siliconflow"
ROUTE_NAME="sf-qwen3vl-32b"
ROUTE_MODALITY="scene"
ROUTE_MODEL="Qwen/Qwen3-VL-32B-Instruct"
ROUTE_BASE_URL="https://api.siliconflow.cn/v1"

# 系统性地给理科都配上策略（不是只强化物理）
SUBJECTS="physics math chemistry biology geography"

if [[ -z "${TOKEN:-}" ]]; then
  if [[ -f .env ]]; then
    set -a
    # shellcheck disable=SC1091
    source .env
    set +a
  fi
  : "${AIBAR_BOOTSTRAP_USERNAME:?请在 .env 配置 AIBAR_BOOTSTRAP_USERNAME，或传 TOKEN=eyJ...}"
  : "${AIBAR_BOOTSTRAP_PASSWORD:?请在 .env 配置 AIBAR_BOOTSTRAP_PASSWORD，或传 TOKEN=eyJ...}"
fi

echo "==> 网关地址: $BASE_URL"

echo "==> [1/7] 健康检查 /health"
HEALTH=$(curl -s --max-time 10 "$BASE_URL/health")
echo "    $HEALTH"
echo "$HEALTH" | grep -q '"ok"' || { echo "    网关不可达"; exit 1; }
echo "$HEALTH" | grep -q '"gatewayConfigured":true' || \
  echo "    警告：GATEWAY_MASTER_KEY 未配，用户自己的 Key 加密落库会失败"

echo "==> [2/7] 取得管理员令牌"
if [[ -z "${TOKEN:-}" ]]; then
  LOGIN_RESP=$(curl -s --max-time 15 -X POST -H "Content-Type: application/json" \
    -d "{\"username\":\"$AIBAR_BOOTSTRAP_USERNAME\",\"password\":\"$AIBAR_BOOTSTRAP_PASSWORD\"}" \
    "$BASE_URL/api/auth/login")
  TOKEN=$(printf '%s' "$LOGIN_RESP" | node -e '
    let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
      try { const j=JSON.parse(s); if(!j.ok||!j.token){ console.error(s); process.exit(1);} process.stdout.write(j.token); }
      catch(e){ console.error(s); process.exit(1); }
    });')
  [[ -n "$TOKEN" ]] || { echo "    登录失败：$LOGIN_RESP"; exit 1; }
fi
AUTH="Authorization: Bearer $TOKEN"
echo "    已就绪"

echo "==> [3/7] 平台托管密钥：已停用（fix20 / P0）"
echo "    不再注册任何平台共享 Key。请到网页后台「API 密钥」为自己填写 $PROVIDER 的 Key，"
echo "    再到「我的模型」勾选模型；没填 Key 的用户不会再静默使用平台资源。"

echo "==> [4/7] 注册模型路由: $ROUTE_NAME ($ROUTE_MODALITY)"
EXISTING_ROUTES=$(curl -s --max-time 10 -H "$AUTH" "$BASE_URL/api/admin/model-routes")
if echo "$EXISTING_ROUTES" | grep -q "\"name\":\"$ROUTE_NAME\""; then
  echo "    已存在同名路由，跳过新增"
else
  curl -s --max-time 10 -X POST -H "$AUTH" -H "Content-Type: application/json" \
    -d "{\"name\":\"$ROUTE_NAME\",\"modality\":\"$ROUTE_MODALITY\",\"provider\":\"$PROVIDER\",\"baseUrl\":\"$ROUTE_BASE_URL\",\"model\":\"$ROUTE_MODEL\",\"isMock\":false}" \
    "$BASE_URL/api/admin/model-routes"
  echo
fi

echo "==> [5/7] 按学科配置模型策略（$SUBJECTS）"
for s in $SUBJECTS; do
  curl -s --max-time 10 -X PUT -H "$AUTH" -H "Content-Type: application/json" \
    -d "{\"sceneRoute\":\"$ROUTE_NAME\",\"strictValidation\":true,\"isActive\":true}" \
    "$BASE_URL/api/admin/subject-policies/$s" >/dev/null
  echo "    $s → $ROUTE_NAME"
done
curl -s --max-time 10 -X PUT -H "$AUTH" -H "Content-Type: application/json" \
  -d "{\"defaultSceneRoute\":\"$ROUTE_NAME\",\"allowTeacherModelPick\":false}" \
  "$BASE_URL/api/admin/settings" >/dev/null
echo "    默认路由 → $ROUTE_NAME；老师不可自选模型"

echo "==> [6/7] 读 /api/v1/config（桌面端将拿到的只读配置）"
curl -s --max-time 10 -H "$AUTH" "$BASE_URL/api/v1/config" | python3 -m json.tool 2>/dev/null || \
  curl -s --max-time 10 -H "$AUTH" "$BASE_URL/api/v1/config"

echo "==> [7/7] 端到端实测 task=scene（不传 model，由学科策略决定路由）"
IMG_B64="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"
RESP=$(curl -s --max-time 90 -X POST -H "$AUTH" -H "Content-Type: application/json" -d "{
  \"task\": \"scene\",
  \"subject\": \"physics\",
  \"text\": \"一道关于斜面上木块是否会下滑的题，请生成可交互实验场景（>=4 实体、>=3 组件、>=2 条读数引用题目参数）。\",
  \"image_base64\": \"$IMG_B64\"
}" "$BASE_URL/api/v1/generate")
echo "$RESP" | python3 -m json.tool 2>/dev/null || echo "$RESP"
if echo "$RESP" | grep -q '"scene":{'; then
  echo "端到端通过：网关按学科策略选中模型并回吐 scene JSON。"
else
  echo "未解析出 scene JSON：请确认网页后台已为当前账号填 Key 并勾选模型（见 resp.error）。"
fi
