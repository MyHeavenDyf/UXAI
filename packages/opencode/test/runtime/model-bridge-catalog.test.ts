import { describe, expect, test } from "bun:test"
import type { Provider } from "../../src/provider/provider"
import { FALLBACK_CONTEXT_WINDOW, toModelInfo } from "../../src/runtime/model-bridge"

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
