import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { artifactListResourceKey, fetchArtifactList } from "./artifact-file-api"
import { setServerAuth } from "@/utils/headers"

// happydom preload 覆盖了全局 fetch/Response;这里改用 Bun 原生实现,避免测试环境差异。
const nativeFetch = Bun.fetch
const NativeResponse = ((await Bun.fetch("data:,")) as unknown as { constructor: typeof Response }).constructor
const originalFetch = globalThis.fetch

beforeAll(() => {
  globalThis.fetch = nativeFetch
})

const servers: ReturnType<typeof Bun.serve>[] = []

afterAll(() => {
  globalThis.fetch = originalFetch
  for (const server of servers) server.stop(true)
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function startServer(options: { delayMs?: number; failFirst?: boolean } = {}) {
  let hits = 0
  const server = Bun.serve({
    port: 0,
    async fetch() {
      hits++
      const isFailed = options.failFirst && hits === 1
      if (options.delayMs) await sleep(options.delayMs)
      return new NativeResponse(JSON.stringify({ files: [] }), {
        status: isFailed ? 500 : 200,
        headers: { "content-type": "application/json" },
      })
    },
  })
  servers.push(server)
  return { url: `http://127.0.0.1:${server.port}`, hits: () => hits }
}

describe("artifactListResourceKey", () => {
  test("Project scope 忽略 sessionId", () => {
    const a = artifactListResourceKey("http://s", "/project", "ses_a", "generated", undefined, true, "project")
    const b = artifactListResourceKey("http://s", "/project", "ses_b", "generated", undefined, true, "project")
    expect(a).toBe(b)
  })

  test("Session scope 保留 sessionId,不同项目不共用 key", () => {
    const a = artifactListResourceKey("http://s", "/project/a", "ses_a", "generated", undefined, true)
    const b = artifactListResourceKey("http://s", "/project/a", "ses_b", "generated", undefined, true)
    const c = artifactListResourceKey("http://s", "/project/b", "ses_a", "generated", undefined, true)
    expect(a).not.toBe(b)
    expect(a).not.toBe(c)
  })
})

describe("fetchArtifactList 并发去重", () => {
  test("Project scope 下不同 sessionId 的并发请求只发出一个底层请求", async () => {
    const { url, hits } = startServer({ delayMs: 40 })
    const results = await Promise.all([
      fetchArtifactList(url, "/project", "ses_a", "generated", undefined, true, "project"),
      fetchArtifactList(url, "/project", "ses_b", "generated", undefined, true, "project"),
      fetchArtifactList(url, "/project", "ses_c", "generated", undefined, true, "project"),
    ])
    expect(hits()).toBe(1)
    expect(results.every((r) => r.files.length === 0)).toBe(true)
  })

  test("请求完成后不再共享,下一次调用会重新请求", async () => {
    const { url, hits } = startServer()
    await fetchArtifactList(url, "/project", "ses_a", "generated", undefined, false, "project")
    await fetchArtifactList(url, "/project", "ses_a", "generated", undefined, false, "project")
    expect(hits()).toBe(2)
  })

  test("不同项目目录的相同相对路径不合并", async () => {
    const { url, hits } = startServer({ delayMs: 40 })
    await Promise.all([
      fetchArtifactList(url, "/project/a", "ses_x", "generated", undefined, false, "project"),
      fetchArtifactList(url, "/project/b", "ses_x", "generated", undefined, false, "project"),
    ])
    expect(hits()).toBe(2)
  })

  test("Session scope 下不同会话的并发请求不合并", async () => {
    const { url, hits } = startServer({ delayMs: 40 })
    await Promise.all([
      fetchArtifactList(url, "/project", "ses_a", "generated", undefined, false),
      fetchArtifactList(url, "/project", "ses_b", "generated", undefined, false),
    ])
    expect(hits()).toBe(2)
  })

  test("失败请求清理 in-flight 状态,可以再次重试", async () => {
    const { url, hits } = startServer({ failFirst: true })
    await expect(
      fetchArtifactList(url, "/project", "ses_a", "generated", undefined, false, "project"),
    ).rejects.toThrow()
    const retry = await fetchArtifactList(url, "/project", "ses_a", "generated", undefined, false, "project")
    expect(retry.files).toEqual([])
    expect(hits()).toBe(2)
  })
})

describe("fetchArtifactList 鉴权", () => {
  test("当前 server 需要密码时自动附带 Basic Authorization", async () => {
    const seen = { authorization: "" }
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        seen.authorization = request.headers.get("authorization") ?? ""
        if (seen.authorization !== `Basic ${btoa("opencode:secret")}`) {
          return new NativeResponse("unauthorized", { status: 401 })
        }
        return new NativeResponse(JSON.stringify({ files: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      },
    })
    servers.push(server)
    const url = `http://127.0.0.1:${server.port}`
    setServerAuth({ url, username: "opencode", password: "secret" })
    try {
      const result = await fetchArtifactList(url, "/project", "", "generated", undefined, true, "project")
      expect(result.files).toEqual([])
      expect(seen.authorization).toBe(`Basic ${btoa("opencode:secret")}`)
    } finally {
      setServerAuth(undefined)
    }
  })
})

describe("fetchArtifactList 请求参数", () => {
  test("Project scope 不携带 sessionId,Session scope 保留 sessionId", async () => {
    const seen: string[] = []
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        seen.push(request.url)
        return new NativeResponse(JSON.stringify({ files: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      },
    })
    servers.push(server)
    const url = `http://127.0.0.1:${server.port}`

    await fetchArtifactList(url, "/project", "ses_a", "generated", undefined, false, "project")
    const projectQuery = new URL(seen[0]!).searchParams
    expect(projectQuery.get("scope")).toBe("project")
    expect(projectQuery.has("sessionId")).toBe(false)

    await fetchArtifactList(url, "/project", "ses_a", "uploaded")
    const sessionQuery = new URL(seen[1]!).searchParams
    expect(sessionQuery.get("sessionId")).toBe("ses_a")
    expect(sessionQuery.get("category")).toBe("uploaded")
  })
})
