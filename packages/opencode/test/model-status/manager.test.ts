import { afterEach, describe, expect, test } from "bun:test"
import { Bus } from "../../src/bus"
import { Flag } from "@opencode-ai/core/flag/flag"
import { ModelStatus } from "../../src/model-status/manager"
import { ModelStatusSchema } from "../../src/model-status/schema"
import { ModelKey } from "../../src/model-status/key"
import { disposeAllInstances, provideTestInstance, tmpdir } from "../fixture/fixture"

const KEY = ModelKey.make("ascend", "glm")

async function withInstance(fn: (directory: string) => void | Promise<void>) {
  await using tmp = await tmpdir()
  await provideTestInstance({ directory: tmp.path, fn: () => fn(tmp.path) })
  return tmp.path
}

function begin(requestID: string, overrides: Partial<Parameters<typeof ModelStatus.track.begin>[0]> = {}) {
  ModelStatus.track.begin({
    requestID,
    sessionID: "ses_1",
    providerID: "ascend",
    modelID: "glm",
    kind: "primary",
    ...overrides,
  })
}

afterEach(async () => {
  ModelStatus.configure(undefined)
  await disposeAllInstances()
})

describe("ModelStatus manager", () => {
  test("registered models start unknown", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const status = ModelStatus.get(KEY)
      expect(status?.availability).toBe("unknown")
      expect(status?.reasonCode).toBe("STATUS_UNKNOWN")
      expect(status?.activeRequests).toBe(0)
    })
  })

  test("request start turns the model busy and end restores it", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      expect(ModelStatus.get(KEY)?.availability).toBe("busy")
      expect(ModelStatus.get(KEY)?.reasonCode).toBe("LOCAL_REQUEST_ACTIVE")
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(1)

      ModelStatus.track.end("req_1", "success")
      const after = ModelStatus.get(KEY)
      expect(after?.activeRequests).toBe(0)
      // a successful call is a valid health signal
      expect(after?.availability).toBe("available")
      expect(after?.reasonCode).toBe("IDLE")
    })
  })

  test("two sessions on the same model are counted separately", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1", { sessionID: "ses_a" })
      begin("req_2", { sessionID: "ses_b" })
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(2)
      ModelStatus.track.end("req_1", "success")
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(1)
      expect(ModelStatus.get(KEY)?.availability).toBe("busy")
      ModelStatus.track.end("req_2", "success")
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(0)
    })
  })

  test("same model id on different providers does not collide", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([
        { providerID: "ascend", modelID: "glm" },
        { providerID: "deepseek", modelID: "glm" },
      ])
      begin("req_1", { providerID: "ascend" })
      expect(ModelStatus.get(KEY)?.availability).toBe("busy")
      expect(ModelStatus.get(ModelKey.make("deepseek", "glm"))?.availability).toBe("unknown")
    })
  })

  test("ending twice does not produce negative counters", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.end("req_1", "cancelled")
      ModelStatus.track.end("req_1", "cancelled")
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(0)
    })
  })

  test("retries reuse the logical request and show as queued", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.retrying("req_1", 1)
      const queued = ModelStatus.get(KEY)
      expect(queued?.activeRequests).toBe(0)
      expect(queued?.queuedRequests).toBe(1)
      expect(queued?.availability).toBe("busy")
      expect(queued?.reasonCode).toBe("LOCAL_REQUEST_QUEUED")

      begin("req_1")
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(1)
      expect(ModelStatus.get(KEY)?.queuedRequests).toBe(0)
    })
  })

  test("auxiliary requests do not make the model look busy", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1", { kind: "title" })
      begin("req_2", { kind: "auxiliary" })
      begin("req_3", { kind: "compaction" })
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(0)
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
    })
  })

  test("authentication failure marks the whole provider instance unavailable", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([
        { providerID: "ascend", modelID: "glm" },
        { providerID: "ascend", modelID: "other" },
      ])
      begin("req_1")
      ModelStatus.track.attemptFailed("req_1", { statusCode: 401, message: "invalid api key" })
      ModelStatus.track.end("req_1", "failed")
      expect(ModelStatus.get(KEY)?.availability).toBe("unavailable")
      expect(ModelStatus.get(KEY)?.reasonCode).toBe("AUTH_FAILED")
      expect(ModelStatus.get(ModelKey.make("ascend", "other"))?.availability).toBe("unavailable")
    })
  })

  test("model level definitive errors only affect that model", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([
        { providerID: "ascend", modelID: "glm" },
        { providerID: "ascend", modelID: "other" },
      ])
      begin("req_1")
      ModelStatus.track.attemptFailed("req_1", { statusCode: 404, message: "model not found" })
      ModelStatus.track.end("req_1", "failed")
      expect(ModelStatus.get(KEY)?.reasonCode).toBe("MODEL_NOT_FOUND")
      expect(ModelStatus.get(ModelKey.make("ascend", "other"))?.availability).not.toBe("unavailable")
    })
  })

  test("temporary rate limiting is busy and respects retry-after", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.attemptFailed("req_1", {
        statusCode: 429,
        message: "rate limit",
        responseHeaders: { "retry-after": "30" },
      })
      ModelStatus.track.end("req_1", "failed")
      const status = ModelStatus.get(KEY)
      expect(status?.availability).toBe("busy")
      expect(status?.reasonCode).toBe("PROVIDER_RATE_LIMITED")
      expect(status?.retryAfter).toBeGreaterThan(Date.now())
    })
  })

  test("quota exhaustion is unavailable, not a rate limit", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.attemptFailed("req_1", {
        statusCode: 429,
        responseBody: '{"error":{"code":"insufficient_quota"}}',
      })
      ModelStatus.track.end("req_1", "failed")
      expect(ModelStatus.get(KEY)?.availability).toBe("unavailable")
      expect(ModelStatus.get(KEY)?.reasonCode).toBe("QUOTA_EXHAUSTED")
    })
  })

  test("local network failures never mark the provider unavailable", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      for (const id of ["req_1", "req_2", "req_3", "req_4"]) {
        begin(id)
        ModelStatus.track.attemptFailed(id, { code: "ECONNREFUSED", message: "fetch failed" })
        ModelStatus.track.end(id, "failed")
      }
      const status = ModelStatus.get(KEY)
      expect(status?.availability).toBe("unknown")
      expect(status?.reasonCode).toBe("NETWORK_ERROR")
    })
  })

  test("provider errors escalate with consecutive failures", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const fail = (id: string) => {
        begin(id)
        ModelStatus.track.attemptFailed(id, { statusCode: 500, message: "internal error" })
        ModelStatus.track.end(id, "failed")
      }
      fail("req_1")
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
      fail("req_2")
      expect(ModelStatus.get(KEY)?.availability).toBe("busy")
      expect(ModelStatus.get(KEY)?.reasonCode).toBe("PROVIDER_ERROR_TRANSIENT")
      fail("req_3")
      expect(ModelStatus.get(KEY)?.availability).toBe("unavailable")
      expect(ModelStatus.get(KEY)?.reasonCode).toBe("PROVIDER_UNAVAILABLE")
    })
  })

  test("a successful call recovers a red model", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.attemptFailed("req_1", { statusCode: 401 })
      ModelStatus.track.end("req_1", "failed")
      expect(ModelStatus.get(KEY)?.availability).toBe("unavailable")

      begin("req_2")
      ModelStatus.track.end("req_2", "success")
      expect(ModelStatus.get(KEY)?.availability).toBe("available")
    })
  })

  test("cancelled requests do not affect health", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.end("req_1", "cancelled")
      const status = ModelStatus.get(KEY)
      expect(status?.availability).toBe("unknown")
      expect(status?.reasonCode).toBe("STATUS_UNKNOWN")
    })
  })

  test("publishes a change event with a monotonic sequence and skips no-ops", async () => {
    await withInstance(async () => {
      const events: { modelKey: string; sequence: number }[] = []
      const unsubscribe = Bus.subscribe(ModelStatusSchema.Event.Updated, (event) => {
        events.push({ modelKey: event.properties.modelKey, sequence: event.properties.sequence })
      })
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.sent("req_1")
      ModelStatus.track.firstToken("req_1", 12)
      ModelStatus.track.end("req_1", "success")
      await Bun.sleep(50)
      unsubscribe()

      expect(events.length).toBeGreaterThanOrEqual(2)
      const sequences = events.map((event) => event.sequence)
      expect([...sequences].sort((a, b) => a - b)).toEqual(sequences)
      expect(new Set(sequences).size).toBe(sequences.length)
    })
  })

  test("stale health data degrades to unknown on sweep", async () => {
    await withInstance(() => {
      ModelStatus.configure({ ttl_ms: 1 })
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.end("req_1", "success")
      expect(ModelStatus.get(KEY)?.availability).toBe("available")
      Bun.sleepSync(5)
      ModelStatus.sweepNow()
      const status = ModelStatus.get(KEY)
      expect(status?.availability).toBe("unknown")
      expect(status?.reasonCode).toBe("STATUS_STALE")
    })
  })

  test("disabled flag disables tracking entirely", async () => {
    process.env["OCTO_DISABLE_MODEL_STATUS"] = "1"
    try {
      await withInstance((directory) => {
        ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
        begin("req_1")
        expect(ModelStatus.list()).toEqual([])
        expect(ModelStatus.peek(directory)).toBeUndefined()
      })
    } finally {
      delete process.env["OCTO_DISABLE_MODEL_STATUS"]
    }
  })

  test("config level disable also turns everything off", async () => {
    await withInstance((directory) => {
      ModelStatus.configure({ enabled: false })
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      expect(ModelStatus.list()).toEqual([])
      expect(ModelStatus.peek(directory)).toBeUndefined()
    })
  })

  test("state is dropped when the instance is disposed", async () => {
    await using tmp = await tmpdir()
    await provideTestInstance({
      directory: tmp.path,
      fn: () => {
        ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
        expect(ModelStatus.peek(tmp.path)).toBeDefined()
      },
    })
    expect(ModelStatus.peek(tmp.path)).toBeUndefined()
  })
})
