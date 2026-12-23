import { afterEach, describe, expect, test } from "bun:test"
import { ModelStatus } from "../../src/model-status/manager"
import { ModelKey } from "../../src/model-status/key"
import { disposeAllInstances, provideTestInstance, tmpdir } from "../fixture/fixture"

const KEY = ModelKey.make("ascend", "glm")

async function withInstance(fn: () => void | Promise<void>) {
  await using tmp = await tmpdir()
  await provideTestInstance({ directory: tmp.path, fn: () => fn() })
}

const evidence = {
  origin: "https://models.ascend.huawei.com",
  apiModelName: "vendor/glm",
  fetchedAt: Date.now(),
  windowStart: 100,
  windowEnd: 200,
  successRate: 99.95,
  avgTps: 55.71,
  scope: "tenant" as const,
  confidence: "medium" as const,
}

afterEach(async () => {
  ModelStatus.configure(undefined)
  ModelStatus.reset()
  await disposeAllInstances()
})

describe("ModelStatus Ascend gateway evidence", () => {
  test("attaches evidence without changing availability or routing snapshot", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const before = ModelStatus.routingSnapshot(KEY)
      expect(ModelStatus.applyGatewayEvidence(KEY, evidence)).toBe(true)

      const status = ModelStatus.get(KEY)
      expect(status?.gateway?.avgTps).toBe(55.71)
      expect(status?.availability).toBe("unknown")
      expect(ModelStatus.routingSnapshot(KEY)).toEqual(before)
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
})
