import { Schema } from "effect"
import { zod } from "@/util/effect-zod"
import { PositiveInt, withStatics } from "@/util/schema"

export const Info = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean).annotate({
    description: "Enable cross-session auto memory (default: false; opt-in for first release)",
  }),
  model: Schema.optional(Schema.String).annotate({
    description: "Model for memory extraction in the format provider/model. Defaults to the title model.",
  }),
  budget_tokens: Schema.optional(PositiveInt).annotate({
    description: "Token budget for the injected memory index (default: 2000)",
  }),
  extraction_interval_seconds: Schema.optional(PositiveInt).annotate({
    description: "Minimum interval between extractions per session (default: 5)",
  }),
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export type Info = Schema.Schema.Type<typeof Info>

export * as ConfigMemory from "./memory"
