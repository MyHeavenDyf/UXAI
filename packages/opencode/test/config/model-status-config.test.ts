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
