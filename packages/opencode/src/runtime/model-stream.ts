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
  | { type: "usage"; usage: { inputTokens: number; outputTokens: number; totalTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number } }
  | { type: "finish"; reason: { kind: "stop" | "tool-calls" | "max-tokens" | "aborted" | "error"; failure?: { message: string; code: string } } }

type Part = { type: string } & Record<string, unknown>

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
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
  private nextIndex = 0
  private readonly blocks = new Map<string, { index: number; kind: "text" | "reasoning" | "tool-call"; buffer: string; name?: string }>()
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
        if (delta) out.push({ type: "tool-call-delta", index: block.index, id, name: block.name, argumentsDelta: delta })
        return out
      }
      case "tool-input-end":
        close(String(value.id ?? ""))
        return out
      case "tool-call": {
        // Providers that emit a complete tool call without input streaming.
        const id = String(value.toolCallId ?? value.id ?? "")
        const name = String(value.toolName ?? "")
        const args = typeof value.input === "string" ? value.input : JSON.stringify(value.input ?? {})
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
        out.push({ type: "finish", reason: toFinishReason(value.finishReason, this.hasToolCall) })
        this.terminated = true
        return out
      }
      case "error": {
        const error = value.error
        const message = error instanceof Error ? error.message : String(error)
        out.push({ type: "finish", reason: { kind: "error", failure: { message, code: "MODEL_ERROR" } } })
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
  finish(reason: unknown = "stop"): DshStreamChunk[] {
    const out: DshStreamChunk[] = []
    for (const id of [...this.blocks.keys()]) {
      const block = this.blocks.get(id)!
      this.blocks.delete(id)
      out.push({
        type: "block-end",
        index: block.index,
        block:
          block.kind === "tool-call"
            ? { type: "tool-call", id, name: block.name ?? "", arguments: block.buffer }
            : { type: block.kind, text: block.buffer },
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
