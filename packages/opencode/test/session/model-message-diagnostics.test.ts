import { afterEach, describe, expect, test } from "bun:test"
import { InvalidPromptError, TypeValidationError, streamText, type ModelMessage } from "ai"
import { MockLanguageModelV3 } from "ai/test"
import { MessageV2 } from "../../src/session/message-v2"
import { ModelMessageDiagnostics } from "../../src/session/model-message-diagnostics"
import { SessionID, MessageID, PartID } from "../../src/session/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import type { Provider } from "../../src/provider/provider"

const sessionID = SessionID.make("session-diag")
const providerID = ProviderID.make("test")
const modelID = ModelID.make("test-model")
const model: Provider.Model = {
  id: modelID,
  providerID,
  api: {
    id: "test-model",
    url: "https://example.com",
    npm: "@ai-sdk/openai",
  },
  name: "Test Model",
  capabilities: {
    temperature: true,
    reasoning: false,
    attachment: true,
    toolcall: true,
    input: { text: true, audio: false, image: true, video: false, pdf: false },
    output: { text: true, audio: false, image: false, video: false, pdf: false },
    interleaved: false,
  },
  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  limit: { context: 0, input: 0, output: 0 },
  status: "active",
  options: {},
  headers: {},
  release_date: "2026-01-01",
}

const context: ModelMessageDiagnostics.DiagnosticContext = {
  sessionID: "session-diag",
  agent: "octo_make",
  providerID: "test",
  modelID: "test-model",
}

const originalDiag = process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG
afterEach(() => {
  if (originalDiag === undefined) delete process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG
  else process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = originalDiag
})

function userInfo(id: string): MessageV2.User {
  return {
    id,
    sessionID,
    role: "user",
    time: { created: 0 },
    agent: "user",
    model: { providerID, modelID },
    tools: {},
    mode: "",
  } as unknown as MessageV2.User
}

function assistantInfo(
  id: string,
  parentID: string,
  meta = { providerID: "test", modelID: "test-model" },
): MessageV2.Assistant {
  return {
    id,
    sessionID,
    role: "assistant",
    time: { created: 0 },
    parentID,
    modelID: meta.modelID,
    providerID: meta.providerID,
    mode: "",
    agent: "agent",
    path: { cwd: "/", root: "/" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  } as unknown as MessageV2.Assistant
}

function basePart(messageID: string, id: string) {
  return {
    id: PartID.make(id),
    sessionID,
    messageID: MessageID.make(messageID),
  }
}

function flatMetadataInput(): MessageV2.WithParts[] {
  return [
    {
      info: userInfo("msg-user"),
      parts: [
        {
          ...basePart("msg-user", "part-user"),
          type: "text",
          text: "TOP_SECRET_PROMPT_123",
        },
      ] as MessageV2.Part[],
    },
    {
      info: assistantInfo("msg-assistant", "msg-user"),
      parts: [
        { ...basePart("msg-assistant", "part-step-1"), type: "step-start" },
        {
          ...basePart("msg-assistant", "part-text-1"),
          type: "text",
          text: "first block",
          metadata: { thinking_cleared: true },
        },
        { ...basePart("msg-assistant", "part-step-2"), type: "step-start" },
        {
          ...basePart("msg-assistant", "part-text-2"),
          type: "text",
          text: "second block",
        },
      ] as MessageV2.Part[],
    },
  ]
}

async function capturePromptError(messages: ModelMessage[]) {
  let captured: unknown
  const result = streamText({
    model: new MockLanguageModelV3({ provider: "test", modelId: "test-model" }),
    messages,
    onError(event) {
      captured = event.error
    },
  })
  for await (const _ of result.fullStream) {
    // Validation errors surface as an `error` stream part before any provider call.
  }
  return captured
}

describe("session.model-message-diagnostics", () => {
  test("maps flat provider metadata back to messageID/partID through system insertion and step-start splitting", async () => {
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"
    const converted = await MessageV2.toModelMessages(flatMetadataInput(), model)
    const invalid = converted[1] as { content: Array<Record<string, unknown>> }
    invalid.content[0]!.providerOptions = { thinking_cleared: true }
    const finalMessages: ModelMessage[] = [{ role: "system", content: "system prompt" }, ...converted]

    const error = await capturePromptError(finalMessages)
    expect(ModelMessageDiagnostics.findInvalidPromptError(error)).toBeDefined()

    const report = ModelMessageDiagnostics.diagnoseInvalidPrompt(error, finalMessages, context)
    expect(report).toBeDefined()
    expect(report!.fallbackValidation).toBe(false)
    const issue = report!.issues.find((item) => item.invalidField === "providerOptions.thinking_cleared")
    expect(issue).toBeDefined()
    expect(issue).toMatchObject({
      sessionID: "session-diag",
      messageID: "msg-assistant",
      partID: "part-text-1",
      agent: "octo_make",
      providerID: "test",
      modelID: "test-model",
      role: "assistant",
      partType: "text",
      messageIndex: 2,
      contentIndex: 0,
      convertedIndex: 1,
      invalidField: "providerOptions.thinking_cleared",
      path: "[2].content[0].providerOptions.thinking_cleared",
      expectedType: "record",
      actualType: "boolean",
      contentType: "text",
      diagnosticKind: "provider-metadata",
    })
    expect(JSON.stringify(report)).not.toContain("TOP_SECRET_PROMPT_123")
    expect(JSON.stringify(report)).not.toContain("first block")
  })

  test("locates an invalid tool-result field and maps it to the source tool part", async () => {
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"
    const messages = [
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "call-1", toolName: "read", input: {} }],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "read",
            output: { type: "text", value: 123 },
          },
        ],
      },
    ] as unknown as ModelMessage[]
    ModelMessageDiagnostics.attachProvenance(messages, [
      {
        role: "user",
        messageID: "msg-user",
        origin: "converted",
        parts: [],
      },
      {
        role: "assistant",
        messageID: "msg-assistant",
        origin: "converted",
        parts: [
          {
            messageID: "msg-assistant",
            partID: "part-tool",
            partType: "tool",
            contentPartType: "tool-call",
            toolCallId: "call-1",
          },
        ],
      },
      {
        role: "tool",
        messageID: "msg-assistant",
        origin: "converted",
        parts: [
          {
            messageID: "msg-assistant",
            partID: "part-tool",
            partType: "tool",
            contentPartType: "tool-result",
            toolCallId: "call-1",
          },
        ],
      },
    ])

    const error = await capturePromptError(messages)
    const report = ModelMessageDiagnostics.diagnoseInvalidPrompt(error, messages, context)
    expect(report).toBeDefined()
    const issue = report!.issues.find((item) => item.invalidField === "output.value")
    expect(issue).toBeDefined()
    expect(issue).toMatchObject({
      messageID: "msg-assistant",
      partID: "part-tool",
      role: "tool",
      partType: "tool",
      messageIndex: 2,
      contentIndex: 0,
      invalidField: "output.value",
      expectedType: "string",
      actualType: "number",
      contentType: "tool-result",
      diagnosticKind: "tool",
    })
  })

  test("falls back to per-message SDK schema validation when the exception lacks field paths", async () => {
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"
    const messages = [
      {
        role: "user",
        content: [{ type: "text", text: "hi", providerOptions: { octo: true } }],
      },
    ] as unknown as ModelMessage[]
    ModelMessageDiagnostics.attachProvenance(messages, [
      {
        role: "user",
        messageID: "msg-user",
        origin: "converted",
        parts: [{ messageID: "msg-user", partID: "part-text", partType: "text", contentPartType: "text" }],
      },
    ])

    const error = new InvalidPromptError({
      prompt: { messages },
      message: "The messages do not match the ModelMessage[] schema.",
      cause: new TypeValidationError({
        value: messages,
        cause: {
          name: "ZodError",
          issues: [{ code: "custom", path: [], message: "pathless validation failure" }],
        },
      }),
    })

    const report = ModelMessageDiagnostics.diagnoseInvalidPrompt(error, messages, context)
    expect(report).toBeDefined()
    expect(report!.fallbackValidation).toBe(true)
    const issue = report!.issues.find((item) => item.invalidField === "providerOptions.octo")
    expect(issue).toBeDefined()
    expect(issue).toMatchObject({
      messageID: "msg-user",
      partID: "part-text",
      messageIndex: 0,
      contentIndex: 0,
      invalidField: "providerOptions.octo",
      expectedType: "record",
      actualType: "boolean",
    })
  })

  test("records compaction, file/image and Auto model-switch provenance", async () => {
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"
    const input: MessageV2.WithParts[] = [
      {
        info: userInfo("msg-file"),
        parts: [
          {
            ...basePart("msg-file", "part-image"),
            type: "file",
            mime: "image/png",
            filename: "shot.png",
            url: "data:image/png;base64,SECRET_BASE64_123",
          },
          { ...basePart("msg-file", "part-compaction"), type: "compaction", auto: true },
        ] as MessageV2.Part[],
      },
      {
        info: assistantInfo("msg-old", "msg-file", { providerID: "legacy", modelID: "legacy-model" }),
        parts: [
          {
            ...basePart("msg-old", "part-old-text"),
            type: "text",
            text: "old model history",
          },
        ] as MessageV2.Part[],
      },
    ]

    const converted = await MessageV2.toModelMessages(input, model)
    const fileBinding = ModelMessageDiagnostics.getModelMessageProvenance(converted[0]!)
    expect(fileBinding).toBeDefined()
    expect(fileBinding!.parts[0]).toMatchObject({
      messageID: "msg-file",
      partID: "part-image",
      partType: "file",
      mediaType: "image/png",
      contentPartType: "file",
    })
    expect(fileBinding!.parts[1]).toMatchObject({
      messageID: "msg-file",
      partID: "part-compaction",
      partType: "compaction",
      synthetic: true,
      contentPartType: "text",
    })

    const historyBinding = ModelMessageDiagnostics.getModelMessageProvenance(converted[1]!)
    expect(historyBinding).toMatchObject({
      messageID: "msg-old",
      role: "assistant",
      differentModel: true,
      sourceProviderID: "legacy",
      sourceModelID: "legacy-model",
    })
    expect(historyBinding!.parts[0]).toMatchObject({
      messageID: "msg-old",
      partID: "part-old-text",
      partType: "text",
    })
  })

  test("redacts prompt text and media payloads from diagnostic reports", async () => {
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"
    const messages = [
      {
        role: "user",
        content: [
          { type: "text", text: "TOP_SECRET_PROMPT_123", providerOptions: { octo: true } },
          {
            type: "file",
            data: "data:image/png;base64,SECRET_BASE64_123",
            mediaType: "image/png",
          },
        ],
      },
    ] as unknown as ModelMessage[]
    ModelMessageDiagnostics.attachProvenance(messages, [
      {
        role: "user",
        messageID: "msg-user",
        origin: "converted",
        parts: [
          {
            messageID: "msg-user",
            partID: "part-text",
            partType: "text",
            contentPartType: "text",
          },
          {
            messageID: "msg-user",
            partID: "part-file",
            partType: "file",
            mediaType: "image/png",
            contentPartType: "file",
          },
        ],
      },
    ])

    const error = await capturePromptError(messages)
    const report = ModelMessageDiagnostics.diagnoseInvalidPrompt(error, messages, context)
    expect(report).toBeDefined()
    const text = JSON.stringify(report)
    expect(text).toContain("providerOptions.octo")
    expect(text).not.toContain("TOP_SECRET_PROMPT_123")
    expect(text).not.toContain("SECRET_BASE64_123")
    expect(text).not.toContain("data:image/png")
  })

  test("defaults off and records no provenance or detailed report", async () => {
    delete process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG
    expect(ModelMessageDiagnostics.isEnabled()).toBe(false)

    const converted = await MessageV2.toModelMessages(flatMetadataInput(), model)
    expect(ModelMessageDiagnostics.getModelMessageProvenance(converted[1]!)).toBeUndefined()

    const error = new InvalidPromptError({
      prompt: {},
      message: "The messages do not match the ModelMessage[] schema.",
    })
    expect(ModelMessageDiagnostics.diagnoseInvalidPrompt(error, converted, context)).toBeUndefined()
  })
})

describe("session.model-message-diagnostics hardening", () => {
  test("marks provenance unknown when roles, part shapes or tool call/result pairs cannot be verified", () => {
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"

    const messages = [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "call-1", toolName: "read", input: {} }] },
      {
        role: "tool",
        content: [
          { type: "tool-result", toolCallId: "call-2", toolName: "read", output: { type: "text", value: "ok" } },
        ],
      },
    ] as unknown as ModelMessage[]
    ModelMessageDiagnostics.attachProvenance(messages, [
      {
        role: "user",
        messageID: "msg-user",
        origin: "converted",
        parts: [{ messageID: "msg-user", partID: "part-user", partType: "text", contentPartType: "text" }],
      },
      {
        role: "assistant",
        messageID: "msg-assistant",
        origin: "converted",
        parts: [
          {
            messageID: "msg-assistant",
            partID: "part-tool",
            partType: "tool",
            contentPartType: "tool-call",
            toolCallId: "call-1",
          },
        ],
      },
      {
        role: "tool",
        messageID: "msg-assistant",
        origin: "converted",
        parts: [
          {
            messageID: "msg-assistant",
            partID: "part-tool",
            partType: "tool",
            contentPartType: "tool-result",
            toolCallId: "call-2",
          },
        ],
      },
    ])

    expect(ModelMessageDiagnostics.getModelMessageProvenance(messages[0]!)).toMatchObject({
      origin: "converted",
      messageID: "msg-user",
    })
    expect(ModelMessageDiagnostics.getModelMessageProvenance(messages[1]!)).toMatchObject({ origin: "unknown" })
    expect(ModelMessageDiagnostics.getModelMessageProvenance(messages[1]!)?.messageID).toBeUndefined()
    expect(ModelMessageDiagnostics.getModelMessageProvenance(messages[2]!)).toMatchObject({ origin: "unknown" })
    expect(ModelMessageDiagnostics.getModelMessageProvenance(messages[2]!)?.messageID).toBeUndefined()
    expect(
      ModelMessageDiagnostics.getModelMessageProvenance(messages[2]!)?.parts.every(
        (part) => part.messageID === undefined && part.partID === undefined,
      ),
    ).toBe(true)

    const countMismatch = [{ role: "user", content: "hi" }] as unknown as ModelMessage[]
    ModelMessageDiagnostics.attachProvenance(countMismatch, [])
    expect(ModelMessageDiagnostics.getModelMessageProvenance(countMismatch[0]!)).toMatchObject({ origin: "unknown" })

    const roleMismatch = [{ role: "user", content: "hi" }] as unknown as ModelMessage[]
    ModelMessageDiagnostics.attachProvenance(roleMismatch, [
      { role: "assistant", messageID: "msg-wrong", origin: "converted", parts: [] },
    ])
    const wrong = ModelMessageDiagnostics.getModelMessageProvenance(roleMismatch[0]!)
    expect(wrong).toMatchObject({ origin: "unknown" })
    expect(wrong?.messageID).toBeUndefined()

    const partTypeMismatch = [
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ] as unknown as ModelMessage[]
    ModelMessageDiagnostics.attachProvenance(partTypeMismatch, [
      {
        role: "user",
        messageID: "msg-part-type",
        origin: "converted",
        parts: [{ messageID: "msg-part-type", partID: "part-x", partType: "file", contentPartType: "file" }],
      },
    ])
    expect(ModelMessageDiagnostics.getModelMessageProvenance(partTypeMismatch[0]!)).toMatchObject({
      origin: "unknown",
    })

    const partCountMismatch = [
      {
        role: "assistant",
        content: [
          { type: "text", text: "a" },
          { type: "text", text: "b" },
        ],
      },
    ] as unknown as ModelMessage[]
    ModelMessageDiagnostics.attachProvenance(partCountMismatch, [
      {
        role: "assistant",
        messageID: "msg-part-count",
        origin: "converted",
        parts: [{ messageID: "msg-part-count", partID: "part-a", partType: "text", contentPartType: "text" }],
      },
    ])
    expect(ModelMessageDiagnostics.getModelMessageProvenance(partCountMismatch[0]!)).toMatchObject({
      origin: "unknown",
    })
  })

  test("does not throw on malformed messages and never invents attribution", () => {
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"
    const messages = [
      null,
      { role: "user", content: { invalid: true } },
      { role: "assistant", content: [null, { type: 123 }] },
      "not-a-model-message",
    ] as unknown as ModelMessage[]
    const error = new InvalidPromptError({
      prompt: {},
      message: "The messages do not match the ModelMessage[] schema.",
      cause: new TypeValidationError({
        value: messages,
        cause: {
          name: "ZodError",
          issues: [{ code: "custom", path: [], message: "pathless validation failure" }],
        },
      }),
    })

    const report = ModelMessageDiagnostics.diagnoseInvalidPrompt(error, messages, context)
    expect(report).toBeDefined()
    expect(report!.errorName).not.toBe("diagnostic-failed")
    for (const issue of report!.issues) {
      expect(issue.messageID).toBe("-")
      expect(issue.partID).toBe("-")
      expect(issue.source).not.toBe("converted")
    }
    expect(report!.issues.find((issue) => issue.messageIndex === 0)).toMatchObject({
      expectedType: "object",
      actualType: "null",
      source: "unknown",
    })
    expect(report!.issues.find((issue) => issue.messageIndex === 3)).toMatchObject({
      expectedType: "object",
      actualType: "string",
      source: "unknown",
    })
  })

  test("redacts unsafe dynamic paths and never emits raw SDK error/issue text", async () => {
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"
    const messages = [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "TOP_SECRET_PROMPT_123",
            providerOptions: { "sk-SECRET_API_KEY_1234567890": true },
          },
          {
            type: "file",
            data: "data:image/png;base64,SECRET_BASE64_123",
            mediaType: "image/png",
          },
        ],
      },
    ] as unknown as ModelMessage[]
    ModelMessageDiagnostics.attachProvenance(messages, [
      {
        role: "user",
        messageID: "msg-user",
        origin: "converted",
        parts: [
          { messageID: "msg-user", partID: "part-text", partType: "text", contentPartType: "text" },
          {
            messageID: "msg-user",
            partID: "part-file",
            partType: "file",
            mediaType: "image/png",
            contentPartType: "file",
          },
        ],
      },
    ])

    const error = await capturePromptError(messages)
    const report = ModelMessageDiagnostics.diagnoseInvalidPrompt(error, messages, context)
    expect(report).toBeDefined()
    const text = JSON.stringify(report)
    expect(text).toMatch(/providerOptions\.dynamic:[0-9a-f]{8}/)
    expect(text).not.toContain("sk-SECRET")
    expect(text).not.toContain("TOP_SECRET_PROMPT_123")
    expect(text).not.toContain("SECRET_BASE64_123")
    expect(text).not.toContain("data:image/png")
    expect(report!.issues[0]).not.toHaveProperty("issueMessage")
    expect(report!.issues[0]).not.toHaveProperty("errorMessage")
    expect(report!).not.toHaveProperty("errorMessage")
    expect(report!).not.toHaveProperty("causeContext")
  })

  test("caps emitted issues and reports truncation", () => {
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"
    const messages = Array.from({ length: 25 }, (_, index) => ({
      role: "user",
      content: [{ type: "text", text: `message-${index}`, providerOptions: { octo: true } }],
    })) as unknown as ModelMessage[]
    const error = new InvalidPromptError({
      prompt: {},
      message: "The messages do not match the ModelMessage[] schema.",
      cause: new TypeValidationError({
        value: messages,
        cause: {
          name: "ZodError",
          issues: [{ code: "custom", path: [], message: "pathless validation failure" }],
        },
      }),
    })

    const report = ModelMessageDiagnostics.diagnoseInvalidPrompt(error, messages, context)
    expect(report).toBeDefined()
    expect(report!.issueCount).toBe(25)
    expect(report!.issues.length).toBe(20)
    expect(report!.issuesTruncated).toBe(true)
  })

  test("diagnostic switch does not change the messages sent to the model", async () => {
    delete process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG
    const off = await MessageV2.toModelMessages(flatMetadataInput(), model)
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"
    const on = await MessageV2.toModelMessages(flatMetadataInput(), model)
    expect(on).toStrictEqual(off)
  })
})

describe("session.model-message-diagnostics synthetic message provenance", () => {
  test("keeps synthetic media messages and their source parts attributable", async () => {
    process.env.OCTO_MODEL_MESSAGE_SCHEMA_DIAG = "1"
    const noMediaToolResults: Provider.Model = {
      ...model,
      api: { ...model.api, npm: "custom-provider" },
    }
    const input: MessageV2.WithParts[] = [
      {
        info: userInfo("msg-user"),
        parts: [
          { ...basePart("msg-user", "part-user"), type: "text", text: "show image" },
        ] as MessageV2.Part[],
      },
      {
        info: assistantInfo("msg-assistant", "msg-user"),
        parts: [
          {
            ...basePart("msg-assistant", "part-tool"),
            type: "tool",
            callID: "call-media",
            tool: "read",
            state: {
              status: "completed",
              input: {},
              output: "image read",
              title: "Read",
              metadata: {},
              time: { start: 0, end: 1 },
              attachments: [
                {
                  ...basePart("msg-assistant", "part-media"),
                  type: "file",
                  mime: "image/png",
                  filename: "shot.png",
                  url: "data:image/png;base64,AAAA",
                },
              ],
            },
          },
        ] as MessageV2.Part[],
      },
    ]

    const converted = await MessageV2.toModelMessages(input, noMediaToolResults)
    expect(converted).toHaveLength(4)
    const synthetic = ModelMessageDiagnostics.getModelMessageProvenance(converted[3]!)
    expect(synthetic).toMatchObject({
      role: "user",
      messageID: "msg-assistant",
      synthetic: true,
      origin: "converted",
    })
    expect(synthetic?.syntheticMessageID).toBeDefined()
    expect(synthetic?.syntheticMessageID).not.toBe("msg-assistant")
    expect(synthetic?.parts[0]).toMatchObject({ partType: "synthetic", contentPartType: "text" })
    expect(synthetic?.parts[1]).toMatchObject({
      messageID: "msg-assistant",
      partID: "part-media",
      partType: "file",
      contentPartType: "file",
      mediaType: "image/png",
    })
  })
})
