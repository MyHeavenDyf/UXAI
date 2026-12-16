#!/usr/bin/env bun
/**
 * Phase 7.14 / R-44: end-to-end delegation against a **real** model provider.
 *
 * The model is asked to delegate through DSH's `subagent` tool with an
 * OctoAgent agent preset; the script then asserts that a child session was
 * created under the parent and that the preset roster is healthy.
 *
 * Credentials come from the environment only (never stored or printed):
 *   OCTO_BENCH_BASE_URL / OCTO_BENCH_API_KEY / OCTO_BENCH_MODEL
 *
 * Run (from packages/opencode):
 *   OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_BENCH_BASE_URL=… OCTO_BENCH_API_KEY=… OCTO_BENCH_MODEL=… \
 *     bunx --bun bun@1.3.13 run script/verify-delegation-provider.ts
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const BASE_URL = process.env.OCTO_BENCH_BASE_URL
const API_KEY = process.env.OCTO_BENCH_API_KEY
const MODEL = process.env.OCTO_BENCH_MODEL
if (!DSH_BIN) throw new Error("OCTO_DSH_BIN must be set")
if (!BASE_URL || !API_KEY || !MODEL) throw new Error("OCTO_BENCH_BASE_URL / OCTO_BENCH_API_KEY / OCTO_BENCH_MODEL must be set")

const PROVIDER_ID = process.env.OCTO_BENCH_PROVIDER_ID ?? "octo-bench"
const PRESET = process.env.OCTO_DELEGATE_PRESET ?? "octo_make"

const isolated = await mkdtemp(path.join(os.tmpdir(), "octo-delegate-env-"))
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

const root = await mkdtemp(path.join(os.tmpdir(), "octo-delegate-"))
const dshHome = path.join(root, "dsh-home")
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    provider: {
      [PROVIDER_ID]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Octo Delegation",
        options: { baseURL: BASE_URL, apiKey: API_KEY },
        models: { [MODEL]: { name: MODEL } },
      },
    },
  }),
)

const repoRoot = path.resolve(import.meta.dir, "..", "..", "..")
const { ensureProfile } = await import("../src/runtime/profile")
const { listRuntimeAgents, startAgentBridge } = await import("../src/runtime/agent-bridge")
const { startModelBridge } = await import("../src/runtime/model-bridge")
const { startToolBridge } = await import("../src/runtime/tool-bridge")
const { AgentRuntime } = await import("../src/runtime")

const delegable = (await listRuntimeAgents(workspace)).filter((agent) => !agent.hidden && agent.prompt)
await ensureProfile({
  dshHome,
  profile: "octo-delegate",
  plugins: [
    { name: "@octo-agent-ai/dsh-runtime-plugin", path: path.join(repoRoot, "packages", "octo-runtime") },
    { name: "@octo-agent-ai/dsh-model-bridge-plugin", path: path.join(repoRoot, "packages", "octo-model-bridge") },
    { name: "@octo-agent-ai/dsh-tool-bridge-plugin", path: path.join(repoRoot, "packages", "octo-tool-bridge") },
    { name: "@octo-agent-ai/dsh-agent-presets-plugin", path: path.join(repoRoot, "packages", "octo-agent-presets") },
    { name: "@octo-agent-ai/dsh-agent-persona-plugin", path: path.join(repoRoot, "packages", "octo-agent-persona"), mountOnly: true },
  ],
  ...(delegable.length === 0 ? {} : { agentPresets: { default: delegable[0]!.name, allowed: delegable.map((agent) => agent.name) } }),
})

const token = "delegate-token"
const modelBridge = await startModelBridge({ directory: workspace, token })
const toolBridge = await startToolBridge({ directory: workspace, token, provider: PROVIDER_ID, model: MODEL })
const agentBridge = await startAgentBridge({ directory: workspace, token })
const runtime = await AgentRuntime.start({
  dshBin: DSH_BIN,
  nodeBin: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
  profile: "octo-delegate",
  dshHome,
  cwd: workspace,
  provider: PROVIDER_ID,
  model: MODEL,
  env: {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    OCTO_MODEL_BRIDGE_URL: modelBridge.url,
    OCTO_MODEL_BRIDGE_TOKEN: token,
    OCTO_MODEL_BRIDGE_PROVIDERS: PROVIDER_ID,
    OCTO_TOOL_BRIDGE_URL: toolBridge.url,
    OCTO_TOOL_BRIDGE_TOKEN: token,
    OCTO_AGENT_BRIDGE_URL: agentBridge.url,
    OCTO_AGENT_BRIDGE_TOKEN: token,
    ...(delegable.length === 0 ? {} : { OCTO_AGENT_PRESET_ALLOWLIST: delegable.map((agent) => agent.name).join(",") }),
  },
})

let exitCode = 0
try {
  const sessionId = `ses_delegate_${Date.now().toString(36)}`
  const delegated: string[] = []
  const unsubscribe = runtime.subscribe(sessionId, (event) => {
    if (event.type === "tool.called" && event.name === "subagent") delegated.push(event.callId)
  })

  await runtime.submit(sessionId, [
    {
      type: "text",
      text: `Use the subagent tool exactly once with agent_preset "${PRESET}", description "delegation check" and prompt "Reply with the single word: ready". Then report the child's answer.`,
    },
  ])
  await runtime.wait(sessionId)
  unsubscribe()

  // The child may still be running; give the tree a moment to settle.
  let child: Record<string, unknown> | undefined
  for (let attempt = 0; attempt < 40 && !child; attempt++) {
    const list = await runtime.control.listSessions()
    child = (list.items as Array<Record<string, unknown>>).find((item) => item.parentSessionId === sessionId)
    if (!child) await new Promise((resolve) => setTimeout(resolve, 500))
  }

  const presets = await runtime.control.agentPresets()
  const drift = await runtime.control.agentPresetDrift()
  const brokenPresets = presets.presets.filter((preset) => preset.broken !== undefined)
  console.log(
    "DELEGATION",
    JSON.stringify({
      provider: PROVIDER_ID,
      model: MODEL,
      preset: PRESET,
      subagentCalls: delegated.length,
      childSession: child ? { sessionId: child.sessionId, parentSessionId: child.parentSessionId } : null,
      presets: presets.presets.map((preset) => preset.id),
      brokenPresets,
      drift,
    }),
  )
  // The printed record is evidence only when every claim in it holds; a run
  // that delegated nothing or runs on a broken roster must fail (ninth review
  // P0-09).
  const failures = [
    ...(delegated.length === 0 ? ["the model never called the subagent tool"] : []),
    ...(child ? [] : ["no child session was created under the parent"]),
    ...(brokenPresets.length === 0 ? [] : [`broken presets: ${brokenPresets.map((preset) => preset.id).join(", ")}`]),
    ...(drift && (drift.missing.length > 0 || drift.stale.length > 0)
      ? [`preset drift: missing=${drift.missing.join(",")} stale=${drift.stale.join(",")}`]
      : []),
  ]
  exitCode = failures.length === 0 ? 0 : 1
  for (const failure of failures) console.error("DELEGATION FAILED:", failure)
} catch (error) {
  // The exit code must reflect the failure; `finally` below only cleans up.
  exitCode = 1
  console.error("DELEGATION FAILED:", error instanceof Error ? error.message : String(error))
} finally {
  await runtime.dispose()
  await agentBridge.close()
  await toolBridge.close()
  await modelBridge.close()
  process.exit(exitCode)
}
