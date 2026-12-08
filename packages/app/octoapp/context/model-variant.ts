type AgentModel = {
  providerID: string
  modelID: string
}

type Agent = {
  model?: AgentModel
  variant?: string
}

type Model = AgentModel & {
  variants?: Record<string, unknown>
}

type VariantInput = {
  variants: string[]
  selected: string | null | undefined
  configured?: string
}

export function getReasoningOptions(variants: string[]) {
  return [
    { label: "Off", variant: ["none", "off"].find((value) => variants.includes(value)) },
    { label: "Low", variant: variants.includes("low") ? "low" : undefined },
    { label: "High", variant: variants.includes("high") ? "high" : undefined },
    { label: "Max", variant: ["max", "xhigh"].find((value) => variants.includes(value)) },
  ].filter((option) => option.variant !== undefined)
}

export function getReasoningLabel(variant: string | undefined) {
  if (!variant) return "不可调节"
  if (variant === "none" || variant === "off") return "Off"
  if (variant === "max" || variant === "xhigh") return "Max"
  return variant.charAt(0).toUpperCase() + variant.slice(1)
}

export function getModelRequest(selection: (AgentModel & { variant?: string }) | undefined) {
  return {
    model: selection ? { providerID: selection.providerID, modelID: selection.modelID } : undefined,
    variant: selection?.variant,
  }
}

export function getModelVariantPreference(model: string | undefined, previous: string | undefined, legacy?: string) {
  return model ?? previous ?? legacy ?? "none"
}

export function getLegacyModelVariant(input: {
  modelPreference?: string
  previousPreference?: string
  previousPreferenceIsLegacy?: boolean
  current?: AgentModel
  saved?: AgentModel
  variant?: string | null
}) {
  if (input.modelPreference !== undefined) return
  if (input.previousPreference !== undefined && !input.previousPreferenceIsLegacy) return
  if (!input.variant || !input.current || !input.saved) return
  if (input.current.providerID !== input.saved.providerID || input.current.modelID !== input.saved.modelID) return
  return input.variant
}

export function getConfiguredAgentVariant(input: { agent: Agent | undefined; model: Model | undefined }) {
  if (!input.agent?.variant) return undefined
  if (!input.agent.model) return undefined
  if (!input.model?.variants) return undefined
  if (input.agent.model.providerID !== input.model.providerID) return undefined
  if (input.agent.model.modelID !== input.model.modelID) return undefined
  if (!(input.agent.variant in input.model.variants)) return undefined
  return input.agent.variant
}

export function resolveModelVariant(input: VariantInput) {
  const variants = getReasoningOptions(input.variants).flatMap((option) => (option.variant ? [option.variant] : []))
  if (variants.length === 0) return undefined
  const selected = input.selected ?? "none"
  if (variants.includes(selected)) return selected
  const rank = (value: string) => {
    if (["none", "off"].includes(value)) return 0
    if (value === "minimal") return 0.5
    if (value === "low") return 1
    if (value === "medium") return 1.5
    if (value === "high") return 2
    if (["max", "xhigh"].includes(value)) return 3
    return undefined
  }
  const target = rank(selected) ?? 0
  return (
    variants
      .filter((value) => rank(value) !== undefined)
      .toSorted((a, b) => Math.abs(rank(a)! - target) - Math.abs(rank(b)! - target) || rank(a)! - rank(b)!)[0] ??
    variants[0]
  )
}

export function cycleModelVariant(input: VariantInput) {
  const variants = getReasoningOptions(input.variants).flatMap((option) => (option.variant ? [option.variant] : []))
  if (variants.length === 0) return undefined
  const index = variants.indexOf(resolveModelVariant(input)!)
  return variants[(index + 1) % variants.length]
}
