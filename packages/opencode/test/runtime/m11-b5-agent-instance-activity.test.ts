import { describe, expect, test } from "bun:test"
import { attachRuntimeEventBridge, runtimeSessionActivity } from "../../src/runtime/event-bridge"

/**
 * M11-B-5 / M10-E (E-1): the event bridge exposes the live evidence the
 * instance model uses for waiting states and DSH's own turn/end kind. The
 * tracker must clear on the next turn/runtime detach instead of leaking a
 * stale "error" or an old open tool call into the next status.
 */
describe("M11-B-5 runtime session activity", () => {
  test("open calls, approval ids and DSH turn/end kinds are tracked and cleared", () => {
    const sessionId = `ses_m11_b5_activity_${Date.now().toString(36)}`
    let emit: (event: unknown) => void = () => {}
    const detach = attachRuntimeEventBridge({
      provider: "p",
      model: "m",
      onAnyEvent: (listener: (event: unknown) => void) => {
        emit = listener
        return () => {
          emit = () => {}
        }
      },
    } as never)
    try {
      emit({ type: "turn.started", sessionId, seq: 1, turn: 1 })
      emit({ type: "tool.called", sessionId, seq: 2, callId: "c1", name: "bash", arguments: "{}" })
      emit({
        type: "raw",
        sessionId,
        seq: 3,
        eventType: "approval/asked",
        data: { id: "ap1", toolName: "bash" },
      })
      expect(runtimeSessionActivity(sessionId)).toEqual({
        openToolCalls: [{ callId: "c1", name: "bash" }],
        pendingApprovals: 1,
      })

      emit({
        type: "raw",
        sessionId,
        seq: 4,
        eventType: "approval/decided",
        data: { id: "ap1", outcome: "allowed" },
      })
      emit({ type: "tool.result", sessionId, seq: 5, callId: "c1", message: {} })
      expect(runtimeSessionActivity(sessionId)).toEqual({ openToolCalls: [], pendingApprovals: 0 })

      emit({ type: "turn.ended", sessionId, seq: 6, turn: 1, reason: { kind: "error" }, time: 1234 })
      expect(runtimeSessionActivity(sessionId)?.lastTurnEnd).toEqual({ turn: 1, kind: "error", at: 1234 })

      // A new turn clears the previous terminal kind and stale approvals.
      emit({ type: "raw", sessionId, seq: 7, eventType: "approval/asked", data: { id: "ap2", toolName: "bash" } })
      emit({ type: "turn.started", sessionId, seq: 8, turn: 2 })
      expect(runtimeSessionActivity(sessionId)).toEqual({ openToolCalls: [], pendingApprovals: 0 })

      emit({ type: "turn.ended", sessionId, seq: 9, turn: 2, reason: { kind: "completed" }, time: 2345 })
      expect(runtimeSessionActivity(sessionId)).toEqual({
        openToolCalls: [],
        pendingApprovals: 0,
        lastTurnEnd: { turn: 2, kind: "completed", at: 2345 },
      })
    } finally {
      detach()
    }
    expect(runtimeSessionActivity(sessionId)).toBeUndefined()
  })
})
