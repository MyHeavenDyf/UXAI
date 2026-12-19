export * as ConfigModelRouting from "./model-routing"

import { Schema } from "effect"

export const Info = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  failoverEnabled: Schema.optional(Schema.Boolean),
  idleTimeoutMs: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(15_000),
      Schema.isLessThanOrEqualTo(600_000),
      Schema.isMultipleOf(1000),
    ),
  ),
  allowedModels: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description:
      "Explicitly approved provider/model IDs for Auto: data transfer and task quality must be approved before inclusion. Empty means deny all.",
  }),
})
