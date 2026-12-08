import { beforeEach, describe, expect, test } from "bun:test"
import { getReasoningOptions, resolveModelVariant } from "../context/model-variant"
import {
  hasModelsApiToken,
  modelsApiHeaders,
  modelsApiListForProviders,
  modelsApiProviders,
  modelsApiThirdToken,
  modelsApiToken,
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
    ).toBeUndefined()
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

  test("forwards thirdToken from userInfo as the model authentication token", () => {
    localStorage.setItem("userInfo", JSON.stringify({ thirdToken: " third-token " }))

    expect(modelsApiThirdToken()).toBe("third-token")
    expect(modelsApiHeaders()["X-Auth-Token"]).toBe("third-token")
  })

  test("omits the account when userInfo is invalid", () => {
    localStorage.setItem("userInfo", "invalid JSON")
    expect(modelsApiHeaders()).not.toHaveProperty("x-opencode-w3-account")
  })
})
