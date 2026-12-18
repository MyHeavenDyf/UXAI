#!/bin/sh
# Select the measured DSH pid from `ps -axo pid=,rss=,command=` lines on stdin.
#
# Why this exists (M10-J-2, 第七十三批/第九十二批): the monitor's original filter matched
# any `dsh/lib/bin.js --profile`, which also selects
#   1. a packaged desktop app's DSH (`…/runtime/dsh/…/lib/bin.js --profile desktop`), and
#   2. the monitor's own wrapper shell (`/bin/bash -c "… dsh/lib/bin.js --profile …"`).
# Both pollute the per-pid peak criterion. This helper anchors on the soak profile and
# rejects wrapper shells, while keeping the original "largest RSS wins" semantics.
#
# usage: ps -axo pid=,rss=,command= | sh script/soak-dsh-pid.sh [profile] [--all]
#   default  → print the single matching pid with the largest RSS (monitor semantics)
#   --all    → print every matching pid
profile=${1:-octo-measure}
mode=${2:---max}
awk -v anchor="--profile $profile" -v mode="$mode" '
  /dsh\/lib\/bin\.js/ && index($0, anchor) && $0 !~ /(^|\/)(bash|zsh|sh) -c/ {
    if (mode == "--all") { print $1 }
    else if ($2 + 0 > max) { max = $2 + 0; pid = $1 }
  }
  END { if (mode != "--all") print pid }
'
