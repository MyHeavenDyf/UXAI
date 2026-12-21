import { expect, test } from "bun:test"
import { resolveModelVariant } from "../../src/session/model-variant"

test("keeps a supported reasoning variant unchanged", () => {
  expect(resolveModelVariant({ low: {}, high: {} }, "high")).toBe("high")
})

test("falls back to the nearest supported level, preferring lower on ties", () => {
  expect(resolveModelVariant({ low: {}, max: {} }, "high")).toBe("low")
  expect(resolveModelVariant({ none: {}, high: {} }, "low")).toBe("none")
  expect(resolveModelVariant({ high: {}, max: {} }, "xhigh")).toBe("max")
})

test("returns undefined when no variant can be matched", () => {
  expect(resolveModelVariant({}, "high")).toBeUndefined()
  expect(resolveModelVariant({ custom: {} }, "high")).toBeUndefined()
  expect(resolveModelVariant({ low: {} }, undefined)).toBeUndefined()
})
