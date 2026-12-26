import { expect, test } from "bun:test"
import type { Logger } from "@opencode-ai/core/util/log"
import { StreamIncomplete } from "../../src/session/stream-incomplete"

function logger() {
  const lines: { message: unknown; extra: Record<string, unknown> | undefined }[] = []
  return {
    lines,
    logger: {
      error(message: unknown, extra?: Record<string, unknown>) {
        lines.push({ message, extra })
      },
    } as unknown as Logger,
  }
}

test("reasoning and tool input stay retry-safe while recording Auto progress", () => {
  const progress = StreamIncomplete.progress()
  StreamIncomplete.observe(progress, { type: "reasoning-delta", text: "private generated text" })
  expect(progress).toMatchObject({
    firstContent: true,
    finishStep: false,
    finish: false,
    finishEvent: false,
    toolState: "none",
    committed: false,
    progressed: true,
    reasoningChars: "private generated text".length,
    lastEventType: "reasoning-delta",
  })

  StreamIncomplete.observe(progress, { type: "tool-input-start", id: "call-1", toolName: "task" })
  const delta = '{"prompt":"hello"}'
  StreamIncomplete.observe(progress, { type: "tool-input-delta", id: "call-1", delta })
  expect(progress.toolCalls.get("call-1")).toMatchObject({
    toolName: "task",
    inputDeltaCount: 1,
    inputBytes: Buffer.byteLength(delta, "utf8"),
  })
  expect(progress.toolCalls.get("call-1")?.callReceivedAt).toBeUndefined()
  expect(progress).toMatchObject({ toolState: "input", committed: false, progressed: true, toolCallTotal: 1 })

  StreamIncomplete.observe(progress, { type: "tool-input-end", id: "call-1" })
  expect(progress.toolCalls.get("call-1")?.inputEndedAt).toBeNumber()
  expect(progress.committed).toBe(false)

  StreamIncomplete.observe(progress, { type: "tool-call", toolCallId: "call-1", toolName: "task" })
  expect(progress).toMatchObject({ toolState: "called", committed: true, progressed: true })
  expect(progress.toolCalls.get("call-1")?.callReceivedAt).toBeNumber()
})

test("tool execution and child sessions commit the attempt", () => {
  const progress = StreamIncomplete.progress()
  StreamIncomplete.observe(progress, { type: "tool-input-start", id: "call-1", toolName: "task" })
  StreamIncomplete.observeTool(progress, "call-1", { executionStartedAt: 100 })
  expect(progress.committed).toBe(true)
  expect(progress.progressed).toBe(true)
  expect(progress.toolCalls.get("call-1")?.executionStartedAt).toBe(100)

  StreamIncomplete.observeTool(progress, "call-1", { childSessionID: "ses_child" })
  expect(progress.toolCalls.get("call-1")?.childSessionID).toBe("ses_child")

  StreamIncomplete.observeTool(progress, "call-1", { executionFinishedAt: 200 })
  expect(progress.toolCalls.get("call-1")?.executionFinishedAt).toBe(200)
})

test("provider-executed tool input commits immediately", () => {
  const progress = StreamIncomplete.progress()
  StreamIncomplete.observe(progress, {
    type: "tool-input-start",
    id: "call-1",
    toolName: "web_search",
    providerExecuted: true,
  })
  expect(progress.committed).toBe(true)
  expect(progress.progressed).toBe(true)
  expect(progress.toolCalls.get("call-1")?.providerExecuted).toBe(true)
})

test("bounded tool tracking keeps the latest calls", () => {
  const progress = StreamIncomplete.progress()
  for (let index = 0; index < 20; index++) {
    StreamIncomplete.observe(progress, { type: "tool-input-start", id: `call-${index}`, toolName: "task" })
  }
  expect(progress.toolCallTotal).toBe(20)
  expect(progress.toolCalls.size).toBe(16)
  expect(progress.toolCalls.has("call-3")).toBe(false)
  expect(progress.toolCalls.has("call-4")).toBe(true)
  expect(progress.toolCalls.has("call-19")).toBe(true)
})

test("logs only bounded recovery metadata", () => {
  const progress = StreamIncomplete.progress()
  const delta = '{"prompt":"private"}'
  StreamIncomplete.observe(progress, { type: "reasoning-delta", text: "private generated text" })
  StreamIncomplete.observe(progress, { type: "tool-input-start", id: "call-1", toolName: "task" })
  StreamIncomplete.observe(progress, { type: "tool-input-delta", id: "call-1", delta })
  StreamIncomplete.observe(progress, { type: "tool-call", toolCallId: "call-1", toolName: "task" })
  StreamIncomplete.observe(progress, { type: "tool-result", toolCallId: "call-1" })
  StreamIncomplete.observe(progress, { type: "finish", finishReason: "tool-calls" })

  const output = logger()
  StreamIncomplete.log(
    output.logger,
    {
      sessionID: "session-1",
      messageID: "message-1",
      requestID: "request-1",
      providerID: "provider-1",
      modelID: "model-1",
      agent: "octo_make",
      attempt: 2,
      firstContent: true,
      finishStep: false,
      finish: true,
      finishEvent: true,
      toolState: "executed",
      committed: true,
      exceptionType: "AI_InvalidResponseDataError",
      ...StreamIncomplete.summary(progress),
    },
    { retrying: true, recoveryResult: "recovered" },
  )

  expect(output.lines).toHaveLength(1)
  expect(output.lines[0].message).toBe("[OCTO-DIAG][STREAM-INCOMPLETE]")
  expect(output.lines[0].extra).toMatchObject({
    errorCode: "STREAM_INCOMPLETE",
    sessionID: "session-1",
    messageID: "message-1",
    requestID: "request-1",
    providerID: "provider-1",
    modelID: "model-1",
    agent: "octo_make",
    attempt: 2,
    firstContent: true,
    finish: true,
    toolState: "executed",
    committed: true,
    progressed: true,
    reasoningChars: "private generated text".length,
    finishReason: "tool-calls",
    toolCallTotal: 1,
    retrying: true,
    recoveryResult: "recovered",
  })
  expect(output.lines[0].extra?.toolCalls).toEqual([
    expect.objectContaining({
      callID: "call-1",
      toolName: "task",
      inputDeltaCount: 1,
      inputBytes: Buffer.byteLength(delta, "utf8"),
    }),
  ])
  expect(JSON.stringify(output.lines[0])).not.toContain("private generated text")
  expect(JSON.stringify(output.lines[0])).not.toContain('"prompt"')
})

test("logs a terminal summary with retry diagnostics", () => {
  const progress = StreamIncomplete.progress()
  StreamIncomplete.observe(progress, { type: "tool-input-start", id: "call-1", toolName: "task" })
  const output = logger()
  StreamIncomplete.logSummary(
    output.logger,
    {
      sessionID: "session-1",
      messageID: "message-1",
      requestID: "request-1",
      providerID: "provider-1",
      modelID: "model-1",
      parentSessionID: "session-parent",
      agent: "octo_make",
      attempt: 2,
      firstContent: true,
      finishStep: false,
      finish: false,
      finishEvent: false,
      toolState: "input",
      committed: false,
      exceptionType: "APIError",
      ...StreamIncomplete.summary(progress),
    },
    {
      retrying: false,
      recoveryResult: "terminal",
      retryable: true,
      maxExtraRetries: 1,
      aborted: false,
      blockedReason: "retry_exhausted",
      firstErrorCode: "UND_ERR_BODY_TIMEOUT",
      failureCategory: "timeout",
      gatewayRequestID: "gw-1",
    },
  )
  expect(output.lines[0].message).toBe("[OCTO-DIAG][STREAM-SUMMARY]")
  expect(output.lines[0].extra).toMatchObject({
    errorCode: "STREAM_SUMMARY",
    attempt: 2,
    blockedReason: "retry_exhausted",
    firstErrorCode: "UND_ERR_BODY_TIMEOUT",
    failureCategory: "timeout",
    gatewayRequestID: "gw-1",
    retryable: true,
    maxExtraRetries: 1,
    committed: false,
  })
})

test("finish-step records a step boundary without committing empty output", () => {
  const progress = StreamIncomplete.progress()
  StreamIncomplete.observe(progress, { type: "finish-step" })
  expect(progress).toMatchObject({
    firstContent: false,
    finishStep: true,
    finish: false,
    finishEvent: true,
    toolState: "none",
    committed: false,
    progressed: true,
  })
})
