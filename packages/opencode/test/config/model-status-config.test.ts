import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { ConfigModelStatus } from "../../src/config/model-status"
import { ModelStatusConfig } from "../../src/model-status/config"

const decode = Schema.decodeUnknownSync(ConfigModelStatus.Info)

describe("config.model_status.speed", () => {
  test("slow_ratio accepts decimals and integers", () => {
    expect(decode({ speed: { slow_ratio: 1.6 } }).speed?.slow_ratio).toBe(1.6)
    expect(decode({ speed: { slow_ratio: 2 } }).speed?.slow_ratio).toBe(2)
  })

  test("slow_ratio rejects zero, negatives and non numbers", () => {
    expect(() => decode({ speed: { slow_ratio: 0 } })).toThrow()
    expect(() => decode({ speed: { slow_ratio: -1 } })).toThrow()
    expect(() => decode({ speed: { slow_ratio: "1.6" } })).toThrow()
  })

  test("slow_share must be within (0, 1]", () => {
    expect(decode({ speed: { slow_share: 0.6 } }).speed?.slow_share).toBe(0.6)
    expect(decode({ speed: { slow_share: 1 } }).speed?.slow_share).toBe(1)
    expect(() => decode({ speed: { slow_share: 0 } })).toThrow()
    expect(() => decode({ speed: { slow_share: 1.5 } })).toThrow()
  })

  test("integer fields stay integers", () => {
    expect(() => decode({ speed: { min_samples: 2.5 } })).toThrow()
    expect(() => decode({ speed: { window: 0 } })).toThrow()
    expect(decode({ speed: { min_samples: 5, window: 20 } }).speed?.min_samples).toBe(5)
  })

  test("runtime resolve matches the schema defaults", () => {
    const defaults = ModelStatusConfig.resolve(undefined)
    expect(defaults.speed.slowRatio).toBe(1.6)
    expect(defaults.speed.enabled).toBe(true)
    const overridden = ModelStatusConfig.resolve({ speed: { slow_ratio: 1.25, min_samples: 3 } })
    expect(overridden.speed.slowRatio).toBe(1.25)
    expect(overridden.speed.minSamples).toBe(3)
  })
})
describe("config.model_status.ascend", () => {
  test("accepts TPS thresholds, minimum samples and scope confirmation", () => {
    const decoded = decode({
      ascend: {
        data_scope: "tenant",
        data_scope_confirmed: true,
        min_samples: 10,
        tps_fast: 80,
        tps_medium: 40,
      },
    })
    expect(decoded.ascend?.data_scope_confirmed).toBe(true)
    expect(decoded.ascend?.min_samples).toBe(10)
    expect(decoded.ascend?.tps_fast).toBe(80)
    expect(decoded.ascend?.tps_medium).toBe(40)
  })

  test("accepts gateway freshness and success thresholds", () => {
    const decoded = decode({
      ascend: {
        fresh_ttl_ms: 10 * 60_000,
        reference_ttl_ms: 20 * 60_000,
        max_window_ms: 30 * 60_000,
        success_healthy: 99,
        success_risk: 85,
      },
    })
    expect(decoded.ascend?.fresh_ttl_ms).toBe(10 * 60_000)
    expect(decoded.ascend?.reference_ttl_ms).toBe(20 * 60_000)
    expect(decoded.ascend?.max_window_ms).toBe(30 * 60_000)
    expect(decoded.ascend?.success_healthy).toBe(99)
    expect(decoded.ascend?.success_risk).toBe(85)

    const defaults = ModelStatusConfig.resolve(undefined)
    expect(defaults.ascend.freshTtlMs).toBe(15 * 60_000)
    expect(defaults.ascend.referenceTtlMs).toBe(30 * 60_000)
    expect(defaults.ascend.maxWindowMs).toBe(25 * 60 * 60_000)
    expect(defaults.ascend.successHealthy).toBe(98)
    expect(defaults.ascend.successRisk).toBe(80)
  })

  test("runtime defaults keep TPS thresholds in ModelStatus config", () => {
    const defaults = ModelStatusConfig.resolve(undefined)
    expect(defaults.ascend.tpsFast).toBe(60)
    expect(defaults.ascend.tpsMedium).toBe(30)
    expect(defaults.ascend.minSamples).toBe(20)
    expect(defaults.ascend.dataScope).toBe("unknown")
    expect(defaults.ascend.dataScopeConfirmed).toBe(false)
    const overridden = ModelStatusConfig.resolve({ ascend: { tps_fast: 90, tps_medium: 45, min_samples: 5 } })
    expect(overridden.ascend.tpsFast).toBe(90)
    expect(overridden.ascend.tpsMedium).toBe(45)
    expect(overridden.ascend.minSamples).toBe(5)
  })
  test("accepts and normalizes explicit origin source mappings", () => {
    const decoded = decode({
      ascend: {
        origin_sources: {
          "https://a.ascend.test": {
            summary_url: "https://a-perf.test/summary",
            api_key: "key-a",
            headers: { "x-tenant": "tenant-a" },
          },
        },
      },
    })
    expect(decoded.ascend?.origin_sources?.["https://a.ascend.test"]?.api_key).toBe("key-a")

    const resolved = ModelStatusConfig.resolve({
      ascend: {
        origin_sources: {
          "https://A.ASCEND.TEST/": {
            summary_url: " https://a-perf.test/summary ",
            api_key: "key-a",
            headers: { "x-tenant": "tenant-a", empty: "" },
          },
        },
      },
    }).ascend
    expect(resolved.originSources).toEqual({
      "https://a.ascend.test": {
        summaryUrl: "https://a-perf.test/summary",
        apiKey: "key-a",
        headers: { "x-tenant": "tenant-a" },
      },
    })
  })

})