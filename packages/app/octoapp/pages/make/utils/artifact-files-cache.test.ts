import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { artifactFilesGeneration, ensureArtifactFiles, invalidateArtifactFiles } from "./artifact-files-cache"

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

/** /artifact/list：按 category 返回一个文件；failFirst 时第一次请求返回 500。 */
function startServer(options: { delayMs?: number; failFirst?: boolean } = {}) {
  let hits = 0
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const index = hits
      hits++
      if (options.delayMs) await sleep(options.delayMs)
      if (options.failFirst && index === 0) {
        return new NativeResponse("boom", { status: 500 })
      }
      const category = new URL(request.url).searchParams.get("category")
      return new NativeResponse(
        JSON.stringify({
          files: [
            {
              name: `${category}-${index}.html`,
              path: `/p/${category}-${index}.html`,
              relativePath: `${category}-${index}.html`,
              sessionId: "ses_a",
              kind: "html",
              isFolder: false,
              size: 1,
              mtime: 1,
              mime: "text/html",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    },
  })
  servers.push(server)
  return { url: `http://127.0.0.1:${server.port}`, hits: () => hits }
}

describe("ensureArtifactFiles", () => {
  test("既无 sessionId 也无 scope 时不请求", async () => {
    const { url, hits } = startServer()
    expect(await ensureArtifactFiles({ url, directory: "/p" })).toBeNull()
    expect(hits()).toBe(0)
  })

  test("同 key 的并发请求合并为一次（generated + uploaded 各一个请求）", async () => {
    const { url, hits } = startServer({ delayMs: 40 })
    const [a, b] = await Promise.all([
      ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_a" }),
      ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_a" }),
    ])
    expect(hits()).toBe(2)
    expect(a?.generated.length).toBe(1)
    expect(b?.uploaded.length).toBe(1)
  })

  test("TTL 内命中缓存不重复请求", async () => {
    const { url, hits } = startServer()
    await ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_ttl" })
    await ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_ttl" })
    expect(hits()).toBe(2)
  })

  test("拉取期间失效：旧列表不回写缓存，下一次重新请求", async () => {
    const { url, hits } = startServer({ delayMs: 60 })
    const before = artifactFilesGeneration()
    const pending = ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_race" })
    invalidateArtifactFiles()
    expect(artifactFilesGeneration()).toBe(before + 1)
    // 旧请求仍返回数据，但调用方应据此放弃写入（代次已变）
    expect((await pending)?.generated.length).toBe(1)
    await ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_race" })
    expect(hits()).toBe(4)
  })

  test("失效后立即发起的新请求不复用旧 in-flight Promise", async () => {
    const { url, hits } = startServer({ delayMs: 80 })
    // R1 在途 → 失效 → R2 立即发起：R2 必须发新请求（generated + uploaded 共 2 个）
    const first = ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_join" })
    invalidateArtifactFiles()
    const second = ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_join" })
    await Promise.all([first, second])
    expect(hits()).toBe(4)
    // 旧请求晚返回也不能覆盖新缓存：再次读取命中缓存，不再发请求
    await ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_join" })
    expect(hits()).toBe(4)
  })

  test("失败不缓存，可以重试", async () => {
    const { url, hits } = startServer({ failFirst: true })
    expect(await ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_fail" })).toBeNull()
    const retry = await ensureArtifactFiles({ url, directory: "/p", sessionId: "ses_fail" })
    expect(retry?.generated.length).toBe(1)
    // 每轮各发 generated + uploaded 两个请求（跳过底层 in-flight 去重）
    expect(hits()).toBe(4)
  })

  test("project scope 只拉 generated", async () => {
    const { url, hits } = startServer()
    const result = await ensureArtifactFiles({ url, directory: "/p", scope: "project" })
    expect(hits()).toBe(1)
    expect(result?.uploaded).toEqual([])
    expect(result?.generated.length).toBe(1)
  })
})
