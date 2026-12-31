import { afterEach, describe, expect, test } from "bun:test"
import { ModelStatus } from "../../src/model-status/manager"
import { ModelStatusHealth, type ProbeTarget } from "../../src/model-status/health"
import { ModelKey } from "../../src/model-status/key"
import { disposeAllInstances, provideTestInstance, tmpdir } from "../fixture/fixture"

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>

function target(overrides: Partial<ProbeTarget> = {}): ProbeTarget {
  const providerID = overrides.providerID ?? "ascend"
  const modelID = overrides.modelID ?? "m1"
  return {
    providerID,
    modelID,
    modelKey: ModelKey.make(providerID, modelID),
    npm: "@ai-sdk/openai-compatible",
    endpoint: { url: `https://${providerID}.test/v1/models`, headers: {} },
    requiresApiKey: false,
    hasApiKey: true,
    ...overrides,
  }
}

async function withInstance(fn: (ctx: { directory: string }) => Promise<void> | void) {
  await using tmp = await tmpdir()
  await provideTestInstance({ directory: tmp.path, fn: () => fn({ directory: tmp.path }) })
}

function checker(ctx: { directory: string }, targets: ProbeTarget[], fetchImpl?: FetchImpl) {
  const withFetch = targets.map((item) =>
    fetchImpl && item.endpoint ? { ...item, endpoint: { ...item.endpoint, fetchImpl } } : item,
  )
  const instance = ModelStatusHealth.createChecker({ ctx: ctx as never, listTargets: async () => withFetch })
  ModelStatusHealth.setChecker(ctx.directory, instance)
  return instance
}

const ok = () => new Response("{}", { status: 200 })

afterEach(async () => {
  ModelStatus.configure(undefined)
  ModelStatus.reset()
  await disposeAllInstances()
})

describe("ModelStatusHealth", () => {
  test("probes each endpoint once and updates every model behind it", async () => {
    await withInstance(async (ctx) => {
      const models = [
        target({ modelID: "m1" }),
        target({ modelID: "m2" }),
        target({ modelID: "m3", endpoint: { url: "https://other.test/v1/models", headers: {} } }),
      ]
      ModelStatus.registerModels(models.map((item) => ({ providerID: item.providerID, modelID: item.modelID })))
      const calls: string[] = []
      const instance = checker(ctx, models, async (url) => {
        calls.push(url)
        return ok()
      })
      await instance.refresh({ all: true })
      await Bun.sleep(60)
      expect(calls.sort()).toEqual(["https://ascend.test/v1/models", "https://other.test/v1/models"])
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.availability).toBe("available")
      expect(ModelStatus.get(ModelKey.make("ascend", "m2"))?.availability).toBe("available")
      expect(ModelStatus.get(ModelKey.make("ascend", "m3"))?.availability).toBe("available")
      instance.stop()
    })
  })

  test("real inference verification survives probes beyond the health TTL", async () => {
    await withInstance(async (ctx) => {
      const key = ModelKey.make("ascend", "m1")
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let wall = 1_700_000_000_000
      let mono = 1_000
      ModelStatus.track.begin({
        requestID: "inference-success",
        sessionID: "ses_1",
        providerID: "ascend",
        modelID: "m1",
        kind: "primary",
      })
      ModelStatus.track.firstToken("inference-success", 100)
      ModelStatus.track.end("inference-success", "success")
      const instance = ModelStatusHealth.createChecker({
        ctx: ctx as never,
        listTargets: async () => [
          target({
            endpoint: {
              url: "https://ascend.test/v1/models",
              headers: {},
              fetchImpl: async () => ok(),
            },
          }),
        ],
        now: () => wall,
        nowMono: () => mono,
      })
      ModelStatusHealth.setChecker(ctx.directory, instance)
      const probe = async (deltaMono: number) => {
        mono += deltaMono
        wall += deltaMono
        await instance.refresh({ all: true })
        await Bun.sleep(60)
        return ModelStatus.health(key)
      }

      const first = await probe(1_000)
      expect(first?.source).toBe("inference")
      expect(first?.checkedAtMono).toBe(2_000)
      const second = await probe(1_000)
      expect(second?.source).toBe("inference")
      expect(second?.checkedAtMono).toBe(3_000)
      const third = await probe(150_000)
      expect(third?.source).toBe("inference")
      expect(third?.checkedAtMono).toBe(153_000)
      instance.stop()
    })
  })

  test("a model missing from the provider model list stays unknown, never green", async () => {
    await withInstance(async (ctx) => {
      const models = [target({ modelID: "m1" }), target({ modelID: "m2", apiModelID: "vendor/m2" })]
      ModelStatus.registerModels(models.map((item) => ({ providerID: item.providerID, modelID: item.modelID })))
      const instance = checker(ctx, models, async () =>
        new Response(JSON.stringify({ data: [{ id: "m1" }, { id: "other" }] }), { status: 200 }),
      )
      await instance.refresh({ all: true })
      await Bun.sleep(60)
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.availability).toBe("available")
      const missing = ModelStatus.get(ModelKey.make("ascend", "m2"))
      expect(missing?.availability).toBe("unknown")
      expect(missing?.reasonCode).toBe("MODEL_NOT_LISTED")
      expect(ModelStatus.health(ModelKey.make("ascend", "m2"))?.errorMessage).toContain("not listed")
      instance.stop()
    })
  })

  test("an unreadable model list keeps the endpoint level result", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      const instance = checker(ctx, [target()], async () => new Response("{}", { status: 200 }))
      await instance.refresh({ all: true })
      await Bun.sleep(60)
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.availability).toBe("available")
      instance.stop()
    })
  })

  test("per-model endpoints keep independent health", async () => {
    await withInstance(async (ctx) => {
      const models = [
        target({ modelID: "m1", endpoint: { url: "https://good.test/v1/models", headers: {} } }),
        target({ modelID: "m2", endpoint: { url: "https://bad.test/v1/models", headers: {} } }),
      ]
      ModelStatus.registerModels(models.map((item) => ({ providerID: item.providerID, modelID: item.modelID })))
      const instance = checker(ctx, models, async (url) =>
        url.includes("bad") ? new Response("boom", { status: 500 }) : ok(),
      )
      for (let i = 0; i < 3; i++) {
        await instance.refresh({ all: true })
        await Bun.sleep(40)
      }
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.availability).toBe("available")
      expect(ModelStatus.get(ModelKey.make("ascend", "m2"))?.availability).toBe("unavailable")
      instance.stop()
    })
  })

  test("marks unsupported endpoints unprobeable and stops retrying them", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      const instance = checker(ctx, [target()], async () => {
        calls++
        return new Response("nope", { status: 404 })
      })
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      expect(calls).toBe(1)
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.availability).toBe("unknown")
      instance.stop()
    })
  })

  test("an ambiguous 403 is retried instead of being cached as unprobeable", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      const instance = checker(ctx, [target()], async () => {
        calls++
        return new Response("Forbidden", { status: 403 })
      })
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      expect(calls).toBe(2)
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.availability).toBe("unknown")
      instance.stop()
    })
  })

  test("a cancelled probe never marks the endpoint unprobeable", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      const instance = checker(ctx, [target()], async () => {
        calls++
        throw new DOMException("Aborted", "AbortError")
      })
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      expect(calls).toBe(2)
      instance.stop()
    })
  })

  test("invalidate re-probes endpoints that were marked unsupported", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      const instance = checker(ctx, [target()], async () => {
        calls++
        return calls === 1 ? new Response("nope", { status: 404 }) : ok()
      })
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      instance.invalidate()
      await Bun.sleep(60)
      expect(calls).toBe(2)
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.availability).toBe("available")
      instance.stop()
    })
  })

  test("scoped invalidation only re-probes the affected provider", async () => {
    await withInstance(async (ctx) => {
      const targets = [
        target({ providerID: "ascend", modelID: "m1" }),
        target({ providerID: "other", modelID: "m1" }),
      ]
      ModelStatus.registerModels(targets.map((item) => ({ providerID: item.providerID, modelID: item.modelID })))
      const calls: string[] = []
      const instance = checker(ctx, targets, async (url) => {
        calls.push(url)
        return ok()
      })
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      calls.length = 0
      instance.invalidate(["ascend"])
      await Bun.sleep(80)
      expect(calls).toEqual(["https://ascend.test/v1/models"])
      instance.stop()
    })
  })

  test("missing api key marks the model unavailable without sending a probe", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      const instance = checker(ctx, [target({ requiresApiKey: true, hasApiKey: false })], async () => {
        calls++
        return ok()
      })
      await instance.refresh({ all: true })
      await Bun.sleep(40)
      expect(calls).toBe(0)
      const status = ModelStatus.get(ModelKey.make("ascend", "m1"))
      expect(status?.availability).toBe("unavailable")
      expect(status?.reasonCode).toBe("AUTH_FAILED")
      expect(ModelStatus.health(ModelKey.make("ascend", "m1"))?.errorMessage).toContain("Missing API key")
      // 同步结束的任务不能残留在 tasks 里，否则后续刷新只会一直“复用”它。
      expect(instance.inFlight()).toBe(0)
      const second = await instance.refresh({ all: true })
      expect(second[0]?.reused).toBe(false)
      instance.stop()
    })
  })

  test("reuses an in-flight task instead of starting a second probe", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      let release: (() => void) | undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const instance = checker(ctx, [target()], async () => {
        calls++
        await gate
        return ok()
      })
      const first = await instance.refresh({ all: true })
      const second = await instance.refresh({ all: true })
      expect(first[0]?.reused).toBe(false)
      expect(second[0]?.reused).toBe(true)
      expect(second[0]?.taskId).toBe(first[0]?.taskId)
      release?.()
      await Bun.sleep(50)
      expect(calls).toBe(1)
      instance.stop()
    })
  })

  test("respects the concurrency limit", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.configure({ concurrency: 1 })
      const models = [
        target({ providerID: "a", modelID: "m" }),
        target({ providerID: "b", modelID: "m" }),
        target({ providerID: "c", modelID: "m" }),
      ]
      ModelStatus.registerModels(models.map((item) => ({ providerID: item.providerID, modelID: item.modelID })))
      let active = 0
      let peak = 0
      const instance = checker(ctx, models, async () => {
        active++
        peak = Math.max(peak, active)
        await Bun.sleep(20)
        active--
        return ok()
      })
      await instance.refresh({ all: true })
      await Bun.sleep(200)
      expect(peak).toBe(1)
      instance.stop()
    })
  })

  test("escalates provider failures across consecutive probes", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      const instance = checker(ctx, [target()], async () => new Response("boom", { status: 500 }))
      const key = ModelKey.make("ascend", "m1")
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      expect(ModelStatus.get(key)?.availability).toBe("unknown")
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      expect(ModelStatus.get(key)?.availability).toBe("busy")
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      expect(ModelStatus.get(key)?.availability).toBe("unavailable")
      expect(ModelStatus.get(key)?.reasonCode).toBe("PROVIDER_UNAVAILABLE")
      instance.stop()
    })
  })

  test("a successful probe recovers an unavailable provider", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let fail = true
      const instance = checker(ctx, [target()], async () => (fail ? new Response("boom", { status: 500 }) : ok()))
      const key = ModelKey.make("ascend", "m1")
      for (let i = 0; i < 3; i++) {
        await instance.refresh({ all: true })
        await Bun.sleep(30)
      }
      expect(ModelStatus.get(key)?.availability).toBe("unavailable")
      fail = false
      await instance.refresh({ all: true })
      await Bun.sleep(30)
      expect(ModelStatus.get(key)?.availability).toBe("available")
      instance.stop()
    })
  })

  test("rate limited probes suppress further probing until retry-after expires", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      const instance = checker(ctx, [target()], async () => {
        calls++
        return new Response("slow down", { status: 429, headers: { "retry-after": "60" } })
      })
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      expect(calls).toBe(1)
      const status = ModelStatus.get(ModelKey.make("ascend", "m1"))
      expect(status?.availability).toBe("busy")
      expect(status?.reasonCode).toBe("PROVIDER_RATE_LIMITED")

      await instance.refresh({ all: true })
      await Bun.sleep(50)
      expect(calls).toBe(1)
      instance.stop()
    })
  })

  test("network failures never escalate the provider to unavailable", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      const instance = checker(ctx, [target()], async () => {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } })
      })
      const key = ModelKey.make("ascend", "m1")
      for (let i = 0; i < 4; i++) {
        await instance.refresh({ all: true })
        await Bun.sleep(30)
      }
      const status = ModelStatus.get(key)
      expect(status?.availability).toBe("unknown")
      expect(status?.reasonCode).toBe("NETWORK_ERROR")
      instance.stop()
    })
  })

  test("manual refreshes are rate limited", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      const instance = checker(ctx, [target()], async () => {
        calls++
        return ok()
      })
      await instance.refresh({ all: true, manual: true })
      await Bun.sleep(30)
      const second = await instance.refresh({ all: true, manual: true })
      await Bun.sleep(30)
      expect(second).toEqual([])
      expect(calls).toBe(1)
      instance.stop()
    })
  })

  test("a slow probe result cannot overwrite a newer call result", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let release: (() => void) | undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const instance = checker(ctx, [target()], async () => {
        await gate
        return new Response("boom", { status: 500 })
      })
      const key = ModelKey.make("ascend", "m1")
      await instance.refresh({ all: true })

      ModelStatus.track.begin({ requestID: "req_1", providerID: "ascend", modelID: "m1", kind: "primary" })
      ModelStatus.track.end("req_1", "success")
      expect(ModelStatus.get(key)?.availability).toBe("available")

      release?.()
      await Bun.sleep(50)
      expect(ModelStatus.get(key)?.availability).toBe("available")
      instance.stop()
    })
  })

  test("stop aborts in-flight probes and releases the checker", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let aborted = false
      const instance = checker(ctx, [target()], ((_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true
            reject(new DOMException("Aborted", "AbortError"))
          })
        })) as never)
      await instance.refresh({ all: true })
      await Bun.sleep(30)
      expect(instance.inFlight()).toBe(1)
      instance.stop()
      await Bun.sleep(30)
      expect(aborted).toBe(true)
      expect(instance.inFlight()).toBe(0)
      expect(await instance.refresh({ all: true })).toEqual([])
    })
  })

  test("a disabled feature stops probing", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      const instance = checker(ctx, [target()], async () => {
        calls++
        return ok()
      })
      ModelStatus.configure({ enabled: false })
      expect(await instance.refresh({ all: true })).toEqual([])
      await Bun.sleep(30)
      expect(calls).toBe(0)
      instance.stop()
    })
  })

  test("refresh by model key probes the owning provider", async () => {
    await withInstance(async (ctx) => {
      const models = [target({ providerID: "a", modelID: "m" }), target({ providerID: "b", modelID: "m" })]
      ModelStatus.registerModels(models.map((item) => ({ providerID: item.providerID, modelID: item.modelID })))
      const calls: string[] = []
      const instance = checker(ctx, models, async (url) => {
        calls.push(url)
        return ok()
      })
      await instance.refresh({ modelKeys: [ModelKey.make("b", "m")] })
      await Bun.sleep(50)
      expect(calls).toEqual(["https://b.test/v1/models"])
      instance.stop()
    })
  })

  test("refresh replaces in-flight tasks from an invalidated generation", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      let releaseFirst!: () => void
      let releaseSecond!: () => void
      const firstGate = new Promise<void>((resolve) => (releaseFirst = resolve))
      const secondGate = new Promise<void>((resolve) => (releaseSecond = resolve))
      const instance = checker(ctx, [target()], async () => {
        calls += 1
        await (calls === 1 ? firstGate : secondGate)
        return ok()
      })
      ModelStatus.invalidateHealth()
      const first = await instance.refresh({ all: true })
      expect(first[0]?.reused).toBe(false)
      expect(instance.inFlight()).toBe(1)
      ModelStatus.invalidateHealth()
      const second = await instance.refresh({ all: true })
      expect(second[0]?.reused).toBe(false)
      expect(second[0]?.taskId).not.toBe(first[0]?.taskId)
      expect(instance.inFlight()).toBe(1)
      releaseFirst()
      await Bun.sleep(30)
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.reasonCode).toBe("CHECKING")
      releaseSecond()
      await Bun.sleep(40)
      expect(calls).toBe(2)
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.availability).toBe("available")
      instance.stop()
    })
  })

  test("waitForTasks wakes on the first settled task and reports the remaining ones", async () => {
    await withInstance(async (ctx) => {
      const models = [
        target({ modelID: "m1" }),
        target({ modelID: "m2", endpoint: { url: "https://other.test/v1/models", headers: {} } }),
      ]
      ModelStatus.registerModels(models.map((item) => ({ providerID: item.providerID, modelID: item.modelID })))
      let releaseFirst!: () => void
      let releaseSecond!: () => void
      const firstGate = new Promise<void>((resolve) => (releaseFirst = resolve))
      const secondGate = new Promise<void>((resolve) => (releaseSecond = resolve))
      const instance = checker(ctx, models, async (url) => {
        await (url.includes("other") ? secondGate : firstGate)
        return ok()
      })
      const tasks = await instance.refresh({ all: true })
      expect(tasks).toHaveLength(2)
      const waited = instance.waitForTasks(
        tasks.map((task) => task.taskId),
        1000,
      )
      releaseFirst()
      const result = await waited
      expect(result.timedOut).toBe(false)
      expect(result.aborted).toBe(false)
      expect(result.remaining).toHaveLength(1)
      releaseSecond()
      instance.stop()
    })
  })

  test("waitForTasks times out without cancelling the shared probe", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const instance = checker(ctx, [target()], async () => {
        await gate
        return ok()
      })
      const tasks = await instance.refresh({ all: true })
      const result = await instance.waitForTasks(
        tasks.map((task) => task.taskId),
        20,
      )
      expect(result.timedOut).toBe(true)
      expect(result.remaining).toEqual(tasks.map((task) => task.taskId))
      expect(instance.inFlight()).toBe(1)
      release()
      await Bun.sleep(30)
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.availability).toBe("available")
      instance.stop()
    })
  })

  test("waitForTasks abort only stops the waiter, not the shared probe", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const instance = checker(ctx, [target()], async () => {
        await gate
        return ok()
      })
      const tasks = await instance.refresh({ all: true })
      const controller = new AbortController()
      const waited = instance.waitForTasks(
        tasks.map((task) => task.taskId),
        1000,
        controller.signal,
      )
      controller.abort()
      const result = await waited
      expect(result.aborted).toBe(true)
      expect(result.remaining).toEqual(tasks.map((task) => task.taskId))
      expect(instance.inFlight()).toBe(1)
      release()
      await Bun.sleep(30)
      instance.stop()
    })
  })

  test("exact model refresh probes only the endpoint groups containing requested models", async () => {
    await withInstance(async (ctx) => {
      const models = [
        target({ modelID: "m1", endpoint: { url: "https://a.test/v1/models", headers: {} } }),
        target({ modelID: "m2", endpoint: { url: "https://b.test/v1/models", headers: {} } }),
      ]
      ModelStatus.registerModels(models.map((item) => ({ providerID: item.providerID, modelID: item.modelID })))
      const calls: string[] = []
      const instance = checker(ctx, models, async (url) => {
        calls.push(url)
        return ok()
      })
      await instance.refresh({ modelKeys: [ModelKey.make("ascend", "m1")], exact: true })
      await Bun.sleep(40)
      expect(calls).toEqual(["https://a.test/v1/models"])
      expect(ModelStatus.get(ModelKey.make("ascend", "m2"))?.availability).toBe("unknown")
      instance.stop()
    })
  })

  test("refresh discards targets fetched across a generation change and retries once", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let listCalls = 0
      let oldProbes = 0
      let newProbes = 0
      let signalStarted!: () => void
      let releaseFirst!: () => void
      const started = new Promise<void>((resolve) => (signalStarted = resolve))
      const gate = new Promise<void>((resolve) => (releaseFirst = resolve))
      const oldTarget = {
        ...target({ modelID: "m1" }),
        endpoint: {
          url: "https://old.test/v1/models",
          headers: {},
          fetchImpl: async () => {
            oldProbes += 1
            return ok()
          },
        },
      }
      const newTarget = {
        ...target({ modelID: "m1" }),
        endpoint: {
          url: "https://new.test/v1/models",
          headers: {},
          fetchImpl: async () => {
            newProbes += 1
            return ok()
          },
        },
      }
      const instance = ModelStatusHealth.createChecker({
        ctx: ctx as never,
        listTargets: async () => {
          listCalls += 1
          if (listCalls === 1) {
            signalStarted()
            await gate
            return [oldTarget]
          }
          return [newTarget]
        },
      })
      ModelStatusHealth.setChecker(ctx.directory, instance)
      const pending = instance.refresh({ all: true })
      await started
      ModelStatus.invalidateHealth()
      releaseFirst()
      const tasks = await pending
      expect(listCalls).toBe(2)
      expect(oldProbes).toBe(0)
      expect(tasks).toHaveLength(1)
      await Bun.sleep(30)
      expect(newProbes).toBe(1)
      expect(ModelStatus.get(ModelKey.make("ascend", "m1"))?.availability).toBe("available")
      instance.stop()
    })
  })

  test("refresh stops when cancelled during target acquisition", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let probes = 0
      let signalStarted!: () => void
      let release!: () => void
      const started = new Promise<void>((resolve) => (signalStarted = resolve))
      const gate = new Promise<void>((resolve) => (release = resolve))
      const instance = ModelStatusHealth.createChecker({
        ctx: ctx as never,
        listTargets: async () => {
          signalStarted()
          await gate
          return [
            {
              ...target({ modelID: "m1" }),
              endpoint: {
                url: "https://old.test/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  return ok()
                },
              },
            },
          ]
        },
      })
      ModelStatusHealth.setChecker(ctx.directory, instance)
      const controller = new AbortController()
      const pending = instance.refresh({ all: true, signal: controller.signal })
      await started
      controller.abort()
      release()
      expect(await pending).toEqual([])
      expect(probes).toBe(0)
      instance.stop()
    })
  })

  test("refresh stops when the checker stops during target acquisition", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let probes = 0
      let signalStarted!: () => void
      let release!: () => void
      const started = new Promise<void>((resolve) => (signalStarted = resolve))
      const gate = new Promise<void>((resolve) => (release = resolve))
      const instance = ModelStatusHealth.createChecker({
        ctx: ctx as never,
        listTargets: async () => {
          signalStarted()
          await gate
          return [
            {
              ...target({ modelID: "m1" }),
              endpoint: {
                url: "https://old.test/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  return ok()
                },
              },
            },
          ]
        },
      })
      ModelStatusHealth.setChecker(ctx.directory, instance)
      const pending = instance.refresh({ all: true })
      await started
      instance.stop()
      release()
      expect(await pending).toEqual([])
      expect(probes).toBe(0)
    })
  })

  test("refresh stops after a second generation change during target acquisition", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let listCalls = 0
      let probes = 0
      let startFirst!: () => void
      let startSecond!: () => void
      let releaseFirst!: () => void
      let releaseSecond!: () => void
      const firstStarted = new Promise<void>((resolve) => (startFirst = resolve))
      const secondStarted = new Promise<void>((resolve) => (startSecond = resolve))
      const firstGate = new Promise<void>((resolve) => (releaseFirst = resolve))
      const secondGate = new Promise<void>((resolve) => (releaseSecond = resolve))
      const instance = ModelStatusHealth.createChecker({
        ctx: ctx as never,
        listTargets: async () => {
          listCalls += 1
          if (listCalls === 1) {
            startFirst()
            await firstGate
            return [target({ modelID: "m1" })]
          }
          if (listCalls === 2) {
            startSecond()
            await secondGate
            return [target({ modelID: "m1" })]
          }
          return [
            {
              ...target({ modelID: "m1" }),
              endpoint: {
                url: "https://third.test/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  return ok()
                },
              },
            },
          ]
        },
      })
      ModelStatusHealth.setChecker(ctx.directory, instance)
      const pending = instance.refresh({ all: true })
      await firstStarted
      ModelStatus.invalidateHealth()
      releaseFirst()
      await secondStarted
      ModelStatus.invalidateHealth()
      releaseSecond()
      expect(await pending).toEqual([])
      expect(listCalls).toBe(2)
      expect(probes).toBe(0)
      instance.stop()
    })
  })

  test("waitForTasks returns immediately when some requested tasks already completed", async () => {
    await withInstance(async (ctx) => {
      const models = [
        target({ modelID: "m1" }),
        target({ modelID: "m2", endpoint: { url: "https://other.test/v1/models", headers: {} } }),
      ]
      ModelStatus.registerModels(models.map((item) => ({ providerID: item.providerID, modelID: item.modelID })))
      let releaseFirst!: () => void
      let releaseSecond!: () => void
      const firstGate = new Promise<void>((resolve) => (releaseFirst = resolve))
      const secondGate = new Promise<void>((resolve) => (releaseSecond = resolve))
      const instance = checker(ctx, models, async (url) => {
        await (url.includes("other") ? secondGate : firstGate)
        return ok()
      })
      const tasks = await instance.refresh({ all: true })
      expect(tasks).toHaveLength(2)
      releaseFirst()
      await Bun.sleep(30)
      expect(instance.inFlight()).toBe(1)
      const result = await instance.waitForTasks(
        tasks.map((task) => task.taskId),
        200,
      )
      expect(result.timedOut).toBe(false)
      expect(result.aborted).toBe(false)
      expect(result.remaining).toHaveLength(1)
      releaseSecond()
      instance.stop()
    })
  })

  test("waitForTasks returns immediately when all requested tasks already completed", async () => {
    await withInstance(async (ctx) => {
      const models = [
        target({ modelID: "m1" }),
        target({ modelID: "m2", endpoint: { url: "https://other.test/v1/models", headers: {} } }),
      ]
      ModelStatus.registerModels(models.map((item) => ({ providerID: item.providerID, modelID: item.modelID })))
      const instance = checker(ctx, models, async () => ok())
      const tasks = await instance.refresh({ all: true })
      await Bun.sleep(40)
      expect(instance.inFlight()).toBe(0)
      const result = await instance.waitForTasks(
        tasks.map((task) => task.taskId),
        200,
      )
      expect(result.timedOut).toBe(false)
      expect(result.remaining).toEqual([])
      instance.stop()
    })
  })

  test("providers outside the probe whitelist are never probed", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "anthropic", modelID: "m" }])
      let calls = 0
      const instance = checker(ctx, [target({ providerID: "anthropic", npm: "@ai-sdk/anthropic" })], async () => {
        calls++
        return ok()
      })
      await instance.refresh({ all: true })
      await Bun.sleep(40)
      expect(calls).toBe(0)
      instance.stop()
    })
  })
})
