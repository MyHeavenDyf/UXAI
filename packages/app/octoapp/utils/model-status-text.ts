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

const GATEWAY_GRADE_KEYS = {
  fast: "model.status.gateway.speed.fast",
  medium: "model.status.gateway.speed.medium",
  slow: "model.status.gateway.speed.slow",
} as const

const LOCAL_GRADE_KEYS = {
  fast: "model.status.speed.grade.fast",
  medium: "model.status.speed.grade.medium",
  slow: "model.status.speed.grade.slow",
} as const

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
 * Provider list probes only prove reachability. Persist backend acceptance
 * unchanged so cold-start routing can still use the model; the indicator uses
 * this flag to render it as unverified (hollow) instead of a verified green.
 */
export function modelStatusProbeOnly(value: ModelStatusValue | undefined, availability: ModelAvailability): boolean {
  return value?.source === "provider_api" && value.reasonCode === "IDLE" && availability === "available"
}

/**
 * 圆点文案的全部决策，纯函数：颜色只看 availability，占用只作为附加行。
 */
export function modelStatusDisplayAvailability(
  _value: ModelStatusValue | undefined,
  availability: ModelAvailability,
): ModelAvailability {
  return availability
}

export function modelStatusLines(input: {
  value?: ModelStatusValue
  availability: ModelAvailability
  checking: boolean
  connected: boolean
}): ModelStatusLine[] {
  const value = input.value
  const described = value !== undefined && input.connected
  const inferenceTimeout = described && value.source === "inference" && value.reasonCode === "REQUEST_TIMEOUT"
  const probeOnly =
    described &&
    value.source === "provider_api" &&
    value.reasonCode === "IDLE" &&
    input.availability === "available"
  // 本地观测的标题已经写明来源，原因行再说一遍就是重复：详情直接挂在标题上。
  const titleDetail = described && value.reasonCode === "LOCAL_SPEED_SLOW" ? value.speedDetail : undefined
  const inferenceTitle: ModelStatusTextKey =
    input.availability === "unavailable"
      ? "model.status.inference.suspended"
      : (value?.retryAfter ?? 0) > Date.now()
        ? "model.status.inference.timeout"
        : "model.status.inference.verify"
  const title = inferenceTimeout
    ? inferenceTitle
    : probeOnly
      ? "model.status.probeOnly"
      : titleKey(value, input.availability)
  const lines: ModelStatusLine[] = [{ key: title, detail: titleDetail }]
  const reasonIsChecking = described && value.reasonCode === "CHECKING"
  if (input.checking && !reasonIsChecking) lines.push({ key: "model.status.checking" })
  if (described) {
    const localReason = value.reasonCode === "LOCAL_SPEED_SLOW" || value.reasonCode === "LOCAL_INFLIGHT_SLOW"
    if (!localReason && !inferenceTimeout && !probeOnly) {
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
      !probeOnly &&
      (value.speed === undefined ||
        value.speed === "unknown" ||
        value.performanceConfidence === "unknown")
    ) {
      lines.push({ key: "model.status.speed.unknown" })
    }
    if (
      value.speedSource === "local" &&
      value.speedGrade !== undefined &&
      value.reasonCode !== "LOCAL_SPEED_SLOW"
    ) {
      lines.push({ key: LOCAL_GRADE_KEYS[value.speedGrade] })
    }
    if (value.gateway) {
      const gateway = value.gateway
      const stale = gateway.reasonCodes?.includes("ASCEND_METRICS_STALE") === true
      lines.push({ key: "model.status.gateway" })
      if (value.source === "gateway") lines.push({ key: "model.status.gateway.health" })
      // 采集时间与来源始终展示，历史 TPS 不能伪装成当前结论。
      const ageMinutes = Math.max(0, Math.round((Date.now() - gateway.fetchedAt) / 60_000))
      lines.push({ key: "model.status.gateway.fetched", count: ageMinutes })
      if (gateway.sampleCount !== undefined) {
        lines.push({ key: "model.status.gateway.samples", count: gateway.sampleCount })
      }
      // 速度等级由 ModelStatus 计算；过期、未知可信度、全局/未知作用域都不展示确定结论。
      if (
        !stale &&
        (gateway.confidence === "high" || gateway.confidence === "medium") &&
        gateway.scope === "tenant" &&
        gateway.speedGrade !== undefined
      ) {
        lines.push({ key: GATEWAY_GRADE_KEYS[gateway.speedGrade] })
      }
      if (gateway.avgTps !== undefined) {
        lines.push({ key: "model.status.gateway.tps", count: Math.round(gateway.avgTps * 100) / 100 })
      }
      if (gateway.successRate !== undefined) {
        lines.push({ key: "model.status.gateway.success", count: Math.round(gateway.successRate * 100) / 100 })
      }
      if (gateway.avgLatencyMs !== undefined) {
        lines.push({ key: "model.status.gateway.latency", count: Math.round(gateway.avgLatencyMs) })
      }
      if (gateway.scope === "global") lines.push({ key: "model.status.gateway.global" })
      if (gateway.scope === "unknown") lines.push({ key: "model.status.gateway.scopeUnknown" })
      if (stale) lines.push({ key: "model.status.gateway.stale" })
    }
    if (input.availability === "busy" && value.healthConfidence === "low" && !inferenceTimeout) {
      lines.push({ key: "model.status.serviceUnconfirmed" })
    }
  }
  if (value?.speed === "slow" && value.reasonCode !== "LOCAL_SPEED_SLOW") {
    lines.push({ key: "model.status.speed.slow", detail: value.speedDetail })
  }
  if (!input.connected) lines.push({ key: "model.status.reason.networkError" })
  return lines
}
