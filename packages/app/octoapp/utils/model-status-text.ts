import type { dict } from "@/i18n/en"
import type { ModelAvailability, ModelStatusValue } from "@/context/model-status-store"

export type ModelStatusTextKey = Extract<keyof typeof dict, `model.status.${string}`>

export interface ModelStatusLine {
  key: ModelStatusTextKey
  count?: number
  detail?: string
}

const AVAILABILITY_KEYS = {
  available: "model.status.available",
  busy: "model.status.busy",
  unavailable: "model.status.unavailable",
  unknown: "model.status.unknown",
} as const satisfies Record<ModelAvailability, ModelStatusTextKey>

const REASON_KEYS = {
  IDLE: "model.status.reason.idle",
  LOCAL_REQUEST_ACTIVE: "model.status.reason.localActive",
  LOCAL_REQUEST_QUEUED: "model.status.reason.localQueued",
  PROVIDER_BUSY: "model.status.reason.providerBusy",
  PROVIDER_RATE_LIMITED: "model.status.reason.rateLimited",
  HIGH_LATENCY: "model.status.reason.highLatency",
  AUTH_FAILED: "model.status.reason.authFailed",
  QUOTA_EXHAUSTED: "model.status.reason.quotaExhausted",
  MODEL_NOT_FOUND: "model.status.reason.modelNotFound",
  MODEL_ACCESS_DENIED: "model.status.reason.accessDenied",
  MODEL_NOT_LISTED: "model.status.reason.notListed",
  LOCAL_SPEED_SLOW: "model.status.reason.localSpeedSlow",
  PROVIDER_UNAVAILABLE: "model.status.reason.providerUnavailable",
  NETWORK_ERROR: "model.status.reason.networkError",
  REQUEST_TIMEOUT: "model.status.reason.timeout",
  PROVIDER_ERROR_TRANSIENT: "model.status.reason.transient",
  STATUS_STALE: "model.status.reason.stale",
  CHECKING: "model.status.checking",
  STATUS_UNKNOWN: "model.status.reason.unknown",
} as const satisfies Record<string, ModelStatusTextKey>

/**
 * 标题必须跟着原因走：本地实测变慢不是"服务繁忙"，只有 Provider 侧信号才是。
 */
function titleKey(value: ModelStatusValue | undefined, availability: ModelAvailability): ModelStatusTextKey {
  if (availability !== "busy") return AVAILABILITY_KEYS[availability]
  return value?.reasonCode === "LOCAL_SPEED_SLOW" ? "model.status.slow" : "model.status.busy"
}

/**
 * 圆点文案的全部决策，纯函数：颜色只看 availability，占用只作为附加行。
 */
export function modelStatusLines(input: {
  value?: ModelStatusValue
  availability: ModelAvailability
  checking: boolean
  connected: boolean
}): ModelStatusLine[] {
  const lines: ModelStatusLine[] = [{ key: titleKey(input.value, input.availability) }]
  if (input.checking) lines.push({ key: "model.status.checking" })
  const value = input.value
  if (value && input.connected) {
    const key = REASON_KEYS[value.reasonCode as keyof typeof REASON_KEYS] ?? "model.status.reason.unknown"
    lines.push({ key, detail: value.reasonCode === "LOCAL_SPEED_SLOW" ? value.speedDetail : undefined })
    if (value.activeRequests > 0) lines.push({ key: "model.status.inUse", count: value.activeRequests })
    if (value.queuedRequests > 0) lines.push({ key: "model.status.queued", count: value.queuedRequests })
    if (input.availability === "available" && (value.speed === undefined || value.speed === "unknown")) {
      lines.push({ key: "model.status.speed.unknown" })
    }
    if (input.availability === "busy" && value.healthConfidence === "low") {
      lines.push({ key: "model.status.serviceUnconfirmed" })
    }
  }
  if (value?.speed === "slow" && value.reasonCode !== "LOCAL_SPEED_SLOW") {
    lines.push({ key: "model.status.speed.slow", detail: value.speedDetail })
  }
  if (!input.connected) lines.push({ key: "model.status.reason.networkError" })
  return lines
}
