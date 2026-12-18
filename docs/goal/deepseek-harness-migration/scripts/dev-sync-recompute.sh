#!/usr/bin/env bash
# M10-I-1：固定双方 SHA 并在每次 fetch 后重算与 origin/dev 的差异。
#
# 用法（在仓库根运行）：
#   docs/goal/deepseek-harness-migration/scripts/dev-sync-recompute.sh [pinned_head]
#
# - pinned_head 缺省为当前 HEAD；输出中会记录本次实际使用的双方 SHA。
# - 只读：只做 fetch / rev-list / diff 统计，不合并、不改工作区、不提交。
# - 每次运行追加一行到 docs/goal/deepseek-harness-migration/dev-sync-history.tsv，
#   便于「每次 fetch 后重算」留痕。
set -euo pipefail

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"

head_sha="${1:-$(git rev-parse HEAD)}"
head_branch="$(git rev-parse --abbrev-ref HEAD)"
fetched_at="$(date '+%Y-%m-%dT%H:%M:%S%z')"

git fetch origin dev >/dev/null 2>&1 || {
  echo "fetch origin dev 失败；保留本地 origin/dev 引用继续统计" >&2
}
dev_sha="$(git rev-parse origin/dev)"
merge_base="$(git merge-base "$head_sha" "$dev_sha")"

behind="$(git rev-list --count "$head_sha..$dev_sha")"
ahead="$(git rev-list --count "$dev_sha..$head_sha")"

total_files="$(git diff --name-only "$head_sha...$dev_sha" | wc -l | tr -d ' ')"
ui_files="$(git diff --name-only "$head_sha...$dev_sha" -- packages/app/octoapp | wc -l | tr -d ' ')"
src_files="$(git diff --name-only "$head_sha...$dev_sha" -- packages/opencode/src | wc -l | tr -d ' ')"

# 重叠文件：两侧相对 merge-base 都改过的文件
comm -12 \
  <(git diff --name-only "$merge_base...$dev_sha" | sort) \
  <(git diff --name-only "$merge_base...$head_sha" | sort) > /tmp/dev-sync-overlap.txt
overlap="$(wc -l < /tmp/dev-sync-overlap.txt | tr -d ' ')"

echo "== M10-I-1 dev 对齐重算 =="
echo "fetched_at   : $fetched_at"
echo "branch       : $head_branch"
echo "HEAD (pinned): $head_sha"
echo "origin/dev   : $dev_sha"
echo "merge-base   : $merge_base"
echo "ahead/behind : $ahead / $behind"
echo "diff files   : ${total_files} (app/octoapp ${ui_files}, opencode/src ${src_files})"
echo "overlap files: $overlap"

history="docs/goal/deepseek-harness-migration/dev-sync-history.tsv"
[ -f "$history" ] || printf 'fetched_at\tbranch\thead\torigin_dev\tmerge_base\tahead\tbehind\tdiff_files\tui_files\topencode_src_files\toverlap_files\n' > "$history"
printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
  "$fetched_at" "$head_branch" "$head_sha" "$dev_sha" "$merge_base" \
  "$ahead" "$behind" "$total_files" "$ui_files" "$src_files" "$overlap" >> "$history"
echo "已追加记录到 $history"
