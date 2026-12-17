import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { createServer, request as httpRequest, type ServerResponse } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createCallAbort } from "../../src/runtime/tool-bridge"

/**
 * M9-37: a tool call must stop when the DSH runtime goes away.
 *
 * The bridge used to abort on `req.on("close")`, attached *after* the request
 * body had been read: by then the request stream had already emitted `close`,
 * so the listener never fired and an abandoned tool call kept running to
 * completion. The repro drives a real tool that blocks on its abort signal and
 * records when it settles.
 */

/**
 * Whether this runtime's `node:http` server notices a client that goes away
 * while a request is still being handled. Bun 1.3.13 never emits `close` on
 * the response (or the socket) in that situation, so the end-to-end case can
 * only be observed on a real Node host; the wiring itself is pinned by the
 * unit case below.
 */
async function detectsClientDisconnect() {
  const server = createServer((req, res) => {
    req.on("data", () => {})
    req.on("end", () => res.on("close", () => (closed = true)))
  })
  let closed = false
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as { port: number }).port
  const client = httpRequest({ host: "127.0.0.1", port, path: "/", method: "POST", agent: false }, () => {})
  client.on("error", () => {})
  client.end("{}")
  await Bun.sleep(200)
  client.destroy()
  for (let attempt = 0; attempt < 25 && !closed; attempt += 1) await Bun.sleep(40)
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return closed
}

const endToEnd = (await detectsClientDisconnect())
  ? describe
  : describe.skip

if (!endToEnd) {
  console.warn(
    "[runtime tests] this runtime's node:http server does not report a client disconnect; skipping the end-to-end tool-abort case",
  )
}

const TOKEN = "m9-tool-abort-token"
const SESSION = "ses_m9_tool_abort"

let root: string
let workspace: string
let marker: string
let bridge: { url: string; close: () => Promise<void> }
const ORIGINAL_ENV = { ...process.env }

/** A workspace tool that blocks until the call is aborted (or 30s elapse). */
const PROBE_TOOL = `
import { appendFileSync, writeFileSync } from "node:fs"

const marker = () => process.env.OCTO_ABORT_PROBE_MARKER ?? ""

export default {
  description: "Blocks until the bridge aborts the call, recording both phases.",
  args: {},
  async execute(_args, ctx) {
    writeFileSync(marker(), "started\\n")
    await new Promise((resolve) => {
      if (ctx.abort.aborted) return resolve(undefined)
      ctx.abort.addEventListener("abort", () => resolve(undefined), { once: true })
      setTimeout(() => resolve(undefined), 30_000)
    })
    appendFileSync(marker(), "settled:" + String(ctx.abort.aborted) + "\\n")
    return "probe done"
  },
}
`

async function markerText() {
  return Bun.file(marker)
    .text()
    .catch(() => "")
}

async function waitFor(needle: string, attempts = 250) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const text = await markerText()
    if (text.includes(needle)) return text
    await Bun.sleep(20)
  }
  return markerText()
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "octo-m9-tool-abort-"))
  const isolated = path.join(root, "isolated")
  for (const dir of ["data", "config", "state", "cache", "home"]) {
    await mkdir(path.join(isolated, dir), { recursive: true })
  }
  process.env.XDG_DATA_HOME = path.join(isolated, "data")
  process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
  process.env.XDG_STATE_HOME = path.join(isolated, "state")
  process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
  process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
  process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

  workspace = path.join(root, "ws")
  marker = path.join(root, "marker.txt")
  process.env.OCTO_ABORT_PROBE_MARKER = marker
  await mkdir(path.join(workspace, ".opencode", "tool"), { recursive: true })
  await writeFile(path.join(workspace, ".opencode", "tool", "probe_abort.ts"), PROBE_TOOL)
  await writeFile(
    path.join(workspace, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      default_agent: "open",
      agent: { open: { mode: "primary", permission: { probe_abort: "allow" } } },
    }),
  )

  const [{ startToolBridge }, { RuntimeSessionMap }] = await Promise.all([
    import("../../src/runtime/tool-bridge"),
    import("../../src/runtime/session-map"),
  ])
  bridge = await startToolBridge({
    directory: workspace,
    token: TOKEN,
    provider: "opencode",
    model: "test-model",
    allow: ["probe_abort"],
  })
  RuntimeSessionMap.upsert({
    dshSessionID: SESSION,
    octoSessionID: "ses_m9_tool_abort_octo",
    directory: workspace,
    agent: "open",
    migrated: false,
  })
}, 120_000)

afterAll(async () => {
  await bridge?.close()
  // Bun runs every file in one process: leave no isolated environment behind.
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key]
  }
  Object.assign(process.env, ORIGINAL_ENV)
})

describe("M9-37: an abandoned tool call is aborted", () => {
  test("the call is wired to the response, not to the already-read request", () => {
    const finished = Object.assign(new EventEmitter(), { writableEnded: true }) as unknown as ServerResponse
    const completed = createCallAbort(finished)
    finished.emit("close")
    // A response that ended on its own is not an abandoned call.
    expect(completed.signal.aborted).toBe(false)

    const abandoned = Object.assign(new EventEmitter(), { writableEnded: false }) as unknown as ServerResponse
    const pending = createCallAbort(abandoned)
    expect(pending.signal.aborted).toBe(false)
    abandoned.emit("close")
    expect(pending.signal.aborted).toBe(true)
  })
})

endToEnd("M9-37: an abandoned tool call is aborted (end to end)", () => {
  test("the tool's abort signal fires when the client disconnects", async () => {
    const target = new URL(bridge.url + "/runtime/tool/execute")
    const client = httpRequest({
      host: target.hostname,
      port: Number(target.port),
      path: target.pathname,
      method: "POST",
      agent: false,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    })
    client.on("error", () => {})
    client.end(JSON.stringify({ name: "probe_abort", args: {}, sessionId: SESSION }))

    // The tool really started.
    expect(await waitFor("started")).toContain("started")

    // The DSH runtime goes away mid-call.
    client.destroy()

    // The call must be aborted instead of running to completion.
    const settled = await waitFor("settled:", 150)
    expect(settled).toContain("settled:true")
  }, 30_000)
})
