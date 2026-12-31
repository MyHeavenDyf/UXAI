import { describe, expect, test } from "bun:test"
import { pruneThresholdChars, resolveCompactionPolicy, toolClipCapTokens } from "../../src/runtime/compaction-policy"
import { tmpdir } from "../fixture/fixture"

const provider = {
  "octo-policy": {
    npm: "@ai-sdk/openai-compatible",
    name: "Octo Policy",
    options: { baseURL: "http://127.0.0.1:1/v1", apiKey: "policy-key" },
    models: {
      // An input cap below the context window: the in-tree line follows the cap.
      "m-input": { name: "M Input", limit: { context: 200_000, input: 150_000, output: 8_000 } },
      "m-context": { name: "M Context", limit: { context: 128_000, output: 8_000 } },
      // Too small for the minimum tail: DSH would refuse the policy.
      "m-tiny": { name: "M Tiny", limit: { context: 4_000, output: 1_000 } },
      // The minimum tail does not fit below the pressure line at all.
      "m-smaller": { name: "M Smaller", limit: { context: 2_000, output: 500 } },
    },
  },
}

describe("the workspace compaction policy on DSH's compaction-basic surface", () => {
  test("maps the in-tree pressure line and tail budget per model", async () => {
    await using tmp = await tmpdir({ config: { provider } })
    const policy = await resolveCompactionPolicy(tmp.path, ["octo-policy"])
    expect(policy).toMatchObject({ thresholdRatio: 0.85, retainRatio: 0.2125, headroomTokens: 0, auto: true })
    const policies = (policy as { modelPolicies?: Array<Record<string, unknown>> }).modelPolicies ?? []
    expect(policies).toEqual([
      // usable = 128k × 0.85 = 108.8k of a 128k window; tail = clamp(27.2k) = 15k.
      { provider: "octo-policy", model: "m-context", thresholdRatio: 0.85, retainTokens: 15_000 },
      // usable = 150k × 0.85 = 127.5k of a 200k window; tail = clamp(127.5k × 0.25) = 15k.
      { provider: "octo-policy", model: "m-input", thresholdRatio: 0.6375, retainTokens: 15_000 },
      // usable = 4k × 0.85 = 3.4k, above the 2k minimum tail even with the
      // model's whole output limit reserved.
      { provider: "octo-policy", model: "m-tiny", thresholdRatio: 0.85, retainTokens: 2_000 },
    ])
  })

  test("honors compaction.reserved, preserve_recent_tokens and auto", async () => {
    await using tmp = await tmpdir({
      config: { provider, compaction: { reserved: 20_000, preserve_recent_tokens: 4_000, auto: false } },
    })
    const policy = await resolveCompactionPolicy(tmp.path, ["octo-policy"])
    expect(policy).toMatchObject({ headroomTokens: 20_000, auto: false })
    const policies = (policy as { modelPolicies?: Array<Record<string, unknown>> }).modelPolicies ?? []
    expect(policies).toEqual([
      // usable = 128k − 20k = 108k of a 128k window.
      { provider: "octo-policy", model: "m-context", thresholdRatio: 0.84375, retainTokens: 4_000, headroomTokens: 20_000 },
      // usable = 150k − 20k = 130k of a 200k window; the configured tail wins.
      { provider: "octo-policy", model: "m-input", thresholdRatio: 0.65, retainTokens: 4_000, headroomTokens: 20_000 },
    ])
  })

  test("falls back to the default policy for a provider the workspace does not know", async () => {
    await using tmp = await tmpdir({ config: { provider } })
    const policy = await resolveCompactionPolicy(tmp.path, ["octo-unknown"])
    expect(policy).toEqual({
      thresholdRatio: 0.85,
      retainRatio: 0.2125,
      headroomTokens: 0,
      compactionRetries: 2,
      maxOverflowRetries: 1,
      maxTokens: 16_000,
      auto: true,
      prune: true,
    })
  })

  test("maps the in-tree tool-output clip line onto DSH's character threshold", () => {
    expect(toolClipCapTokens(57_800)).toBe(2_890)
    expect(toolClipCapTokens(1_000)).toBe(350)
    // The smallest clip line of the workspace wins, in DSH's 4-chars-per-token unit.
    expect(pruneThresholdChars([57_800, 108_800])).toBe(2_890 * 4)
    expect(pruneThresholdChars([])).toBeUndefined()
  })

  test("honors compaction.prune and emits the pruner threshold", async () => {
    await using tmp = await tmpdir({ config: { provider } })
    const policy = await resolveCompactionPolicy(tmp.path, ["octo-policy"])
    expect(policy).toMatchObject({ prune: true, pruneThresholdChars: 350 * 4 })

    await using off = await tmpdir({ config: { provider, compaction: { prune: false } } })
    const disabled = await resolveCompactionPolicy(off.path, ["octo-policy"])
    expect(disabled).toMatchObject({ prune: false })
  })
})
