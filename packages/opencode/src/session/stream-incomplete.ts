import * as Log from "@opencode-ai/core/util/log"

export type ToolState = "none" | "input" | "called" | "executed" | "error"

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
}

export function progress(): Progress {
  return {
    firstContent: false,
    finishStep: false,
    finish: false,
    finishEvent: false,
    toolState: "none",
    committed: false,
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

/** Tracks only the low-cardinality state needed for recovery and logging. */
export function observe(target: Progress, event: { type?: unknown; text?: unknown; delta?: unknown }) {
  switch (event.type) {
    case "text-delta":
    case "reasoning-delta":
      if (typeof event.text === "string" && event.text.length > 0) {
        target.firstContent = true
        target.committed = true
      }
      return
    case "tool-input-start":
      target.firstContent = true
      target.toolState = advance(target.toolState, "input")
      target.committed = true
      return
    case "tool-input-delta":
      if (typeof event.delta === "string" && event.delta.length > 0) {
        target.firstContent = true
        target.toolState = advance(target.toolState, "input")
        target.committed = true
      }
      return
    case "tool-call":
      target.firstContent = true
      target.toolState = advance(target.toolState, "called")
      target.committed = true
      return
    case "tool-result":
      target.firstContent = true
      target.toolState = advance(target.toolState, "executed")
      target.committed = true
      return
    case "tool-error":
      target.firstContent = true
      target.toolState = advance(target.toolState, "error")
      target.committed = true
      return
    case "finish-step":
      target.finishStep = true
      target.finishEvent = true
      target.committed = true
      return
    case "finish":
      target.finish = true
      target.finishEvent = true
      target.committed = true
      return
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
  firstContent: boolean
  finishStep: boolean
  finish: boolean
  finishEvent: boolean
  toolState: ToolState
  committed: boolean
  exceptionType: string
}

export type Outcome = {
  retrying: boolean
  recoveryResult: string
}

export function log(logger: Log.Logger, observation: Observation, outcome: Outcome) {
  logger.error("[OCTO-DIAG][STREAM-INCOMPLETE]", {
    errorCode: "STREAM_INCOMPLETE",
    sessionID: observation.sessionID,
    messageID: observation.messageID,
    requestID: observation.requestID,
    providerID: observation.providerID,
    modelID: observation.modelID,
    firstContent: observation.firstContent,
    finishStep: observation.finishStep,
    finish: observation.finish,
    finishEvent: observation.finishEvent,
    toolState: observation.toolState,
    committed: observation.committed,
    exceptionType: observation.exceptionType,
    retrying: outcome.retrying,
    recoveryResult: outcome.recoveryResult,
  })
}

export * as StreamIncomplete from "./stream-incomplete"
