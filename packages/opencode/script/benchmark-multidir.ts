#!/usr/bin/env bun
/**
 * M6 / AT16: "many directories, dozens of sessions in the old ones, first
 * message in a new directory".
 *
 * Measures, through the product HTTP API, on one machine and one stub provider:
 *   - the first prompt in a brand-new directory (cold runtime start included)
 *   - the first token of that turn (DSH only)
 *   - the global session list with both directories populated
 *
 * Usage (from packages/opencode):
 *   OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_NODE_BIN=<node 24> \
 *     bunx --bun bun@1.3.13 run script/benchmark-multidir.ts --mode dsh
 */
import { createServer } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
if (!DSH_BIN) throw new Error("OCTO_DSH_BIN must be set")
const arg = (name: string) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}
const MODE = (arg("--mode") ?? "dsh") as "in-tree" | "dsh"
const OLD_SESSIONS = Number(arg("--sessions") ?? "30")

const isolated = await mkdtemp(path.join(os.tmpdir(), "octo-multidir-env-"))
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")
process.env.OPENCODE_RUNTIME = MODE
process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN
process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(await mkdtemp(path.join(os.tmpdir(), "octo-multidir-dsh-")), "home")
process.env.OPENCODE_RUNTIME_PROFILE = "octo"
process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "node"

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

const root = await mkdtemp(path.join(os.tmpdir(), "octo-multidir-"))
const config = JSON.stringify({
  $schema: "https://opencode.ai/config.json",
  model: "octo-md/ab-model",
  small_model: "octo-md/ab-model",
  provider: {
    "octo-md": {
      npm: "@ai-sdk/openai-compatible",
      name: "Octo MultiDir",
      options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "md-key" },
      models: { "ab-model": { name: "A/B Model" } },
    },
  },
})
const workspaces = [path.join(root, "old"), path.join(root, "new")]
for (const workspace of workspaces) {
  await mkdir(workspace, { recursive: true })
  await writeFile(path.join(workspace, "opencode.json"), config)
}

const Log = await import("@opencode-ai/core/util/log")
await Log.init({ print: true, level: "ERROR" })
const { WithInstance } = await import("../src/project/with-instance")
const { Server } = await import("../src/server/server")
const app = Server.Legacy().app

const call = (directory: string | undefined, input: string, init?: RequestInit) =>
  WithInstance.provide({
    directory: directory ?? workspaces[0]!,
    fn: () =>
      app.request(input, {
        ...init,
        headers: { "x-opencode-directory": directory ?? workspaces[0]!, ...(init?.headers ?? {}) },
      }),
  })
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
const prompt = (directory: string, sessionID: string, text: string) =>
  call(directory, `/session/${sessionID}/message`, json({ model: { providerID: "octo-md", modelID: "ab-model" }, parts: [{ type: "text", text }] }))

const createSession = async (directory: string) => {
  const response = await call(directory, "/session", json({}))
  if (!response.ok) throw new Error(`create failed (${response.status})`)
  return ((await response.json()) as { id: string }).id
}

// 1. The old directory fills up with dozens of sessions, each with one turn.
const oldStarted = Date.now()
for (let index = 0; index < OLD_SESSIONS; index++) {
  const id = await createSession(workspaces[0]!)
  const sent = await prompt(workspaces[0]!, id, `old session ${index}`)
  if (!sent.ok) throw new Error(`old prompt failed (${sent.status})`)
}
const oldMs = Date.now() - oldStarted

// 2. A brand-new directory: its first message pays for a cold runtime start.
const coldSession = await createSession(workspaces[1]!)
const firstSendBegan = Date.now()
const first = await prompt(workspaces[1]!, coldSession, "new directory first hi")
if (!first.ok) throw new Error(`new-directory prompt failed (${first.status}) ${(await first.text()).slice(0, 200)}`)
const firstSendMs = Date.now() - firstSendBegan

// 3. The global list now spans both directories.
const list: number[] = []
for (let run = 0; run < 10; run++) {
  const began = Date.now()
  const listed = await call(undefined, "/session")
  if (!listed.ok) throw new Error(`list failed (${listed.status})`)
  list.push(Date.now() - began)
}
const sorted = [...list].sort((a, b) => a - b)

console.log(
  "MULTIDIR",
  JSON.stringify({
    mode: MODE,
    oldSessions: OLD_SESSIONS,
    oldFillMs: oldMs,
    newDirectoryFirstSendMs: firstSendMs,
    globalListMs: { p50: sorted[Math.floor(sorted.length / 2)], max: sorted[sorted.length - 1] },
  }),
)

await new Promise<void>((resolve) => stub.close(() => resolve()))
process.exit(0)
