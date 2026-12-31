import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test"
import { createPerfLogger, disposePerfLogger, perfConnectionKey, perfLogStats, PERF_PREFIX } from "./perf-log"

type LogInput = {
  service?: string
  level?: string
  message?: string
  extra?: Record<string, unknown>
}

type Call = { input: LogInput; signal?: AbortSignal }

type Behavior = { send?: (call: Call) => Promise<unknown> }

function createClient(behavior: Behavior = {}) {
  const calls: Call[] = []
  const client = {
    app: {
      log: (input: LogInput, options?: { signal?: AbortSignal }) => {
        const call = { input, signal: options?.signal }
        calls.push(call)
        return behavior.send ? behavior.send(call) : Promise.resolve({ data: true, response: { status: 200, ok: true } })
      },
    },
  }
  return { client, calls }
}

// flush 是 async 的，内部只 await 可控 transport，用微任务推进即可。
async function settle(times = 30) {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

function eventsOf(call: Call) {
  return (call.input.extra?.events ?? []) as Array<Record<string, unknown>>
}

function bytesOf(call: Call) {
  return new TextEncoder().encode(JSON.stringify(call.input)).length
}

const IDENTITY = perfConnectionKey({ url: "http://localhost:4096" })

beforeEach(() => {
  // 生产默认关闭遥测;dev 的这些用例断言「开启时」的行为,显式注入开关。
  globalThis.localStorage?.setItem("octo-perf-log", "1")
})

afterEach(() => {
  vi.useRealTimers()
  globalThis.localStorage?.removeItem("octo-perf-log")
})

describe("批量与保留字段", () => {
  test("同一窗口内 30 个不同 traceId 只发一次请求，traceId 全部保留", async () => {
    vi.useFakeTimers()
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, { directory: "/repo", identity: IDENTITY })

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
    disposePerfLogger(perf)
  })

  test("保留字段不被 extra 覆盖", async () => {
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })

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
    disposePerfLogger(perf)
  })
})

describe("连接级共享调度器", () => {
  test("同一连接身份的多个 client 共享调度器，且最多一个请求在途", async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const a = createClient({ send: () => gate.then(() => ({ data: true, response: { status: 200, ok: true } })) })
    const b = createClient({ send: () => gate.then(() => ({ data: true, response: { status: 200, ok: true } })) })
    const perfA = createPerfLogger(a.client, { identity: IDENTITY })
    const perfB = createPerfLogger(b.client, { identity: IDENTITY })

    for (let i = 0; i < 60; i++) perfA.info(PERF_PREFIX.message, "request.complete", { traceId: `a-${i}` })
    for (let i = 0; i < 60; i++) perfB.info(PERF_PREFIX.message, "request.complete", { traceId: `b-${i}` })
    await settle()

    // 两个 logger 触发的发送合并为同一个在途请求。
    const inflight = a.calls.length + b.calls.length
    expect(inflight).toBe(1)

    release()
    await settle()
    vi.advanceTimersByTime(5000)
    await settle()

    // 队列里剩下的事件在最小间隔之后继续发送，但任一时刻仍只有一个在途。
    expect(a.calls.length + b.calls.length).toBeGreaterThan(1)
    expect(a.calls.length + b.calls.length).toBeLessThanOrEqual(3)
    disposePerfLogger(perfA)
    disposePerfLogger(perfB)
  })

  test("不同连接身份互不干扰", async () => {
    vi.useFakeTimers()
    const a = createClient()
    const b = createClient()
    const perfA = createPerfLogger(a.client, { identity: perfConnectionKey({ url: "http://a:4096" }) })
    const perfB = createPerfLogger(b.client, { identity: perfConnectionKey({ url: "http://b:4096" }) })

    for (let i = 0; i < 50; i++) perfA.info(PERF_PREFIX.message, "request.complete", { traceId: `a-${i}` })
    for (let i = 0; i < 50; i++) perfB.info(PERF_PREFIX.message, "request.complete", { traceId: `b-${i}` })
    await settle()

    expect(a.calls.length).toBe(1)
    expect(b.calls.length).toBe(1)
    disposePerfLogger(perfA)
    disposePerfLogger(perfB)
  })

  test("连接身份不包含明文口令", () => {
    const key = perfConnectionKey({ url: "http://localhost:4096/", username: "opencode", password: "s3cret" })
    expect(key).not.toContain("s3cret")
    expect(key.startsWith("http://localhost:4096#")).toBe(true)
    expect(perfConnectionKey({ url: "http://localhost:4096" })).toBe("http://localhost:4096#anon")
  })
})

describe("退避与节流", () => {
  test("失败后的退避不会被新日志入队绕过", async () => {
    vi.useFakeTimers()
    let attempts = 0
    const { client } = createClient({
      send: () => {
        attempts++
        return Promise.reject(new Error("boom"))
      },
    })
    const perf = createPerfLogger(client, { identity: IDENTITY })

    for (let i = 0; i < 50; i++) perf.error(PERF_PREFIX.slow, "request.failed", { traceId: `t-${i}` })
    await settle()
    expect(attempts).toBe(1)

    // 退避期内持续入队并达到 50 条阈值，也不得绕过 backoffUntil 立即补发。
    for (let i = 0; i < 200; i++) perf.error(PERF_PREFIX.slow, "request.failed", { traceId: `n-${i}` })
    await settle()
    vi.advanceTimersByTime(1500)
    await settle()
    expect(attempts).toBe(1)

    // 退避到期后恢复发送（单次失败退避 2s）。
    vi.advanceTimersByTime(1000)
    await settle()
    expect(attempts).toBe(2)

    disposePerfLogger(perf)
  })

  test("最小发送间隔生效", async () => {
    vi.useFakeTimers()
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await settle()
    expect(calls.length).toBe(1)

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `u-${i}` })
    await settle()
    vi.advanceTimersByTime(2000)
    await settle()
    expect(calls.length).toBe(1)

    vi.advanceTimersByTime(1000)
    await settle()
    expect(calls.length).toBe(2)
    disposePerfLogger(perf)
  })
})

describe("容量硬上限", () => {
  test("批次字节与条数上限同时生效", async () => {
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })
    // 每条约 7KB（低于单条 8KiB 上限），单批 128KiB 约可容纳十几条。
    for (let i = 0; i < 60; i++) {
      perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}`, blob: "x".repeat(7000) })
    }
    await settle()

    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) {
      expect(eventsOf(call).length).toBeLessThanOrEqual(50)
      expect(bytesOf(call)).toBeLessThanOrEqual(128 * 1024 + 2048)
    }
    disposePerfLogger(perf)
  })

  test("队列字节上限真实生效，超限淘汰低级别并计数", async () => {
    const { client } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })
    const before = perfLogStats()

    // 400 条 × 7KB ≈ 2.8MB，远超 1MiB 队列上限。
    for (let i = 0; i < 400; i++) {
      perf.debug(PERF_PREFIX.message, "request.start", { traceId: `t-${i}`, blob: "x".repeat(7000) })
    }
    await settle()

    const stats = perfLogStats()
    expect(stats.droppedByQueue - before.droppedByQueue).toBeGreaterThan(0)
    disposePerfLogger(perf)
  })

  test("单条超限降级为摘要；保留字段本身超限则硬丢弃", async () => {
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })
    const before = perfLogStats()

    for (let i = 0; i < 50; i++) {
      perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}`, blob: "x".repeat(20_000) })
    }
    await settle()
    expect(eventsOf(calls[0]!)[0]!.truncated).toBe(true)
    expect(eventsOf(calls[0]!)[0]!.blob).toBeUndefined()
    expect(perfLogStats().truncated).toBeGreaterThan(before.truncated)

    const huge = createClient()
    const perfHuge = createPerfLogger(huge.client, { identity: IDENTITY })
    const beforeOversize = perfLogStats().droppedOversize
    for (let i = 0; i < 50; i++) perfHuge.info("x".repeat(20_000), "request.complete", { traceId: `t-${i}` })
    await settle()
    expect(perfLogStats().droppedOversize).toBeGreaterThan(beforeOversize)
    expect(huge.calls.length).toBe(0)

    disposePerfLogger(perf)
    disposePerfLogger(perfHuge)
  })
})

describe("入队前安全序列化与快照", () => {
  test("循环引用与 BigInt 在入队时转成安全 JSON，不影响真实请求", async () => {
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })
    const cyclic: Record<string, unknown> = { name: "loop" }
    cyclic.self = cyclic

    for (let i = 0; i < 50; i++) {
      perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}`, cyclic, big: BigInt(42) })
    }
    await settle()

    expect(calls.length).toBe(1)
    // 交给 SDK 的对象必须能被普通 JSON.stringify 处理。
    expect(() => JSON.stringify(calls[0]!.input)).not.toThrow()
    const [first] = eventsOf(calls[0]!)
    expect((first!.cyclic as Record<string, unknown>).self).toBe("[Circular]")
    expect(first!.big).toBe("42")
    disposePerfLogger(perf)
  })

  test("入队后修改原对象不会污染已排队事件", async () => {
    vi.useFakeTimers()
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })
    const extra: Record<string, unknown> = { traceId: "t-1", nested: { value: "before" } }

    perf.info(PERF_PREFIX.message, "request.complete", extra)
    extra.nested = { value: "after" }
    extra.traceId = "t-2"

    vi.advanceTimersByTime(2000)
    await settle()

    const [first] = eventsOf(calls[0]!)
    expect(first!.traceId).toBe("t-1")
    expect((first!.nested as Record<string, unknown>).value).toBe("before")
    disposePerfLogger(perf)
  })
})

describe("SDK 结果识别", () => {
  test("HTTP 错误（SDK 不抛）计入失败并进入退避", async () => {
    vi.useFakeTimers()
    const { client, calls } = createClient({
      send: () => Promise.resolve({ error: { message: "boom" }, response: { status: 500, ok: false } }),
    })
    const perf = createPerfLogger(client, { identity: IDENTITY })
    const before = perfLogStats()

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await settle()

    const stats = perfLogStats()
    expect(calls.length).toBe(1)
    expect(stats.batches).toBe(before.batches)
    expect(stats.failedBatches).toBe(before.failedBatches + 1)
    expect(stats.httpErrors).toBe(before.httpErrors + 1)
    expect(stats.sentEvents).toBe(before.sentEvents)
    disposePerfLogger(perf)
  })

  test("成功响应计入批次与事件数", async () => {
    const { client } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })
    const before = perfLogStats()

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await settle()

    const stats = perfLogStats()
    expect(stats.batches).toBe(before.batches + 1)
    expect(stats.sentEvents).toBe(before.sentEvents + 50)
    expect(stats.failedBatches).toBe(before.failedBatches)
    disposePerfLogger(perf)
  })

  test("传输异常与软超时分别计数，且超时不产生重叠请求", async () => {
    vi.useFakeTimers()
    const rejecting = createClient({ send: () => Promise.reject(new Error("network")) })
    const perfA = createPerfLogger(rejecting.client, { identity: IDENTITY })
    const beforeA = perfLogStats()
    for (let i = 0; i < 50; i++) perfA.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await settle()
    expect(perfLogStats().transportErrors).toBe(beforeA.transportErrors + 1)
    disposePerfLogger(perfA)

    const hanging = createClient({ send: () => new Promise(() => {}) })
    const perfB = createPerfLogger(hanging.client, { identity: perfConnectionKey({ url: "http://hang:4096" }) })
    const beforeB = perfLogStats()
    for (let i = 0; i < 50; i++) perfB.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await settle()
    vi.advanceTimersByTime(3000)
    await settle()
    expect(perfLogStats().timeouts).toBe(beforeB.timeouts + 1)
    // 软超时不 abort，也不放行新请求。
    expect(hanging.calls[0]!.signal?.aborted).toBe(false)
    for (let i = 0; i < 50; i++) perfB.info(PERF_PREFIX.message, "request.complete", { traceId: `u-${i}` })
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(hanging.calls.length).toBe(1)
    disposePerfLogger(perfB)
  })
})

describe("传输层取消与在途", () => {
  test("超时只做软超时：旧请求未收敛前不发新请求，卡死时计数且不重叠", async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { client, calls } = createClient({
      send: () => gate.then(() => ({ data: true, response: { status: 200, ok: true } })),
    })
    const perf = createPerfLogger(client, { identity: IDENTITY })
    const before = perfLogStats()

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await settle()
    expect(calls.length).toBe(1)

    // 软超时：计数并进入退避，但**不 abort**，也不放行新请求。
    vi.advanceTimersByTime(3000)
    await settle()
    expect(perfLogStats().timeouts).toBe(before.timeouts + 1)
    expect(calls[0]!.signal?.aborted).toBe(false)

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `u-${i}` })
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(calls.length).toBe(1)

    // 超过硬上限仍未收敛：计为卡死，但依然不允许重叠发送。
    vi.advanceTimersByTime(30_000)
    await settle()
    expect(calls.length).toBe(1)
    expect(perfLogStats().stalledTransports).toBeGreaterThan(before.stalledTransports)

    // 旧请求真正收敛后才恢复发送。
    release()
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(calls.length).toBeGreaterThan(1)
    disposePerfLogger(perf)
  })
})

describe("Scheduler 生命周期与在途账本", () => {
  test("Scheduler 销毁并重建后，旧请求未收敛前不发新请求", async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const old = createClient({
      send: () => gate.then(() => ({ data: true, response: { status: 200, ok: true } })),
    })
    const perfA = createPerfLogger(old.client, { identity: IDENTITY })
    for (let i = 0; i < 50; i++) perfA.info(PERF_PREFIX.message, "request.complete", { traceId: `a-${i}` })
    await settle()
    expect(old.calls.length).toBe(1)

    // 旧 logger（连同 Scheduler）销毁，但旧请求仍在执行。
    disposePerfLogger(perfA)

    // 同一连接新建 logger → 新 Scheduler：必须继续受同一在途账本约束。
    const fresh = createClient()
    const perfB = createPerfLogger(fresh.client, { identity: IDENTITY })
    for (let i = 0; i < 50; i++) perfB.info(PERF_PREFIX.message, "request.complete", { traceId: `b-${i}` })
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(fresh.calls.length).toBe(0)

    // 旧请求真正收敛后，新 Scheduler 才恢复发送。
    release()
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(fresh.calls.length).toBeGreaterThan(0)
    disposePerfLogger(perfB)
  })
})

describe("入口异常隔离与丢弃统计", () => {
  test("SDK 同步抛错：不产生未处理 rejection，inflight 不永久锁定", async () => {
    vi.useFakeTimers()
    let shouldThrow = true
    const { client, calls } = createClient({
      send: () => {
        if (shouldThrow) throw new Error("sync boom")
        return Promise.resolve({ data: true, response: { status: 200, ok: true } })
      },
    })
    const perf = createPerfLogger(client, { identity: IDENTITY })
    const before = perfLogStats()

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await settle()
    expect(calls.length).toBe(1)
    expect(perfLogStats().transportErrors).toBe(before.transportErrors + 1)

    // finally 必须已执行：inflight 释放、timer 清理，后续可以继续发送。
    shouldThrow = false
    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `u-${i}` })
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(calls.length).toBeGreaterThan(1)
    expect(perfLogStats().batches).toBeGreaterThan(before.batches)
    disposePerfLogger(perf)
  })

  test("抛错的 getter / Proxy 不会影响业务调用方", async () => {
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })
    const before = perfLogStats().entryErrors

    const hostile = {
      get boom() {
        throw new Error("getter exploded")
      },
    }
    expect(() => perf.info(PERF_PREFIX.message, "request.complete", hostile as Record<string, unknown>)).not.toThrow()
    expect(perfLogStats().entryErrors).toBe(before + 1)

    // 后续正常事件仍可入队并发送，日志链路不被打断。
    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await settle()
    expect(calls.length).toBe(1)
    disposePerfLogger(perf)
  })

  test("销毁与关闭时的丢弃被统计，不静默丢失", async () => {
    vi.useFakeTimers()
    const a = createClient()
    const perfA = createPerfLogger(a.client, { identity: IDENTITY })
    const before = perfLogStats()

    perfA.info(PERF_PREFIX.message, "request.complete", { traceId: "t-1" })
    perfA.info(PERF_PREFIX.message, "request.complete", { traceId: "t-2" })
    disposePerfLogger(perfA)
    expect(perfLogStats().droppedByDispose).toBe(before.droppedByDispose + 2)

    const b = createClient()
    const perfB = createPerfLogger(b.client, { identity: perfConnectionKey({ url: "http://disable:4096" }) })
    perfB.info(PERF_PREFIX.message, "request.complete", { traceId: "t-3" })
    globalThis.localStorage?.setItem("octo-perf-log", "0")
    vi.advanceTimersByTime(5000)
    await settle()
    expect(perfLogStats().droppedByDisable).toBeGreaterThan(before.droppedByDisable)
    disposePerfLogger(perfB)
  })
})

describe("生命周期", () => {
  test("dispose 后旧 logger 不再入队，也不会重新创建队列", async () => {
    vi.useFakeTimers()
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })

    perf.info(PERF_PREFIX.message, "request.complete", { traceId: "t-1" })
    disposePerfLogger(perf)

    perf.info(PERF_PREFIX.message, "request.complete", { traceId: "t-2" })
    perf.warn(PERF_PREFIX.slow, "message.request", { traceId: "t-3" })

    vi.advanceTimersByTime(10_000)
    await settle()
    expect(calls.length).toBe(0)
  })

  test("同一连接释放一个 logger 不影响其他 logger", async () => {
    vi.useFakeTimers()
    const a = createClient()
    const b = createClient()
    const perfA = createPerfLogger(a.client, { identity: IDENTITY })
    const perfB = createPerfLogger(b.client, { identity: IDENTITY })

    disposePerfLogger(perfA)
    for (let i = 0; i < 50; i++) perfB.info(PERF_PREFIX.message, "request.complete", { traceId: `b-${i}` })
    await settle()

    expect(b.calls.length).toBe(1)
    disposePerfLogger(perfB)
  })

  test("销毁不再 abort：在途名额保持占用，旧请求收敛前不发新请求", async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { client, calls } = createClient({
      send: () => gate.then(() => ({ data: true, response: { status: 200, ok: true } })),
    })
    const perf = createPerfLogger(client, { identity: IDENTITY })

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await settle()
    expect(calls.length).toBe(1)

    disposePerfLogger(perf)
    await settle()
    // 销毁不 abort：abort 会让客户端 Promise 提前收敛，而服务端请求可能仍在执行。
    expect(calls[0]!.signal?.aborted).toBe(false)

    // 同连接的新 Scheduler 仍被在途账本挡住。
    const next = createClient()
    const perfNext = createPerfLogger(next.client, { identity: IDENTITY })
    for (let i = 0; i < 50; i++) perfNext.info(PERF_PREFIX.message, "request.complete", { traceId: `u-${i}` })
    await settle()
    vi.advanceTimersByTime(30_000)
    await settle()
    expect(next.calls.length).toBe(0)

    release()
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(next.calls.length).toBeGreaterThan(0)
    disposePerfLogger(perfNext)
  })

  test("A→B→C 连续 Scheduler 重建：账本不被提前回收，全程单在途", async () => {
    vi.useFakeTimers()
    const gates: Array<() => void> = []
    const makeClient = () =>
      createClient({
        send: () =>
          new Promise<void>((resolve) => {
            gates.push(resolve)
          }).then(() => ({ data: true, response: { status: 200, ok: true } })),
      })

    // A 发出请求 #1 后销毁（#1 仍在途）
    const a = makeClient()
    const perfA = createPerfLogger(a.client, { identity: IDENTITY })
    for (let i = 0; i < 50; i++) perfA.info(PERF_PREFIX.message, "request.complete", { traceId: `a-${i}` })
    await settle()
    expect(a.calls.length).toBe(1)
    disposePerfLogger(perfA)

    // B 接管账本：#1 未收敛前不得发送
    const b = makeClient()
    const perfB = createPerfLogger(b.client, { identity: IDENTITY })
    for (let i = 0; i < 50; i++) perfB.info(PERF_PREFIX.message, "request.complete", { traceId: `b-${i}` })
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(b.calls.length).toBe(0)

    // #1 收敛后 B 才能发 #2；随后 B 在 #2 在途时销毁
    gates[0]!()
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(b.calls.length).toBe(1)
    disposePerfLogger(perfB)

    // C 再次接管：账本若在 B 活跃期间被提前回收，这里会错误地立即发出请求。
    const c = makeClient()
    const perfC = createPerfLogger(c.client, { identity: IDENTITY })
    for (let i = 0; i < 50; i++) perfC.info(PERF_PREFIX.message, "request.complete", { traceId: `c-${i}` })
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(c.calls.length).toBe(0)

    // #2 收敛后 C 才能发送，全程任一时刻只有一个在途。
    gates[1]!()
    await settle()
    vi.advanceTimersByTime(10_000)
    await settle()
    expect(c.calls.length).toBeGreaterThan(0)
    disposePerfLogger(perfC)
  })

  test("关闭开关后已排队事件被清空", async () => {
    vi.useFakeTimers()
    const { client, calls } = createClient()
    const perf = createPerfLogger(client, { identity: IDENTITY })

    perf.info(PERF_PREFIX.message, "request.complete", { traceId: "t-1" })
    globalThis.localStorage?.setItem("octo-perf-log", "0")
    perf.info(PERF_PREFIX.message, "request.complete", { traceId: "t-2" })

    vi.advanceTimersByTime(5000)
    await settle()
    expect(calls.length).toBe(0)
    disposePerfLogger(perf)
  })
})
