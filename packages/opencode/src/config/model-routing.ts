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
})
