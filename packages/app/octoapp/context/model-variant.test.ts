import { describe, expect, test } from "bun:test"
import {
  cycleModelVariant,
  getAutoLabel,
  getConfiguredAgentVariant,
  getCommandRequest,
  getLegacyModelVariant,
  getModelRequest,
  getModelVariantPreference,
  getSessionVariantPreference,
  getSessionVariantMemory,
  getSessionVariantSnapshot,
  getReasoningLabel,
  getReasoningOptions,
  mergeModelVariants,
  resolveModelVariant,
} from "./model-variant"

describe("model variant", () => {
  test("Auto label stays plain until a real model is confirmed", () => {
    expect(getAutoLabel(undefined)).toBe("自动")
    expect(getAutoLabel("gpt-4o")).toBe("自动 (gpt-4o)")
  })

  test("Auto exposes the union of candidate reasoning levels", () => {
    const variants = mergeModelVariants([{ low: {}, high: {} }, { none: {}, max: {} }, undefined])
    expect(Object.keys(variants).toSorted()).toEqual(["high", "low", "max", "none"])
    expect(getReasoningOptions(Object.keys(variants))).toEqual([
      { label: "Off", variant: "none" },
      { label: "Low", variant: "low" },
      { label: "High", variant: "high" },
      { label: "Max", variant: "max" },
    ])
  })

  test("promoting a draft preserves the latest explicit effort after returning to an earlier model", () => {
    const a = { providerID: "provider", modelID: "a" }
    const b = { ...a, modelID: "b" }
    const c = { ...a, modelID: "c" }
    const draft = { model: a, variant: "low", variantByModel: { "provider/a": "high", "provider/b": "low" } }
    const promoted = {
      ...draft,
      ...getSessionVariantSnapshot(draft, getSessionVariantPreference({ model: a, state: draft })),
    }
    expect(promoted.variant).toBe("low")
    expect(getSessionVariantPreference({ model: a, state: promoted })).toBe("high")
    expect(getSessionVariantPreference({ model: b, state: promoted })).toBe("low")
    expect(getSessionVariantPreference({ model: c, state: promoted })).toBe("low")
    expect(getSessionVariantSnapshot({ ...draft, variant: null }, "high").variant).toBe("none")
    expect(getSessionVariantSnapshot(undefined, "max").variant).toBe("max")
  })

  test("inherited efforts do not become explicit model preferences", () => {
    const a = { providerID: "provider", modelID: "a" }
    const b = { ...a, modelID: "b" }
    const c = { ...a, modelID: "c" }
    const initial = { model: a, variant: "high", variantByModel: { "provider/a": "high" } }
    const switchedB = { ...initial, model: b, variantByModel: getSessionVariantMemory(initial) }
    const switchedC = { ...switchedB, model: c, variantByModel: getSessionVariantMemory(switchedB) }
    const changed = {
      ...switchedC,
      variant: "low",
      variantByModel: { ...getSessionVariantMemory(switchedC), "provider/c": "low" },
    }
    expect(getSessionVariantPreference({ model: b, state: changed })).toBe("low")
    expect(getSessionVariantPreference({ model: a, state: changed })).toBe("high")
    expect(getSessionVariantMemory(changed)).toEqual({ "provider/a": "high", "provider/c": "low" })
    expect(getSessionVariantMemory({ ...initial, variantByModel: {} })).toEqual({})
  })

  test("seeds old model memory before switching models and choosing another effort", () => {
    const a = { providerID: "provider", modelID: "a" }
    const b = { ...a, modelID: "b" }
    const old = { model: a, variant: "high" }
    const switched = { ...old, model: b, variantByModel: getSessionVariantMemory(old) }
    const changed = {
      ...switched,
      variant: "low",
      variantByModel: { ...getSessionVariantMemory(switched), "provider/b": "low" },
    }
    expect(getSessionVariantPreference({ model: a, state: changed })).toBe("high")
    expect(getSessionVariantPreference({ model: b, state: changed })).toBe("low")
    expect(getSessionVariantMemory(old)).toEqual({ "provider/a": "high" })
    expect(getSessionVariantMemory({ ...old, variantByModel: { "provider/a": "max" } })).toEqual({
      "provider/a": "max",
    })
    expect(getSessionVariantMemory({ model: { ...a, variant: "high" }, variant: null })).toEqual({
      "provider/a": "none",
    })
    expect(getSessionVariantMemory({ model: { ...a, variant: "high" } })).toEqual({ "provider/a": "high" })
  })

  test("sessions keep independent preferences even for the same model", () => {
    const model = { providerID: "provider", modelID: "model" }
    const a = { variant: "high", variantByModel: { "provider/model": "high" } }
    const b = { variant: "none", variantByModel: { "provider/model": "none" } }
    expect(getSessionVariantPreference({ model, state: a, fallback: "none" })).toBe("high")
    expect(getSessionVariantPreference({ model, state: b, fallback: "high" })).toBe("none")
    expect(getSessionVariantPreference({ model, state: a, fallback: "max" })).toBe("high")
    expect(getSessionVariantPreference({ model, state: JSON.parse(JSON.stringify(a)), fallback: "low" })).toBe("high")
  })

  test("session model fallback does not overwrite that session's original model choice", () => {
    const model = { providerID: "provider", modelID: "a" }
    const other = { ...model, modelID: "b" }
    const state = { variant: "max", variantByModel: { "provider/a": "max" } }
    const preference = getSessionVariantPreference({ model: other, state, fallback: "none" })
    expect(resolveModelVariant({ variants: ["none", "high"], selected: preference })).toBe("high")
    expect(getSessionVariantPreference({ model, state, fallback: "low" })).toBe("max")
    const changed = { variant: "low", variantByModel: { ...state.variantByModel, "provider/b": "low" } }
    expect(getSessionVariantPreference({ model, state: changed, fallback: "none" })).toBe("max")
    expect(getSessionVariantPreference({ model: other, state: changed, fallback: "max" })).toBe("low")
  })

  test("legacy session selections and explicit Off take precedence over global defaults", () => {
    const model = { providerID: "provider", modelID: "model" }
    expect(getSessionVariantPreference({ model, state: { variant: "high" }, fallback: "none" })).toBe("high")
    expect(getSessionVariantPreference({ model, state: { variant: null }, fallback: "max" })).toBe("none")
    expect(
      getSessionVariantPreference({ model, state: { model: { ...model, variant: "low" } }, fallback: "high" }),
    ).toBe("low")
    expect(getSessionVariantPreference({ model })).toBe("none")
  })

  test("migrating one model does not block the next model's old preference", () => {
    const a = { providerID: "provider", modelID: "a" }
    const b = { providerID: "provider", modelID: "b" }
    const first = getLegacyModelVariant({ current: a, saved: a, variant: "high" })
    expect(first).toBe("high")
    const second = getLegacyModelVariant({
      current: b,
      saved: b,
      variant: "low",
      previousPreference: first,
      previousPreferenceIsLegacy: true,
    })
    expect(second).toBe("low")
    expect(getModelVariantPreference(second, first)).toBe("low")
    expect(getModelVariantPreference(first, second)).toBe("high")
    expect(
      getLegacyModelVariant({
        current: b,
        saved: b,
        variant: "low",
        previousPreference: "max",
        previousPreferenceIsLegacy: false,
      }),
    ).toBeUndefined()
    expect(
      getLegacyModelVariant({
        current: b,
        saved: b,
        variant: "low",
        modelPreference: "none",
        previousPreference: first,
        previousPreferenceIsLegacy: true,
      }),
    ).toBeUndefined()
  })

  test("migrates an old session choice only for its matching model", () => {
    const model = { providerID: "provider", modelID: "model" }
    const migrated = getLegacyModelVariant({ current: model, saved: model, variant: "high" })
    expect(migrated).toBe("high")
    expect(getModelVariantPreference(undefined, undefined, migrated)).toBe("high")
    expect(resolveModelVariant({ variants: ["none", "high"], selected: migrated })).toBe("high")
    expect(
      getLegacyModelVariant({ current: { ...model, modelID: "other" }, saved: model, variant: "high" }),
    ).toBeUndefined()
    expect(
      getLegacyModelVariant({ current: { ...model, providerID: "other" }, saved: model, variant: "high" }),
    ).toBeUndefined()
    expect(getLegacyModelVariant({ current: model, variant: "high" })).toBeUndefined()
  })

  test("legacy migration does not overwrite new preferences or turn an old default into a choice", () => {
    const model = { providerID: "provider", modelID: "model" }
    const old = { current: model, saved: model, variant: "high" }
    expect(getLegacyModelVariant({ ...old, modelPreference: "none" })).toBeUndefined()
    expect(getLegacyModelVariant({ ...old, previousPreference: "low" })).toBeUndefined()
    expect(getLegacyModelVariant({ ...old, variant: null })).toBeUndefined()
    expect(getLegacyModelVariant({ ...old, variant: undefined })).toBeUndefined()
    expect(getLegacyModelVariant({ ...old, variant: "none" })).toBe("none")
    expect(getModelVariantPreference("none", "low", "high")).toBe("none")
    expect(getModelVariantPreference(undefined, "low", "high")).toBe("low")
  })

  test("resolution and cycling only choose levels that appear in the menu", () => {
    const variants = ["minimal", "low", "medium", "high", "xhigh"]
    expect(resolveModelVariant({ variants, selected: "none" })).toBe("low")
    expect(resolveModelVariant({ variants, selected: "medium" })).toBe("low")
    expect(resolveModelVariant({ variants, selected: "minimal" })).toBe("low")
    expect(cycleModelVariant({ variants, selected: "low" })).toBe("high")
    expect(cycleModelVariant({ variants, selected: "high" })).toBe("xhigh")
    expect(cycleModelVariant({ variants, selected: "xhigh" })).toBe("low")
    expect(resolveModelVariant({ variants: ["medium", "minimal"], selected: "none" })).toBeUndefined()
    expect(cycleModelVariant({ variants: ["medium", "minimal"], selected: "none" })).toBeUndefined()
    const menu = getReasoningOptions(variants).map((option) => option.variant)
    for (const selected of ["none", "minimal", "low", "medium", "high", "max", "xhigh"]) {
      expect(menu).toContain(resolveModelVariant({ variants, selected }))
      expect(menu).toContain(cycleModelVariant({ variants, selected }))
    }
  })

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
    expect(resolveModelVariant({ variants: ["off", "high"], selected: "none" })).toBe("off")
  })

  test("manual models keep the dev Off fallback and request behavior", () => {
    const high = resolveModelVariant({ variants: ["high", "max"], selected: "off" })
    expect(high).toBe("high")
    expect(getModelRequest({ providerID: "provider", modelID: "manual", variant: high })).toEqual({
      model: { providerID: "provider", modelID: "manual" },
      variant: "high",
    })
    expect(resolveModelVariant({ variants: ["low", "high"], selected: "none" })).toBe("low")
    expect(cycleModelVariant({ variants: ["low", "high"], selected: "none" })).toBe("high")
  })

  test("Auto keeps Off independent and never upgrades it to a thinking level", () => {
    expect(resolveModelVariant({ variants: ["none", "high", "max"], selected: "none", preserveOff: true })).toBe(
      "none",
    )
    expect(resolveModelVariant({ variants: ["off", "high"], selected: "none", preserveOff: true })).toBe("off")
    expect(resolveModelVariant({ variants: ["high", "max"], selected: "none", preserveOff: true })).toBeUndefined()
    expect(cycleModelVariant({ variants: ["none", "low", "high"], selected: "none", preserveOff: true })).toBe("low")
    expect(
      getModelRequest({
        providerID: "auto",
        modelID: "auto",
        candidates: ["provider/model"],
        variant: resolveModelVariant({
          variants: ["none", "high"],
          selected: "none",
          preserveOff: true,
        }),
      }),
    ).toEqual({
      model: { providerID: "auto", modelID: "auto", candidates: ["provider/model"] },
      variant: "none",
    })
  })

  test("Auto thinking requests never degrade to Off when a positive level exists", () => {
    expect(resolveModelVariant({ variants: ["none", "high"], selected: "low", preserveOff: true })).toBe("high")
    expect(resolveModelVariant({ variants: ["none", "low", "high"], selected: "max", preserveOff: true })).toBe(
      "high",
    )
    expect(resolveModelVariant({ variants: ["none"], selected: "low", preserveOff: true })).toBe("low")
    expect(resolveModelVariant({ variants: ["none", "high"], selected: "low" })).toBe("none")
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

  test("switching between Auto and manual models restores each remembered preference", () => {
    const manual = { providerID: "provider", modelID: "manual" }
    const auto = { providerID: "auto", modelID: "auto" }
    const state = {
      model: auto,
      variant: "none",
      variantByModel: { "provider/manual": "high", "auto/auto": "none" },
    }
    expect(getSessionVariantPreference({ model: manual, state })).toBe("high")
    expect(getSessionVariantPreference({ model: auto, state })).toBe("none")
    expect(getSessionVariantSnapshot(state, "low")).toEqual({
      variant: "none",
      variantByModel: { "provider/manual": "high", "auto/auto": "none" },
    })
  })
})

test("Auto sends the visible candidate list while manual models omit it", () => {
  expect(getModelRequest({ providerID: "auto", modelID: "auto", candidates: ["p/a", "p/b"] }).model).toEqual({
    providerID: "auto",
    modelID: "auto",
    candidates: ["p/a", "p/b"],
  })
  expect(getModelRequest({ providerID: "p", modelID: "a", candidates: ["p/b"] }).model).toEqual({
    providerID: "p",
    modelID: "a",
  })
})

test("manual model requests keep the Auto candidate scope separately", () => {
  const request = getModelRequest({
    providerID: "p",
    modelID: "a",
    variant: "high",
    autoCandidates: ["p/a", "p/b"],
  })
  expect(request).toEqual({
    model: { providerID: "p", modelID: "a" },
    variant: "high",
    autoCandidates: ["p/a", "p/b"],
  })
})

test("command requests keep the Auto candidate snapshot as a separate field", () => {
  const auto = getModelRequest({
    providerID: "auto",
    modelID: "auto",
    candidates: ["p/a", "p/b"],
    autoCandidates: ["p/a", "p/b"],
    variant: "none",
  })
  expect(getCommandRequest(auto)).toEqual({
    model: "auto/auto",
    variant: "none",
    candidates: ["p/a", "p/b"],
    autoCandidates: ["p/a", "p/b"],
  })
  expect(
    getCommandRequest(
      getModelRequest({
        providerID: "auto",
        modelID: "auto",
        candidates: [],
        autoCandidates: [],
        variant: "high",
      }),
    ),
  ).toEqual({ model: "auto/auto", variant: "high", candidates: [], autoCandidates: [] })

  const manual = getCommandRequest(
    getModelRequest({
      providerID: "p",
      modelID: "a",
      candidates: ["p/b"],
      autoCandidates: ["p/a", "p/b"],
      variant: "high",
    }),
  )
  expect(manual).toEqual({ model: "p/a", variant: "high", autoCandidates: ["p/a", "p/b"] })
  expect("candidates" in manual).toBe(false)
})
