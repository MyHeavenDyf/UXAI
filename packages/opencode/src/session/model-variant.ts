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

/**
 * 将请求的思考档位收敛到目标模型实际支持的档位。
 * 支持则原样返回；否则取档位最接近的，距离相同优先更低档位。
 */
export function resolveModelVariant(variants: Record<string, unknown>, selected: string | undefined) {
  if (!selected) return undefined
  if (selected in variants) return selected
  const target = RANK[selected]
  if (target === undefined) return undefined
  let best: { key: string; distance: number; rank: number } | undefined
  for (const key of Object.keys(variants)) {
    const rank = RANK[key]
    if (rank === undefined) continue
    const distance = Math.abs(rank - target)
    if (!best || distance < best.distance || (distance === best.distance && rank < best.rank)) {
      best = { key, distance, rank }
    }
  }
  return best?.key
}
