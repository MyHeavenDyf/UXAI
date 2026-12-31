// 真实 SDK 集成测试：@opencode-ai/sdk 的 createOpencodeClient 打真实 HTTP（子进程 Bun.serve），
// 验证批量请求、在途并发、JSON 安全序列化与 HTTP 错误识别。
//
// 说明：本包的 bunfig 预加载 happy-dom，会替换全局 Response/fetch，导致进程内 Bun.serve 无法
// 接受响应对象、且 fetch 受同源策略限制。因此服务端放在独立子进程，并在测试内关闭同源限制；
// 客户端仍然是真实 SDK + 真实 TCP + 真实 JSON 序列化，只有浏览器安全策略被放开。
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client"
import { createPerfLogger, disposePerfLogger, perfConnectionKey, perfLogStats, PERF_PREFIX } from "./perf-log"

const SERVER_SCRIPT = `
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "*",
  "access-control-allow-headers": "*",
}
const received = []
let inflight = 0
let maxInflight = 0
let abortedRequests = 0
const mode = process.env.LOG_MODE ?? "ok"
const delay = Number(process.env.LOG_DELAY ?? "40")
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors })
    if (url.pathname === "/__stats") {
      return Response.json({ count: received.length, maxInflight, inflight, abortedRequests, received }, { headers: cors })
    }
    if (request.method === "POST" && url.pathname === "/log") {
      inflight++
      maxInflight = Math.max(maxInflight, inflight)
      // 真实 JSON 解析：事件体若含循环引用 / BigInt，这里会直接抛错。
      received.push(await request.json())
      if (mode === "hang") {
        // 观察客户端 abort 是否真的传到服务端（验证传输层取消能力）。
        const aborted = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), 12000)
          request.signal?.addEventListener("abort", () => {
            clearTimeout(timer)
            resolve(true)
          }, { once: true })
        })
        if (aborted) abortedRequests++
        inflight--
        return Response.json({ aborted }, { headers: cors })
      }
      await Bun.sleep(delay)
      inflight--
      if (mode === "error") return Response.json({ error: "server rejected" }, { status: 500, headers: cors })
      return Response.json(true, { headers: cors })
    }
    return new Response("not found", { status: 404, headers: cors })
  },
})
console.log("PORT:" + server.port)
`

type ServerStats = {
  count: number
  maxInflight: number
  inflight: number
  abortedRequests: number
  received: Array<Record<string, unknown>>
}

type Harness = {
  baseUrl: string
  stats: () => Promise<ServerStats>
  stop: () => void
}

const harnesses: Harness[] = []
const loggers: Array<ReturnType<typeof createPerfLogger>> = []

async function startServer(mode: "ok" | "error" | "hang" = "ok", delay = 40): Promise<Harness> {
  const proc = Bun.spawn(["bun", "-e", SERVER_SCRIPT], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, LOG_MODE: mode, LOG_DELAY: String(delay) },
  })
  const reader = proc.stdout.getReader()
  let out = ""
  while (!out.includes("PORT:")) {
    const chunk = await reader.read()
    if (chunk.done) throw new Error("日志服务启动失败")
    out += new TextDecoder().decode(chunk.value)
  }
  const baseUrl = `http://localhost:${Number(out.split("PORT:")[1]!.trim())}`
  const harness: Harness = {
    baseUrl,
    stats: async () => (await fetch(`${baseUrl}/__stats`)).json() as Promise<ServerStats>,
    stop: () => proc.kill(),
  }
  harnesses.push(harness)
  return harness
}

function clientFor(baseUrl: string, options?: { throwOnError?: boolean }) {
  // 显式传 fetch：SDK 默认会给 Request 赋 timeout 属性，happy-dom 的 Request 不一定支持。
  const transport = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input as RequestInfo, init),
    { preconnect: globalThis.fetch.preconnect },
  )
  return createOpencodeClient({
    baseUrl,
    throwOnError: options?.throwOnError,
    fetch: transport,
  })
}

function logger(client: unknown, identity: string) {
  const created = createPerfLogger(client as Parameters<typeof createPerfLogger>[0], { identity })
  loggers.push(created)
  return created
}

function countEvents(stats: ServerStats) {
  return stats.received.reduce(
    (sum, body) => sum + (body.extra as { events: Array<Record<string, unknown>> }).events.length,
    0,
  )
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 8000) {
  const startedAt = Date.now()
  while (!(await predicate())) {
    if (Date.now() - startedAt > timeoutMs) throw new Error("等待条件超时")
    await Bun.sleep(20)
  }
}

beforeAll(() => {
  // 生产默认关闭遥测;这些集成用例断言「开启时」的行为,显式注入开关。
  globalThis.localStorage?.setItem("octo-perf-log", "1")
  const happy = (globalThis as { happyDOM?: { settings?: { fetch?: { disableSameOriginPolicy?: boolean } } } })
    .happyDOM
  if (happy?.settings?.fetch) happy.settings.fetch.disableSameOriginPolicy = true
})

afterEach(async () => {
  for (const item of loggers.splice(0)) disposePerfLogger(item)
  // 等在途请求被 abort 收敛后再关服务，避免子进程被 kill 时打印 ECONNRESET 噪声。
  await Bun.sleep(30)
  for (const harness of harnesses.splice(0)) harness.stop()
})

afterAll(() => {
  for (const harness of harnesses.splice(0)) harness.stop()
})

describe("真实 SDK 集成（真实 HTTP）", () => {
  test("同一连接的两个 client 合并为一次真实 POST /log，且最多一个在途", async () => {
    const server = await startServer("ok", 80)
    const identity = perfConnectionKey({ url: server.baseUrl })
    const perfA = logger(clientFor(server.baseUrl), identity)
    const perfB = logger(clientFor(server.baseUrl), identity)

    for (let i = 0; i < 120; i++) perfA.info(PERF_PREFIX.message, "request.complete", { traceId: `a-${i}` })
    for (let i = 0; i < 120; i++) perfB.info(PERF_PREFIX.message, "request.complete", { traceId: `b-${i}` })

    await waitFor(async () => (await server.stats()).count >= 1)
    const stats = await server.stats()
    expect(stats.maxInflight).toBe(1)

    const first = stats.received[0]!
    expect(first.service).toBe("octo-perf")
    const events = (first.extra as { events: Array<Record<string, unknown>> }).events
    expect(events.length).toBeGreaterThan(0)
    expect(events.length).toBeLessThanOrEqual(50)
    for (const event of events) {
      expect(typeof event.traceId).toBe("string")
      expect(typeof event.occurredAt).toBe("number")
      expect(event.level).toBe("info")
    }
    // 单批只取同一个 client 的事件，避免混用不同鉴权 / directory 头。
    expect(new Set(events.map((event) => String(event.traceId).split("-")[0])).size).toBe(1)
  })

  test("循环引用与 BigInt 不会让真实请求失败", async () => {
    const server = await startServer()
    const perf = logger(clientFor(server.baseUrl), perfConnectionKey({ url: server.baseUrl }))
    const cyclic: Record<string, unknown> = { name: "loop" }
    cyclic.self = cyclic

    for (let i = 0; i < 50; i++) {
      perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}`, cyclic, big: BigInt(7) })
    }

    await waitFor(async () => (await server.stats()).count >= 1)
    const events = ((await server.stats()).received[0]!.extra as { events: Array<Record<string, unknown>> }).events
    expect((events[0]!.cyclic as Record<string, unknown>).self).toBe("[Circular]")
    expect(events[0]!.big).toBe("7")
  })

  test("服务端 500：SDK 不抛错时仍被识别为失败并进入退避", async () => {
    const server = await startServer("error")
    const perf = logger(clientFor(server.baseUrl), perfConnectionKey({ url: server.baseUrl }))
    const before = perfLogStats()

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })

    await waitFor(async () => (await server.stats()).count >= 1)
    await waitFor(() => perfLogStats().failedBatches > before.failedBatches)

    const stats = perfLogStats()
    expect(stats.httpErrors).toBe(before.httpErrors + 1)
    expect(stats.batches).toBe(before.batches)
    expect(stats.sentEvents).toBe(before.sentEvents)
  })

  test("throwOnError 客户端：SDK 抛错时计入传输失败", async () => {
    const server = await startServer("error")
    const perf = logger(
      clientFor(server.baseUrl, { throwOnError: true }),
      perfConnectionKey({ url: server.baseUrl }),
    )
    const before = perfLogStats()

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })

    await waitFor(async () => (await server.stats()).count >= 1)
    await waitFor(() => perfLogStats().failedBatches > before.failedBatches)
    expect(perfLogStats().transportErrors).toBe(before.transportErrors + 1)
  })

  test("多 Client 全量发送完成：全程单在途、无重复、事件数量一致", async () => {
    const server = await startServer("ok", 30)
    const identity = perfConnectionKey({ url: server.baseUrl })
    const perfA = logger(clientFor(server.baseUrl), identity)
    const perfB = logger(clientFor(server.baseUrl), identity)
    const total = 120

    for (let i = 0; i < 60; i++) perfA.info(PERF_PREFIX.message, "request.complete", { traceId: `a-${i}` })
    for (let i = 0; i < 60; i++) perfB.info(PERF_PREFIX.message, "request.complete", { traceId: `b-${i}` })

    await waitFor(async () => {
      const stats = await server.stats()
      return countEvents(stats) >= total
    }, 40_000)

    const stats = await server.stats()
    const events = stats.received.flatMap(
      (body) => (body.extra as { events: Array<Record<string, unknown>> }).events,
    )
    // 事件数量一致：不丢、不重。
    expect(events.length).toBe(total)
    const traceIds = events.map((event) => String(event.traceId))
    expect(new Set(traceIds).size).toBe(total)
    expect(traceIds.filter((id) => id.startsWith("a-")).length).toBe(60)
    expect(traceIds.filter((id) => id.startsWith("b-")).length).toBe(60)
    // 全程单在途。
    expect(stats.maxInflight).toBe(1)
    // 每个批次只包含同一个 client 的事件。
    for (const body of stats.received) {
      const batch = (body.extra as { events: Array<Record<string, unknown>> }).events
      expect(new Set(batch.map((event) => String(event.traceId).split("-")[0])).size).toBe(1)
    }
  }, 60_000)

  test("超时后旧请求未收敛前不发新请求（真实传输层）", async () => {
    const server = await startServer("hang")
    const perf = logger(clientFor(server.baseUrl), perfConnectionKey({ url: server.baseUrl }))
    const before = perfLogStats()

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })
    await waitFor(async () => (await server.stats()).count >= 1)

    // 超过软超时后继续入队：旧请求仍在执行时绝不允许发出第二个请求。
    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `u-${i}` })
    await waitFor(() => perfLogStats().timeouts > before.timeouts, 15_000)
    await Bun.sleep(3000)

    const stats = await server.stats()
    // 核心不变量：任何时刻同一连接最多一个日志请求在途（不重叠）。
    expect(stats.maxInflight).toBe(1)
    expect(stats.count).toBe(1)
    // 软超时不 abort：服务端不会观察到取消，这也是我们不依赖取消能力的原因。
    expect(stats.abortedRequests).toBe(0)
    console.log(
      `[perf-log] 传输层实测: requests=${stats.count} maxInflight=${stats.maxInflight} serverAborted=${stats.abortedRequests} softTimeouts=${perfLogStats().timeouts - before.timeouts}`,
    )
  }, 60_000)

  test("销毁重建后仍保持 HTTP 单在途（A→B→C）", async () => {
    const server = await startServer("ok", 1200)
    const identity = perfConnectionKey({ url: server.baseUrl })
    const perfA = logger(clientFor(server.baseUrl), identity)

    for (let i = 0; i < 50; i++) perfA.info(PERF_PREFIX.message, "request.complete", { traceId: `a-${i}` })
    await waitFor(async () => (await server.stats()).count >= 1)

    // A 在请求在途时销毁（不 abort）；同连接新建 B 必须被在途账本挡住。
    disposePerfLogger(perfA)
    loggers.splice(loggers.indexOf(perfA), 1)
    const perfB = logger(clientFor(server.baseUrl), identity)
    for (let i = 0; i < 50; i++) perfB.info(PERF_PREFIX.message, "request.complete", { traceId: `b-${i}` })
    await Bun.sleep(500)
    const blocked = await server.stats()
    expect(blocked.count).toBe(1)
    expect(blocked.maxInflight).toBe(1)

    // A 的请求结束后 B 才能发出第二个请求。
    await waitFor(async () => (await server.stats()).count >= 2, 15_000)
    disposePerfLogger(perfB)
    loggers.splice(loggers.indexOf(perfB), 1)

    // B 在请求在途时销毁；C 同样必须被挡住，账本不得被提前回收。
    const perfC = logger(clientFor(server.baseUrl), identity)
    for (let i = 0; i < 50; i++) perfC.info(PERF_PREFIX.message, "request.complete", { traceId: `c-${i}` })
    await Bun.sleep(500)
    const blockedAgain = await server.stats()
    expect(blockedAgain.count).toBe(2)
    expect(blockedAgain.maxInflight).toBe(1)

    await waitFor(async () => (await server.stats()).count >= 3, 15_000)
    const final = await server.stats()
    // 全程任一时刻只有一个请求在途。
    expect(final.maxInflight).toBe(1)
    console.log(`[perf-log] 销毁重建实测: requests=${final.count} maxInflight=${final.maxInflight}`)
  }, 90_000)

  test("成功请求计入批次与事件数", async () => {
    const server = await startServer()
    const perf = logger(clientFor(server.baseUrl), perfConnectionKey({ url: server.baseUrl }))
    const before = perfLogStats()

    for (let i = 0; i < 50; i++) perf.info(PERF_PREFIX.message, "request.complete", { traceId: `t-${i}` })

    await waitFor(async () => (await server.stats()).count >= 1)
    await waitFor(() => perfLogStats().batches > before.batches)
    expect(perfLogStats().sentEvents).toBe(before.sentEvents + 50)
  })
})
