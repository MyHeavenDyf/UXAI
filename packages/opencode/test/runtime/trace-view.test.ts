import { describe, expect, test } from "bun:test"
import { buildTraceView } from "../../src/runtime/trace-view"

describe("M11-C-2 trace view", () => {
  test("groups real turn/step/tool events without inventing attempts", () => {
    const view = buildTraceView([
      { type: "turn/start", seq: 1, data: { turn: 1 } },
      { type: "step/start", seq: 2, data: { turn: 1, step: 1 } },
      { type: "tool/call", seq: 3, data: { callId: "call-1", name: "bash", arguments: "{\"cmd\":\"ls\"}" } },
      {
        type: "tool/result",
        seq: 4,
        data: { message: { toolCallId: "call-1", content: [{ type: "text", text: "ok" }], isError: false } },
      },
      { type: "assistant/message", seq: 5, data: { turn: 1, step: 1, usage: { outputTokens: 3 } } },
      { type: "step/end", seq: 6, data: { turn: 1, step: 1 } },
      { type: "turn/end", seq: 7, data: { turn: 1, reason: { kind: "completed" } } },
    ])

    expect(view.turns).toHaveLength(1)
    expect(view.turns[0]).toMatchObject({
      turn: 1,
      startSeq: 1,
      endSeq: 7,
      reason: { kind: "completed" },
    })
    expect(view.turns[0]?.steps[0]).toMatchObject({
      turn: 1,
      step: 1,
      startSeq: 2,
      endSeq: 6,
      assistantSeqs: [5],
      attempts: [{ seq: 5, usage: { outputTokens: 3 } }],
      toolCallIds: ["call-1"],
      usage: { outputTokens: 3 },
    })
    expect(view.toolCalls[0]).toMatchObject({
      callId: "call-1",
      name: "bash",
      arguments: "{\"cmd\":\"ls\"}",
      callSeq: 3,
      resultSeq: 4,
      output: "ok",
      isError: false,
      turn: 1,
      step: 1,
    })
  })

  test("keeps an orphan tool result visible without inventing a call head", () => {
    const view = buildTraceView([
      {
        type: "tool/result",
        seq: 9,
        data: { message: { toolCallId: "call-outside-window", content: [], isError: true }, error: { code: "E" } },
      },
    ])

    expect(view.toolCalls).toEqual([
      {
        callId: "call-outside-window",
        name: "",
        arguments: "",
        resultSeq: 9,
        output: "",
        isError: true,
        error: { code: "E" },
      },
    ])
  })

  test("ignores unknown events instead of relabeling them as attempts", () => {
    const view = buildTraceView([
      { type: "some/future-event", seq: 1, data: { turn: 1, step: 1, attempt: 9 } },
      { type: "session/title", seq: 2, data: { title: "not a turn" } },
    ])

    expect(view).toEqual({ turns: [], toolCalls: [] })
  })
})
