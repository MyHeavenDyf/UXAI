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
  })

  test("已加载的子会话不再入队", async () => {
    const synced: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        synced.push(id)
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
      },
      isLoaded: () => false,
      probeReady: async () => true,
    })

    // 会话 A：入队并开始 drain，阻塞在 a-child
    queue.enqueue("a-child", "scan")
    await tick()
    expect(synced).toEqual(["a-child"])

    // 切换到会话 B：reset 清空旧队列并作废旧 drain
    queue.reset()
    queue.enqueue("b-child", "scan")
    await tick()
    await tick()

    // B 的任务必须已经执行（旧 drain 仍在途也不能挡住）
    expect(synced).toEqual(["a-child", "b-child"])

    // 旧会话请求允许完成，但不会再处理任何任务
    gate.resolve()
    await tick()
    expect(synced).toEqual(["a-child", "b-child"])
  })

  test("单个子会话同步失败不影响后续任务", async () => {
    const synced: string[] = []
    const queue = createChildSyncQueue({
      sync: async (id) => {
        synced.push(id)
        if (id === "boom") throw new Error("sync failed")
      },
      isLoaded: () => false,
      probeReady: async () => true,
    })

    queue.enqueue("boom", "scan", 2)
    queue.enqueue("next", "scan", 1)
    await tick()
    await tick()

    expect(synced).toEqual(["boom", "next"])
  })
})
