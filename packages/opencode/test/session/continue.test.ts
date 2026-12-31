import { describe, expect, test } from "bun:test"
import { SessionContinue } from "../../src/session/continue"
import { MessageV2 } from "../../src/session/message-v2"

function assistant(parts: unknown[], errorName?: string, message = "failed") {
  return {
    info: {
      role: "assistant",
      finish: undefined,
      error: errorName ? { name: errorName, data: { message } } : undefined,
    },
    parts,
  } as unknown as MessageV2.WithParts
}

function user() {
  return {
    info: { role: "user", id: "user-1" },
    parts: [{ type: "text", text: "continue" }],
  } as unknown as MessageV2.WithParts
}

const running = { type: "tool", state: { status: "running", input: {}, metadata: {} } }
const resultUnknown = {
  type: "tool",
  state: { status: "error", input: {}, metadata: { resultUnknown: true } },
}
const completed = { type: "tool", state: { status: "completed", input: {}, metadata: {} } }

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

  test("blocks continue without an error when the current turn has an unconfirmed tool", () => {
    expect(SessionContinue.resumable([assistant([running])])).toBe(false)
    expect(SessionContinue.resumable([assistant([resultUnknown])])).toBe(false)
    expect(SessionContinue.resumable([assistant([{ type: "text", text: "partial" }, running])])).toBe(false)
    expect(SessionContinue.resumable([assistant([completed])])).toBe(true)
  })

  test("blocks continue when an earlier assistant step still has an unconfirmed tool", () => {
    const messages = [
      user(),
      assistant([{ type: "text", text: "first" }, running]),
      assistant([{ type: "text", text: "last" }]),
    ]
    expect(SessionContinue.resumable(messages)).toBe(false)
  })

  test("blocks continue after cleanup marked a tool result unknown without an error", () => {
    const messages = [user(), assistant([{ type: "text", text: "partial" }, resultUnknown])]
    expect(SessionContinue.resumable(messages)).toBe(false)
  })

  test("does not continue a normal finish", () => {
    const message = {
      info: { role: "assistant", finish: "stop" },
      parts: [{ type: "text", text: "done" }],
    } as unknown as MessageV2.WithParts
    expect(SessionContinue.resumable([message])).toBe(false)
  })
})
