import { describe, expect, test } from "bun:test"
import type { Config } from "../../src/config/config"
import { ModelRouting } from "../../src/session/model-routing"
import { ModelID } from "../../src/provider/schema"
import { ProviderTest } from "../fake/provider"

const req: ModelRouting.Requirements = {
  modalities: new Set(["text"]),
  tools: true,
  inputTokens: 100,
  outputTokens: 1024,
  candidates: ["openai/a", "openai/b", "openai/c", "openai/d"],
}
const models = ["a", "b", "c", "d"].map((id) => ProviderTest.model({ id: ModelID.make(id) }))
const tiered = { modelRouting: { autoTiering: true } } as Config.Info

const base: ModelRouting.Health = {
  availability: "available",
  healthConfidence: "high",
  performanceFresh: true,
  reasonCode: "IDLE",
  ttftMs: 100,
  tokensPerSecond: 100,
  sampleCount: 5,
  retryAfterMs: 0,
  performanceConfidence: "high",
  performanceSlow: false,
  performanceSource: "local",
  speedGrade: "fast",
  localHealthValid: true,
  gatewayHealthValid: false,
  gatewaySpeedValid: false,
  gatewaySpeedGrade: undefined,
  gatewayTps: undefined,
  healthSource: "local",
  inflightWaitMs: 0,
  suspectedSlow: false,
}

const localGood = base
const gatewayGood: ModelRouting.Health = {
  ...base,
  performanceFresh: false,
  ttftMs: null,
  tokensPerSecond: null,
  sampleCount: 0,
  performanceConfidence: "unknown",
  performanceSource: "gateway",
  speedGrade: "fast",
  localHealthValid: false,
  gatewayHealthValid: true,
  gatewaySpeedValid: true,
  gatewaySpeedGrade: "fast",
  gatewayTps: 80,
  healthSource: "gateway",
}
const localHealthGatewayGood: ModelRouting.Health = {
  ...gatewayGood,
  localHealthValid: true,
  healthSource: "local",
  speedGrade: undefined,
  performanceFresh: false,
  performanceSource: "gateway",
}
const healthNoPerformance: ModelRouting.Health = {
  ...base,
  performanceFresh: false,
  ttftMs: null,
  tokensPerSecond: null,
  sampleCount: 0,
  performanceConfidence: "unknown",
  performanceSource: "none",
  speedGrade: undefined,
  localHealthValid: true,
  gatewayHealthValid: false,
  gatewaySpeedValid: false,
  gatewaySpeedGrade: undefined,
  gatewayTps: undefined,
  healthSource: "local",
}
const unknown: ModelRouting.Health = {
  ...base,
  availability: "unknown",
  healthConfidence: "low",
  reasonCode: "STATUS_UNKNOWN",
  performanceFresh: false,
  ttftMs: null,
  tokensPerSecond: null,
  sampleCount: 0,
  performanceConfidence: "unknown",
  performanceSource: "none",
  speedGrade: undefined,
  localHealthValid: false,
  healthSource: "none",
}
const yellow: ModelRouting.Health = {
  ...base,
  availability: "busy",
  reasonCode: "PROVIDER_ERROR_TRANSIENT",
}
const slow: ModelRouting.Health = {
  ...base,
  speedGrade: "slow",
  performanceFresh: true,
}
const unavailable: ModelRouting.Health = {
  ...base,
  availability: "unavailable",
  reasonCode: "PROVIDER_UNAVAILABLE",
}

function rank(
  health: Record<string, ModelRouting.Health>,
  cfg: Config.Info = tiered,
  current?: string,
) {
  return ModelRouting.rank(
    models,
    req,
    (key) => health[key.slice(key.lastIndexOf("::") + 2)] ?? unknown,
    new Set(),
    current,
    undefined,
    cfg,
  )
}

describe("Auto evidence tiering", () => {
  test("orders local good > gateway good > unknown > known slow/yellow", () => {
    const result = rank({ a: localGood, b: gatewayGood, c: unknown, d: slow })
    expect(result.map((item) => item.model.id)).toEqual([
      ModelID.make("a"),
      ModelID.make("b"),
      ModelID.make("c"),
      ModelID.make("d"),
    ])
  })

  test("gateway-good candidates sort by gateway TPS", () => {
    const result = rank({
      a: { ...gatewayGood, gatewayTps: 40 },
      b: { ...gatewayGood, gatewayTps: 90 },
    })
    expect(result[0]?.model.id).toBe(ModelID.make("b"))
  })

  test("unknown cold-start remains eligible when tiering is enabled", () => {
    expect(rank({ a: unknown })[0]?.model.id).toBe(ModelID.make("a"))
  })

  test("yellow and slow models remain eligible but are below unknown", () => {
    const result = rank({ a: yellow, b: unknown, c: slow, d: unavailable })
    expect(result.map((item) => item.model.id)).toEqual([
      ModelID.make("b"),
      ModelID.make("a"),
      ModelID.make("c"),
    ])
  })

  test("unavailable and explicit failures are excluded", () => {
    expect(rank({ a: unavailable, b: { ...unknown, reasonCode: "AUTH_FAILED" }, c: unavailable, d: unavailable })).toEqual([])
  })

  test("tiered session affinity keeps a current unknown model when a local candidate appears", () => {
    expect(rank({ a: localGood, b: unknown }, tiered, "openai::b")[0]?.model.id).toBe(ModelID.make("b"))
  })

  test("tiered selection moves away from a known-slow current model", () => {
    expect(rank({ a: localGood, b: slow }, tiered, "openai::b")[0]?.model.id).toBe(ModelID.make("a"))
  })

  test("local health without local performance allows gateway performance to fill the gap", () => {
    const result = rank({ a: localGood, b: localHealthGatewayGood, c: unknown, d: slow })
    expect(result.map((item) => item.model.id)).toEqual([
      ModelID.make("a"),
      ModelID.make("b"),
      ModelID.make("c"),
      ModelID.make("d"),
    ])
  })

  test("health green with no performance data is performance-unknown, not known slow", () => {
    const result = rank({ a: healthNoPerformance, b: slow, c: unavailable, d: unavailable })
    expect(result[0]?.model.id).toBe(ModelID.make("a"))
    expect(result[0]?.tier).toBe(2)
  })

  test("yellow health without performance data stays performance-unknown rather than slow", () => {
    const yellowNoPerformance: ModelRouting.Health = {
      ...healthNoPerformance,
      availability: "busy",
      reasonCode: "PROVIDER_ERROR_TRANSIENT",
    }
    const result = rank({ a: yellowNoPerformance, b: slow, c: unavailable, d: unavailable })
    expect(result[0]?.model.id).toBe(ModelID.make("a"))
    expect(result[0]?.tier).toBe(2)
  })

  test("cold-start performance-unknown selection is stable per session and distributed across sessions", () => {
    const allUnknown: Record<string, ModelRouting.Health> = { a: unknown, b: unknown, c: unknown, d: unknown }
    const run = (seed: string) =>
      ModelRouting.rank(
        models,
        { ...req, seed },
        (key) => allUnknown[key.slice(key.lastIndexOf("::") + 2)],
        new Set(),
        undefined,
        undefined,
        tiered,
      )[0]?.model.id
    expect(run("ses-stable")).toBe(run("ses-stable"))
    const seen = new Set(Array.from({ length: 32 }, (_, index) => run(`ses-${index}`)))
    expect(seen.size).toBeGreaterThan(1)
  })
})
