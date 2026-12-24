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
  ascend: Schema.optional(
    Schema.Struct({
      enabled: Schema.optional(Schema.Boolean).annotate({
        description: "Enable Ascend performance summary collection (default: true; no requests until hosts and summary_url are configured)",
      }),
      inference_hosts: Schema.optional(Schema.Array(Schema.String)).annotate({
        description: "Exact inference hostnames identified as Ascend (e.g. models.ascend.huawei.com)",
      }),
      summary_url: Schema.optional(Schema.String).annotate({
        description: "Ascend performance summary API URL. Required to enable collection",
      }),
      api_key: Schema.optional(Schema.String).annotate({
        description: "Optional API key for the Ascend summary API; use headers for custom auth schemes",
      }),
      headers: Schema.optional(Schema.Record(Schema.String, Schema.String)).annotate({
        description: "Optional headers sent to the Ascend summary API",
      }),
      origin_sources: Schema.optional(
        Schema.Record(
          Schema.String,
          Schema.Struct({
            summary_url: Schema.optional(Schema.String),
            api_key: Schema.optional(Schema.String),
            headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
          }),
        ),
      ).annotate({
        description:
          "Optional per-inference-origin Summary API source/auth mapping. Origins without an entry share the top-level summary_url/api_key/headers.",
      }),
      data_scope: Schema.optional(Schema.Literals(["tenant", "global", "unknown"])).annotate({
        description:
          "Scope of the summary data; unknown is never treated as tenant-scoped (default: unknown). tenant is downgraded to unknown unless data_scope_confirmed is true",
      }),
      data_scope_confirmed: Schema.optional(Schema.Boolean).annotate({
        description:
          "Explicit confirmation that the Ascend API data scope has been verified; required before tenant scope is accepted (default: false)",
      }),
      min_samples: Schema.optional(PositiveInt).annotate({
        description: "Minimum gateway sample count before tenant data may be marked high confidence (default: 20)",
      }),
      fresh_ttl_ms: Schema.optional(PositiveInt).annotate({
        description: "Gateway window age (ms) within which data may participate in health/Auto decisions (default: 900000)",
      }),
      reference_ttl_ms: Schema.optional(PositiveInt).annotate({
        description: "Gateway data older than this is reference/history only (default: 1800000)",
      }),
      max_window_ms: Schema.optional(PositiveInt).annotate({
        description: "Maximum gateway statistics window length in milliseconds (default: 90000000, covers a 24h window)",
      }),
      success_healthy: Schema.optional(
        Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100)),
      ).annotate({
        description: "Tenant gateway success-rate percentage considered healthy (default: 98)",
      }),
      success_risk: Schema.optional(
        Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100)),
      ).annotate({
        description: "Tenant gateway success-rate percentage below which the model is unavailable (default: 80)",
      }),
      tps_fast: Schema.optional(PositiveInt).annotate({
        description: "TPS threshold for the fast grade (default: 60)",
      }),
      tps_medium: Schema.optional(PositiveInt).annotate({
        description: "TPS threshold for the medium grade (default: 30)",
      }),
      interval_ms: Schema.optional(PositiveInt).annotate({
        description: "Ascend summary collection interval in milliseconds (default: 300000)",
      }),
      timeout_ms: Schema.optional(PositiveInt).annotate({
        description: "Ascend summary request timeout in milliseconds (default: 10000)",
      }),
      max_models_per_request: Schema.optional(PositiveInt).annotate({
        description: "Maximum recent_model parameters per summary request (default: 20)",
      }),
    }),
  ).annotate({ description: "Ascend gateway performance summary collection" }),
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export type Info = Schema.Schema.Type<typeof Info>

export * as ConfigModelStatus from "./model-status"
