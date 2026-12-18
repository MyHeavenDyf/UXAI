#!/bin/zsh
# Soak monitor for `script/measure-runtime.ts --soak-minutes N`.
#
# Two metrics are recorded because they disagree: `ps -o rss` counts
# JavaScriptCore gigacage / JIT reservations and mmap'd files, which makes a
# healthy process look ~2x larger than it is. The physical footprint from
# `vmmap --summary` is the memory figure release sign-off uses (R-56);
# RSS stays as a comparable historical series.
#
# Usage (from packages/opencode, after the soak has started):
#   script/soak-monitor.sh sample <minutes> <out-prefix>   # loop until the soak exits
#   script/soak-monitor.sh finalize <out-prefix> <soak-log>
#
# Output files:
#   <out-prefix>-rss.tsv        iso_time, dsh_pid, dsh_rss_kb, host_pid, host_rss_kb
#   <out-prefix>-footprint.tsv  iso_time, host_pid, host_mb, host_peak_mb, dsh_pid, dsh_mb, dsh_peak_mb
#   <out-prefix>-final.txt      SOAK line plus both curves (finalize)
set -u

SOAK_PATTERN=${SOAK_PATTERN:-"script/measure-runtime.ts --soak-minutes"}
DSH_PATTERN=${DSH_PATTERN:-"dsh/lib/bin.js --profile"}

soak_pid() { pgrep -f "$SOAK_PATTERN" | head -1 }
dsh_pid() {
  # 选中被测 profile 的 DSH（默认 octo-measure），排除监控自身的 bash -c 包装进程，
  # 保留「最大 RSS 胜出」语义。实现与单测见 script/soak-dsh-pid.sh + test/soak-dsh-pid.test.ts
  # （M10-J-2 §8.9/§8.10：旧实现按「必须以 M 结尾 / 含模式串」判断，会选中包装进程并丢 G 单位样本）。
  ps -axo pid=,rss=,command= | sh "$(dirname "$0")/soak-dsh-pid.sh" "${DSH_PROFILE:-octo-measure}"
}

sample() {
  local interval=${1:-1}
  local prefix=${2:-soak}
  local rss="$prefix-rss.tsv"
  local fp="$prefix-footprint.tsv"
  printf 'iso_time\tdsh_pid\tdsh_rss_kb\thost_pid\thost_rss_kb\n' > "$rss"
  printf 'iso_time\thost_pid\thost_mb\thost_peak_mb\tdsh_pid\tdsh_mb\tdsh_peak_mb\n' > "$fp"
  while true; do
    local host; host=$(soak_pid)
    [ -z "$host" ] && break
    local child; child=$(dsh_pid)
    local ts; ts=$(date -u +%FT%TZ)
    printf '%s\t%s\t%s\t%s\t%s\n' "$ts" "${child:-0}" \
      "$(ps -o rss= -p "${child:-0}" 2>/dev/null | tr -d ' ' || echo 0)" \
      "$host" "$(ps -o rss= -p "$host" 2>/dev/null | tr -d ' ' || echo 0)" >> "$rss"
    local hp="0" hpk="0" dp="0" dpk="0"
    if [ -n "$child" ]; then
      local lines; lines=$(vmmap --summary "$child" 2>/dev/null | grep 'Physical footprint')
      dp=$(print -r -- "$lines" | head -1 | awk '{ print $3 }')
      dpk=$(print -r -- "$lines" | tail -1 | awk '{ print $4 }')
    fi
    lines=$(vmmap --summary "$host" 2>/dev/null | grep 'Physical footprint')
    hp=$(print -r -- "$lines" | head -1 | awk '{ print $3 }')
    hpk=$(print -r -- "$lines" | tail -1 | awk '{ print $4 }')
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$ts" "$host" "${hp:-0}" "${hpk:-0}" \
      "${child:-0}" "${dp:-0}" "${dpk:-0}" >> "$fp"
    sleep $(( interval * 60 ))
  done
  printf '# soak ended %s\n' "$(date -u +%FT%TZ)" >> "$rss"
  printf '# soak ended %s\n' "$(date -u +%FT%TZ)" >> "$fp"
}

finalize() {
  local prefix=${1:-soak}
  local log=${2:-/tmp/soak.log}
  local rss="$prefix-rss.tsv"
  local fp="$prefix-footprint.tsv"
  local out="$prefix-final.txt"
  {
    print -r -- "finalized $(date -u +%FT%TZ)"
    grep -E '^SOAK |^MEASURE_FAILED' "$log" | tail -3
    print -r -- ""
    print -r -- "--- ps RSS (host vs DSH) ---"
    awk -F'\t' 'NR > 1 && $1 != "iso_time" && $1 !~ /^#/ {
        n++; if ($3 > md) md = $3; if ($5 > mh) mh = $5; sd += $3; sh += $5
        if (n == 1) { fd = $3; fh = $5 }
        ld = $3; lh = $5
      } END {
        if (n > 0) {
          printf "samples=%d dsh_kb first=%d last=%d avg=%d max=%d\n", n, fd, ld, sd / n, md
          printf "samples=%d host_kb first=%d last=%d avg=%d max=%d\n", n, fh, lh, sh / n, mh
        }
      }' "$rss"
    print -r -- ""
    print -r -- "--- physical footprint (host vs DSH, MB) ---"
    awk -F'\t' 'NR > 1 && $1 != "iso_time" && $1 !~ /^#/ {
        n++; hf = $3 + 0; hp = $4 + 0; df = $6 + 0; dp = $7 + 0
        if (hf > mhf) mhf = hf; if (hp > mhp) mhp = hp
        if (df > mdf) mdf = df; if (dp > mdp) mdp = dp
        shf += hf; sdf += df
        if (n == 1) { fhf = hf; fdf = df }
        lhf = hf; ldf = df
      } END {
        if (n > 0) {
          printf "samples=%d host_mb first=%.1f last=%.1f avg=%.1f max=%.1f peak=%.1f\n", n, fhf, lhf, shf / n, mhf, mhp
          printf "samples=%d dsh_mb  first=%.1f last=%.1f avg=%.1f max=%.1f peak=%.1f\n", n, fdf, ldf, sdf / n, mdf, mdp
        }
      }' "$fp"
    print -r -- ""
    print -r -- "--- log size ---"
    ls -lh "$log"
  } > "$out" 2>&1
  print -r -- "$out"
}

case ${1:-} in
  sample) shift; sample "$@" ;;
  finalize) shift; finalize "$@" ;;
  *) print -u2 "usage: $0 {sample <minutes> <prefix>|finalize <prefix> <soak-log>}"; exit 2 ;;
esac
