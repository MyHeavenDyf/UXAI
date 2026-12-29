import { traceKey, type DesignTraceEvent as Event } from "@opencode-ai/core/design-preview-trace"
import { record } from "@/tracking/facts"
import { DesignAction } from "./design-action"
import { DesignTrace } from "./design-trace"

type Outcome = NonNullable<Event["outcome"]>
type Context = {
  sessionID: string
  messageID: string
  agent: string
  scope?: Event["scope"]
  child: boolean
}
type Call = ReturnType<typeof DesignAction.describe> & { call: string; seq: number; deferred: boolean }
const steps = new Map<string, Step>()
export const get = (assistantID: string) => steps.get(assistantID)
const ms = (value: number) => Math.max(0, Math.round(value))

// Share counters across descendants, but keep attribution local to this prompt (a child session can be reused).
class Totals {
  readonly summary: NonNullable<Event["summary"]> = {
    modelRequests: 0,
    retries: 0,
    maxFirstMs: 0,
    tools: 0,
    reads: 0,
    commands: 0,
    skills: 0,
    injected: 0,
    mcps: 0,
    polls: 0,
    tasks: 0,
    failures: 0,
    maxParallel: 0,
    toolBusyMs: 0,
    slowestMs: 0,
  }
  active = 0
  private since = 0
  private busy = 0

  start(tool: Call["tool"], now: number) {
    const totals = this.summary
    if (tool === "task") totals.tasks++
    else {
      if (tool === "read") totals.reads++
      if (tool === "bash") totals.commands++
      if (tool === "skill") totals.skills++
      if (tool === "mcp") totals.mcps++
      if (this.active++ === 0) this.since = now
      totals.maxParallel = Math.max(totals.maxParallel, this.active)
    }
    return ++totals.tools
  }

  // A task encloses its child's work. Measure the union of non-task intervals across all branches.
  end(call: Call, now: number, durationMs: number, outcome: Outcome) {
    const totals = this.summary
    if (outcome !== "success") totals.failures++
    if (call.tool === "task") return
    if (--this.active === 0) this.busy += now - this.since
    if (!totals.slowestCall || durationMs > totals.slowestMs) {
      totals.slowestCall = call.call
      totals.slowestTool = call.tool
      totals.slowestMs = durationMs
    }
  }

  snapshot(now: number) {
    return { ...this.summary, toolBusyMs: ms(this.busy + (this.active ? now - this.since : 0)) }
  }
}

export class Turn {
  readonly totals: Totals
  readonly links = new Map<string, string>()
  private readonly root: number
  private readonly fields: Partial<Event>

  constructor(
    context: Context,
    private readonly started: number,
    private readonly parent?: Turn,
    readonly now = () => performance.now(),
  ) {
    this.root = parent?.root ?? started
    this.totals = parent?.totals ?? new Totals()
    this.fields = {
      session: parent?.fields.session ?? traceKey(context.sessionID),
      turn: parent?.fields.turn ?? traceKey(context.messageID),
      scope: parent?.fields.scope ?? context.scope ?? "missing",
      agent: DesignTrace.agent(context.agent),
      child: context.child,
      branch: parent ? traceKey(context.sessionID) : undefined,
      parentCall: parent?.links.get(context.messageID),
    }
    parent?.links.delete(context.messageID)
    this.emit({ stage: parent ? "agent.start" : "turn.start" })
  }

  emit(event: Event) {
    DesignTrace.emit({ ...this.fields, elapsedMs: ms(this.now() - this.root), ...event })
  }

  end(outcome: Outcome) {
    const now = this.now()
    this.emit({
      stage: this.parent ? "agent.end" : "turn.end",
      outcome,
      durationMs: ms(now - this.started),
      summary: this.parent ? undefined : this.totals.snapshot(now),
    })
  }
}

// The SDK may execute a tool before its stream event arrives. Join both paths by assistant + call ID.
export class Step {
  private readonly request: string
  private readonly seen = new Map<string, Call>()
  private readonly invalid = new Set<string>()
  private readonly running = new Map<string, { fields: Call; started: number }>()
  private sent?: number
  private first?: number
  private responded = false
  private attempt = 0
  private retryPending = false

  constructor(
    readonly turn: Turn,
    private readonly assistantID: string,
    private readonly step: number,
    private readonly started: number,
  ) {
    this.request = traceKey(assistantID)
    steps.set(assistantID, this)
  }

  private emit(event: Event) {
    this.turn.emit({ step: this.step, request: this.request, ...event })
  }

  bind(id: string, scope?: Event["scope"]) {
    const call = traceKey(id, this.assistantID)
    return (event: Event) => this.emit({ call, seq: this.seen.get(id)?.seq, ...(scope && { scope }), ...event })
  }

  ready() {
    this.emit({ stage: "step.ready", durationMs: ms(this.turn.now() - this.started) })
  }

  dispatch() {
    const totals = this.turn.totals.summary
    if (this.attempt) {
      if (!this.retryPending) this.retry(0)
      this.interrupt()
      this.seen.clear()
      this.invalid.clear()
      totals.retries++
    }
    this.sent = this.turn.now()
    this.first ??= this.sent
    this.responded = this.retryPending = false
    totals.modelRequests++
    this.emit({ stage: "model.dispatch", attempt: ++this.attempt })
  }

  retry(wait: number) {
    if (this.retryPending) return
    this.retryPending = true
    this.emit({ stage: "model.retry", waitMs: ms(wait), attempt: this.attempt + 1 })
  }

  progress(event: { type: string; text?: unknown; invalid?: unknown }) {
    if (this.responded || this.sent === undefined) return
    const response =
      event.type === "tool-input-start" || (event.type === "tool-call" && !event.invalid)
        ? "tool"
        : event.type === "text-delta" && event.text
          ? "text"
          : event.type === "reasoning-delta" && event.text
            ? "reasoning"
            : undefined
    if (!response) return
    this.responded = true
    const waitMs = ms(this.turn.now() - this.sent)
    const totals = this.turn.totals.summary
    totals.maxFirstMs = Math.max(totals.maxFirstMs, waitMs)
    this.emit({ stage: "model.first", attempt: this.attempt, response, waitMs })
  }

  modelEnd(outcome: Outcome) {
    if (this.first === undefined) return
    this.emit({ stage: "model.end", attempt: this.attempt, outcome, durationMs: ms(this.turn.now() - this.first) })
  }

  link(callID: string, messageID: string) {
    this.turn.links.set(messageID, traceKey(callID, this.assistantID))
  }

  reject(callID: string) {
    this.invalid.add(callID)
  }

  start(
    id: string,
    tool: string,
    args: unknown,
    group?: Parameters<typeof DesignAction.describe>[2],
    deferred = false,
  ) {
    if (this.seen.has(id)) return
    const description = DesignAction.describe(tool, args, group)
    const started = this.turn.now()
    const seq = this.turn.totals.start(description.tool, started)
    const fields = {
      ...description,
      call: traceKey(id, this.assistantID),
      seq,
      deferred: deferred || tool === "execute_tool",
    }
    this.seen.set(id, fields)
    this.running.set(id, { fields, started })
    this.emit({ stage: "tool.start", ...fields, parallel: this.turn.totals.active })
  }

  permission(id: string, reason?: "repeat_guard") {
    // The stream can reach the repeat check after the SDK has already settled the call.
    const fields = this.seen.get(id)
    if (!fields) return undefined
    const start = this.turn.now()
    this.emit({ stage: "permission.start", ...fields, reason })
    return (outcome: Outcome) =>
      this.emit({
        stage: "permission.end",
        ...fields,
        reason,
        outcome,
        durationMs: ms(this.turn.now() - start),
      })
  }

  end(id: string, result?: unknown, status?: string, error?: unknown) {
    const call = this.running.get(id)
    if (!call) return
    const value = record(result)
    const metadata = record(value.metadata)
    const exitCode =
      call.fields.tool === "bash" && Number.isSafeInteger(metadata.exit) && Math.abs(Number(metadata.exit)) <= 65535
        ? Number(metadata.exit)
        : undefined
    const outcome =
      status === "denied" || status === "cancelled" || status === "interrupted" || status === "timeout"
        ? status
        : metadata.aborted === true
          ? "cancelled"
          : metadata.timedOut === true || (call.fields.tool === "bash" && metadata.exit === null)
            ? "timeout"
            : status === "failure" || this.invalid.has(id) || exitCode || metadata.mcpIsError || value.isError
              ? "failure"
              : "success"
    this.running.delete(id)
    const now = this.turn.now()
    const durationMs = ms(now - call.started)
    this.turn.totals.end(call.fields, now, durationMs, outcome)
    this.emit({
      stage: "tool.end",
      ...call.fields,
      outcome,
      durationMs,
      exitCode,
      outputBytes: typeof value.output === "string" ? Buffer.byteLength(value.output) : undefined,
      truncated: metadata.truncated === true || undefined,
      ...(this.invalid.has(id)
        ? { reason: "invalid_request" }
        : call.fields.tool !== "read"
          ? {}
          : DesignAction.readFailure(outcome, error)),
    })
  }

  private interrupt() {
    for (const id of this.running.keys()) this.end(id, undefined, "interrupted")
  }

  close() {
    steps.delete(this.assistantID)
    this.interrupt()
  }
}

export * as DesignTimeline from "./design-timeline"
