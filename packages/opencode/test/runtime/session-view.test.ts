import { describe, expect, test } from "bun:test"
import { toWithParts } from "../../src/runtime/memory"
import { inspectMessages } from "../../src/server/routes/instance/message-inspect"

const events = [
  { type: "request/header", seq: 1, time: 10, data: { header: { config: { provider: "octo", model: "m1" } } } },
  { type: "user/message", seq: 2, time: 20, data: { id: "session-1-u1", content: [{ type: "text", text: "hi" }] } },
  {
    type: "assistant/message",
    seq: 3,
    time: 30,
    data: {
      message: {
        id: "session-1-a1",
        source: { provider: "octo", model: "m1" },
        content: [
          { type: "text", text: "yo" },
          { type: "reasoning", text: "think" },
        ],
      },
    },
  },
]

describe("DSH event log → product message rows", () => {
  test("produces rows that satisfy the MessageV2 response schema", () => {
    const rows = toWithParts(events, "ses_view", { directory: "/tmp/ws" })
    // `inspectMessages` is what both HTTP backends run on a history page; a row
    // it rejects would be dropped from the product's message view.
    expect(inspectMessages(rows).invalid).toEqual([])

    const [user, assistant] = rows
    expect(user?.info.role).toBe("user")
    expect(assistant?.info.role).toBe("assistant")
    expect(assistant?.parts.map((part) => part.type)).toEqual(["text", "reasoning"])
    // Ids are normalized to OctoAgent's prefixes so client-side validation holds.
    expect(user?.info.id.startsWith("msg")).toBe(true)
    expect(user?.parts[0]?.id.startsWith("prt")).toBe(true)
  })

  test("fills the assistant fields DSH does not record", () => {
    const [, assistant] = toWithParts(events, "ses_view", { directory: "/tmp/ws" })
    const info = assistant?.info as unknown as Record<string, unknown>
    expect(info.parentID).toBe("msg_session-1-u1")
    expect(info.path).toEqual({ cwd: "/tmp/ws", root: "/tmp/ws" })
    expect(info.cost).toBe(0)
    expect(info.tokens).toEqual({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })
    expect(info.providerID).toBe("octo")
    expect(info.modelID).toBe("m1")
  })

  test("keeps the user turn when no request header was logged", () => {
    const rows = toWithParts([events[1]!], "ses_view")
    expect(rows).toHaveLength(1)
    expect(inspectMessages(rows).invalid).toEqual([])
  })
})
