import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { getReasoningOptions, resolveModelVariant } from "../context/model-variant"
import {
  hasModelsApiToken,
  invalidateModelsApiCache,
  modelsApiHeaders,
  modelsApiListForProviders,
  modelsApiProviders,
  modelsApiThirdToken,
  modelsApiToken,
  publishModelsApi,
  publishedModelsApi,
  refreshModelsApi,
  registerModelsApiRefresh,
  updateModelsApiAuth,
} from "./models-api"

describe("modelsApiProviders", () => {
  test("inherits backend levels only when the remote variants field is missing, including refresh", () => {
    const backend = modelsApiProviders({ w3: { models: { legacy: { variants: {
      low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" },
    } } } } })
    const catalog = { w3: { models: { legacy: { reasoning: true } } } }
    const model = modelsApiListForProviders(catalog, backend)[0]
    expect(model.variants).toEqual(backend[0].models.legacy.variants)
    expect(getReasoningOptions(Object.keys(model.variants ?? {}))).toEqual([
      { label: "Low", variant: "low" }, { label: "High", variant: "high" },
    ])
    const refreshed = modelsApiProviders(catalog, backend)
    expect(refreshed[0].models.legacy.variants).toEqual(model.variants)
    expect(modelsApiListForProviders(catalog, refreshed)[0].variants).toEqual(model.variants)
  })

  test("explicit remote variants override backend levels, including empty and disabled-only lists", () => {
    const backend = modelsApiProviders({ w3: { models: {
      empty: { variants: { high: {} } },
      disabled: { variants: { low: {}, high: {} } },
      explicit: { variants: { low: {}, high: {}, max: {} } },
    } } })
    const catalog = { w3: { models: {
      empty: { variants: {} },
      disabled: { variants: { high: { disabled: true } } },
      explicit: { variants: { none: { thinking: { type: "disabled" } }, high: { thinking: { type: "enabled" } } } },
    } } }
    const refreshed = modelsApiProviders(catalog, backend)
    expect(refreshed[0].models.empty.variants).toEqual({})
    expect(refreshed[0].models.disabled.variants).toEqual({})
    expect(refreshed[0].models.explicit.variants).toEqual(catalog.w3.models.explicit.variants)
    expect(modelsApiListForProviders(catalog, backend).map((model) => model.variants)).toEqual(
      Object.values(refreshed[0].models).map((model) => model.variants),
    )
  })

  test("does not borrow backend variants from another model or provider", () => {
    const backend = modelsApiProviders({
      w3: { models: { other: { variants: { high: {} } } } },
      other: { models: { legacy: { variants: { low: {} } } } },
    })
    const catalog = { w3: { models: { legacy: { reasoning: true } } } }
    expect(modelsApiListForProviders(catalog, backend)[0].variants).toBeUndefined()
    expect(modelsApiProviders(catalog, backend)[0].models.legacy.variants).toBeUndefined()
  })

  test("removes disabled remote levels before menu selection and strips control fields", () => {
    const variants = {
      none: { thinking: { type: "disabled" } },
      low: { disabled: true, reasoningEffort: "low" },
      high: { disabled: false, thinking: { type: "enabled" } },
    }
    const catalog = { w3: { id: "w3", models: { model: { id: "model", reasoning: true, variants } } } }
    const providers = modelsApiProviders(catalog)
    const model = modelsApiListForProviders(catalog, providers)[0]
    expect(providers[0].models.model.variants).toEqual({
      none: { thinking: { type: "disabled" } },
      high: { thinking: { type: "enabled" } },
    })
    expect(model.variants).toEqual(providers[0].models.model.variants)
    expect(getReasoningOptions(Object.keys(model.variants ?? {}))).toEqual([
      { label: "Off", variant: "none" },
      { label: "High", variant: "high" },
    ])
    expect(
      resolveModelVariant({ variants: Object.keys(model.variants ?? {}), selected: "low", configured: undefined }),
    ).toBe("none")
    expect(variants.low.disabled).toBe(true)
    expect(variants.high.disabled).toBe(false)
  })

  test("keeps missing and empty remote variant configurations distinct", () => {
    const provider = modelsApiProviders({
      w3: {
        models: {
          legacy: { reasoning: true },
          empty: { reasoning: true, variants: {} },
          disabled: { reasoning: true, variants: { high: { disabled: true } } },
        },
      },
    })[0]
    expect(provider.models.legacy.variants).toBeUndefined()
    expect(provider.models.empty.variants).toEqual({})
    expect(provider.models.disabled.variants).toEqual({})
    expect(getReasoningOptions(Object.keys(provider.models.disabled.variants ?? {}))).toEqual([])
  })

  test("preserves catalog provider and model order regardless of connected provider order", () => {
    const catalog = {
      z: { name: "Zulu", models: { z: { name: "Zulu" }, a: { name: "Alpha" } } },
      a: { name: "Alpha", models: { b: { name: "Beta" } } },
    }
    expect(modelsApiListForProviders(catalog, modelsApiProviders(catalog).toReversed())
      .map((model) => `${model.provider.id}/${model.id}`)).toEqual(["z/z", "z/a", "a/b"])
  })

  test("preserves provider sorting metadata without changing other options", () => {
    const result = modelsApiProviders({
      ranked: { name: "Ranked", sortOrder: 0, requires_api_key: true, models: {} },
      missing: { name: "Missing", models: {} },
      invalid: { name: "Invalid", sortOrder: Number.NaN, models: {} },
    })
    expect(result[0].options).toEqual({ sortOrder: 0, requires_api_key: true, api_key_configured: false })
    expect(result[1].options.sortOrder).toBeUndefined()
    expect(result[2].options.sortOrder).toBeUndefined()
  })

  test("requires an explicitly configured API key only when requested by the catalog", () => {
    const result = modelsApiProviders({
      paid: { id: "paid", name: "Paid", requires_api_key: true, models: {} },
      free: { id: "free", name: "Free", models: {} },
    })
    expect(result[0].options).toMatchObject({ requires_api_key: true, api_key_configured: false })
    expect(result[1].options.requires_api_key).toBeUndefined()
  })
  test("converts remote provider arrays into app provider models", () => {
    const result = modelsApiProviders({
      w3: {
        id: "w3",
        name: "Octo AI",
        api: "http://octoai-llm.ucd.huawei.com/v1",
        npm: "@ai-sdk/openai-compatible",
        title_model: [" missing ", " GLM-V5_1 "],
        models: [
          {
            id: "GLM-V5_1",
            name: "GLM V5.1",
            isExternal: true,
            defaultDisabled: true,
            release_date: "2025-01-01",
            attachment: true,
            reasoning: false,
            temperature: true,
            tool_call: true,
            limit: { context: 128_000, output: 128_000 },
          },
        ],
      },
      xiaomi: {
        id: "xiaomi",
        name: "Xiaomi",
        api: "https://api.xiaomimimo.com/v1",
        npm: "@ai-sdk/openai-compatible",
        models: {
          "mimo-v2.5": {
            id: "mimo-v2.5",
            name: "MiMo V2.5",
            release_date: "2025-01-01",
            attachment: false,
            reasoning: true,
            temperature: true,
            tool_call: true,
            limit: { context: 128_000, output: 16_000 },
          },
        },
      },
    })

    expect(result).toHaveLength(2)
    expect(result[0].id).toBe("w3")
    expect(result[0].source).toBe("remote")
    expect(result[0].title_model).toEqual(["missing", "GLM-V5_1"])
    expect(result[0].models["GLM-V5_1"]).toMatchObject({
      id: "GLM-V5_1",
      providerID: "w3",
      isExternal: true,
      defaultDisabled: true,
      api: {
        url: "http://octoai-llm.ucd.huawei.com/v1",
        npm: "@ai-sdk/openai-compatible",
      },
      capabilities: {
        attachment: true,
        reasoning: false,
        temperature: true,
        toolcall: true,
      },
      limit: { context: 128_000, output: 128_000 },
    })
    expect(result[1]).toMatchObject({
      id: "xiaomi",
      source: "remote",
      options: { baseURL: "https://api.xiaomimimo.com/v1" },
    })
    expect(result[1].models["mimo-v2.5"].api.url).toBe("https://api.xiaomimimo.com/v1")
  })

  test("excludes removed providers from remote catalogs", () => {
    expect(
      modelsApiProviders({
        opencode: { id: "opencode", name: "Octo AI", models: {} },
        bpit: { id: "bpit", name: "BPIT", models: {} },
      }),
    ).toEqual([])
  })
})

describe("modelsApiHeaders", () => {
  beforeEach(() => localStorage.clear())

  test("reads the latest token value from storage", () => {
    expect(hasModelsApiToken()).toBe(false)
    localStorage.setItem("uiplusToken", " old-token ")
    expect(modelsApiToken()).toBe("old-token")
    localStorage.setItem("uiplusToken", "new-token")
    expect(modelsApiToken()).toBe("new-token")
  })

  test("includes the account from userInfo for the local server", () => {
    localStorage.setItem("userInfo", JSON.stringify({ account: " j60099994 " }))
    expect(modelsApiHeaders()["x-opencode-w3-account"]).toBe("j60099994")
  })

  test("forwards the login identity used by backend model usage reporting", () => {
    localStorage.setItem(
      "userInfo",
      JSON.stringify({ userId: " uuid~ajYwMDk5OTk0 ", nickName: " 蒋轲 " }),
    )
    expect(modelsApiHeaders()["x-opencode-w3-user-id"]).toBe("uuid~ajYwMDk5OTk0")
    expect(modelsApiHeaders()["x-opencode-w3-user-name"]).toBe(encodeURIComponent("蒋轲"))
  })

  test("forwards thirdToken from userInfo as the model authentication token", () => {
    localStorage.setItem("userInfo", JSON.stringify({ thirdToken: " third-token " }))

    expect(modelsApiThirdToken()).toBe("third-token")
    expect(modelsApiHeaders()["X-Auth-Token"]).toBe("third-token")
  })

  test("omits the account when userInfo is invalid", () => {
    localStorage.setItem("userInfo", "invalid JSON")
    expect(modelsApiHeaders()).not.toHaveProperty("x-opencode-w3-account")
    expect(modelsApiHeaders()).not.toHaveProperty("x-opencode-w3-user-id")
    expect(modelsApiHeaders()).not.toHaveProperty("x-opencode-w3-user-name")
  })
})

describe("models-api account isolation and cache", () => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const catalog = (token: string, durationMs = 24) => ({
    w3: {
      id: "w3",
      name: "Octo AI",
      reauth_after_ms: durationMs,
      models: { model: { id: "model", headers: { uiplustoken: token } } },
    },
  })

  const modelToken = (models: Awaited<ReturnType<typeof refreshModelsApi>>) => {
    const providerModels = models.w3?.models
    if (!providerModels || Array.isArray(providerModels)) return
    return providerModels.model?.headers?.uiplustoken
  }

  const useFetch = (handler: (url: string, init?: RequestInit) => Promise<unknown> | unknown) => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const value = await handler(String(input), init)
      return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } })
    }) as typeof fetch
  }

  beforeEach(() => {
    localStorage.clear()
    invalidateModelsApiCache()
    localStorage.setItem("opencode.modelsApiUrl", "http://models.test/api.json")
    localStorage.setItem("uiplusToken", "token-a")
    globalThis.fetch = originalFetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    invalidateModelsApiCache()
  })

  test("logout invalidation clears the published catalog and pending signature", async () => {
    useFetch(() => catalog("token-a"))
    const first = await refreshModelsApi()
    expect(publishedModelsApi()).toBeDefined()
    invalidateModelsApiCache()
    expect(publishedModelsApi()).toBeUndefined()

    let calls = 0
    const off = registerModelsApiRefresh(() => { calls++ })
    try {
      await publishModelsApi(first)
      expect(calls).toBe(1)
    } finally {
      off()
    }
  })

  test("an old account response cannot overwrite the new account catalog", async () => {
    const pending: Array<() => void> = []
    useFetch((_url, init) => {
      const token = init?.headers && (init.headers as Record<string, string>).uiplustoken
      return new Promise((resolve) => {
        pending.push(() => resolve(catalog(token ?? "")))
      })
    })

    const oldRequest = refreshModelsApi()
    localStorage.setItem("uiplusToken", "token-b")
    invalidateModelsApiCache()
    const newRequest = refreshModelsApi()
    expect(pending).toHaveLength(2)
    pending[1]()
    const resolved = await newRequest
    expect(modelToken(resolved)).toBe("token-b")
    pending[0]()
    await expect(oldRequest).rejects.toThrow("模型目录请求已过期")
    expect(modelToken(publishedModelsApi() ?? {})).toBe("token-b")
  })

  test("token renewal updates model auth headers", async () => {
    useFetch((_url, init) => {
      const token = (init?.headers as Record<string, string>).uiplustoken
      return catalog(token)
    })
    const before = await refreshModelsApi()
    expect(modelToken(before)).toBe("token-a")
    localStorage.setItem("uiplusToken", "token-b")
    const after = await refreshModelsApi()
    expect(modelToken(after)).toBe("token-b")
  })

  test("reauth_after_ms changes do not republish the model providers", async () => {
    let calls = 0
    const off = registerModelsApiRefresh(() => { calls++ })
    try {
      await publishModelsApi(catalog("token-a", 24))
      expect(calls).toBe(1)
      await publishModelsApi(catalog("token-a", 72))
      expect(calls).toBe(1)
      expect(publishedModelsApi()?.w3?.reauth_after_ms).toBe(72)
    } finally {
      off()
    }
  })

  test("a failed publication leaves the same catalog publishable again", async () => {
    let calls = 0
    let fail = true
    const off = registerModelsApiRefresh(() => {
      calls++
      if (fail) throw new Error("listener failed")
    })
    try {
      await expect(publishModelsApi(catalog("token-a"))).rejects.toThrow("listener failed")
      fail = false
      await publishModelsApi(catalog("token-a"))
      expect(calls).toBe(2)
    } finally {
      off()
    }
  })

  test("concurrent fetches for the same identity are deduplicated", async () => {
    let calls = 0
    useFetch(() => {
      calls++
      return catalog("token-a")
    })
    const [first, second] = await Promise.all([refreshModelsApi(), refreshModelsApi()])
    expect(calls).toBe(1)
    expect(modelToken(first)).toBe("token-a")
    expect(modelToken(second)).toBe("token-a")
  })

  test("ten concurrent refreshes perform one HTTP request and one publication", async () => {
    let calls = 0
    let publishes = 0
    useFetch(() => {
      calls++
      return catalog("token-a")
    })
    const off = registerModelsApiRefresh(() => { publishes++ })
    try {
      const results = await Promise.all(Array.from({ length: 10 }, () => refreshModelsApi()))
      expect(calls).toBe(1)
      expect(publishes).toBe(1)
      expect(results).toHaveLength(10)
    } finally {
      off()
    }
  })

  test("refreshing an unchanged catalog does not republish providers", async () => {
    let publishes = 0
    useFetch(() => catalog("token-a"))
    const off = registerModelsApiRefresh(() => { publishes++ })
    try {
      await refreshModelsApi()
      await refreshModelsApi()
      expect(publishes).toBe(1)
    } finally {
      off()
    }
  })

  test("a failed refresh publication does not poison the next refresh", async () => {
    let publishes = 0
    let fail = true
    useFetch(() => catalog("token-a"))
    const off = registerModelsApiRefresh(() => {
      publishes++
      if (fail) throw new Error("publish failed")
    })
    try {
      await expect(refreshModelsApi()).rejects.toThrow("publish failed")
      fail = false
      await refreshModelsApi()
      expect(publishes).toBe(2)
      expect(publishedModelsApi()).toBeDefined()
    } finally {
      off()
    }
  })

  test("account switch does not wait for the old request and old cleanup cannot clear the new task", async () => {
    const pending: Array<{ token: string; resolve: (value: unknown) => void }> = []
    useFetch((_url, init) => {
      const token = (init?.headers as Record<string, string>).uiplustoken
      return new Promise((resolve) => pending.push({ token, resolve }))
    })
    let publishes = 0
    const off = registerModelsApiRefresh((models) => {
      publishes++
      expect(models.w3?.models && !Array.isArray(models.w3.models) ? models.w3.models.model?.headers?.uiplustoken : undefined)
        .toBe("token-b")
    })
    try {
      const oldRequest = refreshModelsApi()
      expect(pending.map((item) => item.token)).toEqual(["token-a"])
      localStorage.setItem("uiplusToken", "token-b")
      invalidateModelsApiCache()
      const newRequest = refreshModelsApi()
      expect(pending.map((item) => item.token)).toEqual(["token-a", "token-b"])
      pending[1].resolve(catalog("token-b"))
      await expect(newRequest).resolves.toBeDefined()
      expect(publishes).toBe(1)
      pending[0].resolve(catalog("token-a"))
      await expect(oldRequest).rejects.toThrow("模型目录请求已过期")
      expect(modelToken(publishedModelsApi() ?? {})).toBe("token-b")
    } finally {
      off()
    }
  })

  test("token renewal prevents an older in-flight refresh from publishing old credentials", async () => {
    const pending: Array<{ token: string; resolve: (value: unknown) => void }> = []
    useFetch((_url, init) => {
      const token = (init?.headers as Record<string, string>).uiplustoken
      return new Promise((resolve) => pending.push({ token, resolve }))
    })
    const oldRequest = refreshModelsApi()
    localStorage.setItem("uiplusToken", "token-b")
    const newRequest = refreshModelsApi()
    pending[1].resolve(catalog("token-b"))
    await expect(newRequest).resolves.toBeDefined()
    pending[0].resolve(catalog("token-a"))
    await expect(oldRequest).rejects.toThrow("模型目录请求已过期")
    expect(modelToken(publishedModelsApi() ?? {})).toBe("token-b")
  })

  test("token renewal updates published auth headers even when the full catalog refresh fails", async () => {
    useFetch((_url, init) => catalog((init?.headers as Record<string, string>).uiplustoken))
    await refreshModelsApi()
    localStorage.setItem("uiplusToken", "token-b")
    await updateModelsApiAuth("token-b")
    expect(modelToken(publishedModelsApi() ?? {})).toBe("token-b")

    useFetch(() => {
      throw new Error("catalog unavailable")
    })
    await expect(refreshModelsApi()).rejects.toThrow("catalog unavailable")
    expect(modelToken(publishedModelsApi() ?? {})).toBe("token-b")
  })
})
