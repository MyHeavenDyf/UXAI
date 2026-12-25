import { describe, expect, test } from "bun:test"
import type { ServerConnection } from "@/context/server"
import { checkServerHealth, createHealthPoller, type ServerHealth } from "./server-health"

const server: ServerConnection.HttpBase = {
  url: "http://localhost:4096",
}

function abortFromInput(input: RequestInfo | URL, init?: RequestInit) {
  if (init?.signal) return init.signal
  if (input instanceof Request) return input.signal
  return undefined
}

describe("checkServerHealth", () => {
  test("returns healthy response with version", async () => {
    const fetch = (async () =>
      new Response(JSON.stringify({ healthy: true, version: "1.2.3" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch)

    expect(result).toEqual({ healthy: true, version: "1.2.3" })
  })

  test("returns unhealthy when request fails", async () => {
    const fetch = (async () => {
      throw new Error("network")
    }) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch)

    expect(result).toEqual({ healthy: false })
  })

  test("uses timeout fallback when AbortSignal.timeout is unavailable", async () => {
    const timeout = Object.getOwnPropertyDescriptor(AbortSignal, "timeout")
    Object.defineProperty(AbortSignal, "timeout", {
      configurable: true,
      value: undefined,
    })

    let aborted = false
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = abortFromInput(input, init)
        signal?.addEventListener(
          "abort",
          () => {
            aborted = true
            reject(new DOMException("Aborted", "AbortError"))
          },
          { once: true },
        )
      })) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch, {
      timeoutMs: 10,
    }).finally(() => {
      if (timeout) Object.defineProperty(AbortSignal, "timeout", timeout)
      if (!timeout) Reflect.deleteProperty(AbortSignal, "timeout")
    })

    expect(aborted).toBe(true)
    expect(result).toEqual({ healthy: false })
  })

  test("uses provided abort signal", async () => {
    let signal: AbortSignal | undefined
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      signal = abortFromInput(input, init)
      return new Response(JSON.stringify({ healthy: true, version: "1.2.3" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as unknown as typeof globalThis.fetch

    const abort = new AbortController()
    await checkServerHealth(server, fetch, {
      signal: abort.signal,
    })

    expect(signal).toBe(abort.signal)
  })

  test("retries transient failures and eventually succeeds", async () => {
    let count = 0
    const fetch = (async () => {
      count += 1
      if (count < 3) throw new TypeError("network")
      return new Response(JSON.stringify({ healthy: true, version: "1.2.3" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch, {
      retryCount: 2,
      retryDelayMs: 1,
    })

    expect(count).toBe(3)
    expect(result).toEqual({ healthy: true, version: "1.2.3" })
  })

  test("returns unhealthy when retries are exhausted", async () => {
    let count = 0
    const fetch = (async () => {
      count += 1
      throw new TypeError("network")
    }) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch, {
      retryCount: 2,
      retryDelayMs: 1,
    })

    expect(count).toBe(3)
    expect(result).toEqual({ healthy: false })
  })
})

describe("createHealthPoller", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  test("skips HTTP check while SSE events are recent, and reports healthy", async () => {
    let checks = 0
    const results: boolean[] = []
    const poller = createHealthPoller({
      check: () => {
        checks += 1
        return Promise.resolve({ healthy: false } as ServerHealth)
      },
      onResult: (healthy) => results.push(healthy),
      sseAlive: (ms) => ms > 0, // 恒真:模拟 SSE 心跳持续到达
      intervalMs: 20,
    })

    poller.start()
    await sleep(100)
    poller.stop()

    // 一轮 HTTP 都不发,但每轮都上报健康(事件流活着本身就是最强的健康证据)
    expect(checks).toBe(0)
    expect(results.length).toBeGreaterThanOrEqual(2)
    expect(results.every((x) => x === true)).toBe(true)
  })

  test("falls back to HTTP check when SSE is silent, backs off on failure and resets on success", async () => {
    let checks = 0
    const results: boolean[] = []
    const checkTimestamps: number[] = []
    let healthy = false
    const poller = createHealthPoller({
      check: () => {
        checks += 1
        checkTimestamps.push(Date.now())
        return Promise.resolve({ healthy } as ServerHealth)
      },
      onResult: (x) => results.push(x),
      sseAlive: () => false, // SSE 静默:必须走 HTTP
      intervalMs: 20,
      maxIntervalMs: 80,
    })

    poller.start()
    // 前两轮失败 → 间隔翻倍(20 → 40 → 80 封顶)
    await sleep(60)
    healthy = true
    // 恢复成功后回到基础间隔
    await sleep(200)
    poller.stop()

    expect(checks).toBeGreaterThanOrEqual(4)
    // 失败轮全部上报不健康,恢复后上报健康
    expect(results.some((x) => x === false)).toBe(true)
    expect(results[results.length - 1]).toBe(true)
    // 退避确实拉长了探测间隔(第 2-1 >= 基础间隔,后续至少有一对间隔 >= 40)
    const gaps: number[] = []
    for (let i = 1; i < checkTimestamps.length; i++) {
      gaps.push(checkTimestamps[i]! - checkTimestamps[i - 1]!)
    }
    expect(gaps.some((gap) => gap >= 35)).toBe(true)
  })

  test("stop cancels pending timers and a thrown check is treated as unhealthy", async () => {
    let checks = 0
    const results: boolean[] = []
    const poller = createHealthPoller({
      check: () => {
        checks += 1
        return Promise.reject(new Error("boom"))
      },
      onResult: (x) => results.push(x),
      sseAlive: () => false,
      intervalMs: 15,
    })

    poller.start()
    await sleep(40)
    poller.stop()
    const checksAtStop = checks
    await sleep(60)

    // stop 后不再有新探测;抛错的 check 按不健康处理而不是崩掉
    expect(checks).toBe(checksAtStop)
    expect(results.length).toBe(checksAtStop)
    expect(results.every((x) => x === false)).toBe(true)
  })
})

describe("createHealthPoller backoff reset on SSE recovery", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  test("SSE 恢复后重置退避:再次断流的首轮探测回到基础间隔", async () => {
    let sseAlive = false
    const stamps: number[] = []
    const poller = createHealthPoller({
      check: () => {
        stamps.push(Date.now())
        return Promise.resolve({ healthy: false })
      },
      onResult: () => {},
      sseAlive: () => sseAlive,
      intervalMs: 20,
      maxIntervalMs: 80,
    })

    poller.start()
    // 阶段一:失败若干轮,退避升到 40ms+
    await sleep(70)
    // 阶段二:SSE 恢复 → 跳过探测并重置退避
    sseAlive = true
    await sleep(50)
    // 阶段三:再次断流,下一轮探测应按基础间隔 20ms 到达;
    // 若退避未重置,则要等 40~80ms —— 30ms 上限即可区分两种行为。
    sseAlive = false
    const silentSince = Date.now()
    await sleep(30)
    poller.stop()

    expect(stamps.length).toBeGreaterThan(0)
    const next = stamps[stamps.length - 1]!
    expect(next).toBeGreaterThanOrEqual(silentSince)
    expect(next - silentSince).toBeLessThanOrEqual(30)
  })
})
