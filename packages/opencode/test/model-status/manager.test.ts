import { afterEach, describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Bus } from "../../src/bus"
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

function fail(requestID: string, error: unknown) {
  begin(requestID)
  ModelStatus.track.attemptFailed(requestID, error)
  ModelStatus.track.end(requestID, "failed")
}

afterEach(async () => {
  ModelStatus.configure(undefined)
  ModelStatus.reset()
  await disposeAllInstances()
})

describe("ModelStatus manager", () => {
  test("first routing scope reuses existing healthy indicator state", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("existing-indicator-health")
      ModelStatus.track.firstToken("existing-indicator-health", 100)
      ModelStatus.track.end("existing-indicator-health", "success")
      expect(ModelStatus.routingSnapshot(KEY).availability).toBe("available")
      ModelStatus.checkRoutingScope("initial-scope")
      expect(ModelStatus.routingSnapshot(KEY).availability).toBe("available")
      ModelStatus.checkRoutingScope("changed-scope")
      expect(ModelStatus.routingSnapshot(KEY).availability).toBe("unknown")
    })
  })
  test("scoped provider invalidation keeps unrelated health and speed samples", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([
        { providerID: "ascend", modelID: "glm" },
        { providerID: "other", modelID: "vision" },
      ])
      const other = ModelKey.make("other", "vision")
      const seed = (providerID: string, modelID: string, requestID: string) => {
        begin(requestID, { providerID, modelID })
        ModelStatus.track.firstToken(requestID, 100)
        ModelStatus.track.end(requestID, "success", undefined, {
          durationMs: 1100,
          outputTokens: 100,
          routingComparable: true,
        })
      }
      seed("ascend", "glm", "scoped-ascend")
      seed("other", "vision", "scoped-other")
      expect(ModelStatus.routingSnapshot(KEY).sampleCount).toBe(1)
      expect(ModelStatus.routingSnapshot(other).sampleCount).toBe(1)

      ModelStatus.invalidateProviders(["ascend"])
      expect(ModelStatus.routingSnapshot(KEY).availability).toBe("unknown")
      expect(ModelStatus.routingSnapshot(KEY).sampleCount).toBe(0)
      expect(ModelStatus.routingSnapshot(other).availability).toBe("available")
      expect(ModelStatus.routingSnapshot(other).sampleCount).toBe(1)
    })
  })
  test("routing only trusts performance windows whose samples are explicitly comparable", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.checkRoutingScope("comparable-window")
      for (let index = 0; index < 5; index++) {
        begin(`comparable-${index}`)
        ModelStatus.track.firstToken(`comparable-${index}`, 100)
        ModelStatus.track.end(`comparable-${index}`, "success", undefined,
          { durationMs: 1100, outputTokens: 100, routingComparable: true })
      }
      expect(ModelStatus.routingSnapshot(KEY).performanceFresh).toBe(true)
      begin("incomparable")
      ModelStatus.track.firstToken("incomparable", 100)
      ModelStatus.track.end("incomparable", "success", undefined,
        { durationMs: 1100, outputTokens: 100, routingComparable: false })
      expect(ModelStatus.routingSnapshot(KEY).performanceFresh).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY).sampleCount).toBe(5)
      expect(
        ModelStatus.peek(directory)?.speed.get(KEY)?.evaluate(ModelStatus.peek(directory)!.config.speed, performance.now())
          .samples,
      ).toBe(5)
      expect(ModelStatus.routingSnapshot(KEY).availability).toBe("available")
    })
  })
  test("routing speed windows isolate text and vision comparable samples", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.checkRoutingScope("multimodal-window")
      const seed = (id: string, kind: "text" | "vision", ttft: number) => {
        begin(id)
        ModelStatus.track.firstToken(id, ttft)
        ModelStatus.track.end(id, "success", undefined, {
          durationMs: ttft + 1000,
          outputTokens: 100,
          routingComparable: true,
          kind,
        })
      }
      for (let index = 0; index < 5; index++) seed(`text-${index}`, "text", 100)
      for (let index = 0; index < 5; index++) seed(`vision-${index}`, "vision", 500)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").performanceFresh).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").ttftMs).toBe(100)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").performanceFresh).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").ttftMs).toBe(500)
      begin("tool-text")
      ModelStatus.track.firstToken("tool-text", 9_000)
      ModelStatus.track.end("tool-text", "success", undefined, {
        durationMs: 10_000,
        outputTokens: 100,
        routingComparable: false,
      })
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").sampleCount).toBe(5)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").ttftMs).toBe(100)
    })
  })
  test("text and vision speed windows clear with existing invalidation and reset lifecycle", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.checkRoutingScope("lifecycle-window")
      const seed = (id: string, kind: "text" | "vision", ttft: number) => {
        begin(id)
        ModelStatus.track.firstToken(id, ttft)
        ModelStatus.track.end(id, "success", undefined, {
          durationMs: ttft + 1000,
          outputTokens: 100,
          routingComparable: true,
          kind,
        })
      }
      for (let index = 0; index < 5; index++) seed(`life-text-${index}`, "text", 100)
      for (let index = 0; index < 5; index++) seed(`life-vision-${index}`, "vision", 200)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").performanceFresh).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").performanceFresh).toBe(true)
      expect(ModelStatus.peek(directory)?.routingSpeed.size).toBe(2)
      ModelStatus.invalidateHealth()
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").performanceFresh).toBe(false)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").performanceFresh).toBe(false)
      expect(ModelStatus.peek(directory)?.routingSpeed.size).toBe(0)
      ModelStatus.reset(directory)
      expect(ModelStatus.peek(directory)).toBeUndefined()
    })
  })
  test("routing scope invalidation clears performance and fences old probe results", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.checkRoutingScope("credential-scope-a")
      const generation = ModelStatus.nextGeneration()
      const probe = {
        status: "healthy" as const,
        checkedAt: Date.now(),
        consecutiveFailures: 0,
        source: "provider_api" as const,
        generation,
      }
      expect(ModelStatus.applyProbeResult(KEY, probe)).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY).availability).toBe("available")
      begin("old-credential-request")
      ModelStatus.checkRoutingScope("credential-scope-b")
      expect(ModelStatus.applyProbeResult(KEY, probe)).toBe(false)
      expect(ModelStatus.routingSnapshot(KEY).availability).toBe("unknown")
      ModelStatus.track.end("old-credential-request", "success")
      expect(ModelStatus.routingSnapshot(KEY).availability).toBe("unknown")
      expect(ModelStatus.peek(directory)?.speed.size).toBe(0)
      const lease = ModelStatus.acquireRouting(KEY)
      expect(lease).toBeDefined()
      lease?.release(true)
      expect(ModelStatus.acquireRouting(KEY)).toBeUndefined()
    })
  })
  test("registered models start unknown", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const status = ModelStatus.get(KEY)
      expect(status?.availability).toBe("unknown")
      expect(status?.reasonCode).toBe("STATUS_UNKNOWN")
      expect(status?.activeRequests).toBe(0)
    })
  })

  test("a running request never turns the model yellow and a success makes it available", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(1)

      ModelStatus.track.end("req_1", "success")
      const after = ModelStatus.get(KEY)
      expect(after?.activeRequests).toBe(0)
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
      expect(ModelStatus.get(KEY)?.availability).toBe("available")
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
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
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
      expect(queued?.reasonCode).not.toBe("LOCAL_REQUEST_QUEUED")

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

  test("retries of one logical request only count as a single failure", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.attemptFailed("req_1", { statusCode: 500, message: "boom" })
      ModelStatus.track.retrying("req_1", 1)
      begin("req_1")
      ModelStatus.track.attemptFailed("req_1", { statusCode: 500, message: "boom" })
      ModelStatus.track.retrying("req_1", 2)
      begin("req_1")
      ModelStatus.track.attemptFailed("req_1", { statusCode: 500, message: "boom" })
      ModelStatus.track.end("req_1", "failed")

      const status = ModelStatus.get(KEY)
      expect(status?.availability).not.toBe("unavailable")
      expect(ModelStatus.health(KEY)?.consecutiveFailures).toBe(1)
    })
  })

  test("empty response failures never become success or speed samples", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("empty-response", { speedKind: "text", performanceEligible: true })
      ModelStatus.track.attemptFailed("empty-response", {
        name: "AI_APICallError",
        message: "Failed to process successful response",
        statusCode: 200,
        cause: { name: "AI_EmptyResponseBodyError", message: "Empty response body" },
      })
      ModelStatus.track.end("empty-response", "failed")

      const health = ModelStatus.health(KEY)
      expect(health?.consecutiveFailures).toBe(1)
      expect(health?.status).not.toBe("healthy")
      expect(ModelStatus.get(KEY)?.speed).toBe("unknown")
      expect(ModelStatus.peek(directory)?.speed.get(KEY)).toBeUndefined()
    })
  })

  test("client stream and SDK response errors do not lower model health", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("healthy-request")
      ModelStatus.track.firstToken("healthy-request", 100)
      ModelStatus.track.end("healthy-request", "success")
      expect(ModelStatus.health(KEY)?.status).toBe("healthy")

      const failures = [
        {
          name: "AI_APICallError",
          message: "Failed to process successful response",
          statusCode: 200,
          cause: { name: "TypeError", message: "ReadableStream is locked" },
        },
        {
          name: "AI_APICallError",
          message: "Failed to process successful response",
          statusCode: 200,
          cause: { name: "TypeError", message: "Cannot read properties of undefined (reading 'pipeThrough')" },
        },
      ]
      for (const [index, error] of failures.entries()) {
        begin(`client-${index}`)
        ModelStatus.track.attemptFailed(`client-${index}`, error)
        ModelStatus.track.end(`client-${index}`, "failed")
        expect(ModelStatus.health(KEY)?.status).toBe("healthy")
        expect(ModelStatus.health(KEY)?.consecutiveFailures).toBe(0)
      }
    })
  })

  test("separate logical requests still escalate", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      fail("req_1", { statusCode: 500, message: "boom" })
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
      fail("req_2", { statusCode: 500, message: "boom" })
      expect(ModelStatus.get(KEY)?.availability).toBe("busy")
      fail("req_3", { statusCode: 500, message: "boom" })
      expect(ModelStatus.get(KEY)?.availability).toBe("unavailable")
      expect(ModelStatus.get(KEY)?.reasonCode).toBe("PROVIDER_UNAVAILABLE")
    })
  })

  test("sustained slow responses turn a healthy model yellow and recover", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        speed: {
          min_samples: 3,
          consecutive_slow: 2,
          slow_share: 0.6,
          recover_consecutive: 2,
          slow_ratio: 1.6,
          absolute_floor_ms: 100,
          absolute_ttft_ms: 1_000,
        },
      })
      const run = (requestID: string, ttftMs: number) => {
        begin(requestID)
        ModelStatus.track.firstToken(requestID, ttftMs)
        ModelStatus.track.end(requestID, "success")
      }
      for (const id of ["f1", "f2", "f3"]) run(id, 100)
      expect(ModelStatus.get(KEY)?.availability).toBe("available")

      run("s1", 5_000)
      run("s2", 5_100)
      expect(ModelStatus.get(KEY)?.availability).toBe("busy")
      expect(ModelStatus.get(KEY)?.reasonCode).toBe("LOCAL_SPEED_SLOW")
      expect(ModelStatus.get(KEY)?.speed).toBe("slow")

      run("r1", 110)
      run("r2", 120)
      expect(ModelStatus.get(KEY)?.availability).toBe("available")
      expect(ModelStatus.get(KEY)?.speed).toBe("normal")
    })
  })

  test("an expired speed conclusion cannot be re-triggered by a single request", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        speed: {
          min_samples: 2,
          consecutive_slow: 2,
          slow_share: 0.6,
          recover_consecutive: 2,
          slow_ratio: 1.6,
          absolute_floor_ms: 100,
          absolute_ttft_ms: 1_000,
          stale_ms: 50,
        },
      })
      const run = (requestID: string, ttftMs: number) => {
        begin(requestID)
        ModelStatus.track.firstToken(requestID, ttftMs)
        ModelStatus.track.end(requestID, "success")
      }
      run("f1", 100)
      run("f2", 110)
      run("s1", 5_000)
      run("s2", 5_100)
      expect(ModelStatus.get(KEY)?.speed).toBe("slow")

      // 样本过期后必须彻底重置：一条新的慢请求不能与旧的连续计数 / 窗口结合而立即变黄
      Bun.sleepSync(80)
      run("s3", 5_200)
      expect(ModelStatus.get(KEY)?.speed).toBe("unknown")
      expect(ModelStatus.get(KEY)?.availability).toBe("available")
    })
  })

  test("in-flight first-token wait risk is exposed on demand without turning the model yellow", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({ inflight_risk_ms: 30 })
      begin("seed")
      ModelStatus.track.firstToken("seed", 100)
      ModelStatus.track.end("seed", "success")
      begin("waiting", { speedKind: "text" })
      Bun.sleepSync(60)
      const status = ModelStatus.get(KEY)
      expect(status?.availability).toBe("available")
      expect(status?.reasonCode).toBe("IDLE")
      expect(ModelStatus.routingSnapshot(KEY).suspectedSlow).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY).inflightWaitMs).toBeGreaterThanOrEqual(30)
      ModelStatus.track.firstToken("waiting", 100)
      expect(ModelStatus.routingSnapshot(KEY).suspectedSlow).toBe(false)
    })
  })

  test("in-flight wait risk is isolated by task type for text and vision Auto", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({ inflight_risk_ms: 30 })
      begin("seed")
      ModelStatus.track.firstToken("seed", 100)
      ModelStatus.track.end("seed", "success")
      begin("vision_wait", { speedKind: "vision" })
      Bun.sleepSync(60)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").suspectedSlow).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").suspectedSlow).toBe(false)
      ModelStatus.track.firstToken("vision_wait", 100)
      begin("text_wait", { speedKind: "text" })
      Bun.sleepSync(60)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").suspectedSlow).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").suspectedSlow).toBe(false)
    })
  })

  test("vision slow performance stays out of global text speed and text Auto", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        speed: { min_samples: 3, consecutive_slow: 2, slow_share: 0.6, absolute_ttft_ms: 1_000 },
      })
      for (let i = 0; i < 3; i++) {
        begin(`vision-slow-${i}`, { speedKind: "vision", performanceEligible: true })
        ModelStatus.track.firstToken(`vision-slow-${i}`, 5_000)
        ModelStatus.track.end(`vision-slow-${i}`, "success", undefined, {
          durationMs: 11_000,
          outputTokens: 100,
          routingComparable: true,
          kind: "vision",
        })
      }
      // 5s 低于图片任务内部 10s 阈值：即使文本配置为 1s 也不应污染。
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").performanceSlow).toBe(false)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").performanceSlow).toBe(false)
      expect(ModelStatus.get(KEY)?.speed).toBe("unknown")
      expect(ModelStatus.peek(directory)?.speed.get(KEY)?.evaluate(ModelStatus.peek(directory)!.config.speed, performance.now()).samples).toBeUndefined()
      // 持续超过图片内部阈值后才降级 vision 路由证据，text 状态仍保持可用。
      for (let i = 3; i < 6; i++) {
        begin(`vision-slow-${i}`, { speedKind: "vision", performanceEligible: true })
        ModelStatus.track.firstToken(`vision-slow-${i}`, 11_000)
        ModelStatus.track.end(`vision-slow-${i}`, "success", undefined, {
          durationMs: 12_000,
          outputTokens: 100,
          routingComparable: true,
          kind: "vision",
        })
      }
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").performanceSlow).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").performanceSlow).toBe(false)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").sampleCount).toBe(0)
      expect(ModelStatus.get(KEY)?.availability).toBe("available")
    })
  })

  test("text slow performance stays out of vision Auto while global health remains usable", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        speed: { min_samples: 3, consecutive_slow: 2, slow_share: 0.6, absolute_ttft_ms: 1_000 },
      })
      for (let i = 0; i < 3; i++) {
        begin(`vision-fast-${i}`, { speedKind: "vision", performanceEligible: true })
        ModelStatus.track.firstToken(`vision-fast-${i}`, 500)
        ModelStatus.track.end(`vision-fast-${i}`, "success", undefined, {
          durationMs: 1_000,
          outputTokens: 100,
          routingComparable: true,
          kind: "vision",
        })
      }
      for (let i = 0; i < 3; i++) {
        begin(`text-slow-${i}`, { speedKind: "text", performanceEligible: true })
        ModelStatus.track.firstToken(`text-slow-${i}`, 5_000)
        ModelStatus.track.end(`text-slow-${i}`, "success", undefined, {
          durationMs: 6_000,
          outputTokens: 100,
          routingComparable: true,
          kind: "text",
        })
      }
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").performanceSlow).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").performanceSlow).toBe(false)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").performanceFresh).toBe(true)
      // 全局状态可能因 text 慢而标黄，但 vision Auto 不应继承该任务专项影响。
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").availability).toBe("available")
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").reasonCode).toBe("IDLE")
      // 模型恢复后 vision 证据仍正常，text 恢复后全局也恢复。
      for (let i = 0; i < 2; i++) {
        begin(`vision-recover-${i}`, { speedKind: "vision", performanceEligible: true })
        ModelStatus.track.firstToken(`vision-recover-${i}`, 500)
        ModelStatus.track.end(`vision-recover-${i}`, "success", undefined, {
          durationMs: 1_000,
          outputTokens: 100,
          routingComparable: true,
          kind: "vision",
        })
      }
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").performanceSlow).toBe(false)
    })
  })

  test("all-failure performance evidence never yields high performance confidence", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        degraded_threshold: 10,
        unavailable_threshold: 20,
        speed: { min_samples: 3, consecutive_slow: 2, slow_share: 0.6 },
      })
      for (const id of ["timeout1", "timeout2", "timeout3"]) {
        begin(id, { speedKind: "text", performanceEligible: true })
        ModelStatus.track.attemptFailed(id, { code: "ETIMEDOUT", message: "request timed out" })
        ModelStatus.track.end(id, "failed")
      }
      const snapshot = ModelStatus.routingSnapshot(KEY, undefined, "text")
      expect(snapshot.performanceSlow).toBe(true)
      expect(snapshot.performanceConfidence).toBe("unknown")
      expect(snapshot.performanceFresh).toBe(false)
    })
  })

  test("long-context and reasoning in-flight waits never pollute normal text or vision risk", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({ inflight_risk_ms: 30 })
      begin("seed")
      ModelStatus.track.firstToken("seed", 100)
      ModelStatus.track.end("seed", "success")
      begin("long-context", { speedKind: "text", performanceEligible: false })
      begin("reasoning", { speedKind: "text", performanceEligible: false })
      Bun.sleepSync(60)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").suspectedSlow).toBe(false)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").suspectedSlow).toBe(false)
      ModelStatus.track.firstToken("long-context", 100)
      ModelStatus.track.firstToken("reasoning", 100)
      begin("normal-text", { speedKind: "text", performanceEligible: true })
      Bun.sleepSync(60)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").suspectedSlow).toBe(true)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").suspectedSlow).toBe(false)
    })
  })

  test("short output samples keep TTFT evidence but do not trigger absolute TPS slowdown", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        speed: { min_samples: 3, consecutive_slow: 2, slow_share: 0.6, absolute_ttft_ms: 5_000 },
      })
      const run = (id: string, ttftMs: number, durationMs: number, outputTokens: number) => {
        begin(id, { speedKind: "text", performanceEligible: true })
        ModelStatus.track.firstToken(id, ttftMs)
        ModelStatus.track.end(id, "success", undefined, {
          durationMs,
          outputTokens,
          routingComparable: true,
          kind: "text",
        })
      }
      for (const id of ["n1", "n2", "n3"]) run(id, 100, 1_100, 100)
      // 3 tokens / 10s 是短输出，TPS 不可靠，不得触发绝对 TPS 慢速
      for (const id of ["short1", "short2", "short3"]) run(id, 100, 10_100, 3)
      expect(ModelStatus.get(KEY)?.speed).toBe("normal")
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").performanceSlow).toBe(false)
      // 但短输出仍保留 TTFT 判断：持续绝对 TTFT 慢仍会判慢
      for (const id of ["short-slow1", "short-slow2"]) run(id, 6_000, 6_100, 3)
      expect(ModelStatus.get(KEY)?.speed).toBe("slow")
    })
  })

  test("health confidence and performance confidence are evaluated separately", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      const empty = ModelStatus.get(KEY)
      expect(empty?.availability).toBe("available")
      expect(empty?.healthConfidence).toBe("high")
      expect(empty?.performanceConfidence).toBe("unknown")
      expect(empty?.speed).toBe("unknown")
      ModelStatus.configure({ speed: { min_samples: 3 } })
      for (let i = 0; i < 3; i++) {
        begin(`perf-${i}`)
        ModelStatus.track.firstToken(`perf-${i}`, 100)
        ModelStatus.track.end(`perf-${i}`, "success", undefined, {
          durationMs: 1_100,
          outputTokens: 100,
          routingComparable: true,
        })
      }
      const measured = ModelStatus.get(KEY)
      expect(measured?.healthConfidence).toBe("medium")
      expect(measured?.performanceConfidence).toBe("high")
      expect(measured?.speed).toBe("normal")
    })
  })

  test("a probe-only model becomes inference-verified only after real successful inference", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "available",
        source: "provider_api",
        healthConfidence: "high",
        performanceConfidence: "unknown",
      })
      expect(ModelStatus.routingSnapshot(KEY)).toMatchObject({
        performanceFresh: false,
        performanceConfidence: "unknown",
      })

      ModelStatus.configure({ speed: { min_samples: 3 } })
      for (let i = 0; i < 3; i++) {
        begin(`verified-${i}`)
        ModelStatus.track.firstToken(`verified-${i}`, 100)
        ModelStatus.track.end(`verified-${i}`, "success", undefined, {
          durationMs: 1_100,
          outputTokens: 100,
          routingComparable: true,
        })
      }
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "available",
        source: "inference",
        healthConfidence: "medium",
        performanceConfidence: "high",
      })
      expect(ModelStatus.routingSnapshot(KEY)).toMatchObject({
        performanceFresh: true,
        performanceConfidence: "high",
      })
    })
  })

  test("timeouts and temporary failures contribute negative performance evidence while non-model factors are excluded", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        degraded_threshold: 10,
        unavailable_threshold: 20,
        speed: { min_samples: 3, consecutive_slow: 2, slow_share: 0.6, absolute_ttft_ms: 6_000 },
      })
      begin("fast")
      ModelStatus.track.firstToken("fast", 100)
      ModelStatus.track.end("fast", "success", undefined, { routingComparable: true, kind: "text" })
      for (const id of ["timeout_1", "timeout_2"]) {
        begin(id, { speedKind: "text", performanceEligible: true })
        ModelStatus.track.attemptFailed(id, { code: "ETIMEDOUT", message: "request timed out" })
        ModelStatus.track.end(id, "failed")
      }
      expect(ModelStatus.peek(directory)?.speed.get(KEY)?.evaluate(ModelStatus.peek(directory)!.config.speed, performance.now()).state).toBe("slow")
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").sampleCount).toBe(3)
      begin("timeout_vision", { speedKind: "vision", performanceEligible: true })
      ModelStatus.track.attemptFailed("timeout_vision", { code: "ETIMEDOUT", message: "request timed out" })
      ModelStatus.track.end("timeout_vision", "failed")
      expect(ModelStatus.routingSnapshot(KEY, undefined, "vision").sampleCount).toBe(1)
      expect(ModelStatus.routingSnapshot(KEY, undefined, "text").sampleCount).toBe(3)
      // tool waiting: failure must not become performance evidence
      const before = ModelStatus.peek(directory)?.speed.get(KEY)?.evaluate(ModelStatus.peek(directory)!.config.speed, performance.now()).samples
      begin("tool_wait", { speedKind: "text", performanceEligible: true })
      ModelStatus.track.tool("tool_wait")
      ModelStatus.track.attemptFailed("tool_wait", { code: "ETIMEDOUT", message: "request timed out" })
      ModelStatus.track.end("tool_wait", "failed")
      // user cancel, local network, context overflow and auxiliary requests are excluded too
      for (const [id, error, overrides] of [
        ["cancel", { name: "AbortError", aborted: true }, {}],
        ["network", { code: "ECONNREFUSED", message: "fetch failed" }, {}],
        ["context", { statusCode: 400, message: "context length exceeded" }, {}],
        ["aux", { code: "ETIMEDOUT", message: "request timed out" }, { kind: "auxiliary" }],
      ] as const) {
        begin(id, { speedKind: "text", performanceEligible: true, ...overrides })
        ModelStatus.track.attemptFailed(id, error)
        ModelStatus.track.end(id, "failed")
      }
      const after = ModelStatus.peek(directory)?.speed.get(KEY)?.evaluate(ModelStatus.peek(directory)!.config.speed, performance.now()).samples
      expect(after).toBe(before)
    })
  })

  test("a request without a first token turns the model yellow after the in-flight threshold", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({ inflight_slow_ms: 50 })
      begin("req_1")
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")

      Bun.sleepSync(80)
      const stalled = ModelStatus.get(KEY)
      expect(stalled?.availability).toBe("busy")
      expect(stalled?.reasonCode).toBe("LOCAL_INFLIGHT_SLOW")
      expect(stalled?.inflightWaitMs).toBeGreaterThan(50)

      // 首 token 到达后不再算"没响应"
      ModelStatus.track.firstToken("req_1", 90)
      const streaming = ModelStatus.get(KEY)
      expect(streaming?.availability).toBe("available")
      expect(streaming?.source).toBe("inference")
      expect(streaming?.inflightWaitMs).toBeUndefined()
    })
  })

  test("speed samples are stamped with the monotonic clock", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({ speed: { min_samples: 1 } })
      begin("req_1")
      ModelStatus.track.firstToken("req_1", 100)
      ModelStatus.track.end("req_1", "success")
      const current = ModelStatus.peek(directory)
      const tracker = current?.speed.get(KEY)
      const speedConfig = current?.config.speed
      expect(tracker).toBeDefined()
      expect(speedConfig).toBeDefined()
      // 与单调时钟比较未过期；与墙上时钟比较必然"过期"——证明样本时间戳不是墙上时钟。
      expect(tracker?.evaluate(speedConfig!, performance.now()).state).not.toBe("unknown")
      expect(tracker?.evaluate(speedConfig!, Date.now()).state).toBe("unknown")
    })
  })

  test("throughput excludes the first token wait, so long prompts are not misread as slow", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        speed: {
          min_samples: 3,
          consecutive_slow: 2,
          slow_share: 0.6,
          recover_consecutive: 2,
          slow_ratio: 1.6,
          absolute_floor_ms: 100,
          absolute_ttft_ms: 10_000,
        },
      })
      const run = (requestID: string, ttftMs: number, generationMs: number, outputTokens: number) => {
        begin(requestID)
        ModelStatus.track.firstToken(requestID, ttftMs)
        ModelStatus.track.end(requestID, "success", undefined, { durationMs: ttftMs + generationMs, outputTokens })
      }
      // 基线：首 token 100ms，生成 1s / 100 token → 100 tokens/s
      for (const id of ["f1", "f2", "f3"]) run(id, 100, 1_000, 100)
      expect(ModelStatus.get(KEY)?.speed).toBe("normal")
      // 长 prompt：TTFT 变慢，但生成速度不变（仍是 1s / 100 token）
      run("s1", 5_000, 1_000, 100)
      run("s2", 5_100, 1_000, 100)
      expect(ModelStatus.get(KEY)?.speed).toBe("normal")
      expect(ModelStatus.get(KEY)?.availability).toBe("available")
    })
  })

  test("a retried request only samples the successful attempt", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        speed: {
          min_samples: 2,
          consecutive_slow: 2,
          slow_share: 0.6,
          recover_consecutive: 2,
          slow_ratio: 1.6,
          absolute_floor_ms: 100,
          absolute_ttft_ms: 1_000,
        },
      })
      const run = (requestID: string, ttftMs: number) => {
        begin(requestID)
        ModelStatus.track.firstToken(requestID, ttftMs)
        ModelStatus.track.end(requestID, "success")
      }
      for (const id of ["f1", "f2"]) run(id, 100)
      expect(ModelStatus.get(KEY)?.speed).toBe("normal")

      // 两条逻辑请求都经历「attempt 1 慢且失败 → attempt 2 快且成功」
      for (const requestID of ["retry_1", "retry_2"]) {
        // attempt 1：出了首 token（8s）后失败 → 进入重试等待
        begin(requestID)
        ModelStatus.track.firstToken(requestID, 8_000)
        ModelStatus.track.attemptFailed(requestID, { statusCode: 500, message: "boom" })
        expect(ModelStatus.get(KEY)?.activeRequests).toBe(0)
        expect(ModelStatus.get(KEY)?.queuedRequests).toBe(1)

        // attempt 2：同一个逻辑 requestID，实际 TTFT 只有 100ms，成功结束
        begin(requestID)
        ModelStatus.track.firstToken(requestID, 100)
        ModelStatus.track.end(requestID, "success", undefined, { durationMs: 1_100, outputTokens: 100 })
        expect(ModelStatus.get(KEY)?.queuedRequests).toBe(0)
      }
      // 样本必须来自 attempt 2：若沿用 attempt 1 的 8s TTFT，这里会变成 slow
      expect(ModelStatus.get(KEY)?.speed).toBe("normal")
      expect(ModelStatus.get(KEY)?.availability).toBe("available")
    })
  })

  test("a slow successful attempt after a fast failed one is still judged slow", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        speed: {
          min_samples: 2,
          consecutive_slow: 2,
          slow_share: 0.6,
          recover_consecutive: 2,
          slow_ratio: 1.6,
          absolute_floor_ms: 100,
          absolute_ttft_ms: 1_000,
        },
      })
      const run = (requestID: string, ttftMs: number) => {
        begin(requestID)
        ModelStatus.track.firstToken(requestID, ttftMs)
        ModelStatus.track.end(requestID, "success")
      }
      for (const id of ["f1", "f2"]) run(id, 100)

      begin("retry_2")
      ModelStatus.track.firstToken("retry_2", 100)
      ModelStatus.track.attemptFailed("retry_2", { statusCode: 500, message: "boom" })
      for (const id of ["s1", "s2"]) {
        begin("retry_2")
        ModelStatus.track.firstToken("retry_2", 9_000)
        ModelStatus.track.end("retry_2", "success")
      }
      expect(ModelStatus.get(KEY)?.speed).toBe("slow")
    })
  })

  test("unreliable throughput data never yields NaN or a bogus slowdown", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({ speed: { min_samples: 2, consecutive_slow: 2, slow_share: 0.6, absolute_ttft_ms: 1_000 } })
      const run = (requestID: string, ttftMs: number, metrics?: { durationMs?: number; outputTokens?: number }) => {
        begin(requestID)
        ModelStatus.track.firstToken(requestID, ttftMs)
        ModelStatus.track.end(requestID, "success", undefined, metrics)
      }
      // 0 token / 生成时长 <= 0 / 无 usage：吞吐未知，不能因此判慢
      run("z1", 100, { durationMs: 100, outputTokens: 0 })
      run("z2", 110, { durationMs: 110, outputTokens: 100 })
      run("z3", 105)
      // 没有首 token 的请求不产生样本
      begin("no_token")
      ModelStatus.track.end("no_token", "success", undefined, { durationMs: 500, outputTokens: 100 })
      expect(ModelStatus.get(KEY)?.speed).toBe("normal")
      const detail = ModelStatus.get(KEY)?.speedDetail ?? ""
      expect(detail).not.toContain("NaN")
      expect(detail).not.toContain("Infinity")
      expect(ModelStatus.health(KEY)?.status).toBe("healthy")
    })
  })

  test("speed detail keeps updating while the model stays slow", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({
        speed: {
          min_samples: 3,
          consecutive_slow: 2,
          slow_share: 0.6,
          recover_consecutive: 2,
          slow_ratio: 1.6,
          absolute_floor_ms: 100,
          absolute_ttft_ms: 1_000,
        },
      })
      const run = (requestID: string, ttftMs: number) => {
        begin(requestID)
        ModelStatus.track.firstToken(requestID, ttftMs)
        ModelStatus.track.end(requestID, "success")
      }
      for (const id of ["f1", "f2", "f3"]) run(id, 100)
      run("s1", 5_000)
      run("s2", 5_100)
      const first = ModelStatus.get(KEY)?.speedDetail
      run("s3", 20_000)
      const second = ModelStatus.get(KEY)?.speedDetail
      expect(first).toBeDefined()
      expect(second).toBeDefined()
      expect(second).not.toBe(first)
      // 本地慢速不得把 provider 健康改成不可用
      expect(ModelStatus.health(KEY)?.status).toBe("healthy")
    })
  })

  test("failed and auxiliary requests never contribute speed samples", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({ speed: { min_samples: 2, consecutive_slow: 2, slow_share: 0.6, absolute_ttft_ms: 1_000 } })
      for (const id of ["aux_1", "aux_2"]) {
        begin(id, { kind: "auxiliary" })
        ModelStatus.track.firstToken(id, 9_000)
        ModelStatus.track.end(id, "success")
      }
      begin("fail_1")
      ModelStatus.track.firstToken("fail_1", 9_000)
      ModelStatus.track.end("fail_1", "failed")
      expect(ModelStatus.get(KEY)?.speed).toBe("unknown")
    })
  })

  test("an unclassified error never escalates the provider", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      for (const id of ["req_1", "req_2", "req_3", "req_4"]) fail(id, new Error("something odd happened"))
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
      expect(ModelStatus.health(KEY)?.consecutiveFailures).toBe(0)
    })
  })

  test("a definitive error supersedes an earlier weaker observation of the same request", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.attemptFailed("req_1", { statusCode: 500, message: "boom" })
      ModelStatus.track.retrying("req_1", 1)
      ModelStatus.track.attemptFailed("req_1", { statusCode: 401, message: "invalid api key" })
      ModelStatus.track.end("req_1", "failed")
      expect(ModelStatus.get(KEY)?.availability).toBe("unavailable")
      expect(ModelStatus.get(KEY)?.reasonCode).toBe("AUTH_FAILED")
    })
  })

  test("an ignored error does not consume the single failure observation", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.attemptFailed("req_1", { name: "AbortError", aborted: true })
      ModelStatus.track.attemptFailed("req_1", { statusCode: 500, message: "boom" })
      ModelStatus.track.end("req_1", "failed")
      expect(ModelStatus.health(KEY)?.consecutiveFailures).toBe(1)
    })
  })

  test("a later successful request clears the failure bookkeeping", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      fail("req_1", { statusCode: 500 })
      begin("req_2")
      ModelStatus.track.end("req_2", "success")
      fail("req_3", { statusCode: 500 })
      // the new failure starts from zero again
      expect(ModelStatus.health(KEY)?.consecutiveFailures).toBe(1)
    })
  })

  test("authentication failure marks every model of the provider instance", async () => {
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

  test("snapshot returns models and the sequence they were captured with", async () => {
    await withInstance(async () => {
      const events: number[] = []
      const unsubscribe = Bus.subscribe(ModelStatusSchema.Event.Updated, (event) => {
        events.push(event.properties.sequence)
      })
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      await Bun.sleep(30)
      const snapshot = ModelStatus.snapshot()
      unsubscribe()
      expect(snapshot.models.map((model) => model.modelKey)).toContain(KEY)
      expect(snapshot.sequence).toBeGreaterThanOrEqual(Math.max(0, ...events))
      expect(snapshot.models.every((model) => model.sequence <= snapshot.sequence)).toBe(true)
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

  test("invalidateHealth drops cached provider conclusions", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("req_1")
      ModelStatus.track.end("req_1", "success")
      expect(ModelStatus.get(KEY)?.availability).toBe("available")
      ModelStatus.invalidateHealth()
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
      expect(ModelStatus.health(KEY)).toBeUndefined()
    })
  })

  test("request activity is aggregated across directories while health stays per directory", async () => {
    await using first = await tmpdir()
    await using second = await tmpdir()
    // 两个目录必须同时存活；实例销毁后会清理该目录的 tracker 条目。
    await provideTestInstance({
      directory: first.path,
      fn: () => {
        ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
        begin("req_a")
        return provideTestInstance({
          directory: second.path,
          fn: () => {
            ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
            // no local request here, but the client-level tracker is shared
            expect(ModelStatus.get(KEY)?.activeRequests).toBe(1)
            expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
            // health is per directory: no probe result here
            expect(ModelStatus.health(KEY)).toBeUndefined()
          },
        })
      },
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
        expect(ModelStatus.enabled()).toBe(false)
      })
    } finally {
      delete process.env["OCTO_DISABLE_MODEL_STATUS"]
    }
  })

  test("real inference timeouts keep independent cooldown records across probes", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.checkRoutingScope("inference-scope")
      const first = ModelStatus.recordInferenceTimeout(KEY)!
      expect(first.failureCount).toBe(1)
      expect(first.cooldownUntilMono - first.failedAtMono).toBeCloseTo(60_000)
      expect(ModelStatus.routingSnapshot(KEY).inference).toMatchObject({
        failureCount: 1,
        cooldownActive: true,
        pendingVerification: false,
      })
      expect(ModelStatus.get(KEY)?.availability).toBe("busy")
      expect(ModelStatus.get(KEY)?.reasonCode).toBe("REQUEST_TIMEOUT")
      expect(ModelStatus.get(KEY)?.source).toBe("inference")

      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.inferenceFailure(KEY)?.failureCount).toBe(1)
      expect(ModelStatus.get(KEY)?.availability).toBe("busy")

      const second = ModelStatus.recordInferenceTimeout(KEY)!
      expect(second.failureCount).toBe(2)
      expect(second.cooldownUntilMono - second.failedAtMono).toBeCloseTo(180_000)
      const third = ModelStatus.recordInferenceTimeout(KEY)!
      expect(third.failureCount).toBe(3)
      expect(third.cooldownUntilMono - third.failedAtMono).toBeCloseTo(300_000)
      expect(ModelStatus.get(KEY)?.availability).toBe("unavailable")

      // Title/aux requests never clear inference failure evidence.
      begin("title-success", { kind: "title" })
      ModelStatus.track.firstToken("title-success", 100)
      ModelStatus.track.end("title-success", "success")
      expect(ModelStatus.inferenceFailure(KEY)?.failureCount).toBe(3)

      // A trusted primary success with real non-empty progress clears the record.
      begin("primary-success")
      ModelStatus.track.firstToken("primary-success", 100)
      ModelStatus.track.progress("primary-success")
      ModelStatus.track.end("primary-success", "success")
      expect(ModelStatus.inferenceFailure(KEY)).toBeUndefined()
    })
  })

  test("late primary success and cooldown expiry follow the inference record rules", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("late-primary")
      const record = ModelStatus.recordInferenceTimeout(KEY)!
      ModelStatus.track.firstToken("late-primary", 100)
      ModelStatus.track.progress("late-primary")
      ModelStatus.track.end("late-primary", "success")
      expect(ModelStatus.inferenceFailure(KEY)?.lastFailureSeq).toBe(record.lastFailureSeq)

      const current = ModelStatus.peek(directory)!
      const stored = current.inferenceFailures.get(KEY)!
      stored.cooldownUntilMono = performance.now() - 1
      expect(ModelStatus.routingSnapshot(KEY).inference).toMatchObject({
        cooldownActive: false,
        pendingVerification: true,
        trialInFlight: false,
      })
      const lease = ModelStatus.acquireRouting(KEY)
      expect(lease).toBeDefined()
      expect(ModelStatus.routingSnapshot(KEY).inference?.trialInFlight).toBe(true)
      expect(ModelStatus.acquireRouting(KEY)).toBeUndefined()
      lease?.release(false)
      expect(ModelStatus.routingSnapshot(KEY).inference?.trialInFlight).toBe(false)

      stored.expiresAtMono = performance.now() - 1
      ModelStatus.sweepNow()
      expect(ModelStatus.inferenceFailure(KEY)).toBeUndefined()
    })
  })

  test("fresh network and model-list faults outrank inference status while keeping the record", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.recordInferenceTimeout(KEY)
      const generation = ModelStatus.nextGeneration()
      ModelStatus.applyProbeResult(KEY, {
        status: "unknown",
        checkedAt: Date.now(),
        consecutiveFailures: 1,
        source: "provider_api",
        errorCode: "NETWORK_ERROR",
        generation,
      })
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "unknown", reasonCode: "NETWORK_ERROR" })
      expect(ModelStatus.inferenceFailure(KEY)).toBeDefined()

      ModelStatus.applyProbeResult(KEY, {
        status: "unknown",
        checkedAt: Date.now(),
        consecutiveFailures: 1,
        source: "provider_api",
        errorCode: "MODEL_NOT_LISTED",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "unknown", reasonCode: "MODEL_NOT_LISTED" })
      expect(ModelStatus.inferenceFailure(KEY)).toBeDefined()

      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "busy",
        reasonCode: "REQUEST_TIMEOUT",
        source: "inference",
      })
    })
  })

  test("provider probe success cannot clear or verify a real inference timeout", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.recordInferenceTimeout(KEY)
      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.inferenceFailure(KEY)?.failureCount).toBe(1)
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "busy",
        reasonCode: "REQUEST_TIMEOUT",
        source: "inference",
      })

      const record = ModelStatus.peek(directory)!.inferenceFailures.get(KEY)!
      record.expiresAtMono = performance.now() - 1
      ModelStatus.sweepNow()
      expect(ModelStatus.inferenceFailure(KEY)).toBeUndefined()
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "available",
        source: "provider_api",
      })
    })
  })

  test("a late provider probe cannot overwrite a newer real inference success", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const probeGeneration = ModelStatus.nextGeneration()
      begin("newer-inference-success")
      ModelStatus.track.firstToken("newer-inference-success", 100)
      ModelStatus.track.end("newer-inference-success", "success")
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "available",
        source: "inference",
        healthConfidence: "medium",
      })
      expect(
        ModelStatus.applyProbeResult(KEY, {
          status: "healthy",
          checkedAt: Date.now(),
          consecutiveFailures: 0,
          source: "provider_api",
          generation: probeGeneration,
        }),
      ).toBe(false)
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "available",
        source: "inference",
        healthConfidence: "medium",
      })
    })
  })

  test("a probe applied during a request cannot discard its later real inference success", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("landing-end")
      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "provider_api" })

      ModelStatus.track.firstToken("landing-end", 100)
      ModelStatus.track.end("landing-end", "success")
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "available",
        source: "inference",
        healthConfidence: "medium",
      })
      expect(ModelStatus.health(KEY)?.source).toBe("inference")
    })
  })

  test("a rejected older failure cannot revoke a newer real inference verification", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("older-failure")
      begin("newer-success")
      ModelStatus.track.firstToken("newer-success", 100)
      ModelStatus.track.end("newer-success", "success")
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })

      ModelStatus.track.attemptFailed("older-failure", { statusCode: 503, message: "boom" })
      ModelStatus.track.end("older-failure", "failed")
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })
    })
  })

  test("a late timeout from an older request cannot revoke a newer inference verification", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("old-timeout")
      begin("new-success")
      ModelStatus.track.firstToken("new-success", 100)
      ModelStatus.track.end("new-success", "success")
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })

      ModelStatus.recordInferenceTimeout(KEY, "old-timeout")
      expect(ModelStatus.inferenceFailure(KEY)).toBeUndefined()
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })
      ModelStatus.track.end("old-timeout", "failed")
    })
  })

  test("first valid model output establishes inference verification immediately", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(false)
      expect(ModelStatus.get(KEY)?.source).toBe("provider_api")

      begin("first-token")
      ModelStatus.track.firstToken("first-token", 100)
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      expect(ModelStatus.health(KEY)?.source).toBe("inference")
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })
    })
  })

  test("a concurrent failure cannot revoke another request's inference verification", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("successful-request")
      begin("failing-request")
      ModelStatus.track.firstToken("successful-request", 100)
      ModelStatus.track.end("successful-request", "success")
      ModelStatus.track.attemptFailed("failing-request", { statusCode: 503, message: "boom" })
      ModelStatus.track.end("failing-request", "failed")
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      expect(ModelStatus.get(KEY)?.source).toBe("inference")
    })
  })

  test("a healthy probe cannot downgrade valid real inference verification", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("verified")
      ModelStatus.track.firstToken("verified", 100)
      ModelStatus.track.end("verified", "success")
      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })
    })
  })

  test("expired real inference evidence no longer verifies a healthy model", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("verified")
      ModelStatus.track.firstToken("verified", 100)
      ModelStatus.track.end("verified", "success")
      const current = ModelStatus.peek(directory)!
      const evidence = current.inferenceSuccess.get(KEY)!
      evidence.atMono = performance.now() - current.config.speed.staleMs - 1
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(false)
      expect(ModelStatus.get(KEY)?.source).toBe("provider_api")

      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "provider_api" })
    })
  })

  test("provider invalidation drops real inference verification evidence", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("verified")
      ModelStatus.track.firstToken("verified", 100)
      ModelStatus.track.end("verified", "success")
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      ModelStatus.invalidateProviders(["ascend"])
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(false)
      expect(ModelStatus.get(KEY)?.source).not.toBe("inference")
    })
  })

  test("an ordinary healthy probe during a request does not block later first-token verification", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("first-token-after-probe")
      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.get(KEY)?.source).toBe("provider_api")

      ModelStatus.track.firstToken("first-token-after-probe", 100)
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })
      expect(ModelStatus.routingSnapshot(KEY).availability).toBe("available")
    })
  })

  test("an older first token cannot overwrite a newer deterministic probe failure", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("old-first-token")
      ModelStatus.applyProbeResult(KEY, {
        status: "unavailable",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        errorCode: "AUTH_FAILED",
        generation: ModelStatus.nextGeneration(),
      })
      ModelStatus.track.firstToken("old-first-token", 100)
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(false)
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "unavailable",
        reasonCode: "AUTH_FAILED",
      })
    })
  })

  test("an older first token cannot overwrite a newer first-token verification", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("old-first-token")
      begin("new-first-token")
      ModelStatus.track.firstToken("new-first-token", 100)
      const current = ModelStatus.peek(directory)!
      const evidence = current.inferenceSuccess.get(KEY)!
      const generation = evidence.generation
      expect(generation).toBe(ModelStatus.tracker().get("new-first-token")?.observationGeneration)

      ModelStatus.track.firstToken("old-first-token", 100)
      expect(current.inferenceSuccess.get(KEY)?.generation).toBe(generation)
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })
    })
  })

  test("an older first token cannot overwrite a newer failure state", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("old-first-token")
      begin("new-failure")
      ModelStatus.track.attemptFailed("new-failure", { statusCode: 503, message: "boom" })
      ModelStatus.track.end("new-failure", "failed")

      ModelStatus.track.firstToken("old-first-token", 100)
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(false)
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "unknown" })
    })
  })

  test("first token makes an unknown model available and verified", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("first-token")
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
      ModelStatus.track.firstToken("first-token", 100)
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })
      expect(ModelStatus.health(KEY)?.source).toBe("inference")
    })
  })

  test("first token cannot mask an authoritative authentication failure", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.applyProbeResult(KEY, {
        status: "unavailable",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        errorCode: "AUTH_FAILED",
        generation: ModelStatus.nextGeneration(),
      })
      begin("first-token")
      ModelStatus.track.firstToken("first-token", 100)
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "unavailable",
        reasonCode: "AUTH_FAILED",
      })
    })
  })

  test("first token establishes evidence without clearing historical timeout cooling", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.recordInferenceTimeout(KEY)
      begin("current-first-token")
      ModelStatus.track.firstToken("current-first-token", 100)
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      expect(ModelStatus.inferenceFailure(KEY)).toBeDefined()
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "busy",
        reasonCode: "REQUEST_TIMEOUT",
        source: "inference",
      })

      ModelStatus.track.progress("current-first-token")
      ModelStatus.track.end("current-first-token", "success")
      expect(ModelStatus.inferenceFailure(KEY)).toBeUndefined()
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })
    })
  })

  test("a newer real success still supersedes an earlier-started probe", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("real-request")
      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.get(KEY)?.source).toBe("provider_api")

      ModelStatus.track.end("real-request", "success")
      expect(ModelStatus.hasInferenceSuccess(KEY)).toBe(true)
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })
    })
  })

  test("an ordinary probe during a request does not swallow its real timeout", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("timeout-request")
      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      ModelStatus.recordInferenceTimeout(KEY, "timeout-request")
      expect(ModelStatus.inferenceFailure(KEY)?.failureCount).toBe(1)
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "busy",
        reasonCode: "REQUEST_TIMEOUT",
      })
    })
  })

  test("a newer first-token evidence record rejects an older request timeout", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("old-timeout-request")
      begin("new-first-token-request")
      ModelStatus.track.firstToken("new-first-token-request", 100)
      ModelStatus.recordInferenceTimeout(KEY, "old-timeout-request")
      expect(ModelStatus.inferenceFailure(KEY)).toBeUndefined()
      expect(ModelStatus.get(KEY)).toMatchObject({ availability: "available", source: "inference" })
    })
  })

  test("failure and cancellation after first token cannot clear timeout recovery", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.recordInferenceTimeout(KEY)

      begin("broken-stream")
      ModelStatus.track.firstToken("broken-stream", 100)
      ModelStatus.track.progress("broken-stream")
      ModelStatus.track.end("broken-stream", "failed")
      expect(ModelStatus.inferenceFailure(KEY)).toBeDefined()

      begin("cancelled-stream")
      ModelStatus.track.firstToken("cancelled-stream", 100)
      ModelStatus.track.progress("cancelled-stream")
      ModelStatus.track.end("cancelled-stream", "cancelled")
      expect(ModelStatus.inferenceFailure(KEY)).toBeDefined()
    })
  })

  test("Auto routing snapshot and UI agree on the effective verification state", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("first-token")
      ModelStatus.track.firstToken("first-token", 100)
      const ui = ModelStatus.get(KEY)!
      const auto = ModelStatus.routingSnapshot(KEY)
      expect(auto.availability).toBe(ui.availability)
      expect(auto.reasonCode).toBe(ui.reasonCode)
      expect(auto.healthConfidence).toBe(ui.healthConfidence!)
      expect(auto.availability).toBe("available")
    })
  })

  test("performance conclusion becomes normal after enough successful samples", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.configure({ speed: { min_samples: 3 } })
      for (const id of ["perf-ok-1", "perf-ok-2", "perf-ok-3"]) {
        begin(id)
        ModelStatus.track.firstToken(id, 100)
        ModelStatus.track.end(id, "success", undefined, {
          durationMs: 1_100,
          outputTokens: 100,
          routingComparable: true,
          kind: "text",
        })
      }
      expect(ModelStatus.get(KEY)).toMatchObject({
        speed: "normal",
        performanceConfidence: "high",
        performanceSamples: 3,
        performanceMinSamples: 3,
      })
    })
  })

  test("failed samples are excluded from performanceSamples", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("failed-sample", { speedKind: "text", performanceEligible: true })
      ModelStatus.track.attemptFailed("failed-sample", { code: "ETIMEDOUT", message: "request timed out" })
      ModelStatus.track.end("failed-sample", "failed")
      expect(ModelStatus.get(KEY)).toMatchObject({
        performanceConfidence: "unknown",
        performanceSamples: 0,
        speed: "unknown",
      })

      begin("successful-sample")
      ModelStatus.track.firstToken("successful-sample", 100)
      ModelStatus.track.end("successful-sample", "success", undefined, {
        durationMs: 1_100,
        outputTokens: 100,
        routingComparable: true,
        kind: "text",
      })
      expect(ModelStatus.get(KEY)).toMatchObject({
        performanceConfidence: "unknown",
        performanceSamples: 1,
        performanceMinSamples: 5,
      })
    })
  })

  test("performance sample counts are exposed while the minimum is not yet met", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("first-sample")
      ModelStatus.track.firstToken("first-sample", 100)
      ModelStatus.track.end("first-sample", "success", undefined, {
        durationMs: 1_100,
        outputTokens: 100,
        routingComparable: true,
      })
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "available",
        performanceConfidence: "unknown",
        performanceSamples: 1,
        performanceMinSamples: 5,
      })
    })
  })

  test("a newer request failure cannot be overwritten by an older request success", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      begin("older-request")
      ModelStatus.applyProbeResult(KEY, {
        status: "healthy",
        checkedAt: Date.now(),
        checkedAtMono: performance.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      ModelStatus.track.end("older-request", "success")
      expect(ModelStatus.get(KEY)).toMatchObject({
        availability: "available",
        source: "inference",
      })

      begin("old-request")
      begin("new-request")
      ModelStatus.track.attemptFailed("new-request", { statusCode: 503, message: "boom" })
      ModelStatus.track.end("new-request", "failed")
      ModelStatus.track.end("old-request", "success")
      expect(ModelStatus.health(KEY)).toMatchObject({
        status: "unknown",
        consecutiveFailures: 1,
        source: "inference",
      })
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")
    })
  })

  test("one logical request records each timed-out model at most once", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([
        { providerID: "ascend", modelID: "glm" },
        { providerID: "ascend", modelID: "other" },
      ])
      const other = ModelKey.make("ascend", "other")
      ModelStatus.recordInferenceTimeout(KEY, "req-1")
      ModelStatus.recordInferenceTimeout(KEY, "req-1")
      expect(ModelStatus.inferenceFailure(KEY)?.failureCount).toBe(1)
      ModelStatus.recordInferenceTimeout(other, "req-1")
      expect(ModelStatus.inferenceFailure(other)?.failureCount).toBe(1)
      ModelStatus.recordInferenceTimeout(KEY, "req-2")
      expect(ModelStatus.inferenceFailure(KEY)?.failureCount).toBe(2)
    })
  })

  test("first token does not clear an older timeout; trusted complete success does", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.recordInferenceTimeout(KEY)

      begin("ttft-only")
      ModelStatus.track.firstToken("ttft-only", 100)
      expect(ModelStatus.inferenceFailure(KEY)).toBeDefined()
      ModelStatus.track.end("ttft-only", "success")
      expect(ModelStatus.inferenceFailure(KEY)).toBeDefined()

      begin("trusted-success")
      ModelStatus.track.firstToken("trusted-success", 100)
      ModelStatus.track.progress("trusted-success")
      ModelStatus.track.end("trusted-success", "success")
      expect(ModelStatus.inferenceFailure(KEY)).toBeUndefined()

      ModelStatus.recordInferenceTimeout(KEY)
      begin("tool-placeholder")
      ModelStatus.track.tool("tool-placeholder")
      ModelStatus.track.end("tool-placeholder", "success")
      expect(ModelStatus.inferenceFailure(KEY)).toBeDefined()

      begin("empty-response")
      ModelStatus.track.end("empty-response", "success")
      expect(ModelStatus.inferenceFailure(KEY)).toBeDefined()
    })
  })

  test("routing leases bind ownership, scope and failure version and release idempotently", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.recordInferenceTimeout(KEY)
      const current = ModelStatus.peek(directory)!
      const first = current.inferenceFailures.get(KEY)!
      first.cooldownUntilMono = performance.now() - 1
      first.cooldownUntilWall = Date.now() - 1

      const lease = ModelStatus.acquireRouting(KEY, undefined, { scope: "scope-a" })!
      expect(lease.trialToken).toBeDefined()
      expect(ModelStatus.routingTrialValid(KEY, lease.trialToken!, undefined, "scope-a")).toBe(true)
      expect(ModelStatus.routingTrialValid(KEY, lease.trialToken!, undefined, "scope-b")).toBe(false)
      expect(ModelStatus.acquireRouting(KEY, undefined, { scope: "scope-a" })).toBeUndefined()

      ModelStatus.recordInferenceTimeout(KEY)
      expect(ModelStatus.routingTrialValid(KEY, lease.trialToken!, undefined, "scope-a")).toBe(false)
      const second = current.inferenceFailures.get(KEY)!
      second.cooldownUntilMono = performance.now() - 1
      second.cooldownUntilWall = Date.now() - 1
      const newer = ModelStatus.acquireRouting(KEY, undefined, { scope: "scope-a" })!
      expect(newer.trialToken).toBeDefined()

      lease.release(false)
      lease.release(true)
      lease.release(false)
      expect(ModelStatus.routingTrialValid(KEY, newer.trialToken!, undefined, "scope-a")).toBe(true)
      newer.release(false)
      newer.release(false)
      expect(ModelStatus.routingSnapshot(KEY).inference?.trialInFlight).toBe(false)
    })
  })

  test("early cleanup release does not swallow a later failure cooldown", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const lease = ModelStatus.acquireRouting(KEY)!
      lease.release(false)
      lease.release(true)
      lease.release(true)
      expect(ModelStatus.acquireRouting(KEY)).toBeUndefined()
    })
  })

  test("ordinary failure during recovery applies the 15s cooldown without changing failure count", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const first = ModelStatus.recordInferenceTimeout(KEY)!
      const current = ModelStatus.peek(directory)!
      const record = current.inferenceFailures.get(KEY)!
      record.cooldownUntilMono = performance.now() - 1
      record.cooldownUntilWall = Date.now() - 1
      const lease = ModelStatus.acquireRouting(KEY, undefined, { scope: "scope-a" })!
      expect(lease.trialToken).toBeDefined()
      lease.release(true)
      expect(ModelStatus.routingEligible(KEY)).toBe(false)
      expect(ModelStatus.inferenceFailure(KEY)?.failureCount).toBe(first.failureCount)
      expect(ModelStatus.routingSnapshot(KEY).inference?.trialInFlight).toBe(false)
      expect(ModelStatus.acquireRouting(KEY, undefined, { scope: "scope-a" })).toBeUndefined()

      current.routingCooldown?.set(KEY, performance.now() - 1)
      expect(ModelStatus.acquireRouting(KEY, undefined, { scope: "scope-a" })).toBeDefined()
    })
  })

  test("a second real timeout during recovery upgrades inference cooldown without ordinary cooldown", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.recordInferenceTimeout(KEY, "req-1")
      const current = ModelStatus.peek(directory)!
      const record = current.inferenceFailures.get(KEY)!
      record.cooldownUntilMono = performance.now() - 1
      record.cooldownUntilWall = Date.now() - 1
      const lease = ModelStatus.acquireRouting(KEY, undefined, { scope: "scope-a" })!
      const second = ModelStatus.recordInferenceTimeout(KEY, "req-2")!
      expect(second.failureCount).toBe(2)
      expect(second.cooldownUntilMono - second.failedAtMono).toBeCloseTo(180_000)
      lease.release(false)
      lease.release(true)
      expect(ModelStatus.routingEligible(KEY)).toBe(true)
      expect(ModelStatus.inferenceFailure(KEY)?.failureCount).toBe(2)
      expect(ModelStatus.acquireRouting(KEY, undefined, { scope: "scope-a" })).toBeUndefined()
    })
  })

  test("late failures from old leases cannot affect newer records or trials", async () => {
    await withInstance((directory) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      const normal = ModelStatus.acquireRouting(KEY)!
      ModelStatus.recordInferenceTimeout(KEY, "new-record")
      normal.release(true)
      expect(ModelStatus.routingEligible(KEY)).toBe(true)
      expect(ModelStatus.inferenceFailure(KEY)?.failureCount).toBe(1)

      const current = ModelStatus.peek(directory)!
      const record = current.inferenceFailures.get(KEY)!
      record.cooldownUntilMono = performance.now() - 1
      record.cooldownUntilWall = Date.now() - 1
      const oldTrial = ModelStatus.acquireRouting(KEY, undefined, { scope: "scope-a" })!
      oldTrial.release(false)
      const newTrial = ModelStatus.acquireRouting(KEY, undefined, { scope: "scope-a" })!
      oldTrial.release(true)
      expect(ModelStatus.routingEligible(KEY)).toBe(true)
      expect(ModelStatus.routingTrialValid(KEY, newTrial.trialToken!, undefined, "scope-a")).toBe(true)
    })
  })

  test("repeated recompute keeps retryAfter stable and does not publish duplicate states", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }])
      ModelStatus.recordInferenceTimeout(KEY)
      const status = ModelStatus.get(KEY)!
      expect(Number.isInteger(status.retryAfter)).toBe(true)
      const sequence = ModelStatus.snapshot().sequence
      for (let index = 0; index < 100; index++) ModelStatus.sweepNow()
      expect(ModelStatus.snapshot().sequence).toBe(sequence)
      expect(ModelStatus.get(KEY)?.retryAfter).toBe(status.retryAfter)
      expect(ModelStatus.inferenceFailure(KEY)?.cooldownUntilWall).toBe(status.retryAfter)
    })
  })

  test("inference status serializes with integer retryAfter and scoped provider invalidation stays isolated", async () => {
    await withInstance(() => {
      ModelStatus.registerModels([
        { providerID: "ascend", modelID: "glm" },
        { providerID: "other", modelID: "vision" },
      ])
      const other = ModelKey.make("other", "vision")
      ModelStatus.recordInferenceTimeout(KEY)
      ModelStatus.recordInferenceTimeout(other)
      const status = ModelStatus.get(KEY)!
      expect(ModelStatusSchema.ModelStatus.zod.parse(status).retryAfter).toBe(status.retryAfter)
      expect(
        Schema.decodeUnknownSync(ModelStatusSchema.Event.Updated.properties)({
          modelKey: KEY,
          status,
          sequence: status.sequence,
        }).status.retryAfter,
      ).toBe(status.retryAfter)

      ModelStatus.checkRoutingScope("changed-scope")
      expect(ModelStatus.inferenceFailure(KEY)).toBeDefined()
      expect(ModelStatus.inferenceFailure(other)).toBeDefined()
      ModelStatus.invalidateProviders(["ascend"])
      expect(ModelStatus.inferenceFailure(KEY)).toBeUndefined()
      expect(ModelStatus.inferenceFailure(other)).toBeDefined()
    })
  })

  test("config level disable also turns everything off", async () => {
    await withInstance((directory) => {
      ModelStatus.configure({ enabled: false })
      expect(ModelStatus.enabled()).toBe(false)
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
