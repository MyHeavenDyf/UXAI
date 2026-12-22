import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { Plugin } from "@/plugin"
import type { Provider } from "@/provider/provider"
import { ModelStatusProviders } from "../../src/model-status/providers"

const model = {
  id: "m1",
  providerID: "ascend",
  api: { id: "vendor/m1", url: "https://api.test/v1", npm: "@ai-sdk/openai-compatible" },
  headers: { "x-model": "m1" },
} as never

const info = {
  id: "ascend",
  name: "Ascend",
  source: "api",
  env: [],
  options: {},
  models: { m1: model },
} as never

function fakeProvider(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    list: () => Effect.succeed({ ascend: info }),
    probeEndpoint: () =>
      Effect.succeed({
        url: "https://api.test/v1/models",
        headers: { Authorization: "Bearer key", "x-model": "m1" },
        npm: "@ai-sdk/openai-compatible",
        requiresApiKey: true,
        hasApiKey: false,
      }),
    ...overrides,
  } as unknown as Provider.Interface
}

function fakePlugin(headers: Record<string, string>, fail = false) {
  return {
    trigger: (_name: string, _input: unknown, output: { headers: Record<string, string> }) =>
      fail
        ? Effect.die(new Error("plugin exploded"))
        : Effect.succeed({ headers: { ...output.headers, ...headers } }),
  } as unknown as Plugin.Interface
}

describe("ModelStatusProviders.listTargetsWith", () => {
  test("probe headers carry the chat.headers plugin output", async () => {
    const targets = await Effect.runPromise(
      ModelStatusProviders.listTargetsWith(
        fakeProvider(),
        fakePlugin({ "Ascend-Authorization": "Bearer ascend-token", uiplustoken: "ui-plus" }),
      ),
    )
    const headers = targets[0]?.endpoint?.headers ?? {}
    // provider 层解析出的 header 保留，插件注入的 header 叠加（与 llm.ts 顺序一致）
    expect(headers["Authorization"]).toBe("Bearer key")
    expect(headers["x-model"]).toBe("m1")
    expect(headers["Ascend-Authorization"]).toBe("Bearer ascend-token")
    expect(headers["uiplustoken"]).toBe("ui-plus")
    // 纯 header 鉴权的 provider 不能被误判成缺 key
    expect(targets[0]?.hasApiKey).toBe(true)
  })

  test("a plugin that throws must not break probing", async () => {
    const targets = await Effect.runPromise(
      ModelStatusProviders.listTargetsWith(fakeProvider(), fakePlugin({ "Ascend-Authorization": "x" }, true)),
    )
    const headers = targets[0]?.endpoint?.headers ?? {}
    expect(headers["Authorization"]).toBe("Bearer key")
    expect(headers["Ascend-Authorization"]).toBeUndefined()
    // 仍然按 provider 层解析出的鉴权头判断凭据
    expect(targets[0]?.hasApiKey).toBe(true)
  })

  test("without a plugin service the provider headers are used as-is", async () => {
    const targets = await Effect.runPromise(ModelStatusProviders.listTargetsWith(fakeProvider()))
    expect(targets[0]?.endpoint?.headers).toEqual({ Authorization: "Bearer key", "x-model": "m1" })
  })

  test("models without a resolvable endpoint stay unprobeable", async () => {
    const targets = await Effect.runPromise(
      ModelStatusProviders.listTargetsWith(fakeProvider({ probeEndpoint: () => Effect.succeed(undefined) })),
    )
    expect(targets[0]?.endpoint).toBeUndefined()
    expect(targets[0]?.hasApiKey).toBe(false)
  })
})
