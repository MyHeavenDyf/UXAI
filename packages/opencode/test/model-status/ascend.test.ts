import { describe, expect, test } from "bun:test"
import { ModelStatusConfig } from "../../src/model-status/config"
import {
  ASCEND_REASON,
  ascendTargets,
  collectAscend,
  fetchAscendSummary,
  isAscendEndpoint,
  parseAscendSummary,
} from "../../src/model-status/ascend"
import { Redact } from "../../src/model-status/redact"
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

const tenantConfig = ModelStatusConfig.resolve({
  ascend: {
    inference_hosts: ["a.ascend.test", "b.ascend.test"],
    summary_url: "https://perf.ascend.test/api/perf-metrics/summary",
    data_scope: "tenant",
    data_scope_confirmed: true,
    min_samples: 20,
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

describe("Ascend origin isolation", () => {
  test("groups model lists, batches and response mapping per inference origin", async () => {
    const calls: string[][] = []
    const fetchImpl = (async (url: string) => {
      const names = new URL(url).searchParams.getAll("recent_model")
      calls.push(names)
      const originCall = calls.length
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            window_start: 10,
            window_end: 20,
            models: names.map((name) => ({
              model_name: name,
              avg_tps: name === "shared" ? (originCall === 1 ? 60 : 10) : name === "a-only" ? 40 : 20,
              success_rate: 99,
              sample_count: 100,
            })),
          },
        }),
        { status: 200 },
      )
    }) as FetchLike

    const targets = [
      target({ modelID: "a1", apiModelID: "shared", endpoint: "https://a.ascend.test/v1/models" }),
      target({ modelID: "a2", apiModelID: "a-only", endpoint: "https://a.ascend.test/v2/models" }),
      target({ modelID: "b1", apiModelID: "shared", endpoint: "https://b.ascend.test/v1/models" }),
      target({ modelID: "b2", apiModelID: "b-only", endpoint: "https://b.ascend.test/v1/models" }),
    ]
    const result = await collectAscend({ targets, config: tenantConfig, fetchImpl, now: () => 12345 })

    expect(calls).toHaveLength(2)
    expect(calls[0]!.sort()).toEqual(["a-only", "shared"])
    expect(calls[1]!.sort()).toEqual(["b-only", "shared"])
    // Same API model id on different origins must keep its own response.
    expect(result.get("ascend::a1")).toMatchObject({
      origin: "https://a.ascend.test",
      avgTps: 60,
      scope: "tenant",
      confidence: "high",
    })
    expect(result.get("ascend::a2")).toMatchObject({ origin: "https://a.ascend.test", avgTps: 40 })
    expect(result.get("ascend::b1")).toMatchObject({
      origin: "https://b.ascend.test",
      avgTps: 10,
      scope: "tenant",
      confidence: "high",
    })
    expect(result.get("ascend::b2")).toMatchObject({ origin: "https://b.ascend.test", avgTps: 20 })
  })

  test("one failed origin or batch does not affect other batches", async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      if (calls === 1) return new Response("denied", { status: 403 })
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            models: [
              { model_name: "a-two", avg_tps: 30 },
              { model_name: "b-one", avg_tps: 20 },
            ],
          },
        }),
        { status: 200 },
      )
    }) as FetchLike
    const result = await collectAscend({
      targets: [
        target({ modelID: "a1", apiModelID: "a-one", endpoint: "https://a.ascend.test/v1/models" }),
        target({ modelID: "a2", apiModelID: "a-two", endpoint: "https://a.ascend.test/v1/models" }),
        target({ modelID: "b1", apiModelID: "b-one", endpoint: "https://b.ascend.test/v1/models" }),
      ],
      config: { ...tenantConfig, maxModelsPerRequest: 1 },
      fetchImpl,
    })
    expect(calls).toBe(3)
    expect(result.has("ascend::a1")).toBe(false)
    expect(result.get("ascend::a2")?.avgTps).toBe(30)
    expect(result.get("ascend::b1")?.avgTps).toBe(20)
  })
})

describe("Ascend failure degradation", () => {
  test("handles 403 without throwing or applying evidence", async () => {
    const result = await collectAscend({
      targets: [target({ modelID: "a", apiModelID: "vendor/a", endpoint: "https://a.ascend.test/v1" })],
      config: tenantConfig,
      fetchImpl: (async () => new Response("forbidden", { status: 403 })) as FetchLike,
    })
    expect(result.size).toBe(0)
  })

  test("handles timeout without hanging or applying evidence", async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), {
          once: true,
        })
      })) as FetchLike
    const started = Date.now()
    const result = await collectAscend({
      targets: [target({ modelID: "a", apiModelID: "vendor/a", endpoint: "https://a.ascend.test/v1" })],
      config: { ...tenantConfig, timeoutMs: 10 },
      fetchImpl,
    })
    expect(result.size).toBe(0)
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  test("handles an empty model list without applying evidence", async () => {
    const result = await collectAscend({
      targets: [target({ modelID: "a", apiModelID: "vendor/a", endpoint: "https://a.ascend.test/v1" })],
      config: tenantConfig,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ success: true, data: { models: [] } }), { status: 200 })) as FetchLike,
    })
    expect(result.size).toBe(0)
  })
})

describe("Ascend scope and confidence", () => {
  test("tenant scope is only accepted after explicit confirmation", () => {
    const unconfirmed = ModelStatusConfig.resolve({
      ascend: {
        inference_hosts: ["a.ascend.test"],
        summary_url: "https://perf.ascend.test/summary",
        data_scope: "tenant",
      },
    }).ascend
    expect(unconfirmed.dataScope).toBe("unknown")
    expect(unconfirmed.dataScopeConfirmed).toBe(false)

    const confirmed = ModelStatusConfig.resolve({
      ascend: {
        inference_hosts: ["a.ascend.test"],
        summary_url: "https://perf.ascend.test/summary",
        data_scope: "tenant",
        data_scope_confirmed: true,
      },
    }).ascend
    expect(confirmed.dataScope).toBe("tenant")
    expect(confirmed.dataScopeConfirmed).toBe(true)

    expect(ModelStatusConfig.resolve(undefined).ascend.dataScope).toBe("unknown")
  })

  test("missing sample count never yields high confidence; small samples are low", async () => {
    const make = async (model: Record<string, unknown>) => {
      const result = await collectAscend({
        targets: [target({ modelID: "a", apiModelID: "vendor/a", endpoint: "https://a.ascend.test/v1" })],
        config: tenantConfig,
        fetchImpl: (async () =>
          new Response(JSON.stringify({ success: true, data: { models: [{ model_name: "vendor/a", avg_tps: 70, ...model }] } }), {
            status: 200,
          })) as FetchLike,
      })
      return result.get("ascend::a")!
    }
    expect((await make({})).confidence).toBe("medium")
    expect((await make({ sample_count: 5 })).confidence).toBe("low")
    expect((await make({ sample_count: 20 })).confidence).toBe("high")
    expect((await make({ sample_count: 5 })).speedGrade).toBeUndefined()
    expect((await make({ sample_count: 20 })).speedGrade).toBe("fast")
  })

  test("global and unknown scope never expose a deterministic speed grade", async () => {
    const run = async (scope: "global" | "unknown") => {
      const cfg = ModelStatusConfig.resolve({
        ascend: {
          inference_hosts: ["a.ascend.test"],
          summary_url: "https://perf.ascend.test/summary",
          data_scope: scope,
        },
      }).ascend
      const result = await collectAscend({
        targets: [target({ modelID: "a", apiModelID: "vendor/a", endpoint: "https://a.ascend.test/v1" })],
        config: cfg,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              success: true,
              data: { models: [{ model_name: "vendor/a", avg_tps: 100, sample_count: 100 }] },
            }),
            { status: 200 },
          )) as FetchLike,
      })
      return result.get("ascend::a")!
    }
    const global = await run("global")
    expect(global.scope).toBe("global")
    expect(global.confidence).toBe("low")
    expect(global.reasonCodes).toContain(ASCEND_REASON.globalScope)
    expect(global.speedGrade).toBeUndefined()

    const unknown = await run("unknown")
    expect(unknown.scope).toBe("unknown")
    expect(unknown.confidence).toBe("unknown")
    expect(unknown.reasonCodes).toContain(ASCEND_REASON.scopeUnknown)
    expect(unknown.speedGrade).toBeUndefined()
  })

  test("redacts Ascend secrets from config responses", () => {
    const input = {
      model_status: {
        ascend: {
          api_key: "sk-very-secret",
          headers: { Authorization: "Bearer secret-token", Cookie: "sid=secret", "X-Custom": "visible" },
          summary_url: "https://perf.ascend.test/summary?token=query-secret",
        },
      },
    }
    const output = Redact.config(input)
    expect(output.model_status.ascend.api_key).toBe("***")
    expect(output.model_status.ascend.headers?.Authorization).not.toContain("secret-token")
    expect(output.model_status.ascend.headers?.Cookie).not.toContain("secret")
    expect(output.model_status.ascend.headers?.["X-Custom"]).toBe("visible")
    expect(output.model_status.ascend.summary_url).not.toContain("query-secret")
    // never mutate the source config
    expect(input.model_status.ascend.api_key).toBe("sk-very-secret")
  })
  test("error messages never echo a secret-bearing summary URL", async () => {
    await expect(
      fetchAscendSummary({
        summaryUrl: "not a url?token=super-secret-token",
        apiModelNames: ["vendor/a"],
        timeoutMs: 10,
      }),
    ).rejects.toThrow("Invalid Ascend summary URL")
  })

})