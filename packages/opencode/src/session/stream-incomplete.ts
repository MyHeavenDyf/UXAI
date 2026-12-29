import * as Log from "@opencode-ai/core/util/log"

export type ToolState = "none" | "input" | "called" | "executed" | "error"

const MAX_TRACKED_TOOL_CALLS = 16

export type ToolCallProgress = {
  toolName?: string
  providerExecuted?: boolean
  inputStartedAt?: number
  inputEndedAt?: number
  inputDeltaCount: number
  inputBytes: number
  callReceivedAt?: number
  executionStartedAt?: number
  executionFinishedAt?: number
  childSessionID?: string
}

export type Progress = {
  firstContent: boolean
  /** A step completed, but the overall stream may not have finished yet. */
  finishStep: boolean
  /** The final stream finish event was observed. */
  finish: boolean
  /** Either finish-step or final finish was observed. */
  finishEvent: boolean
  toolState: ToolState
  /** Any committed fragment/step makes replaying the original request unsafe. */
  committed: boolean
  /** Auto's existing failover gate treats reasoning/tool input/finish-step as progress. */
  progressed: boolean
  firstEventAt?: number
  lastEventAt?: number
  lastEventType?: string
  textChars: number
  reasoningChars: number
  finishReason?: string
  toolCalls: Map<string, ToolCallProgress>
  toolCallTotal: number
}

export type ToolObservation = {
  executionStartedAt?: number
  executionFinishedAt?: number
  childSessionID?: string
}

export function progress(): Progress {
  return {
    firstContent: false,
    finishStep: false,
    finish: false,
    finishEvent: false,
    toolState: "none",
    committed: false,
    progressed: false,
    textChars: 0,
    reasoningChars: 0,
    toolCalls: new Map(),
    toolCallTotal: 0,
  }
}

const TOOL_RANK: Record<ToolState, number> = {
  none: 0,
  input: 1,
  called: 2,
  executed: 3,
  error: 3,
}

function advance(current: ToolState, next: ToolState) {
  return TOOL_RANK[next] >= TOOL_RANK[current] ? next : current
}

type EventLike = {
  type?: unknown
  text?: unknown
  delta?: unknown
  inputTextDelta?: unknown
  id?: unknown
  toolCallId?: unknown
  toolName?: unknown
  providerExecuted?: unknown
  finishReason?: unknown
}

function eventCallID(event: EventLike) {
  if (typeof event.id === "string" && event.id.length > 0) return event.id
  if (typeof event.toolCallId === "string" && event.toolCallId.length > 0) return event.toolCallId
  return "unknown"
}

function toolCall(target: Progress, id: unknown) {
  const key = typeof id === "string" && id.length > 0 ? id : "unknown"
  const existing = target.toolCalls.get(key)
  if (existing) return existing
  const next: ToolCallProgress = { inputDeltaCount: 0, inputBytes: 0 }
  target.toolCallTotal += 1
  target.toolCalls.set(key, next)
  if (target.toolCalls.size > MAX_TRACKED_TOOL_CALLS) {
    const oldest = target.toolCalls.keys().next().value
    if (oldest !== undefined) target.toolCalls.delete(oldest)
  }
  return next
}

/** Tracks only the low-cardinality state needed for recovery and logging. */
export function observe(target: Progress, event: EventLike) {
  const now = Date.now()
  target.firstEventAt ??= now
  target.lastEventAt = now
  target.lastEventType = typeof event.type === "string" ? event.type : "unknown"
  switch (event.type) {
    case "text-delta":
      if (typeof event.text === "string" && event.text.length > 0) {
        target.firstContent = true
        target.textChars += event.text.length
        target.committed = true
        target.progressed = true
      }
      return
    case "reasoning-delta":
      if (typeof event.text === "string" && event.text.length > 0) {
        target.firstContent = true
        target.reasoningChars += event.text.length
        target.progressed = true
      }
      return
    case "tool-input-start": {
      target.firstContent = true
      target.toolState = advance(target.toolState, "input")
      target.progressed = true
      const call = toolCall(target, eventCallID(event))
      if (typeof event.toolName === "string") call.toolName = event.toolName
      call.inputStartedAt ??= now
      if (event.providerExecuted === true) {
        call.providerExecuted = true
        target.committed = true
      }
      return
    }
    case "tool-input-delta": {
      const delta =
        typeof event.delta === "string"
          ? event.delta
          : typeof event.inputTextDelta === "string"
            ? event.inputTextDelta
            : undefined
      if (delta !== undefined && delta.length > 0) {
        target.firstContent = true
        target.toolState = advance(target.toolState, "input")
        target.progressed = true
        const call = toolCall(target, eventCallID(event))
        call.inputDeltaCount += 1
        call.inputBytes += Buffer.byteLength(delta, "utf8")
        call.inputStartedAt ??= now
        if (event.providerExecuted === true) {
          call.providerExecuted = true
          target.committed = true
        }
      }
      return
    }
    case "tool-input-end": {
      const call = toolCall(target, eventCallID(event))
      call.inputEndedAt ??= now
      if (event.providerExecuted === true) {
        call.providerExecuted = true
        target.committed = true
        target.progressed = true
      }
      return
    }
    case "tool-call": {
      target.firstContent = true
      target.toolState = advance(target.toolState, "called")
      target.committed = true
      target.progressed = true
      const call = toolCall(target, eventCallID(event))
      if (typeof event.toolName === "string") call.toolName = event.toolName
      if (event.providerExecuted === true) call.providerExecuted = true
      call.callReceivedAt ??= now
      return
    }
    case "tool-result":
    case "tool-error": {
      target.firstContent = true
      target.toolState = advance(target.toolState, event.type === "tool-result" ? "executed" : "error")
      target.committed = true
      target.progressed = true
      const call = toolCall(target, eventCallID(event))
      if (event.providerExecuted === true) call.providerExecuted = true
      call.executionFinishedAt = now
      return
    }
    case "finish-step":
      target.finishStep = true
      target.finishEvent = true
      target.progressed = true
      if (typeof event.finishReason === "string") target.finishReason = event.finishReason
      return
    case "finish":
      target.finish = true
      target.finishEvent = true
      target.committed = true
      target.progressed = true
      if (typeof event.finishReason === "string") target.finishReason = event.finishReason
      return
  }
}

export function observeTool(target: Progress, callID: string, update: ToolObservation) {
  const call = toolCall(target, callID)
  if (update.executionStartedAt !== undefined) {
    call.executionStartedAt ??= update.executionStartedAt
    target.committed = true
    target.progressed = true
  }
  if (update.executionFinishedAt !== undefined) {
    call.executionFinishedAt = update.executionFinishedAt
    target.committed = true
    target.progressed = true
  }
  if (update.childSessionID !== undefined) {
    call.childSessionID = update.childSessionID
    target.committed = true
    target.progressed = true
  }
}

export function summary(target: Progress) {
  return {
    progressed: target.progressed,
    firstEventAt: target.firstEventAt ?? null,
    lastEventAt: target.lastEventAt ?? null,
    lastEventType: target.lastEventType ?? null,
    textChars: target.textChars,
    reasoningChars: target.reasoningChars,
    finishReason: target.finishReason ?? null,
    toolCallTotal: target.toolCallTotal,
    toolCalls: Array.from(target.toolCalls, ([callID, call]) => ({
      callID,
      toolName: call.toolName ?? null,
      providerExecuted: call.providerExecuted === true,
      inputStartedAt: call.inputStartedAt ?? null,
      inputEndedAt: call.inputEndedAt ?? null,
      inputDeltaCount: call.inputDeltaCount,
      inputBytes: call.inputBytes,
      callReceivedAt: call.callReceivedAt ?? null,
      executionStartedAt: call.executionStartedAt ?? null,
      executionFinishedAt: call.executionFinishedAt ?? null,
      childSessionID: call.childSessionID ?? null,
    })),
  }
}

export function errorType(error: unknown) {
  if (typeof error !== "object" || error === null) return "unknown"
  const name = "name" in error && typeof error.name === "string" ? error.name : ""
  return /^[A-Za-z0-9_.:-]{1,80}$/.test(name) ? name : "unknown"
}

export type Observation = {
  sessionID: string
  messageID: string
  requestID: string
  providerID: string
  modelID: string
  parentSessionID?: string
  agent?: string
  firstContent: boolean
  finishStep: boolean
  finish: boolean
  finishEvent: boolean
  toolState: ToolState
  committed: boolean
  exceptionType: string
  attempt?: number
} & ReturnType<typeof summary>

export type Outcome = {
  retrying: boolean
  recoveryResult: string
  retryable?: boolean
  maxExtraRetries?: number
  aborted?: boolean
  blockedReason?: string
  firstErrorCode?: string
  failureCategory?: string
  gatewayRequestID?: string
}

function payload(observation: Observation, outcome: Outcome) {
  return {
    sessionID: observation.sessionID,
    messageID: observation.messageID,
    requestID: observation.requestID,
    providerID: observation.providerID,
    modelID: observation.modelID,
    parentSessionID: observation.parentSessionID ?? null,
    agent: observation.agent ?? null,
    attempt: observation.attempt ?? null,
    firstContent: observation.firstContent,
    finishStep: observation.finishStep,
    finish: observation.finish,
    finishEvent: observation.finishEvent,
    toolState: observation.toolState,
    committed: observation.committed,
    progressed: observation.progressed,
    exceptionType: observation.exceptionType,
    firstEventAt: observation.firstEventAt,
    lastEventAt: observation.lastEventAt,
    lastEventType: observation.lastEventType,
    textChars: observation.textChars,
    reasoningChars: observation.reasoningChars,
    finishReason: observation.finishReason,
    toolCallTotal: observation.toolCallTotal,
    toolCalls: observation.toolCalls,
    retrying: outcome.retrying,
    recoveryResult: outcome.recoveryResult,
    retryable: outcome.retryable ?? null,
    maxExtraRetries: outcome.maxExtraRetries ?? null,
    aborted: outcome.aborted ?? null,
    blockedReason: outcome.blockedReason ?? null,
    firstErrorCode: outcome.firstErrorCode ?? null,
    failureCategory: outcome.failureCategory ?? null,
    gatewayRequestID: outcome.gatewayRequestID ?? null,
  }
}

export function log(logger: Log.Logger, observation: Observation, outcome: Outcome) {
  logger.error("[OCTO-DIAG][STREAM-INCOMPLETE]", {
    errorCode: "STREAM_INCOMPLETE",
    ...payload(observation, outcome),
  })
}

export function logSummary(logger: Log.Logger, observation: Observation, outcome: Outcome) {
  logger.error("[OCTO-DIAG][STREAM-SUMMARY]", {
    errorCode: "STREAM_SUMMARY",
    ...payload(observation, outcome),
  })
}

export * as StreamIncomplete from "./stream-incomplete"
