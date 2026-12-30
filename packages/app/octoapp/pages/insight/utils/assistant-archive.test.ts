import { afterEach, expect, test } from "bun:test"
import JSZip from "jszip"
import { archiveAssistantArtifact, isAssistantArtifact, isSessionOutput } from "./assistant-archive"

const root = "/project/.octo/s1/outputs/"
const input = { directory: "/project", sessionID: "s1", sessionTitle: "洞察", active: () => true }
const api = Object.getOwnPropertyDescriptor(window, "api")
const originalFetch = globalThis.fetch
const url = process.env.VITE_OCTO_BASE_URL
const storage = ["userInfo", "uiplusToken"].map(key => ({ key, value: localStorage.getItem(key) }))

afterEach(() => {
  if (api) Object.defineProperty(window, "api", api)
  if (!api) Reflect.deleteProperty(window, "api")
  globalThis.fetch = originalFetch
  if (url === undefined) delete process.env.VITE_OCTO_BASE_URL
  if (url !== undefined) process.env.VITE_OCTO_BASE_URL = url
  storage.forEach(item => item.value === null ? localStorage.removeItem(item.key) : localStorage.setItem(item.key, item.value))
})

function setup(files: Record<string, string>) {
  const requests: string[] = []
  const uploads: FormData[] = []
  const reads: string[] = []
  Object.defineProperty(window, "api", { configurable: true, value: {
    readFileBuffer: async (path: string) => {
      reads.push(path)
      return path in files ? new TextEncoder().encode(files[path]).buffer : null
    },
  } })
  process.env.VITE_OCTO_BASE_URL = "https://example.test"
  localStorage.setItem("userInfo", JSON.stringify({ userId: "u1" }))
  localStorage.setItem("uiplusToken", "test")
  globalThis.fetch = (async (url, init) => {
    requests.push(String(url))
    if (init?.method === "POST") {
      uploads.push(init.body as FormData)
      return Response.json({ success: true, content: 7 })
    }
    return Response.json({ content: { status: 1, path: "https://example.test/result" } })
  }) as typeof fetch
  return { requests, uploads, reads }
}

test("按 Insight 扩展名白名单筛选 HTML 和 Markdown，排除附件、跨会话、上级路径", async () => {
  for (const ext of ["html", "HTM", "xhtml", "md", "Markdown", "mkd", "mdown"]) {
    expect(isAssistantArtifact("报告." + ext)).toBe(true)
  }
  expect(isSessionOutput("d:/Project/", "s1", "D:\\project\\.octo\\s1\\outputs\\子目录\\A.md")).toBe(true)
  const state = setup({})
  for (const path of [
    "s1/uploads/a.md", "s2/outputs/a.html", "s1/outputs/../uploads/a.md", "s1/outputs/./file.html",
    "s1/outputs/f.html.pdf", "s1/outputs/a.docx", "s1/outputs/a.xlsx", "s1/outputs/a.png", "s1/outputs/a.json",
  ]) {
    expect(await archiveAssistantArtifact({ ...input, filePath: "/project/.octo/" + path })).toBeUndefined()
  }
  expect(state.reads).toEqual([])
  expect(state.requests).toEqual([])
})

test("HTML 用 Design 上传和解压接口，打包入口和引用资源，忽略目录外文件", async () => {
  const filePath = root + "报告.html"
  const state = setup({
    [filePath]: '<link rel="stylesheet" href="./styles/main.css"><img src="../uploads/hidden.png">' +
      '<a href="past.pdf">历史</a><a href="old.png">下载</a><p>"archive.xlsx" "old.png"</p><img src="report.pdf">',
    [root + "past.pdf"]: "private",
    [root + "report.pdf"]: "private",
    [root + "old.png"]: "private",
    [root + "archive.xlsx"]: "private",
    [root + "styles/main.css"]: 'body{background:url("../logo.png")}@import "../../uploads/external.css";',
    [root + "logo.png"]: "image",
    [root + "other.md"]: "unrelated",
  })
  expect(await archiveAssistantArtifact({ ...input, filePath })).toBe("https://example.test/result")
  expect(state.requests).toEqual([
    "https://example.test/userResearch/rest.root/report/asset/uploadPackage",
    "https://example.test/userResearch/rest.root/report/asset/getDecompressStatus?id=7",
  ])
  expect(state.uploads[0]?.get("isNotice")).toBe("false")
  expect(state.uploads[0]?.get("content")).toContain("报告.html")
  const zip = await JSZip.loadAsync(await (state.uploads[0]!.get("zipPackage") as Blob).arrayBuffer())
  expect(Object.keys(zip.files).filter(name => !zip.files[name]?.dir).sort()).toEqual(["index.html", "logo.png", "styles/main.css"])
  expect(state.reads.every(path => path.startsWith(root))).toBe(true)
  expect(state.reads.some(path => /past.pdf|report.pdf|old.png|archive.xlsx/.test(path))).toBe(false)
})

test("Markdown 以纯文本显示并保留原件，不执行原文中的 HTML", async () => {
  const filePath = root + "小结.md"
  const source = "# 小结\n</pre><script>unsafe()</script>"
  const state = setup({ [filePath]: source })
  expect(await archiveAssistantArtifact({ ...input, filePath })).toBe("https://example.test/result")
  const zip = await JSZip.loadAsync(await (state.uploads[0]!.get("zipPackage") as Blob).arrayBuffer())
  expect(await zip.file("小结.md")!.async("string")).toBe(source)
  expect(await zip.file("index.html")!.async("string")).toContain("&lt;script&gt;")
})

test("打包期间关闭推送或任务已取消，跳过上传", async () => {
  const filePath = root + "a.md"
  const state = setup({ [filePath]: "报告" })
  expect(await archiveAssistantArtifact({ ...input, filePath, signal: AbortSignal.abort() })).toBeUndefined()
  expect(state.reads).toEqual([])
  expect(await archiveAssistantArtifact({ ...input, filePath, active: () => !state.reads.length })).toBeUndefined()
  expect(state.requests).toEqual([])
})

test("上传后停止服务不再轮询，轮询返回前切换账号不再交付链接", async () => {
  const filePath = root + "a.html"
  const state = setup({ [filePath]: "<h1>洞察</h1>" })
  expect(await archiveAssistantArtifact({ ...input, filePath, active: () => !state.uploads.length })).toBeUndefined()
  expect(state.requests).toHaveLength(1)
  expect(await archiveAssistantArtifact({ ...input, filePath, active: () => state.requests.length < 3 })).toBeUndefined()
  expect(state.requests).toHaveLength(3)
})
