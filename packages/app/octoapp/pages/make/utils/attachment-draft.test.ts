import { describe, expect, test } from "bun:test"
import { isRecoverableAttachmentPath, sanitizeAttachmentForDraft, sanitizeAttachmentsForDraft } from "./attachment-draft"

describe("attachment draft sanitization", () => {
  test("仅保留可恢复附件字段，剔除 Blob URL/预览与错误瞬时字段", () => {
    const sanitized = sanitizeAttachmentForDraft({
      id: "a1",
      filename: "demo.png",
      mime: "image/png",
      size: 123,
      status: "done",
      source: "local",
      path: "/Users/u/demo.png",
      previewUrl: "blob:http://localhost/abc",
      dataUrl: "data:image/png;base64,xxx",
      error: "old error",
      retriable: true,
    })
    expect(sanitized).toEqual({
      id: "a1",
      filename: "demo.png",
      mime: "image/png",
      size: 123,
      status: "done",
      source: "local",
      path: "/Users/u/demo.png",
    })
  })

  test("客户端重启后的 uploading 状态归一化，丢失路径的临时附件直接丢弃", () => {
    const recovered = sanitizeAttachmentsForDraft([
      { id: "a", filename: "a.png", mime: "image/png", size: 1, status: "uploading", source: "pending", path: "/tmp/a.png" },
      { id: "b", filename: "b.png", mime: "image/png", size: 1, status: "uploading", source: "pending", previewUrl: "blob:x" },
      { id: "c", filename: "c.png", mime: "image/png", size: 1, status: "done", source: "pending", path: "blob:x" },
    ])
    expect(recovered.map((item) => item.id)).toEqual(["a"])
    expect(recovered[0]?.status).toBe("done")
  })

  test("文件路径有效性校验", () => {
    expect(isRecoverableAttachmentPath("/Users/u/a.png")).toBe(true)
    expect(isRecoverableAttachmentPath("C:\\tmp\\a.png")).toBe(true)
    expect(isRecoverableAttachmentPath("")).toBe(false)
    expect(isRecoverableAttachmentPath("blob:http://localhost/x")).toBe(false)
    expect(isRecoverableAttachmentPath("data:image/png;base64,xxx")).toBe(false)
  })
})
