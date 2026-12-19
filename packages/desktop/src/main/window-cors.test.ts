import { describe, expect, test } from "bun:test"
import { applyRendererCors, corsOriginFor, isAuthUrl, rendererOrigin, urlPatternToRegExp } from "./window-cors"

const windowsSource = await Bun.file(new URL("./windows.ts", import.meta.url)).text()

/**
 * R-155 / R-156（D-SEC-1①）：桌面主窗口的 CORS 与 webPreferences 收紧。
 *
 * 改动前：`onHeadersReceived` 无 URL 过滤、对所有响应回 `Access-Control-Allow-Origin: *`；
 * 两个 BrowserWindow 都是 `webSecurity: false` + `webviewTag: true`；`local:` 响应也回 `*`。
 */
describe("D-SEC-1①：窗口安全配置（R-156）", () => {
  test("主窗口与 loading 窗口都必须开启 webSecurity", () => {
    expect(windowsSource).not.toContain("webSecurity: false")
    expect(windowsSource).toContain("webSecurity: true")
  })

  test("不得再开启 webviewTag（app 内没有任何 <webview> 使用）", () => {
    expect(windowsSource).not.toContain("webviewTag: true")
  })
})

describe("D-SEC-1①：响应 CORS 收紧（R-155）", () => {
  test("源码中不再对响应回 `Access-Control-Allow-Origin: *`", () => {
    expect(windowsSource).not.toContain('upsertKeyValue(responseHeaders, "Access-Control-Allow-Origin", ["*"])')
  })

  test("源码中 local: 协议响应不再写死 `Access-Control-Allow-Origin: *`", () => {
    expect(windowsSource).not.toContain('"Access-Control-Allow-Origin": "*"')
  })

  test("鉴权 URL 之外一律不回 CORS 头", () => {
    const headers: Record<string, string | string[]> = {}
    const applied = applyRendererCors(headers, {
      url: "https://evil.example/steal",
      authUrlPatterns: ["https://*.hdesign.huawei.com/*"],
      trustedOrigin: "oc://renderer",
    })
    expect(applied).toBe(false)
    expect(headers["Access-Control-Allow-Origin"]).toBeUndefined()
    expect(headers["Access-Control-Allow-Headers"]).toBeUndefined()
  })

  test("鉴权 URL 上只回显可信 origin，并带 Vary: Origin", () => {
    const headers: Record<string, string | string[]> = { "Access-Control-Allow-Origin": "*" }
    const applied = applyRendererCors(headers, {
      url: "https://octo.hdesign.huawei.com/api/x",
      authUrlPatterns: ["https://*.hdesign.huawei.com/*"],
      trustedOrigin: "oc://renderer",
    })
    expect(applied).toBe(true)
    expect(headers["Access-Control-Allow-Origin"]).toBe("oc://renderer")
    expect(headers["Vary"]).toBe("Origin")
  })

  test("请求 Origin 不是可信 origin（含沙箱 iframe 的 null）时不回 CORS 头", () => {
    expect(corsOriginFor("null", "oc://renderer")).toBeUndefined()
    expect(corsOriginFor("https://evil.example", "oc://renderer")).toBeUndefined()
    expect(corsOriginFor("oc://renderer", "oc://renderer")).toBe("oc://renderer")
    expect(corsOriginFor(undefined, "oc://renderer")).toBe("oc://renderer")

    const headers: Record<string, string | string[]> = {}
    expect(
      applyRendererCors(headers, {
        url: "https://octo.hdesign.huawei.com/api/x",
        authUrlPatterns: ["https://*.hdesign.huawei.com/*"],
        trustedOrigin: "oc://renderer",
        requestOrigin: "null",
      }),
    ).toBe(false)
    expect(headers["Access-Control-Allow-Origin"]).toBeUndefined()
  })

  test("已有 Vary 头时追加而不是覆盖", () => {
    const headers: Record<string, string | string[]> = { vary: "Accept-Encoding" }
    applyRendererCors(headers, {
      url: "https://octo.hdesign.huawei.com/api/x",
      authUrlPatterns: ["https://*.hdesign.huawei.com/*"],
      trustedOrigin: "oc://renderer",
    })
    expect(headers.vary).toBe("Accept-Encoding, Origin")
  })
})

describe("match pattern 语义", () => {
  const patterns = ["http://*.hdesign.huawei.com/*", "https://*.hdesign.huawei.com/*"]

  test("子域与裸域命中", () => {
    expect(isAuthUrl("https://octo.hdesign.huawei.com/api", patterns)).toBe(true)
    expect(isAuthUrl("https://hdesign.huawei.com/", patterns)).toBe(true)
    expect(isAuthUrl("http://a.b.hdesign.huawei.com/x?y=1", patterns)).toBe(true)
  })

  test("后缀欺骗、其它域、其它协议不命中", () => {
    expect(isAuthUrl("https://octo.hdesign.huawei.com.evil.example/api", patterns)).toBe(false)
    expect(isAuthUrl("https://evil.example/?u=https://octo.hdesign.huawei.com", patterns)).toBe(false)
    expect(isAuthUrl("ftp://octo.hdesign.huawei.com/api", patterns)).toBe(false)
    expect(isAuthUrl("https://octo.hdesign.huawei.com.evil.example/#https://a.hdesign.huawei.com", patterns)).toBe(false)
  })

  test("非法 pattern 不匹配任何 URL（Fail Closed）", () => {
    expect(urlPatternToRegExp("not-a-pattern")).toBeNull()
    expect(isAuthUrl("https://octo.hdesign.huawei.com/api", ["not-a-pattern"])).toBe(false)
  })

  test("`*://*/*` 仍然匹配全部 http(s)/ws(s)", () => {
    const all = ["*://*/*"]
    expect(isAuthUrl("https://any.example/x", all)).toBe(true)
    expect(isAuthUrl("http://127.0.0.1:4096/x", all)).toBe(true)
    expect(isAuthUrl("ws://127.0.0.1:4096/ws", all)).toBe(true)
    expect(isAuthUrl("file:///etc/passwd", all)).toBe(false)
  })
})

describe("可信渲染进程 origin", () => {
  test("打包态为 oc://renderer，dev 态为 ELECTRON_RENDERER_URL 的 origin", () => {
    expect(rendererOrigin("oc", "renderer")).toBe("oc://renderer")
    expect(rendererOrigin("oc", "renderer", "http://localhost:5173/index.html")).toBe("http://localhost:5173")
    expect(rendererOrigin("oc", "renderer", "not-a-url")).toBe("oc://renderer")
  })
})
