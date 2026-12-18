import { describe, expect, test } from "bun:test"
import { previewAllowedOrigin } from "./preview-cors"

/**
 * R-154：桌面预览服务器（127.0.0.1:51856）此前对**所有**响应回
 * `Access-Control-Allow-Origin: *`，而它同时提供 `/history/**`（用户上传/预览过的项目文件）——
 * 于是用户访问的任意网站都能跨域读取这些文件。只允许应用自身与本机 origin。
 */
describe("preview server CORS origin 白名单", () => {
  test("任意网站不得读取预览服务器", () => {
    expect(previewAllowedOrigin("https://evil.example")).toBeUndefined()
    expect(previewAllowedOrigin("https://opencode.ai.attacker.example")).toBeUndefined()
    expect(previewAllowedOrigin("http://localhost.attacker.example")).toBeUndefined()
    expect(previewAllowedOrigin("http://127.0.0.1.attacker.example")).toBeUndefined()
    expect(previewAllowedOrigin("null")).toBeUndefined()
  })

  test("应用自身与本机 origin 仍然放行（收紧不得造成回归）", () => {
    expect(previewAllowedOrigin("app://-")).toBe("app://-")
    expect(previewAllowedOrigin("file://")).toBe("file://")
    expect(previewAllowedOrigin("http://localhost:5173")).toBe("http://localhost:5173")
    expect(previewAllowedOrigin("http://127.0.0.1:4096")).toBe("http://127.0.0.1:4096")
    expect(previewAllowedOrigin("http://127.0.0.1:51856")).toBe("http://127.0.0.1:51856")
    expect(previewAllowedOrigin(undefined)).toBeUndefined()
  })
})
