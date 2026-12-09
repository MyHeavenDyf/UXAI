import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { ProviderID } from "@/provider/schema"
import { tmpdir } from "../fixture/fixture"
import { parseModelsApi } from "@/plugin/model-headers"
import { ModelsDev } from "@/provider/models"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { generateText } from "ai"

function catalog(model: Record<string, unknown>) {
  return Schema.decodeUnknownSync(ModelsDev.Provider)(
    parseModelsApi({
      content: {
        w3: {
          id: "w3",
          name: "Octo",
          npm: "@ai-sdk/openai-compatible",
          env: ["W3_KEY"],
          api: "https://example.com/v1",
          models: [{ id: "GLM-V5_1", name: "GLM V5.1", reasoning: true, ...model }],
        },
      },
    }).w3,
  )
}

const customVariantCases: {
  name: string
  variants?: Record<string, Record<string, unknown>>
  levels: string[]
}[] = [
  {
    name: "explicit levels",
    variants: { none: { thinking: { type: "disabled" } }, high: { thinking: { type: "enabled" } } },
    levels: ["none", "high"],
  },
  { name: "empty allowlist", variants: {}, levels: [] },
  { name: "disabled only", variants: { high: { disabled: true } }, levels: [] },
  { name: "legacy without variants", variants: undefined, levels: ["low", "medium", "high"] },
]

test.each(customVariantCases)(
  "UI custom model uses $name without adding unconfigured levels",
  async ({ variants, levels }) => {
    await using tmp = await tmpdir({
      config: {
        provider: {
          "custom-reasoning-allowlist": {
            npm: "@ai-sdk/openai-compatible",
            env: [],
            options: { apiKey: "test-key", __octo_custom_provider: true },
            models: {
              "reasoning-model": {
                name: "Reasoning Model",
                reasoning: true,
                limit: { context: 128000, output: 16000 },
                ...(variants !== undefined ? { variants } : {}),
              },
            },
          },
        },
      },
    })
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const providers = await AppRuntime.runPromise(
          Effect.gen(function* () {
            return yield* (yield* Provider.Service).list()
          }),
        )
        expect(providers[ProviderID.make("custom-reasoning-allowlist")].models["reasoning-model"].variants).toEqual(
          variants === undefined
            ? {
                low: { reasoningEffort: "low" },
                medium: { reasoningEffort: "medium" },
                high: { reasoningEffort: "high" },
              }
            : Object.fromEntries(Object.entries(variants).filter(([level]) => levels.includes(level))),
        )
      },
    })
  },
)

test("remote catalog preserves explicit reasoning variants through decoding and conversion", () => {
  const variants = {
    none: { reasoningEffort: "none" },
    high: { reasoningEffort: "high", thinking: { budgetTokens: 16000 } },
    xhigh: { reasoningEffort: "xhigh" },
  }
  const provider = catalog({ variants })
  expect(provider.models["GLM-V5_1"].variants).toEqual(variants)
  const model = Provider.fromModelsDevProvider(provider, "remote").models["GLM-V5_1"]
  expect(model.variants).toEqual(variants)
  expect(model.capabilities.reasoning).toBe(true)
})

test("explicit remote variants are authoritative, including disabled and empty lists", () => {
  const provider = catalog({
    id: "other-reasoning",
    variants: {
      high: { reasoningEffort: "high", disabled: false },
      low: { reasoningEffort: "low", disabled: true },
    },
  })
  const model = Provider.fromModelsDevProvider(provider, "remote").models["other-reasoning"]
  expect(model.variants).toEqual({ high: { reasoningEffort: "high" } })
  expect(
    Provider.fromModelsDevProvider(catalog({ id: "other-reasoning", variants: {} }), "remote").models["other-reasoning"]
      .variants,
  ).toEqual({})
})

test("legacy remote catalogs retain the existing variant inference", () => {
  expect(catalog({}).models["GLM-V5_1"].variants).toBeUndefined()
  expect(Provider.fromModelsDevProvider(catalog({}), "remote").models["GLM-V5_1"].variants).toEqual({})
  expect(
    Provider.fromModelsDevProvider(catalog({ id: "other-reasoning" }), "remote").models["other-reasoning"].variants,
  ).toEqual({
    low: { reasoningEffort: "low" },
    medium: { reasoningEffort: "medium" },
    high: { reasoningEffort: "high" },
  })
})

test("invalid remote variant shapes fail validation", () => {
  expect(() => catalog({ variants: { high: "high" } })).toThrow()
})

test("local catalog exposes only the configured reasoning levels", async () => {
  const provider = Provider.fromModelsDevProvider(
    Schema.decodeUnknownSync(ModelsDev.Provider)(
      (await Bun.file(new URL("../../api.json", import.meta.url)).json()).w3,
    ),
    "api",
  )
  expect(
    Object.fromEntries(Object.values(provider.models).map((model) => [model.id, Object.keys(model.variants ?? {})])),
  ).toEqual({
    "DeepSeek-V4-Flash": ["none", "low", "high", "max"],
    "DeepSeek-V4-Flash-0731": ["none", "low", "high", "max"],
    "GLM-V5": ["none", "high"],
    "GLM-V5_1": ["none", "high"],
    "GLM-V5_2": ["none", "high", "max"],
    "GLM-V5_3": ["low", "high", "max"],
    "GLM-V5-WB": ["none", "high"],
  })
  await Promise.all(
    Object.values(provider.models).map(async (model) => {
      expect(model.capabilities.reasoning).toBe(true)
      expect(model.capabilities.interleaved).toEqual({ field: "reasoning_content" })
      await Promise.all(
        Object.entries(model.variants ?? {}).map(async ([level, options]) => {
          const requests: Record<string, unknown>[] = []
          const sdk = createOpenAICompatible({
            name: "w3",
            baseURL: "https://example.invalid/v1",
            fetch: Object.assign(
              async (_url: URL | RequestInfo, init?: RequestInit) => {
                requests.push(JSON.parse(String(init?.body)))
                return Response.json({
                  id: "test",
                  object: "chat.completion",
                  created: 0,
                  model: model.id,
                  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
                })
              },
              { preconnect: fetch.preconnect },
            ),
          })
          await generateText({
            model: sdk.chatModel(model.id),
            prompt: "hello",
            providerOptions: ProviderTransform.providerOptions(model, options),
          })
          expect(requests).toHaveLength(1)
          expect(requests[0].thinking).toEqual({ type: level === "none" ? "disabled" : "enabled" })
          expect(requests[0].reasoning_effort).toBe(options.reasoningEffort)
          expect(requests[0]).not.toHaveProperty("extra_body")
        }),
      )
    }),
  )
})
