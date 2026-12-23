import { describe, expect, test } from "bun:test"
import { ModelStatusConfig } from "../../src/model-status/config"
import {
  ASCEND_REASON,
  ascendTargets,
  collectAscend,
  isAscendEndpoint,
  parseAscendSummary,
} from "../../src/model-status/ascend"
import type { ProbeTarget } from "../../src/model-status/health"
import type { FetchLike } from "../../src/model-status/probe"

function target(input: {
  providerID?: string
  modelID: string
  apiModelID?: string
  endpoint: string
}): ProbeTarget {
  const providerID = input.providerID ?? "ascend"
  return {
    providerID,
    modelID: input.modelID,
    apiModelID: input.apiModelID ?? input.modelID,
    modelKey: `${providerID}::${encodeURIComponent(input.modelID)}`,
    npm: "@ai-sdk/openai-compatible",
    endpoint: { url: input.endpoint, headers: {} },
    requiresApiKey: false,
    hasApiKey: false,
  }
}

const config = ModelStatusConfig.resolve({
  ascend: {
    inference_hosts: ["models.ascend.huawei.com"],
    summary_url: "https://models.ascend.huawei.com/api/perf-metrics/summary",
    data_scope: "global",
  },
}).ascend

describe("Ascend endpoint identification", () => {
  test("uses exact hostname matching and rejects invalid URLs", () => {
    expect(isAscendEndpoint("https://models.ascend.huawei.com/v1/models", ["models.ascend.huawei.com"])).toBe(true)
    expect(isAscendEndpoint("https://MODELS.ASCEND.HUAWEI.COM/v1/models", ["models.ascend.huawei.com"])).toBe(true)
    expect(isAscendEndpoint("https://not-ascend.example.com/v1/models", ["models.ascend.huawei.com"])).toBe(false)
    expect(isAscendEndpoint("https://models.ascend.huawei.com.evil/v1/models", ["models.ascend.huawei.com"])).toBe(false)
    expect(isAscendEndpoint("not a url", ["models.ascend.huawei.com"])).toBe(false)
  })

  test("normalizes configured hostnames", () => {
    const resolved = ModelStatusConfig.resolve({
      ascend: { inference_hosts: [" Models.Ascend.Huawei.COM ", "", "models.ascend.huawei.com"] },
    }).ascend
    expect(resolved.inferenceHosts).toEqual(["models.ascend.huawei.com"])
  })

  test("selects targets by resolved endpoint, not provider or model name", () => {
    const targets = [
      target({ modelID: "a", endpoint: "https://models.ascend.huawei.com/v1/models" }),
      target({ modelID: "b", endpoint: "https://other.example.com/v1/models" }),
      target({ providerID: "other", modelID: "c", endpoint: "https://models.ascend.huawei.com/v2/models" }),
    ]
    expect(ascendTargets(targets, config).map((item) => item.modelID)).toEqual(["a", "c"])
  })
})

describe("Ascend summary parsing", () => {
  test("uses per-model fields and the latest recent series point, never summary", () => {
    const parsed = parseAscendSummary({
      success: true,
      data: {
        summary: { avg_latency_ms: 99999, success_rate: 1, avg_tps: 1 },
        window_start: 100,
        window_end: 200,
        models: [
          {
            model_name: "deepseek-v4.1-flash",
            avg_latency_ms: 25207,
            success_rate: 99.95,
            avg_tps: 55.71,
            recent_success_series: [
              { ts: 200, success_rate: 99.5 },
              { ts: 100, success_rate: 99.99 },
            ],
          },
        ],
      },
    })
    expect(parsed.windowStart).toBe(100)
    expect(parsed.windowEnd).toBe(200)
    expect(parsed.models.get("deepseek-v4.1-flash")).toEqual({
      modelName: "deepseek-v4.1-flash",
      avgLatencyMs: 25207,
      successRate: 99.95,
      avgTps: 55.71,
      recentSuccessRate: 99.5,
      sampleCount: undefined,
    })
    expect(parsed.models.get("deepseek-v4.1-flash")?.successRate).not.toBe(1)
  })

  test("rejects an explicit success=false response", () => {
    expect(() => parseAscendSummary({ success: false, data: { models: [] } })).toThrow()
  })
})

describe("Ascend collection", () => {
  test("batches models and maps API model ids onto model keys", async () => {
    const urls: string[] = []
    const fetchImpl = (async (url: string) => {
      urls.push(url)
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            window_start: 10,
            window_end: 20,
            models: [
              { model_name: "vendor/a", avg_tps: 60, success_rate: 99.9, avg_latency_ms: 1200 },
              { model_name: "vendor/c", avg_tps: 40, success_rate: 98, avg_latency_ms: 2500 },
              { model_name: "unknown/model", avg_tps: 1, success_rate: 1, avg_latency_ms: 1 },
            ],
          },
        }),
        { status: 200 },
      )
    }) as FetchLike

    const targets = [
      target({ modelID: "a", apiModelID: "vendor/a", endpoint: "https://models.ascend.huawei.com/v1/models" }),
      target({ modelID: "b", apiModelID: "vendor/b", endpoint: "https://other.example.com/v1/models" }),
      target({ modelID: "c", apiModelID: "vendor/c", endpoint: "https://models.ascend.huawei.com/v2/models" }),
    ]
    const result = await collectAscend({
      targets,
      config,
      fetchImpl,
      now: () => 12345,
    })

    expect(urls).toHaveLength(1)
    const url = new URL(urls[0]!)
    expect(url.searchParams.getAll("recent_model").sort()).toEqual(["vendor/a", "vendor/c"])
    expect([...result.keys()].sort()).toEqual(["ascend::a", "ascend::c"])
    const evidence = result.get("ascend::a")!
    expect(evidence.avgTps).toBe(60)
    expect(evidence.successRate).toBe(99.9)
    expect(evidence.fetchedAt).toBe(12345)
    expect(evidence.scope).toBe("global")
    expect(evidence.confidence).toBe("low")
    expect(evidence.reasonCodes).toContain(ASCEND_REASON.globalScope)
  })

  test("does not request non-Ascend targets or use summary values", async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response(JSON.stringify({ success: true, data: { models: [] } }), { status: 200 })
    }) as FetchLike
    const result = await collectAscend({
      targets: [target({ modelID: "b", endpoint: "https://other.example.com/v1/models" })],
      config,
      fetchImpl,
    })
    expect(calls).toBe(0)
    expect(result.size).toBe(0)
  })

  test("keeps other batches when one request fails", async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      if (calls === 1) return new Response("no", { status: 500 })
      return new Response(
        JSON.stringify({ success: true, data: { models: [{ model_name: "vendor/b", avg_tps: 10 }] } }),
        { status: 200 },
      )
    }) as FetchLike
    const result = await collectAscend({
      targets: [
        target({ modelID: "a", apiModelID: "vendor/a", endpoint: "https://models.ascend.huawei.com/v1/models" }),
        target({ modelID: "b", apiModelID: "vendor/b", endpoint: "https://models.ascend.huawei.com/v1/models" }),
      ],
      config: { ...config, maxModelsPerRequest: 1 },
      fetchImpl,
    })
    expect(calls).toBe(2)
    expect(result.has("ascend::a")).toBe(false)
    expect(result.get("ascend::b")?.avgTps).toBe(10)
  })
})
