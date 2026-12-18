import { describe, expect, test } from "bun:test"
import { isSafePathSegment, sanitizeSessionSegment } from "./ipc-path-guards"

/**
 * R-163 的两个**不需要口径裁决**的遍历修复：
 * - `save-upload-image` 的 `sessionId` 此前未净化（`../` 可逃逸 uploads 根），而同文件其它 4 处都用 `sanitizeSessionSegment`；
 * - `get-pattern-index` 的 `theme`/`category` 直接拼进路径（`../../..` 可遍历读 `<任意目录>/index.json`）。
 */
describe("IPC 路径片段守卫", () => {
  test("sanitizeSessionSegment 保持既有语义", () => {
    expect(sanitizeSessionSegment("ses_abc-123")).toBe("ses_abc-123")
    expect(sanitizeSessionSegment("../../etc")).toBe("______etc")
    expect(sanitizeSessionSegment("")).toBe("session")
  })

  test("isSafePathSegment 接受正常片段、拒绝分隔符与 ..", () => {
    expect(isSafePathSegment("ICT3.1")).toBe(true)
    expect(isSafePathSegment("base")).toBe(true)
    expect(isSafePathSegment("a_b-c")).toBe(true)
    expect(isSafePathSegment("../..")).toBe(false)
    expect(isSafePathSegment("a/b")).toBe(false)
    expect(isSafePathSegment("a\\b")).toBe(false)
    expect(isSafePathSegment("")).toBe(false)
    expect(isSafePathSegment("~")).toBe(false)
  })
})
