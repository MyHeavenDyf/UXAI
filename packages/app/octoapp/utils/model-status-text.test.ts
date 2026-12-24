import { describe, expect, test } from "bun:test"
import type { ModelStatusValue } from "@/context/model-status-store"
import { modelStatusDisplayAvailability, modelStatusLines, modelStatusProbeOnly } from "./model-status-text"

function status(overrides: Partial<ModelStatusValue> = {}): ModelStatusValue {
  return {
    modelKey: "ascend::glm",
    providerId: "ascend",
    providerInstanceId: "ascend",
    modelId: "glm",
    availability: "available",
    activeRequests: 0,
    queuedRequests: 0,
    checkedAt: 0,
    updatedAt: 0,
    reasonCode: "IDLE",
    source: "inference",
    healthConfidence: "high",
    performanceConfidence: "high",
    speed: "normal",
    sequence: 1,
    ...overrides,
  }
}

function keys(value: ModelStatusValue | undefined, availability: ModelStatusValue["availability"], connected = true) {
  return modelStatusLines({ value, availability, checking: false, connected }).map((line) => line.key)
}

describe("modelStatusLines", () => {
  test("a locally measured slowdown carries the disclaimer and the detail in its title", () => {
    const lines = modelStatusLines({
      value: status({ availability: "busy", reasonCode: "LOCAL_SPEED_SLOW", speed: "slow", speedDetail: "P90 6.0s" }),
      availability: "busy",
      checking: false,
      connected: true,
    })
    // 标题已写明"本地实测"，不再重复一条原因行
    expect(lines).toEqual([{ key: "model.status.speed.slow", detail: "P90 6.0s" }])
  })

  test("provider side signals stay titled as a busy service", () => {
    expect(keys(status({ availability: "busy", reasonCode: "PROVIDER_RATE_LIMITED" }), "busy")[0]).toBe(
      "model.status.busy",
    )
    expect(keys(status({ availability: "busy", reasonCode: "PROVIDER_BUSY" }), "busy")[0]).toBe("model.status.busy")
  })

  test("an incomplete response stream has its own reason line", () => {
    expect(keys(status({ availability: "busy", reasonCode: "STREAM_INCOMPLETE" }), "busy")).toEqual([
      "model.status.busy",
      "model.status.reason.streamIncomplete",
    ])
  })

  test("local requests only add display lines and never change the title", () => {
    const lines = modelStatusLines({
      value: status({ activeRequests: 2, queuedRequests: 3 }),
      availability: "available",
      checking: false,
      connected: true,
    })
    expect(lines[0]?.key).toBe("model.status.available")
    expect(lines).toContainEqual({ key: "model.status.inUse", count: 2 })
    expect(lines).toContainEqual({ key: "model.status.queued", count: 3 })
  })

  test("no request lines when nothing is running", () => {
    expect(keys(status(), "available")).not.toContain("model.status.inUse")
    expect(keys(status(), "available")).not.toContain("model.status.queued")
  })

  test("missing performance samples are disclosed only for an available model", () => {
    expect(keys(status({ speed: "unknown" }), "available")).toContain("model.status.speed.unknown")
    expect(keys(status({ speed: undefined }), "available")).toContain("model.status.speed.unknown")
    expect(
      keys(status({ speed: "unknown", availability: "unavailable", reasonCode: "AUTH_FAILED" }), "unavailable"),
    ).not.toContain("model.status.speed.unknown")
  })

  test("unknown performance evidence is shown even if the status payload lacks speed", () => {
    expect(keys(status({ speed: "normal", performanceConfidence: "unknown" }), "available")).toContain(
      "model.status.speed.unknown",
    )
  })
  test("a slowdown reported next to another reason keeps its own line", () => {
    const lines = modelStatusLines({
      value: status({
        availability: "busy",
        reasonCode: "PROVIDER_RATE_LIMITED",
        speed: "slow",
        speedDetail: "P90 9.0s",
      }),
      availability: "busy",
      checking: false,
      connected: true,
    })
    expect(lines).toContainEqual({ key: "model.status.speed.slow", detail: "P90 9.0s" })
  })

  test("an unresponsive in-flight request is titled as such and shows the wait", () => {
    const lines = modelStatusLines({
      value: status({ availability: "busy", reasonCode: "LOCAL_INFLIGHT_SLOW", inflightWaitMs: 75_000, activeRequests: 1 }),
      availability: "busy",
      checking: false,
      connected: true,
    })
    expect(lines[0]?.key).toBe("model.status.inflightSlow")
    expect(lines).toContainEqual({ key: "model.status.inflightWait", count: 75 })
    // 本地观测的标题已说明来源，不再重复一条原因行
    expect(lines.map((line) => line.key)).not.toContain("model.status.reason.unknown")
  })

  test("the in-flight wait is shown once it is long enough, whatever the colour", () => {
    const waiting = modelStatusLines({
      value: status({ inflightWaitMs: 3_000 }),
      availability: "available",
      checking: false,
      connected: true,
    })
    expect(waiting).toContainEqual({ key: "model.status.inflightWait", count: 3 })
    const fresh = modelStatusLines({
      value: status({ inflightWaitMs: 400 }),
      availability: "available",
      checking: false,
      connected: true,
    })
    expect(fresh.map((line) => line.key)).not.toContain("model.status.inflightWait")
  })

  test("probe-only availability stays usable but is flagged as unverified", () => {
    const value = status({ source: "provider_api", reasonCode: "IDLE", availability: "available" })
    const lines = modelStatusLines({ value, availability: "available", checking: false, connected: true })
    expect(lines).toEqual([{ key: "model.status.probeOnly" }])
    expect(modelStatusProbeOnly(value, "available")).toBe(true)
    expect(modelStatusDisplayAvailability(value, "available")).toBe("available")
  })

  test("inference timeout records show avoiding, waiting and suspended titles", () => {
    expect(
      keys(
        status({
          source: "inference",
          availability: "busy",
          reasonCode: "REQUEST_TIMEOUT",
          retryAfter: Date.now() + 60_000,
        }),
        "busy",
      )[0],
    ).toBe("model.status.inference.timeout")
    expect(
      keys(
        status({ source: "inference", availability: "busy", reasonCode: "REQUEST_TIMEOUT" }),
        "busy",
      )[0],
    ).toBe("model.status.inference.verify")
    expect(
      keys(
        status({ source: "inference", availability: "unavailable", reasonCode: "REQUEST_TIMEOUT" }),
        "unavailable",
      )[0],
    ).toBe("model.status.inference.suspended")
  })

  test("a disconnected client only reports the network problem", () => {
    const lines = keys(status({ activeRequests: 1 }), "unknown", false)
    expect(lines).toEqual(["model.status.unknown", "model.status.reason.networkError"])
  })

  test("checking is appended to the title", () => {
    const lines = modelStatusLines({ value: undefined, availability: "unknown", checking: true, connected: true })
    expect(lines.map((line) => line.key)).toEqual(["model.status.unknown", "model.status.checking"])
  })

  test("a checking reason is not repeated by the checking line", () => {
    const lines = modelStatusLines({
      value: status({ availability: "unknown", reasonCode: "CHECKING" }),
      availability: "unknown",
      checking: true,
      connected: true,
    })
    expect(lines.map((line) => line.key)).toEqual(["model.status.unknown", "model.status.checking"])
  })

  test("Ascend gateway evidence is disclosed separately from local samples", () => {
    const lines = modelStatusLines({
      value: status({
        speed: "unknown",
        performanceConfidence: "unknown",
        gateway: {
          origin: "https://models.ascend.huawei.com",
          apiModelName: "vendor/glm",
          fetchedAt: Date.now(),
          avgTps: 55.71,
          successRate: 99.95,
          avgLatencyMs: 25207,
          sampleCount: 100,
          scope: "tenant",
          confidence: "medium",
          speedGrade: "medium",
        },
      }),
      availability: "available",
      checking: false,
      connected: true,
    })
    expect(lines).toContainEqual({ key: "model.status.gateway" })
    expect(lines).toContainEqual({ key: "model.status.gateway.fetched", count: 0 })
    expect(lines).toContainEqual({ key: "model.status.gateway.samples", count: 100 })
    expect(lines).toContainEqual({ key: "model.status.gateway.speed.medium" })
    expect(lines).toContainEqual({ key: "model.status.gateway.tps", count: 55.71 })
    expect(lines).toContainEqual({ key: "model.status.gateway.success", count: 99.95 })
    expect(lines).toContainEqual({ key: "model.status.gateway.latency", count: 25207 })
    // Gateway TPS is a usable performance signal; do not also claim there are no samples.
    expect(lines.map((line) => line.key)).not.toContain("model.status.speed.unknown")
  })

  test("gateway-derived health is labeled as gateway evidence", () => {
    const lines = keys(
      status({
        source: "gateway",
        gateway: {
          origin: "https://models.ascend.huawei.com",
          apiModelName: "vendor/glm",
          fetchedAt: Date.now(),
          successRate: 99.95,
          sampleCount: 100,
          scope: "tenant",
          confidence: "high",
        },
      }),
      "available",
    )
    expect(lines).toContain("model.status.gateway.health")
    expect(lines).toContain("model.status.gateway.samples")
  })

  test("local speed grade is displayed independently from health", () => {
    const lines = keys(status({ speedSource: "local", speedGrade: "fast" }), "available")
    expect(lines).toContain("model.status.speed.grade.fast")
  })

  test("stale high TPS is not shown as a fast grade", () => {
    const lines = keys(
      status({
        gateway: {
          origin: "https://models.ascend.huawei.com",
          apiModelName: "vendor/glm",
          fetchedAt: Date.now() - 60 * 60_000,
          avgTps: 120,
          scope: "tenant",
          confidence: "low",
          speedGrade: "fast",
          reasonCodes: ["ASCEND_METRICS_STALE"],
        },
      }),
      "available",
    )
    expect(lines).not.toContain("model.status.gateway.speed.fast")
    expect(lines).not.toContain("model.status.gateway.speed.medium")
    expect(lines).not.toContain("model.status.gateway.speed.slow")
    expect(lines).toContain("model.status.gateway.stale")
    expect(lines).toContain("model.status.gateway.fetched")
    expect(lines).toContain("model.status.gateway")
    // Raw metrics remain visible, labelled with source and age.
    expect(lines).toContain("model.status.gateway.tps")
  })

  test("unknown confidence does not show a deterministic grade", () => {
    const lines = keys(
      status({
        gateway: {
          origin: "https://models.ascend.huawei.com",
          apiModelName: "vendor/glm",
          fetchedAt: Date.now(),
          avgTps: 120,
          scope: "tenant",
          confidence: "unknown",
          speedGrade: "fast",
        },
      }),
      "available",
    )
    expect(lines).not.toContain("model.status.gateway.speed.fast")
    expect(lines).toContain("model.status.gateway.tps")
  })

  test("global data is only a reference and never a tenant speed conclusion", () => {
    const lines = keys(
      status({
        gateway: {
          origin: "https://models.ascend.huawei.com",
          apiModelName: "vendor/glm",
          fetchedAt: Date.now(),
          avgTps: 120,
          scope: "global",
          confidence: "low",
          speedGrade: "fast",
        },
      }),
      "available",
    )
    expect(lines).toContain("model.status.gateway.global")
    expect(lines).not.toContain("model.status.gateway.speed.fast")
    expect(lines).toContain("model.status.gateway.tps")
  })

  test("unknown scope is labelled as unknown and exposes no speed grade", () => {
    const lines = keys(
      status({
        gateway: {
          origin: "https://models.ascend.huawei.com",
          apiModelName: "vendor/glm",
          fetchedAt: Date.now(),
          avgTps: 120,
          scope: "unknown",
          confidence: "unknown",
          speedGrade: "fast",
        },
      }),
      "available",
    )
    expect(lines).toContain("model.status.gateway.scopeUnknown")
    expect(lines).not.toContain("model.status.gateway.speed.fast")
    expect(lines).toContain("model.status.gateway.tps")
  })

  test("global Ascend data is labelled as a reference", () => {
    const lines = keys(
      status({
        gateway: {
          origin: "https://models.ascend.huawei.com",
          apiModelName: "vendor/glm",
          fetchedAt: 1,
          scope: "global",
          confidence: "low",
        },
      }),
      "available",
    )
    expect(lines).toContain("model.status.gateway.global")
    expect(lines).not.toContain("model.status.gateway.scopeUnknown")
  })

  test("legacy payloads from an older sidecar still resolve", () => {
    expect(keys(status({ availability: "busy", reasonCode: "LOCAL_REQUEST_ACTIVE" }), "busy")).toEqual([
      "model.status.busy",
      "model.status.reason.localActive",
    ])
    expect(
      keys(status({ availability: "busy", reasonCode: "LOCAL_REQUEST_QUEUED", healthConfidence: "low" }), "busy"),
    ).toEqual(["model.status.busy", "model.status.reason.localQueued", "model.status.serviceUnconfirmed"])
  })
  test("does not compute a grade when the backend omits speedGrade", () => {
    const lines = keys(
      status({
        gateway: {
          origin: "https://models.ascend.huawei.com",
          apiModelName: "vendor/glm",
          fetchedAt: Date.now(),
          avgTps: 120,
          scope: "tenant",
          confidence: "medium",
        },
      }),
      "available",
    )
    expect(lines).not.toContain("model.status.gateway.speed.fast")
    expect(lines).not.toContain("model.status.gateway.speed.medium")
    expect(lines).not.toContain("model.status.gateway.speed.slow")
    expect(lines).toContain("model.status.gateway.tps")
  })

})