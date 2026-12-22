import type { ApiModels } from "./models-api"

const providerBlocked = new Set(["AUTH_FAILED", "QUOTA_EXHAUSTED"])
const modelBlocked = new Set(["MODEL_NOT_FOUND", "MODEL_ACCESS_DENIED"])

export function reauthHours(
  catalog: ApiModels,
  statuses: readonly { providerId: string; modelId: string; availability: string; reasonCode?: string }[],
) {
  const blocked = statuses.filter((status) => status.availability === "unavailable")
  const hours = Object.entries(catalog).flatMap(([id, provider]) => {
    const value = provider?.reauth_after_hours
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > 24 * 365) return []
    const models = Array.isArray(provider?.models)
      ? provider.models.flatMap((model) => model.id ? [model.id] : [])
      : Object.entries(provider?.models ?? {}).map(([key, model]) => model.id || key)
    const observed = statuses.filter((status) => status.providerId === id && models.includes(status.modelId))
    // 下拉框将缺少状态记录的模型也显示为灰色。
    if (!observed.some((status) => status.availability !== "unknown")) return []
    const evidence = blocked.filter((status) => status.providerId === id)
    const provenAvailable = observed.some((status) => status.availability === "available")
    if (!provenAvailable && evidence.some((status) => providerBlocked.has(status.reasonCode ?? ""))) return []
    if (models.length && models.every((model) =>
      evidence.some((status) => status.modelId === model && modelBlocked.has(status.reasonCode ?? "")),
    )) return []
    return [value]
  })
  return hours.length ? Math.max(...hours) : undefined
}

export function reauthDeadline(loginTimestamp: number, hours: number | undefined, hourMs = 3_600_000) {
  return hours === undefined ? undefined : loginTimestamp + hours * hourMs
}
