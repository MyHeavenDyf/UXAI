import { afterEach, describe, expect, test } from "bun:test"
import { ModelStatus } from "../../src/model-status/manager"
import { ModelStatusHealth } from "../../src/model-status/health"
import type { FetchLike, ProviderSummary } from "../../src/model-status/probe"
import { ModelKey } from "../../src/model-status/key"
import { disposeAllInstances, provideTestInstance, tmpdir } from "../fixture/fixture"

function provider(id: string, models = ["m1", "m2"]): ProviderSummary {
  return {
    id,
    source: "config",
    key: "key",
    options: { baseURL: `https://${id}.test/v1` },
    models: Object.fromEntries(
      models.map((model) => [model, { id: model, api: { id: model, url: `https://${id}.test/v1`, npm: "@ai-sdk/openai-compatible" } }]),
    ),
  }
}

async function withInstance(fn: (ctx: { directory: string }) => Promise<void> | void) {
  await using tmp = await tmpdir()
  await provideTestInstance({ directory: tmp.path, fn: () => fn({ directory: tmp.path }) })
}

function checker(
  ctx: { directory: string },
  providers: ProviderSummary[],
  fetchImpl: FetchLike,
  overrides: Partial<ModelStatusHealth.CheckerOptions> = {},
) {
  const instance = ModelStatusHealth.createChecker({
    ctx: ctx as never,
    listProviders: async () => providers,
    fetchImpl,
    ...overrides,
  })
  ModelStatusHealth.setChecker(ctx.directory, instance)
  return instance
}

const ok = () => new Response("{}", { status: 200 })

afterEach(async () => {
  ModelStatus.configure(undefined)
  await disposeAllInstances()
})

describe("ModelStatusHealth", () => {
  test("probes each provider instance once regardless of model count", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([
        { providerID: "ascend", modelID: "m1" },
        { providerID: "ascend", modelID: "m2" },
      ])
      const calls: string[] = []
      const instance = checker(ctx, [provider("ascend")], async (input: any) => {
        calls.push(String(input))
        return ok()
      })
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      expect(calls).toEqual(["https://ascend.test/v1/models"])
      const status = ModelStatus.get(ModelKey.make("ascend", "m1"))
      expect(status?.availability).toBe("available")
      expect(status?.reasonCode).toBe("IDLE")
      instance.stop()
    })
  })

  test("marks unsupported providers unprobeable and stops retrying them", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      const instance = checker(ctx, [provider("ascend")], async () => {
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

  test("reuses an in-flight task instead of starting a second probe", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "m1" }])
      let calls = 0
      let release: (() => void) | undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const instance = checker(ctx, [provider("ascend")], async () => {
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
      ModelStatus.registerModels([
        { providerID: "a", modelID: "m" },
        { providerID: "b", modelID: "m" },
        { providerID: "c", modelID: "m" },
      ])
      let active = 0
      let peak = 0
      const instance = checker(ctx, [provider("a"), provider("b"), provider("c")], async () => {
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
      const instance = checker(ctx, [provider("ascend")], async () => new Response("boom", { status: 500 }))
      const key = ModelKey.make("ascend", "m1")
      await instance.refresh({ all: true })
      await Bun.sleep(50)
      expect(ModelStatus.get(key)?.availability).toBe("unknown")
      expect(ModelStatus.get(key)?.reasonCode).toBe("PROVIDER_ERROR_TRANSIENT")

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
      const instance = checker(ctx, [provider("ascend")], async () => (fail ? new Response("boom", { status: 500 }) : ok()))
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
      const instance = checker(ctx, [provider("ascend")], async () => {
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
      const instance = checker(ctx, [provider("ascend")], async () => {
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
      const instance = checker(ctx, [provider("ascend")], async () => {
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
      const instance = checker(ctx, [provider("ascend")], async () => {
        await gate
        return new Response("boom", { status: 500 })
      })
      const key = ModelKey.make("ascend", "m1")
      await instance.refresh({ all: true })

      // a real call succeeds while the probe is still in flight
      ModelStatus.track.begin({ requestID: "req_1", providerID: "ascend", modelID: "m1", kind: "primary" })
      ModelStatus.track.end("req_1", "success")
      expect(ModelStatus.get(key)?.availability).toBe("available")

      release?.()
      await Bun.sleep(50)
      // the older probe result must not clobber the newer success
      expect(ModelStatus.get(key)?.availability).toBe("available")
      instance.stop()
    })
  })

  test("refresh by model key probes the owning provider", async () => {
    await withInstance(async (ctx) => {
      ModelStatus.registerModels([
        { providerID: "a", modelID: "m" },
        { providerID: "b", modelID: "m" },
      ])
      const calls: string[] = []
      const instance = checker(ctx, [provider("a"), provider("b")], async (input: any) => {
        calls.push(String(input))
        return ok()
      })
      await instance.refresh({ modelKeys: [ModelKey.make("b", "m")] })
      await Bun.sleep(50)
      expect(calls).toEqual(["https://b.test/v1/models"])
      instance.stop()
    })
  })
})
