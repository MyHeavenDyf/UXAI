#!/bin/sh
# Post-soak post-processing: clean the footprint → run the acceptance gate → print the
# verdict and the remaining manual steps.
#
# Deliberately does NOT: kill leftover processes, build a DMG, or edit any ledger —
# those need a human decision (see the printed checklist).
#
# usage: sh script/soak-postprocess.sh [raw.tsv] [log] [required-hours]
# 可从任意目录运行：切到脚本所在包的根（scripts 依赖相对路径 script/*.mjs）。
cd "$(dirname "$0")/.." || exit 4

RAW=${1:-/tmp/soak-m10-r7c-footprint.tsv}
LOG=${2:-/tmp/soak-m10-r7.log}
HOURS=${3:-7}
CLEAN="${RAW%.tsv}-clean.tsv"

node script/soak-footprint-clean.mjs "$RAW" "$CLEAN" || exit 3
node script/soak-acceptance.mjs --footprint "$CLEAN" --log "$LOG" --required-hours "$HOURS"
code=$?
case "$code" in
  0) verdict="CLOSE" ;;
  1) verdict="DOWNGRADE" ;;
  2) verdict="INSUFFICIENT" ;;
  *) verdict="UNKNOWN($code)" ;;
esac
echo "VERDICT=$verdict (exit $code)"
cat <<'NEXT'
下一步（人工执行，本脚本不做）：
 ① 按判定更新 R-56 / R-94 与 TEST_MATRIX §36；
 ② 把 soak-monitor.sh 的 dsh_pid() 换成 sh script/soak-dsh-pid.sh "$DSH_PROFILE"，并重跑 test/soak-dsh-pid.test.ts；
 ③ 清理遗留打包 app（6510 / 91040 + Electron 6529 / 90995 / 91015 / 91016）；
 ④ DMG 重试（标准 electron-builder → hdiutil 兜底，两条路径均已预检可用）；
 ⑤ 重跑全量 test/runtime（真实 DSH）与 packages/app 全量，刷新口径。
NEXT
exit "$code"
