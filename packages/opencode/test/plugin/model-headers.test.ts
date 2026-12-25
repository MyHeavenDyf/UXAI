import { describe, expect, test } from "bun:test"
import {
  configureModelsApi,
  configureModelsApiHeaders,
  ModelHeadersPlugin,
  modelRequestBody,
  modelsApiCatalog,
  modelsApiGeneration,
  modelsApiIdentity,
  parseModelsApi,
  parseModelsApiResult,
  redactModelsApiUrl,
} from "@/plugin/model-headers"
import { Schema } from "effect"
import { ModelsDev } from "@/provider/models"

test.each(
  [undefined, null, "3", "", true, {}, [], Number.NaN, Number.POSITIVE_INFINITY].map((sortOrder) => ({ sortOrder })),
)("invalid optional sort order %j does not invalidate a remote provider", (input) => {
  const catalog = parseModelsApi({
    content: {
      gateway: { id: "gateway", name: "Gateway", sortOrder: input.sortOrder, models: [{ id: "remote-model" }] },
    },
  })
  const provider = Schema.decodeUnknownSync(ModelsDev.Provider)(catalog.gateway)
  expect(provider.id).toBe("gateway")
  expect(provider.sortOrder).toBeUndefined()
  expect(provider.models["remote-model"].id).toBe("remote-model")
})

test.each([0, -1, 3])("preserves valid remote sort order %j", (sortOrder) => {
  const catalog = parseModelsApi({ gateway: { id: "gateway", name: "Gateway", sortOrder, models: {} } })
  expect(Schema.decodeUnknownSync(ModelsDev.Provider)(catalog.gateway).sortOrder).toBe(sortOrder)
})

test("normalizes array models from the remote catalog", () => {
  const catalog = parseModelsApi({
    content: {
      w3: {
        id: "w3",
        name: "W3",
        env: ["MODEL_API_KEY"],
        npm: "@ai-sdk/openai-compatible",
        api: "https://api.example.com/v1",
        models: [
          {
            id: "remote-only-model",
            name: "Remote only model",
            attachment: true,
            reasoning: false,
            temperature: true,
            tool_call: true,
            limit: { context: 128_000, output: 16_000 },
          },
        ],
      },
    },
  })

  expect((catalog.w3 as Record<string, unknown>).models).toEqual({
    "remote-only-model": expect.objectContaining({
      id: "remote-only-model",
      name: "Remote only model",
      release_date: "",
    }),
  })
})

test("classifies valid, explicit empty and invalid remote catalogs", () => {
  expect(parseModelsApiResult({ content: { gateway: { id: "gateway", models: {} } } }).kind).toBe("valid")
  expect(parseModelsApiResult({}).kind).toBe("explicit_empty")
  expect(parseModelsApiResult({ content: {} }).kind).toBe("explicit_empty")
  expect(parseModelsApiResult({ providers: {} }).kind).toBe("explicit_empty")
  expect(parseModelsApiResult("not-json").kind).toBe("invalid")
  expect(parseModelsApiResult(null).kind).toBe("invalid")
  expect(parseModelsApiResult({ code: 500, message: "unavailable" }).kind).toBe("invalid")
  expect(parseModelsApiResult({ data: { unexpected: true } }).kind).toBe("invalid")
  expect(parseModelsApiResult({ code: 500, message: "unavailable", content: {} }).kind).toBe("invalid")
})

test("excludes removed providers from the remote catalog", () => {
  expect(
    parseModelsApi({
      content: {
        opencode: { id: "opencode", name: "Octo AI", models: {} },
        bpit: { id: "bpit", name: "BPIT", models: {} },
      },
    }),
  ).toEqual({})
})

describe("model request body", () => {
  test("adds model network type and user account", () => {
    configureModelsApiHeaders({
      "x-opencode-models-api-source": "local",
      uiplustoken: "ui-plus-token",
      "x-opencode-w3-account": "j60099994",
    })

    expect(modelRequestBody({ model: "mimo-v2.5" }, true)).toEqual({
      model: "mimo-v2.5",
      isExternal: true,
      w3Account: "j60099994",
    })
  })

  test("defaults missing model network type to false", () => {
    expect(modelRequestBody({ model: "mimo-v2.5" })).toMatchObject({ isExternal: false })
  })

  test("captures login identity for model usage reporting and decodes the nickname", () => {
    configureModelsApiHeaders({
      "x-opencode-w3-account": "j60099994",
      "x-opencode-w3-user-id": "uuid~ajYwMDk5OTk0",
      "x-opencode-w3-user-name": encodeURIComponent("蒋轲"),
    })
    expect(modelsApiIdentity()).toEqual({
      account: "j60099994",
      userId: "uuid~ajYwMDk5OTk0",
      userName: "蒋轲",
    })
  })

  test("clears login identity when a request no longer carries it", () => {
    configureModelsApiHeaders({ "x-opencode-w3-account": "j60099994" })
    configureModelsApiHeaders({ "x-opencode-models-api-source": "local" })
    expect(modelsApiIdentity()).toBeUndefined()
  })
})

async function withModelsApi(
  handler: (request: Request) => Response | Promise<Response>,
  run: (url: string) => Promise<void>,
) {
  const server = Bun.serve({ port: 0, fetch: handler })
  try {
    await run(`http://127.0.0.1:${server.port}/models`)
  } finally {
    server.stop(true)
  }
}

describe("redactModelsApiUrl", () => {
  test("hides credentials, query and fragment", () => {
    const redacted = redactModelsApiUrl("https://user:secret@example.com/api/models?token=abc#frag")
    expect(redacted).not.toContain("secret")
    expect(redacted).not.toContain("user")
    expect(redacted).not.toContain("token=abc")
    expect(redacted).not.toContain("#frag")
    expect(redacted).toContain("example.com")
  })

  test("handles invalid URLs without throwing", () => {
    expect(redactModelsApiUrl("not a url")).toBe("<invalid-url>")
  })
})

describe("remote models catalog", () => {
  test("caches a successful catalog within the TTL", async () => {
    let calls = 0
    await withModelsApi(
      () => {
        calls++
        return Response.json({ content: { remote: { id: "remote", name: "Remote", models: {} } } })
      },
      async (url) => {
        configureModelsApi({ source: "http", url, token: crypto.randomUUID() })
        const first = await modelsApiCatalog()
        const second = await modelsApiCatalog()
        expect(first).toEqual(second)
        expect(Object.keys(first ?? {})).toContain("remote")
        expect(calls).toBe(1)
      },
    )
  })

  test("degrades to undefined when the remote catalog fails", async () => {
    await withModelsApi(
      () => new Response("unavailable", { status: 503 }),
      async (url) => {
        configureModelsApi({ source: "http", url, token: crypto.randomUUID() })
        expect(await modelsApiCatalog()).toBeUndefined()
      },
    )
  })

  test("same-account token renewal keeps the catalog generation, account changes do not", () => {
    const url = "https://example.com/catalog"
    try {
      configureModelsApi({ source: "http", url, token: "first", thirdToken: "third", account: "account-a" })
      const initial = modelsApiGeneration()
      configureModelsApi({ source: "http", url, token: "rotated", thirdToken: "third", account: "account-a" })
      expect(modelsApiGeneration()).toBe(initial)
      configureModelsApi({ source: "http", url, token: "rotated", thirdToken: "changed", account: "account-a" })
      expect(modelsApiGeneration()).toBe(initial + 1)
      configureModelsApi({ source: "http", url, token: "rotated", thirdToken: "changed", account: "account-b" })
      expect(modelsApiGeneration()).toBe(initial + 2)
      configureModelsApi({ source: "http", url, token: "other", thirdToken: "changed" })
      expect(modelsApiGeneration()).toBe(initial + 3)
    } finally {
      configureModelsApi({ source: "local" })
    }
  })

  test("identical config without an account is idempotent across repeated calls", () => {
    const url = "https://example.com/catalog-idempotent"
    try {
      configureModelsApi({ source: "http", url, token: "same-token" })
      const initial = modelsApiGeneration()
      for (let i = 0; i < 100; i++) configureModelsApi({ source: "http", url, token: "same-token" })
      expect(modelsApiGeneration()).toBe(initial)
      configureModelsApi({ source: "http", url, token: "changed-token" })
      expect(modelsApiGeneration()).toBe(initial + 1)
      configureModelsApi({ source: "http", url: "", token: "changed-token" })
      const emptyUrl = modelsApiGeneration()
      configureModelsApi({ source: "http", url: "", token: "changed-token" })
      expect(modelsApiGeneration()).toBe(emptyUrl)
      configureModelsApi({ source: "local", token: "same-token" })
      const local = modelsApiGeneration()
      for (let i = 0; i < 100; i++) configureModelsApi({ source: "local", token: "same-token" })
      expect(modelsApiGeneration()).toBe(local)
      configureModelsApi({ source: "local" })
      expect(modelsApiGeneration()).toBe(local + 1)
    } finally {
      configureModelsApi({ source: "local" })
    }
  })

  test("a config switch prevents the old response from overwriting the new catalog", async () => {
    const slow = Bun.serve({
      port: 0,
      fetch: async () => {
        await new Promise((resolve) => setTimeout(resolve, 120))
        return Response.json({ content: { old: { id: "old", name: "Old", models: {} } } })
      },
    })
    const fast = Bun.serve({
      port: 0,
      fetch: () => Response.json({ content: { fresh: { id: "fresh", name: "Fresh", models: {} } } }),
    })
    try {
      configureModelsApi({ source: "http", url: slow.url.toString(), token: `slow-${crypto.randomUUID()}` })
      const stale = modelsApiCatalog()
      configureModelsApi({ source: "http", url: fast.url.toString(), token: `fast-${crypto.randomUUID()}` })
      const fresh = await modelsApiCatalog()
      expect(Object.keys(fresh ?? {})).toContain("fresh")
      expect(await stale).toBeUndefined()
      const cached = await modelsApiCatalog()
      expect(cached).toEqual(fresh)
      expect(Object.keys(cached ?? {})).toContain("fresh")
    } finally {
      configureModelsApi({ source: "local" })
      slow.stop(true)
      fast.stop(true)
    }
  })

  test("does not refetch within the failure backoff window", async () => {
    let calls = 0
    await withModelsApi(
      () => {
        calls++
        return new Response("unavailable", { status: 503 })
      },
      async (url) => {
        configureModelsApi({ source: "http", url, token: crypto.randomUUID() })
        expect(await modelsApiCatalog()).toBeUndefined()
        expect(await modelsApiCatalog()).toBeUndefined()
        expect(calls).toBe(1)
      },
    )
  })

  test("does not cache an invalid 200 catalog response", async () => {
    let calls = 0
    await withModelsApi(
      () => {
        calls++
        return Response.json(calls === 1 ? { code: 500, message: "unavailable" } : { content: { ok: { id: "ok", models: {} } } })
      },
      async (url) => {
        configureModelsApi({ source: "http", url, token: crypto.randomUUID() })
        expect(await modelsApiCatalog()).toBeUndefined()
        expect(await modelsApiCatalog()).toBeUndefined()
        expect(calls).toBe(1)
      },
    )
  })

  test("aborts a slow remote catalog request after the timeout", async () => {
    await withModelsApi(
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        return Response.json({ content: {} })
      },
      async (url) => {
        const previous = process.env.OPENCODE_MODELS_API_TIMEOUT_MS
        process.env.OPENCODE_MODELS_API_TIMEOUT_MS = "50"
        try {
          configureModelsApi({ source: "http", url, token: crypto.randomUUID() })
          const startedAt = Date.now()
          const result = await modelsApiCatalog()
          expect(result).toBeUndefined()
          expect(Date.now() - startedAt).toBeLessThan(900)
        } finally {
          if (previous === undefined) delete process.env.OPENCODE_MODELS_API_TIMEOUT_MS
          else process.env.OPENCODE_MODELS_API_TIMEOUT_MS = previous
        }
      },
    )
  })
})

test("adds thirdToken to model conversation headers", async () => {
  configureModelsApiHeaders({
    "x-opencode-models-api-source": "local",
    "x-auth-token": "third-token",
  })
  const headers = {}
  const model = {
    providerID: "w3",
    id: "model",
    api: { id: "model" },
    headers: { "x-auth-token": "catalog-token" },
  }
  const hook = (await ModelHeadersPlugin(undefined as never))["chat.headers"]

  await hook?.(
    {
      model,
    } as never,
    { headers } as never,
  )

  expect(headers).toEqual({ "X-Auth-Token": "third-token" })
  expect(Object.keys(model.headers)).toEqual([])
})
