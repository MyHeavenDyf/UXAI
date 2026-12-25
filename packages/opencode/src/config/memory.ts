import { Schema } from "effect"
import { zod } from "@/util/effect-zod"
import { PositiveInt, withStatics } from "@/util/schema"

export const Info = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean).annotate({
    description: "Enable cross-session auto memory (default: true)",
  }),
  personal: Schema.optional(Schema.Boolean).annotate({
    description: "Enable personal (cross-project) memory in addition to project memory (default: true)",
  }),
  model: Schema.optional(Schema.String).annotate({
    description: "Model for memory extraction in the format provider/model. Defaults to the title model.",
  }),
  budget_tokens: Schema.optional(PositiveInt).annotate({
    description:
      "Token budget for the injected memory index. When unset, the default scales with the model context window (about 1% of it, from 2000 up to 16000 tokens). Either way the budget never exceeds 1/8 of the context window.",
  }),
  extraction_interval_seconds: Schema.optional(PositiveInt).annotate({
    description: "Minimum interval between extractions per session (default: 5)",
  }),
  batch_tokens: Schema.optional(PositiveInt).annotate({
    description: "Token budget (4 chars/token estimate) for one extraction batch input (default: 4000)",
  }),
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export type Info = Schema.Schema.Type<typeof Info>

export * as ConfigMemory from "./memory"
