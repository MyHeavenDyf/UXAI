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
})
