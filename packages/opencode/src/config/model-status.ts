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
  sweep_ms: Schema.optional(PositiveInt).annotate({
    description: "How often stale health and leaked request entries are swept (default: 5000)",
  }),
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export type Info = Schema.Schema.Type<typeof Info>

export * as ConfigModelStatus from "./model-status"
