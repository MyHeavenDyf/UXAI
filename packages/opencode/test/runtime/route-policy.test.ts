import { describe, expect, test } from "bun:test"
import { unsupportedRuntimeOperationFor } from "../../src/server/routes/instance/runtime-session-policy"
import { unsupportedPromptFields, RUNTIME_SUPPORTED_OPERATIONS } from "../../src/runtime/session-view"

describe("runtime session route policy", () => {
  test("maps unsupported operations to their names", () => {
    // Delete/archive/pin/reorder/todo/children/diff are product-side overlays.
    expect(unsupportedRuntimeOperationFor("DELETE", "/session/ses_1")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/share")).toBe("session.share")
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/unshare")).toBe("session.unshare")
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/shell")).toBe("session.shell")
    expect(unsupportedRuntimeOperationFor("GET", "/session/ses_1/todo")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("GET", "/session/ses_1/children")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("GET", "/session/ses_1/diff")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/reorder")).toBeUndefined()
    // Revert and message/part edits are handled by the display-only overlay.
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/revert")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/unrevert")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("DELETE", "/session/ses_1/message/msg_1")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("PATCH", "/session/ses_1/message/msg_1/part/prt_1")).toBeUndefined()
  })

  test("leaves supported operations alone", () => {
    expect(unsupportedRuntimeOperationFor("GET", "/session/ses_1")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("GET", "/session/ses_1/message")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/message")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/abort")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/fork")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/command")).toBeUndefined()
    // Export and share are implemented by projecting the session (P0-03).
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/export")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("POST", "/session/ses_1/portable-share")).toBeUndefined()
    expect(unsupportedRuntimeOperationFor("POST", "/session")).toBeUndefined()
  })

  test("reports unsupported prompt fields only when present", () => {
    expect(unsupportedPromptFields({ parts: [] })).toEqual([])
    expect(unsupportedPromptFields({ parts: [], system: "x" })).toEqual(["system"])
    expect(unsupportedPromptFields({ parts: [], noReply: true, tools: {}, format: {}, extra: {} })).toEqual([
      "noReply",
      "tools",
      "format",
      "extra",
    ])
  })

  test("publishes the supported operation list", () => {
    expect(RUNTIME_SUPPORTED_OPERATIONS).toContain("session.prompt")
    expect(RUNTIME_SUPPORTED_OPERATIONS).toContain("session.fork")
    expect(RUNTIME_SUPPORTED_OPERATIONS).toContain("session.delete")
    expect(RUNTIME_SUPPORTED_OPERATIONS).toContain("session.todo")
  })
})
