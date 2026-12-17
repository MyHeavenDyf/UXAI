#!/usr/bin/env bun
/**
 * Portable HTTP benchmark: measures the product's session API with no
 * dependency on the DSH runtime layer, so the **same script runs on
 * `origin/dev` and on this branch** (the task book asks the A/B's dev side to
 * be a build of dev at a fixed SHA).
 *
 * Measures, through the legacy Hono app, in-process:
 *   create session / prompt a turn / read messages / list sessions
 *
 * Usage (from packages/opencode, on either tree):
 *   bunx --bun bun@1.3.13 run script/benchmark-http.ts --runs 15
 */
import { createServer } from "node:http"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const arg = (name: string) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}
const RUNS = Number(arg("--runs") ?? "15")
const LABEL = arg("--label") ?? "unknown"

const isolated = await mkdtemp(path.join(os.tmpdir(), "octo-http-env-"))
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")
// The DSH coordinates are opt-in: a tree without the runtime layer (dev) just
// ignores them, and `--in-tree` measures the legacy loop on this branch.
if (process.argv.includes("--in-tree")) process.env.OPENCODE_RUNTIME = "in-tree"
else if (process.env.OCTO_DSH_BIN) {
  process.env.OPENCODE_RUNTIME = "dsh"
  process.env.OPENCODE_RUNTIME_DSH_BIN = process.env.OCTO_DSH_BIN
  process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(await mkdtemp(path.join(os.tmpdir(), "octo-http-dsh-")), "home")
  process.env.OPENCODE_RUNTIME_PROFILE = "octo"
  process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "node"
}

const stub = createServer(async (req, res) => {
  for await (const _chunk of req) void _chunk
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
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

const root = await mkdtemp(path.join(os.tmpdir(), "octo-http-"))
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
await chmod(root, 0o700)
await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    model: "octo-http/model",
    small_model: "octo-http/model",
    provider: {
      "octo-http": {
        npm: "@ai-sdk/openai-compatible",
        name: "Octo HTTP",
        options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "http-key" },
        models: { model: { name: "HTTP Model" } },
      },
    },
  }),
)

const Log = await import("@opencode-ai/core/util/log")
await Log.init({ print: true, level: "ERROR" })
const { WithInstance } = await import("../src/project/with-instance")
const { Server } = await import("../src/server/server")
const app = Server.Legacy().app

const call = (input: string, init?: RequestInit) =>
  WithInstance.provide({
    directory: workspace,
    fn: () => app.request(input, { ...init, headers: { "x-opencode-directory": workspace, ...(init?.headers ?? {}) } }),
  })
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0
}
const summary = (values: number[]) => ({ runs: values.length, p50: percentile(values, 50), p95: percentile(values, 95) })

let failed: unknown
try {
  const warm = Date.now()
  const first = await call("/session", json({}))
  const firstID = ((await first.json()) as { id: string }).id
  const warmPrompt = await call(
    `/session/${firstID}/message`,
    json({ model: { providerID: "octo-http", modelID: "model" }, parts: [{ type: "text", text: "warmup" }] }),
  )
  if (!warmPrompt.ok) throw new Error(`warmup failed (${warmPrompt.status}) ${(await warmPrompt.text()).slice(0, 200)}`)
  const warmupMs = Date.now() - warm

  const create: number[] = []
  const prompt: number[] = []
  const read: number[] = []
  const list: number[] = []
  for (let run = 0; run < RUNS; run++) {
    let at = Date.now()
    const created = await call("/session", json({}))
    if (!created.ok) throw new Error(`create failed (${created.status})`)
    const id = ((await created.json()) as { id: string }).id
    create.push(Date.now() - at)

    at = Date.now()
    const sent = await call(
      `/session/${id}/message`,
      json({ model: { providerID: "octo-http", modelID: "model" }, parts: [{ type: "text", text: `turn ${run}` }] }),
    )
    if (!sent.ok) throw new Error(`prompt failed (${sent.status})`)
    prompt.push(Date.now() - at)

    at = Date.now()
    const messages = await call(`/session/${id}/message`)
    if (!messages.ok) throw new Error(`read failed (${messages.status})`)
    read.push(Date.now() - at)

    at = Date.now()
    const listed = await call("/session")
    if (!listed.ok) throw new Error(`list failed (${listed.status})`)
    list.push(Date.now() - at)
  }

  console.log(
    "HTTP_BENCH",
    JSON.stringify({ label: LABEL, warmupMs, create: summary(create), prompt: summary(prompt), read: summary(read), list: summary(list) }),
  )
} catch (error) {
  failed = error
  console.error("HTTP_BENCH_FAILED", error instanceof Error ? error.message : String(error))
}

await new Promise<void>((resolve) => stub.close(() => resolve()))
await rm(root, { recursive: true, force: true }).catch(() => {})
await rm(isolated, { recursive: true, force: true }).catch(() => {})
process.exit(failed ? 1 : 0)
