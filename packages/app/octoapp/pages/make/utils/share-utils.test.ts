/**
 * 「分享」纯逻辑测试。
 *
 * 运行: bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/pages/make/utils/share-utils.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import JSZip from "jszip"
import {
  extractShareHtml,
  shareFileName,
  buildShareLink,
  buildShareZip,
  parseShareResponse,
  uploadShareZip,
  acquirePageArtifactZip,
} from "./share-utils"

async function loadZip(blob: Blob) {
  return await JSZip.loadAsync(await blob.arrayBuffer())
}

describe("extractShareHtml", () => {
  test("剥 ```html 围栏", () => {
    expect(extractShareHtml('前置\n```html\n<html><body>x</body></html>\n```\n后置')).toBe("<html><body>x</body></html>")
  })

  test("无围栏时原样 trim", () => {
    expect(extractShareHtml("  <html><body>x</body></html>  ")).toBe("<html><body>x</body></html>")
  })
})

describe("shareFileName", () => {
  test("磁盘文件取 basename（含扩展名）", () => {
    expect(shareFileName({ type: "html", filePath: "/proj/output/abc/【评测】报告.html", content: "" })).toBe("【评测】报告.html")
    expect(shareFileName({ type: "html", filePath: "D:\\proj\\报告.html", content: "" })).toBe("报告.html")
  })

  test("无 filePath 回退 title", () => {
    expect(shareFileName({ type: "table", content: "..." }, "表格数据")).toBe("表格数据")
  })
})

describe("buildShareLink", () => {
  test("默认前缀 + uniqueId/name 编码 + type=file", () => {
    const name = "【可用性评测】家庭AI智能体用户评测报告.html"
    expect(buildShareLink("aH3xgocHl", name)).toBe(
      `https://octo.hdesign.huawei.com/design/agent/share/index.html?uniqueId=aH3xgocHl&name=${encodeURIComponent(name)}&type=file`,
    )
  })

  test("特殊字符文件名被编码", () => {
    expect(buildShareLink("id1", "a&b=c.html")).toContain(`name=${encodeURIComponent("a&b=c.html")}`)
  })
})

describe("parseShareResponse", () => {
  test("成功返回 uniqueId", () => {
    expect(parseShareResponse({ success: true, content: { uniqueId: "u1" } })).toEqual({ uniqueId: "u1" })
  })

  test("success=false 透传 errorMessage", () => {
    expect(() => parseShareResponse({ success: false, errorMessage: "配额超限", content: null })).toThrow("分享失败：配额超限")
  })

  test("unlogin 转成登录提示", () => {
    expect(() => parseShareResponse({ success: false, errorMessage: "unLogin", content: null })).toThrow("登录已失效或未登录，请重新登录后分享")
  })

  test("缺少 uniqueId 抛错", () => {
    expect(() => parseShareResponse({ success: true, content: {} })).toThrow("分享接口未返回 uniqueId")
    expect(() => parseShareResponse(null)).toThrow("分享接口未返回有效 JSON")
  })
})

describe("buildShareZip", () => {
  test("html：入口固定改名 index.html（无桌面 API 时仅入口）", async () => {
    const zip = await loadZip(await buildShareZip({ type: "html", content: "<html><body>hi</body></html>", filePath: "/p/x.html" }))
    expect(Object.keys(zip.files)).toEqual(["index.html"])
    // cleanBridgeContent 走 DOM 规范化会补 <head></head>，断言以内容为准
    expect(await zip.file("index.html")!.async("string")).toContain("hi")
  })

  test("html：剥 bridge 注入内容", async () => {
    const html = '<html><body>hi<script data-od-snapshot>bad()</script></body></html>'
    const zip = await loadZip(await buildShareZip({ type: "html", content: html, filePath: "" }))
    expect(await zip.file("index.html")!.async("string")).not.toContain("data-od-snapshot")
  })

  test("非 html：单文件 ZIP，保持原文件名", async () => {
    const zip = await loadZip(await buildShareZip({ type: "pdf", content: "%PDF-1.4" }))
    expect(Object.keys(zip.files)).toEqual(["file"])
    expect(await zip.file("file")!.async("string")).toBe("%PDF-1.4")
  })

  test("非 html 且无内容抛错", async () => {
    await expect(buildShareZip({ type: "pdf", content: "" })).rejects.toThrow("无法获取分享内容")
  })
})

describe("uploadShareZip", () => {
  const originalFetch = globalThis.fetch
  const originalToken = localStorage.getItem("uiplusToken")

  function stubFetch(body: unknown, status = 200) {
    const calls: { url: string; headers: unknown; body: unknown }[] = []
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), headers: init?.headers, body: init?.body })
      return new Response(JSON.stringify(body), { status })
    }) as typeof fetch
    return calls
  }

  test("携带 uiplustoken + description 空串 + 解析 uniqueId", async () => {
    localStorage.setItem("uiplusToken", "tok-123")
    const calls = stubFetch({ success: true, content: { uniqueId: "u9" } })
    try {
      expect(await uploadShareZip(new Blob(["zip"]), "报告.html")).toEqual({ uniqueId: "u9" })
      expect(calls[0].url).toContain("/main/rest.root/octoAgentServer/designAgent/createShare")
      expect((calls[0].headers as Record<string, string>).uiplustoken).toBe("tok-123")
      const form = calls[0].body as FormData
      expect(form.get("description")).toBe("")
      expect(form.get("file")).not.toBeNull()
    } finally {
      globalThis.fetch = originalFetch
      if (originalToken === null) localStorage.removeItem("uiplusToken")
      else localStorage.setItem("uiplusToken", originalToken)
    }
  })

  test("未登录（无 token）不带鉴权头；unlogin 错误转提示", async () => {
    localStorage.removeItem("uiplusToken")
    const calls = stubFetch({ success: false, errorMessage: "unLogin" })
    try {
      await expect(uploadShareZip(new Blob(["zip"]), "报告.html")).rejects.toThrow("登录已失效或未登录，请重新登录后分享")
      expect((calls[0].headers as Record<string, string> | undefined)?.uiplustoken).toBeUndefined()
    } finally {
      globalThis.fetch = originalFetch
      if (originalToken !== null) localStorage.setItem("uiplusToken", originalToken)
    }
  })
})

describe("acquirePageArtifactZip", () => {
  test("缺少 sessionId 抛错", async () => {
    await expect(acquirePageArtifactZip("/p/index.page.html", "/dir", undefined)).rejects.toThrow("缺少会话 ID")
  })

  test("无桌面 API 时取包失败抛错（waiter 必然 resolve）", async () => {
    await expect(acquirePageArtifactZip("/p/index.page.html", "/dir", "ses_test_page")).rejects.toThrow("无法生成 page 产物分享包")
  })
})
