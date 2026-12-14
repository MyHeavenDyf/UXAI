import { Schema } from "effect"

import { Identifier } from "@/id/id"
import { zod, ZodOverride } from "@/util/effect-zod"
import { withStatics } from "@/util/schema"

export const ScheduleID = Schema.String.annotate({ [ZodOverride]: Identifier.schema("schedule") }).pipe(
  Schema.brand("ScheduleID"),
  withStatics((s) => ({
    descending: (id?: string) => s.make(Identifier.descending("schedule", id)),
    zod: zod(s),
  })),
)

export type ScheduleID = Schema.Schema.Type<typeof ScheduleID>

export const ScheduleRunID = Schema.String.annotate({ [ZodOverride]: Identifier.schema("schedule_run") }).pipe(
  Schema.brand("ScheduleRunID"),
  withStatics((s) => ({
    ascending: (id?: string) => s.make(Identifier.ascending("schedule_run", id)),
    zod: zod(s),
  })),
)

export type ScheduleRunID = Schema.Schema.Type<typeof ScheduleRunID>
