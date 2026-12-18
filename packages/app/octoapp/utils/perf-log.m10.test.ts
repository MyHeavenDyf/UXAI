import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createPerfLogger, perfLogEnabled } from "./perf-log"

// M10-D-9：perf-log 的批量定时器此前没有 dispose —— Provider 卸载后定时器仍在，
// 到点还会向已卸载的 server POST /log；之后新写入的日志同样会重新起定时器。
// 这里用 setTimeout/clearTimeout 计数验证「卸载后不得再有任何定时器与上报」。

type Handle = ReturnType<typeof setTimeout>

const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout
let pending: Set<Handle>

function fakeClient() {
  const calls: unknown[] = []
  return {
    calls,
    client: {
      app: {
        log: async (input: unknown) => {
          calls.push(input)
          return undefined
        },
      },
    },
  }
}

beforeEach(() => {
  globalThis.localStorage?.setItem("octo-perf-log", "1")
  pending = new Set<Handle>()
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    // 已触发的定时器不再算「待处理」，否则 flush 自己触发的那个会一直留在集合里。
    const handle = realSetTimeout(() => {
      pending.delete(handle)
      fn()
    }, ms, ...(rest as []))
    pending.add(handle)
    return handle
  }) as typeof globalThis.setTimeout
  globalThis.clearTimeout = ((handle: Handle) => {
    pending.delete(handle)
    return realClearTimeout(handle)
  }) as typeof globalThis.clearTimeout
})

afterEach(() => {
  globalThis.setTimeout = realSetTimeout
  globalThis.clearTimeout = realClearTimeout
  globalThis.localStorage?.removeItem("octo-perf-log")
})

describe("M10-D-9 perf-log dispose", () => {
  test("telemetry is on for this suite", () => {
    expect(perfLogEnabled()).toBe(true)
  })

  test("an active logger keeps a flush timer and reports", async () => {
    const { client, calls } = fakeClient()
    const logger = createPerfLogger(client)
    logger.info("[OCTO-PERF][SSE][event]", "connect.first_frame", { attempt: 1 })
    expect(pending.size).toBe(1)

    await new Promise((resolve) => realSetTimeout(resolve, 2_100))
    expect(calls.length).toBe(1)
  })

  test("dispose clears the pending flush timer", () => {
    const { client, calls } = fakeClient()
    const logger = createPerfLogger(client)
    logger.info("[OCTO-PERF][SSE][event]", "connect.close", { attempt: 1 })
    expect(pending.size).toBe(1)

    logger.dispose()

    expect(pending.size).toBe(0)
    expect(calls.length).toBe(0)
  })

  test("a disposed logger never schedules or reports again", async () => {
    const { client, calls } = fakeClient()
    const logger = createPerfLogger(client)
    logger.dispose()

    // 卸载后的日志（finally 里的 connect.close 等）必须被丢弃。
    logger.warn("[OCTO-PERF][SLOW]", "sse.dispatch", { durationMs: 400 })
    for (let i = 0; i < 60; i++) logger.error("[OCTO-PERF][SSE][event]", "connect.error", { attempt: i })
    expect(pending.size).toBe(0)

    await new Promise((resolve) => realSetTimeout(resolve, 2_100))
    expect(calls.length).toBe(0)
    expect(pending.size).toBe(0)
  })

  test("dispose is idempotent and one logger sharing a client does not kill the other", async () => {
    const { client, calls } = fakeClient()
    const first = createPerfLogger(client, "/a")
    const second = createPerfLogger(client, "/b")
    first.info("[OCTO-PERF][HTTP][message]", "request.complete", { traceId: "t1" })
    second.info("[OCTO-PERF][HTTP][session]", "request.complete", { traceId: "t2" })
    expect(pending.size).toBe(1)

    first.dispose()
    first.dispose()
    // 第二个 logger 仍与同一个 client 共用批处理器，必须继续工作。
    second.info("[OCTO-PERF][HTTP][session]", "request.complete", { traceId: "t3" })
    await new Promise((resolve) => realSetTimeout(resolve, 2_100))
    expect(calls.length).toBeGreaterThan(0)

    second.dispose()
    expect(pending.size).toBe(0)
  })
})
