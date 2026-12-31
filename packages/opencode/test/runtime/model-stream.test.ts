import { describe, expect, test } from "bun:test"
import {
  StreamChunkMapper,
  isContextWindowExceeded,
  modelFailure,
  normalizeUsage,
  toFinishReason,
} from "../../src/runtime/model-stream"

describe("AI SDK → DSH stream chunk mapping", () => {
  test("maps a text block with stable index", () => {
    const mapper = new StreamChunkMapper()
    const chunks = [
      ...mapper.push({ type: "text-start", id: "t1" }),
      ...mapper.push({ type: "text-delta", id: "t1", text: "he" }),
      ...mapper.push({ type: "text-delta", id: "t1", text: "llo" }),
      ...mapper.push({ type: "text-end", id: "t1" }),
    ]
    expect(chunks).toEqual([
      { type: "block-start", index: 0, blockType: "text" },
      { type: "text-delta", index: 0, text: "he" },
      { type: "text-delta", index: 0, text: "llo" },
      { type: "block-end", index: 0, block: { type: "text", text: "hello" } },
    ])
  })

  test("maps reasoning blocks separately from text", () => {
    const mapper = new StreamChunkMapper()
    const chunks = [
      ...mapper.push({ type: "reasoning-start", id: "r1" }),
      ...mapper.push({ type: "reasoning-delta", id: "r1", text: "think" }),
      ...mapper.push({ type: "reasoning-end", id: "r1" }),
      ...mapper.push({ type: "text-start", id: "t1" }),
      ...mapper.push({ type: "text-delta", id: "t1", text: "ok" }),
      ...mapper.push({ type: "text-end", id: "t1" }),
    ]
    expect(chunks.map((chunk) => chunk.type)).toEqual([
      "block-start",
      "reasoning-delta",
      "block-end",
      "block-start",
      "text-delta",
      "block-end",
    ])
    expect(chunks[0]).toMatchObject({ blockType: "reasoning", index: 0 })
    expect(chunks[3]).toMatchObject({ blockType: "text", index: 1 })
  })

  test("maps streamed tool input into a tool-call block with raw JSON arguments", () => {
    const mapper = new StreamChunkMapper()
    const chunks = [
      ...mapper.push({ type: "tool-input-start", id: "call_1", toolName: "bash" }),
      ...mapper.push({ type: "tool-input-delta", id: "call_1", delta: '{"command":' }),
      ...mapper.push({ type: "tool-input-delta", id: "call_1", delta: '"ls"}' }),
      ...mapper.push({ type: "tool-input-end", id: "call_1" }),
    ]
    expect(chunks).toEqual([
      { type: "block-start", index: 0, blockType: "tool-call" },
      { type: "tool-call-delta", index: 0, id: "call_1", name: "bash", argumentsDelta: '{"command":' },
      { type: "tool-call-delta", index: 0, id: "call_1", name: "bash", argumentsDelta: '"ls"}' },
      { type: "block-end", index: 0, block: { type: "tool-call", id: "call_1", name: "bash", arguments: '{"command":"ls"}' } },
    ])
  })

  test("a complete tool-call part after streamed input does not duplicate the block", () => {
    // The AI SDK emits `tool-input-*` and then a `tool-call` part for the same
    // call. Only one block may be emitted, otherwise the runtime runs the tool
    // twice (observed as duplicate `tool/call` entries in the DSH log).
    const mapper = new StreamChunkMapper()
    const chunks = [
      ...mapper.push({ type: "tool-input-start", id: "call_1", toolName: "bash" }),
      ...mapper.push({ type: "tool-input-delta", id: "call_1", delta: '{"command":"ls"}' }),
      ...mapper.push({ type: "tool-input-end", id: "call_1" }),
      ...mapper.push({ type: "tool-call", toolCallId: "call_1", toolName: "bash", input: { command: "ls" } }),
    ]
    expect(chunks.filter((chunk) => chunk.type === "block-start")).toHaveLength(1)
    expect(chunks.filter((chunk) => chunk.type === "block-end")).toHaveLength(1)
  })

  test("maps a complete tool-call part that skipped input streaming", () => {
    const mapper = new StreamChunkMapper()
    const chunks = mapper.push({ type: "tool-call", toolCallId: "call_2", toolName: "read", input: { path: "a" } })
    expect(chunks).toEqual([
      { type: "block-start", index: 0, blockType: "tool-call" },
      { type: "tool-call-delta", index: 0, id: "call_2", name: "read", argumentsDelta: '{"path":"a"}' },
      { type: "block-end", index: 0, block: { type: "tool-call", id: "call_2", name: "read", arguments: '{"path":"a"}' } },
    ])
  })

  test("emits usage and a tool-calls finish reason", () => {
    const mapper = new StreamChunkMapper()
    mapper.push({ type: "tool-input-start", id: "call_1", toolName: "bash" })
    mapper.push({ type: "tool-input-delta", id: "call_1", delta: '{"command":"ls"}' })
    mapper.push({ type: "tool-input-end", id: "call_1" })
    const chunks = mapper.push({
      type: "finish",
      finishReason: "stop",
      totalUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    })
    expect(chunks).toEqual([
      { type: "usage", usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
      { type: "finish", reason: { kind: "tool-calls" } },
    ])
  })

  test("maps error parts to an error finish", () => {
    const mapper = new StreamChunkMapper()
    expect(mapper.push({ type: "error", error: new Error("boom") })).toEqual([
      { type: "finish", reason: { kind: "error", failure: { message: "boom", code: "MODEL_ERROR" } } },
    ])
  })

  test("finish() closes dangling blocks and emits a terminal chunk", () => {
    const mapper = new StreamChunkMapper()
    mapper.push({ type: "text-start", id: "t1" })
    mapper.push({ type: "text-delta", id: "t1", text: "partial" })
    expect(mapper.finish("length")).toEqual([
      { type: "block-end", index: 0, block: { type: "text", text: "partial" } },
      { type: "finish", reason: { kind: "max-tokens" } },
    ])
  })

  test("finish() keeps an already emitted terminal chunk", () => {
    const mapper = new StreamChunkMapper()
    mapper.push({ type: "text-start", id: "t1" })
    mapper.push({ type: "text-delta", id: "t1", text: "partial" })
    const terminal = mapper.push({ type: "error", error: new Error("boom") })
    expect(terminal).toHaveLength(1)
    // No second terminal chunk; the dangling block is still closed.
    expect(mapper.finish()).toEqual([{ type: "block-end", index: 0, block: { type: "text", text: "partial" } }])
  })

  test("finish reasons and usage normalization", () => {
    expect(toFinishReason("stop", false)).toEqual({ kind: "stop" })
    expect(toFinishReason("tool-calls", false)).toEqual({ kind: "tool-calls" })
    expect(toFinishReason("length", false)).toEqual({ kind: "max-tokens" })
    expect(toFinishReason("content-filter", false)).toMatchObject({ kind: "error" })
    expect(normalizeUsage({ promptTokens: 3, completionTokens: 4 })).toEqual({
      inputTokens: 3,
      outputTokens: 4,
      totalTokens: 7,
    })
  })
})

describe("provider failure classification", () => {
  /**
   * The 2026-12-31 incident: a 1,048,568-token request was rejected by the
   * Volcengine gateway and classified as a generic `MODEL_ERROR`, so DSH's
   * `compaction-basic` never ran its context-overflow recovery and the active
   * goal was disarmed instead of being compacted and retried.
   */
  const overflow = {
    message:
      "Request d5ef3b87-3d29-444c-ab28-d1ace57a32b1 failed: Input exceeds the context limit (1048568 tokens). Please shorten the input. Request id: 021798684448103253f7940571c0ee5691a4981a60510e256a72c",
    statusCode: 400,
    code: "InvalidParameter",
    responseBody: '{"error":{"code":"InvalidParameter","type":"BadRequest"}}',
  }

  test("an oversized request is classified as a context-window overflow", () => {
    expect(modelFailure(overflow)).toMatchObject({ code: "CONTEXT_WINDOW_EXCEEDED", status: 400 })
  })

  test("the wording is recognized with and without the response body", () => {
    expect(isContextWindowExceeded(overflow.message)).toBe(true)
    expect(isContextWindowExceeded("This model's maximum context length is 128000 tokens")).toBe(true)
    expect(isContextWindowExceeded("context_length_exceeded")).toBe(true)
    expect(isContextWindowExceeded("The request is too large for this model's context window")).toBe(true)
    expect(isContextWindowExceeded("prompt is too long for this model")).toBe(true)
  })

  test("unrelated failures keep their own codes", () => {
    expect(isContextWindowExceeded("Rate limit reached for requests")).toBe(false)
    expect(isContextWindowExceeded("tool execution failed")).toBe(false)
    expect(modelFailure({ message: "Rate limit reached", statusCode: 429 })).toMatchObject({ code: "RATE_LIMIT" })
    expect(modelFailure({ message: "boom", statusCode: 500 })).toMatchObject({ code: "SERVER" })
    expect(modelFailure({ message: "bad key", statusCode: 401 })).toMatchObject({ code: "AUTH" })
    expect(modelFailure(new Error("boom"))).toMatchObject({ code: "MODEL_ERROR" })
  })
})
