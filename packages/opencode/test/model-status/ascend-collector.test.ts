import { afterEach, describe, expect, test } from "bun:test"
import { ModelStatus } from "../../src/model-status/manager"
import { ModelStatusAscend } from "../../src/model-status/ascend"
import { Instance, type InstanceContext } from "../../src/project/instance"
import type { ProbeTarget } from "../../src/model-status/health"
import type { FetchLike } from "../../src/model-status/probe"
import { disposeAllInstances, provideTestInstance, tmpdir } from "../fixture/fixture"

function target(input: { modelID: string; endpoint: string; providerID?: string }): ProbeTarget {
  const providerID = input.providerID ?? "ascend"
  return {
    providerID,
    modelID: input.modelID,
    apiModelID: input.modelID,
    modelKey: `${providerID}::${encodeURIComponent(input.modelID)}`,
    npm: "@ai-sdk/openai-compatible",
    endpoint: { url: input.endpoint, headers: {} },
    requiresApiKey: false,
    hasApiKey: false,
  }
}

function summaryResponse(name: string, tps: number): Response {
  return new Response(
    JSON.stringify({
      success: true,
      data: {
        window_start: 1,
        window_end: 2,
        models: [{ model_name: name, avg_tps: tps, success_rate: 99, sample_count: 100 }],
      },
    }),
    { status: 200 },
  )
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function withInstance(fn: () => void | Promise<void>) {
  await using tmp = await tmpdir()
  await provideTestInstance({ directory: tmp.path, fn: () => fn() })
}

const baseAscend = {
  inference_hosts: ["a.ascend.test", "b.ascend.test"],
  summary_url: "https://perf.ascend.test/summary",
  data_scope: "global" as const,
}

afterEach(async () => {
  ModelStatus.configure(undefined)
  ModelStatus.reset()
  await disposeAllInstances()
})

describe("Ascend collector lifecycle", () => {
  test("does not schedule until configured and enabled, then starts, reconfigures and stops", async () => {
    await withInstance(async () => {
      const ctx = Instance.current
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }], ctx)
      let calls = 0
      const fetchImpl = (async () => {
        calls += 1
        return summaryResponse("glm", 60)
      }) as FetchLike
      const collector = ModelStatusAscend.createCollector({
        ctx,
        listTargets: async () => [target({ modelID: "glm", endpoint: "https://a.ascend.test/v1" })],
        fetchImpl,
      })
      ModelStatusAscend.setCollector(ctx.directory, collector)
      collector.start()
      expect(collector.scheduled()).toBe(false)
      expect(calls).toBe(0)

      ModelStatus.configure({ ascend: { ...baseAscend, enabled: false } }, ctx)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(calls).toBe(0)
      expect(collector.scheduled()).toBe(false)

      ModelStatus.configure({ ascend: { ...baseAscend, enabled: true } }, ctx)
      await waitFor(() => calls === 1)
      await waitFor(() => collector.scheduled())
      expect(ModelStatus.get("ascend::glm", ctx)?.gateway?.avgTps).toBe(60)

      ModelStatus.configure({ ascend: { ...baseAscend, enabled: false } }, ctx)
      await waitFor(() => !collector.scheduled())
      ModelStatusAscend.stopCollector(ctx.directory)
    })
  })

  test("reuses an in-flight refresh instead of running concurrent collections", async () => {
    await withInstance(async () => {
      const ctx = Instance.current
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }], ctx)
      ModelStatus.configure({ ascend: { ...baseAscend, enabled: true } }, ctx)
      let calls = 0
      let release: (() => void) | undefined
      const fetchImpl = (() => {
        calls += 1
        return new Promise<Response>((resolve) => {
          release = () => resolve(summaryResponse("glm", 60))
        })
      }) as FetchLike
      const collector = ModelStatusAscend.createCollector({
        ctx,
        listTargets: async () => [target({ modelID: "glm", endpoint: "https://a.ascend.test/v1" })],
        fetchImpl,
      })
      ModelStatusAscend.setCollector(ctx.directory, collector)
      collector.start()
      await waitFor(() => calls === 1)
      const first = collector.refresh()
      const second = collector.refresh()
      expect(calls).toBe(1)
      release?.()
      await Promise.all([first, second])
      await waitFor(() => collector.scheduled())
      expect(calls).toBe(1)
      ModelStatusAscend.stopCollector(ctx.directory)
    })
  })

  test("re-identifies targets after BaseURL invalidation", async () => {
    await withInstance(async () => {
      const ctx = Instance.current
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }], ctx)
      ModelStatus.configure({ ascend: { ...baseAscend, enabled: true } }, ctx)
      let current = target({ modelID: "glm", endpoint: "https://a.ascend.test/v1" })
      let calls = 0
      const fetchImpl = (async (url: string) => {
        calls += 1
        const names = new URL(url).searchParams.getAll("recent_model")
        return new Response(
          JSON.stringify({
            success: true,
            data: { models: names.map((name) => ({ model_name: name, avg_tps: calls === 1 ? 10 : 90 })) },
          }),
          { status: 200 },
        )
      }) as FetchLike
      const collector = ModelStatusAscend.createCollector({
        ctx,
        listTargets: async () => [current],
        fetchImpl,
      })
      ModelStatusAscend.setCollector(ctx.directory, collector)
      collector.start()
      await waitFor(() => calls === 1)
      await waitFor(() => collector.scheduled())

      current = target({ modelID: "glm", endpoint: "https://b.ascend.test/v1" })
      collector.invalidate()
      await waitFor(() => calls === 2)
      await waitFor(() => collector.scheduled())
      const evidence = ModelStatus.get("ascend::glm", ctx)?.gateway
      expect(evidence?.origin).toBe("https://b.ascend.test")
      expect(evidence?.avgTps).toBe(90)
      ModelStatusAscend.stopCollector(ctx.directory)
    })
  })

  test("degrades on timeout and stops cleanly on cancellation", async () => {
    await withInstance(async () => {
      const ctx = Instance.current
      ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }], ctx)
      ModelStatus.configure(
        { ascend: { ...baseAscend, enabled: true, timeout_ms: 10, inference_hosts: ["a.ascend.test"] } },
        ctx,
      )
      let aborted = false
      const fetchImpl = ((_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              aborted = true
              reject(new DOMException("aborted", "AbortError"))
            },
            { once: true },
          )
        })) as FetchLike
      const collector = ModelStatusAscend.createCollector({
        ctx,
        listTargets: async () => [target({ modelID: "glm", endpoint: "https://a.ascend.test/v1" })],
        fetchImpl,
      })
      ModelStatusAscend.setCollector(ctx.directory, collector)
      collector.start()
      await waitFor(() => aborted)
      await waitFor(() => collector.scheduled())
      expect(ModelStatus.get("ascend::glm", ctx)?.gateway).toBeUndefined()

      collector.stop()
      expect(collector.scheduled()).toBe(false)
    })
  })
})

describe("Ascend collector instance isolation", () => {
  test("keeps collection and evidence isolated between project instances", async () => {
    await using tmpA = await tmpdir()
    await using tmpB = await tmpdir()
    await provideTestInstance({
      directory: tmpA.path,
      fn: async () => {
        const ctxA = Instance.current
        await provideTestInstance({
          directory: tmpB.path,
          fn: async () => {
            const ctxB = Instance.current
            ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }], ctxA)
            ModelStatus.registerModels([{ providerID: "ascend", modelID: "glm" }], ctxB)
            ModelStatus.configure(
              {
                ascend: {
                  enabled: true,
                  inference_hosts: ["a.ascend.test"],
                  summary_url: "https://a-perf.test/summary",
                  data_scope: "global",
                },
              },
              ctxA,
            )
            ModelStatus.configure(
              {
                ascend: {
                  enabled: true,
                  inference_hosts: ["b.ascend.test"],
                  summary_url: "https://b-perf.test/summary",
                  data_scope: "global",
                },
              },
              ctxB,
            )
            const fetchImpl = (async (url: string) => {
              const host = new URL(url).hostname
              return summaryResponse("glm", host === "a-perf.test" ? 60 : 10)
            }) as FetchLike
            const collectorA = ModelStatusAscend.createCollector({
              ctx: ctxA,
              listTargets: async () => [target({ modelID: "glm", endpoint: "https://a.ascend.test/v1" })],
              fetchImpl,
            })
            const collectorB = ModelStatusAscend.createCollector({
              ctx: ctxB,
              listTargets: async () => [target({ modelID: "glm", endpoint: "https://b.ascend.test/v1" })],
              fetchImpl,
            })
            ModelStatusAscend.setCollector(ctxA.directory, collectorA)
            ModelStatusAscend.setCollector(ctxB.directory, collectorB)
            collectorA.start()
            collectorB.start()
            await waitFor(() => ModelStatus.get("ascend::glm", ctxA)?.gateway !== undefined)
            await waitFor(() => ModelStatus.get("ascend::glm", ctxB)?.gateway !== undefined)
            expect(ModelStatus.get("ascend::glm", ctxA)?.gateway).toMatchObject({
              origin: "https://a.ascend.test",
              avgTps: 60,
            })
            expect(ModelStatus.get("ascend::glm", ctxB)?.gateway).toMatchObject({
              origin: "https://b.ascend.test",
              avgTps: 10,
            })
            ModelStatusAscend.stopCollector(ctxA.directory)
            ModelStatusAscend.stopCollector(ctxB.directory)
          },
        })
      },
    })
  })
})
