import { describe, expect, test } from "bun:test"
import { SessionContinue } from "../../src/session/continue"
import { MessageV2 } from "../../src/session/message-v2"

function assistant(parts: unknown[], errorName: string, message = "failed") {
  return {
    info: {
      role: "assistant",
      finish: undefined,
      error: { name: errorName, data: { message } },
    },
    parts,
  } as unknown as MessageV2.WithParts
}

describe("session.continue.resumable", () => {
  test("allows continue for stream-incomplete when partial content exists", () => {
    const message = assistant([{ type: "text", text: "partial" }], "StreamIncompleteError")
    expect(SessionContinue.resumable([message])).toBe(true)
  })

  test("does not offer continue for stream-incomplete without content", () => {
    const message = assistant([], "StreamIncompleteError")
    expect(SessionContinue.resumable([message])).toBe(false)
  })

  test("allows continue for API or unknown partial responses", () => {
    expect(
      SessionContinue.resumable([assistant([{ type: "text", text: "partial" }], "APIError")]),
    ).toBe(true)
    expect(
      SessionContinue.resumable([assistant([{ type: "text", text: "partial" }], "UnknownError")]),
    ).toBe(true)
  })

  test("blocks continue when a running or result-unknown tool exists even with text", () => {
    const running = assistant(
      [
        { type: "text", text: "partial" },
        { type: "tool", state: { status: "running", input: {}, metadata: {} } },
      ],
      "APIError",
    )
    expect(SessionContinue.resumable([running])).toBe(false)

    const unknown = assistant(
      [
        { type: "text", text: "partial" },
        { type: "tool", state: { status: "error", input: {}, metadata: { resultUnknown: true } } },
      ],
      "APIError",
    )
    expect(SessionContinue.resumable([unknown])).toBe(false)

    const completed = assistant(
      [
        { type: "text", text: "partial" },
        { type: "tool", state: { status: "completed", input: {}, metadata: {} } },
      ],
      "APIError",
    )
    expect(SessionContinue.resumable([completed])).toBe(true)
  })

  test("keeps legacy UnknownError local-interruption compatibility", () => {
    const unknown = assistant([], "UnknownError", "模型凭证已变更，请重试")
    expect(SessionContinue.resumable([unknown])).toBe(true)
  })

  test("does not continue a normal finish", () => {
    const message = {
      info: { role: "assistant", finish: "stop" },
      parts: [{ type: "text", text: "done" }],
    } as unknown as MessageV2.WithParts
    expect(SessionContinue.resumable([message])).toBe(false)
  })
})
