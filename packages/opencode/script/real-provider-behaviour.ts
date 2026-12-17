#!/usr/bin/env bun
/**
 * Real-provider behaviour checks that the model matrix does not cover:
 *
 *   A. error paths — a wrong model id and a bad API key must surface as turn
 *      errors and must **not** be classified as transient (AT19 would otherwise
 *      retry a permanent failure forever);
 *   B. delegation — a real model instructed to call the `subagent` tool must
 *      produce a real child DSH session that completes its turn.
 *
 * Credentials come from the user's own opencode config and are never printed.
 *
 * Usage (from packages/opencode):
 *   OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_NODE_BIN=<node 24> \
 *     bunx --bun bun@1.3.13 run script/real-provider-behaviour.ts
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const isolated = await mkdtemp(path.join(os.tmpdir(), "octo-behaviour-env-"))
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")
process.env.OPENCODE_RUNTIME = "dsh"
process.env.OPENCODE_RUNTIME_DSH_BIN = process.env.OCTO_DSH_BIN
process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(await mkdtemp(path.join(os.tmpdir(), "octo-behaviour-dsh-")), "home")
process.env.OPENCODE_RUNTIME_PROFILE = "octo"
process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "node"

const raw = await readFile(path.join(os.homedir(), ".config", "opencode", "opencode.jsonc"), "utf8")
const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) as {
  provider?: Record<string, { options?: Record<string, string>; models?: Record<string, unknown> }>
}
const providers = config.provider ?? {}
const primary = Object.entries(providers).find(([, value]) => Object.keys(value.models ?? {}).length > 0)
if (!primary) throw new Error("no provider with models in the global opencode config")
const [providerID, providerConfig] = primary
const modelID = Object.keys(providerConfig.models ?? {})[0]!

const root = await mkdtemp(path.join(os.tmpdir(), "octo-behaviour-"))
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({ $schema: "https://opencode.ai/config.json", provider: providers }),
  { mode: 0o600 },
)
// A second workspace whose provider carries a deliberately invalid key.
const badKeyWorkspace = path.join(root, "ws-badkey")
await mkdir(badKeyWorkspace, { recursive: true })
await writeFile(
  path.join(badKeyWorkspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    provider: {
      [providerID]: { ...providerConfig, options: { ...(providerConfig.options ?? {}), apiKey: "invalid-key-for-error-path" } },
    },
  }),
  { mode: 0o600 },
)

// A local provider that answers like a throttled upstream: a genuine HTTP 429
// (and 503) body, so the whole DSH turn path — not just the bridge unit test —
// exercises AT19's transient classification.
const { createServer } = await import("node:http")
const throttled = createServer((_req, res) => {
  res.writeHead(429, { "content-type": "application/json", "retry-after": "5" })
  res.end(JSON.stringify({ error: { message: "Rate limit reached for requests", type: "rate_limit_error", code: "rate_limit_exceeded" } }))
})
await new Promise<void>((resolve) => throttled.listen(0, "127.0.0.1", () => resolve()))
const throttledPort = (throttled.address() as { port: number }).port
const throttleWorkspace = path.join(root, "ws-throttled")
await mkdir(throttleWorkspace, { recursive: true })
await writeFile(
  path.join(throttleWorkspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    provider: {
      "octo-throttled": {
        npm: "@ai-sdk/openai-compatible",
        name: "Throttled",
        options: { baseURL: `http://127.0.0.1:${throttledPort}/v1`, apiKey: "throttle-key" },
        models: { model: { name: "Throttled Model" } },
      },
    },
  }),
  { mode: 0o600 },
)

const Log = await import("@opencode-ai/core/util/log")
await Log.init({ print: true, level: "ERROR" })
const { createRuntimeSession, promptRuntimeSession, getRuntimeSessionMessages } = await import("../src/runtime/session-view")
const { RuntimeSessionMap } = await import("../src/runtime/session-map")
const { TaskPlan } = await import("../src/runtime/task-plan")
const { stopRuntime } = await import("../src/runtime/service")

/** A session holding one claimed plan step, so AT19 classification has a plan to mark. */
async function sessionWithClaim(directory: string, title: string) {
  const session = await createRuntimeSession({ directory, title })
  const plan = TaskPlan.create({ title: `${title} plan`, sessionID: session.id, steps: [{ id: "a", title: "a" }] })
  const claim = TaskPlan.claim(plan.planId, "a")
  return { session, planId: plan.planId, claimed: claim.ok }
}

const results: Array<Record<string, unknown>> = []

// ── A1. a wrong model id ────────────────────────────────────────────────────
{
  const { session, planId, claimed } = await sessionWithClaim(workspace, "wrong model")
  let error: string | undefined
  try {
    await promptRuntimeSession(session.id, [{ type: "text", text: "hello" }], {
      route: { provider: providerID, model: "definitely-not-a-model" },
    })
  } catch (caught) {
    error = String((caught as { message?: string }).message ?? caught).slice(0, 160)
  }
  const waiting = TaskPlan.status(planId).waiting
  results.push({ case: "wrong-model-id", claimed, error, waiting: waiting ?? null })
  console.log("BEHAVIOUR", JSON.stringify(results.at(-1)))
  await stopRuntime().catch(() => {})
}

// ── A2. a bad API key (a real provider 401) ─────────────────────────────────
{
  const { session, planId, claimed } = await sessionWithClaim(badKeyWorkspace, "bad key")
  let error: string | undefined
  try {
    await promptRuntimeSession(session.id, [{ type: "text", text: "hello" }], {
      route: { provider: providerID, model: modelID },
    })
  } catch (caught) {
    error = String((caught as { message?: string }).message ?? caught).slice(0, 160)
  }
  const waiting = TaskPlan.status(planId).waiting
  results.push({ case: "bad-api-key", claimed, error, waiting: waiting ?? null })
  console.log("BEHAVIOUR", JSON.stringify(results.at(-1)))
  await stopRuntime().catch(() => {})
}

// ── A3. a throttled upstream (real HTTP 429 through a full DSH turn) ────────
{
  const { session, planId, claimed } = await sessionWithClaim(throttleWorkspace, "throttled")
  let error: string | undefined
  try {
    await promptRuntimeSession(session.id, [{ type: "text", text: "hello" }], {
      route: { provider: "octo-throttled", model: "model" },
    })
  } catch (caught) {
    error = String((caught as { message?: string }).message ?? caught).slice(0, 160)
  }
  const status = TaskPlan.status(planId)
  results.push({
    case: "throttled-429",
    claimed,
    error: error ?? null,
    waiting: status.waiting ? { reason: String(status.waiting.reason).slice(0, 80), retryAtInMs: status.waiting.retryAt - Date.now() } : null,
  })
  console.log("BEHAVIOUR", JSON.stringify(results.at(-1)))
  await stopRuntime().catch(() => {})
}

// ── B. delegation with a real model ─────────────────────────────────────────
{
  const session = await createRuntimeSession({ directory: workspace, title: "delegation" })
  const before = new Set(RuntimeSessionMap.list().map((mapping) => mapping.dshSessionID))
  let error: string | undefined
  try {
    await promptRuntimeSession(
      session.id,
      [
        {
          type: "text",
          text:
            "Call the `subagent` tool exactly once with these arguments: " +
            '{"description":"read the workspace","prompt":"Reply with exactly: CHILD_OK","agent_preset":"octo_make"}. ' +
            "Then reply with the child's answer.",
        },
      ],
      { route: { provider: providerID, model: modelID } },
    )
  } catch (caught) {
    error = String((caught as { message?: string }).message ?? caught).slice(0, 160)
  }
  const rows = (await getRuntimeSessionMessages(session.id)) ?? []
  const toolParts = rows.flatMap((message) => message.parts).filter((part) => part.type === "tool")
  // The product maps DSH sessions when it lists them: that is how a child
  // created by DSH's own delegation tool becomes visible and parent-linked.
  const { listRuntimeSessionInfos } = await import("../src/runtime/session-view")
  const infos = await listRuntimeSessionInfos({ directory: workspace })
  const children = RuntimeSessionMap.list().filter((mapping) => !before.has(mapping.dshSessionID))
  const parentMapping = RuntimeSessionMap.byOctoSession(session.id)
  const linked = children.filter((child) => child.parentDSHSessionID === parentMapping?.dshSessionID)
  results.push({
    case: "delegation",
    error: error ?? null,
    toolNames: toolParts.map((part) => String((part as { tool?: string }).tool ?? "")),
    listCount: infos.length,
    newSessions: children.length,
    linkedChildren: linked.length,
  })
  console.log("BEHAVIOUR", JSON.stringify(results.at(-1)))
  await stopRuntime().catch(() => {})
}

// ── D. long context ─────────────────────────────────────────────────────────
{
  const filler = "The quick brown fox jumps over the lazy dog. ".repeat(2_400)
  const prompt =
    "Below is a long text. It starts with BEGIN_MARKER_ALPHA and ends with END_MARKER_OMEGA.\n\n" +
    `BEGIN_MARKER_ALPHA\n${filler}\nEND_MARKER_OMEGA\n\n` +
    "Reply with exactly the two markers you saw, in order, separated by a space."
  const session = await createRuntimeSession({ directory: workspace, title: "long-context" })
  let error: string | undefined
  try {
    await promptRuntimeSession(session.id, [{ type: "text", text: prompt }], {
      route: { provider: providerID, model: modelID },
    })
  } catch (caught) {
    error = String((caught as { message?: string }).message ?? caught).slice(0, 160)
  }
  const rows = (await getRuntimeSessionMessages(session.id)) ?? []
  const answer = rows
    .filter((message) => message.info.role === "assistant")
    .flatMap((message) => message.parts)
    .filter((part) => part.type === "text")
    .map((part) => String((part as { text?: string }).text ?? ""))
    .join("")
  const userText = rows
    .filter((message) => message.info.role === "user")
    .flatMap((message) => message.parts)
    .filter((part) => part.type === "text")
    .map((part) => String((part as { text?: string }).text ?? ""))
    .join("")
  results.push({
    case: "long-context",
    error: error ?? null,
    promptChars: prompt.length,
    storedUserChars: userText.length,
    // The product must store the whole prompt (no truncation on our side) …
    storedComplete: userText.includes("BEGIN_MARKER_ALPHA") && userText.includes("END_MARKER_OMEGA"),
    // … and the model must have seen both ends of it.
    answerHasBoth: answer.includes("BEGIN_MARKER_ALPHA") && answer.includes("END_MARKER_OMEGA"),
    answer: answer.slice(0, 80),
  })
  console.log("BEHAVIOUR", JSON.stringify(results.at(-1)))
  await stopRuntime().catch(() => {})
}

console.log(
  "BEHAVIOUR_SUMMARY",
  JSON.stringify({
    permanentErrorsNotWaiting: results
      .filter((row) => row.case === "wrong-model-id" || row.case === "bad-api-key")
      .every((row) => row.waiting === null),
    throttledEnteredWait: results.find((row) => row.case === "throttled-429")?.waiting !== null,
    longContext: results.find((row) => row.case === "long-context"),
    delegationProducedChild: results.find((row) => row.case === "delegation")?.linkedChildren,
  }),
)
await new Promise<void>((resolve) => throttled.close(() => resolve()))

await rm(root, { recursive: true, force: true }).catch(() => {})
await rm(isolated, { recursive: true, force: true }).catch(() => {})
process.exit(0)
