/**
 * Map AI SDK v6 `streamText().fullStream` parts into DeepSeek Harness `StreamChunk`s.
 *
 * The Harness adapter contract (`packages/llm/llm/src/types.ts:496-508`) is:
 * `block-start` / `text-delta` / `reasoning-delta` / `tool-call-delta` / `block-end` /
 * `usage` / `finish`. AI SDK v6 emits `text-start|text-delta|text-end`,
 * `reasoning-start|reasoning-delta|reasoning-end`,
 * `tool-input-start|tool-input-delta|tool-input-end`, `tool-call`, `finish`, `error`.
 *
 * Block indexes are allocated in arrival order and are stable per block id, so a
 * block that starts, streams and ends keeps one index.
 */

export type DshStreamChunk =
  | { type: "block-start"; index: number; blockType: "text" | "reasoning" | "tool-call" }
  | { type: "text-delta"; index: number; text: string }
  | { type: "reasoning-delta"; index: number; text: string }
  | { type: "tool-call-delta"; index: number; id: string; name?: string; argumentsDelta: string }
  | { type: "block-end"; index: number; block: unknown }
  | {
      type: "usage"
      usage: {
        inputTokens: number
        outputTokens: number
        totalTokens?: number
        cacheReadTokens?: number
        cacheWriteTokens?: number
        reasoningTokens?: number
      }
    }
  | {
      type: "finish"
      reason: {
        kind: "stop" | "tool-calls" | "max-tokens" | "aborted" | "error"
        failure?: { message: string; code: string; status?: number }
      }
    }

type Part = { type: string } & Record<string, unknown>

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

/**
 * Context-overflow wording used by OpenAI-compatible providers.
 *
 * Mirrors DSH's own `isContextWindowExceededError`
 * (`dsh-llm/src/error.ts`): this module must not import DSH packages (boundary
 * charter), and the host is the only place that sees the provider's raw
 * wording. Keep the two in sync when DSH changes its classifier.
 */
const STRUCTURED_CONTEXT_OVERFLOW =
  /(?:^|[^a-z0-9])context[\s_-](?:length|window)[\s_-](?:exceed(?:ed|s)?|overflow(?:ed)?|limit[\s_-]exceeded)(?:$|[^a-z0-9])/i
const MAXIMUM_CONTEXT = /\b(?:maximum|max)(?:\s+(?:allowed|supported))?\s+context\s+(?:length|window)\b/i
const TOO_LARGE_FOR_CONTEXT =
  /\b(?:request|prompt|input|messages?)\s+(?:is\s+|are\s+)?too\s+(?:large|long)\s+for\s+(?:(?:this|the)\s+)?(?:model(?:'s)?\s+)?context(?:\s+window)?\b/i
const TOO_LONG_FOR_MODEL = /\b(?:input|prompt|request)\s+(?:is\s+)?too\s+(?:long|large)\s+for\s+(?:this|the)\s+model\b/i
const EXCEEDS_MODEL_CONTEXT =
  /\b(?:input|prompt|request|messages?)\b.{0,40}\b(?:exceed(?:s|ed)?|overflows?|is\s+larger\s+than)\b.{0,40}\b(?:the\s+)?(?:model(?:'s)?\s+)?context(?:\s+(?:length|window))?\b/i

/** Whether one provider detail string identifies a request exceeding the model context window. */
export function isContextWindowExceeded(detail: string): boolean {
  return (
    STRUCTURED_CONTEXT_OVERFLOW.test(detail) ||
    MAXIMUM_CONTEXT.test(detail) ||
    TOO_LARGE_FOR_CONTEXT.test(detail) ||
    TOO_LONG_FOR_MODEL.test(detail) ||
    EXCEEDS_MODEL_CONTEXT.test(detail)
  )
}

/** Every text a provider error carries, so thrown and in-band deliveries share one classifier. */
function failureDetail(data: Record<string, unknown>, message: string): string {
  const parts = [message, typeof data.code === "string" ? data.code : "", typeof data.type === "string" ? data.type : ""]
  const body = data.responseBody
  if (typeof body === "string") parts.push(body.slice(0, 4_000))
  const cause = (data as { cause?: unknown }).cause
  if (cause instanceof Error) parts.push(cause.message)
  else if (typeof cause === "string") parts.push(cause)
  return parts.join(" ")
}

// HTTP failures carry statusCode. Embedded SSE errors can be plain objects.
export function modelFailure(error: unknown) {
  const data = asRecord(error)
  const message = typeof data.message === "string" ? data.message : String(error)
  const raw = Number(data.statusCode ?? data.status ?? data.code)
  const status = Number.isInteger(raw) && raw >= 400 && raw <= 599 ? raw : undefined
  if (data.code === "insufficient_quota") return { message, code: "INSUFFICIENT_QUOTA", status }
  if (status === 401 || status === 403) return { message, code: "AUTH", status }
  if (status === 429 || (!status && /^(rate_limit_exceeded|rpm_limit)$/i.test(String(data.code))))
    return { message, code: "RATE_LIMIT", status: 429 }
  if (status && status >= 500) return { message, code: "SERVER", status }
  // A rejected oversized request is recoverable: DSH's `compaction-basic`
  // compacts and retries once on `CONTEXT_WINDOW_EXCEEDED`, while a generic
  // `MODEL_ERROR` ends the turn and disarms an active goal.
  if (isContextWindowExceeded(failureDetail(data, message))) return { message, code: "CONTEXT_WINDOW_EXCEEDED", status }
  if (
    message === "Response stream ended without a finish reason." ||
    (data.statusCode === 200 && message === "Failed to process successful response")
  )
    return { message, code: "TRANSPORT" }
  return { message, code: "MODEL_ERROR", ...(status ? { status } : {}) }
}

// Reject malformed calls before DSH can commit a tool step and reset its
// retry budget. The tool itself still checks its full schema and permissions.
function invalidInput(raw: string, schema?: Record<string, unknown>) {
  let input: unknown
  try {
    input = JSON.parse(raw)
  } catch {
    return "expected one JSON object"
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) return "expected one JSON object"
  const required = schema?.required
  if (Array.isArray(required) && required.some((key) => typeof key === "string" && !Object.hasOwn(input, key)))
    return "missing required argument"
  const properties = asRecord(schema?.properties)
  for (const [key, value] of Object.entries(input)) {
    const type = asRecord(properties[key]).type
    if (typeof type !== "string") continue
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value
    if (type === "integer" ? !Number.isInteger(value) : type !== actual) return "wrong argument type"
  }
}

/** Map an AI SDK finish reason to the Harness finish reason. */
export function toFinishReason(reason: unknown, hasToolCall: boolean) {
  const value = String(reason ?? "stop")
  if (value === "tool-calls" || (hasToolCall && value === "stop")) return { kind: "tool-calls" as const }
  if (value === "length" || value === "max-tokens") return { kind: "max-tokens" as const }
  if (value === "content-filter" || value === "error") {
    return { kind: "error" as const, failure: { message: `model finished with ${value}`, code: "MODEL_FINISH" } }
  }
  return { kind: "stop" as const }
}

/**
 * Incremental mapper: feed AI SDK parts in order, receive Harness chunks in order.
 * One instance per model call.
 */
export class StreamChunkMapper {
  constructor(private readonly tools: readonly { name: string; parameters?: Record<string, unknown> }[] = []) {}
  private invalid?: string
  private nextIndex = 0
  private readonly blocks = new Map<
    string,
    { index: number; kind: "text" | "reasoning" | "tool-call"; buffer: string; name?: string }
  >()
  private hasToolCall = false
  private terminated = false
  /**
   * Tool calls whose block was already closed. The AI SDK emits both the
   * streamed input (`tool-input-*`) and a complete `tool-call` part for the same
   * call; without this guard the complete part would open a **second** block and
   * the runtime would execute the same tool twice (duplicate `tool/call`).
   */
  private readonly completed = new Set<string>()

  push(part: unknown): DshStreamChunk[] {
    // The compatible provider emits an error followed by finish on truncated
    // SSE. Keep the first failure and never dispatch trailing tool calls.
    if (this.terminated) return []
    const value = asRecord(part) as Part
    const type = String(value.type ?? "")
    const out: DshStreamChunk[] = []

    const open = (id: string, kind: "text" | "reasoning" | "tool-call", name?: string) => {
      const existing = this.blocks.get(id)
      if (existing) return existing
      const index = this.nextIndex++
      const block = { index, kind, buffer: "", ...(name === undefined ? {} : { name }) }
      this.blocks.set(id, block)
      out.push({ type: "block-start", index, blockType: kind })
      return block
    }

    const close = (id: string) => {
      const block = this.blocks.get(id)
      if (!block) return
      this.blocks.delete(id)
      if (block.kind === "tool-call") {
        this.completed.add(id)
        this.invalid ??= invalidInput(block.buffer, this.tools.find((tool) => tool.name === block.name)?.parameters)
        if (this.invalid) return
        out.push({
          type: "block-end",
          index: block.index,
          block: { type: "tool-call", id, name: block.name ?? "", arguments: block.buffer },
        })
        return
      }
      out.push({ type: "block-end", index: block.index, block: { type: block.kind, text: block.buffer } })
    }

    switch (type) {
      case "text-start":
        open(String(value.id ?? `text-${this.nextIndex}`), "text")
        return out
      case "text-delta": {
        const block = open(String(value.id ?? "text"), "text")
        const text = String(value.text ?? "")
        block.buffer += text
        if (text) out.push({ type: "text-delta", index: block.index, text })
        return out
      }
      case "text-end":
        close(String(value.id ?? "text"))
        return out
      case "reasoning-start":
        open(String(value.id ?? `reasoning-${this.nextIndex}`), "reasoning")
        return out
      case "reasoning-delta": {
        const block = open(String(value.id ?? "reasoning"), "reasoning")
        const text = String(value.text ?? "")
        block.buffer += text
        if (text) out.push({ type: "reasoning-delta", index: block.index, text })
        return out
      }
      case "reasoning-end":
        close(String(value.id ?? "reasoning"))
        return out
      case "tool-input-start": {
        const id = String(value.id ?? "")
        this.hasToolCall = true
        open(id, "tool-call", String(value.toolName ?? ""))
        return out
      }
      case "tool-input-delta": {
        const id = String(value.id ?? "")
        const block = open(id, "tool-call")
        const delta = String(value.delta ?? "")
        block.buffer += delta
        if (delta)
          out.push({ type: "tool-call-delta", index: block.index, id, name: block.name, argumentsDelta: delta })
        return out
      }
      case "tool-input-end":
        close(String(value.id ?? ""))
        return out
      case "tool-call": {
        // Providers that emit a complete tool call without input streaming.
        const id = String(value.toolCallId ?? value.id ?? "")
        const name = String(value.toolName ?? "")
        const args = typeof value.input === "string" ? value.input : JSON.stringify(value.input ?? null)
        this.hasToolCall = true
        // The streamed input already produced and closed this call's block.
        if (this.completed.has(id)) return out
        const block = open(id, "tool-call", name)
        if (block.buffer.length === 0) {
          block.buffer = args
          out.push({ type: "tool-call-delta", index: block.index, id, name, argumentsDelta: args })
        }
        close(id)
        return out
      }
      case "finish": {
        const usage = asRecord(value.totalUsage ?? value.usage)
        if (Object.keys(usage).length > 0) out.push({ type: "usage", usage: normalizeUsage(usage) })
        const reason = toFinishReason(value.finishReason, this.hasToolCall)
        const problem =
          this.invalid ??
          ([...this.blocks.values()].some((b) => b.kind === "tool-call") ? "incomplete tool input" : undefined)
        out.push({
          type: "finish",
          reason:
            problem && reason.kind !== "error"
              ? {
                  kind: "error",
                  failure: { code: "INVALID_TOOL_ARGUMENTS", message: "Invalid tool arguments: " + problem },
                }
              : reason,
        })
        this.terminated = true
        return out
      }
      case "error": {
        out.push({ type: "finish", reason: { kind: "error", failure: modelFailure(value.error) } })
        this.terminated = true
        return out
      }
      default:
        return out
    }
  }

  /**
   * Close any block the provider left open and emit the terminal finish chunk.
   * A stream that already produced a terminal chunk (finish or error) keeps it:
   * DSH expects exactly one terminal finish per model call.
   */
  finish(reason: unknown = "error"): DshStreamChunk[] {
    const out: DshStreamChunk[] = []
    for (const id of [...this.blocks.keys()]) {
      const block = this.blocks.get(id)!
      this.blocks.delete(id)
      if (block.kind === "tool-call") continue
      out.push({
        type: "block-end",
        index: block.index,
        block: { type: block.kind, text: block.buffer },
      })
    }
    if (this.terminated) return out
    out.push({ type: "finish", reason: toFinishReason(reason, this.hasToolCall) })
    this.terminated = true
    return out
  }
}

export function normalizeUsage(usage: Record<string, unknown>) {
  const input = Number(usage.inputTokens ?? usage.promptTokens ?? 0)
  const output = Number(usage.outputTokens ?? usage.completionTokens ?? 0)
  const total = usage.totalTokens === undefined ? input + output : Number(usage.totalTokens)
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: total,
    ...(usage.cachedInputTokens === undefined ? {} : { cacheReadTokens: Number(usage.cachedInputTokens) }),
    ...(usage.reasoningTokens === undefined ? {} : { reasoningTokens: Number(usage.reasoningTokens) }),
  }
}
