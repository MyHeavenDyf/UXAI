import { Schema } from "effect"
import { zod } from "@/util/effect-zod"
import { PositiveInt, withStatics } from "@/util/schema"

export const Info = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean).annotate({
    description: "Enable model status awareness (default: true)",
  }),
  interval_ms: Schema.optional(PositiveInt).annotate({
    description: "Automatic provider health probe interval in milliseconds (default: 60000)",
  }),
  timeout_ms: Schema.optional(PositiveInt).annotate({
    description: "Per-probe timeout in milliseconds (default: 5000)",
  }),
  concurrency: Schema.optional(PositiveInt).annotate({
    description: "Maximum number of provider instances probed concurrently (default: 3)",
  }),
  ttl_ms: Schema.optional(PositiveInt).annotate({
    description: "Health cache TTL in milliseconds (default: 150000)",
  }),
  degraded_threshold: Schema.optional(PositiveInt).annotate({
    description: "Consecutive provider failures before the provider is degraded (default: 2)",
  }),
  unavailable_threshold: Schema.optional(PositiveInt).annotate({
    description: "Consecutive provider failures before the provider is unavailable (default: 3)",
  }),
  startup_batch: Schema.optional(PositiveInt).annotate({
    description: "Number of provider instances probed per startup batch (default: 2)",
  }),
  startup_batch_gap_ms: Schema.optional(PositiveInt).annotate({
    description: "Delay between startup probe batches in milliseconds (default: 1000)",
  }),
  manual_min_interval_ms: Schema.optional(PositiveInt).annotate({
    description: "Minimum interval between manual refreshes in milliseconds (default: 5000)",
  }),
  max_request_age_ms: Schema.optional(PositiveInt).annotate({
    description: "Safety net: tracked requests older than this are dropped (default: 1800000)",
  }),
  inflight_slow_ms: Schema.optional(PositiveInt).annotate({
    description: "In-flight wait without a first token above which the model counts as unresponsive (default: 60000)",
  }),
  inflight_risk_ms: Schema.optional(PositiveInt).annotate({
    description: "In-flight first-token wait risk threshold for temporary Auto routing demotion (default: 15000)",
  }),
  sweep_ms: Schema.optional(PositiveInt).annotate({
    description: "How often stale health and leaked request entries are swept (default: 5000)",
  }),
  speed: Schema.optional(
    Schema.Struct({
      enabled: Schema.optional(Schema.Boolean).annotate({
        description: "Enable speed based colour feedback (default: true)",
      }),
      min_samples: Schema.optional(PositiveInt).annotate({ description: "Minimum samples before judging (default: 5)" }),
      window: Schema.optional(PositiveInt).annotate({ description: "Sliding window size (default: 20)" }),
      // 倍率是小数（默认 1.6），不能用 PositiveInt；仍要求 > 0。
      slow_ratio: Schema.optional(Schema.Number.check(Schema.isGreaterThan(0))).annotate({
        description: "A sample is slow above baseline * ratio, must be > 0 (default: 1.6)",
      }),
      absolute_floor_ms: Schema.optional(PositiveInt).annotate({ description: "Absolute floor for relative rule (default: 1500)" }),
      absolute_ttft_ms: Schema.optional(PositiveInt).annotate({
        description: "Sustained absolute TTFT ceiling independent of the relative baseline (default: 5000)",
      }),
      absolute_tps_min: Schema.optional(PositiveInt).annotate({
        description: "Sustained absolute throughput floor in tokens/s (default: 10)",
      }),
      slow_share: Schema.optional(
        Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1)),
      ).annotate({
        description: "Share of slow samples required to degrade, 0 < value <= 1 (default: 0.6)",
      }),
      consecutive_slow: Schema.optional(PositiveInt).annotate({ description: "Consecutive slow samples (default: 2)" }),
      recover_consecutive: Schema.optional(PositiveInt).annotate({
        description: "Consecutive normal samples to recover (default: 2)",
      }),
      stale_ms: Schema.optional(PositiveInt).annotate({ description: "Conclusion expires after this long (default: 600000)" }),
      probe_fallback: Schema.optional(Schema.Boolean).annotate({
        description: "Fall back to probe latency when there is no runtime data (default: false)",
      }),
      probe_absolute_ms: Schema.optional(PositiveInt).annotate({ description: "Probe latency threshold (default: 3000)" }),
      probe_consecutive_slow: Schema.optional(PositiveInt).annotate({
        description: "Consecutive slow probes (default: 3)",
      }),
    }),
  ).annotate({ description: "Speed based colour feedback (local measurement only)" }),
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export type Info = Schema.Schema.Type<typeof Info>

export * as ConfigModelStatus from "./model-status"
