import type { ApiModels } from "./models-api"

const providerBlocked = new Set(["AUTH_FAILED", "QUOTA_EXHAUSTED"])
const modelBlocked = new Set(["MODEL_NOT_FOUND", "MODEL_ACCESS_DENIED"])

export type ReauthPolicyStatus = {
  providerId: string
  modelId: string
  availability: string
  reasonCode?: string
}

export type ReauthPolicyResult =
  | { kind: "confirmed"; durationMs: number; providerName: string }
  | { kind: "disabled" }
  | { kind: "unknown" }

const UNKNOWN: ReauthPolicyResult = { kind: "unknown" }
const DISABLED: ReauthPolicyResult = { kind: "disabled" }

function isValidDurationMs(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 31_536_000_000
}

function providerModels(provider: NonNullable<ApiModels[string]>) {
  return Array.isArray(provider.models)
    ? provider.models.flatMap((model) => (model.id ? [model.id] : []))
    : Object.entries(provider.models ?? {}).map(([key, model]) => model.id || key)
}

/**
 * Computes the remote re-login policy for the current model health evidence.
 *
 * - confirmed: at least one provider has a valid duration and non-grey evidence.
 * - disabled: the remote catalog is authoritative and has no eligible duration.
 * - unknown: health is unavailable/incomplete, so an existing deadline must be kept.
 */
export function reauthPolicy(
  catalog: ApiModels,
  statuses: readonly ReauthPolicyStatus[],
  options?: { enabled?: boolean },
): ReauthPolicyResult {
  const providers = Object.entries(catalog).flatMap(([id, provider]) => {
    const durationMs = provider?.reauth_after_ms
    if (!provider || !isValidDurationMs(durationMs)) return []
    const providerName = (typeof provider.name === "string" && provider.name.trim()) || id
    return [{ id, durationMs, providerName, models: providerModels(provider) }]
  })
  if (!providers.length) return DISABLED
  // A temporarily disabled health check cannot prove availability either way.
  if (options?.enabled === false) return UNKNOWN

  const outcomes = providers.map((provider) => {
    const observed = statuses.filter(
      (status) => status.providerId === provider.id && provider.models.includes(status.modelId),
    )
    // The picker paints models without status records grey as well. Missing or
    // unknown-only observations are not evidence that the provider disappeared.
    if (!observed.some((status) => status.availability !== "unknown")) return "unknown" as const
    const evidence = statuses.filter(
      (status) => status.providerId === provider.id && status.availability === "unavailable",
    )
    const provenAvailable = observed.some((status) => status.availability === "available")
    if (!provenAvailable && evidence.some((status) => providerBlocked.has(status.reasonCode ?? ""))) {
      return "excluded" as const
    }
    if (
      provider.models.length &&
      provider.models.every((model) =>
        evidence.some((status) => status.modelId === model && modelBlocked.has(status.reasonCode ?? "")),
      )
    ) {
      return "excluded" as const
    }
    return "eligible" as const
  })
  const shortest = providers.reduce<(typeof providers)[number] | undefined>((best, provider, index) =>
    outcomes[index] === "eligible" && (!best || provider.durationMs < best.durationMs) ? provider : best,
  undefined)
  if (shortest) return { kind: "confirmed", durationMs: shortest.durationMs, providerName: shortest.providerName }
  if (outcomes.includes("unknown")) return UNKNOWN
  return DISABLED
}

/** Compatibility helper returning only the confirmed duration. */
export function reauthDurationMs(catalog: ApiModels, statuses: readonly ReauthPolicyStatus[]) {
  const result = reauthPolicy(catalog, statuses)
  return result.kind === "confirmed" ? result.durationMs : undefined
}

export function reauthDeadline(loginTimestamp: number, durationMs: number | undefined) {
  return durationMs === undefined ? undefined : loginTimestamp + durationMs
}

export const REAUTH_POLICY_STORAGE_KEY = "octo.reauthPolicy"

export type ReauthPolicyCache = {
  identity: string
  loginTimestamp: number
  durationMs: number
  providerName?: string
  confirmedAt: number
}

type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

function isFinitePositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function isFiniteNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

/** Reads the last confirmed policy, only when it belongs to the same login session. */
export function readReauthPolicyCache(
  storage: KeyValueStorage,
  identity: string,
  loginTimestamp: number,
): ReauthPolicyCache | undefined {
  if (!identity || !isFinitePositiveInteger(loginTimestamp)) return
  try {
    const raw = storage.getItem(REAUTH_POLICY_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object") return
    const cache = parsed as Partial<ReauthPolicyCache>
    if (
      cache.identity !== identity ||
      cache.loginTimestamp !== loginTimestamp ||
      !isValidDurationMs(cache.durationMs) ||
      !isFiniteNonNegativeInteger(cache.confirmedAt)
    ) {
      return
    }
    return {
      identity: cache.identity,
      loginTimestamp: cache.loginTimestamp,
      durationMs: cache.durationMs,
      ...(typeof cache.providerName === "string" && cache.providerName ? { providerName: cache.providerName } : {}),
      confirmedAt: cache.confirmedAt,
    }
  } catch {
    return
  }
}

export function writeReauthPolicyCache(storage: KeyValueStorage, cache: ReauthPolicyCache) {
  if (!cache.identity || !isFinitePositiveInteger(cache.loginTimestamp)) return
  if (!isValidDurationMs(cache.durationMs) || !isFiniteNonNegativeInteger(cache.confirmedAt)) return
  try {
    storage.setItem(REAUTH_POLICY_STORAGE_KEY, JSON.stringify(cache))
  } catch {
    // Storage can be unavailable (private mode/quota); the in-memory deadline still works.
  }
}

export function clearReauthPolicyCache(storage: KeyValueStorage) {
  try {
    storage.removeItem(REAUTH_POLICY_STORAGE_KEY)
  } catch {
    // ignore
  }
}
