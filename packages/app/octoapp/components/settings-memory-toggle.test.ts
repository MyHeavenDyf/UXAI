import { describe, expect, test } from "bun:test"
import type { Config } from "@opencode-ai/sdk/v2/client"
import { createMemoryToggle, memoryEnabledOf, type MemoryInfo } from "./settings-memory-toggle"

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void }

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// settle 掉 updateConfig 后,refreshConfig 要到下一个微任务才被调用;用宏任务兜底冲刷
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const SYNC_FAILED = "sync-failed-message"

const cfg = (memory?: MemoryInfo): Config => (memory ? { memory } : {}) as Config

function harness(input?: { ready?: boolean }) {
  const patches: Array<Deferred<Config>> = []
  const configPatches: Config[] = []
  const refreshes: Array<Deferred<Config>> = []
  const errors: string[] = []

  const toggle = createMemoryToggle({
    configReady: () => input?.ready ?? true,
    updateConfig: (config) => {
      configPatches.push(config)
      const next = deferred<Config>()
      patches.push(next)
      return next.promise
    },
    refreshConfig: () => {
      const next = deferred<Config>()
      refreshes.push(next)
      return next.promise
    },
    syncFailed: () => SYNC_FAILED,
    onError: (message) => errors.push(message),
  })

  return { toggle, patches, configPatches, refreshes, errors }
}

describe("createMemoryToggle", () => {
  test("flips optimistically and stays pending until config sync completes", async () => {
    const h = harness()
    const flow = h.toggle.toggle(false)

    expect(h.toggle.optimistic()).toBe(false)
    expect(h.toggle.pending()).toBe(true)

    h.patches[0]!.resolve(cfg({ enabled: false }))
    await flush()
    h.refreshes[0]!.resolve(cfg({ enabled: false }))
    await flow

    expect(h.toggle.optimistic()).toBeUndefined()
    expect(h.toggle.pending()).toBe(false)
    expect(h.errors).toEqual([])
  })

  test("sends only memory.enabled so other memory fields are never overwritten", async () => {
    const h = harness()
    const flow = h.toggle.toggle(false)

    expect(h.configPatches).toEqual([cfg({ enabled: false })])

    h.patches[0]!.resolve(cfg({ enabled: false }))
    await flush()
    h.refreshes[0]!.resolve(cfg({ enabled: false, model: "x/y", budget_tokens: 900 }))
    await flow
    expect(h.errors).toEqual([])
  })

  test("ignores clicks while a toggle is pending (no concurrent PATCH)", async () => {
    const h = harness()
    const first = h.toggle.toggle(true)
    h.toggle.toggle(false)
    h.toggle.toggle(true)

    expect(h.configPatches.length).toBe(1)

    h.patches[0]!.resolve(cfg({ enabled: true }))
    await flush()
    h.refreshes[0]!.resolve(cfg({ enabled: true }))
    await first

    const second = h.toggle.toggle(false)
    expect(h.configPatches.length).toBe(2)
    h.patches[1]!.resolve(cfg({ enabled: false }))
    await flush()
    h.refreshes[1]!.resolve(cfg({ enabled: false }))
    await second
  })

  test("ignores clicks when config is not loaded yet", async () => {
    const h = harness({ ready: false })
    await h.toggle.toggle(true)
    expect(h.configPatches).toEqual([])
    expect(h.toggle.optimistic()).toBeUndefined()
    expect(h.toggle.pending()).toBe(false)
  })

  test("restores server state and reports error after PATCH failure", async () => {
    const h = harness()
    const flow = h.toggle.toggle(false)

    h.patches[0]!.reject(new Error("network down"))
    await flush()
    // PATCH 失败:只走 catch 里的补拉,不进入成功路径的同步校验
    h.refreshes[0]!.resolve(cfg({ enabled: true }))
    await flow

    expect(h.errors).toEqual(["network down"])
    expect(h.toggle.optimistic()).toBeUndefined()
    expect(h.toggle.pending()).toBe(false)
    expect(h.refreshes.length).toBe(1)
  })

  test("reports sync failure when PATCH succeeds but refresh fails", async () => {
    const h = harness()
    const flow = h.toggle.toggle(false)

    h.patches[0]!.resolve(cfg({ enabled: false }))
    await flush()
    h.refreshes[0]!.reject(new Error("get failed"))
    await flush()
    h.refreshes[1]!.resolve(cfg({ enabled: false }))
    await flow

    expect(h.errors).toEqual(["get failed"])
    expect(h.toggle.pending()).toBe(false)
  })

  test("reports sync failure when saved value does not match the toggle", async () => {
    const h = harness()
    const flow = h.toggle.toggle(false)

    h.patches[0]!.resolve(cfg({ enabled: false }))
    await flush()
    h.refreshes[0]!.resolve(cfg({ enabled: true }))
    await flush()
    h.refreshes[1]!.resolve(cfg({ enabled: true }))
    await flow

    expect(h.errors).toEqual([SYNC_FAILED])
    expect(h.toggle.optimistic()).toBeUndefined()
  })

  test("a failed toggle can be retried once pending clears", async () => {
    const h = harness()
    const first = h.toggle.toggle(false)
    h.patches[0]!.reject(new Error("boom"))
    await flush()
    h.refreshes[0]!.resolve(cfg({ enabled: true }))
    await first

    const second = h.toggle.toggle(false)
    expect(h.configPatches.length).toBe(2)
    h.patches[1]!.resolve(cfg({ enabled: false }))
    await flush()
    h.refreshes[1]!.resolve(cfg({ enabled: false }))
    await second
    expect(h.errors).toEqual(["boom"])
  })
})

describe("memoryEnabledOf", () => {
  test("defaults to enabled when memory config is absent (backend default)", () => {
    expect(memoryEnabledOf(undefined)).toBe(true)
    expect(memoryEnabledOf({})).toBe(true)
    expect(memoryEnabledOf({ enabled: true })).toBe(true)
    expect(memoryEnabledOf({ enabled: false })).toBe(false)
  })
})
