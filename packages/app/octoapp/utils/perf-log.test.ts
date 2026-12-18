import { afterEach, describe, expect, test, vi } from "bun:test"
import { createPerfLogger, disposePerfLogger, perfLogStats, PERF_PREFIX } from "./perf-log"

type LogInput = {
  service?: string
  level?: string
  message?: string
  extra?: Record<string, unknown>
}

type Call = { input: LogInput; signal?: AbortSignal }

function createClient(behavior: { send?: (call: Call) => Promise<unknown> } = {}) {
  const calls: Call[] = []
  const client = {
    app: {
      log: (input: LogInput, options?: { signal?: AbortSignal }) => {
        const call = { input, signal: options?.signal }
        calls.push(call)
        return behavior.send ? behavior.send(call) : Promise.resolve(true)
      },
    },
  }
  return { client, calls }
}

// flush 是 async 的，且内部只 await 立即 resolve 的 transport，用微任务推进即可。
async function settle(times = 20) {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

function eventsOf(call: Call) {
  return (call.input.extra?.events ?? []) as Array<Record<string, unknown>>
}

afterEach(() => {
  vi.useRealTimers()
  globalThis.localStorage?.removeItem("octo-perf-log")
})

describe("perf-log 批量上报", () => {
  test("同一窗口内 30 个不同 traceId 只发一次请求，且 traceId 全部保留", async () => {
    vi.useFakeTimers()
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, "/repo")

    for (let i = 0; i < 30; i++) {
      perf.info(PERF_PREFIX.message, "request.complete", { traceId: `trace-${i}`, totalDurationMs: i })
    }
    expect(calls.length).toBe(0)

    vi.advanceTimersByTime(2000)
    await settle()

    expect(calls.length).toBe(1)
    const events = eventsOf(calls[0]!)
    expect(events.length).toBe(30)
    expect(events.map((event) => event.traceId).sort()).toEqual(
      Array.from({ length: 30 }, (_, i) => `trace-${i}`).sort(),
    )
    expect(calls[0]!.input.extra?.batchSize).toBe(30)
    // 外层不再伪造某条事件的 traceId。
    expect(calls[0]!.input.level).toBe("info")
    disposePerfLogger(client)
  })

  test("保留字段不被 extra 覆盖", async () => {
    const { client, calls } = createClient()
    const perf = createPerfLogger(client)

    for (let i = 0; i < 50; i++) {
      perf.warn(PERF_PREFIX.slow, "message.request", {
        traceId: `trace-${i}`,
        occurredAt: 1,
        level: "debug",
        prefix: "hijacked",
        event: "hijacked",
        totalMs: 2500,
      })
    }
    await settle()

    expect(calls.length).toBe(1)
    const [first] = eventsOf(calls[0]!)
    expect(first!.traceId).toBe("trace-0")
    expect(first!.occurredAt).not.toBe(1)
    expect(first!.level).toBe("warn")
    expect(first!.prefix).toBe(PERF_PREFIX.slow)
    expect(first!.event).toBe("message.request")
    expect(first!.totalMs).toBe(2500)
    disposePerfLogger(client)
  })

  test("单批最多 50 条，队列有界且丢弃计数可观测", async () => {
    const { client, calls } = createClient()
    const perf = createPerfLogger(client)
    const before = perfLogStats()

    for (let i = 0; i < 700; i++) perf.debug(PERF_PREFIX.message, "request.start", { traceId: `t-${i}` })
    await settle()

    const stats = perfLogStats()
    expect(stats.enqueued - before.enqueued).toBeLessThanOrEqual(700)
    expect(stats.droppedByQueue - before.droppedByQueue).toBeGreaterThan(0)
    for (const call of calls) expect(eventsOf(call).length).toBeLessThanOrEqual(50)
    disposePerfLogger(client)
  })

  test("超大 extra 降级为摘要，不整条丢弃", async () => {
    const { client, calls } = createClient()
    const perf = createPerfLogger(client)

    for (let i = 0; i < 50; i++) {
      perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}`, blob: "x".repeat(20_000) })
    }
    await settle()

    expect(calls.length).toBe(1)
    const [first] = eventsOf(calls[0]!)
    expect(first!.truncated).toBe(true)
    expect(first!.blob).toBeUndefined()
    expect(first!.traceId).toBe("t-0")
    expect(perfLogStats().truncated).toBeGreaterThan(0)
    disposePerfLogger(client)
  })

  test("循环引用不会让日志路径抛错", async () => {
    const { client, calls } = createClient()
    const perf = createPerfLogger(client)
    const cyclic: Record<string, unknown> = { name: "loop" }
    cyclic.self = cyclic

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}`, cyclic })
    await settle()

    expect(calls.length).toBe(1)
    disposePerfLogger(client)
  })

  test("失败进入退避，不重试风暴，且不影响后续发送", async () => {
    vi.useFakeTimers()
    let attempts = 0
    const { client, calls } = createClient({
      send: () => {
        attempts++
        return Promise.reject(new Error("boom"))
      },
    })
    const perf = createPerfLogger(client)

    for (let i = 0; i < 50; i++) perf.error(PERF_PREFIX.slow, "request.failed", { traceId: `t-${i}` })
    await settle()
    expect(attempts).toBe(1)

    // 退避期内不再立即补发。
    vi.advanceTimersByTime(1000)
    await settle()
    expect(attempts).toBe(1)
    expect(perfLogStats().failedBatches).toBeGreaterThan(0)
    disposePerfLogger(client)
  })

  test("请求超时会被中止并计数", async () => {
    vi.useFakeTimers()
    const { client, calls } = createClient({ send: () => new Promise(() => {}) })
    const perf = createPerfLogger(client)

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await settle()
    expect(calls.length).toBe(1)

    vi.advanceTimersByTime(3000)
    await settle()

    expect(calls[0]!.signal?.aborted).toBe(true)
    expect(perfLogStats().timeouts).toBeGreaterThan(0)
    disposePerfLogger(client)
  })

  test("关闭开关后不再上报，且已排队事件被清空", async () => {
    vi.useFakeTimers()
    const { client, calls } = createClient()
    const perf = createPerfLogger(client)

    perf.info(PERF_PREFIX.message, "request.complete", { traceId: "t-1" })
    globalThis.localStorage?.setItem("octo-perf-log", "0")
    perf.info(PERF_PREFIX.message, "request.complete", { traceId: "t-2" })

    vi.advanceTimersByTime(5000)
    await settle()
    expect(calls.length).toBe(0)
    disposePerfLogger(client)
  })

  test("dispose 后不再发送，timer 被清理", async () => {
    vi.useFakeTimers()
    const { client, calls } = createClient()
    const perf = createPerfLogger(client)

    perf.info(PERF_PREFIX.message, "request.complete", { traceId: "t-1" })
    disposePerfLogger(client)

    vi.advanceTimersByTime(10_000)
    await settle()
    expect(calls.length).toBe(0)
  })
})
