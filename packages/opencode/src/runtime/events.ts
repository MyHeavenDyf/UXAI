/** Normalized runtime events produced by the Adapter from DSH session events and live frames. */

export type RuntimeEvent =
  | { type: "session.status"; sessionId: string; status: "running" | "idle" }
  | { type: "turn.started"; sessionId: string; seq: number; turn: number }
  | { type: "turn.ended"; sessionId: string; seq: number; turn: number; reason: unknown; time?: number }
  | { type: "step.started"; sessionId: string; seq: number; turn: number; step: number }
  | { type: "step.ended"; sessionId: string; seq: number; turn: number; step: number }
  | { type: "message.committed"; sessionId: string; seq: number; role: string; message: unknown; event?: unknown }
  | {
      type: "tool.called"
      sessionId: string
      seq: number
      callId: string
      name: string
      arguments: string
      /** DSH turn/step the call belongs to — the correlation key for evidence binding (B05). */
      turn?: number
      step?: number
      /** Durable event time; the live projection needs it to keep `created` equal to history (B13). */
      time?: number
    }
  | {
      type: "tool.result"
      sessionId: string
      seq: number
      callId: string
      message: unknown
      meta?: unknown
      turn?: number
      step?: number
      time?: number
    }
  | { type: "session.title"; sessionId: string; seq: number; title: string }
  | { type: "approval.policy"; sessionId: string; seq: number; policy: string }
  | { type: "raw"; sessionId: string; seq: number; eventType: string; data: unknown }
  | { type: "part.delta"; sessionId: string; attemptId: string; revision?: number; index?: number; chunk: unknown }
  | { type: "attempt.start"; sessionId: string; attemptId: string; turn: number; step: number }
  | { type: "attempt.end"; sessionId: string; attemptId: string }

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

// A failed attempt has no committed message. Only expose provider transport
// prefixes, never tool input, reasoning, or content rejected by the provider.
export function transportPrefix(data: Record<string, unknown>) {
  if (!Array.isArray(data.stream)) return ""
  const records = data.stream.map(asRecord)
  const finish = asRecord(records.find((r) => asRecord(r.chunk).type === "finish")?.chunk)
  if (asRecord(asRecord(finish.reason).failure).code !== "TRANSPORT") return ""
  return records
    .flatMap((r) =>
      r.type === "text-chunks" && Array.isArray(r.texts) ? r.texts.filter((t) => typeof t === "string") : [],
    )
    .join("")
}

/** Frame `revision` / `index` when they are real numbers; `undefined` otherwise (D-AT05-1). */
function asFrameNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/**
 * Map one durable DSH session event (`{ type, seq, time, data }`) into a runtime event.
 * Unknown event types are preserved as `raw` so no information is lost (event-mapping.md §3).
 */
export function fromSessionEvent(sessionId: string, event: unknown): RuntimeEvent {
  const record = asRecord(event)
  const seq = typeof record.seq === "number" ? record.seq : -1
  const data = asRecord(record.data)
  switch (record.type) {
    case "turn/start":
      return { type: "turn.started", sessionId, seq, turn: Number(data.turn ?? 0) }
    case "turn/end":
      return {
        type: "turn.ended",
        sessionId,
        seq,
        turn: Number(data.turn ?? 0),
        reason: data.reason ?? null,
        ...(typeof record.time === "number" ? { time: record.time } : {}),
      }
    case "step/start":
      return { type: "step.started", sessionId, seq, turn: Number(data.turn ?? 0), step: Number(data.step ?? 0) }
    case "step/end":
      return { type: "step.ended", sessionId, seq, turn: Number(data.turn ?? 0), step: Number(data.step ?? 0) }
    case "assistant/attempt": {
      const text = transportPrefix(data)
      if (!text) return { type: "raw", sessionId, seq, eventType: record.type, data }
      return {
        type: "message.committed",
        sessionId,
        seq,
        role: "assistant",
        message: { content: [{ type: "text", text }] },
        event: record,
      }
    }
    case "user/message":
    case "assistant/message":
    case "developer/message":
    case "system/message": {
      // `user/message` carries the message as the event data itself; the other
      // message events nest it under `message` next to turn/step metadata.
      const message = asRecord(data.message ?? data)
      return {
        type: "message.committed",
        sessionId,
        seq,
        role: String(message.role ?? record.type),
        message: data.message ?? data,
        // The raw event is kept so consumers can project it with exactly the
        // same code path the history read model uses (stable part ids).
        event: record,
      }
    }
    case "tool/call":
      return {
        type: "tool.called",
        sessionId,
        seq,
        callId: String(data.callId ?? ""),
        name: String(data.name ?? ""),
        arguments: String(data.arguments ?? ""),
        // Kept from the durable event: without turn/step a tool call cannot be
        // tied to the attempt that started it (eleventh review B05).
        ...(typeof data.turn === "number" ? { turn: data.turn } : {}),
        ...(typeof data.step === "number" ? { step: data.step } : {}),
        ...(typeof record.time === "number" ? { time: record.time } : {}),
      }
    case "tool/result": {
      const message = asRecord(data.message)
      return {
        type: "tool.result",
        sessionId,
        seq,
        callId: String(message.toolCallId ?? data.callId ?? ""),
        message: data.message ?? null,
        ...(data.meta === undefined ? {} : { meta: data.meta }),
        ...(typeof data.turn === "number" ? { turn: data.turn } : {}),
        ...(typeof data.step === "number" ? { step: data.step } : {}),
        ...(typeof record.time === "number" ? { time: record.time } : {}),
      }
    }
    case "session/title":
      return { type: "session.title", sessionId, seq, title: String(data.title ?? "") }
    case "approval/policy":
      return { type: "approval.policy", sessionId, seq, policy: String(data.policy ?? "") }
    default:
      return { type: "raw", sessionId, seq, eventType: String(record.type ?? "unknown"), data: record.data ?? null }
  }
}

/**
 * Map one live `agent/assistant-stream` frame (control-plane SSE) into a runtime event.
 * Frames are `{ type: "start" | "chunk" | "end", attemptId, revision, index, chunk? }`.
 */
export function fromAssistantStreamFrame(sessionId: string, frame: unknown): RuntimeEvent | undefined {
  const record = asRecord(frame)
  const attemptId = String(record.attemptId ?? "")
  if (record.type === "start") {
    return {
      type: "attempt.start",
      sessionId,
      attemptId,
      turn: Number(record.turn ?? 0),
      step: Number(record.step ?? 0),
    }
  }
  if (record.type === "end") return { type: "attempt.end", sessionId, attemptId }
  if (record.type === "chunk") {
    return {
      type: "part.delta",
      sessionId,
      attemptId,
      // D-AT05-1: a missing frame revision/index stays missing. Coercing it to 0
      // made every revision-less frame of an attempt look like the same frame,
      // and the bridge then deduplicated (and dropped) distinct text.
      revision: asFrameNumber(record.revision),
      index: asFrameNumber(record.index),
      chunk: record.chunk ?? null,
    }
  }
  return undefined
}

export function fromStatusNotification(params: Record<string, unknown>): RuntimeEvent {
  return {
    type: "session.status",
    sessionId: String(params.sessionId ?? ""),
    status: params.status === "running" ? "running" : "idle",
  }
}
