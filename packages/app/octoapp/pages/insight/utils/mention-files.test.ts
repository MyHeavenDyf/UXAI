import { expect, spyOn, test } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { isServer } from "solid-js/web"
import { createMentionFiles } from "./mention-files"

function setup(sessionId?: string) {
  return createRoot((dispose) => {
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(async (input: RequestInfo | URL) => {
        const query = new URL(String(input)).searchParams
        const name = `${query.get("sessionId")}-${query.get("category")}.txt`
        return Response.json({ files: [{ name, isFolder: false }] })
      }, { preconnect: globalThis.fetch.preconnect }),
    )
    const [scope, setScope] = createStore({ sessionId, refreshKey: 0 })
    const files = createMentionFiles(() => ({ ...scope, url: "http://insight.test", directory: "/project" }))
    return {
      files, fetch, setScope,
      [Symbol.dispose]() {
        dispose()
        fetch.mockRestore()
      },
    }
  })
}

test("新建对话还没有会话 ID 时，展开用研资产也不请求文件", async () => {
  using page = setup()
  await page.files().load()
  expect(page.files().value).toBeNull()
  expect(page.fetch).not.toHaveBeenCalled()
})

test("首次展开用研资产才递归加载两类文件，并发打开和再次打开都复用结果", async () => {
  using page = setup("A")
  expect(page.files().value).toBeNull()
  expect(page.fetch).not.toHaveBeenCalled()
  const first = page.files().load()
  expect(page.files().loading).toBe(true)
  await Promise.all([first, page.files().load()])
  await page.files().load()
  expect(page.files().loading).toBe(false)
  expect(page.fetch.mock.calls.map(([url]) => String(url)).sort()).toEqual([
    "http://insight.test/insight/files?sessionId=A&category=outputs&recursive=true",
    "http://insight.test/insight/files?sessionId=A&category=uploads&recursive=true",
  ])
  expect(page.files().value?.generated[0].name).toBe("A-outputs.txt")
  expect(page.files().value?.uploaded[0].name).toBe("A-uploads.txt")
})

test("加载失败后再次展开用研资产可以重试", async () => {
  using page = setup("A")
  page.fetch.mockResolvedValueOnce(new Response(null, { status: 500 }))
  await page.files().load()
  expect(page.files().loading).toBe(false)
  expect(page.files().value).toBeNull()
  await page.files().load()
  expect(page.files().value?.generated[0].name).toBe("A-outputs.txt")
})

// Solid 的服务端构建不会重新计算 memo，切换测试使用 bun test --conditions=browser。
const reactiveTest = isServer ? test.skip : test

reactiveTest("刷新和切换会话只清空缓存，直到再次展开用研资产才加载", async () => {
  using page = setup("A")
  await page.files().load()
  page.setScope("refreshKey", 1)
  expect(page.files().value).toBeNull()
  expect(page.fetch).toHaveBeenCalledTimes(2)
  await page.files().load()
  expect(page.fetch).toHaveBeenCalledTimes(4)
  page.setScope("sessionId", "B")
  expect(page.files().value).toBeNull()
  expect(page.fetch).toHaveBeenCalledTimes(4)
})

reactiveTest("旧会话迟到的响应不会覆盖新会话文件", async () => {
  using page = setup("A")
  const delayed = Promise.withResolvers<Response>()
  page.fetch.mockReturnValueOnce(delayed.promise)
  const first = page.files().load()
  page.setScope("sessionId", "B")
  expect(page.files().loading).toBe(false)
  await page.files().load()
  delayed.resolve(Response.json({ files: [] }))
  await first
  expect(page.files().value?.generated[0].name).toBe("B-outputs.txt")
  expect(page.files().value?.uploaded[0].name).toBe("B-uploads.txt")
})
