import { toolFailed } from "./tool-outcome"
import { asRecord, blocksToText } from "./read-model"

export type TraceStep = {
  turn: number
  step: number
  startSeq?: number
  endSeq?: number
  assistantSeqs: number[]
  attempts: Array<{ seq: number; usage?: unknown }>
  toolCallIds: string[]
  usage?: unknown
}

export type TraceTurn = {
  turn: number
  startSeq?: number
  endSeq?: number
  reason?: unknown
  steps: TraceStep[]
}

export type TraceToolCall = {
  callId: string
  name: string
  arguments: string
  callSeq?: number
  resultSeq?: number
  output?: string
  isError?: boolean
  error?: unknown
  turn?: number
  step?: number
}

export type TraceView = {
  turns: TraceTurn[]
  toolCalls: TraceToolCall[]
}

const numeric = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined)

function ensureTurn(turns: Map<number, TraceTurn>, turn: number) {
  const existing = turns.get(turn)
  if (existing) return existing
  const created: TraceTurn = { turn, steps: [] }
  turns.set(turn, created)
  return created
}

function ensureStep(turn: TraceTurn, step: number) {
  const existing = turn.steps.find((item) => item.step === step)
  if (existing) return existing
  const created: TraceStep = { turn: turn.turn, step, assistantSeqs: [], attempts: [], toolCallIds: [] }
  turn.steps.push(created)
  return created
}

/**
 * M11-C-2 Inspector view of one durable DSH event page.
 *
 * Turns and steps come only from the real `turn/*` and `step/*` events. A
 * tool result whose call is outside the page stays visible with an empty name
 * and no call sequence: the page never invents a call head it did not see.
 */
export function buildTraceView(events: readonly unknown[]): TraceView {
  const turns = new Map<number, TraceTurn>()
  const toolCalls = new Map<string, TraceToolCall>()
  let currentTurn: number | undefined
  let currentStep: { turn: number; step: number } | undefined

  for (const raw of events) {
    const event = asRecord(raw)
    const type = typeof event.type === "string" ? event.type : ""
    const seq = numeric(event.seq)
    const data = asRecord(event.data)
    const turn = numeric(data.turn)
    const step = numeric(data.step)

    if (type === "turn/start" && turn !== undefined) {
      const view = ensureTurn(turns, turn)
      if (seq !== undefined) view.startSeq = seq
      currentTurn = turn
      currentStep = undefined
      continue
    }
    if (type === "step/start" && turn !== undefined && step !== undefined) {
      const view = ensureStep(ensureTurn(turns, turn), step)
      if (seq !== undefined) view.startSeq = seq
      currentTurn = turn
      currentStep = { turn, step }
      continue
    }
    if (type === "turn/end" && turn !== undefined) {
      const view = ensureTurn(turns, turn)
      if (seq !== undefined) view.endSeq = seq
      view.reason = data.reason
      if (currentTurn === turn) currentTurn = undefined
      currentStep = undefined
      continue
    }
    if (type === "step/end" && turn !== undefined && step !== undefined) {
      const view = ensureStep(ensureTurn(turns, turn), step)
      if (seq !== undefined) view.endSeq = seq
      if (currentStep?.turn === turn && currentStep.step === step) currentStep = undefined
      continue
    }
    if (type === "assistant/message" && turn !== undefined && step !== undefined) {
      const view = ensureStep(ensureTurn(turns, turn), step)
      if (seq !== undefined) {
        view.assistantSeqs.push(seq)
        view.attempts.push({ seq, ...(data.usage === undefined ? {} : { usage: data.usage }) })
      }
      view.usage = data.usage
      currentTurn = turn
      currentStep = { turn, step }
      continue
    }
    if (type === "tool/call") {
      const callId = typeof data.callId === "string" ? data.callId : undefined
      if (!callId) continue
      const resolvedTurn = turn ?? currentTurn
      const resolvedStep = step ?? currentStep?.step
      const call: TraceToolCall = {
        callId,
        name: typeof data.name === "string" ? data.name : "",
        arguments: typeof data.arguments === "string" ? data.arguments : "",
        ...(seq === undefined ? {} : { callSeq: seq }),
        ...(resolvedTurn === undefined ? {} : { turn: resolvedTurn }),
        ...(resolvedStep === undefined ? {} : { step: resolvedStep }),
      }
      if (call.turn !== undefined && call.step !== undefined) {
        ensureStep(ensureTurn(turns, call.turn), call.step).toolCallIds.push(callId)
      }
      toolCalls.set(callId, call)
      continue
    }
    if (type === "tool/result") {
      const message = asRecord(data.message)
      const callId = typeof message.toolCallId === "string" ? message.toolCallId : undefined
      if (!callId) continue
      const call = toolCalls.get(callId) ?? { callId, name: "", arguments: "" }
      if (seq !== undefined) call.resultSeq = seq
      call.output = blocksToText(message.content)
      call.isError = toolFailed(call.name, data, message)
      if (data.error !== undefined) call.error = data.error
      toolCalls.set(callId, call)
    }
  }

  for (const turn of turns.values()) turn.steps.sort((left, right) => left.step - right.step)
  return {
    turns: [...turns.values()].sort((left, right) => left.turn - right.turn),
    toolCalls: [...toolCalls.values()],
  }
}
