import { describe, expect, test } from "bun:test"
import { toWithParts } from "../../src/runtime/memory"

const events = [
  { type: "request/header", seq: 1, time: 10, data: { header: { config: { provider: "octo-test", model: "test-model" } } } },
  {
    type: "user/message",
    seq: 2,
    time: 20,
    data: { id: "msg_u", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "问题" }] },
  },
  {
    type: "assistant/message",
    seq: 3,
    time: 30,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: "msg_a",
        role: "assistant",
        source: { kind: "model", provider: "octo-test", model: "test-model" },
        content: [
          { type: "reasoning", text: "思考" },
          { type: "text", text: "回答" },
          { type: "tool-call", id: "call_1", name: "read", arguments: "{}" },
        ],
      },
    },
  },
]

describe("DSH event → MessageV2.WithParts materialization", () => {
  test("projects user and assistant messages with text and reasoning parts", () => {
    const messages = toWithParts(events, "ses_runtime")
    expect(messages).toHaveLength(2)

    const user = messages[0]!
    expect(user.info).toMatchObject({ id: "msg_u", sessionID: "ses_runtime", role: "user" })
    expect((user.info as { model?: { providerID: string; modelID: string } }).model).toEqual({
      providerID: "octo-test",
      modelID: "test-model",
    })
    expect(user.parts).toHaveLength(1)
    expect(user.parts[0]).toMatchObject({ type: "text", text: "问题", messageID: "msg_u" })

    const assistant = messages[1]!
    expect(assistant.info).toMatchObject({ id: "msg_a", role: "assistant", providerID: "octo-test", modelID: "test-model" })
    expect(assistant.parts.map((part) => part.type)).toEqual(["reasoning", "text"])
  })

  test("returns an empty list for a log without messages", () => {
    expect(toWithParts([{ type: "turn/start", seq: 0, time: 1, data: { turn: 1 } }], "ses_runtime")).toEqual([])
  })
})
