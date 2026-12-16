#!/usr/bin/env bun
/**
 * M6 A/B: the same product primitives on the in-tree runtime and on DSH.
 *
 * Both sides are measured in-process, against one stub provider, so the
 * numbers are local overhead (model wait excluded) rather than transport
 * latency:
 *   - create session
 *   - prompt a turn (round trip until the assistant message is committed)
 *   - read the session's messages
 *   - list the workspace's sessions
 *
 * Usage (from packages/opencode):
 *   OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_NODE_BIN=<node 24> \
 *     bunx --bun bun@1.3.13 run script/benchmark-ab.ts --mode dsh --runs 15
 *
 * One mode per process: the in-tree pass and the DSH pass must not share
 * module-level runtime state.
 */
import { createServer } from "node:http"
import { execFileSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
if (!DSH_BIN) throw new Error("OCTO_DSH_BIN must be set")

const arg = (name: string) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}
const RUNS = Number(arg("--runs") ?? "15")
const MODE = (arg("--mode") ?? "dsh") as "in-tree" | "dsh"

const isolated = await mkdtemp(path.join(os.tmpdir(), "octo-ab-env-"))
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")
// `Flag` snapshots the environment when it is first imported.
process.env.OPENCODE_RUNTIME = MODE
process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN
process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(await mkdtemp(path.join(os.tmpdir(), "octo-ab-dsh-")), "home")
process.env.OPENCODE_RUNTIME_PROFILE = "octo"
process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "node"
process.env.OPENCODE_RUNTIME_PROVIDER = "octo-ab"
process.env.OPENCODE_RUNTIME_MODEL = "ab-model"

const stub = createServer(async (req, res) => {
  // Drain the request body: a response that ends while the client is still
  // writing resets the socket, and the provider retries with a backoff — which
  // showed up as a fixed ~5s "in-tree prompt" in the first measurement.
  for await (const _chunk of req) void _chunk
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ab OK" } }] })
  send({
    id: "c",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  })
  res.write("data: [DONE]\n\n")
  res.end()
})
await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
const stubPort = (stub.address() as { port: number }).port

const root = await mkdtemp(path.join(os.tmpdir(), "octo-ab-"))
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
await chmod(root, 0o700)
await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    model: "octo-ab/ab-model",
    // The in-tree loop also runs auxiliary calls (title generation) on the
    // small model; without this it falls back to the bundled snapshot provider,
    // whose endpoint does not exist here, and retries with a backoff — which
    // would be measured as "in-tree prompt latency".
    small_model: "octo-ab/ab-model",
    provider: {
      "octo-ab": {
        npm: "@ai-sdk/openai-compatible",
        name: "Octo A/B",
        options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "ab-key" },
        models: { "ab-model": { name: "A/B Model" } },
      },
    },
  }),
)

const Log = await import("@opencode-ai/core/util/log")
await Log.init({ print: true, level: "ERROR" })

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0
}
const summary = (values: number[]) => ({
  runs: values.length,
  p50: percentile(values, 50),
  p95: percentile(values, 95),
  max: Math.max(...values),
})
const rssKb = (pid: number | undefined) => {
  if (!pid) return 0
  try {
    return Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString().trim()) || 0
  } catch {
    return 0
  }
}

/**
 * Both modes are measured through the same product HTTP API, in-process, with
 * the instance directory passed explicitly — otherwise a session maps to the
 * process cwd and its runtime starts against the wrong workspace.
 */
async function measure() {
  const { WithInstance } = await import("../src/project/with-instance")
  const { Server } = await import("../src/server/server")
  const { runtimeStatus } = await import("../src/runtime/service")
  const app = Server.Legacy().app
  const call = (input: string, init?: RequestInit) =>
    WithInstance.provide({
      directory: workspace,
      fn: () => app.request(input, { ...init, headers: { "x-opencode-directory": workspace, ...(init?.headers ?? {}) } }),
    })
  const json = (body: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

  const warm = Date.now()
  const first = await call("/session", json({}))
  const firstID = ((await first.json()) as { id: string }).id
  const warmPrompt = await call(
    `/session/${firstID}/message`,
    json({ model: { providerID: "octo-ab", modelID: "ab-model" }, parts: [{ type: "text", text: "warmup" }] }),
  )
  if (!warmPrompt.ok) throw new Error(`${MODE}: warmup failed (${warmPrompt.status}) ${(await warmPrompt.text()).slice(0, 300)}`)
  const warmupMs = Date.now() - warm

  const create: number[] = []
  const turn: number[] = []
  const read: number[] = []
  const list: number[] = []
  const directList: number[] = []
  for (let run = 0; run < RUNS; run++) {
    let at = Date.now()
    const created = await call("/session", json({}))
    if (!created.ok) throw new Error(`${MODE}: create failed (${created.status})`)
    const id = ((await created.json()) as { id: string }).id
    create.push(Date.now() - at)

    at = Date.now()
    const sent = await call(
      `/session/${id}/message`,
      json({ model: { providerID: "octo-ab", modelID: "ab-model" }, parts: [{ type: "text", text: `turn ${run}` }] }),
    )
    if (!sent.ok) throw new Error(`${MODE}: prompt failed (${sent.status}) ${(await sent.text()).slice(0, 300)}`)
    turn.push(Date.now() - at)

    at = Date.now()
    const messages = await call(`/session/${id}/message`)
    if (!messages.ok) throw new Error(`${MODE}: read failed (${messages.status})`)
    read.push(Date.now() - at)

    at = Date.now()
    const listed = await call("/session")
    if (!listed.ok) throw new Error(`${MODE}: list failed (${listed.status})`)
    list.push(Date.now() - at)

    if (MODE === "dsh") {
      const { listRuntimeSessionInfos } = await import("../src/runtime/session-view")
      at = Date.now()
      await listRuntimeSessionInfos({ directory: workspace })
      directList.push(Date.now() - at)
    }
  }

  // First-token latency, DSH only: the product's runtime API exposes the live
  // stream, so the time to the first delta is separable from the time until the
  // turn commits (the task book asks for exactly that split).
  const firstToken: number[] = []
  if (MODE === "dsh") {
    const { getRuntime } = await import("../src/runtime/service")
    const runtime = await getRuntime(workspace, { provider: "octo-ab", model: "ab-model" })
    for (let run = 0; run < RUNS; run++) {
      const sessionId = `ses_ft_${run}`
      let first = 0
      const unsubscribe = runtime.subscribe(sessionId, (event) => {
        if (first === 0 && (event as { type?: string }).type === "part.delta") first = Date.now()
      })
      const began = Date.now()
      await runtime.submit(sessionId, [{ type: "text", text: `first token ${run}` }])
      await runtime.wait(sessionId)
      unsubscribe()
      firstToken.push(first === 0 ? -1 : first - began)
    }
  }

  const status = runtimeStatus()
  return {
    mode: MODE,
    warmupMs,
    create: summary(create),
    prompt: summary(turn),
    read: summary(read),
    list: summary(list),
    ...(directList.length === 0 ? {} : { directList: summary(directList) }),
    ...(firstToken.length === 0 ? {} : { firstToken: summary(firstToken.filter((value) => value >= 0)) }),
    executorRssKb: rssKb(status.pid),
    hostRssKb: rssKb(process.pid),
  }
}

let failed: unknown
try {
  console.log("AB", JSON.stringify(await measure()))
} catch (error) {
  failed = error
  console.error("AB_FAILED", error instanceof Error ? error.message : String(error))
}

await new Promise<void>((resolve) => stub.close(() => resolve()))
await rm(root, { recursive: true, force: true }).catch(() => {})
await rm(isolated, { recursive: true, force: true }).catch(() => {})
process.exit(failed ? 1 : 0)
