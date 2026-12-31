import { describe, expect, test } from "bun:test"
import { estimateRequestInputTokens, stepInputTokens } from "../../src/runtime/model-bridge"

/**
 * Drift diagnostics for the DSH model bridge.
 *
 * The 2026-12-31 context-overflow incident had DSH's token meter far below the
 * provider's 1,048,568 tokens, because inlined images were priced as JSON
 * attachment references. These two helpers make such a gap visible per request
 * (a warning when the estimate and the provider disagree by more than 25%).
 */
describe("request input-token estimate", () => {
  test("an inlined image is priced as the base64 text the request carries", () => {
    const dataUrl = `data:image/png;base64,${"A".repeat(688_016)}`
    const estimate = estimateRequestInputTokens([
      { role: "system", content: "x".repeat(400) },
      { role: "user", content: [{ type: "text", text: "hello" }, { type: "image", image: dataUrl }] },
    ])
    expect(estimate.images).toBe(1)
    expect(estimate.imageChars).toBe(dataUrl.length)
    expect(estimate.tokens).toBe(Math.ceil(estimate.textChars / 4) + Math.ceil(dataUrl.length * 0.7))
    // The image dominates: a 516 KB screenshot is worth ~480k tokens on a
    // text-billed route, which a reference-priced meter reported as ~tens.
    expect(estimate.tokens).toBeGreaterThan(480_000)
  })

  test("plain text messages are estimated by length", () => {
    const estimate = estimateRequestInputTokens([
      { role: "user", content: "x".repeat(400) },
      { role: "assistant", content: [{ type: "text", text: "y".repeat(200) }] },
    ])
    expect(estimate.images).toBe(0)
    expect(estimate.tokens).toBeGreaterThan(100)
    expect(estimate.tokens).toBeLessThan(400)
  })

  test("provider input tokens are read from a finished step only", () => {
    expect(stepInputTokens({ type: "finish-step", usage: { inputTokens: 864_825 } })).toBe(864_825)
    expect(stepInputTokens({ type: "finish-step", usage: { promptTokens: 12 } })).toBe(12)
    expect(stepInputTokens({ type: "finish", usage: { inputTokens: 5 } })).toBeUndefined()
    expect(stepInputTokens({ type: "finish-step", usage: {} })).toBeUndefined()
    expect(stepInputTokens({ type: "finish-step", usage: { inputTokens: 0 } })).toBeUndefined()
  })
})
