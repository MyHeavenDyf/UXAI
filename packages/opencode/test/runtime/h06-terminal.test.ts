import { expect, test } from "bun:test"
import { streamText } from "ai"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { StreamChunkMapper, type DshStreamChunk } from "../../src/runtime/model-stream"

test.each(["empty", "prefix", "done-only", "complete"])("H06: HTTP 200 with %s SSE", async (mode) => {
  const frame = (content: string, finish_reason: string | null) =>
    "data: " +
    JSON.stringify({
      id: "local",
      object: "chat.completion.chunk",
      created: 1,
      model: "local",
      choices: [{ index: 0, delta: { content }, finish_reason }],
    }) +
    "\n\n"
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(
        mode === "empty"
          ? ""
          : frame("prefix", null) +
            (mode === "complete" ? frame(" end", "stop") : "") +
            (mode === "prefix" ? "" : "data: [DONE]\n\n"),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  })
  try {
    const model = createOpenAICompatible({ baseURL: server.url.href + "v1", name: "octo-test", apiKey: "local" })(
      "local",
    )
    const result = streamText({
      model,
      prompt: "test",
      onError: () => {},
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(5000),
    })
    const mapper = new StreamChunkMapper()
    const chunks: DshStreamChunk[] = []
    for await (const part of result.fullStream) chunks.push(...mapper.push(part))
    chunks.push(...mapper.finish())
    const terminal = chunks.filter((c) => c.type === "finish")
    expect(terminal).toHaveLength(1)
    expect(terminal[0].reason.kind).toBe(mode === "complete" ? "stop" : "error")
    expect(
      chunks
        .filter((c) => c.type === "text-delta")
        .map((c) => c.text)
        .join(""),
    ).toBe(mode === "empty" ? "" : mode === "complete" ? "prefix end" : "prefix")
  } finally {
    await server.stop(true)
  }
})

test("H06: EOF without terminal event cannot complete; trailing calls cannot execute", () => {
  const mapper = new StreamChunkMapper()
  expect(mapper.finish()).toMatchObject([{ type: "finish", reason: { kind: "error" } }])
  expect(
    mapper.push({ type: "tool-call", toolName: "bash", toolCallId: "late", input: { command: "sh append.sh" } }),
  ).toEqual([])
  expect(mapper.finish()).toEqual([])
})

test("H06: durable transport prefix agrees with live projection, excludes reasoning and tool input", async () => {
  const { fromSessionEvent } = await import("../../src/runtime/events")
  const { toWithParts } = await import("../../src/runtime/memory")
  const attempt = (code: string) => ({
    type: "assistant/attempt",
    time: 1,
    seq: 12,
    data: {
      stream: [
        { type: "reasoning-chunks", texts: ["private"] },
        { type: "text-chunks", texts: ["part", "ial"] },
        { type: "tool-call-chunks", args: ["{}"] },
        { type: "chunk", chunk: { type: "finish", reason: { kind: "error", failure: { code } } } },
      ],
    },
  })
  const live = fromSessionEvent("ses_1", attempt("TRANSPORT"))
  expect(live.type).toBe("message.committed")
  if (live.type !== "message.committed") throw Error("missing prefix")
  expect(toWithParts([live.event], "ses_1")).toMatchObject([
    { info: { id: "msg_partial_12" }, parts: [{ type: "text", text: "partial" }] },
  ])
  expect(toWithParts([attempt("AUTH")], "ses_1")).toHaveLength(0)
  expect(fromSessionEvent("ses_1", attempt("AUTH")).type).toBe("raw")
})

test.each(["", "null", "[]", '{"command":', "{}", '{"command":5}'])(
  "H08: reject %j before any executable block",
  (raw) => {
    const mapper = new StreamChunkMapper([
      { name: "bash", parameters: { required: ["command"], properties: { command: { type: "string" } } } },
    ])
    const chunks = [
      ...mapper.push({ type: "tool-input-start", id: "a", toolName: "bash" }),
      ...mapper.push({ type: "tool-input-delta", id: "a", delta: raw }),
      ...mapper.push({ type: "tool-input-end", id: "a" }),
      ...mapper.push({ type: "finish", finishReason: "tool-calls" }),
      ...mapper.finish(),
    ]
    expect(chunks.some((c) => c.type === "block-end")).toBe(false)
    expect(chunks.at(-1)).toMatchObject({
      type: "finish",
      reason: { kind: "error", failure: { code: "INVALID_TOOL_ARGUMENTS" } },
    })
  },
)

test("H08: transport failure takes precedence over partial tool input", () => {
  const mapper = new StreamChunkMapper()
  mapper.push({ type: "tool-input-start", id: "a", toolName: "bash" })
  mapper.push({ type: "tool-input-delta", id: "a", delta: '{"command":' })
  expect(
    mapper.push({ type: "error", error: new Error("Response stream ended without a finish reason.") }),
  ).toMatchObject([{ reason: { failure: { code: "TRANSPORT" } } }])
  expect(mapper.finish()).toEqual([])
})

test("H06: resumed prefix is displayed once and cannot be merged into a later turn", async () => {
  const { toWithParts } = await import("../../src/runtime/memory")
  const attempt = {
    type: "assistant/attempt",
    seq: 3,
    time: 10,
    data: {
      stream: [
        { type: "text-chunks", texts: ["start"] },
        { type: "chunk", chunk: { type: "finish", reason: { kind: "error", failure: { code: "TRANSPORT" } } } },
      ],
    },
  }
  const response = (text: string) => ({
    type: "assistant/message",
    seq: 4,
    time: 12,
    data: { message: { id: "msg_final", content: [{ type: "text", text }] } },
  })
  for (const [text, expected] of [
    ["end", "start\n\nend"],
    ["start end", "start end"],
  ]) {
    const rows = toWithParts([attempt, response(text)], "ses_1")
    expect(rows).toHaveLength(1)
    expect(rows[0].parts).toMatchObject([{ type: "text", text: expected }])
  }
  const next = toWithParts([attempt, { type: "turn/start" }, response("later")], "ses_1")
  expect(next).toHaveLength(2)
  expect(next[1].parts).toMatchObject([{ type: "text", text: "later" }])
})

test("H09: structured provider errors retain status without promoting arbitrary message digits", () => {
  for (const [error, code] of [
    [{ code: 429, message: "RPM" }, "RATE_LIMIT"],
    [{ statusCode: 401, message: "bad credential" }, "AUTH"],
    [{ statusCode: 403, message: "policy" }, "AUTH"],
    [{ statusCode: 503, message: "capacity" }, "SERVER"],
    [{ status: 429, code: "insufficient_quota", message: "billing" }, "INSUFFICIENT_QUOTA"],
    [{ message: "429 tokens" }, "MODEL_ERROR"],
  ] as const) {
    const mapper = new StreamChunkMapper()
    expect(mapper.push({ type: "error", error })).toMatchObject([
      { reason: { kind: "error", failure: { message: error.message, code } } },
    ])
    expect(mapper.push({ type: "finish", finishReason: "stop" })).toEqual([])
  }
})
