import type { SpeedConfig } from "./speed"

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

export * as ModelStatusConfig from "./config"
