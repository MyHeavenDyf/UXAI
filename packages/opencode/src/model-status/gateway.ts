import { ASCEND_REASON, ascendSpeedGrade, type AscendConfig } from "./config"
import type { AscendGatewayEvidence } from "./schema"
import type { Availability, ReasonCode } from "./reason"

const FUTURE_TOLERANCE_MS = 2 * 60_000

const BLOCKING_REASONS = new Set<string>([
  ASCEND_REASON.stale,
  ASCEND_REASON.globalScope,
  ASCEND_REASON.scopeUnknown,
  ASCEND_REASON.windowMissing,
  ASCEND_REASON.invalidWindow,
  ASCEND_REASON.fetchFailed,
  ASCEND_REASON.mappingMissing,
])

export interface GatewayHealth {
  availability: Exclude<Availability, "unknown">
  reasonCode: ReasonCode
  confidence: "high"
  checkedAt: number
  source: "gateway"
}

function hasBlockingReason(evidence: AscendGatewayEvidence): boolean {
  return (evidence.reasonCodes ?? []).some((code) => BLOCKING_REASONS.has(code))
}

function windowInvalid(evidence: AscendGatewayEvidence, config: AscendConfig): boolean {
  if (evidence.windowStart === undefined || evidence.windowEnd === undefined) return true
  if (evidence.windowStart > evidence.windowEnd) return true
  return evidence.windowEnd - evidence.windowStart > config.maxWindowMs
}

function futureWindow(evidence: AscendGatewayEvidence, now: number): boolean {
  return evidence.windowEnd !== undefined && evidence.windowEnd - now > FUTURE_TOLERANCE_MS
}

function recentSeries(evidence: AscendGatewayEvidence) {
  const series = evidence.recentSuccessSeries
  if (series?.length) return [...series].sort((a, b) => a.at - b.at)
  if (evidence.recentSuccessRate !== undefined) {
    return [{ at: evidence.windowEnd ?? evidence.fetchedAt, successRate: evidence.recentSuccessRate }]
  }
  return []
}

/**
 * Recent stability is a coarse, explainable signal: two consecutive buckets
 * below the healthy threshold degrade a green model to yellow. One anomalous
 * bucket is never enough, and the series never escalates a model to red.
 */
export function recentDegraded(evidence: AscendGatewayEvidence, config: AscendConfig): boolean {
  const series = recentSeries(evidence)
  if (series.length < 2) return false
  return series.slice(-2).every((point) => point.successRate < config.successHealthy)
}

/**
 * Re-evaluate freshness and credibility at read time. Gateway snapshots are
 * cached, so an old fresh-looking object must never keep a strong conclusion.
 */
export function gatewayWithFreshness(
  evidence: AscendGatewayEvidence | undefined,
  config: AscendConfig,
  now: number,
): AscendGatewayEvidence | undefined {
  if (!evidence) return undefined
  const reasons = new Set(evidence.reasonCodes ?? [])
  const fetchedAge = now - evidence.fetchedAt
  const missingWindow = evidence.windowStart === undefined || evidence.windowEnd === undefined
  const invalid = windowInvalid(evidence, config) || futureWindow(evidence, now)
  // windowEnd describes the gateway's statistics window (which may be 24h).
  // Snapshot freshness is the client's fetchedAt, not the end of that window.
  const expired = invalid || (Number.isFinite(fetchedAge) && fetchedAge > config.referenceTtlMs)
  const stale = !expired && Number.isFinite(fetchedAge) && fetchedAge > config.freshTtlMs

  if (missingWindow) reasons.add(ASCEND_REASON.windowMissing)
  if (invalid) reasons.add(ASCEND_REASON.invalidWindow)
  if (stale || expired) reasons.add(ASCEND_REASON.stale)
  if (recentDegraded(evidence, config)) reasons.add(ASCEND_REASON.recentDegraded)

  const confidence = expired ? "unknown" : stale ? (evidence.confidence === "unknown" ? "unknown" : "low") : evidence.confidence
  const next = {
    ...evidence,
    confidence,
    reasonCodes: reasons.size ? [...reasons] : undefined,
  } as AscendGatewayEvidence
  const speedSampleCount = next.tpsSampleCount ?? next.sampleCount
  return {
    ...next,
    speedGrade: ascendSpeedGrade({ ...next, sampleCount: speedSampleCount }, config),
  }
}

/**
 * Tenant gateway health is strong evidence only when the window is fresh,
 * the scope is confirmed, and the success-rate sample size is sufficient.
 * Global/unknown, stale, window-less and under-sampled data stay reference-only.
 */
export function gatewayHealthState(
  evidence: AscendGatewayEvidence | undefined,
  config: AscendConfig,
  now: number,
): GatewayHealth | undefined {
  if (!evidence) return undefined
  if (evidence.scope !== "tenant") return undefined
  if (evidence.confidence !== "high" && evidence.confidence !== "medium") return undefined
  if (hasBlockingReason(evidence)) return undefined
  if (evidence.successRate === undefined) return undefined
  if (evidence.windowStart === undefined || evidence.windowEnd === undefined) return undefined
  if (evidence.windowStart > evidence.windowEnd) return undefined
  if (evidence.windowEnd - evidence.windowStart > config.maxWindowMs) return undefined
  if (now - evidence.fetchedAt > config.freshTtlMs) return undefined
  if (futureWindow(evidence, now)) return undefined

  const samples = evidence.successSampleCount ?? evidence.sampleCount
  if (samples === undefined || !Number.isInteger(samples) || samples < config.minSamples) return undefined

  if (evidence.successRate >= config.successHealthy) {
    if (recentDegraded(evidence, config)) {
      return {
        availability: "busy",
        reasonCode: "PROVIDER_ERROR_TRANSIENT",
        confidence: "high",
        checkedAt: evidence.windowEnd,
        source: "gateway",
      }
    }
    return {
      availability: "available",
      reasonCode: "IDLE",
      confidence: "high",
      checkedAt: evidence.windowEnd,
      source: "gateway",
    }
  }
  if (evidence.successRate >= config.successRisk) {
    return {
      availability: "busy",
      reasonCode: "PROVIDER_ERROR_TRANSIENT",
      confidence: "high",
      checkedAt: evidence.windowEnd,
      source: "gateway",
    }
  }
  return {
    availability: "unavailable",
    reasonCode: "PROVIDER_UNAVAILABLE",
    confidence: "high",
    checkedAt: evidence.windowEnd,
    source: "gateway",
  }
}

export * as ModelStatusGateway from "./gateway"
