import { describe, expect, test } from "bun:test"
import { fromAssistantStreamFrame, fromSessionEvent, fromStatusNotification } from "../../src/runtime/events"

describe("runtime event mapping", () => {
  test("maps turn and step boundaries", () => {
    expect(fromSessionEvent("ses_1", { type: "turn/start", seq: 4, time: 1, data: { turn: 1 } })).toEqual({
      type: "turn.started",
      sessionId: "ses_1",
      seq: 4,
      turn: 1,
    })
    expect(fromSessionEvent("ses_1", { type: "step/end", seq: 9, time: 1, data: { turn: 1, step: 2 } })).toEqual({
      type: "step.ended",
      sessionId: "ses_1",
      seq: 9,
      turn: 1,
      step: 2,
    })
    expect(fromSessionEvent("ses_1", { type: "turn/end", seq: 10, time: 1, data: { turn: 1, reason: { kind: "aborted" } } })).toEqual({
      type: "turn.ended",
      sessionId: "ses_1",
      seq: 10,
      turn: 1,
      reason: { kind: "aborted" },
      time: 1,
    })
  })

  test("maps a user message whose data is the message itself", () => {
    const event = fromSessionEvent("ses_1", {
      type: "user/message",
      seq: 8,
      time: 1,
      data: { id: "msg_u", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
    })
    expect(event.type).toBe("message.committed")
    if (event.type !== "message.committed") throw new Error("unexpected event")
    expect(event.role).toBe("user")
    expect((event.message as { id: string }).id).toBe("msg_u")
  })

  test("maps committed messages and keeps the role", () => {
    const event = fromSessionEvent("ses_1", {
      type: "assistant/message",
      seq: 15,
      time: 1,
      data: { turn: 1, step: 1, message: { role: "assistant", content: [{ type: "text", text: "hi" }] } },
    })
    expect(event.type).toBe("message.committed")
    if (event.type !== "message.committed") throw new Error("unexpected event")
    expect(event.role).toBe("assistant")
    expect(event.seq).toBe(15)
  })

  test("maps tool call and result", () => {
    expect(
      fromSessionEvent("ses_1", { type: "tool/call", seq: 16, time: 1, data: { callId: "c1", name: "bash", arguments: "{}" } }),
    ).toEqual({ type: "tool.called", sessionId: "ses_1", seq: 16, callId: "c1", name: "bash", arguments: "{}", time: 1 })

    const result = fromSessionEvent("ses_1", {
      type: "tool/result",
      seq: 17,
      time: 1,
      data: { message: { role: "tool", toolCallId: "c1", content: [], isError: false } },
    })
    expect(result.type).toBe("tool.result")
    if (result.type !== "tool.result") throw new Error("unexpected event")
    expect(result.callId).toBe("c1")
    // The durable event time is kept: the live projection needs it to produce
    // the same `created` as a history read (B13).
    expect(result.time).toBe(1)
  })

  test("preserves unknown event types as raw", () => {
    const event = fromSessionEvent("ses_1", { type: "compaction/summary", seq: 42, time: 1, data: { summary: [] } })
    expect(event).toEqual({ type: "raw", sessionId: "ses_1", seq: 42, eventType: "compaction/summary", data: { summary: [] } })
  })

  test("maps live assistant-stream frames", () => {
    expect(
      fromAssistantStreamFrame("ses_1", { type: "start", attemptId: "a1", revision: 1, turn: 1, step: 1 }),
    ).toEqual({ type: "attempt.start", sessionId: "ses_1", attemptId: "a1", turn: 1, step: 1 })

    const delta = fromAssistantStreamFrame("ses_1", {
      type: "chunk",
      attemptId: "a1",
      revision: 3,
      index: 1,
      chunk: { type: "text-delta", index: 0, text: "hi" },
    })
    expect(delta).toEqual({
      type: "part.delta",
      sessionId: "ses_1",
      attemptId: "a1",
      revision: 3,
      index: 1,
      chunk: { type: "text-delta", index: 0, text: "hi" },
    })

    expect(fromAssistantStreamFrame("ses_1", { type: "end", attemptId: "a1" })).toEqual({
      type: "attempt.end",
      sessionId: "ses_1",
      attemptId: "a1",
    })
    expect(fromAssistantStreamFrame("ses_1", { type: "unknown" })).toBeUndefined()
  })

  test("maps status notifications", () => {
    expect(fromStatusNotification({ sessionId: "ses_1", status: "running" })).toEqual({
      type: "session.status",
      sessionId: "ses_1",
      status: "running",
    })
    expect(fromStatusNotification({ sessionId: "ses_1", status: "idle" })).toEqual({
      type: "session.status",
      sessionId: "ses_1",
      status: "idle",
    })
  })
})
