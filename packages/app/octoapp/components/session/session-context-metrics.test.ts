import { describe, expect, test } from "bun:test"
import type { AssistantMessage, Message } from "@opencode-ai/sdk/v2/client"
import {
  getOffVariantNotice,
  getSessionContextMetrics,
  isContextEstimateForMessage,
  isContextEstimateForModel,
  resolveContextEstimateModel,
  selectContextEstimateModel,
  variantNoticeKey,
} from "./session-context-metrics"

const assistant = (
  id: string,
  tokens: { input: number; output: number; reasoning: number; read: number; write: number },
  cost: number,
  providerID = "openai",
  modelID = "gpt-4.1",
) => {
  return {
    id,
    role: "assistant",
    providerID,
    modelID,
    cost,
    tokens: {
      input: tokens.input,
      output: tokens.output,
      reasoning: tokens.reasoning,
      cache: {
        read: tokens.read,
        write: tokens.write,
      },
    },
    time: { created: 1 },
  } as unknown as Message
}

const user = (id: string) => {
  return {
    id,
    role: "user",
    cost: 0,
    time: { created: 1 },
  } as unknown as Message
}

describe("getSessionContextMetrics", () => {
  test("computes context usage from input and cache tokens", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 0, output: 0, reasoning: 0, read: 0, write: 0 }, 0.5),
      assistant("a2", { input: 300, output: 100, reasoning: 50, read: 25, write: 25 }, 1.25),
    ]
    const providers = [
      {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4.1": {
            name: "GPT-4.1",
            limit: { context: 1000 },
          },
        },
      },
    ]

    const metrics = getSessionContextMetrics(messages, providers)

    expect(metrics.totalCost).toBe(1.75)
    expect(metrics.context?.message.id).toBe("a2")
    expect(metrics.context?.total).toBe(350)
    expect(metrics.context?.usage).toBe(35)
    expect(metrics.context?.providerLabel).toBe("OpenAI")
    expect(metrics.context?.modelLabel).toBe("GPT-4.1")
  })

  test("preserves fallback labels and null usage when model metadata is missing", () => {
    const messages = [assistant("a1", { input: 40, output: 10, reasoning: 0, read: 0, write: 0 }, 0.1, "p-1", "m-1")]
    const providers = [{ id: "p-1", models: {} }]

    const metrics = getSessionContextMetrics(messages, providers)

    expect(metrics.context?.providerLabel).toBe("p-1")
    expect(metrics.context?.modelLabel).toBe("m-1")
    expect(metrics.context?.limit).toBeUndefined()
    expect(metrics.context?.usage).toBeNull()
  })

  test("uses the model context limit instead of the output limit", () => {
    const messages = [assistant("a1", { input: 28_000, output: 4_000, reasoning: 0, read: 0, write: 0 }, 0.1)]
    const providers = [
      {
        id: "openai",
        models: {
          "gpt-4.1": {
            limit: { context: 64_000, output: 128_000 },
          },
        },
      },
    ]

    const metrics = getSessionContextMetrics(messages, providers)

    expect(metrics.context?.limit).toBe(64_000)
    expect(metrics.context?.usage).toBe(44)
  })

  test("uses the model input limit when it is smaller than the context limit", () => {
    const messages = [assistant("a1", { input: 54_400, output: 20_000, reasoning: 0, read: 0, write: 0 }, 0.1)]
    const providers = [
      {
        id: "openai",
        models: {
          "gpt-4.1": {
            limit: { context: 128_000, input: 64_000 },
          },
        },
      },
    ]

    const metrics = getSessionContextMetrics(messages, providers)

    expect(metrics.context?.limit).toBe(64_000)
    expect(metrics.context?.usage).toBe(85)
  })

  test("recomputes when message array is mutated in place", () => {
    const messages = [assistant("a1", { input: 10, output: 10, reasoning: 10, read: 10, write: 10 }, 0.25)]
    const providers = [{ id: "openai", models: {} }]

    const one = getSessionContextMetrics(messages, providers)
    messages.push(assistant("a2", { input: 100, output: 20, reasoning: 0, read: 0, write: 0 }, 0.75))
    const two = getSessionContextMetrics(messages, providers)

    expect(one.context?.message.id).toBe("a1")
    expect(two.context?.message.id).toBe("a2")
    expect(two.totalCost).toBe(1)
  })

  test("returns empty metrics when inputs are undefined", () => {
    const metrics = getSessionContextMetrics(undefined, undefined)

    expect(metrics.totalCost).toBe(0)
    expect(metrics.context).toBeUndefined()
  })
})

describe("isContextEstimateForModel", () => {
  test("only accepts an estimate produced for the selected model", () => {
    const estimate = { providerID: "openai", modelID: "gpt-4.1" }

    expect(isContextEstimateForModel(estimate, { modelID: "gpt-4.1", providerID: "openai" })).toBe(true)
    expect(isContextEstimateForModel(estimate, { modelID: "gpt-4.2", providerID: "openai" })).toBe(false)
    expect(isContextEstimateForModel(estimate, { modelID: "gpt-4.1", providerID: "other" })).toBe(false)
    expect(isContextEstimateForModel(undefined, { modelID: "gpt-4.1", providerID: "openai" })).toBe(false)
  })
})

describe("isContextEstimateForMessage", () => {
  test("rejects an estimate from an earlier compaction in the same session", () => {
    const estimate = { messageID: "old-compaction" }

    expect(isContextEstimateForMessage(estimate, "current-compaction")).toBe(false)
    expect(isContextEstimateForMessage(estimate, "old-compaction")).toBe(true)
    expect(isContextEstimateForMessage(undefined, "old-compaction")).toBe(false)
  })
})

describe("resolveContextEstimateModel", () => {
  test("uses the summary model for estimates created before model IDs were persisted", () => {
    expect(resolveContextEstimateModel({}, { providerID: "openai", modelID: "gpt-4.1" })).toEqual({
      providerID: "openai",
      modelID: "gpt-4.1",
    })
  })

  test("keeps the model explicitly stored with a new estimate", () => {
    expect(
      resolveContextEstimateModel(
        { providerID: "anthropic", modelID: "claude" },
        { providerID: "openai", modelID: "gpt-4.1" },
      ),
    ).toEqual({ providerID: "anthropic", modelID: "claude" })
  })
})

describe("selectContextEstimateModel", () => {
  test("uses the main model for the main context meter while a child session is active", () => {
    expect(
      selectContextEstimateModel({
        selected: { providerID: "anthropic", modelID: "claude" },
        main: { providerID: "openai", modelID: "gpt-4.1" },
        hasActiveChild: true,
      }),
    ).toEqual({ providerID: "openai", modelID: "gpt-4.1" })
  })

  test("uses the selected model for a normal main-session conversation", () => {
    expect(
      selectContextEstimateModel({
        selected: { providerID: "anthropic", modelID: "claude" },
        main: { providerID: "openai", modelID: "gpt-4.1" },
        hasActiveChild: false,
      }),
    ).toEqual({ providerID: "anthropic", modelID: "claude" })
  })
})

describe("getOffVariantNotice", () => {
  const noticeMessages = (requested: string | undefined, actual: string | undefined, modelID = "m") => {
    const user = {
      id: "u1",
      role: "user",
      model: { providerID: "auto", modelID: "auto", variant: requested },
    } as unknown as Message
    const assistant = {
      id: "a1",
      role: "assistant",
      parentID: "u1",
      providerID: "p",
      modelID,
      variant: actual,
    } as unknown as AssistantMessage
    return { messages: [user, assistant], assistant }
  }
  const providers = (model: Record<string, unknown>) => [
    {
      id: "p",
      models: { m: { limit: { context: 1000 }, ...model } },
    },
  ]

  test("reports unsupported Off only from the final assistant model", () => {
    const { messages, assistant } = noticeMessages("none", undefined)
    expect(
      getOffVariantNotice({
        messages,
        message: assistant,
        providers: providers({ capabilities: { reasoning: true }, variants: { high: {}, max: {} } }),
      }),
    ).toBe("off-unsupported")
  })

  test("reports model-default when Off support cannot be confirmed", () => {
    const off = noticeMessages("off", undefined)
    expect(
      getOffVariantNotice({
        messages: off.messages,
        message: off.assistant,
        providers: providers({ capabilities: { reasoning: true }, variants: {} }),
      }),
    ).toBe("model-default")
    const missing = noticeMessages("none", undefined)
    expect(
      getOffVariantNotice({
        messages: missing.messages,
        message: missing.assistant,
        providers: [{ id: "p", models: {} }],
      }),
    ).toBe("model-default")
  })

  test("shows no notice when Off was applied or the model does not reason", () => {
    for (const [actual, model] of [
      ["none", { capabilities: { reasoning: true }, variants: { none: {}, high: {} } }],
      ["off", { capabilities: { reasoning: true }, variants: { off: {} } }],
      [undefined, { capabilities: { reasoning: false }, variants: {} }],
    ] as const) {
      const { messages, assistant } = noticeMessages("none", actual)
      expect(
        getOffVariantNotice({
          messages,
          message: assistant,
          providers: providers(model),
        }),
      ).toBeUndefined()
    }
  })

  test("ignores non-Off requests and incomplete message history", () => {
    const max = noticeMessages("max", "max")
    expect(
      getOffVariantNotice({
        messages: max.messages,
        message: max.assistant,
        providers: providers({ capabilities: { reasoning: true }, variants: { high: {}, max: {} } }),
      }),
    ).toBeUndefined()
    expect(
      getOffVariantNotice({
        messages: [max.messages[1]!],
        message: max.assistant,
        providers: providers({ capabilities: { reasoning: true }, variants: { high: {} } }),
      }),
    ).toBeUndefined()
  })

  test("uses the final assistant model after failover", () => {
    const final = noticeMessages("none", undefined, "b")
    expect(
      getOffVariantNotice({
        messages: final.messages,
        message: final.assistant,
        providers: [
          {
            id: "p",
            models: {
              a: {
                limit: { context: 1000 },
                capabilities: { reasoning: true },
                variants: { none: {} },
              },
              b: {
                limit: { context: 1000 },
                capabilities: { reasoning: true },
                variants: { high: {} },
              },
            },
          },
        ],
      }),
    ).toBe("off-unsupported")
  })

  test("reports ordinary mode when a thinking request lands on a non-reasoning model", () => {
    const list = noticeMessages("max", "none")
    expect(
      getOffVariantNotice({
        messages: list.messages,
        message: list.assistant,
        providers: providers({ capabilities: { reasoning: false }, variants: {} }),
      }),
    ).toBe("thinking-unsupported")
    const onlyOff = noticeMessages("high", "none")
    expect(
      getOffVariantNotice({
        messages: onlyOff.messages,
        message: onlyOff.assistant,
        providers: providers({ capabilities: { reasoning: true }, variants: { none: {} } }),
      }),
    ).toBe("thinking-unsupported")
  })

  test("shows no thinking notice when the final model supports thinking", () => {
    for (const variants of [{}, { high: {} }, { none: {}, high: {} }]) {
      const list = noticeMessages("max", "high")
      expect(
        getOffVariantNotice({
          messages: list.messages,
          message: list.assistant,
          providers: providers({ capabilities: { reasoning: true }, variants }),
        }),
      ).toBeUndefined()
    }
  })

  test("maps notices to the corresponding i18n keys", () => {
    expect(variantNoticeKey("off-unsupported")).toBe("context.variant.offUnsupported")
    expect(variantNoticeKey("thinking-unsupported")).toBe("context.variant.thinkingUnsupported")
    expect(variantNoticeKey("model-default")).toBe("context.variant.modelDefault")
  })
})
