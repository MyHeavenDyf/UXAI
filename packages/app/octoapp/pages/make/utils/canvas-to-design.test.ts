/**
 * createC2DZip contentIsFinal（live DOM 快照模式）测试。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/canvas-to-design.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import JSZip from "jszip"
import { createC2DZip } from "./canvas-to-design"

const encoder = new TextEncoder()

function fakeFs(files: Record<string, string>) {
  return (p: string) =>
    Promise.resolve(p in files ? (encoder.encode(files[p]).buffer as ArrayBuffer) : null)
}

async function loadZip(blob: Blob) {
  return await JSZip.loadAsync(await blob.arrayBuffer())
}

async function loadInnerZip(outer: JSZip) {
  return await JSZip.loadAsync(await outer.file("data/html.zip")!.async("arraybuffer"))
}

describe("createC2DZip contentIsFinal（快照内容模式）", () => {
  test("contentIsFinal: 不读盘，快照即 index.html", async () => {
    const reads: string[] = []
    const blob = await createC2DZip({
      htmlContent: "<html><body>SNAPSHOT</body></html>",
      htmlFilePath: "D:/site/html/page.html",
      tabTitle: "P",
      contentIsFinal: true,
      readFileBuffer: (p) => {
        reads.push(p)
        return Promise.resolve(null)
      },
    })
    const outer = await loadZip(blob)
    const inner = await loadInnerZip(outer)
    expect(await inner.file("index.html")!.async("string")).toBe("<html><body>SNAPSHOT</body></html>")
    expect(reads).toEqual([])
    expect(JSON.parse(await outer.file("octo-c2d.json")!.async("string"))).toEqual({
      name: "octo-c2d",
      version: "1.0.0",
      frames: [{ name: "P", filePath: "./data/html.zip" }],
    })
  })

  test("快照模式仍收集 htmlDir 内引用资源", async () => {
    const files: Record<string, string> = {
      "D:/site/html/page.html": "DISK VERSION",
      "D:/site/html/img/logo.png": "logo-bytes",
    }
    const blob = await createC2DZip({
      htmlContent: '<html><body><img src="./img/logo.png"></body></html>',
      htmlFilePath: "D:/site/html/page.html",
      tabTitle: "P",
      contentIsFinal: true,
      readFileBuffer: fakeFs(files),
    })
    const outer = await loadZip(blob)
    const inner = await loadInnerZip(outer)
    // 入口用快照内容而非盘上同名旧文件
    expect(await inner.file("index.html")!.async("string")).toContain("./img/logo.png")
    expect(await inner.file("img/logo.png")!.async("text")).toBe("logo-bytes")
  })

  test("缺省 contentIsFinal：保持旧行为（优先读盘）", async () => {
    const files: Record<string, string> = {
      "D:/site/html/page.html": "DISK CONTENT",
    }
    const blob = await createC2DZip({
      htmlContent: "TAB CONTENT",
      htmlFilePath: "D:/site/html/page.html",
      tabTitle: "P",
      readFileBuffer: fakeFs(files),
    })
    const inner = await loadInnerZip(await loadZip(blob))
    expect(await inner.file("index.html")!.async("string")).toBe("DISK CONTENT")
  })
})
