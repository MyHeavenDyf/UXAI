import { describe, expect, test } from "bun:test"
import { ModelStatusEngine, type HealthState } from "../../src/model-status/engine"

const NOW = 1_700_000_000_000
const TTL = 150_000
const INFLIGHT_SLOW = 60_000

function health(overrides: Partial<HealthState> = {}): HealthState {
  return {
    providerInstanceId: "ascend",
    status: "healthy",
    checkedAt: NOW,
    consecutiveFailures: 0,
    source: "provider_api",
    generation: 1,
    ...overrides,
  }
}

function compute(input: Partial<Parameters<typeof ModelStatusEngine.compute>[0]> = {}) {
  return ModelStatusEngine.compute({
    modelKey: "ascend::glm",
    providerID: "ascend",
    providerInstanceId: "ascend",
    modelID: "glm",
    local: { active: 0, queued: 0 },
    now: NOW,
    ttlMs: TTL,
    inflightSlowMs: INFLIGHT_SLOW,
    ...input,
  })
}

describe("ModelStatusEngine", () => {
  test("healthy and idle is available", () => {
    const status = compute({ health: health(), speed: { state: "normal" } })
    expect(status.availability).toBe("available")
    expect(status.reasonCode).toBe("IDLE")
    expect(status.source).toBe("provider_api")
    expect(status.healthConfidence).toBe("high")
  })

  test("healthy with an active request stays available", () => {
    const status = compute({ health: health(), local: { active: 2, queued: 0 }, speed: { state: "normal" } })
    expect(status.availability).toBe("available")
    expect(status.reasonCode).toBe("IDLE")
    expect(status.activeRequests).toBe(2)
    expect(status.source).toBe("provider_api")
  })

  test("queued only requests do not change the colour", () => {
    const status = compute({ health: health(), local: { active: 0, queued: 1 }, speed: { state: "normal" } })
    expect(status.availability).toBe("available")
    expect(status.reasonCode).toBe("IDLE")
    expect(status.queuedRequests).toBe(1)
  })

  test("request counts never change availability or reason", () => {
    const base = compute({ health: health(), speed: { state: "normal" } })
    for (const local of [
      { active: 1, queued: 0 },
      { active: 5, queued: 2 },
      { active: 0, queued: 3 },
    ]) {
      const status = compute({ health: health(), local, speed: { state: "normal" } })
      expect(status.availability).toBe(base.availability)
      expect(status.reasonCode).toBe(base.reasonCode)
    }
  })

  test("degraded provider is busy with the provider reason", () => {
    const status = compute({
      health: health({ status: "degraded", errorCode: "PROVIDER_RATE_LIMITED", retryAfter: NOW + 10_000 }),
    })
    expect(status.availability).toBe("busy")
    expect(status.reasonCode).toBe("PROVIDER_RATE_LIMITED")
    expect(status.retryAfter).toBe(NOW + 10_000)
  })

  test("unavailable provider wins over local activity", () => {
    const status = compute({
      health: health({ status: "unavailable", errorCode: "PROVIDER_UNAVAILABLE" }),
      local: { active: 3, queued: 0 },
    })
    expect(status.availability).toBe("unavailable")
    expect(status.reasonCode).toBe("PROVIDER_UNAVAILABLE")
  })

  test("unknown health with local activity stays unknown", () => {
    const status = compute({ local: { active: 1, queued: 0 } })
    expect(status.availability).toBe("unknown")
    expect(status.reasonCode).toBe("STATUS_UNKNOWN")
    expect(status.healthConfidence).toBe("low")
    expect(status.source).toBe("runtime")
  })

  test("local activity never masks a degraded provider", () => {
    const status = compute({
      health: health({ status: "degraded", errorCode: "PROVIDER_RATE_LIMITED" }),
      local: { active: 2, queued: 0 },
    })
    expect(status.availability).toBe("busy")
    expect(status.reasonCode).toBe("PROVIDER_RATE_LIMITED")
  })

  test("an unresponsive in-flight request turns the model yellow", () => {
    const status = compute({
      health: health(),
      local: { active: 1, queued: 0 },
      inflightWaitMs: INFLIGHT_SLOW + 1,
      speed: { state: "normal" },
    })
    expect(status.availability).toBe("busy")
    expect(status.reasonCode).toBe("LOCAL_INFLIGHT_SLOW")
    expect(status.source).toBe("mixed")
    expect(status.healthConfidence).toBe("high")
    expect(status.performanceConfidence).toBe("high")
    expect(status.inflightWaitMs).toBe(INFLIGHT_SLOW + 1)
  })

  test("a wait below the threshold never changes the colour", () => {
    const status = compute({
      health: health(),
      local: { active: 1, queued: 0 },
      inflightWaitMs: INFLIGHT_SLOW,
      speed: { state: "normal" },
    })
    expect(status.availability).toBe("available")
    expect(status.reasonCode).toBe("IDLE")
    expect(status.inflightWaitMs).toBe(INFLIGHT_SLOW)
  })

  test("an unresponsive in-flight request never overrides an unavailable provider", () => {
    const status = compute({
      health: health({ status: "unavailable", errorCode: "PROVIDER_UNAVAILABLE" }),
      local: { active: 1, queued: 0 },
      inflightWaitMs: INFLIGHT_SLOW + 1,
    })
    expect(status.availability).toBe("unavailable")
    expect(status.reasonCode).toBe("PROVIDER_UNAVAILABLE")
  })

  test("a provider side reason wins over an unresponsive in-flight request", () => {
    const status = compute({
      health: health({ status: "degraded", errorCode: "PROVIDER_RATE_LIMITED" }),
      local: { active: 1, queued: 0 },
      inflightWaitMs: INFLIGHT_SLOW + 1,
    })
    expect(status.availability).toBe("busy")
    expect(status.reasonCode).toBe("PROVIDER_RATE_LIMITED")
  })

  test("an unresponsive in-flight request is reported even without fresh health data", () => {
    const status = compute({
      health: health({ checkedAt: NOW - TTL - 1 }),
      local: { active: 1, queued: 0 },
      inflightWaitMs: INFLIGHT_SLOW + 1,
    })
    expect(status.availability).toBe("busy")
    expect(status.reasonCode).toBe("LOCAL_INFLIGHT_SLOW")
    expect(status.source).toBe("runtime")
  })

  test("the signature follows the in-flight wait", () => {
    const short = compute({ health: health(), inflightWaitMs: 1_000, speed: { state: "normal" } })
    const long = compute({ health: health(), inflightWaitMs: 2_000, speed: { state: "normal" } })
    expect(ModelStatusEngine.signature(short)).not.toBe(ModelStatusEngine.signature(long))
  })

  test("local activity never masks stale health data", () => {
    const status = compute({ health: health({ checkedAt: NOW - TTL - 1 }), local: { active: 2, queued: 0 } })
    expect(status.availability).toBe("unknown")
    expect(status.reasonCode).toBe("STATUS_STALE")
  })

  test("unknown health and idle is unknown", () => {
    expect(compute({}).availability).toBe("unknown")
    expect(compute({}).reasonCode).toBe("STATUS_UNKNOWN")
    expect(compute({ checking: true }).reasonCode).toBe("CHECKING")
  })

  test("stale health data degrades to unknown", () => {
    const status = compute({ health: health({ checkedAt: NOW - TTL - 1 }) })
    expect(status.availability).toBe("unknown")
    expect(status.reasonCode).toBe("STATUS_STALE")
    expect(status.healthConfidence).toBe("low")
  })

  test("retry-after window keeps the state instead of going stale", () => {
    const status = compute({
      health: health({
        status: "degraded",
        errorCode: "PROVIDER_RATE_LIMITED",
        checkedAt: NOW - TTL - 1,
        retryAfter: NOW + 5_000,
      }),
    })
    expect(status.availability).toBe("busy")
    expect(status.reasonCode).toBe("PROVIDER_RATE_LIMITED")
  })

  test("expired retry-after window falls back to stale", () => {
    const status = compute({
      health: health({ status: "degraded", errorCode: "PROVIDER_RATE_LIMITED", checkedAt: NOW - TTL - 1, retryAfter: NOW - 1 }),
    })
    expect(status.availability).toBe("unknown")
    expect(status.reasonCode).toBe("STATUS_STALE")
  })

  test("model level definitive flag is unavailable regardless of health", () => {
    const status = compute({
      health: health(),
      local: { active: 1, queued: 0 },
      definitive: { reasonCode: "MODEL_NOT_FOUND", at: NOW - 999_999 },
    })
    expect(status.availability).toBe("unavailable")
    expect(status.reasonCode).toBe("MODEL_NOT_FOUND")
  })

  test("account level definitive error is unavailable", () => {
    const status = compute({ health: health({ status: "unavailable", errorCode: "AUTH_FAILED" }) })
    expect(status.availability).toBe("unavailable")
    expect(status.reasonCode).toBe("AUTH_FAILED")
  })

  test("network errors stay unknown and never mark the provider unavailable", () => {
    const status = compute({ health: health({ status: "unknown", errorCode: "NETWORK_ERROR" }) })
    expect(status.availability).toBe("unknown")
    expect(status.reasonCode).toBe("NETWORK_ERROR")
  })

  test("inference sourced health reports medium confidence", () => {
    const status = compute({ health: health({ source: "inference" }), speed: { state: "normal" } })
    expect(status.healthConfidence).toBe("medium")
    expect(status.source).toBe("inference")
  })

  test("healthy without performance samples stays green with separate health/performance confidence", () => {
    const status = compute({ health: health() })
    expect(status.availability).toBe("available")
    expect(status.reasonCode).toBe("IDLE")
    expect(status.healthConfidence).toBe("high")
    expect(status.performanceConfidence).toBe("unknown")
    expect(status.speed).toBe("unknown")
  })

  test("inference health without performance samples keeps health confidence independent of performance", () => {
    const status = compute({ health: health({ source: "inference" }) })
    expect(status.availability).toBe("available")
    expect(status.healthConfidence).toBe("medium")
    expect(status.performanceConfidence).toBe("unknown")
  })

  test("performance sample counters are exposed independently of the conclusion", () => {
    const status = compute({
      health: health(),
      speed: { state: "unknown", confidence: "unknown", samples: 2, minSamples: 5 },
    })
    expect(status.availability).toBe("available")
    expect(status.performanceConfidence).toBe("unknown")
    expect(status.performanceSamples).toBe(2)
    expect(status.performanceMinSamples).toBe(5)
  })

  test("negative counters are clamped", () => {
    const status = compute({ health: health(), local: { active: -3, queued: -1 } })
    expect(status.activeRequests).toBe(0)
    expect(status.queuedRequests).toBe(0)
  })

  test("signature only changes on meaningful fields", () => {
    const a = compute({ health: health() })
    const b = compute({ health: health({ latencyMs: 42 }) })
    expect(ModelStatusEngine.signature(a)).toBe(ModelStatusEngine.signature(b))
    const c = compute({ health: health(), local: { active: 1, queued: 0 } })
    expect(ModelStatusEngine.signature(a)).not.toBe(ModelStatusEngine.signature(c))
  })

  test("freshness uses the monotonic clock when available", () => {
    const base = health({ checkedAtMono: 1_000 })
    expect(compute({ health: base, nowMono: 1_000 + TTL - 1 }).availability).toBe("available")
    const stale = compute({ health: base, nowMono: 1_000 + TTL + 1 })
    expect(stale.availability).toBe("unknown")
    expect(stale.reasonCode).toBe("STATUS_STALE")
    // 墙钟被回拨也不能让过期数据继续显示绿色。
    const rolled = compute({ health: base, now: NOW + TTL * 10, nowMono: 1_000 + TTL + 1 })
    expect(rolled.availability).toBe("unknown")
  })

  test("a slow speed inference turns a healthy idle model yellow", () => {
    const status = compute({ health: health(), speed: { state: "slow", detail: "P90 6.2s · baseline 2.1s" } })
    expect(status.availability).toBe("busy")
    expect(status.reasonCode).toBe("LOCAL_SPEED_SLOW")
    expect(status.speed).toBe("slow")
    expect(status.speedDetail).toContain("P90")
  })

  test("speed never overrides a degraded or unavailable provider", () => {
    const degraded = compute({
      health: health({ status: "degraded", errorCode: "PROVIDER_RATE_LIMITED" }),
      speed: { state: "slow" },
    })
    expect(degraded.reasonCode).toBe("PROVIDER_RATE_LIMITED")
    const unavailable = compute({
      health: health({ status: "unavailable", errorCode: "PROVIDER_UNAVAILABLE" }),
      speed: { state: "slow" },
    })
    expect(unavailable.availability).toBe("unavailable")
  })

  test("local activity no longer masks a slowdown", () => {
    const status = compute({
      health: health(),
      local: { active: 1, queued: 0 },
      speed: { state: "slow", detail: "P90 6.2s" },
    })
    expect(status.reasonCode).toBe("LOCAL_SPEED_SLOW")
    expect(status.speed).toBe("slow")
    expect(status.activeRequests).toBe(1)
  })

  test("no input ever yields a local request reason code", () => {
    for (const status of [
      compute({ health: health(), local: { active: 1, queued: 1 } }),
      compute({ health: health({ status: "degraded" }), local: { active: 1, queued: 0 } }),
      compute({ local: { active: 0, queued: 1 } }),
      compute({ health: health({ status: "unavailable" }), local: { active: 3, queued: 0 } }),
    ]) {
      expect(status.reasonCode).not.toBe("LOCAL_REQUEST_ACTIVE")
      expect(status.reasonCode).not.toBe("LOCAL_REQUEST_QUEUED")
    }
  })

  test("signature changes when the speed state or its detail changes", () => {
    const normal = compute({ health: health(), speed: { state: "normal" } })
    const slow = compute({ health: health(), speed: { state: "slow", detail: "P90 6.0s" } })
    const slower = compute({ health: health(), speed: { state: "slow", detail: "P90 9.0s" } })
    expect(ModelStatusEngine.signature(normal)).not.toBe(ModelStatusEngine.signature(slow))
    // 已处于 slow 时详情变化也要能触发更新，否则 Tooltip 会一直显示旧值。
    expect(ModelStatusEngine.signature(slow)).not.toBe(ModelStatusEngine.signature(slower))
  })

  test("local slowness never marks the provider unavailable", () => {
    const status = compute({ health: health(), speed: { state: "slow", confidence: "high" } })
    expect(status.availability).toBe("busy")
    expect(status.reasonCode).toBe("LOCAL_SPEED_SLOW")
    expect(status.source).toBe("mixed")
    expect(status.healthConfidence).toBe("high")
    expect(status.performanceConfidence).toBe("high")
  })

  test("real inference timeout records override a healthy provider probe", () => {
    const first = compute({
      health: health(),
      inference: { failureCount: 1, cooldownActive: true, pendingVerification: false, retryAfter: NOW + 60_000 },
    })
    expect(first).toMatchObject({
      availability: "busy",
      reasonCode: "REQUEST_TIMEOUT",
      source: "inference",
      retryAfter: NOW + 60_000,
    })
    const third = compute({
      health: health(),
      inference: { failureCount: 3, cooldownActive: true, pendingVerification: false, retryAfter: NOW + 300_000 },
    })
    expect(third).toMatchObject({
      availability: "unavailable",
      reasonCode: "REQUEST_TIMEOUT",
      source: "inference",
    })
    const verify = compute({
      health: health(),
      inference: { failureCount: 2, cooldownActive: false, pendingVerification: true },
    })
    expect(verify).toMatchObject({
      availability: "busy",
      reasonCode: "REQUEST_TIMEOUT",
      source: "inference",
    })
    expect(verify.retryAfter).toBeUndefined()
  })

  test("fresh explicit health faults outrank historical inference timeout", () => {
    const inference = { failureCount: 2, cooldownActive: false, pendingVerification: true }
    const network = compute({
      health: health({ status: "unknown", errorCode: "NETWORK_ERROR" }),
      inference,
    })
    expect(network).toMatchObject({ availability: "unknown", reasonCode: "NETWORK_ERROR" })
    const missing = compute({
      health: health({ status: "unknown", errorCode: "MODEL_NOT_LISTED" }),
      inference,
    })
    expect(missing).toMatchObject({ availability: "unknown", reasonCode: "MODEL_NOT_LISTED" })
    const auth = compute({
      health: health({ status: "unavailable", errorCode: "AUTH_FAILED" }),
      inference,
    })
    expect(auth.reasonCode).toBe("AUTH_FAILED")
    const quota = compute({
      health: health({ status: "unavailable", errorCode: "QUOTA_EXHAUSTED" }),
      inference,
    })
    expect(quota.reasonCode).toBe("QUOTA_EXHAUSTED")
    const rate = compute({
      health: health({
        status: "degraded",
        errorCode: "PROVIDER_RATE_LIMITED",
        retryAfter: NOW + 30_000,
        retryAfterMono: NOW + 30_000,
      }),
      inference,
    })
    expect(rate).toMatchObject({ availability: "busy", reasonCode: "PROVIDER_RATE_LIMITED" })
    const ownTimeout = compute({
      health: health({ status: "unknown", errorCode: "REQUEST_TIMEOUT" }),
      inference,
    })
    expect(ownTimeout).toMatchObject({
      availability: "busy",
      reasonCode: "REQUEST_TIMEOUT",
      source: "inference",
    })
  })

  test("stale historical network fault does not permanently block inference recovery", () => {
    const status = compute({
      health: health({ status: "unknown", errorCode: "NETWORK_ERROR", checkedAt: NOW - TTL - 1 }),
      inference: { failureCount: 2, cooldownActive: false, pendingVerification: true },
    })
    expect(status).toMatchObject({
      availability: "busy",
      reasonCode: "REQUEST_TIMEOUT",
      source: "inference",
    })
  })

  test("reason never echoes the provider error body", () => {
    const status = compute({
      health: health({ status: "degraded", errorCode: "PROVIDER_RATE_LIMITED", errorMessage: "leaked prompt text" }),
    })
    expect(status.reason).not.toContain("leaked prompt text")
    expect(status.reason).toBe("Provider returned a temporary rate limit")
  })
})
