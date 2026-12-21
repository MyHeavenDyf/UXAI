import { expect, test } from "bun:test"
import type { Logger } from "@opencode-ai/core/util/log"
import { StreamIncomplete } from "../../src/session/stream-incomplete"

test("tracks progress and logs only bounded recovery metadata", () => {
  const progress = StreamIncomplete.progress()
  StreamIncomplete.observe(progress, { type: "reasoning-delta", text: "private generated text" })
  expect(progress).toMatchObject({
    firstContent: true,
    finishStep: false,
    finish: false,
    finishEvent: false,
    toolState: "none",
    committed: true,
  })

  StreamIncomplete.observe(progress, { type: "tool-input-start" })
  StreamIncomplete.observe(progress, { type: "tool-call" })
  StreamIncomplete.observe(progress, { type: "tool-result" })
  StreamIncomplete.observe(progress, { type: "finish" })
  expect(progress).toMatchObject({
    firstContent: true,
    finishStep: false,
    finish: true,
    finishEvent: true,
    toolState: "executed",
    committed: true,
  })

  const lines: { message: unknown; extra: Record<string, unknown> | undefined }[] = []
  const logger = {
    error(message: unknown, extra?: Record<string, unknown>) {
      lines.push({ message, extra })
    },
  } as unknown as Logger

  StreamIncomplete.log(
    logger,
    {
      sessionID: "session-1",
      messageID: "message-1",
      requestID: "request-1",
      providerID: "provider-1",
      modelID: "model-1",
      firstContent: true,
      finishStep: false,
      finish: false,
      finishEvent: false,
      toolState: "executed",
      committed: true,
      exceptionType: "AI_InvalidResponseDataError",
    },
    { retrying: true, recoveryResult: "recovered" },
  )

  expect(lines).toHaveLength(1)
  expect(lines[0].message).toBe("[OCTO-DIAG][STREAM-INCOMPLETE]")
  expect(lines[0].extra).toEqual({
    errorCode: "STREAM_INCOMPLETE",
    sessionID: "session-1",
    messageID: "message-1",
    requestID: "request-1",
    providerID: "provider-1",
    modelID: "model-1",
    firstContent: true,
    finishStep: false,
    finish: false,
    finishEvent: false,
    toolState: "executed",
    committed: true,
    exceptionType: "AI_InvalidResponseDataError",
    retrying: true,
    recoveryResult: "recovered",
  })
  expect(JSON.stringify(lines[0])).not.toContain("private generated text")
})

test("finish-step commits a step even without generated text", () => {
  const progress = StreamIncomplete.progress()
  StreamIncomplete.observe(progress, { type: "finish-step" })
  expect(progress).toEqual({
    firstContent: false,
    finishStep: true,
    finish: false,
    finishEvent: true,
    toolState: "none",
    committed: true,
  })
})
