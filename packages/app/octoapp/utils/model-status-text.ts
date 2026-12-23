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
  STREAM_INCOMPLETE: "model.status.reason.streamIncomplete",
  REQUEST_TIMEOUT: "model.status.reason.timeout",
  PROVIDER_ERROR_TRANSIENT: "model.status.reason.transient",
  STATUS_STALE: "model.status.reason.stale",
  CHECKING: "model.status.checking",
  STATUS_UNKNOWN: "model.status.reason.unknown",
} as const satisfies Record<string, ModelStatusTextKey>

/**
 * 标题必须跟着原因走：本地观测（实测变慢 / 在途无响应）不是"服务繁忙"，只有 Provider 侧信号才是。
 */
function titleKey(value: ModelStatusValue | undefined, availability: ModelAvailability): ModelStatusTextKey {
  if (availability !== "busy") return AVAILABILITY_KEYS[availability]
  if (value?.reasonCode === "LOCAL_SPEED_SLOW") return "model.status.speed.slow"
  if (value?.reasonCode === "LOCAL_INFLIGHT_SLOW") return "model.status.inflightSlow"
  return "model.status.busy"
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
  const value = input.value
  const described = value !== undefined && input.connected
  // 本地观测的标题已经写明来源，原因行再说一遍就是重复：详情直接挂在标题上。
  const titleDetail = described && value.reasonCode === "LOCAL_SPEED_SLOW" ? value.speedDetail : undefined
  const lines: ModelStatusLine[] = [{ key: titleKey(value, input.availability), detail: titleDetail }]
  const reasonIsChecking = described && value.reasonCode === "CHECKING"
  if (input.checking && !reasonIsChecking) lines.push({ key: "model.status.checking" })
  if (described) {
    const localReason = value.reasonCode === "LOCAL_SPEED_SLOW" || value.reasonCode === "LOCAL_INFLIGHT_SLOW"
    if (!localReason) {
      const key = REASON_KEYS[value.reasonCode as keyof typeof REASON_KEYS] ?? "model.status.reason.unknown"
      lines.push({ key })
    }
    if (value.activeRequests > 0) lines.push({ key: "model.status.inUse", count: value.activeRequests })
    if (value.queuedRequests > 0) lines.push({ key: "model.status.queued", count: value.queuedRequests })
    if (value.inflightWaitMs !== undefined && value.inflightWaitMs >= 1_000) {
      lines.push({ key: "model.status.inflightWait", count: Math.round(value.inflightWaitMs / 1_000) })
    }
    if (
      input.availability === "available" &&
      value.gateway?.avgTps === undefined &&
      (value.speed === undefined ||
        value.speed === "unknown" ||
        value.performanceConfidence === "unknown")
    ) {
      lines.push({ key: "model.status.speed.unknown" })
    }
    if (value.gateway) {
      lines.push({ key: "model.status.gateway" })
      if (value.gateway.avgTps !== undefined) {
        const grade =
          value.gateway.avgTps >= 60
            ? "model.status.gateway.speed.fast"
            : value.gateway.avgTps >= 30
              ? "model.status.gateway.speed.medium"
              : "model.status.gateway.speed.slow"
        lines.push({ key: grade })
        lines.push({ key: "model.status.gateway.tps", count: Math.round(value.gateway.avgTps * 100) / 100 })
      }
      if (value.gateway.successRate !== undefined) {
        lines.push({ key: "model.status.gateway.success", count: Math.round(value.gateway.successRate * 100) / 100 })
      }
      if (value.gateway.avgLatencyMs !== undefined) {
        lines.push({ key: "model.status.gateway.latency", count: Math.round(value.gateway.avgLatencyMs) })
      }
      if (value.gateway.scope === "global") lines.push({ key: "model.status.gateway.global" })
      if (value.gateway.scope === "unknown") lines.push({ key: "model.status.gateway.scopeUnknown" })
      if (value.gateway.reasonCodes?.includes("ASCEND_METRICS_STALE")) {
        lines.push({ key: "model.status.gateway.stale" })
      }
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
