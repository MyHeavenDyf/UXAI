type AgentModel = {
  providerID: string
  modelID: string
  candidates?: string[]
  autoCandidates?: string[]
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
  /** Auto 模型保留 Off 的独立语义；手动模型保持原有就近匹配行为。 */
  preserveOff?: boolean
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

export function getAutoLabel(modelName: string | undefined) {
  return modelName ? `自动 (${modelName})` : "自动"
}

export function mergeModelVariants(items: Array<Record<string, unknown> | undefined>) {
  return Object.fromEntries(items.flatMap((item) => Object.keys(item ?? {})).map((key) => [key, {}]))
}

export function getModelRequest(selection: (AgentModel & { variant?: string }) | undefined) {
  return {
    model: selection
      ? {
          providerID: selection.providerID,
          modelID: selection.modelID,
          ...(selection.providerID === "auto" && selection.modelID === "auto" && selection.candidates
            ? { candidates: selection.candidates }
            : {}),
        }
      : undefined,
    variant: selection?.variant,
    ...(selection?.autoCandidates !== undefined ? { autoCandidates: selection.autoCandidates } : {}),
  }
}

export function getCommandRequest(request: ReturnType<typeof getModelRequest>) {
  const model = request.model
  return {
    model: model ? `${model.providerID}/${model.modelID}` : undefined,
    variant: request.variant,
    ...(model?.providerID === "auto" && model.modelID === "auto" && model.candidates !== undefined
      ? { candidates: model.candidates }
      : {}),
    ...(request.autoCandidates !== undefined ? { autoCandidates: request.autoCandidates } : {}),
  }
}

export function getModelVariantPreference(model: string | undefined, previous: string | undefined, legacy?: string) {
  return model ?? previous ?? legacy ?? "none"
}

export function getSessionVariantPreference(input: {
  model: AgentModel | undefined
  state?: {
    variant?: string | null
    variantByModel?: Record<string, string>
    model?: AgentModel & { variant?: string }
  }
  fallback?: string
}) {
  const key = input.model ? `${input.model.providerID}/${input.model.modelID}` : undefined
  const remembered = key ? input.state?.variantByModel?.[key] : undefined
  if (remembered !== undefined) return remembered
  if (input.state?.variant !== undefined) return input.state.variant ?? "none"
  if (input.state?.model?.variant !== undefined) return input.state.model.variant
  return input.fallback ?? "none"
}

export function getSessionVariantMemory(
  state:
    | {
        model?: AgentModel & { variant?: string }
        variant?: string | null
        variantByModel?: Record<string, string>
      }
    | undefined,
) {
  const memory = { ...state?.variantByModel }
  if (!state?.model || state.variantByModel !== undefined) return memory
  const key = `${state.model.providerID}/${state.model.modelID}`
  const variant = state.variant === undefined ? state.model.variant : (state.variant ?? "none")
  return variant === undefined ? memory : { ...memory, [key]: variant }
}

export function getSessionVariantSnapshot(state: Parameters<typeof getSessionVariantMemory>[0], fallback: string) {
  return {
    variant: state?.variant === undefined ? fallback : (state.variant ?? "none"),
    variantByModel: getSessionVariantMemory(state),
  }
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
  const options = getReasoningOptions(input.variants)
  const variants = options.flatMap((option) => (option.variant ? [option.variant] : []))
  if (variants.length === 0) return undefined
  const selected = input.selected ?? "none"
  const rank = (value: string) => {
    if (["none", "off"].includes(value)) return 0
    if (value === "minimal") return 0.5
    if (value === "low") return 1
    if (value === "medium") return 1.5
    if (value === "high") return 2
    if (["max", "xhigh"].includes(value)) return 3
    return undefined
  }
  if (input.preserveOff) {
    if (selected === "none" || selected === "off") {
      return options.find((option) => option.label === "Off")?.variant
    }
    const positive = options
      .filter((option) => option.label !== "Off")
      .flatMap((option) => (option.variant ? [option.variant] : []))
    if (positive.length === 0) return selected
    if (positive.includes(selected)) return selected
    const target = rank(selected)
    if (target === undefined) return selected
    return (
      positive
        .toSorted((a, b) => Math.abs(rank(a)! - target) - Math.abs(rank(b)! - target) || rank(a)! - rank(b)!)[0] ??
      selected
    )
  }
  if (variants.includes(selected)) return selected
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
