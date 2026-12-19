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
const mode = process.env.LOG_MODE ?? "ok"
const delay = Number(process.env.LOG_DELAY ?? "40")
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors })
    if (url.pathname === "/__stats") {
      return Response.json({ count: received.length, maxInflight, received }, { headers: cors })
    }
    if (request.method === "POST" && url.pathname === "/log") {
      inflight++
      maxInflight = Math.max(maxInflight, inflight)
      // 真实 JSON 解析：事件体若含循环引用 / BigInt，这里会直接抛错。
      received.push(await request.json())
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

type ServerStats = { count: number; maxInflight: number; received: Array<Record<string, unknown>> }

type Harness = {
  baseUrl: string
  stats: () => Promise<ServerStats>
  stop: () => void
}

const harnesses: Harness[] = []
const loggers: Array<ReturnType<typeof createPerfLogger>> = []

async function startServer(mode: "ok" | "error" = "ok", delay = 40): Promise<Harness> {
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

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 8000) {
  const startedAt = Date.now()
  while (!(await predicate())) {
    if (Date.now() - startedAt > timeoutMs) throw new Error("等待条件超时")
    await Bun.sleep(20)
  }
}

beforeAll(() => {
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
