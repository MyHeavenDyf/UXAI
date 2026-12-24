export const REASON_CODES = [
  "IDLE",
  /** @deprecated 历史兼容：engine 不再产出，保留以兼容旧版 sidecar 推送与 SDK 类型。 */
  "LOCAL_REQUEST_ACTIVE",
  /** @deprecated 历史兼容：engine 不再产出，保留以兼容旧版 sidecar 推送与 SDK 类型。 */
  "LOCAL_REQUEST_QUEUED",
  "PROVIDER_BUSY",
  "PROVIDER_RATE_LIMITED",
  "HIGH_LATENCY",
  "AUTH_FAILED",
  "QUOTA_EXHAUSTED",
  "MODEL_NOT_FOUND",
  "MODEL_ACCESS_DENIED",
  /** 未在服务商 /models 列表中出现：可能已下线、无权限或列表不完整（不标红）。 */
  "MODEL_NOT_LISTED",
  /** 本客户端实测响应变慢（推断，不代表服务商负载）。 */
  "LOCAL_SPEED_SLOW",
  /** 本客户端在途请求长时间没有首 token 响应（本地观测，不代表服务商负载）。 */
  "LOCAL_INFLIGHT_SLOW",
  "PROVIDER_UNAVAILABLE",
  "NETWORK_ERROR",
  "STREAM_INCOMPLETE",
  "REQUEST_TIMEOUT",
  "PROVIDER_ERROR_TRANSIENT",
  "CHECKING",
  "STATUS_STALE",
  "STATUS_UNKNOWN",
] as const

export type ReasonCode = (typeof REASON_CODES)[number]

export const AVAILABILITIES = ["available", "busy", "unavailable", "unknown"] as const
export type Availability = (typeof AVAILABILITIES)[number]

export const SOURCES = ["provider_api", "runtime", "inference", "mixed", "gateway"] as const
export type Source = (typeof SOURCES)[number]

export const HEALTH_STATUSES = ["healthy", "degraded", "unavailable", "unknown"] as const
export type HealthStatus = (typeof HEALTH_STATUSES)[number]

export const REQUEST_KINDS = ["primary", "subagent", "title", "compaction", "auxiliary"] as const
export type RequestKind = (typeof REQUEST_KINDS)[number]

/** Kinds that make a model show up as "in use" for the user. */
export const COUNTED_KINDS: readonly RequestKind[] = ["primary", "subagent"]

export const DEFINITIVE_ACCOUNT_REASONS = ["AUTH_FAILED", "QUOTA_EXHAUSTED"] as const
export type DefinitiveAccountReason = (typeof DEFINITIVE_ACCOUNT_REASONS)[number]

export const DEFINITIVE_MODEL_REASONS = ["MODEL_NOT_FOUND", "MODEL_ACCESS_DENIED"] as const
export type DefinitiveModelReason = (typeof DEFINITIVE_MODEL_REASONS)[number]

export * as ModelStatusReason from "./reason"
