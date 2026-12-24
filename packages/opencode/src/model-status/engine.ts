import {
  ModelStatusReason,
  type Availability,
  type DefinitiveModelReason,
  type HealthStatus,
  type ReasonCode,
  type Source,
} from "./reason"
import type { AscendGatewayEvidence } from "./schema"
import type { GatewayHealth } from "./gateway"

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
  /** Observation generation that produced this flag; older successes cannot clear it. */
  generation?: number
}

/** Speed inference input: local measurement only, never a provider load claim. */
export type PerformanceConfidence = "unknown" | "low" | "medium" | "high"

export interface SpeedInput {
  state: "unknown" | "normal" | "slow"
  detail?: string
  confidence?: PerformanceConfidence
  tokensPerSecond?: number
}

export interface InferenceInput {
  failureCount: number
  cooldownActive: boolean
  pendingVerification: boolean
  /** Wall-clock absolute cooldown deadline for display. */
  retryAfter?: number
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
  /** Tenant gateway health evidence; used only when local health evidence is unavailable. */
  gatewayHealth?: GatewayHealth
  /** Absolute throughput grade, independent from health. */
  speedGrade?: "fast" | "medium" | "slow"
  speedSource?: "local" | "gateway"
  /** Independent real-inference timeout record; takes precedence over provider probes. */
  inference?: InferenceInput
  /** 最长在途等待（已发出、未拿到首 token 的本地请求），单调毫秒。 */
  inflightWaitMs?: number
  /** 在途等待超过这个时长就视为"在途无响应"（本地观测，不是服务商负载结论）。 */
  inflightSlowMs: number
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
  /** Confidence in performance evidence, independent from service health confidence. */
  performanceConfidence?: PerformanceConfidence
  /** Local speed inference; only ever downgrades a healthy model to yellow. */
  speed?: "unknown" | "normal" | "slow"
  speedDetail?: string
  speedGrade?: "fast" | "medium" | "slow"
  speedSource?: "local" | "gateway"
  /** 最长在途等待，仅用于展示；不参与颜色之外的任何判定。 */
  inflightWaitMs?: number
  /** Ascend 网关性能证据；可信 tenant 数据可参与健康判断和 Auto 分层。 */
  gateway?: AscendGatewayEvidence
}

const REASON_TEXT: Record<ReasonCode, string> = {
  IDLE: "Service healthy",
  LOCAL_REQUEST_ACTIVE: "A request is currently running on this client",
  LOCAL_REQUEST_QUEUED: "A request is queued or waiting for a retry",
  PROVIDER_BUSY: "Provider reported it is busy",
  PROVIDER_RATE_LIMITED: "Provider returned a temporary rate limit",
  HIGH_LATENCY: "Provider response time is degraded",
  LOCAL_SPEED_SLOW: "Slow response measured on this client",
  LOCAL_INFLIGHT_SLOW: "A local request has been waiting for a first token for too long",
  AUTH_FAILED: "API key authentication failed",
  QUOTA_EXHAUSTED: "Account quota exhausted",
  MODEL_NOT_FOUND: "Model does not exist",
  MODEL_ACCESS_DENIED: "No access to this model",
  MODEL_NOT_LISTED: "Model is missing from the provider model list",
  PROVIDER_UNAVAILABLE: "Provider is unreachable",
  NETWORK_ERROR: "Network unreachable, service state not confirmed",
  STREAM_INCOMPLETE: "Provider stream ended without a finish reason",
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
  "STREAM_INCOMPLETE",
]

/** Explicit current health faults that must win over a historical inference timeout. */
const EXPLICIT_UNKNOWN_REASONS = new Set<ReasonCode>([
  "AUTH_FAILED",
  "QUOTA_EXHAUSTED",
  "MODEL_NOT_FOUND",
  "MODEL_ACCESS_DENIED",
  "MODEL_NOT_LISTED",
  "PROVIDER_RATE_LIMITED",
  "NETWORK_ERROR",
  "PROVIDER_UNAVAILABLE",
  "PROVIDER_BUSY",
  "PROVIDER_ERROR_TRANSIENT",
  "STREAM_INCOMPLETE",
  "HIGH_LATENCY",
])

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
  const localHealthValid = health !== undefined && !stale && health.status !== "unknown"
  const speed = input.speed?.state ?? "unknown"
  const performanceConfidence: PerformanceConfidence =
    input.speed?.confidence ?? (speed === "unknown" ? "unknown" : "high")
  const healthConfidence: "high" | "medium" | "low" = !health || stale
    ? "low"
    : health.source === "inference"
      ? "medium"
      : "high"
  const inflightWaitMs = input.inflightWaitMs !== undefined && input.inflightWaitMs > 0 ? Math.round(input.inflightWaitMs) : undefined
  const inflightSlow = inflightWaitMs !== undefined && inflightWaitMs > input.inflightSlowMs

  const base = {
    modelKey: input.modelKey,
    providerId: input.providerID,
    providerInstanceId: input.providerInstanceId,
    modelId: input.modelID,
    activeRequests: active,
    queuedRequests: queued,
    checkedAt: localHealthValid ? (health?.checkedAt ?? 0) : (input.gatewayHealth?.checkedAt ?? health?.checkedAt ?? 0),
    updatedAt: input.now,
    latencyMs: health?.latencyMs,
    retryAfter: retryWindow ? health?.retryAfter : undefined,
    inflightWaitMs,
  }

  const emit = (
    availability: Availability,
    reasonCode: ReasonCode,
    confidence: "high" | "medium" | "low",
    options?: { source?: Source; checkedAt?: number },
  ) => {
    // 本地占用不再参与决策：来源只描述结论的依据（健康来源 / 本地推断 / 无新鲜健康）。
    const localInference = reasonCode === "LOCAL_SPEED_SLOW" || reasonCode === "LOCAL_INFLIGHT_SLOW"
    const source: Source =
      options?.source ?? (!health || stale ? "runtime" : localInference ? "mixed" : health.source)
    // `reason` 是面向用户的短文案，绝不透传 provider 原始错误体（可能含 prompt / 凭据）。
    const reason = REASON_TEXT[reasonCode]
    return {
      ...base,
      checkedAt: options?.checkedAt ?? base.checkedAt,
      availability,
      reasonCode,
      reason,
      source,
      healthConfidence: confidence,
      performanceConfidence,
      speed,
      speedDetail: speed === "slow" ? input.speed?.detail : undefined,
      speedGrade: input.speedGrade,
      speedSource: input.speedSource,
    }
  }
  const emitInference = (availability: "busy" | "unavailable", retryAfter?: number) => ({
    ...base,
    availability,
    reasonCode: "REQUEST_TIMEOUT" as const,
    reason: REASON_TEXT.REQUEST_TIMEOUT,
    retryAfter,
    source: "inference" as const,
    healthConfidence: "medium" as const,
    performanceConfidence,
    speed,
    speedDetail: speed === "slow" ? input.speed?.detail : undefined,
    speedGrade: input.speedGrade,
    speedSource: input.speedSource,
  })

  // 1. model level definitive flag (never expires by TTL, cleared by a success)
  if (input.definitive) return emit("unavailable", input.definitive.reasonCode, "high")

  // 2. account level definitive error recorded on the provider instance
  if (isAccountDefinitive(health?.errorCode)) return emit("unavailable", health!.errorCode as ReasonCode, "high")

  // 3. provider reached the consecutive failure threshold
  if (localHealthValid && healthStatus === "unavailable") {
    return emit("unavailable", health?.errorCode ?? "PROVIDER_UNAVAILABLE", health?.source === "inference" ? "medium" : "high")
  }

  // 4. degraded provider（服务端信号优先于任何本地观测）
  if (localHealthValid && healthStatus === "degraded") {
    const reason = DEGRADED_ORDER.find((code) => code === health?.errorCode) ?? health?.errorCode ?? "PROVIDER_ERROR_TRANSIENT"
    return emit("busy", reason, health?.source === "inference" ? "medium" : "high")
  }

  // 4.25 Fresh explicit health faults (network, model-list, service errors) outrank
  // a historical inference timeout. Do not treat the timeout's own REQUEST_TIMEOUT
  // as an unrelated explicit fault.
  if (!stale && healthStatus === "unknown" && health?.errorCode && EXPLICIT_UNKNOWN_REASONS.has(health.errorCode)) {
    return emit("unknown", health.errorCode, health.source === "inference" ? "medium" : "high")
  }

  // 4.5 Independent real-inference timeout: provider list probes must not hide it.
  if (input.inference) {
    if (input.inference.cooldownActive && input.inference.failureCount >= 3)
      return emitInference("unavailable", input.inference.retryAfter)
    if (input.inference.cooldownActive) return emitInference("busy", input.inference.retryAfter)
    if (input.inference.pendingVerification) return emitInference("busy")
  }

  // 5. 在途无响应：本地请求长时间没有首 token。它是当前事实，优先于"健康数据过期"。
  if (inflightSlow) return emit("busy", "LOCAL_INFLIGHT_SLOW", healthConfidence)

  // 6. 本地健康证据不可用时，使用 tenant 网关强证据补位。
  if (!localHealthValid && input.gatewayHealth) {
    const gateway = input.gatewayHealth
    return emit(gateway.availability, gateway.reasonCode, gateway.confidence, {
      source: gateway.source,
      checkedAt: gateway.checkedAt,
    })
  }

  // 7. no fresh health data at all
  if (stale) {
    if (input.checking) return emit("unknown", "CHECKING", "low")
    if (health) return emit("unknown", retryWindow ? (health.errorCode ?? "STATUS_STALE") : "STATUS_STALE", "low")
    return emit("unknown", "STATUS_UNKNOWN", "low")
  }

  // 8. healthy — 速度推断只在这里生效：变慢降级为黄，但绝不覆盖红 / 降级 / 过期。
  if (localHealthValid && healthStatus === "healthy") {
    // 本地实测推断：用专用 reason code，避免被读成服务商侧健康问题。
    if (speed === "slow") return emit("busy", "LOCAL_SPEED_SLOW", healthConfidence)
    // 服务健康与性能证据分开：没有性能样本时仍是可用，但 performanceConfidence 为 unknown。
    return emit("available", "IDLE", healthConfidence)
  }

  // 9. provider explicitly unknown
  return emit("unknown", health?.errorCode ?? "STATUS_UNKNOWN", "low")
}

/** Fields that make a status worth publishing as a change. */
export function signature(status: ComputedStatus): string {
  return [
    status.availability,
    status.reasonCode,
    status.source,
    status.activeRequests,
    status.queuedRequests,
    status.retryAfter ?? "",
    status.healthConfidence,
    status.performanceConfidence ?? "",
    status.speed ?? "",
    status.speedDetail ?? "",
    status.speedGrade ?? "",
    status.speedSource ?? "",
    // 等待时长随时间变化：必须在跨过阈值 / 变化时推送，否则 Tooltip 的"已等待"会停在旧值。
    status.inflightWaitMs ?? "",
    status.gateway ? JSON.stringify(status.gateway) : "",
  ].join("|")
}

export { ModelStatusReason }

export * as ModelStatusEngine from "./engine"
