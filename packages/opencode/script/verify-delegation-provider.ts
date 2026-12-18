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
 *
 * Self-test (no DSH, no credentials, no network): proves that every verdict
 * check can actually fail. It never prints the `DELEGATION` evidence line.
 *   bun run script/verify-delegation-provider.ts --self-test
 *   bun run script/verify-delegation-provider.ts --self-test --inject-failure=no-subagent-call
 * `--inject-failure` always exits non-zero: it is the red proof that an
 * injected failure is reported as a failure.
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export type DelegationRecord = {
  provider: string
  model: string
  preset: string
  subagentCalls: number
  childSession: { sessionId?: unknown; parentSessionId?: unknown } | null
  presets: string[]
  brokenPresets: string[]
  drift: { missing: string[]; stale: string[] } | null
}

export type DelegationFailureKind =
  | "no-subagent-call"
  | "no-child-session"
  | "empty-roster"
  | "preset-not-in-roster"
  | "broken-preset"
  | "drift-unavailable"
  | "preset-drift"

export const DELEGATION_FAILURE_KINDS: DelegationFailureKind[] = [
  "no-subagent-call",
  "no-child-session",
  "empty-roster",
  "preset-not-in-roster",
  "broken-preset",
  "drift-unavailable",
  "preset-drift",
]

/**
 * Every claim printed in the `DELEGATION` record has to hold; a run that
 * delegated nothing, created no child, or runs on a broken / drifting roster
 * must fail (ninth review P0-09). A check that cannot fail is not a check, so
 * `delegationFailures` is a pure function that the self-test drives with
 * injected failures.
 */
export function delegationFailures(record: DelegationRecord): string[] {
  return [
    ...(record.subagentCalls > 0 ? [] : ["the model never called the subagent tool"]),
    ...(typeof record.childSession?.sessionId === "string" && record.childSession.sessionId.length > 0
      ? []
      : ["no child session was created under the parent"]),
    ...(record.presets.length > 0 ? [] : ["the agent preset roster is empty"]),
    ...(record.presets.includes(record.preset) ? [] : [`the requested preset "${record.preset}" is not in the roster`]),
    ...(record.brokenPresets.length === 0 ? [] : [`broken presets: ${record.brokenPresets.join(", ")}`]),
    ...(record.drift === null ? ["preset drift could not be computed"] : []),
    ...(record.drift && (record.drift.missing.length > 0 || record.drift.stale.length > 0)
      ? [`preset drift: missing=${record.drift.missing.join(",")} stale=${record.drift.stale.join(",")}`]
      : []),
  ]
}

/** Apply one failure condition to an otherwise healthy record (self-test only). */
export function injectDelegationFailure(record: DelegationRecord, kind: DelegationFailureKind): DelegationRecord {
  switch (kind) {
    case "no-subagent-call":
      return { ...record, subagentCalls: 0 }
    case "no-child-session":
      return { ...record, childSession: null }
    case "empty-roster":
      return { ...record, presets: [] }
    case "preset-not-in-roster":
      return { ...record, presets: record.presets.filter((id) => id !== record.preset) }
    case "broken-preset":
      return { ...record, brokenPresets: [...record.brokenPresets, "octo_make"] }
    case "drift-unavailable":
      return { ...record, drift: null }
    case "preset-drift":
      return { ...record, drift: { missing: ["octo_plan"], stale: [] } }
  }
}

const HEALTHY_RECORD: DelegationRecord = {
  provider: "octo-bench",
  model: "self-test-model",
  preset: "octo_make",
  subagentCalls: 1,
  childSession: { sessionId: "ses_child", parentSessionId: "ses_parent" },
  presets: ["octo_make", "octo_plan"],
  brokenPresets: [],
  drift: { missing: [], stale: [] },
}

/**
 * Exit code of `--self-test`. Without `--inject-failure` it exits 0 only when
 * the healthy record passes **and** every injected failure is detected; a
 * vacuous check is a failure of this script, not a pass. With
 * `--inject-failure=<kind>` it judges that single injected record and exits
 * non-zero, which is the red proof that the verdict is not always green.
 */
export function selfTest(inject?: string): number {
  if (inject !== undefined) {
    if (!DELEGATION_FAILURE_KINDS.includes(inject as DelegationFailureKind)) {
      console.error(`DELEGATION SELF-TEST FAILED: unknown failure kind "${inject}"`)
      return 1
    }
    const record = injectDelegationFailure(HEALTHY_RECORD, inject as DelegationFailureKind)
    const failures = delegationFailures(record)
    console.log("DELEGATION SELF-TEST " + JSON.stringify({ injected: inject, record, failures }))
    if (failures.length === 0) {
      console.error(`DELEGATION SELF-TEST FAILED: the injected failure "${inject}" was not detected`)
      return 1
    }
    for (const failure of failures) console.error("DELEGATION FAILED:", failure)
    return 1
  }

  const undetected = DELEGATION_FAILURE_KINDS.filter(
    (kind) => delegationFailures(injectDelegationFailure(HEALTHY_RECORD, kind)).length === 0,
  )
  const healthyFailures = delegationFailures(HEALTHY_RECORD)
  console.log(
    "DELEGATION SELF-TEST " +
      JSON.stringify({ kinds: DELEGATION_FAILURE_KINDS, undetected, healthyFailures, ok: undetected.length === 0 && healthyFailures.length === 0 }),
  )
  if (healthyFailures.length > 0) {
    console.error("DELEGATION SELF-TEST FAILED: the healthy record does not pass")
    return 1
  }
  if (undetected.length > 0) {
    console.error(`DELEGATION SELF-TEST FAILED: these checks can never fail: ${undetected.join(", ")}`)
    return 1
  }
  return 0
}

async function main(): Promise<number> {
  const DSH_BIN = process.env.OCTO_DSH_BIN
  const BASE_URL = process.env.OCTO_BENCH_BASE_URL
  const API_KEY = process.env.OCTO_BENCH_API_KEY
  const MODEL = process.env.OCTO_BENCH_MODEL
  if (!DSH_BIN) throw new Error("OCTO_DSH_BIN must be set")
  if (!BASE_URL || !API_KEY || !MODEL) throw new Error("OCTO_BENCH_BASE_URL / OCTO_BENCH_API_KEY / OCTO_BENCH_MODEL must be set")

  const PROVIDER_ID = process.env.OCTO_BENCH_PROVIDER_ID ?? "octo-bench"
  const PRESET = process.env.OCTO_DELEGATE_PRESET ?? "octo_make"
  const TURN_TIMEOUT_MS = Number(process.env.OCTO_VERIFY_DELEGATION_TIMEOUT_MS ?? 180_000)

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

    // A hung turn must not look like evidence: without this the script could
    // wait forever and never reach a verdict.
    const turn = (async () => {
      await runtime.submit(sessionId, [
        {
          type: "text",
          text: `Use the subagent tool exactly once with agent_preset "${PRESET}", description "delegation check" and prompt "Reply with the single word: ready". Then report the child's answer.`,
        },
      ])
      await runtime.wait(sessionId)
    })()
    await Promise.race([
      turn,
      new Promise((_resolve, reject) =>
        setTimeout(() => reject(new Error(`the delegation turn did not finish within ${TURN_TIMEOUT_MS}ms`)), TURN_TIMEOUT_MS),
      ),
    ])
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
    const record: DelegationRecord = {
      provider: PROVIDER_ID,
      model: MODEL,
      preset: PRESET,
      subagentCalls: delegated.length,
      childSession: child ? { sessionId: child.sessionId, parentSessionId: child.parentSessionId } : null,
      presets: presets.presets.map((preset) => preset.id),
      brokenPresets: presets.presets.filter((preset) => preset.broken !== undefined).map((preset) => preset.id),
      drift: drift ? { missing: drift.missing, stale: drift.stale } : null,
    }
    console.log("DELEGATION", JSON.stringify({ ...record, drift: drift }))
    const failures = delegationFailures(record)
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
  }
  return exitCode
}

if (import.meta.main) {
  const argv = Bun.argv.slice(2)
  if (argv.includes("--self-test")) {
    const inject = argv.find((arg) => arg.startsWith("--inject-failure="))?.slice("--inject-failure=".length)
    process.exit(selfTest(inject))
  }
  // An unhandled failure (missing env, runtime start, cleanup) must exit
  // non-zero: the evidence is only valid when the process reports failure.
  process.exit(await main().catch((error) => {
    console.error("DELEGATION FAILED:", error instanceof Error ? error.message : String(error))
    return 1
  }))
}
