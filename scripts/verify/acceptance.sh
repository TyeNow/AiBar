#!/usr/bin/env bash
# Valpha-fix 验收（lead 用）：typecheck + 全量测试 + 硬门禁
set -u
cd "$(dirname "$0")/../.." || exit 1
OUT="artifacts/Valpha-fix/19-regression"
mkdir -p "$OUT"
TS=$(date +%Y%m%d-%H%M%S)
echo "=== 1/2 typecheck ==="
npm run typecheck 2>&1 | tee "$OUT/typecheck-$TS.log" | tail -3
TC=${PIPESTATUS[0]}
echo "=== 2/2 全量测试 ==="
npm test 2>&1 | tee "$OUT/test-$TS.log" | grep -E "^# (tests|pass|fail)"
TESTS=$(grep -E "^# tests " "$OUT/test-$TS.log" | awk "{print \$3}")
FAIL=$(grep -E "^# fail " "$OUT/test-$TS.log" | awk "{print \$3}")
echo "--- 结论 ---"
echo "typecheck=$TC tests=$TESTS fail=$FAIL"
if [ "${TC:-1}" = "0" ] && [ "${FAIL:-1}" = "0" ] && [ "${TESTS:-0}" -ge 700 ]; then echo "PASS 硬门禁通过"; exit 0; else echo "FAIL 硬门禁未过"; exit 1; fi
