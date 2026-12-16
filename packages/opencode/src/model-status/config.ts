/**
 * Runtime defaults for the model status module. Overridable through
 * `config.model_status` (see `src/config/model-status.ts`) and hard-disabled
 * through `Flag.OCTO_DISABLE_MODEL_STATUS`.
 */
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
  /** How often stale health / leaked request entries are swept. */
  sweepMs: 5_000,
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
  sweepMs: number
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
  sweep_ms?: number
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
    sweepMs: positive(overrides?.sweep_ms, DEFAULTS.sweepMs),
  }
}

export * as ModelStatusConfig from "./config"
