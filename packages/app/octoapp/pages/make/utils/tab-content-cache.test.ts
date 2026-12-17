import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { fetchTabContent, invalidateTabContent, tabContentGeneration } from "./tab-content-cache"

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

/** 每次命中返回 contents[hits]（超出取最后一个）；failFirst 时第一次返回 500。 */
function startServer(options: { delayMs?: number; contents?: string[]; failFirst?: boolean } = {}) {
  let hits = 0
  const server = Bun.serve({
    port: 0,
    async fetch() {
      const index = hits
      hits++
      if (options.delayMs) await sleep(options.delayMs)
      if (options.failFirst && index === 0) {
        return new NativeResponse("boom", { status: 500 })
      }
      const contents = options.contents ?? ["v1"]
      const content = contents[Math.min(index, contents.length - 1)]
      return new NativeResponse(JSON.stringify({ content }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    },
  })
  servers.push(server)
  return { url: `http://127.0.0.1:${server.port}`, hits: () => hits }
}

describe("fetchTabContent", () => {
  test("同 key 的并发请求只发出一个底层请求", async () => {
    const { url, hits } = startServer({ delayMs: 40 })
    const results = await Promise.all([
      fetchTabContent({ url, directory: "/p", path: "/p/a.html" }),
      fetchTabContent({ url, directory: "/p", path: "/p/a.html" }),
      fetchTabContent({ url, directory: "/p", path: "/p/a.html" }),
    ])
    expect(hits()).toBe(1)
    expect(results).toEqual(["v1", "v1", "v1"])
  })

  test("TTL 内命中缓存不重复请求", async () => {
    const { url, hits } = startServer({ contents: ["v1", "v2"] })
    const first = await fetchTabContent({ url, directory: "/p", path: "/p/ttl.html" })
    const second = await fetchTabContent({ url, directory: "/p", path: "/p/ttl.html" })
    expect(hits()).toBe(1)
    expect([first, second]).toEqual(["v1", "v1"])
  })

  test("读取期间失效：旧内容不回写缓存，下一次重新请求", async () => {
    const { url, hits } = startServer({ delayMs: 60, contents: ["v1", "v2"] })
    const before = tabContentGeneration()
    const pending = fetchTabContent({ url, directory: "/p", path: "/p/race.html" })
    invalidateTabContent()
    expect(tabContentGeneration()).toBe(before + 1)
    // 旧请求仍会返回内容，但调用方应据此放弃写入（代次已变）
    expect(await pending).toBe("v1")
    const next = await fetchTabContent({ url, directory: "/p", path: "/p/race.html" })
    expect(next).toBe("v2")
    expect(hits()).toBe(2)
  })

  test("失效后立即发起的新请求不复用旧 in-flight Promise", async () => {
    const { url, hits } = startServer({ delayMs: 80, contents: ["v1", "v2"] })
    // R1 在途 → 失效 → R2 立即发起：R2 必须发新请求并拿到 v2，不能 join R1
    const first = fetchTabContent({ url, directory: "/p", path: "/p/join.html" })
    invalidateTabContent()
    const second = fetchTabContent({ url, directory: "/p", path: "/p/join.html" })
    expect(await second).toBe("v2")
    expect(await first).toBe("v1")
    expect(hits()).toBe(2)
    // 旧请求晚返回也不能覆盖新缓存
    const third = await fetchTabContent({ url, directory: "/p", path: "/p/join.html" })
    expect(third).toBe("v2")
    expect(hits()).toBe(2)
  })

  test("同一代次下的并发请求仍然合并", async () => {
    const { url, hits } = startServer({ delayMs: 60, contents: ["v1", "v2"] })
    const [a, b] = await Promise.all([
      fetchTabContent({ url, directory: "/p", path: "/p/same-gen.html" }),
      fetchTabContent({ url, directory: "/p", path: "/p/same-gen.html" }),
    ])
    expect(hits()).toBe(1)
    expect([a, b]).toEqual(["v1", "v1"])
  })

  test("按 path 失效只清对应条目", async () => {
    const { url, hits } = startServer({ contents: ["v1", "v2", "v3"] })
    await fetchTabContent({ url, directory: "/p", path: "/p/keep.html" })
    await fetchTabContent({ url, directory: "/p", path: "/p/drop.html" })
    invalidateTabContent("/p/drop.html")
    const keep = await fetchTabContent({ url, directory: "/p", path: "/p/keep.html" })
    const drop = await fetchTabContent({ url, directory: "/p", path: "/p/drop.html" })
    expect(keep).toBe("v1")
    expect(drop).toBe("v3")
    expect(hits()).toBe(3)
  })

  test("不同 server / 反斜杠路径不共用缓存", async () => {
    const a = startServer({ contents: ["from-a"] })
    const b = startServer({ contents: ["from-b"] })
    const first = await fetchTabContent({ url: a.url, directory: "/p", path: "/p/win.html" })
    const second = await fetchTabContent({ url: b.url, directory: "/p", path: "/p/win.html" })
    // Windows 风格路径与 POSIX 路径视为同一文件（规范化）
    const third = await fetchTabContent({ url: a.url, directory: "/p", path: "\\p\\win.html" })
    expect([first, second, third]).toEqual(["from-a", "from-b", "from-a"])
    expect(a.hits()).toBe(1)
    expect(b.hits()).toBe(1)
  })

  test("失败不缓存，可以重试", async () => {
    const { url, hits } = startServer({ failFirst: true, contents: ["v1", "v2"] })
    expect(await fetchTabContent({ url, directory: "/p", path: "/p/fail.html" })).toBeNull()
    expect(await fetchTabContent({ url, directory: "/p", path: "/p/fail.html" })).toBe("v2")
    expect(hits()).toBe(2)
  })
})
