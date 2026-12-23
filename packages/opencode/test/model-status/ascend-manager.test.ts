import { afterEach, describe, expect, test } from "bun:test"
import { ModelStatus } from "../../src/model-status/manager"
import { ModelKey } from "../../src/model-status/key"
import { disposeAllInstances, provideTestInstance, tmpdir } from "../fixture/fixture"

const KEY = ModelKey.make("ascend", "glm")

async function withInstance(fn: () => void | Promise<void>) {
  await using tmp = await tmpdir()
  await provideTestInstance({ directory: tmp.path, fn: () => fn() })
}

const NOW = Date.now()
const evidence = {
  origin: "https://models.ascend.huawei.com",
  apiModelName: "vendor/glm",
  fetchedAt: NOW,
  windowStart: NOW - 5 * 60_000,
  windowEnd: NOW,
  successRate: 99.95,
  avgTps: 55.71,
  sampleCount: 100,
  scope: "tenant" as const,
  confidence: "medium" as const,
}

afterEach(async () => {
  ModelStatus.configure(undefined)
  ModelStatus.reset()
  await disposeAllInstances()
})

describe("ModelStatus Ascend gateway evidence", () => {
  test("attaches tenant evidence and exposes gateway health and speed to routing", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      expect(ModelStatus.applyGatewayEvidence(KEY, evidence)).toBe(true)

      const status = ModelStatus.get(KEY)
      expect(status?.gateway?.avgTps).toBe(55.71)
      expect(status?.availability).toBe("available")
      expect(status?.source).toBe("gateway")
      const snapshot = ModelStatus.routingSnapshot(KEY)
      expect(snapshot.availability).toBe("available")
      expect(snapshot.gatewayHealthValid).toBe(true)
      expect(snapshot.gatewaySpeedGrade).toBe("medium")
      expect(snapshot.gatewayTps).toBe(55.71)
      expect(snapshot.healthSource).toBe("gateway")
    })
  })

  test("degrades confidence when gateway evidence is stale without changing routing", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const before = ModelStatus.routingSnapshot(KEY)
      ModelStatus.applyGatewayEvidence(KEY, { ...evidence, fetchedAt: Date.now() - 40 * 60_000 })
      const status = ModelStatus.get(KEY)
      expect(status?.gateway?.confidence).toBe("unknown")
      expect(status?.gateway?.reasonCodes).toContain("ASCEND_METRICS_STALE")
      expect(ModelStatus.routingSnapshot(KEY)).toEqual(before)
    })
  })

  test("clears evidence on explicit clear and provider invalidation", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.applyGatewayEvidence(KEY, evidence)
      expect(ModelStatus.clearGatewayEvidence(KEY)).toBe(true)
      expect(ModelStatus.get(KEY)?.gateway).toBeUndefined()

      ModelStatus.applyGatewayEvidence(KEY, evidence)
      ModelStatus.invalidateProviders(["ascend"])
      expect(ModelStatus.get(KEY)?.gateway).toBeUndefined()
    })
  })

  test("computes TPS grade from config thresholds and clears it for stale/global/unknown data", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({ ascend: { tps_fast: 80, tps_medium: 40 } })
      const fresh = { ...evidence, avgTps: 70, confidence: "high" as const, scope: "tenant" as const, fetchedAt: Date.now() }
      ModelStatus.applyGatewayEvidence(KEY, fresh)
      expect(ModelStatus.get(KEY)?.gateway?.speedGrade).toBe("medium")

      ModelStatus.applyGatewayEvidence(KEY, { ...fresh, fetchedAt: Date.now() - 40 * 60_000 })
      const stale = ModelStatus.get(KEY)?.gateway
      expect(stale?.confidence).toBe("unknown")
      expect(stale?.reasonCodes).toContain("ASCEND_METRICS_STALE")
      expect(stale?.speedGrade).toBeUndefined()

      ModelStatus.applyGatewayEvidence(KEY, { ...fresh, avgTps: 100, scope: "global", confidence: "low" })
      expect(ModelStatus.get(KEY)?.gateway?.speedGrade).toBeUndefined()

      ModelStatus.applyGatewayEvidence(KEY, { ...fresh, avgTps: 100, scope: "unknown", confidence: "unknown" })
      expect(ModelStatus.get(KEY)?.gateway?.speedGrade).toBeUndefined()
    })
  })

  test("clears cached gateway evidence when Ascend configuration changes", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.applyGatewayEvidence(KEY, evidence)
      expect(ModelStatus.get(KEY)?.gateway).toBeDefined()
      ModelStatus.configure({ ascend: { inference_hosts: ["a.ascend.test"] } })
      expect(ModelStatus.get(KEY)?.gateway).toBeUndefined()
    })
  })
  test("does not grade when sample count is missing or below minSamples", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({ ascend: { tps_fast: 80, tps_medium: 40, min_samples: 20 } })
      const base = { ...evidence, avgTps: 100, confidence: "high" as const, scope: "tenant" as const, fetchedAt: Date.now() }
      ModelStatus.applyGatewayEvidence(KEY, { ...base, sampleCount: undefined })
      expect(ModelStatus.get(KEY)?.gateway?.avgTps).toBe(100)
      expect(ModelStatus.get(KEY)?.gateway?.speedGrade).toBeUndefined()
      ModelStatus.applyGatewayEvidence(KEY, { ...base, sampleCount: 5 })
      expect(ModelStatus.get(KEY)?.gateway?.speedGrade).toBeUndefined()
      ModelStatus.applyGatewayEvidence(KEY, { ...base, sampleCount: 20 })
      expect(ModelStatus.get(KEY)?.gateway?.speedGrade).toBe("fast")
    })
  })

  test("rejects invalid evidence without polluting existing valid state", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.applyGatewayEvidence(KEY, evidence)
      expect(ModelStatus.applyGatewayEvidence(KEY, { ...evidence, avgTps: -1 })).toBe(false)
      expect(ModelStatus.applyGatewayEvidence(KEY, { ...evidence, successRate: 101 })).toBe(false)
      expect(ModelStatus.applyGatewayEvidence(KEY, { ...evidence, sampleCount: 1.5 })).toBe(false)
      expect(ModelStatus.get(KEY)?.gateway?.avgTps).toBe(55.71)
      expect(ModelStatus.get(KEY)?.gateway?.successRate).toBe(99.95)
      expect(ModelStatus.get(KEY)?.gateway?.sampleCount).toBe(100)
    })
  })

  test("maps tenant gateway success-rate thresholds to green/yellow/red", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.applyGatewayEvidence(KEY, { ...evidence, successRate: 90 })
      expect(ModelStatus.get(KEY)?.availability).toBe("busy")
      expect(ModelStatus.get(KEY)?.source).toBe("gateway")

      ModelStatus.applyGatewayEvidence(KEY, { ...evidence, successRate: 50 })
      expect(ModelStatus.get(KEY)?.availability).toBe("unavailable")
      expect(ModelStatus.get(KEY)?.source).toBe("gateway")
    })
  })

  test("global, missing-sample and missing-window gateway data never become strong health", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.applyGatewayEvidence(KEY, { ...evidence, scope: "global", confidence: "low" })
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
      expect(ModelStatus.routingSnapshot(KEY).gatewayHealthValid).toBe(false)

      ModelStatus.applyGatewayEvidence(KEY, { ...evidence, sampleCount: undefined })
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")

      ModelStatus.applyGatewayEvidence(KEY, { ...evidence, windowEnd: undefined })
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
      expect(ModelStatus.get(KEY)?.gateway?.reasonCodes).toContain("ASCEND_METRICS_WINDOW_MISSING")
    })
  })

  test("local healthy evidence keeps priority over a red gateway reference", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.track.begin({
        requestID: "local-success",
        sessionID: "ses_1",
        providerID: "ascend",
        modelID: "glm",
        kind: "primary",
      })
      ModelStatus.track.firstToken("local-success", 100)
      ModelStatus.track.end("local-success", "success")
      ModelStatus.applyGatewayEvidence(KEY, { ...evidence, successRate: 50 })

      const status = ModelStatus.get(KEY)
      expect(status?.availability).toBe("available")
      expect(status?.source).toBe("inference")
    })
  })

  test("a fresh 24h window stays fresh while fetchedAt age drives stale and expired degradation", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const now = Date.now()
      const day = 23 * 60 * 60_000

      ModelStatus.applyGatewayEvidence(KEY, {
        ...evidence,
        fetchedAt: now,
        windowStart: now - day,
        windowEnd: now,
      })
      expect(ModelStatus.get(KEY)?.availability).toBe("available")
      expect(ModelStatus.get(KEY)?.gateway?.speedGrade).toBe("medium")

      const staleAt = now - 20 * 60_000
      ModelStatus.applyGatewayEvidence(KEY, {
        ...evidence,
        fetchedAt: staleAt,
        windowStart: staleAt - day,
        windowEnd: staleAt,
      })
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
      expect(ModelStatus.get(KEY)?.gateway?.confidence).toBe("low")
      expect(ModelStatus.routingSnapshot(KEY).gatewayHealthValid).toBe(false)

      const expiredAt = now - 40 * 60_000
      ModelStatus.applyGatewayEvidence(KEY, {
        ...evidence,
        fetchedAt: expiredAt,
        windowStart: expiredAt - day,
        windowEnd: expiredAt,
      })
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
      expect(ModelStatus.get(KEY)?.gateway?.confidence).toBe("unknown")
      expect(ModelStatus.get(KEY)?.gateway?.speedGrade).toBeUndefined()
    })
  })

  test("two consecutive weak recent buckets turn a healthy model yellow, but one bucket does not", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const now = Date.now()
      const base = {
        ...evidence,
        fetchedAt: now,
        windowStart: now - 10 * 60_000,
        windowEnd: now,
        successRate: 99,
      }

      ModelStatus.applyGatewayEvidence(KEY, {
        ...base,
        recentSuccessSeries: [{ at: now - 60_000, successRate: 90 }],
      })
      expect(ModelStatus.get(KEY)?.availability).toBe("available")

      ModelStatus.applyGatewayEvidence(KEY, {
        ...base,
        recentSuccessSeries: undefined,
        recentSuccessRate: 50,
      })
      expect(ModelStatus.get(KEY)?.availability).toBe("available")

      ModelStatus.applyGatewayEvidence(KEY, {
        ...base,
        recentSuccessSeries: [
          { at: now - 120_000, successRate: 90 },
          { at: now - 60_000, successRate: 92 },
        ],
      })
      expect(ModelStatus.get(KEY)?.availability).toBe("busy")
      expect(ModelStatus.get(KEY)?.gateway?.reasonCodes).toContain("ASCEND_RECENT_DEGRADED")
    })
  })

})