import { describe, expect, test } from "bun:test"
import type { Provider } from "../../src/provider/provider"
import { FALLBACK_CONTEXT_WINDOW, toModelInfo, toModelMessages } from "../../src/runtime/model-bridge"

const model = (context: number) =>
  ({
    id: "glm-5.3",
    providerID: "alibaba-cn",
    name: "GLM-5.3",
    capabilities: { attachment: false, reasoning: false, toolcall: true, temperature: true },
    limit: { context, input: 0, output: 0 },
  }) as unknown as Provider.Model

describe("model catalog advertised to DSH", () => {
  test("keeps a declared context window", () => {
    expect(toModelInfo(model(200_000)).contextWindow).toBe(200_000)
  })

  // DSH answers "no context capacity for <model>" and fails the turn before its
  // first step when the adapter model has no context window, so a hand-written
  // model without `limit` must still be advertised with one.
  test("falls back to a usable context window when the model declares none", () => {
    expect(toModelInfo(model(0)).contextWindow).toBe(FALLBACK_CONTEXT_WINDOW)
  })
})

describe("image content handed to the provider (M9-12)", () => {
  const userMessage = (block: unknown) => [{ role: "user", content: [block] }]

  test("an inlined attachment becomes an image part", () => {
    const messages = toModelMessages(
      userMessage({
        type: "image",
        attachment: { attachmentId: "att-1", mediaType: "image/png", bytes: 12, dataUrl: "data:image/png;base64,AAAA" },
      }),
    )
    expect(messages).toHaveLength(1)
    expect(messages[0]!.content).toEqual([{ type: "image", image: "data:image/png;base64,AAAA" }])
  })

  // DSH's `ImageBlock.attachment` is an `ImageAttachmentRef` with no `dataUrl`
  // and no `url`. Dropping it silently is what made an image prompt look like
  // a prompt without an image; the model is told instead.
  test("a reference that was not inlined becomes explicit text, never nothing", () => {
    const messages = toModelMessages(
      userMessage({ type: "image", attachment: { attachmentId: "att-2", mediaType: "image/png", bytes: 42, name: "probe.png" } }),
    )
    expect(messages).toHaveLength(1)
    const content = messages[0]!.content as Array<Record<string, unknown>>
    expect(content).toHaveLength(1)
    expect(content[0]!.type).toBe("text")
    expect(String(content[0]!.text)).toContain("probe.png")
    expect(String(content[0]!.text)).toContain("not sent to the model")
  })
})
