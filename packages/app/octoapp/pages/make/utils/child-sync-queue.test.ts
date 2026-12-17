import { describe, expect, test } from "bun:test"
import { createChildSyncQueue } from "./child-sync-queue"

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe("createChildSyncQueue", () => {
  test("就绪后才 drain，且高优先级先执行", async () => {
    const synced: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        synced.push(id)
        return true
      },
      isLoaded: () => false,
      probeReady: async () => true,
    })

    queue.enqueue("low", "scan", 1)
    queue.enqueue("high", "ended", 3)
    await tick()
    await tick()

    expect(synced).toEqual(["high", "low"])
  })

  test("未就绪按退避重试，超限后本轮放弃且不发请求", async () => {
    let probes = 0
    let gaveUp = false
    const synced: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        synced.push(id)
        return true
      },
      isLoaded: () => false,
      probeReady: async () => {
        probes++
        return false
      },
      maxAttempts: 3,
      retryDelayMs: 1,
      sleep: async () => {},
      onGiveUp: () => {
        gaveUp = true
      },
    })

    queue.enqueue("child", "scan")
    await tick()
    await tick()

    expect(probes).toBe(3)
    expect(gaveUp).toBe(true)
    expect(synced).toEqual([])
    // 任务保留在队列，等待 resume / 再次入队
    expect(queue.pending()).toBe(1)
  })

  test("放弃后主会话就绪：resume() 让原任务自动执行", async () => {
    let ready = false
    const synced: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        synced.push(id)
        return true
      },
      isLoaded: () => false,
      probeReady: async () => ready,
      maxAttempts: 2,
      retryDelayMs: 1,
      sleep: async () => {},
    })

    queue.enqueue("child", "scan")
    await tick()
    await tick()
    expect(synced).toEqual([])

    // 主会话真正就绪后触发 resume（不需要用户切换会话或新任务入队）
    ready = true
    queue.resume()
    await tick()
    await tick()

    expect(synced).toEqual(["child"])
    expect(queue.pending()).toBe(0)
  })

  test("放弃后同一任务再次 enqueue 会重新调度", async () => {
    let probes = 0
    let ready = false
    const synced: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        synced.push(id)
        return true
      },
      isLoaded: () => false,
      probeReady: async () => {
        probes++
        return ready
      },
      maxAttempts: 1,
      retryDelayMs: 1,
      sleep: async () => {},
    })

    queue.enqueue("child", "scan")
    await tick()
    expect(synced).toEqual([])
    expect(queue.pending()).toBe(1)

    ready = true
    queue.enqueue("child", "scan")
    await tick()
    await tick()

    expect(synced).toEqual(["child"])
    expect(queue.pending()).toBe(0)
  })

  test("同一 token 只保留一个就绪探测 waiter", async () => {
    let probes = 0
    const queue = createChildSyncQueue({
      sync: async () => true,
      isLoaded: () => false,
      probeReady: async () => {
        probes++
        return false
      },
      maxAttempts: 1,
      sleep: async () => {},
    })

    queue.enqueue("a", "scan")
    queue.enqueue("b", "scan")
    queue.enqueue("c", "scan")
    await tick()
    await tick()

    expect(probes).toBe(1)
  })

  test("已加载的子会话不再入队", async () => {
    const synced: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        synced.push(id)
        return true
      },
      isLoaded: (id) => id === "loaded",
      probeReady: async () => true,
    })

    queue.enqueue("loaded", "scan")
    await tick()
    expect(synced).toEqual([])
  })

  test("A 的 drain 未完成时切换到 B：B 的队列不被旧 drain 阻塞", async () => {
    const gate = deferred()
    const synced: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        synced.push(id)
        if (id === "a-child") await gate.promise
        return true
      },
      isLoaded: () => false,
      probeReady: async () => true,
    })

    queue.enqueue("a-child", "scan")
    await tick()
    expect(synced).toEqual(["a-child"])

    queue.reset()
    queue.enqueue("b-child", "scan")
    await tick()
    await tick()

    expect(synced).toEqual(["a-child", "b-child"])

    gate.resolve()
    await tick()
    expect(synced).toEqual(["a-child", "b-child"])
  })

  test("sync 返回 false 时按有限次数重试，仍失败则丢弃且不阻塞后续任务", async () => {
    const attempts: string[] = []
    const failures: Array<{ id: string; final: boolean }> = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        attempts.push(id)
        return id !== "flaky"
      },
      isLoaded: () => false,
      probeReady: async () => true,
      maxSyncRetries: 2,
      syncRetryDelayMs: 1,
      sleep: async () => {},
      onSyncFailed: (id, _source, _attempt, final) => failures.push({ id, final }),
    })

    queue.enqueue("flaky", "scan", 2)
    queue.enqueue("next", "scan", 1)
    await tick()
    await tick()
    await tick()

    // flaky: 1 次初始 + 2 次重试 = 3 次；next 只执行 1 次
    expect(attempts.filter((id) => id === "flaky").length).toBe(3)
    expect(attempts.filter((id) => id === "next").length).toBe(1)
    expect(failures.at(-1)).toEqual({ id: "flaky", final: true })
    expect(queue.pending()).toBe(0)
  })

  test("最终失败的任务保留在 failed 表，resume() 会重新入队执行", async () => {
    let fail = true
    const attempts: string[] = []
    const dropped: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        attempts.push(id)
        return !fail
      },
      isLoaded: () => false,
      probeReady: async () => true,
      maxSyncRetries: 0,
      syncRetryDelayMs: 1,
      maxTotalAttempts: 6,
      sleep: async () => {},
      onSyncDropped: (id) => dropped.push(id),
    })

    queue.enqueue("flaky", "scan")
    await tick()
    await tick()
    expect(attempts).toEqual(["flaky"])
    expect(queue.pending()).toBe(0)
    expect(queue.failedCount()).toBe(1)

    // 主会话就绪后 resume：失败任务重新入队并执行
    fail = false
    queue.resume()
    await tick()
    await tick()

    expect(attempts).toEqual(["flaky", "flaky"])
    expect(queue.failedCount()).toBe(0)
    expect(dropped).toEqual([])
  })

  test("累计尝试达到上限后彻底丢弃，不再重试", async () => {
    const dropped: Array<{ id: string; attempts: number }> = []
    const queue = createChildSyncQueue({
      sync: async () => false,
      isLoaded: () => false,
      probeReady: async () => true,
      maxSyncRetries: 0,
      syncRetryDelayMs: 1,
      maxTotalAttempts: 2,
      sleep: async () => {},
      onSyncDropped: (id, _source, attempts) => dropped.push({ id, attempts }),
    })

    queue.enqueue("flaky", "scan")
    await tick()
    await tick()
    expect(queue.failedCount()).toBe(1)

    queue.resume()
    await tick()
    await tick()

    expect(dropped).toEqual([{ id: "flaky", attempts: 2 }])
    expect(queue.failedCount()).toBe(0)
    expect(queue.pending()).toBe(0)
  })

  test("resume 跳过已加载的失败任务", async () => {
    let loaded = false
    const attempts: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        attempts.push(id)
        return false
      },
      isLoaded: () => loaded,
      probeReady: async () => true,
      maxSyncRetries: 0,
      sleep: async () => {},
    })

    queue.enqueue("child", "scan")
    await tick()
    await tick()
    expect(queue.failedCount()).toBe(1)

    loaded = true
    queue.resume()
    await tick()
    await tick()

    expect(attempts).toEqual(["child"])
    expect(queue.pending()).toBe(0)
  })

  test("sync 抛异常时同样按重试处理，不阻塞后续任务", async () => {
    const synced: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        synced.push(id)
        if (id === "boom") throw new Error("sync failed")
        return true
      },
      isLoaded: () => false,
      probeReady: async () => true,
      maxSyncRetries: 1,
      syncRetryDelayMs: 1,
      sleep: async () => {},
    })

    queue.enqueue("boom", "scan", 2)
    queue.enqueue("next", "scan", 1)
    await tick()
    await tick()
    await tick()

    expect(synced.filter((id) => id === "boom").length).toBe(2)
    expect(synced.filter((id) => id === "next").length).toBe(1)
  })
})
