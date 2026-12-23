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
  test("normalizes Unix-second timestamps to epoch ms and uses per-model fields", () => {
    const parsed = parseAscendSummary({
      success: true,
      data: {
        summary: { avg_latency_ms: 99999, success_rate: 1, avg_tps: 1 },
        window_start: 1797904800,
        window_end: 1797988249,
        models: [
          {
            model_name: "deepseek-v4.1-flash",
            avg_latency_ms: 25207,
            success_rate: 99.95,
            avg_tps: 55.71,
            recent_success_series: [
              { ts: 1797988249, success_rate: 99.5 },
              { ts: 1797904800, success_rate: 99.99 },
            ],
          },
        ],
      },
    })
    expect(parsed.windowStart).toBe(1797904800000)
    expect(parsed.windowEnd).toBe(1797988249000)
    expect(parsed.models.get("deepseek-v4.1-flash")).toEqual({
      modelName: "deepseek-v4.1-flash",
      avgLatencyMs: 25207,
      successRate: 99.95,
      avgTps: 55.71,
      recentSuccessRate: 99.5,
      recentSuccessSeries: [
        { at: 1797904800000, successRate: 99.99 },
        { at: 1797988249000, successRate: 99.5 },
      ],
      sampleCount: undefined,
      successSampleCount: undefined,
      tpsSampleCount: undefined,
    })
    expect(parsed.models.get("deepseek-v4.1-flash")?.successRate).not.toBe(1)
  })

  test("normalizes a fresh real Unix-second window without shifting it into the past", () => {
    const now = Date.now()
    const endSeconds = Math.floor(now / 1000)
    const parsed = parseAscendSummary({
      success: true,
      data: {
        window_start: endSeconds - 300,
        window_end: endSeconds,
        models: [{ model_name: "glm", avg_tps: 50, success_rate: 99, sample_count: 100 }],
      },
    })
    expect(parsed.windowStart).toBe((endSeconds - 300) * 1000)
    expect(parsed.windowEnd).toBe(endSeconds * 1000)
    expect(now - parsed.windowEnd!).toBeLessThan(1_000)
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
  test("uses one Summary request for origins sharing the same source", async () => {
    const calls: string[][] = []
    const fetchImpl = (async (url: string) => {
      const names = new URL(url).searchParams.getAll("recent_model")
      calls.push(names)
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            window_start: 10,
            window_end: 20,
            models: names.map((name) => ({
              model_name: name,
              avg_tps: name === "shared" ? 60 : name === "a-only" ? 40 : 20,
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

    expect(calls).toHaveLength(1)
    expect(calls[0]!.sort()).toEqual(["a-only", "b-only", "shared"])
    // Same source -> same response, but each target still keeps its own origin.
    expect(result.get("ascend::a1")).toMatchObject({
      origin: "https://a.ascend.test",
      avgTps: 60,
      scope: "tenant",
      confidence: "high",
    })
    expect(result.get("ascend::a2")).toMatchObject({ origin: "https://a.ascend.test", avgTps: 40 })
    expect(result.get("ascend::b1")).toMatchObject({ origin: "https://b.ascend.test", avgTps: 60 })
    expect(result.get("ascend::b2")).toMatchObject({ origin: "https://b.ascend.test", avgTps: 20 })
  })

  test("uses explicit origin_sources mapping for independent auth contexts", async () => {
    const cfg = ModelStatusConfig.resolve({
      ascend: {
        inference_hosts: ["a.ascend.test", "b.ascend.test"],
        summary_url: "https://perf.ascend.test/summary",
        api_key: "shared-key",
        data_scope: "global",
        origin_sources: {
          "https://a.ascend.test": {
            summary_url: "https://a-perf.test/summary",
            api_key: "key-a",
            headers: { "x-tenant": "tenant-a" },
          },
          "https://b.ascend.test": {
            summary_url: "https://b-perf.test/summary",
            api_key: "key-b",
            headers: { "x-tenant": "tenant-b" },
          },
        },
      },
    }).ascend
    const seen: { url: string; auth?: string; tenant?: string }[] = []
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined
      seen.push({ url, auth: headers?.Authorization, tenant: headers?.["x-tenant"] })
      const isA = url.startsWith("https://a-perf.test/")
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            models: [{ model_name: "shared", avg_tps: isA ? 60 : 10, success_rate: 99, sample_count: 100 }],
          },
        }),
        { status: 200 },
      )
    }) as FetchLike
    const result = await collectAscend({
      targets: [
        target({ modelID: "a", apiModelID: "shared", endpoint: "https://a.ascend.test/v1" }),
        target({ modelID: "b", apiModelID: "shared", endpoint: "https://b.ascend.test/v1" }),
      ],
      config: cfg,
      fetchImpl,
    })

    expect(seen).toHaveLength(2)
    expect(seen.find((item) => item.url.startsWith("https://a-perf.test/"))).toEqual({
      url: "https://a-perf.test/summary?recent_model=shared",
      auth: "Bearer key-a",
      tenant: "tenant-a",
    })
    expect(seen.find((item) => item.url.startsWith("https://b-perf.test/"))).toEqual({
      url: "https://b-perf.test/summary?recent_model=shared",
      auth: "Bearer key-b",
      tenant: "tenant-b",
    })
    expect(result.get("ascend::a")).toMatchObject({ origin: "https://a.ascend.test", avgTps: 60, scope: "global" })
    expect(result.get("ascend::b")).toMatchObject({ origin: "https://b.ascend.test", avgTps: 10, scope: "global" })
  })

  test("supports explicit per-origin summary sources without a top-level summary_url", async () => {
    const cfg = ModelStatusConfig.resolve({
      ascend: {
        inference_hosts: ["a.ascend.test"],
        data_scope: "global",
        origin_sources: {
          "https://a.ascend.test": {
            summary_url: "https://a-perf.test/summary",
            api_key: "key-a",
          },
        },
      },
    }).ascend
    expect(cfg.summaryUrl).toBeUndefined()
    const urls: string[] = []
    const result = await collectAscend({
      targets: [target({ modelID: "a", apiModelID: "vendor/a", endpoint: "https://a.ascend.test/v1" })],
      config: cfg,
      fetchImpl: (async (url: string) => {
        urls.push(url)
        return new Response(
          JSON.stringify({
            success: true,
            data: { models: [{ model_name: "vendor/a", avg_tps: 30, success_rate: 99, sample_count: 100 }] },
          }),
          { status: 200 },
        )
      }) as FetchLike,
    })
    expect(urls).toEqual(["https://a-perf.test/summary?recent_model=vendor%2Fa"])
    expect(result.get("ascend::a")?.avgTps).toBe(30)
    expect(result.get("ascend::a")?.origin).toBe("https://a.ascend.test")
  })

  test("one independent source failure does not affect another origin", async () => {
    const cfg = ModelStatusConfig.resolve({
      ascend: {
        inference_hosts: ["a.ascend.test", "b.ascend.test"],
        summary_url: "https://perf.ascend.test/summary",
        data_scope: "global",
        origin_sources: {
          "https://a.ascend.test": { summary_url: "https://a-perf.test/summary" },
          "https://b.ascend.test": { summary_url: "https://b-perf.test/summary" },
        },
      },
    }).ascend
    const fetchImpl = (async (url: string) => {
      if (url.startsWith("https://a-perf.test/")) return new Response("denied", { status: 403 })
      return new Response(
        JSON.stringify({
          success: true,
          data: { models: [{ model_name: "shared", avg_tps: 20, success_rate: 99, sample_count: 100 }] },
        }),
        { status: 200 },
      )
    }) as FetchLike
    const result = await collectAscend({
      targets: [
        target({ modelID: "a", apiModelID: "shared", endpoint: "https://a.ascend.test/v1" }),
        target({ modelID: "b", apiModelID: "shared", endpoint: "https://b.ascend.test/v1" }),
      ],
      config: cfg,
      fetchImpl,
    })
    expect(result.has("ascend::a")).toBe(false)
    expect(result.get("ascend::b")?.avgTps).toBe(20)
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
    const missing = await make({})
    expect(missing.confidence).toBe("medium")
    // Raw TPS may still be shown, but a missing sample count cannot produce a grade.
    expect(missing.avgTps).toBe(70)
    expect(missing.speedGrade).toBeUndefined()
    const small = await make({ sample_count: 5 })
    expect(small.confidence).toBe("low")
    expect(small.speedGrade).toBeUndefined()
    const enough = await make({ sample_count: 20 })
    expect(enough.confidence).toBe("high")
    expect(enough.speedGrade).toBe("fast")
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
describe("Ascend metric validation", () => {
  test("drops invalid values and keeps missing fields undefined", () => {
    const parsed = parseAscendSummary({
      success: true,
      data: {
        models: [
          {
            model_name: "bad",
            avg_tps: -1,
            avg_latency_ms: -5,
            success_rate: 101,
            sample_count: 1.5,
            recent_success_series: [
              { ts: 1, success_rate: -1 },
              { ts: 2, success_rate: 150 },
            ],
          },
          {
            model_name: "zero-is-valid",
            avg_tps: 0,
            avg_latency_ms: 0,
            success_rate: 0,
            sample_count: 0,
            recent_success_series: [{ ts: 1, success_rate: 100 }],
          },
        ],
      },
    })
    const bad = parsed.models.get("bad")!
    expect(bad.avgTps).toBeUndefined()
    expect(bad.avgLatencyMs).toBeUndefined()
    expect(bad.successRate).toBeUndefined()
    expect(bad.sampleCount).toBeUndefined()
    expect(bad.recentSuccessRate).toBeUndefined()

    const good = parsed.models.get("zero-is-valid")!
    expect(good.avgTps).toBe(0)
    expect(good.avgLatencyMs).toBe(0)
    expect(good.successRate).toBe(0)
    expect(good.sampleCount).toBe(0)
    expect(good.recentSuccessRate).toBe(100)
  })

  test("does not apply a model whose metrics are all invalid or missing", async () => {
    const result = await collectAscend({
      targets: [target({ modelID: "a", apiModelID: "vendor/a", endpoint: "https://a.ascend.test/v1" })],
      config: tenantConfig,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              models: [{ model_name: "vendor/a", avg_tps: -1, success_rate: 101, sample_count: -1 }],
            },
          }),
          { status: 200 },
        )) as FetchLike,
    })
    expect(result.size).toBe(0)
  })
})
