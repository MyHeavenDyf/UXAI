#!/usr/bin/env bun
/**
 * Phase 9 benchmark against a real model provider (TTFT / turn latency / tool latency).
 *
 * The benchmark needs provider credentials, which this repository never stores.
 * Provide them through the environment:
 *
 *   OCTO_BENCH_BASE_URL   OpenAI-compatible base URL (e.g. https://api.example.com/v1)
 *   OCTO_BENCH_API_KEY    API key (written only into a temporary workspace config)
 *   OCTO_BENCH_MODEL      model id to route to
 *   OCTO_BENCH_PROVIDER_ID optional provider id in the generated config (default octo-bench)
 *   OCTO_BENCH_RUNS       optional number of turns (default 5)
 *   OCTO_BENCH_PROMPT     optional prompt text (text scenario)
 *   OCTO_BENCH_SCENARIO   optional scenario: text | tool | multi-turn (default text)
 *
 * Run (from packages/opencode):
 *   OCTO_DSH_BIN=<dsh>/lib/bin.js bunx --bun bun@1.3.13 run script/benchmark-provider.ts
 *
 * Isolation: fresh `dshHome`, workspace and database under the system temp
 * directory; the API key is never printed, the workspace that holds it is
 * created with mode 0700 and every temporary directory is removed on exit.
 * The process exits non-zero when the benchmark fails.
 */
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const BASE_URL = process.env.OCTO_BENCH_BASE_URL
const API_KEY = process.env.OCTO_BENCH_API_KEY
const MODEL = process.env.OCTO_BENCH_MODEL
if (!DSH_BIN) throw new Error("OCTO_DSH_BIN must be set")
if (!BASE_URL || !API_KEY || !MODEL) {
  throw new Error("OCTO_BENCH_BASE_URL, OCTO_BENCH_API_KEY and OCTO_BENCH_MODEL must be set")
}

const PROVIDER_ID = process.env.OCTO_BENCH_PROVIDER_ID ?? "octo-bench"
const RUNS = Number(process.env.OCTO_BENCH_RUNS ?? "5")
const SCENARIO = (process.env.OCTO_BENCH_SCENARIO ?? "text") as "text" | "tool" | "multi-turn"
const PROMPT =
  process.env.OCTO_BENCH_PROMPT ??
  (SCENARIO === "tool"
    ? "Call the get_session_identity tool exactly once, then report what it returned."
    : "Reply with the single word: ready")
const PROFILE = "octo-bench"

const isolated = await mkdtemp(path.join(os.tmpdir(), "octo-bench-env-"))
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

const root = await mkdtemp(path.join(os.tmpdir(), "octo-bench-"))
const dshHome = path.join(root, "dsh-home")
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
// The workspace config holds the API key: keep it owner-only.
await chmod(root, 0o700)
await chmod(workspace, 0o700)
await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    provider: {
      [PROVIDER_ID]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Octo Benchmark",
        options: { baseURL: BASE_URL, apiKey: API_KEY },
        models: { [MODEL]: { name: MODEL } },
      },
    },
  }),
)

const profileDir = path.join(dshHome, "profiles", PROFILE)
await mkdir(path.join(profileDir, "node_modules", "@octo-agent-ai"), { recursive: true })
await writeFile(
  path.join(profileDir, "package.json"),
  JSON.stringify({
    name: `dsh-profile-${PROFILE}`,
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
  }),
)
await writeFile(path.join(profileDir, "cordis.yml"), "[]\n")
await writeFile(
  path.join(profileDir, "cordis.patch.yml"),
  [
    "- insert:",
    "    - id: session-controller",
    "      name: '@deepseek-ai/dsh-api-session-controller'",
    "",
    "    - id: workspace-controller",
    "      name: '@deepseek-ai/dsh-api-workspace-controller'",
    "",
    "    - id: octo-runtime",
    "      name: '@octo-agent-ai/dsh-runtime-plugin'",
    "",
    "    - id: octo-model-bridge",
    "      name: '@octo-agent-ai/dsh-model-bridge-plugin'",
    "",
    "    - id: octo-tool-bridge",
    "      name: '@octo-agent-ai/dsh-tool-bridge-plugin'",
    "",
  ].join("\n"),
)
const repoRoot = path.resolve(import.meta.dir, "..", "..", "..")
for (const [name, dir] of [
  ["dsh-runtime-plugin", "octo-runtime"],
  ["dsh-model-bridge-plugin", "octo-model-bridge"],
  ["dsh-tool-bridge-plugin", "octo-tool-bridge"],
] as const) {
  await symlink(path.join(repoRoot, "packages", dir), path.join(profileDir, "node_modules", "@octo-agent-ai", name))
}

const { startModelBridge } = await import("../src/runtime/model-bridge")
const { startToolBridge } = await import("../src/runtime/tool-bridge")
const { AgentRuntime } = await import("../src/runtime")
const { readTokenUsage } = await import("../src/runtime/read-model")

const bridge = await startModelBridge({ directory: workspace, token: "bench-token" })
const tools = await startToolBridge({ directory: workspace, token: "bench-token", provider: PROVIDER_ID, model: MODEL })
const runtime = await AgentRuntime.start({
  dshBin: DSH_BIN,
  nodeBin: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
  profile: PROFILE,
  dshHome,
  cwd: workspace,
  provider: PROVIDER_ID,
  model: MODEL,
  env: {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    OCTO_MODEL_BRIDGE_URL: bridge.url,
    OCTO_MODEL_BRIDGE_TOKEN: "bench-token",
    OCTO_MODEL_BRIDGE_PROVIDERS: PROVIDER_ID,
    OCTO_TOOL_BRIDGE_URL: tools.url,
    OCTO_TOOL_BRIDGE_TOKEN: "bench-token",
  },
})

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!
}

const stats = (values: number[]) =>
  values.length === 0
    ? null
    : {
        samples: values.length,
        p50: percentile(values, 50),
        p95: percentile(values, 95),
        mean: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length),
        min: Math.min(...values),
        max: Math.max(...values),
      }

const ttft: number[] = []
const turnMs: number[] = []
const toolMs: number[] = []
const sessionIds: string[] = []
let failed: unknown

try {
  for (let run = 0; run < RUNS; run++) {
    const sessionId = `ses_bench_${SCENARIO}_${run}_${Date.now().toString(36)}`
    sessionIds.push(sessionId)
    let firstDelta: number | undefined
    const toolStarted = new Map<string, number>()
    const unsubscribe = runtime.subscribe(sessionId, (event) => {
      if (event.type === "part.delta" && firstDelta === undefined) firstDelta = Date.now()
      if (event.type === "tool.called") toolStarted.set(event.callId, Date.now())
      if (event.type === "tool.result") {
        const started = toolStarted.get(event.callId)
        if (started !== undefined) toolMs.push(Date.now() - started)
      }
    })
    const began = Date.now()
    const turns = SCENARIO === "multi-turn" ? 3 : 1
    for (let turn = 0; turn < turns; turn++) {
      await runtime.submit(sessionId, [{ type: "text", text: turns === 1 ? PROMPT : `${PROMPT} (turn ${turn + 1})` }])
      await runtime.wait(sessionId)
    }
    turnMs.push(Date.now() - began)
    if (firstDelta !== undefined) ttft.push(firstDelta - began)
    unsubscribe()
  }

  // Token usage is read per **actual** session id (review §2.3.1).
  const usages = await Promise.all(sessionIds.map((id) => readTokenUsage(runtime.control, id).catch(() => undefined)))
  const usage = { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  for (const item of usages) {
    if (item === undefined) continue
    usage.uncachedInputTokens += item.uncachedInputTokens
    usage.outputTokens += item.outputTokens
    usage.cacheReadTokens += item.cacheReadTokens
    usage.cacheWriteTokens += item.cacheWriteTokens
  }

  console.log(
    "BENCHMARK",
    JSON.stringify({
      provider: PROVIDER_ID,
      model: MODEL,
      scenario: SCENARIO,
      runs: RUNS,
      sessions: sessionIds.length,
      hardware: {
        platform: `${os.platform()} ${os.arch()}`,
        cpu: os.cpus()[0]?.model ?? "unknown",
        cores: os.cpus().length,
        totalMemGb: Math.round(os.totalmem() / 1024 ** 3),
      },
      params: { prompt: PROMPT, turnsPerRun: SCENARIO === "multi-turn" ? 3 : 1 },
      ttftMs: stats(ttft),
      turnMs: stats(turnMs),
      toolMs: toolMs.length > 0 ? { calls: toolMs.length, ...stats(toolMs)! } : null,
      usage,
      finishedAt: new Date().toISOString(),
    }),
  )
} catch (error) {
  failed = error
  console.error("BENCHMARK_FAILED", error instanceof Error ? error.message : String(error))
} finally {
  await runtime.dispose().catch(() => {})
  await tools.close().catch(() => {})
  await bridge.close().catch(() => {})
  // Remove every temporary directory, including the one holding the API key.
  await rm(root, { recursive: true, force: true }).catch(() => {})
  await rm(isolated, { recursive: true, force: true }).catch(() => {})
}

// A failed benchmark must not look successful.
process.exit(failed === undefined ? 0 : 1)
