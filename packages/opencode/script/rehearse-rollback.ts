#!/usr/bin/env bun
/**
 * M6 rollback rehearsal (GRAY_RELEASE_ROLLBACK.md §6).
 *
 * Three phases share one isolated data root, each in its own process — the
 * runtime switch is process-wide, so a rehearsal has to cross process
 * boundaries to be honest:
 *
 *   create     DSH on:  create a session, run two turns, print its id
 *   in-tree    DSH off: the session must disappear from the list, and the
 *              mapping / projection rows must still be there (no cleanup)
 *   verify     DSH on:  the session is back, with its title and history
 *
 * Usage (from packages/opencode):
 *   ROOT=$(mktemp -d)
 *   OCTO_DSH_BIN=... OCTO_NODE_BIN=... bunx --bun bun@1.3.13 run script/rehearse-rollback.ts --phase create --root "$ROOT"
 *   ... --phase in-tree --root "$ROOT"
 *   ... --phase verify --root "$ROOT"
 */
import { createServer } from "node:http"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"

const arg = (name: string) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}
const PHASE = arg("--phase") ?? "create"
const ROOT = arg("--root")
if (!ROOT) throw new Error("--root is required")

for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(ROOT, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(ROOT, "data")
process.env.XDG_CONFIG_HOME = path.join(ROOT, "config")
process.env.XDG_STATE_HOME = path.join(ROOT, "state")
process.env.XDG_CACHE_HOME = path.join(ROOT, "cache")
process.env.OPENCODE_TEST_HOME = path.join(ROOT, "home")
process.env.OPENCODE_DB = path.join(ROOT, "data", "opencode.db")
process.env.OPENCODE_RUNTIME = PHASE === "in-tree" ? "in-tree" : "dsh"
if (PHASE !== "in-tree") {
  process.env.OPENCODE_RUNTIME_DSH_BIN = process.env.OCTO_DSH_BIN
  process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(ROOT, "dsh-home")
  process.env.OPENCODE_RUNTIME_PROFILE = "octo"
  process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "node"
}

const stub = createServer(async (req, res) => {
  for await (const _chunk of req) void _chunk
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "rehearsal ok" } }] })
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
  res.write("data: [DONE]\n\n")
  res.end()
})
await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
const stubPort = (stub.address() as { port: number }).port

const workspace = path.join(ROOT, "ws")
await mkdir(workspace, { recursive: true })
await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    model: "octo-rehearsal/model",
    small_model: "octo-rehearsal/model",
    provider: {
      "octo-rehearsal": {
        npm: "@ai-sdk/openai-compatible",
        name: "Octo Rehearsal",
        options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "rehearsal-key" },
        models: { model: { name: "Rehearsal Model" } },
      },
    },
  }),
)

const Log = await import("@opencode-ai/core/util/log")
await Log.init({ print: true, level: "ERROR" })
const { WithInstance } = await import("../src/project/with-instance")
const { Server } = await import("../src/server/server")
const { Database } = await import("@/storage/db")
const app = Server.Legacy().app

const call = (input: string, init?: RequestInit) =>
  WithInstance.provide({
    directory: workspace,
    fn: () => app.request(input, { ...init, headers: { "x-opencode-directory": workspace, ...(init?.headers ?? {}) } }),
  })
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
const sessionFile = path.join(ROOT, "session-id")

const countRows = (table: string) =>
  Database.use((db) => (db as unknown as { $client: { prepare: (sql: string) => { all: () => unknown[] } } }).$client.prepare(`select * from ${table}`).all().length)

if (PHASE === "create") {
  const created = await call("/session", json({ title: "rollback rehearsal" }))
  const sessionID = ((await created.json()) as { id: string }).id
  for (const text of ["first turn", "second turn"]) {
    const sent = await call(
      `/session/${sessionID}/message`,
      json({ model: { providerID: "octo-rehearsal", modelID: "model" }, parts: [{ type: "text", text }] }),
    )
    if (!sent.ok) throw new Error(`prompt failed (${sent.status}) ${(await sent.text()).slice(0, 200)}`)
  }
  await Bun.write(sessionFile, sessionID)
  console.log("REHEARSAL create", JSON.stringify({ sessionID, mappings: countRows("runtime_session_map") }))
} else {
  const sessionID = (await Bun.file(sessionFile).text()).trim()
  const listed = (await (await call("/session")).json()) as Array<{ id: string; title?: string }>
  const present = listed.some((info) => info.id === sessionID)
  const mappings = countRows("runtime_session_map")
  const projections = countRows("runtime_session_projection")
  if (PHASE === "in-tree") {
    console.log("REHEARSAL in-tree", JSON.stringify({ sessionVisible: present, mappings, projections }))
    if (present) throw new Error("the DSH session must not be listed after rolling back to in-tree")
    if (mappings === 0 || projections === 0) throw new Error("rollback must not clean the mapping/projection rows")
  } else {
    const messages = (await (await call(`/session/${sessionID}/message`)).json()) as unknown[]
    console.log(
      "REHEARSAL verify",
      JSON.stringify({ sessionVisible: present, title: listed.find((info) => info.id === sessionID)?.title, messages: messages.length, mappings, projections }),
    )
    if (!present) throw new Error("the DSH session must be back after switching to DSH again")
    if (messages.length < 2) throw new Error(`expected the session's history to survive, saw ${messages.length} rows`)
  }
}

await new Promise<void>((resolve) => stub.close(() => resolve()))
process.exit(0)
