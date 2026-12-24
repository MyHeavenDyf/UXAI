import type { SpeedConfig } from "./speed"

export const ASCEND_REASON = {
  stale: "ASCEND_METRICS_STALE",
  globalScope: "ASCEND_METRICS_GLOBAL_SCOPE",
  scopeUnknown: "ASCEND_METRICS_SCOPE_UNKNOWN",
  fetchFailed: "ASCEND_METRICS_FETCH_FAILED",
  mappingMissing: "MODEL_NAME_MAPPING_MISSING",
  windowMissing: "ASCEND_METRICS_WINDOW_MISSING",
  invalidWindow: "ASCEND_METRICS_WINDOW_INVALID",
  recentDegraded: "ASCEND_RECENT_DEGRADED",
} as const

export type AscendTpsGrade = "fast" | "medium" | "slow"

/** TPS grade thresholds live in ModelStatus config; the UI only renders the result. */
export function ascendTpsGrade(
  avgTps: number | undefined,
  config: Pick<AscendConfig, "tpsFast" | "tpsMedium">,
): AscendTpsGrade | undefined {
  if (avgTps === undefined || !Number.isFinite(avgTps)) return undefined
  if (avgTps >= config.tpsFast) return "fast"
  if (avgTps >= config.tpsMedium) return "medium"
  return "slow"
}

/**
 * A deterministic speed grade is only exposed for confirmed tenant-scoped,
 * sufficiently credible, non-stale data. Global/unknown scope is reference only.
 */
export function ascendSpeedGrade(
  input: {
    scope: AscendConfig["dataScope"]
    confidence: "unknown" | "low" | "medium" | "high"
    reasonCodes?: readonly string[]
    avgTps?: number
    sampleCount?: number
  },
  config: Pick<AscendConfig, "tpsFast" | "tpsMedium" | "minSamples">,
): AscendTpsGrade | undefined {
  if (input.scope !== "tenant") return undefined
  if (input.confidence !== "high" && input.confidence !== "medium") return undefined
  if (input.reasonCodes?.includes(ASCEND_REASON.stale)) return undefined
  // Without a valid sample count the raw metric may be shown, but no grade.
  if (
    input.sampleCount === undefined ||
    !Number.isInteger(input.sampleCount) ||
    input.sampleCount < config.minSamples
  ) {
    return undefined
  }
  return ascendTpsGrade(input.avgTps, config)
}

export interface AscendOriginSource {
  summaryUrl?: string
  apiKey?: string
  headers?: Record<string, string>
}

export interface AscendConfig {
  enabled: boolean
  /** Exact inference hostnames that should use the Ascend performance API. */
  inferenceHosts: string[]
  /** Ascend performance summary endpoint. No requests are made until this is configured. */
  summaryUrl?: string
  apiKey?: string
  headers?: Record<string, string>
  /**
   * Optional explicit mapping from inference origin to Summary API source/auth.
   * Origins without an entry share the top-level summaryUrl/apiKey/headers.
   */
  originSources?: Record<string, AscendOriginSource>
  /** Scope of the returned statistics. Unknown must never be treated as tenant-scoped. */
  dataScope: "tenant" | "global" | "unknown"
  /** Explicit confirmation that the real API scope has been verified (required for tenant). */
  dataScopeConfirmed: boolean
  /** Minimum gateway sample count before tenant data may be marked high confidence. */
  minSamples: number
  /** A gateway window ending within this age may participate in health and Auto decisions. */
  freshTtlMs: number
  /** Gateway data older than this is reference/history only. */
  referenceTtlMs: number
  /** A single gateway window longer than this is too coarse to use as a strong signal. */
  maxWindowMs: number
  /** Tenant gateway success-rate thresholds (percentage, 0-100). */
  successHealthy: number
  successRisk: number
  /** TPS grade thresholds shared with the UI. */
  tpsFast: number
  tpsMedium: number
  intervalMs: number
  timeoutMs: number
  maxModelsPerRequest: number
}

/**
 * Runtime defaults for the model status module. Overridable through
 * `config.model_status` (see `src/config/model-status.ts`) and hard-disabled
 * through `Flag.OCTO_DISABLE_MODEL_STATUS`.
 */
/** Independent real-inference timeout avoidance windows (consecutive failures 1/2/3+). */
export const INFERENCE_TIMEOUT_COOLDOWNS_MS = [60_000, 180_000, 300_000] as const

/** Expiry window for an inference-timeout record after its last observed failure. */
export const INFERENCE_TIMEOUT_EXPIRE_MS = 15 * 60_000

export const DEFAULTS = {
  /** Automatic provider health probe interval. */
  intervalMs: 60_000,
  /** Per-probe timeout. */
  timeoutMs: 5_000,
  /** Maximum number of provider instances probed concurrently. */
  concurrency: 3,
  /** Health cache TTL. Must stay >= 2x intervalMs so states are not permanently stale. */
  ttlMs: 150_000,
  /** Consecutive provider-side failures before the provider is degraded (yellow). */
  degradedThreshold: 2,
  /** Consecutive provider-side failures before the provider is unavailable (red). */
  unavailableThreshold: 3,
  /** Startup probes are issued in batches of this size. */
  startupBatch: 2,
  /** Delay between startup batches. */
  startupBatchGapMs: 1_000,
  /** Minimum interval between manual refreshes. */
  manualMinIntervalMs: 5_000,
  /** Safety net: tracked requests older than this are dropped. */
  maxRequestAgeMs: 30 * 60_000,
  /** In-flight wait (no first token yet) above which the model counts as unresponsive. */
  inflightSlowMs: 60_000,
  /** Earlier in-flight wait risk threshold used only to lower Auto routing priority (no colour change). */
  inflightRiskMs: 15_000,
  /** How often stale health / leaked request entries are swept. */
  sweepMs: 5_000,
  /** Speed inference (local measurement only, never a provider load claim). */
  speed: {
    enabled: true,
    minSamples: 5,
    window: 20,
    slowRatio: 1.6,
    absoluteFloorMs: 1_500,
    absoluteTtftMs: 5_000,
    absoluteTpsMin: 10,
    slowShare: 0.6,
    consecutiveSlow: 2,
    recoverConsecutive: 2,
    staleMs: 10 * 60_000,
    probeFallback: false,
    probeAbsoluteMs: 3_000,
    probeConsecutiveSlow: 3,
  },
  ascend: {
    enabled: true,
    inferenceHosts: [] as string[],
    summaryUrl: undefined as string | undefined,
    apiKey: undefined as string | undefined,
    headers: undefined as Record<string, string> | undefined,
    originSources: undefined as Record<string, AscendOriginSource> | undefined,
    dataScope: "unknown" as const,
    dataScopeConfirmed: false,
    minSamples: 20,
    freshTtlMs: 15 * 60_000,
    referenceTtlMs: 30 * 60_000,
    maxWindowMs: 25 * 60 * 60_000,
    successHealthy: 98,
    successRisk: 80,
    tpsFast: 60,
    tpsMedium: 30,
    intervalMs: 5 * 60_000,
    timeoutMs: 10_000,
    maxModelsPerRequest: 20,
  },
} as const

export type Config = {
  intervalMs: number
  timeoutMs: number
  concurrency: number
  ttlMs: number
  degradedThreshold: number
  unavailableThreshold: number
  startupBatch: number
  startupBatchGapMs: number
  manualMinIntervalMs: number
  maxRequestAgeMs: number
  inflightSlowMs: number
  inflightRiskMs: number
  sweepMs: number
  speed: SpeedConfig
  ascend: AscendConfig
}

export interface Overrides {
  enabled?: boolean
  interval_ms?: number
  timeout_ms?: number
  concurrency?: number
  ttl_ms?: number
  degraded_threshold?: number
  unavailable_threshold?: number
  startup_batch?: number
  startup_batch_gap_ms?: number
  manual_min_interval_ms?: number
  max_request_age_ms?: number
  inflight_slow_ms?: number
  inflight_risk_ms?: number
  sweep_ms?: number
  speed?: {
    enabled?: boolean
    min_samples?: number
    window?: number
    slow_ratio?: number
    absolute_floor_ms?: number
    absolute_ttft_ms?: number
    absolute_tps_min?: number
    slow_share?: number
    consecutive_slow?: number
    recover_consecutive?: number
    stale_ms?: number
    probe_fallback?: boolean
    probe_absolute_ms?: number
    probe_consecutive_slow?: number
  }
  ascend?: {
    enabled?: boolean
    inference_hosts?: string[]
    summary_url?: string
    api_key?: string
    headers?: Record<string, string>
    origin_sources?: Record<
      string,
      {
        summary_url?: string
        api_key?: string
        headers?: Record<string, string>
      }
    >
    data_scope?: "tenant" | "global" | "unknown"
    data_scope_confirmed?: boolean
    min_samples?: number
    fresh_ttl_ms?: number
    reference_ttl_ms?: number
    max_window_ms?: number
    success_healthy?: number
    success_risk?: number
    tps_fast?: number
    tps_medium?: number
    interval_ms?: number
    timeout_ms?: number
    max_models_per_request?: number
  }
}

export function resolve(overrides?: Overrides): Config {
  const positive = (value: number | undefined, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback
  return {
    intervalMs: positive(overrides?.interval_ms, DEFAULTS.intervalMs),
    timeoutMs: positive(overrides?.timeout_ms, DEFAULTS.timeoutMs),
    concurrency: positive(overrides?.concurrency, DEFAULTS.concurrency),
    ttlMs: positive(overrides?.ttl_ms, DEFAULTS.ttlMs),
    degradedThreshold: positive(overrides?.degraded_threshold, DEFAULTS.degradedThreshold),
    unavailableThreshold: positive(overrides?.unavailable_threshold, DEFAULTS.unavailableThreshold),
    startupBatch: positive(overrides?.startup_batch, DEFAULTS.startupBatch),
    startupBatchGapMs: positive(overrides?.startup_batch_gap_ms, DEFAULTS.startupBatchGapMs),
    manualMinIntervalMs: positive(overrides?.manual_min_interval_ms, DEFAULTS.manualMinIntervalMs),
    maxRequestAgeMs: positive(overrides?.max_request_age_ms, DEFAULTS.maxRequestAgeMs),
    inflightSlowMs: positive(overrides?.inflight_slow_ms, DEFAULTS.inflightSlowMs),
    inflightRiskMs: positive(overrides?.inflight_risk_ms, DEFAULTS.inflightRiskMs),
    sweepMs: positive(overrides?.sweep_ms, DEFAULTS.sweepMs),
    speed: resolveSpeed(overrides?.speed),
    ascend: resolveAscend(overrides?.ascend),
  }
}

function resolveSpeed(overrides?: NonNullable<Overrides["speed"]>): SpeedConfig {
  const positive = (value: number | undefined, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback
  const ratio = (value: number | undefined, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1 ? value : fallback
  return {
    enabled: overrides?.enabled ?? DEFAULTS.speed.enabled,
    minSamples: positive(overrides?.min_samples, DEFAULTS.speed.minSamples),
    window: positive(overrides?.window, DEFAULTS.speed.window),
    slowRatio: positive(overrides?.slow_ratio, DEFAULTS.speed.slowRatio),
    absoluteFloorMs: positive(overrides?.absolute_floor_ms, DEFAULTS.speed.absoluteFloorMs),
    absoluteTtftMs: positive(overrides?.absolute_ttft_ms, DEFAULTS.speed.absoluteTtftMs),
    absoluteTpsMin: positive(overrides?.absolute_tps_min, DEFAULTS.speed.absoluteTpsMin),
    slowShare: ratio(overrides?.slow_share, DEFAULTS.speed.slowShare),
    consecutiveSlow: positive(overrides?.consecutive_slow, DEFAULTS.speed.consecutiveSlow),
    recoverConsecutive: positive(overrides?.recover_consecutive, DEFAULTS.speed.recoverConsecutive),
    staleMs: positive(overrides?.stale_ms, DEFAULTS.speed.staleMs),
    probeFallback: overrides?.probe_fallback ?? DEFAULTS.speed.probeFallback,
    probeAbsoluteMs: positive(overrides?.probe_absolute_ms, DEFAULTS.speed.probeAbsoluteMs),
    probeConsecutiveSlow: positive(overrides?.probe_consecutive_slow, DEFAULTS.speed.probeConsecutiveSlow),
  }
}

function resolveOriginSources(
  input?: NonNullable<Overrides["ascend"]>["origin_sources"],
): Record<string, AscendOriginSource> | undefined {
  if (!input) return undefined
  const entries: [string, AscendOriginSource][] = []
  for (const [rawOrigin, raw] of Object.entries(input)) {
    if (!raw) continue
    let origin: string
    try {
      origin = new URL(rawOrigin).origin.toLowerCase()
    } catch {
      continue
    }
    const source: AscendOriginSource = {}
    if (typeof raw.summary_url === "string" && raw.summary_url.trim() !== "") source.summaryUrl = raw.summary_url.trim()
    // Keep "" for an origin source: it explicitly overrides the top-level key with no auth.
    if (raw.api_key !== undefined) source.apiKey = raw.api_key
    if (raw.headers) {
      source.headers = Object.fromEntries(Object.entries(raw.headers).filter(([, value]) => value !== ""))
    }
    entries.push([origin, source])
  }
  return entries.length ? Object.fromEntries(entries) : undefined
}

function resolveAscend(overrides?: NonNullable<Overrides["ascend"]>): AscendConfig {
  const positive = (value: number | undefined, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback
  const percentage = (value: number | undefined, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 100 ? value : fallback
  const inferenceHosts = Array.isArray(overrides?.inference_hosts)
    ? [...new Set(overrides.inference_hosts.map((host) => host.trim().toLowerCase()).filter(Boolean))]
    : []
  const requestedScope = overrides?.data_scope ?? DEFAULTS.ascend.dataScope
  const dataScopeConfirmed = overrides?.data_scope_confirmed === true
  // Tenant scope is never assumed: it must be explicitly confirmed after API verification.
  const dataScope = requestedScope === "tenant" && !dataScopeConfirmed ? "unknown" : requestedScope
  const originSources = resolveOriginSources(overrides?.origin_sources)
  return {
    enabled: overrides?.enabled ?? DEFAULTS.ascend.enabled,
    inferenceHosts,
    summaryUrl: overrides?.summary_url?.trim() || undefined,
    apiKey: typeof overrides?.api_key === "string" && overrides.api_key.trim() !== "" ? overrides.api_key : undefined,
    headers: overrides?.headers
      ? Object.fromEntries(Object.entries(overrides.headers).filter(([, value]) => value !== ""))
      : undefined,
    originSources,
    dataScope,
    dataScopeConfirmed,
    minSamples: positive(overrides?.min_samples, DEFAULTS.ascend.minSamples),
    freshTtlMs: positive(overrides?.fresh_ttl_ms, DEFAULTS.ascend.freshTtlMs),
    referenceTtlMs: positive(overrides?.reference_ttl_ms, DEFAULTS.ascend.referenceTtlMs),
    maxWindowMs: positive(overrides?.max_window_ms, DEFAULTS.ascend.maxWindowMs),
    successHealthy: percentage(overrides?.success_healthy, DEFAULTS.ascend.successHealthy),
    successRisk: percentage(overrides?.success_risk, DEFAULTS.ascend.successRisk),
    tpsFast: positive(overrides?.tps_fast, DEFAULTS.ascend.tpsFast),
    tpsMedium: positive(overrides?.tps_medium, DEFAULTS.ascend.tpsMedium),
    intervalMs: positive(overrides?.interval_ms, DEFAULTS.ascend.intervalMs),
    timeoutMs: positive(overrides?.timeout_ms, DEFAULTS.ascend.timeoutMs),
    maxModelsPerRequest: positive(overrides?.max_models_per_request, DEFAULTS.ascend.maxModelsPerRequest),
  }
}

export * as ModelStatusConfig from "./config"
