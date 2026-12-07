import { describe, expect, test } from "bun:test"
import {
  cycleModelVariant,
  getConfiguredAgentVariant,
  getModelRequest,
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

  test("does not present a model default as reasoning disabled", () => {
    expect(getReasoningLabel(undefined)).toBe("默认")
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
    expect(getModelRequest({ providerID: "other", modelID: "other-model", variant }).variant).toBe("high")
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

  test("lets an explicit default override the configured variant", () => {
    const value = resolveModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: null,
      configured: "xhigh",
    })

    expect(value).toBeUndefined()
  })

  test("cycles from configured variant to next", () => {
    const value = cycleModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: undefined,
      configured: "high",
    })

    expect(value).toBe("xhigh")
  })

  test("wraps from configured last variant to first", () => {
    const value = cycleModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: undefined,
      configured: "xhigh",
    })

    expect(value).toBe("low")
  })

  test("cycles from an explicit default to the first variant", () => {
    const value = cycleModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: null,
      configured: "xhigh",
    })

    expect(value).toBe("low")
  })
})
