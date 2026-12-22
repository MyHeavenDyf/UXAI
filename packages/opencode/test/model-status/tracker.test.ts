import { describe, expect, test } from "bun:test"
import { RequestTracker } from "../../src/model-status/tracker"
import { ModelKey } from "../../src/model-status/key"

const key = ModelKey.make("ascend", "glm")

function begin(tracker: RequestTracker, requestID: string, modelID = "glm", kind: "primary" | "title" = "primary") {
  return tracker.begin({ requestID, sessionID: "ses_1", providerID: "ascend", modelID, kind })
}

describe("RequestTracker", () => {
  test("counts active requests per model", () => {
    const tracker = new RequestTracker()
    begin(tracker, "req_1")
    expect(tracker.counts(key)).toEqual({ active: 1, queued: 0 })
    begin(tracker, "req_2")
    expect(tracker.counts(key)).toEqual({ active: 2, queued: 0 })
  })

  test("releasing a request decrements and never goes negative", () => {
    const tracker = new RequestTracker()
    begin(tracker, "req_1")
    expect(tracker.end("req_1")).toBe(true)
    expect(tracker.end("req_1")).toBe(false)
    expect(tracker.counts(key)).toEqual({ active: 0, queued: 0 })
  })

  test("tracks multiple models independently", () => {
    const tracker = new RequestTracker()
    begin(tracker, "req_1", "glm")
    begin(tracker, "req_2", "deepseek")
    expect(tracker.counts(key)).toEqual({ active: 1, queued: 0 })
    expect(tracker.counts(ModelKey.make("ascend", "deepseek"))).toEqual({ active: 1, queued: 0 })
    tracker.end("req_1")
    expect(tracker.counts(key)).toEqual({ active: 0, queued: 0 })
    expect(tracker.counts(ModelKey.make("ascend", "deepseek"))).toEqual({ active: 1, queued: 0 })
  })

  test("multiple sessions on the same model are counted separately", () => {
    const tracker = new RequestTracker()
    tracker.begin({ requestID: "req_1", sessionID: "ses_a", providerID: "ascend", modelID: "glm", kind: "primary" })
    tracker.begin({ requestID: "req_2", sessionID: "ses_b", providerID: "ascend", modelID: "glm", kind: "primary" })
    expect(tracker.counts(key).active).toBe(2)
    tracker.end("req_1")
    expect(tracker.counts(key).active).toBe(1)
  })

  test("retries reuse the logical request id", () => {
    const tracker = new RequestTracker()
    begin(tracker, "req_1")
    tracker.attemptFailed("req_1")
    expect(tracker.counts(key)).toEqual({ active: 0, queued: 1 })
    const entry = tracker.begin({ requestID: "req_1", providerID: "ascend", modelID: "glm", kind: "primary" })
    expect(entry.attempt).toBe(2)
    expect(tracker.counts(key)).toEqual({ active: 1, queued: 0 })
    expect(tracker.size()).toBe(1)
  })

  test("auxiliary kinds do not count towards user visible numbers", () => {
    const tracker = new RequestTracker()
    begin(tracker, "req_1", "glm", "title")
    tracker.begin({ requestID: "req_2", providerID: "ascend", modelID: "glm", kind: "compaction" })
    tracker.begin({ requestID: "req_3", providerID: "ascend", modelID: "glm", kind: "auxiliary" })
    expect(tracker.counts(key)).toEqual({ active: 0, queued: 0 })
    expect(tracker.size()).toBe(3)
  })

  test("subagent requests count", () => {
    const tracker = new RequestTracker()
    tracker.begin({ requestID: "req_1", providerID: "ascend", modelID: "glm", kind: "subagent" })
    expect(tracker.counts(key).active).toBe(1)
  })

  test("records first token latency once", () => {
    const tracker = new RequestTracker()
    begin(tracker, "req_1")
    tracker.firstToken("req_1", 120)
    tracker.firstToken("req_1", 999)
    expect(tracker.get("req_1")?.firstTokenMs).toBe(120)
  })

  test("pending wait only counts active requests without a first token", () => {
    const tracker = new RequestTracker()
    tracker.begin({ requestID: "req_1", providerID: "ascend", modelID: "glm", kind: "primary", nowMono: 1_000 })
    expect(tracker.pendingWait(key, 1_000)).toBe(0)
    expect(tracker.pendingWait(key, 31_000)).toBe(30_000)
    tracker.firstToken("req_1", 120, 31_000, 31_000)
    expect(tracker.pendingWait(key, 91_000)).toBe(0)
  })

  test("queued and uncounted requests never add to the pending wait", () => {
    const tracker = new RequestTracker()
    tracker.begin({ requestID: "req_1", providerID: "ascend", modelID: "glm", kind: "primary", nowMono: 1_000 })
    tracker.retrying("req_1", 1, 2_000, 2_000)
    expect(tracker.pendingWait(key, 92_000)).toBe(0)
    tracker.begin({ requestID: "req_2", providerID: "ascend", modelID: "glm", kind: "title", nowMono: 2_000 })
    expect(tracker.pendingWait(key, 92_000)).toBe(0)
    // 新 attempt 重新计时：等待不能跨重试累计
    tracker.begin({ requestID: "req_1", providerID: "ascend", modelID: "glm", kind: "primary", nowMono: 3_000 })
    expect(tracker.pendingWait(key, 93_000)).toBe(90_000)
  })

  test("clearDirectory only removes requests owned by that directory", () => {
    const tracker = new RequestTracker()
    tracker.begin({ requestID: "req_1", directory: "/a", providerID: "ascend", modelID: "glm", kind: "primary" })
    tracker.begin({ requestID: "req_2", directory: "/b", providerID: "ascend", modelID: "glm", kind: "primary" })
    expect(tracker.clearDirectory("/a")).toEqual(["req_1"])
    expect(tracker.counts(key)).toEqual({ active: 1, queued: 0 })
    expect(tracker.has("req_2")).toBe(true)
  })

  test("sweeps leaked entries", () => {
    const tracker = new RequestTracker()
    tracker.begin({ requestID: "req_1", providerID: "ascend", modelID: "glm", kind: "primary", now: 0 })
    expect(tracker.sweep(1000, 500)).toEqual(["req_1"])
    expect(tracker.counts(key)).toEqual({ active: 0, queued: 0 })
  })

  test("notifies listeners with the affected model key", () => {
    const tracker = new RequestTracker()
    const seen: string[] = []
    const off = tracker.onChange((modelKey) => seen.push(modelKey))
    begin(tracker, "req_1")
    tracker.end("req_1")
    off()
    begin(tracker, "req_2")
    expect(seen).toEqual([key, key])
  })

  test("listener failures do not break tracking", () => {
    const tracker = new RequestTracker()
    tracker.onChange(() => {
      throw new Error("boom")
    })
    expect(() => begin(tracker, "req_1")).not.toThrow()
    expect(tracker.counts(key).active).toBe(1)
  })
})
