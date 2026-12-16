import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"

/**
 * M4 model-catalog guards for the DSH-side model bridge plugin.
 *
 * DSH validates every reasoning effort an adapter advertises: a non-empty `id`
 * **and** `name`, no duplicates. An effort carrying only `id` makes
 * `resolveModel` throw `INVALID_MODEL_REASONING`, which surfaced as HTTP 500 on
 * `POST /session/:id/message` for every reasoning-capable model (fixed in
 * c424928f). These tests pin that contract against a stub host bridge.
 */

const TOKEN = "model-bridge-plugin-token"

let stub: Server
let base: string
/** Resolved model info the stub host bridge answers with. */
let resolvePayload: Record<string, unknown>

beforeAll(async () => {
  stub = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1")
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message: "unauthorized" } }))
      return
    }
    if (url.pathname === "/runtime/model/catalog") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ providers: [{ id: "octo-test", name: "Octo Test", models: [] }] }))
      return
    }
    if (url.pathname === "/runtime/model/resolve") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(resolvePayload))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
  base = `http://127.0.0.1:${(stub.address() as { port: number }).port}`
  process.env.OCTO_MODEL_BRIDGE_URL = base
  process.env.OCTO_MODEL_BRIDGE_TOKEN = TOKEN
  process.env.OCTO_MODEL_BRIDGE_PROVIDERS = "octo-test"
  resolvePayload = {
    provider: "octo-test",
    id: "reasoner",
    name: "Reasoner",
    inputModalities: ["text"],
    contextWindow: 200_000,
    reasoning: true,
  }
})

afterAll(async () => {
  await new Promise<void>((resolve) => stub.close(() => resolve()))
  // The suite runs every file in one process: leave no bridge environment
  // behind for the files that run after this one.
  delete process.env.OCTO_MODEL_BRIDGE_URL
  delete process.env.OCTO_MODEL_BRIDGE_TOKEN
  delete process.env.OCTO_MODEL_BRIDGE_PROVIDERS
})

type Adapter = {
  resolveModel: (provider: string, model: string) => Promise<Record<string, unknown>>
}

async function adapter(): Promise<Adapter> {
  const plugin = (await import("../../../octo-model-bridge/index.js")) as {
    apply: (ctx: { llm: { registerAdapter: (providers: string[], adapter: Adapter) => void } }) => void
  }
  let captured: Adapter | undefined
  plugin.apply({ llm: { registerAdapter: (_providers, value) => (captured = value) } })
  if (!captured) throw new Error("the plugin registered no adapter")
  return captured
}

describe("model bridge plugin (DSH side)", () => {
  test("a reasoning model advertises efforts with both id and name", async () => {
    const resolved = (await (await adapter()).resolveModel("octo-test", "reasoner")) as {
      reasoning?: { efforts?: Array<{ id?: string; name?: string }> }
    }
    const efforts = resolved.reasoning?.efforts ?? []
    expect(efforts.length).toBeGreaterThan(0)
    for (const effort of efforts) {
      expect(typeof effort.id === "string" && effort.id.length > 0).toBe(true)
      expect(typeof effort.name === "string" && effort.name.length > 0).toBe(true)
    }
    // DSH rejects duplicates as well.
    expect(new Set(efforts.map((effort) => effort.id)).size).toBe(efforts.length)
  })

  test("a model without reasoning advertises none", async () => {
    resolvePayload = { provider: "octo-test", id: "plain", name: "Plain", inputModalities: ["text"], contextWindow: 128_000 }
    const resolved = (await (await adapter()).resolveModel("octo-test", "plain")) as { reasoning?: unknown }
    expect(resolved.reasoning).toBeUndefined()
  })

  test("a declared context window reaches DSH unchanged", async () => {
    resolvePayload = { provider: "octo-test", id: "big", name: "Big", inputModalities: ["text"], contextWindow: 1_000_000 }
    const resolved = (await (await adapter()).resolveModel("octo-test", "big")) as {
      context?: { contextWindow?: number }
    }
    expect(resolved.context?.contextWindow).toBe(1_000_000)
  })
})
