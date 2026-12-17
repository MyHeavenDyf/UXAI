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
/** Catalog the stub host bridge answers with. */
let catalogPayload: Record<string, unknown>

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
      res.end(JSON.stringify(catalogPayload))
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
  catalogPayload = {
    providers: [
      {
        id: "octo-test",
        name: "Octo Test",
        models: [
          { id: "reasoner", name: "Reasoner", inputModalities: ["text", "image"], contextWindow: 200_000 },
          { id: "plain", name: "Plain", inputModalities: ["text"] },
        ],
      },
    ],
  }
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
  listModels: (provider: string) => Promise<Array<Record<string, unknown>>>
  stream: (options: Record<string, unknown>) => AsyncGenerator<Record<string, unknown>>
}

/** `attachments` is the DSH attachment service an image-capable composition mounts. */
async function adapter(attachments?: Record<string, unknown>): Promise<Adapter> {
  const plugin = (await import("../../../octo-model-bridge/index.js")) as {
    apply: (ctx: {
      llm: { registerAdapter: (providers: string[], adapter: Adapter) => void }
      get: (name: string) => unknown
    }) => void
  }
  let captured: Adapter | undefined
  plugin.apply({
    llm: { registerAdapter: (_providers, value) => (captured = value) },
    get: (name) => (name === "attachments" ? attachments : undefined),
  })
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

  /**
   * M9-11: production always sets `OCTO_MODEL_BRIDGE_PROVIDERS`, so the
   * explicit branch is the one that runs. It used to register an adapter with
   * `catalog = null`, which made `listModels()` return [] and DSH answer
   * `model-unavailable` for every `session/select-model`.
   */
  test("the explicit branch still lists the models of the host catalog", async () => {
    const models = await (await adapter()).listModels("octo-test")
    expect(models.map((model) => model.id)).toEqual(["reasoner", "plain"])
    expect(models[0]).toMatchObject({ provider: "octo-test", name: "Reasoner" })
    expect((models[0] as { context?: { contextWindow?: number } }).context?.contextWindow).toBe(200_000)
  })

  test("resolveModel keeps working next to the lazily fetched catalog", async () => {
    resolvePayload = { provider: "octo-test", id: "reasoner", name: "Reasoner", inputModalities: ["text"], contextWindow: 4_000 }
    const resolved = await (await adapter()).resolveModel("octo-test", "reasoner")
    expect(resolved).toMatchObject({ id: "reasoner", name: "Reasoner" })
  })

  /**
   * M9-12: an image the adapter cannot resolve must not be advertised as
   * supported, or DSH hands the bridge a reference that is dropped in silence.
   */
  test("image input is advertised only when the composition can resolve attachments", async () => {
    const withoutStore = await (await adapter()).listModels("octo-test")
    expect(withoutStore.find((model) => model.id === "reasoner")?.inputModalities).toEqual(["text"])

    const withStore = await (
      await adapter({ readImageRequest: async () => ({ data: new Uint8Array([1, 2, 3]), mediaType: "image/png" }) })
    ).listModels("octo-test")
    expect(withStore.find((model) => model.id === "reasoner")?.inputModalities).toEqual(["text", "image"])
  })

  test("a durable image reference is inlined before the bridge sees it", async () => {
    const posted: Array<Record<string, unknown>> = []
    const host = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8")
        if (req.url?.startsWith("/runtime/model/catalog")) {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify(catalogPayload))
          return
        }
        posted.push(JSON.parse(text))
        res.writeHead(200, { "content-type": "application/x-ndjson" })
        res.end(JSON.stringify({ type: "finish", reason: { kind: "stop" } }) + "\n")
      })
    })
    await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", () => resolve()))
    const url = `http://127.0.0.1:${(host.address() as { port: number }).port}`
    process.env.OCTO_MODEL_BRIDGE_URL = url
    try {
      const plugin = (await import("../../../octo-model-bridge/index.js")) as {
        apply: (ctx: { llm: { registerAdapter: (providers: string[], adapter: Adapter) => void }; get: (name: string) => unknown }) => void
      }
      let captured: Adapter | undefined
      plugin.apply({
        llm: { registerAdapter: (_providers, value) => (captured = value) },
        get: (name) =>
          name === "attachments"
            ? { readImageRequest: async () => ({ data: new Uint8Array([1, 2, 3]), mediaType: "image/png" }) }
            : undefined,
      })
      for await (const _chunk of captured!.stream({
        provider: "octo-test",
        model: "reasoner",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "describe" },
              { type: "image", attachment: { attachmentId: "att-1", mediaType: "image/png", bytes: 3, width: 1, height: 1, name: "probe.png" } },
            ],
          },
        ],
      })) {
        // drain
      }
      const content = (posted[0]?.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content
      const image = content.find((block) => block.type === "image") as { attachment?: { dataUrl?: string } } | undefined
      expect(image?.attachment?.dataUrl).toBe(`data:image/png;base64,${Buffer.from([1, 2, 3]).toString("base64")}`)
    } finally {
      process.env.OCTO_MODEL_BRIDGE_URL = base
      await new Promise<void>((resolve) => host.close(() => resolve()))
    }
  })
})
