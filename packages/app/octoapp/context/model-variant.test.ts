import { describe, expect, test } from "bun:test"
import {
  cycleModelVariant,
  getConfiguredAgentVariant,
  getModelRequest,
  getModelVariantPreference,
  getReasoningLabel,
  getReasoningOptions,
  resolveModelVariant,
} from "./model-variant"

describe("model variant", () => {
  test("maps menu choices only to variants advertised by the model", () => {
    expect(getReasoningOptions(["none", "low", "medium", "high", "xhigh"])).toEqual([
      { label: "Off", variant: "none" },
      { label: "Low", variant: "low" },
      { label: "High", variant: "high" },
      { label: "Max", variant: "xhigh" },
    ])
    expect(getReasoningOptions(["high", "max", "xhigh"])).toEqual([
      { label: "High", variant: "high" },
      { label: "Max", variant: "max" },
    ])
    expect(getReasoningOptions([])).toEqual([])
  })

  test("does not render unconfigured reasoning levels for an Off/High model", () => {
    expect(getReasoningOptions(["none", "high"])).toEqual([
      { label: "Off", variant: "none" },
      { label: "High", variant: "high" },
    ])
  })

  test("never displays an unspecified default reasoning level", () => {
    expect(getReasoningLabel(undefined)).toBe("不可调节")
    expect(getReasoningLabel("none")).toBe("Off")
    expect(getReasoningLabel("off")).toBe("Off")
    expect(getReasoningLabel("xhigh")).toBe("Max")
    expect(getReasoningLabel("max")).toBe("Max")
    expect(getReasoningLabel("medium")).toBe("Medium")
  })

  test("sends an explicit Off variant instead of falling back to the agent effort", () => {
    const option = getReasoningOptions(["none", "low", "high"]).find((item) => item.label === "Off")!
    const variant = resolveModelVariant({
      variants: ["none", "low", "high"],
      selected: option.variant,
      configured: "high",
    })
    expect(getModelRequest({ providerID: "provider", modelID: "model", variant })).toEqual({
      model: { providerID: "provider", modelID: "model" },
      variant: "none",
    })
  })

  test("falls back when the next model does not support the previous effort", () => {
    const variant = resolveModelVariant({ variants: ["high", "max"], selected: "xhigh", configured: "high" })
    expect(getModelRequest({ providerID: "other", modelID: "other-model", variant }).variant).toBe("max")
    expect(resolveModelVariant({ variants: [], selected: "xhigh", configured: undefined })).toBeUndefined()
  })

  test("captures request effort before the selection is changed", () => {
    const selection = { providerID: "provider", modelID: "model", variant: "high" }
    const request = getModelRequest(selection)
    selection.variant = "low"
    expect(request).toEqual({ model: { providerID: "provider", modelID: "model" }, variant: "high" })
    expect(getModelRequest(undefined)).toEqual({ model: undefined, variant: undefined })
  })

  test("resolves configured agent variant when model matches", () => {
    const value = getConfiguredAgentVariant({
      agent: {
        model: { providerID: "openai", modelID: "gpt-5.2" },
        variant: "xhigh",
      },
      model: {
        providerID: "openai",
        modelID: "gpt-5.2",
        variants: { low: {}, high: {}, xhigh: {} },
      },
    })

    expect(value).toBe("xhigh")
  })

  test("ignores configured variant when model does not match", () => {
    const value = getConfiguredAgentVariant({
      agent: {
        model: { providerID: "openai", modelID: "gpt-5.2" },
        variant: "xhigh",
      },
      model: {
        providerID: "anthropic",
        modelID: "claude-sonnet-4",
        variants: { low: {}, high: {}, xhigh: {} },
      },
    })

    expect(value).toBeUndefined()
  })

  test("prefers selected variant over configured variant", () => {
    const value = resolveModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: "high",
      configured: "xhigh",
    })

    expect(value).toBe("high")
  })

  test("uses the lowest available level when Off is unavailable instead of the agent default", () => {
    const value = resolveModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: null,
      configured: "xhigh",
    })

    expect(value).toBe("low")
  })

  test("cycles from the effective lowest level without using an agent default", () => {
    const value = cycleModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: undefined,
      configured: "high",
    })

    expect(value).toBe("high")
  })

  test("wraps from the selected last variant to first without an unspecified default", () => {
    const value = cycleModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: "xhigh",
      configured: "xhigh",
    })

    expect(value).toBe("low")
  })

  test("cycles from Off fallback to the next available variant", () => {
    const value = cycleModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: null,
      configured: "xhigh",
    })

    expect(value).toBe("high")
  })

  test("new conversations use Off regardless of agent configuration", () => {
    const preference = getModelVariantPreference(undefined, undefined)
    expect(preference).toBe("none")
    expect(
      resolveModelVariant({ variants: ["max", "high", "none", "low"], selected: preference, configured: "max" }),
    ).toBe("none")
    expect(resolveModelVariant({ variants: ["low", "off", "high"], selected: preference })).toBe("off")
  })

  test("finds the nearest level deterministically and prefers lower effort on a tie", () => {
    expect(resolveModelVariant({ variants: ["max", "low"], selected: "high" })).toBe("low")
    expect(resolveModelVariant({ variants: ["high", "max"], selected: "none" })).toBe("high")
    expect(resolveModelVariant({ variants: ["none", "high"], selected: "low" })).toBe("none")
    expect(resolveModelVariant({ variants: ["high", "max"], selected: "xhigh" })).toBe("max")
    expect(resolveModelVariant({ variants: ["low", "high", "max"], selected: "off" })).toBe("low")
  })

  test("model fallback preserves the original preference when switching back", () => {
    const preference = getModelVariantPreference("max", undefined)
    expect(resolveModelVariant({ variants: ["none", "high", "max"], selected: preference })).toBe("max")
    expect(resolveModelVariant({ variants: ["none", "low"], selected: preference })).toBe("low")
    expect(resolveModelVariant({ variants: [], selected: preference })).toBeUndefined()
    expect(resolveModelVariant({ variants: ["none", "high", "max"], selected: preference })).toBe("max")
    // Explicit model preferences win over the last choice made on another model.
    expect(getModelVariantPreference("max", "low")).toBe("max")
    expect(getModelVariantPreference(undefined, "low")).toBe("low")
    expect(getModelVariantPreference(undefined, "max")).toBe("max")
  })
})
