import {
  ModelStatusReason,
  type Availability,
  type DefinitiveModelReason,
  type HealthStatus,
  type ReasonCode,
  type Source,
} from "./reason"

export interface LocalState {
  active: number
  queued: number
}

export interface HealthState {
  providerInstanceId: string
  status: HealthStatus
  checkedAt: number
  /** Monotonic counterpart of `checkedAt`; freshness must not depend on the wall clock. */
  checkedAtMono?: number
  latencyMs?: number
  consecutiveFailures: number
  errorCode?: ReasonCode
  errorMessage?: string
  /** Absolute epoch ms until which automatic probing stays suppressed. */
  retryAfter?: number
  /** Monotonic counterpart of `retryAfter`. */
  retryAfterMono?: number
  source: "provider_api" | "inference"
  /** Monotonic probe generation; older results must never overwrite newer ones. */
  generation: number
}

export interface DefinitiveFlag {
  reasonCode: DefinitiveModelReason
  at: number
}

/** Speed inference input: local measurement only, never a provider load claim. */
export interface SpeedInput {
  state: "unknown" | "normal" | "slow"
  detail?: string
}

export interface EngineInput {
  modelKey: string
  providerID: string
  providerInstanceId: string
  modelID: string
  local: LocalState
  health?: HealthState
  definitive?: DefinitiveFlag
  checking?: boolean
  speed?: SpeedInput
  now: number
  /** Monotonic counterpart of `now` (`performance.now()`); falls back to `now`. */
  nowMono?: number
  ttlMs: number
}

export interface ComputedStatus {
  modelKey: string
  providerId: string
  providerInstanceId: string
  modelId: string
  availability: Availability
  activeRequests: number
  queuedRequests: number
  checkedAt: number
  updatedAt: number
  latencyMs?: number
  reasonCode: ReasonCode
  reason?: string
  retryAfter?: number
  source: Source
  healthConfidence: "high" | "medium" | "low"
  /** Local speed inference; only ever downgrades a healthy model to yellow. */
  speed?: "unknown" | "normal" | "slow"
  speedDetail?: string
}

const REASON_TEXT: Record<ReasonCode, string> = {
  IDLE: "Service healthy, no local request running",
  LOCAL_REQUEST_ACTIVE: "A request is currently running on this client",
  LOCAL_REQUEST_QUEUED: "A request is queued or waiting for a retry",
  PROVIDER_BUSY: "Provider reported it is busy",
  PROVIDER_RATE_LIMITED: "Provider returned a temporary rate limit",
  HIGH_LATENCY: "Provider response time is degraded",
  LOCAL_SPEED_SLOW: "Slow response measured on this client",
  AUTH_FAILED: "API key authentication failed",
  QUOTA_EXHAUSTED: "Account quota exhausted",
  MODEL_NOT_FOUND: "Model does not exist",
  MODEL_ACCESS_DENIED: "No access to this model",
  MODEL_NOT_LISTED: "Model is missing from the provider model list",
  PROVIDER_UNAVAILABLE: "Provider is unreachable",
  NETWORK_ERROR: "Network unreachable, service state not confirmed",
  REQUEST_TIMEOUT: "Health check timed out",
  PROVIDER_ERROR_TRANSIENT: "Provider returned a temporary error",
  CHECKING: "Checking model status",
  STATUS_STALE: "Status data expired",
  STATUS_UNKNOWN: "Status unknown",
}

const DEGRADED_ORDER: ReasonCode[] = [
  "PROVIDER_RATE_LIMITED",
  "PROVIDER_BUSY",
  "HIGH_LATENCY",
  "PROVIDER_ERROR_TRANSIENT",
]

function isAccountDefinitive(code: ReasonCode | undefined): boolean {
  return code === "AUTH_FAILED" || code === "QUOTA_EXHAUSTED"
}

/**
 * Pure status computation. No I/O, no timers — the manager owns freshness and
 * feeds already-resolved inputs.
 */
export function compute(input: EngineInput): ComputedStatus {
  const active = Math.max(0, Math.trunc(input.local.active))
  const queued = Math.max(0, Math.trunc(input.local.queued))
  const inUse = active > 0 || queued > 0
  const health = input.health
  const nowMono = input.nowMono ?? input.now
  // 新鲜度一律用单调时钟判断，避免系统时间跳变导致整体误判过期或长期不失效。
  const retryWindow =
    health?.retryAfterMono !== undefined
      ? health.retryAfterMono > nowMono
      : health?.retryAfter !== undefined && health.retryAfter > input.now
  const age =
    health === undefined
      ? Number.POSITIVE_INFINITY
      : health.checkedAtMono !== undefined
        ? nowMono - health.checkedAtMono
        : input.now - health.checkedAt
  const stale = !health || (!retryWindow && age > input.ttlMs)
  const healthStatus: HealthStatus = stale ? "unknown" : health.status
  const localReason: ReasonCode = active > 0 ? "LOCAL_REQUEST_ACTIVE" : "LOCAL_REQUEST_QUEUED"

  const base = {
    modelKey: input.modelKey,
    providerId: input.providerID,
    providerInstanceId: input.providerInstanceId,
    modelId: input.modelID,
    activeRequests: active,
    queuedRequests: queued,
    checkedAt: health?.checkedAt ?? 0,
    updatedAt: input.now,
    latencyMs: health?.latencyMs,
    retryAfter: retryWindow ? health?.retryAfter : undefined,
  }

  const emit = (availability: Availability, reasonCode: ReasonCode, confidence: "high" | "medium" | "low") => {
    const source: Source = inUse
      ? health && !stale
        ? "mixed"
        : "runtime"
      : health && !stale
        ? health.source
        : "runtime"
    // `reason` 是面向用户的短文案，绝不透传 provider 原始错误体（可能含 prompt / 凭据）。
    const reason = REASON_TEXT[reasonCode]
    return {
      ...base,
      availability,
      reasonCode,
      reason,
      source,
      healthConfidence: confidence,
      speed: input.speed?.state ?? "unknown",
      speedDetail: input.speed?.state === "slow" ? input.speed.detail : undefined,
    }
  }

  // 1. model level definitive flag (never expires by TTL, cleared by a success)
  if (input.definitive) return emit("unavailable", input.definitive.reasonCode, "high")

  // 2. account level definitive error recorded on the provider instance
  if (isAccountDefinitive(health?.errorCode)) return emit("unavailable", health!.errorCode as ReasonCode, "high")

  // 3. provider reached the consecutive failure threshold
  if (!stale && healthStatus === "unavailable") {
    return emit("unavailable", health?.errorCode ?? "PROVIDER_UNAVAILABLE", health?.source === "inference" ? "medium" : "high")
  }

  // 4. local runtime wins over unknown / degraded health
  if (inUse) return emit("busy", localReason, stale ? "low" : health?.source === "inference" ? "medium" : "high")

  // 5. no fresh health data at all
  if (stale) {
    if (input.checking) return emit("unknown", "CHECKING", "low")
    if (health) return emit("unknown", retryWindow ? (health.errorCode ?? "STATUS_STALE") : "STATUS_STALE", "low")
    return emit("unknown", "STATUS_UNKNOWN", "low")
  }

  // 6. degraded provider
  if (healthStatus === "degraded") {
    const reason = DEGRADED_ORDER.find((code) => code === health?.errorCode) ?? health?.errorCode ?? "PROVIDER_ERROR_TRANSIENT"
    return emit("busy", reason, health?.source === "inference" ? "medium" : "high")
  }

  // 7. healthy — 速度推断只在这里生效：变慢降级为黄，但绝不覆盖红 / 降级 / 过期。
  if (healthStatus === "healthy") {
    // 本地实测推断：用专用 reason code，避免被读成服务商侧健康问题。
    if (input.speed?.state === "slow") return emit("busy", "LOCAL_SPEED_SLOW", "medium")
    return emit("available", "IDLE", health?.source === "inference" ? "medium" : "high")
  }

  // 8. provider explicitly unknown
  return emit("unknown", health?.errorCode ?? "STATUS_UNKNOWN", "low")
}

/** Fields that make a status worth publishing as a change. */
export function signature(status: ComputedStatus): string {
  return [
    status.availability,
    status.reasonCode,
    status.activeRequests,
    status.queuedRequests,
    status.retryAfter ?? "",
    status.healthConfidence,
    status.speed ?? "",
    status.speedDetail ?? "",
  ].join("|")
}

export { ModelStatusReason }

export * as ModelStatusEngine from "./engine"
