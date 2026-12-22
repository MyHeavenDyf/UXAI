import { afterEach, expect, test } from "bun:test"
import { plugin } from "bun"
import JSZip from "jszip"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import solid from "vite-plugin-solid"
import { syncFromStorage } from "@/context/auth"
import { shareTarget } from "../../utils/artifact-share"
import type { ResultTab } from "./tab-store"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "insight-share-button-test",
  setup(build) {
    build.onLoad({ filter: /[\\/](share-button|dialog-share-artifact|tooltip)\.tsx$/ }, async args => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { ShareButton } = await import("./share-button")

const root = "/project/.octo/s1/outputs/"
const signedImage = "https://example.test/image.png?signature=private"
const tab: ResultTab = {
  id: "f", title: "报告", type: "file", source: "path", filePath: root + "报告.pdf", createdAt: new Date(),
}
const originalToken = localStorage.getItem("uiplusToken")
const originalApi = Object.getOwnPropertyDescriptor(window, "api")
const originalFetch = globalThis.fetch
const container = document.createElement("div")
let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  container.remove()
  globalThis.fetch = originalFetch
  if (originalApi) Object.defineProperty(window, "api", originalApi)
  if (!originalApi) Reflect.deleteProperty(window, "api")
  if (originalToken === null) localStorage.removeItem("uiplusToken")
  else localStorage.setItem("uiplusToken", originalToken)
  syncFromStorage()
})

function setup(initial: ResultTab, files: Record<string, string>, failFirstUpload = false) {
  const [current, setTab] = createSignal(initial)
  const [working, setWorking] = createSignal(false)
  const uploads: Blob[] = []
  Object.defineProperty(window, "api", { configurable: true, value: {
    readFileBuffer: async (path: string) => path in files ? new TextEncoder().encode(files[path]).buffer : null,
  } })
  globalThis.fetch = (async (url, init) => {
    if (String(url).startsWith("data:image/")) return originalFetch(url, init)
    if (String(url) === signedImage) return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } })
    if (!String(url).endsWith("/designAgent/createShare")) return new Response()
    uploads.push((init?.body as FormData).get("file") as Blob)
    if (failFirstUpload && uploads.length === 1) return new Response(null, { status: 503 })
    return Response.json({ success: true, content: { uniqueId: "file-id" } })
  }) as typeof fetch
  localStorage.setItem("uiplusToken", "test")
  syncFromStorage()
  document.body.append(container)
  dispose = render(() => createComponent(ShareButton, {
    directory: "/project", sessionId: "s1",
    get tab() { return current() },
    get working() { return working() },
  }), container)
  return { setTab, setWorking, uploads, button: () => container.querySelector("button")! }
}

async function panelResult() {
  for (let i = 0; i < 200 && !document.querySelector(".dialog-share-url, .dialog-share-error"); i++) await Bun.sleep(10)
  return document.querySelector<HTMLInputElement>(".dialog-share-url")?.value
}

test("支持当前会话的生成文件和上传文件，兼容 Windows 及已落盘的远程文件", () => {
  const windows = { ...tab, source: "uri" as const, filePath: "D:\\project\\.octo\\s1\\outputs\\子目录\\表格.xlsx" }
  expect(shareTarget(windows, "d:/project/", "s1")?.fileName).toBe("表格.xlsx")
  expect(shareTarget({ ...tab, fromAttachment: true }, "/project", "s1")?.fileName).toBe("报告.pdf")
  expect(shareTarget({ ...tab, source: "uri", fromAttachment: true, type: "html", filePath: undefined, uri: "https://example.com" }, "/project", "s1")).toBeUndefined()
  expect(shareTarget({ ...tab, source: "inline" }, "/project", "s1")).toBeUndefined()
  expect(shareTarget({ ...windows, filePath: undefined }, "/project", "s1")).toBeUndefined()
  for (const path of ["s2/outputs/f", "s2/uploads/f", "s1/uploads/../f", "s1/outputs/../uploads/f", "s1/outputs/f.EXE", "s1/uploads/f.exe"]) {
    expect(shareTarget({ ...tab, filePath: "/project/.octo/" + path }, "/project", "s1")).toBeUndefined()
  }
})

test("PDF 按钮随登录和生成状态变化，生成单文件链接，切换页签后关闭", async () => {
  const view = setup(tab, { [tab.filePath!]: "%PDF" })
  expect(view.button().textContent).toBe("分享")
  localStorage.removeItem("uiplusToken")
  syncFromStorage()
  expect(view.button().disabled).toBe(true)
  localStorage.setItem("uiplusToken", "test")
  syncFromStorage()
  view.setWorking(true)
  expect(view.button().disabled).toBe(true)
  view.setWorking(false)
  view.button().click()
  const link = await panelResult()
  expect(new URL(link!).search).toBe("?uniqueId=file-id&type=file")
  document.querySelector<HTMLButtonElement>(".dialog-share-copy")!.click()
  expect(link).toBe(await navigator.clipboard.readText())
  expect(view.uploads).toHaveLength(1)
  const zip = await JSZip.loadAsync(await view.uploads[0].arrayBuffer())
  expect(Object.keys(zip.files)).toEqual(["报告.pdf"])
  expect(await zip.file("报告.pdf")!.async("string")).toBe("%PDF")
  view.setTab({ ...tab, filePath: root + "other.pdf" })
  expect(document.querySelector(".dialog-share-pop")).toBeNull()
  view.setTab({ ...tab, filePath: "/project/.octo/s2/uploads/input.pdf" })
  expect(view.button()).toBeNull()
})

for (const fromAttachment of [false, true]) {
  test((fromAttachment ? "会话附件" : "上传文件") + "可分享子目录中的单个文件", async () => {
    const filePath = "/project/.octo/s1/uploads/项目/input.pdf"
    const view = setup({ ...tab, filePath, fromAttachment }, { [filePath]: "%PDF" })
    expect(view.button().classList.contains("octo-action-btn")).toBe(fromAttachment)
    view.button().click()
    expect(await panelResult()).toContain("?uniqueId=file-id&type=file")
    const zip = await JSZip.loadAsync(await view.uploads[0].arrayBuffer())
    expect(Object.keys(zip.files)).toEqual(["input.pdf"])
  })
}

test.each(["data:image/png;base64,iVBORw==", signedImage])("会话图片只打包文件名和图片数据 %s", async uri => {
  const view = setup({
    ...tab, source: "uri", type: "image", filePath: undefined, fromAttachment: true,
    uri, fileName: "截图.png",
  }, {})
  view.button().click()
  expect(new URL((await panelResult())!).search).toBe("?uniqueId=file-id&type=file")
  const zip = await JSZip.loadAsync(await view.uploads[0].arrayBuffer())
  expect(Object.keys(zip.files)).toEqual(["截图.png"])
  expect(await zip.file("截图.png")!.async("base64")).toBe("iVBORw==")
})

test("HTML 分享读取保存版本，仅打包目录内引用资源", async () => {
  const html = { ...tab, type: "html" as const, filePath: root + "报告.html", content: "旧缓存" }
  const view = setup(html, {
    [html.filePath]: '<img src="./logo.png"><img src="../uploads/input.png">',
    [root + "logo.png"]: "logo", [root + "private.md"]: "private", "/project/.octo/s1/uploads/input.png": "input",
  })
  view.button().click()
  expect(await panelResult()).toContain("type=file")
  const zip = await JSZip.loadAsync(await view.uploads[0].arrayBuffer())
  expect(Object.keys(zip.files).sort()).toEqual(["index.html", "logo.png"])
  expect(await zip.file("index.html")!.async("string")).toContain("logo.png")
})

test("读盘失败时退出加载状态，不上传预览缓存", async () => {
  const view = setup({ ...tab, content: "旧缓存" }, {})
  view.button().click()
  await panelResult()
  expect(document.querySelector(".dialog-share-error")?.textContent).toContain("无法获取分享内容")
  expect(view.uploads).toHaveLength(0)
})

test("上传失败时显示错误，关闭后可以重新生成链接", async () => {
  const view = setup(tab, { [tab.filePath!]: "%PDF" }, true)
  view.button().click()
  await panelResult()
  expect(document.querySelector(".dialog-share-error")?.textContent).toContain("503")
  expect(document.querySelector(".dialog-share-loading")).toBeNull()
  view.button().click()
  view.button().click()
  expect(await panelResult()).toContain("type=file")
  expect(view.uploads).toHaveLength(2)
})
