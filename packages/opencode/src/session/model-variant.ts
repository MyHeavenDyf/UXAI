const RANK: Record<string, number> = {
  none: 0,
  off: 0,
  minimal: 0.5,
  low: 1,
  medium: 1.5,
  high: 2,
  max: 3,
  xhigh: 3,
}

export const OFF_VARIANTS = ["none", "off"] as const

export type VariantModel = {
  capabilities: { reasoning: boolean }
  variants?: Record<string, unknown>
}

export function isOffVariant(variant: string | undefined) {
  return variant === "none" || variant === "off"
}

export function isThinkingVariant(variant: string | undefined) {
  return !!variant && !isOffVariant(variant)
}

export function supportsThinking(model: VariantModel) {
  const keys = Object.keys(model.variants ?? {})
  if (keys.some((key) => !isOffVariant(key))) return true
  if (keys.length > 0) return false
  return model.capabilities.reasoning
}

export function supportsOff(model: VariantModel) {
  if (!model.capabilities.reasoning) return true
  const variants = model.variants ?? {}
  return OFF_VARIANTS.some((key) => key in variants)
}

export function supportsVariant(model: VariantModel, variant: string | undefined) {
  if (!variant) return true
  if (isOffVariant(variant)) return supportsOff(model)
  const variants = model.variants ?? {}
  if (variant in variants) return true
  if (variant === "max") return "xhigh" in variants
  if (variant === "xhigh") return "max" in variants
  return false
}

/** Actual thinking is off for non-reasoning models, or when Off is explicitly supported and resolved. */
export function actualThinkingOff(model: VariantModel, variant: string | undefined) {
  if (!model.capabilities.reasoning) return true
  return isOffVariant(variant) && supportsVariant(model, variant)
}

/**
 * 将请求的思考档位收敛到目标模型实际支持的档位。
 * Off 是独立语义：只有显式支持关闭时才匹配 Off，禁止按距离升级到思考档位。
 * Low/High/Max 等普通档位保留就近匹配，距离相同优先更低档位。
 */
export function resolveModelVariant(variants: Record<string, unknown>, selected: string | undefined) {
  if (!selected) return undefined
  if (isOffVariant(selected)) {
    if (selected in variants) return selected
    return OFF_VARIANTS.find((key) => key in variants)
  }
  if (selected in variants) return selected
  const target = RANK[selected]
  if (target === undefined) return undefined
  let best: { key: string; distance: number; rank: number } | undefined
  for (const key of Object.keys(variants)) {
    const rank = RANK[key]
    // 开启思考的请求只允许在正向思考档位内就近匹配，不能降级到 none/off。
    if (rank === undefined || rank <= 0) continue
    const distance = Math.abs(rank - target)
    if (!best || distance < best.distance || (distance === best.distance && rank < best.rank)) {
      best = { key, distance, rank }
    }
  }
  return best?.key
}

/**
 * Auto 路由到具体模型后，计算实际生效的思考档位。
 * 非推理模型实际不思考；无法确认默认档位时返回 undefined，不能伪装成 Off。
 */
export function resolveAutoVariant(model: VariantModel, selected: string | undefined) {
  if (!selected) return undefined
  const variants = model.variants ?? {}
  const resolved = resolveModelVariant(variants, selected)
  if (resolved) return resolved
  if (isOffVariant(selected)) return model.capabilities.reasoning ? undefined : selected
  return model.capabilities.reasoning ? undefined : "none"
}
