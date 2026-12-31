#!/usr/bin/env bash
# 性能优化前后对比 runner（任务书第四节第 5–6 条）。
#
#   「优化前」= git worktree 检出 BEFORE_REF（默认 957e3fa24，d752f95ec 的父提交）
#   「优化后」= 当前工作树（HEAD）
#
# 两个版本用同一份 DSH 闭包、同一个 Node / bun / plugin SDK、同一套输入规模，分别运行
#   packages/opencode/script/bench-session-view.ts   会话读取热路径 + 分页正确性
#   packages/opencode/script/bench-provider-log.ts   大请求诊断日志体积
#   packages/opencode/script/bench-agent-polling.ts  空闲状态 Agent 实例请求量（浏览器层）
# 结果合并写入 docs/goal/deepseek-harness-migration/perf-compare-<sha>.json。
#
# 用法（仓库根）：
#   bash script/perf-compare.sh                 # 完整规模
#   SMOKE=1 bash script/perf-compare.sh         # 冒烟（5 会话 / 300 事件 / 空闲 5 秒）
#   ONLY=session-view bash script/perf-compare.sh
# 可覆盖：BEFORE_REF AFTER_REF OUT WORKTREE KEEP_WORKTREE=1 以及下面各规模变量。
#
# 注意：不要从仓库根跑测试；本脚本只调用 bench 脚本，不跑任何测试。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BEFORE_REF="${BEFORE_REF:-957e3fa24}"
AFTER_SHA="$(git -C "$ROOT" rev-parse HEAD)"
AFTER_SHORT="$(git -C "$ROOT" rev-parse --short HEAD)"
OUT="${OUT:-$ROOT/docs/goal/deepseek-harness-migration/perf-compare-$AFTER_SHORT.json}"
WORKTREE="${WORKTREE:-$ROOT/.tmp/perf-compare-before}"
KEEP_WORKTREE="${KEEP_WORKTREE:-0}"
ONLY="${ONLY:-session-view,provider-log,agent-polling}"
SMOKE="${SMOKE:-0}"

# ── 同一份闭包（前后版本共用）────────────────────────────────────────────────
BUN="${OCTO_BUN_BIN:-$ROOT/.tmp/pinned-bun/bun}"
NODE="${OCTO_NODE_BIN:-$ROOT/packages/desktop/runtime/node/bin/node}"
DSH="${OCTO_DSH_BIN:-$ROOT/packages/desktop/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js}"
SDK="${OPENCODE_PLUGIN_SDK_DIR:-$ROOT/packages/desktop/resources/plugin-sdk}"
CHROME="${OCTO_CHROME_BIN:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
[[ -x "$BUN" ]] || BUN="$(command -v bun || true)"
for required in "$NODE" "$DSH" "$SDK/plugin/dist/index.js" "$SDK/seed-manifest.json"; do
  [[ -e "$required" ]] || { echo "[perf-compare] 缺少运行前置：$required" >&2; exit 2; }
done
[[ -n "$BUN" && -x "$BUN" ]] || { echo "[perf-compare] 找不到 bun（设置 OCTO_BUN_BIN）" >&2; exit 2; }
export OCTO_DSH_BIN="$DSH" OCTO_NODE_BIN="$NODE" OPENCODE_PLUGIN_SDK_DIR="$SDK" OCTO_BUN_BIN="$BUN" OCTO_CHROME_BIN="$CHROME"
DSH_VERSION="$("$NODE" -p "require('$DSH/../../package.json').version")"
NODE_VERSION="$("$NODE" -p "process.versions.node")"
BUN_VERSION="$("$BUN" --version)"
SDK_VERSION="$("$NODE" -p "require('$SDK/plugin/package.json').version")"
echo "[perf-compare] dsh=$DSH_VERSION node=$NODE_VERSION bun=$BUN_VERSION plugin-sdk=$SDK_VERSION" >&2
case "$DSH_VERSION" in
  0.4.*) ;;
  *) echo "[perf-compare] 警告：DSH 不是 0.4.x（$DSH_VERSION），前后对比要求同一份 0.4 闭包" >&2 ;;
esac

# ── 输入规模（前后版本共用）──────────────────────────────────────────────────
if [[ "$SMOKE" == "1" ]]; then
  SESSIONS="${SESSIONS:-5}"
  LONG_EVENTS="${LONG_EVENTS:-300}"
  MEDIUM_EVENTS="${MEDIUM_EVENTS:-120}"
  SPARSE_EVENTS="${SPARSE_EVENTS:-150}"
  TOOLS_PER_TURN="${TOOLS_PER_TURN:-8}"
  SPARSE_TOOLS="${SPARSE_TOOLS:-30}"
  REPEATS="${REPEATS:-3}"
  WALK_REPEATS="${WALK_REPEATS:-1}"
  FULL_READ_REPEATS="${FULL_READ_REPEATS:-1}"
  PROMPT_REPEATS="${PROMPT_REPEATS:-2}"
  NORUNTIME_REPEATS="${NORUNTIME_REPEATS:-2}"
  IDLE_SECONDS="${IDLE_SECONDS:-5}"
  WARMUP_SECONDS="${WARMUP_SECONDS:-2}"
  BODY_BYTES="${BODY_BYTES:-200000}"
  MESSAGES="${MESSAGES:-40}"
  PL_REPEATS="${PL_REPEATS:-2}"
else
  SESSIONS="${SESSIONS:-100}"
  LONG_EVENTS="${LONG_EVENTS:-20000}"
  MEDIUM_EVENTS="${MEDIUM_EVENTS:-2000}"
  SPARSE_EVENTS="${SPARSE_EVENTS:-1500}"
  TOOLS_PER_TURN="${TOOLS_PER_TURN:-20}"
  SPARSE_TOOLS="${SPARSE_TOOLS:-150}"
  REPEATS="${REPEATS:-30}"
  WALK_REPEATS="${WALK_REPEATS:-3}"
  FULL_READ_REPEATS="${FULL_READ_REPEATS:-3}"
  PROMPT_REPEATS="${PROMPT_REPEATS:-5}"
  NORUNTIME_REPEATS="${NORUNTIME_REPEATS:-5}"
  IDLE_SECONDS="${IDLE_SECONDS:-60}"
  WARMUP_SECONDS="${WARMUP_SECONDS:-5}"
  BODY_BYTES="${BODY_BYTES:-1600000}"
  MESSAGES="${MESSAGES:-400}"
  PL_REPEATS="${PL_REPEATS:-5}"
fi
SV_ARGS=(--sessions "$SESSIONS" --long-events "$LONG_EVENTS" --medium-events "$MEDIUM_EVENTS" --sparse-events "$SPARSE_EVENTS"
  --tools-per-turn "$TOOLS_PER_TURN" --sparse-tools "$SPARSE_TOOLS" --repeats "$REPEATS" --walk-repeats "$WALK_REPEATS"
  --full-read-repeats "$FULL_READ_REPEATS" --prompt-repeats "$PROMPT_REPEATS" --noruntime-repeats "$NORUNTIME_REPEATS")
PL_ARGS=(--body-bytes "$BODY_BYTES" --messages "$MESSAGES" --repeats "$PL_REPEATS")
AP_ARGS=(--idle-seconds "$IDLE_SECONDS" --warmup-seconds "$WARMUP_SECONDS")

TMP="$(mktemp -d "${TMPDIR:-/tmp}/perf-compare-XXXXXX")"
CREATED_WORKTREE=0

cleanup() {
  if [[ "$CREATED_WORKTREE" == "1" && "$KEEP_WORKTREE" != "1" ]]; then
    git -C "$ROOT" worktree remove --force "$WORKTREE" >/dev/null 2>&1 || rm -rf "$WORKTREE"
    if [[ -e "$WORKTREE" ]]; then echo "[perf-compare] 警告：worktree 未能清理：$WORKTREE" >&2; fi
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

# ── 「优化前」工作树 ─────────────────────────────────────────────────────────
if [[ -e "$WORKTREE" ]]; then
  echo "[perf-compare] worktree 路径已存在：$WORKTREE（先删除，或设置 WORKTREE）" >&2
  exit 2
fi
mkdir -p "$(dirname "$WORKTREE")"
echo "[perf-compare] git worktree add --detach $WORKTREE $BEFORE_REF" >&2
git -C "$ROOT" worktree add --detach "$WORKTREE" "$BEFORE_REF" >&2
CREATED_WORKTREE=1
BEFORE_SHA="$(git -C "$WORKTREE" rev-parse HEAD)"

# 依赖目录用符号链接指向主树：两个版本共用同一套已安装依赖。
# 工作区包（core / ui / plugin / sdk 等）在前后版本之间没有差异；被测的 opencode / app
# 源码与 DSH 插件（octo-runtime 等，按模块路径解析）都来自各自工作树。
link_modules() {
  local source="$1" target="$2" relative
  relative="${source#"$ROOT"/}"
  [[ -d "$source" && -d "$(dirname "$WORKTREE/$relative")" ]] || return 0
  ln -s "$source" "$WORKTREE/$relative"
}
link_modules "$ROOT/node_modules" "$WORKTREE"
for dir in "$ROOT"/packages/*/node_modules; do
  [[ -d "$dir" ]] || continue
  link_modules "$dir" "$WORKTREE"
done
mkdir -p "$WORKTREE/packages/opencode/script"
cp "$ROOT"/packages/opencode/script/bench-session-view.ts \
   "$ROOT"/packages/opencode/script/bench-provider-log.ts \
   "$ROOT"/packages/opencode/script/bench-agent-polling.ts \
   "$WORKTREE/packages/opencode/script/"

# ── 运行 ─────────────────────────────────────────────────────────────────────
run_tree() {
  local label="$1" tree="$2" bench out started ended code
  for bench in ${ONLY//,/ }; do
    out="$TMP/$label.$bench.json"
    started="$(date +%s)"
    set +e
    case "$bench" in
      session-view)
        (cd "$tree/packages/opencode" && "$BUN" run script/bench-session-view.ts --label "$label" --out "$out" "${SV_ARGS[@]}")
        ;;
      provider-log)
        (cd "$tree/packages/opencode" && "$BUN" run script/bench-provider-log.ts --label "$label" --out "$out" "${PL_ARGS[@]}")
        ;;
      agent-polling)
        (cd "$tree" && "$NODE" packages/opencode/script/bench-agent-polling.ts --label "$label" --out "$out" "${AP_ARGS[@]}")
        ;;
      *)
        echo "[perf-compare] 未知 bench：$bench（ONLY=$ONLY）" >&2
        exit 2
        ;;
    esac
    code=$?
    set -e
    ended="$(date +%s)"
    echo "$code" >"$TMP/$label.$bench.exit"
    echo "$((ended - started))" >"$TMP/$label.$bench.seconds"
    echo "[perf-compare] $label/$bench exit=$code $((ended - started))s" >&2
  done
}

echo "[perf-compare] === before ($BEFORE_SHA) ===" >&2
run_tree before "$WORKTREE"
echo "[perf-compare] === after ($AFTER_SHA, 当前工作树) ===" >&2
run_tree after "$ROOT"

# ── 合并 ─────────────────────────────────────────────────────────────────────
mkdir -p "$(dirname "$OUT")"
PC_TMP="$TMP" PC_OUT="$OUT" PC_ROOT="$ROOT" PC_WORKTREE="$WORKTREE" \
PC_BEFORE_REF="$BEFORE_REF" PC_BEFORE_SHA="$BEFORE_SHA" PC_AFTER_SHA="$AFTER_SHA" PC_AFTER_SHORT="$AFTER_SHORT" \
PC_ONLY="$ONLY" PC_SMOKE="$SMOKE" \
PC_DSH="$DSH" PC_DSH_VERSION="$DSH_VERSION" PC_NODE="$NODE" PC_NODE_VERSION="$NODE_VERSION" \
PC_BUN="$BUN" PC_BUN_VERSION="$BUN_VERSION" PC_SDK="$SDK" PC_SDK_VERSION="$SDK_VERSION" PC_CHROME="$CHROME" \
PC_SESSIONS="$SESSIONS" PC_LONG_EVENTS="$LONG_EVENTS" PC_MEDIUM_EVENTS="$MEDIUM_EVENTS" PC_SPARSE_EVENTS="$SPARSE_EVENTS" \
PC_TOOLS_PER_TURN="$TOOLS_PER_TURN" PC_SPARSE_TOOLS="$SPARSE_TOOLS" PC_REPEATS="$REPEATS" PC_WALK_REPEATS="$WALK_REPEATS" \
PC_FULL_READ_REPEATS="$FULL_READ_REPEATS" PC_PROMPT_REPEATS="$PROMPT_REPEATS" PC_NORUNTIME_REPEATS="$NORUNTIME_REPEATS" \
PC_IDLE_SECONDS="$IDLE_SECONDS" PC_WARMUP_SECONDS="$WARMUP_SECONDS" PC_BODY_BYTES="$BODY_BYTES" PC_MESSAGES="$MESSAGES" \
PC_PL_REPEATS="$PL_REPEATS" \
PC_AFTER_STATUS="$(git -C "$ROOT" status --porcelain=v1)" \
PC_BEFORE_STATUS="$(git -C "$WORKTREE" status --porcelain=v1)" \
"$NODE" - <<'EOF'
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")

const tmp = process.env.PC_TMP
const benches = process.env.PC_ONLY.split(",").filter(Boolean)
const read = (file) => {
  try {
    return fs.readFileSync(file, "utf8").trim()
  } catch {
    return ""
  }
}
const runs = {}
const failures = []
for (const label of ["before", "after"]) {
  runs[label] = {}
  for (const bench of benches) {
    const exitCode = Number(read(path.join(tmp, `${label}.${bench}.exit`)) || -1)
    const seconds = Number(read(path.join(tmp, `${label}.${bench}.seconds`)) || 0)
    let json
    try {
      json = JSON.parse(read(path.join(tmp, `${label}.${bench}.json`)))
    } catch {
      json = undefined
    }
    runs[label][bench] = { exitCode, seconds, ...(json === undefined ? {} : { json }) }
    if (exitCode !== 0 || json === undefined) failures.push(`${label}/${bench} exit=${exitCode}`)
    const checks = json?.correctness?.checks
    if (Array.isArray(checks) && checks.some((entry) => entry.ok !== true)) {
      failures.push(`${label}/${bench} correctness: ${checks.filter((entry) => entry.ok !== true).map((entry) => entry.name).join("; ")}`)
    }
  }
}

const pick = (value, route) => route.split(".").reduce((current, key) => (current == null ? undefined : current[key]), value)
const pair = (metric, bench, route, unit) => {
  const before = pick(runs.before[bench]?.json, route)
  const after = pick(runs.after[bench]?.json, route)
  if (before === undefined || after === undefined) return { metric, bench, unit, before: before ?? null, after: after ?? null }
  if (typeof before === "object" && before !== null) {
    const b = before.medianMs ?? before.median
    const a = after.medianMs ?? after.median
    return {
      metric,
      bench,
      unit,
      before: { median: b, p95: before.p95Ms ?? before.p95 },
      after: { median: a, p95: after.p95Ms ?? after.p95 },
      delta: typeof a === "number" && typeof b === "number" ? Math.round((a - b) * 1000) / 1000 : null,
      ratio: typeof a === "number" && typeof b === "number" && b !== 0 ? Math.round((a / b) * 1000) / 1000 : null,
    }
  }
  return {
    metric,
    bench,
    unit,
    before,
    after,
    delta: Math.round((after - before) * 1000) / 1000,
    ratio: before !== 0 ? Math.round((after / before) * 1000) / 1000 : null,
  }
}
const deltas = [
  pair("sessionInfoWarm", "session-view", "metrics.sessionInfoWarm", "ms"),
  pair("sessionInfoCold", "session-view", "metrics.sessionInfoCold", "ms"),
  pair("sessionInfoStale", "session-view", "metrics.sessionInfoStale", "ms"),
  pair("sessionInfoNoLiveRuntime", "session-view", "metrics.sessionInfoNoLiveRuntime", "ms"),
  pair("longFirstPage", "session-view", "metrics.longFirstPage", "ms"),
  pair("tailMessage", "session-view", "metrics.tailMessage", "ms"),
  pair("earliestCursorWalkMedium.total", "session-view", "metrics.earliestCursorWalk.medium.total", "ms"),
  pair("earliestCursorWalkLong.total", "session-view", "metrics.earliestCursorWalk.long.total", "ms"),
  pair("sessionSwitch.leg", "session-view", "metrics.sessionSwitch.leg", "ms"),
  pair("sessionSwitch.round", "session-view", "metrics.sessionSwitch.round", "ms"),
  pair("longFullRead", "session-view", "metrics.longFullRead", "ms"),
  pair("promptWithCoexistingSessions", "session-view", "metrics.promptWithCoexistingSessions", "ms"),
  pair("fetchDebugBytes(OPENCODE_FETCH_DEBUG=1)", "provider-log", "cases.fetchDebugOn.summary.fetchDebugBytes", "bytes"),
  pair("fetchDebugBytes(env unset)", "provider-log", "cases.fetchDebugOff.summary.fetchDebugBytes", "bytes"),
  pair("idleAgentInstancesRequests", "agent-polling", "idleWindow.agentInstancesRequests", "count"),
  pair("idleAgentInstancesPerMinute", "agent-polling", "idleWindow.agentInstancesPerMinute", "count/min"),
  pair("idleAllApiRequests", "agent-polling", "idleWindow.allApiRequests", "count"),
].filter((entry) => entry.before !== null || entry.after !== null)

const result = {
  schema: "octo-perf-bench/compare/v1",
  generatedAt: new Date().toISOString(),
  smoke: process.env.PC_SMOKE === "1",
  benches,
  before: {
    label: "before",
    ref: process.env.PC_BEFORE_REF,
    head: process.env.PC_BEFORE_SHA,
    tree: process.env.PC_WORKTREE,
    dirty: process.env.PC_BEFORE_STATUS.length > 0,
    dirtyNote: "worktree 里只多了复制进来的 bench 脚本与 node_modules 符号链接",
  },
  after: {
    label: "after",
    ref: "HEAD",
    head: process.env.PC_AFTER_SHA,
    short: process.env.PC_AFTER_SHORT,
    tree: process.env.PC_ROOT,
    dirty: process.env.PC_AFTER_STATUS.length > 0,
    dirtyFiles: process.env.PC_AFTER_STATUS.split("\n").filter(Boolean),
  },
  closure: {
    dsh: process.env.PC_DSH,
    dshVersion: process.env.PC_DSH_VERSION,
    node: process.env.PC_NODE,
    nodeVersion: process.env.PC_NODE_VERSION,
    bun: process.env.PC_BUN,
    bunVersion: process.env.PC_BUN_VERSION,
    pluginSdk: process.env.PC_SDK,
    pluginSdkVersion: process.env.PC_SDK_VERSION,
    chrome: process.env.PC_CHROME,
    note: "前后版本共用以上同一份闭包；worktree 的 node_modules 是主树目录的符号链接。",
  },
  environment: {
    platform: `${process.platform}-${process.arch}`,
    os: `${os.type()} ${os.release()}`,
    cpu: os.cpus()[0]?.model ?? "unknown",
    cpus: os.cpus().length,
  },
  input: {
    "session-view": {
      sessions: Number(process.env.PC_SESSIONS),
      longEvents: Number(process.env.PC_LONG_EVENTS),
      mediumEvents: Number(process.env.PC_MEDIUM_EVENTS),
      sparseEvents: Number(process.env.PC_SPARSE_EVENTS),
      toolsPerTurn: Number(process.env.PC_TOOLS_PER_TURN),
      sparseToolsPerTurn: Number(process.env.PC_SPARSE_TOOLS),
      repeats: Number(process.env.PC_REPEATS),
      walkRepeats: Number(process.env.PC_WALK_REPEATS),
      fullReadRepeats: Number(process.env.PC_FULL_READ_REPEATS),
      promptRepeats: Number(process.env.PC_PROMPT_REPEATS),
      noRuntimeRepeats: Number(process.env.PC_NORUNTIME_REPEATS),
    },
    "provider-log": {
      bodyBytes: Number(process.env.PC_BODY_BYTES),
      messages: Number(process.env.PC_MESSAGES),
      repeats: Number(process.env.PC_PL_REPEATS),
    },
    "agent-polling": {
      idleSeconds: Number(process.env.PC_IDLE_SECONDS),
      warmupSeconds: Number(process.env.PC_WARMUP_SECONDS),
    },
  },
  deltas,
  failures,
  runs,
  notes: [
    "ratio = after / before（<1 表示优化后更小/更快）；ms 类指标取中位数。",
    "每个 bench 的 method / 样本 / 正确性核对在 runs.<label>.<bench>.json 里。",
    "957e3fa24 早于 DSH 0.4.0-rc.2 升级提交 94d2cfb36：它的 profile 仍写 0.3 的 compactionRetries，octo-runtime 等插件也没有 0.4 隔离层适配。",
  ],
}
fs.writeFileSync(process.env.PC_OUT, JSON.stringify(result, null, 2) + "\n")
console.error(`[perf-compare] wrote ${process.env.PC_OUT}`)
for (const entry of deltas) {
  const show = (value) => (value !== null && typeof value === "object" ? value.median : value)
  console.error(`[perf-compare] ${entry.metric}: before=${show(entry.before)} after=${show(entry.after)} ratio=${entry.ratio ?? "n/a"} (${entry.unit})`)
}
if (failures.length > 0) {
  console.error(`[perf-compare] FAILURES: ${failures.join(" | ")}`)
  process.exit(1)
}
EOF
