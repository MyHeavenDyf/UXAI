import { describe, expect, test } from "bun:test"
import path from "path"
import { Effect } from "effect"
import { AppRuntime } from "../../src/effect/app-runtime"
import { Provider, type ProbeEndpoint } from "@/provider/provider"
import { ProviderID, ModelID } from "../../src/provider/schema"
import { WithInstance } from "../../src/project/with-instance"
import { tmpdir } from "../fixture/fixture"

const PROVIDER = "probe-endpoint"

async function withProject(config: Record<string, unknown>, fn: () => Promise<void>) {
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Bun.write(
        path.join(dir, "opencode.json"),
        JSON.stringify({ $schema: "https://opencode.ai/config.json", formatter: false, lsp: false, provider: { [PROVIDER]: config } }),
      )
    },
  })
  await WithInstance.provide({ directory: tmp.path, fn })
}

function endpoints() {
  return AppRuntime.runPromise(
    Effect.gen(function* () {
      const provider = yield* Provider.Service
      const info = yield* provider.getProvider(ProviderID.make(PROVIDER))
      const result: Record<string, ProbeEndpoint | undefined> = {}
      for (const model of Object.values(info.models)) {
        result[model.id] = yield* provider.probeEndpoint(model)
      }
      return result
    }),
  )
}

describe("Provider.probeEndpoint", () => {
  test("resolves baseURL, api key and headers exactly like a real call", async () => {
    await withProject(
      {
        npm: "@ai-sdk/openai-compatible",
        name: "Probe",
        options: {
          baseURL: "https://api.test/v1/",
          apiKey: "secret-key",
          headers: { "x-tenant": "acme" },
        },
        models: {
          m1: { name: "M1", headers: { "x-model": "m1" } },
        },
      },
      async () => {
        const result = await endpoints()
        const endpoint = result["m1"]
        expect(endpoint?.url).toBe("https://api.test/v1/models")
        expect(endpoint?.headers["Authorization"]).toBe("Bearer secret-key")
        expect(endpoint?.headers["x-tenant"]).toBe("acme")
        expect(endpoint?.headers["x-model"]).toBe("m1")
        expect(endpoint?.npm).toBe("@ai-sdk/openai-compatible")
        expect(endpoint?.hasApiKey).toBe(true)
        expect(endpoint?.requiresApiKey).toBe(false)
      },
    )
  })

  test("strips a full chat-completions base path before probing the model list", async () => {
    await withProject(
      {
        npm: "@ai-sdk/openai-compatible",
        name: "Probe",
        options: { baseURL: "https://gateway.test/v1/chat/completions", apiKey: "k" },
        models: { m1: { name: "M1" } },
      },
      async () => {
        const result = await endpoints()
        expect(result["m1"]?.url).toBe("https://gateway.test/v1/models")
      },
    )
  })

  test("resolves each model to its own endpoint when they differ", async () => {
    await withProject(
      {
        npm: "@ai-sdk/openai-compatible",
        name: "Probe",
        options: { apiKey: "k" },
        models: {
          m1: { name: "M1", provider: { api: "https://one.test/v1" } },
          m2: { name: "M2", provider: { api: "https://two.test/v2" } },
        },
      },
      async () => {
        const result = await endpoints()
        expect(result["m1"]?.url).toBe("https://one.test/v1/models")
        expect(result["m2"]?.url).toBe("https://two.test/v2/models")
      },
    )
  })

  test("a provider level baseURL wins over per-model api urls, exactly like real calls", async () => {
    await withProject(
      {
        npm: "@ai-sdk/openai-compatible",
        name: "Probe",
        options: { baseURL: "https://default.test/v1", apiKey: "k" },
        models: {
          m1: { name: "M1" },
          m2: { name: "M2", provider: { api: "https://override.test/v2" } },
        },
      },
      async () => {
        const result = await endpoints()
        expect(result["m1"]?.url).toBe("https://default.test/v1/models")
        expect(result["m2"]?.url).toBe("https://default.test/v1/models")
      },
    )
  })

  test("substitutes environment variables in the base url", async () => {
    process.env["PROBE_HOST"] = "env.test"
    try {
      await withProject(
        {
          npm: "@ai-sdk/openai-compatible",
          name: "Probe",
          options: { baseURL: "https://${PROBE_HOST}/v1", apiKey: "k" },
          models: { m1: { name: "M1" } },
        },
        async () => {
          const result = await endpoints()
          expect(result["m1"]?.url).toBe("https://env.test/v1/models")
        },
      )
    } finally {
      delete process.env["PROBE_HOST"]
    }
  })

  test("keeps an explicit authorization header instead of overwriting it", async () => {
    await withProject(
      {
        npm: "@ai-sdk/openai-compatible",
        name: "Probe",
        options: { baseURL: "https://api.test/v1", apiKey: "k", headers: { authorization: "Token abc" } },
        models: { m1: { name: "M1" } },
      },
      async () => {
        const result = await endpoints()
        expect(result["m1"]?.headers["authorization"]).toBe("Token abc")
        expect(result["m1"]?.headers["Authorization"]).toBeUndefined()
      },
    )
  })

  test("reports a missing api key for providers that require one", async () => {
    await withProject(
      {
        npm: "@ai-sdk/openai-compatible",
        name: "Probe",
        options: { baseURL: "https://api.test/v1", requires_api_key: true },
        models: { m1: { name: "M1" } },
      },
      async () => {
        const result = await endpoints()
        expect(result["m1"]?.requiresApiKey).toBe(true)
        expect(result["m1"]?.hasApiKey).toBe(false)
      },
    )
  })
})
