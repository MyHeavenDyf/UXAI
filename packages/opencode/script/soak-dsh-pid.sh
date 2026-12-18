#!/bin/sh
# Select the measured DSH pid from `ps -axo pid=,rss=,command=` lines on stdin.
#
# Why this exists (M10-J-2, 第七十三批): the monitor's original filter matched
# any `dsh/lib/bin.js --profile`, which also selects
#   1. a packaged desktop app's DSH (`…/runtime/dsh/…/lib/bin.js --profile desktop`), and
#   2. the monitor's own wrapper shell (`/bin/bash -c "… dsh/lib/bin.js --profile …"`).
# Both pollute the per-pid peak criterion. This helper anchors on the soak
# profile and rejects wrapper shells.
#
# usage: ps -axo pid=,rss=,command= | sh script/soak-dsh-pid.sh [profile]
profile=${1:-octo-measure}
awk -v anchor="--profile $profile" '
  /dsh\/lib\/bin\.js/ && index($0, anchor) && $0 !~ /(^|\/)(bash|zsh|sh) -c/ { print $1 }
'
