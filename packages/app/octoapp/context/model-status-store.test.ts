import { describe, expect, test } from "bun:test"
import { createModelStatusStore, type ModelStatusValue } from "./model-status-store"

function status(overrides: Partial<ModelStatusValue> = {}): ModelStatusValue {
  return {
    modelKey: "ascend::glm",
    providerId: "ascend",
    providerInstanceId: "ascend",
    modelId: "glm",
    availability: "unknown",
    activeRequests: 0,
    queuedRequests: 0,
    checkedAt: 0,
    updatedAt: 0,
    source: "runtime",
    sequence: 0,
    ...overrides,
  }
}

describe("model status store", () => {
  test("snapshot replaces the model map and sets the baseline sequence", () => {
    const store = createModelStatusStore()
    store.applySnapshot([status({ modelKey: "a::m" }), status({ modelKey: "b::m" })], 10)
    expect(store.store.ready).toBe(true)
    expect(Object.keys(store.store.models).sort()).toEqual(["a::m", "b::m"])
    expect(store.store.sequence).toBe(10)
  })

  test("applies strictly newer updates", () => {
    const store = createModelStatusStore()
    store.applySnapshot([status()], 10)
    expect(store.applyUpdate(status({ availability: "busy", sequence: 11 }), 11)).toBe(true)
    expect(store.store.models["ascend::glm"]?.availability).toBe("busy")
    expect(store.store.sequence).toBe(11)
  })

  test("drops stale and duplicate events", () => {
    const store = createModelStatusStore()
    store.applySnapshot([status()], 10)
    expect(store.applyUpdate(status({ availability: "busy" }), 10)).toBe(false)
    expect(store.applyUpdate(status({ availability: "unavailable" }), 9)).toBe(false)
    expect(store.store.models["ascend::glm"]?.availability).toBe("unknown")
  })

  test("an older snapshot never lowers the sequence", () => {
    const store = createModelStatusStore()
    store.applySnapshot([status()], 20)
    store.applySnapshot([status({ availability: "busy" })], 5)
    expect(store.store.sequence).toBe(20)
  })

  test("tracks checking state per provider instance", () => {
    const store = createModelStatusStore()
    store.setChecking("ascend", true)
    expect(store.store.checking["ascend"]).toBe(true)
    store.setChecking("ascend", false)
    expect(store.store.checking["ascend"]).toBe(false)
  })

  test("disconnect marks the store as not connected", () => {
    const store = createModelStatusStore()
    store.applySnapshot([status({ availability: "available" })], 1)
    store.setConnected(false)
    expect(store.store.connected).toBe(false)
  })
})
