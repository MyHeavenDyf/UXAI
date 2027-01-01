/**
 * C01: one place that answers "can the product use this runtime capability right
 * now", with the states the task book asks for and a fail-closed default.
 *
 * The control plane's `/capabilities` carries two dimensions: the eight service
 * probes (is it mounted?) and `exposed` (does the product open it?). The
 * contract says to read `exposed`, never the probe, and that a host which
 * declared nothing must be treated as "not open" (R-143).
 */
export type RuntimeCapabilitiesPayload = {
  subagents: boolean
  agentTeams: boolean
  jobs: boolean
  agentPresets: boolean
  mcpManager: boolean
  compaction: boolean
  toolResultPruner: boolean
  tokenMeter: boolean
  /** Product-open dimension, keyed like the probes. Absent on an un-upgraded plugin. */
  exposed?: Record<string, boolean>
  /** False when the host declared no product-open capability at all. */
  exposedDeclared?: boolean
}

export const RUNTIME_CAPABILITY_KEYS = [
  "subagents",
  "agentTeams",
  "jobs",
  "agentPresets",
  "mcpManager",
  "compaction",
  "toolResultPruner",
  "tokenMeter",
] as const

export type RuntimeCapabilityKey = (typeof RUNTIME_CAPABILITY_KEYS)[number]

export type CapabilityState =
  /** No answer yet. */
  | "loading"
  /** Mounted and opened by the product. */
  | "available"
  /** The request was refused; the user has to authorize first. */
  | "unauthorized"
  /** The product opens it, but the service is not mounted. */
  | "not-installed"
  /** The host could not be reached. */
  | "offline"
  /** The host does not serve it, or does not open it. */
  | "unsupported"
  /** An answer that does not fit any state above. */
  | "unknown"

/** The read failed; classify it without inventing availability. */
export function capabilityStateFromError(error: unknown): CapabilityState {
  const status = (error as { status?: unknown } | undefined)?.status
  if (status === 401 || status === 403) return "unauthorized"
  if (status === 404) return "unsupported"
  if (status === 503) return "not-installed"
  const message = error instanceof Error ? error.message : String(error ?? "")
  if (/unauthorized|401|403/i.test(message)) return "unauthorized"
  if (/request failed \(404\)/i.test(message)) return "unsupported"
  if (/request failed \(503\)/i.test(message)) return "not-installed"
  if (/no server available|failed to fetch|network|offline|timed out|timeout/i.test(message)) return "offline"
  return "unknown"
}

/**
 * One capability's state. Fail-closed: a capability counts as available only
 * when the host declares it open **and** the service probe says it is mounted.
 */
export function capabilityState(
  payload: RuntimeCapabilitiesPayload | undefined,
  key: RuntimeCapabilityKey,
): CapabilityState {
  if (!payload) return "loading"
  if (payload.exposedDeclared !== true) return "unsupported"
  if (payload.exposed?.[key] !== true) return "unsupported"
  return payload[key] === true ? "available" : "not-installed"
}

/** The whole answer as one state, for a read that has not resolved yet. */
export function capabilitiesReadState(input: {
  payload?: RuntimeCapabilitiesPayload
  error?: unknown
}): CapabilityState {
  if (input.error !== undefined) return capabilityStateFromError(input.error)
  if (!input.payload) return "loading"
  return "available"
}
