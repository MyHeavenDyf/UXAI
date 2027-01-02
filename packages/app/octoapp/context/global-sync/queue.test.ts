import { describe, expect, test } from "bun:test"
import { createRefreshQueue, type RefreshControl, type RefreshQueueOpts } from "./queue"
import { directoryKey } from "./utils"

const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

describe("createRefreshQueue", () => {
  test("clears queued directories by normalized key", async () => {
    const calls: string[] = []
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory) => {
        calls.push(directory)
      },
    })

    queue.push("C:\\tmp\\demo")
    queue.clear("C:/tmp/demo")

    await tick()

    expect(calls).toEqual([])
    queue.dispose()
  })

  test("passes the original directory to bootstrapInstance", async () => {
    const calls: string[] = []
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory) => {
        calls.push(directory)
      },
    })

    queue.push("C:\\tmp\\demo")

    await tick()

    expect(calls).toEqual(["C:\\tmp\\demo"])
    queue.dispose()
  })

  test("forwards opts to bootstrapInstance (SSE 重连补拉标记)", async () => {
    const calls: Array<{ directory: string; opts?: { trustStatusSnapshot?: boolean } }> = []
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory, opts) => {
        calls.push({ directory, opts })
      },
    })

    queue.push("C:\\tmp\\demo", { trustStatusSnapshot: true })
    queue.push("C:\\tmp\\other")

    await tick()

    expect(calls).toEqual([
      { directory: "C:\\tmp\\demo", opts: { trustStatusSnapshot: true } },
      { directory: "C:\\tmp\\other", opts: undefined },
    ])
    queue.dispose()
  })

  test("high 优先级先于已入队的 normal 目录", async () => {
    const calls: string[] = []
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory) => {
        calls.push(directory)
      },
    })

    queue.push("/a")
    queue.push("/b")
    queue.push("/c", undefined, "high")

    for (let attempt = 0; calls.length < 3 && attempt < 50; attempt++) await tick()

    expect(calls).toEqual(["/c", "/a", "/b"])
    queue.dispose()
  })

  test("同批最多 2 个目录并发", async () => {
    let active = 0
    let max = 0
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: async () => {
        active++
        max = Math.max(max, active)
        await new Promise((resolve) => setTimeout(resolve, 20))
        active--
      },
    })

    queue.push("/a")
    queue.push("/b")
    queue.push("/c")

    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(max).toBe(2)
    queue.dispose()
  })

  test("clear 后在途任务能通过 control 感知取消", async () => {
    let control: RefreshControl | undefined
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: async (_directory, _opts, current) => {
        control = current
        started.resolve()
        await release.promise
      },
    })

    queue.push("/a")
    await started.promise
    expect(control?.cancelled()).toBe(false)

    queue.clear("/a")
    expect(control?.cancelled()).toBe(true)

    release.resolve()
    queue.dispose()
  })

  test("dispose 后不再调度新任务,且在途任务感知取消", async () => {
    const calls: string[] = []
    let control: RefreshControl | undefined
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: async (directory, _opts, current) => {
        calls.push(directory)
        control = current
        started.resolve()
        await release.promise
      },
    })

    queue.push("/a")
    await started.promise
    queue.dispose()
    queue.push("/b")

    expect(control?.cancelled()).toBe(true)
    release.resolve()
    await tick()

    expect(calls).toEqual(["/a"])
  })

  test("paused 期间入队的目录在 resume 后执行", async () => {
    let paused = true
    const calls: string[] = []
    const queue = createRefreshQueue({
      paused: () => paused,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory) => {
        calls.push(directory)
      },
    })

    queue.push("/a")
    await tick()
    expect(calls).toEqual([])

    paused = false
    queue.resume()
    await tick()

    expect(calls).toEqual(["/a"])
    queue.dispose()
  })

  test("重新 push 保留已有 opts(不丢 SSE 重连标记)", async () => {
    const calls: Array<{ directory: string; opts?: RefreshQueueOpts }> = []
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory, opts) => {
        calls.push({ directory, opts })
      },
    })

    queue.push("/a", { trustStatusSnapshot: true })
    queue.push("/b")
    queue.push("/a")

    await tick()

    expect(calls.find((call) => call.directory === "/a")?.opts).toEqual({ trustStatusSnapshot: true })
    queue.dispose()
  })

  test("paused 且队列非空时不会忙循环调度", async () => {
    const original = globalThis.setTimeout
    let scheduled = 0
    globalThis.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      scheduled++
      return original(handler as () => void, timeout, ...args)
    }) as unknown as typeof globalThis.setTimeout

    try {
      let paused = false
      const calls: string[] = []
      const queue = createRefreshQueue({
        paused: () => paused,
        key: directoryKey,
        bootstrap: async () => {},
        bootstrapInstance: (directory) => {
          calls.push(directory)
          // 第一批执行完就进入 paused:此时队列里还剩一个目录。
          paused = true
        },
      })

      queue.push("/a")
      queue.push("/b")
      queue.push("/c")
      await new Promise((resolve) => original(resolve, 200))

      expect(calls).toEqual(["/a", "/b"])
      // 修复前:finally 无 paused 短路 → drain/schedule 自旋,200ms 内数百次 setTimeout。
      expect(scheduled).toBeLessThan(20)
      queue.dispose()
    } finally {
      globalThis.setTimeout = original
    }
  })

  test("优先级未提升的重复 push 保持队列位置", async () => {
    const calls: string[] = []
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory) => {
        calls.push(directory)
      },
    })

    queue.push("/a")
    queue.push("/b")
    queue.push("/a")

    await tick()

    expect(calls).toEqual(["/a", "/b"])
    queue.dispose()
  })
})

  test("high 优先级先于已入队的 normal 目录", async () => {
    const calls: string[] = []
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory) => {
        calls.push(directory)
      },
    })

    queue.push("/a")
    queue.push("/b")
    queue.push("/c", undefined, "high")

    for (let attempt = 0; calls.length < 3 && attempt < 50; attempt++) await tick()

    expect(calls).toEqual(["/c", "/a", "/b"])
    queue.dispose()
  })

  test("同批最多 2 个目录并发", async () => {
    let active = 0
    let max = 0
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: async () => {
        active++
        max = Math.max(max, active)
        await new Promise((resolve) => setTimeout(resolve, 20))
        active--
      },
    })

    queue.push("/a")
    queue.push("/b")
    queue.push("/c")

    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(max).toBe(2)
    queue.dispose()
  })

  test("clear 后在途任务能通过 control 感知取消", async () => {
    let control: RefreshControl | undefined
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: async (_directory, _opts, current) => {
        control = current
        started.resolve()
        await release.promise
      },
    })

    queue.push("/a")
    await started.promise
    expect(control?.cancelled()).toBe(false)

    queue.clear("/a")
    expect(control?.cancelled()).toBe(true)

    release.resolve()
    queue.dispose()
  })

  test("dispose 后不再调度新任务,且在途任务感知取消", async () => {
    const calls: string[] = []
    let control: RefreshControl | undefined
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: async (directory, _opts, current) => {
        calls.push(directory)
        control = current
        started.resolve()
        await release.promise
      },
    })

    queue.push("/a")
    await started.promise
    queue.dispose()
    queue.push("/b")

    expect(control?.cancelled()).toBe(true)
    release.resolve()
    await tick()

    expect(calls).toEqual(["/a"])
  })

  test("paused 期间入队的目录在 resume 后执行", async () => {
    let paused = true
    const calls: string[] = []
    const queue = createRefreshQueue({
      paused: () => paused,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory) => {
        calls.push(directory)
      },
    })

    queue.push("/a")
    await tick()
    expect(calls).toEqual([])

    paused = false
    queue.resume()
    await tick()

    expect(calls).toEqual(["/a"])
    queue.dispose()
  })

  test("重新 push 保留已有 opts(不丢 SSE 重连标记)", async () => {
    const calls: Array<{ directory: string; opts?: RefreshQueueOpts }> = []
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory, opts) => {
        calls.push({ directory, opts })
      },
    })

    queue.push("/a", { trustStatusSnapshot: true })
    queue.push("/b")
    queue.push("/a")

    await tick()

    expect(calls.find((call) => call.directory === "/a")?.opts).toEqual({ trustStatusSnapshot: true })
    queue.dispose()
  })

  test("paused 且队列非空时不会忙循环调度", async () => {
    const original = globalThis.setTimeout
    let scheduled = 0
    globalThis.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      scheduled++
      return original(handler as () => void, timeout, ...args)
    }) as unknown as typeof globalThis.setTimeout

    try {
      let paused = false
      const calls: string[] = []
      const queue = createRefreshQueue({
        paused: () => paused,
        key: directoryKey,
        bootstrap: async () => {},
        bootstrapInstance: (directory) => {
          calls.push(directory)
          // 第一批执行完就进入 paused:此时队列里还剩一个目录。
          paused = true
        },
      })

      queue.push("/a")
      queue.push("/b")
      queue.push("/c")
      await new Promise((resolve) => original(resolve, 200))

      expect(calls).toEqual(["/a", "/b"])
      // 修复前:finally 无 paused 短路 → drain/schedule 自旋,200ms 内数百次 setTimeout。
      expect(scheduled).toBeLessThan(20)
      queue.dispose()
    } finally {
      globalThis.setTimeout = original
    }
  })

  test("优先级未提升的重复 push 保持队列位置", async () => {
    const calls: string[] = []
    const queue = createRefreshQueue({
      paused: () => false,
      key: directoryKey,
      bootstrap: async () => {},
      bootstrapInstance: (directory) => {
        calls.push(directory)
      },
    })

    queue.push("/a")
    queue.push("/b")
    queue.push("/a")

    await tick()

    expect(calls).toEqual(["/a", "/b"])
    queue.dispose()
  })
