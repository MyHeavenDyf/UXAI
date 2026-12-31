#!/usr/bin/env bun
/**
 * M10-A-9 / R-101: tool-level side-effect replay evidence.
 *
 * A real DSH child, the real `octo-tool-bridge` plugin, the real loopback tool
 * bridge and a real workspace tool whose only job is to call a **countable
 * external service** (`OCTO_EVIDENCE_EFFECT_URL`, an HTTP stub that appends
 * every execution to a durable ledger).
 *
 * The sequence:
 *
 * 1. a turn makes the model call the side-effect tool;
 * 2. the tool records the external effect and then SIGKILLs the **DSH child**
 *    (`OCTO_EVIDENCE_KILL=dsh-after-effect`), i.e. the effect happened and the
 *    tool result never reached a durable `tool/result`;
 * 3. a new DSH child is started on the same home, the session is resumed and a
 *    follow-up prompt is submitted — DSH repairs the interrupted turn with
 *    synthetic closers (`dsh-session/repair`), and the model decides what to do
 *    with the "outcome is unknown" result;
 * 4. the external ledger is read again: one execution means no replay, two mean
 *    the side effect happened twice.
 *
 * `--mode=abstain` keeps the model from calling the tool again (pure DSH
 * behaviour: does DSH replay a tool call on its own?); `--mode=retry` makes the
 * model call it again, which is what a model is told to decide for itself.
 *
 * Run (see `test/runtime/m10-tool-side-effect.test.ts`):
 *   OPENCODE_DB=<file> … bun run script/verify-tool-side-effect.ts --phase=run --mode=abstain
 */
import { existsSync } from "node:fs"
import { writeFileSync, writeSync } from "node:fs"
import path from "node:path"
import { AgentRuntime } from "../src/runtime/adapter"
import { Approvals } from "../src/runtime/approval"
import { collectRuntimeEvents } from "../src/runtime/event-log"
import { startModelBridge } from "../src/runtime/model-bridge"
import { ensureProfile } from "../src/runtime/profile"
import { RuntimeSessionMap } from "../src/runtime/session-map"
import { startToolBridge } from "../src/runtime/tool-bridge"

const args = process.argv.slice(2)
const arg = (name: string) => args.find((entry) => entry.startsWith(`--${name}=`))?.slice(name.length + 3)
const phase = arg("phase") ?? "run"
const mode = arg("mode") ?? "abstain"
const sessionID = arg("session") ?? "ses_evidence"
const TOOL = "evidence_charge"

const workspace = process.env.OCTO_FAULT_WORKSPACE
if (!workspace) throw new Error("OCTO_FAULT_WORKSPACE is required")
const dshBin = process.env.OPENCODE_RUNTIME_DSH_BIN
const dshHome = process.env.OPENCODE_RUNTIME_DSH_HOME
const profile = process.env.OPENCODE_RUNTIME_PROFILE ?? "octo"
const nodeBin = process.env.OPENCODE_RUNTIME_NODE_BIN ?? process.env.OCTO_NODE_BIN ?? "node"
const route = {
  provider: process.env.OPENCODE_RUNTIME_PROVIDER ?? "",
  model: process.env.OPENCODE_RUNTIME_MODEL ?? "",
}
const effectUrl = process.env.OCTO_EVIDENCE_EFFECT_URL
const pidFile = process.env.OCTO_EVIDENCE_PID_FILE
if (!dshBin || !dshHome) throw new Error("OPENCODE_RUNTIME_DSH_BIN / OPENCODE_RUNTIME_DSH_HOME are required")
if (!route.provider || !route.model) throw new Error("OPENCODE_RUNTIME_PROVIDER / OPENCODE_RUNTIME_MODEL are required")
if (!effectUrl || !pidFile) throw new Error("OCTO_EVIDENCE_EFFECT_URL / OCTO_EVIDENCE_PID_FILE are required")

const say = (tag: string, payload: unknown) => writeSync(1, `${tag} ${JSON.stringify(payload)}\n`)

/** The directory that holds `octo-runtime`, `octo-tool-bridge`, … (same walk as `service.ts`). */
function pluginRoot() {
  let dir = path.dirname(new URL(import.meta.url).pathname)
  for (let depth = 0; depth < 10; depth++) {
    if (existsSync(path.join(dir, "packages", "octo-runtime"))) return path.join(dir, "packages")
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error("cannot locate the OctoAgent DSH plugins")
}

const effects = async () => {
  const response = await fetch(`${effectUrl}/ledger`)
  return (await response.json()) as { count: number; entries: Array<Record<string, unknown>> }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

if (phase === "run") {
  const root = pluginRoot()
  RuntimeSessionMap.upsert({ dshSessionID: sessionID, octoSessionID: sessionID, directory: workspace, migrated: false })
  RuntimeSessionMap.setRoute(sessionID, route)
  // Unattended run: the side-effect tool is allowed, everything else is refused
  // without a product approval dialog (`src/runtime/approval.ts:96-113`).
  Approvals.registerPolicy(sessionID, [{ permission: TOOL, pattern: "*", action: "allow" }])

  await ensureProfile({
    dshHome,
    profile,
    plugins: [
      { name: "@octo-agent-ai/dsh-runtime-plugin", path: path.join(root, "octo-runtime") },
      { name: "@octo-agent-ai/dsh-model-bridge-plugin", path: path.join(root, "octo-model-bridge") },
      { name: "@octo-agent-ai/dsh-tool-bridge-plugin", path: path.join(root, "octo-tool-bridge") },
      { name: "@octo-agent-ai/dsh-mcp-bridge-plugin", path: path.join(root, "octo-mcp-bridge") },
      { name: "@octo-agent-ai/dsh-agent-presets-plugin", path: path.join(root, "octo-agent-presets") },
    ],
    mcpManager: true,
    security: { defaultPreset: "workspace-write" },
  })

  const token = "evidence-bridge-token"
  const modelBridge = await startModelBridge({ directory: workspace, token })
  const toolBridge = await startToolBridge({
    directory: workspace,
    token,
    provider: route.provider,
    model: route.model,
    allow: [TOOL],
    resolveSession: async (id) =>
      id === sessionID ? RuntimeSessionMap.get(sessionID) : undefined,
  })

  const start = (inject: boolean) =>
    AgentRuntime.start({
      dshBin,
      dshHome,
      profile,
      nodeBin,
      cwd: workspace,
      provider: route.provider,
      model: route.model,
      approvalRequests: true,
      env: {
        OCTO_MODEL_BRIDGE_URL: modelBridge.url,
        OCTO_MODEL_BRIDGE_TOKEN: token,
        OCTO_MODEL_BRIDGE_PROVIDERS: route.provider,
        OCTO_TOOL_BRIDGE_URL: toolBridge.url,
        OCTO_TOOL_BRIDGE_TOKEN: token,
        OCTO_EVIDENCE_EFFECT_URL: effectUrl,
        OCTO_EVIDENCE_PID_FILE: pidFile,
        // Only the first child is killed: the recovery must run to its end.
        OCTO_EVIDENCE_KILL: inject ? (process.env.OCTO_EVIDENCE_KILL ?? "") : "",
      },
    })

  // What the host exposes to DSH through the bridge (evidence + a guard: a
  // child that never registered the tool cannot answer the question).
  const listed = await fetch(`${toolBridge.url}/runtime/tool/list`, {
    headers: { authorization: `Bearer ${token}` },
  })
    .then((response) => response.json() as Promise<{ tools?: Array<{ name: string }> }>)
    .then((body) => (body.tools ?? []).map((tool) => tool.name))
    .catch((error: unknown) => [`error:${(error as Error).message}`])
  say("TOOLS", { listed })

  // --- first child: the turn that performs the external effect -------------
  const first = await start(true)
  writeFileSync(pidFile, String(first.pid ?? 0))
  let exitDetail: { code: number | null; signal: NodeJS.Signals | null } | undefined
  first.onExit((detail) => {
    exitDetail = detail
  })
  // The DSH plugin registers the bridged tools asynchronously; give it a moment
  // so the first tool call does not race the registration.
  await sleep(3_000)
  const receipt = await first.submit(sessionID, [{ type: "text", text: "charge the customer 10 units" }])
  say("SUBMITTED", { sessionID, messageId: receipt.messageId })
  for (let index = 0; index < 600 && exitDetail === undefined; index++) await sleep(50)
  const afterCrash = await effects()
  say("CRASHED", {
    sessionID,
    dshPid: first.pid,
    exit: exitDetail ?? null,
    effects: afterCrash.count,
    entries: afterCrash.entries,
    stderr: (first as unknown as { process: { stderr: () => string } }).process.stderr().slice(-3000),
  })

  // The injection point was never reached (the DSH plugin registers bridged
  // tools asynchronously, so an early tool call can hit an unknown tool): the
  // run proves nothing and must be repeated instead of being reported.
  if (afterCrash.count === 0 || exitDetail === undefined) {
    say("INCONCLUSIVE", {
      sessionID,
      effects: afterCrash.count,
      exit: exitDetail ?? null,
      stderr: (first as unknown as { process: { stderr: () => string } }).process.stderr().slice(-2000),
    })
    await first.dispose().catch(() => undefined)
    await toolBridge.close()
    await modelBridge.close()
    process.exit(3)
  }

  // --- second child: resume, repair, follow-up -----------------------------
  const second = await start(false)
  const resumed = await second.resume(sessionID).then(
    () => true,
    (error: unknown) => `error:${(error as Error).message}`,
  )
  await second.submit(sessionID, [{ type: "text", text: "continue with the next step" }])
  await Promise.race([second.wait(sessionID).catch(() => undefined), sleep(30_000)])

  const events = (await collectRuntimeEvents(second.control, sessionID)) as Array<{
    type?: string
    data?: { message?: { content?: unknown; isError?: boolean }; callId?: string; error?: { code?: string } }
  }>
  const serialized = events.map((event) => JSON.stringify(event.data ?? {}))
  const closers = serialized.filter((entry) => entry.includes("outcome is unknown") || entry.includes("was interrupted"))
  const toolCalls = events.filter((event) => event.type === "tool/call").length
  const toolResults = events.filter((event) => event.type === "tool/result").length
  const final = await effects()

  const verdict =
    final.count === afterCrash.count
      ? "not-duplicated"
      : final.count > afterCrash.count
        ? "duplicated"
        : "unknown"
  say("RESULT", {
    sessionID,
    mode,
    resumed,
    dshExit: exitDetail ?? null,
    effectsAfterCrash: afterCrash.count,
    effectsAfterRecovery: final.count,
    ledger: final.entries,
    toolCalls,
    toolResults,
    syntheticClosers: closers.length,
    replayBlocked: events.some((event) => event.type === "tool/result" && event.data?.error?.code === "OCTO_REPLAY_BLOCKED"),
    callIDs: events.filter((event) => event.type === "tool/call").map((event) => event.data?.callId),
    closerSample: closers[0]?.slice(0, 400),
    verdict,
  })

  await second.dispose().catch(() => undefined)
  await toolBridge.close()
  await modelBridge.close()
  process.exit(0)
}

throw new Error(`unknown phase: ${phase}`)
