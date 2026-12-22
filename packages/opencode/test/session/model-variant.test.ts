import { expect, test } from "bun:test"
import {
  isThinkingVariant,
  resolveAutoVariant,
  resolveModelVariant,
  supportsOff,
  supportsThinking,
  supportsVariant,
} from "../../src/session/model-variant"

test("keeps a supported reasoning variant unchanged", () => {
  expect(resolveModelVariant({ low: {}, high: {} }, "high")).toBe("high")
})

test("falls back to the nearest supported level, preferring lower on ties", () => {
  expect(resolveModelVariant({ low: {}, max: {} }, "high")).toBe("low")
  expect(resolveModelVariant({ none: {}, high: {} }, "low")).toBe("high")
  expect(resolveModelVariant({ high: {}, max: {} }, "xhigh")).toBe("max")
  expect(resolveModelVariant({ none: {}, low: {}, high: {} }, "max")).toBe("high")
  expect(resolveModelVariant({ none: {} }, "high")).toBeUndefined()
})

test("Off is matched only against explicit off variants and never upgraded by distance", () => {
  expect(resolveModelVariant({ none: {}, high: {} }, "none")).toBe("none")
  expect(resolveModelVariant({ off: {}, high: {} }, "off")).toBe("off")
  expect(resolveModelVariant({ off: {}, high: {} }, "none")).toBe("off")
  expect(resolveModelVariant({ high: {}, max: {} }, "none")).toBeUndefined()
  expect(resolveModelVariant({ high: {}, max: {} }, "off")).toBeUndefined()
  expect(resolveModelVariant({}, "none")).toBeUndefined()
})

test("returns undefined when no variant can be matched", () => {
  expect(resolveModelVariant({}, "high")).toBeUndefined()
  expect(resolveModelVariant({ custom: {} }, "high")).toBeUndefined()
  expect(resolveModelVariant({ low: {} }, undefined)).toBeUndefined()
})

test("detects models that can actually disable thinking", () => {
  const nonReasoning = { capabilities: { reasoning: false } }
  expect(supportsOff(nonReasoning)).toBe(true)
  expect(supportsOff({ capabilities: { reasoning: true }, variants: { none: {} } })).toBe(true)
  expect(supportsOff({ capabilities: { reasoning: true }, variants: { off: {} } })).toBe(true)
  expect(supportsOff({ capabilities: { reasoning: true }, variants: { high: {}, max: {} } })).toBe(false)
  expect(supportsOff({ capabilities: { reasoning: true } })).toBe(false)
  expect(supportsVariant({ capabilities: { reasoning: true }, variants: { high: {} } }, "high")).toBe(true)
  expect(supportsVariant({ capabilities: { reasoning: true }, variants: { high: {} } }, "max")).toBe(false)
  expect(supportsVariant({ capabilities: { reasoning: true }, variants: { xhigh: {} } }, "max")).toBe(true)
})

test("detects whether a model can think without treating Off-only variants as thinking", () => {
  expect(supportsThinking({ capabilities: { reasoning: false } })).toBe(false)
  expect(supportsThinking({ capabilities: { reasoning: true } })).toBe(true)
  expect(supportsThinking({ capabilities: { reasoning: true }, variants: {} })).toBe(true)
  expect(supportsThinking({ capabilities: { reasoning: true }, variants: { none: {}, off: {} } })).toBe(false)
  expect(supportsThinking({ capabilities: { reasoning: true }, variants: { none: {}, high: {} } })).toBe(true)
  expect(supportsThinking({ capabilities: { reasoning: false }, variants: { high: {} } })).toBe(true)
  expect(isThinkingVariant("low")).toBe(true)
  expect(isThinkingVariant("max")).toBe(true)
  expect(isThinkingVariant("none")).toBe(false)
  expect(isThinkingVariant("off")).toBe(false)
  expect(isThinkingVariant(undefined)).toBe(false)
})

test("Auto resolves the effective variant without pretending Off was applied", () => {
  const reasoning = { capabilities: { reasoning: true } }
  const nonReasoning = { capabilities: { reasoning: false } }
  expect(resolveAutoVariant({ ...reasoning, variants: { none: {}, high: {} } }, "none")).toBe("none")
  expect(resolveAutoVariant({ ...reasoning, variants: { high: {}, max: {} } }, "none")).toBeUndefined()
  expect(resolveAutoVariant(reasoning, "none")).toBeUndefined()
  expect(resolveAutoVariant({ ...reasoning, variants: { max: {} } }, "max")).toBe("max")
  expect(resolveAutoVariant({ ...reasoning, variants: { high: {} } }, "max")).toBe("high")
  expect(resolveAutoVariant(nonReasoning, "none")).toBe("none")
  expect(resolveAutoVariant(nonReasoning, "high")).toBe("none")
  expect(resolveAutoVariant(reasoning, "high")).toBeUndefined()
})
