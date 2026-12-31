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
  imageRequestPricing: (
    provider: string,
    model: string,
  ) => { priceImages: (images: unknown[]) => Array<{ visualTokens: number; text: string }> } | undefined
  imageRequestTarget: (provider: string, model: string, image: unknown) => Record<string, number>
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

  /**
   * Image economics (2026-12-31 incident). An inlined image travels as a base64
   * data URL, so a text-billed route pays for the encoded characters. DSH's
   * token meter priced the same occurrence as a JSON attachment reference, which
   * kept the estimate far below the provider's 1,048,568 tokens and disabled
   * pressure compaction for the whole session.
   */
  describe("image pricing, budget and target", () => {
    const image = (bytes: number, extra: Record<string, unknown> = {}) => ({
      type: "image",
      attachment: { attachmentId: `att-${bytes}`, mediaType: "image/png", bytes, width: 1440, height: 900, name: "shot.png" },
      ...extra,
    })

    test("an inlined occurrence is priced as the base64 text the request carries", async () => {
      const plugin = (await import("../../../octo-model-bridge/index.js")) as {
        inlineImageTokens: (bytes: number, rate?: number) => number
      }
      const store = { readImageRequest: async () => ({ data: new Uint8Array(8), mediaType: "image/png" }) }
      const pricing = (await adapter(store)).imageRequestPricing("octo-test", "reasoner")!
      const prices = pricing.priceImages([image(516_012), image(1_000, { offloaded: true })])
      expect(prices).toHaveLength(2)
      // Capped by the request target, never by the raw attachment size.
      expect(prices[0]!.visualTokens).toBe(plugin.inlineImageTokens(150_000))
      expect(prices[0]!.text).toBe("")
      // An offloaded occurrence costs only its placeholder text.
      expect(prices[1]!.visualTokens).toBe(0)
      expect(prices[1]!.text).toContain("offloaded")
    })

    test("the calibrated estimate matches the observed provider billing", async () => {
      const plugin = (await import("../../../octo-model-bridge/index.js")) as {
        inlineImageTokens: (bytes: number, rate?: number) => number
      }
      // Observed on volcengine/deepseek-v4.1-flash: 516,012 bytes -> 480,433 tokens.
      const estimate = plugin.inlineImageTokens(516_012)
      expect(estimate).toBeGreaterThan(480_433 * 0.98)
      expect(estimate).toBeLessThan(480_433 * 1.02)
    })

    test("a text-only route prices an image as its placeholder", async () => {
      const store = { readImageRequest: async () => ({ data: new Uint8Array(8), mediaType: "image/png" }) }
      const route = await adapter(store)
      // Pricing reads the resolved catalog; `listModels` is what resolves it.
      await route.listModels("octo-test")
      const pricing = route.imageRequestPricing("octo-test", "plain")!
      const [price] = pricing.priceImages([image(516_012)])
      expect(price!.visualTokens).toBe(0)
      expect(price!.text).toContain("does not accept image input")
    })

    test("the request target caps the longest edge and the encoded size", async () => {
      const target = (await adapter()).imageRequestTarget("octo-test", "reasoner", {
        width: 1440,
        height: 900,
        bytes: 516_012,
      })
      expect(target).toMatchObject({ width: 1024, height: 640, maxImageBytes: 150_000, imageTargetBytes: 150_000 })
      // 0.2 reads `maxBytes`; one adapter serves both runtimes.
      expect(target.maxBytes).toBe(150_000)
    })

    test("a request over the image budget answers IMAGE_OFFLOAD_REQUIRED", async () => {
      const plugin = (await import("../../../octo-model-bridge/index.js")) as {
        requiredImageOffload: (lengths: number[], budget: { maxImages: number; maxBytes: number }) => number
      }
      // Three 150 KB images: 600,000 base64 bytes and 3 occurrences over a
      // 2-image / 400,000-byte budget.
      expect(plugin.requiredImageOffload([200_000, 200_000, 200_000], { maxImages: 2, maxBytes: 400_000 })).toBe(1)
      expect(plugin.requiredImageOffload([200_000, 200_000], { maxImages: 2, maxBytes: 400_000 })).toBe(0)
      expect(plugin.requiredImageOffload([900_000], { maxImages: 2, maxBytes: 400_000 })).toBe(1)

      const store = {
        readImageRequest: async (ref: { bytes?: number }) => ({
          data: new Uint8Array(ref.bytes ?? 8),
          mediaType: "image/png",
        }),
      }
      const chunks: Array<Record<string, unknown>> = []
      for await (const chunk of (await adapter(store)).stream({
        provider: "octo-test",
        model: "reasoner",
        messages: [{ role: "user", content: [image(150_000), image(150_000), image(150_000)] }],
      })) {
        chunks.push(chunk)
      }
      expect(chunks).toEqual([
        {
          type: "finish",
          reason: {
            kind: "error",
            failure: {
              code: "IMAGE_OFFLOAD_REQUIRED",
              message: expect.stringContaining("image budget exceeded"),
              offloadImages: 1,
            },
          },
        },
      ])
    })

    test("an env override can lift the budget", async () => {
      process.env.OCTO_MODEL_BRIDGE_IMAGE_BUDGET_MAX_IMAGES = "0"
      process.env.OCTO_MODEL_BRIDGE_IMAGE_BUDGET_MAX_BASE64_BYTES = "0"
      try {
        const store = {
          readImageRequest: async (ref: { bytes?: number }) => ({
            data: new Uint8Array(ref.bytes ?? 8),
            mediaType: "image/png",
          }),
        }
        const chunks: Array<Record<string, unknown>> = []
        for await (const chunk of (await adapter(store)).stream({
          provider: "octo-test",
          model: "reasoner",
          messages: [{ role: "user", content: [image(150_000), image(150_000), image(150_000)] }],
        })) {
          chunks.push(chunk)
        }
        expect(chunks.some((chunk) => JSON.stringify(chunk).includes("IMAGE_OFFLOAD_REQUIRED"))).toBe(false)
      } finally {
        delete process.env.OCTO_MODEL_BRIDGE_IMAGE_BUDGET_MAX_IMAGES
        delete process.env.OCTO_MODEL_BRIDGE_IMAGE_BUDGET_MAX_BASE64_BYTES
      }
    })
  })
})
