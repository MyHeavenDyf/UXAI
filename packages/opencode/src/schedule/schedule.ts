import { BusEvent } from "@/bus/bus-event"
import { InstanceState } from "@/effect/instance-state"
import { NotFoundError } from "@/storage/storage"
import { Database } from "@/storage/db"
import { Permission } from "@/permission"
import { ModelID, ProviderID } from "@/provider/schema"
import { SessionID } from "@/session/schema"
import { SyncEvent } from "@/sync"
import { Effect, Layer, Context, Schema, Types } from "effect"
import { desc, eq } from "drizzle-orm"
import { zod } from "@/util/effect-zod"
import { optionalOmitUndefined, withStatics } from "@/util/schema"
import { next as nextOccurrence, validateSpec } from "./cron"
import { ScheduleID, ScheduleRunID } from "./schema"
import { ScheduleTaskTable, type ScheduleKind, type ScheduleSource, type ScheduleStatus } from "./schedule.sql"

export class InvalidError extends Schema.TaggedErrorClass<InvalidError>()("ScheduleInvalidError", {
  message: Schema.String,
}) {}

export type NotFound = InstanceType<typeof NotFoundError>

export const Model = Schema.Struct({
  providerID: ProviderID,
  modelID: ModelID,
  variant: Schema.optional(Schema.String),
}).annotate({ identifier: "ScheduleModel" })

export const Info = Schema.Struct({
  id: ScheduleID,
  directory: Schema.String,
  name: optionalOmitUndefined(Schema.NullOr(Schema.String)),
  prompt: Schema.String,
  schedule_kind: Schema.Literals(["once", "interval", "cron"]),
  schedule: Schema.String,
  timezone: optionalOmitUndefined(Schema.NullOr(Schema.String)),
  session_target: Schema.Literal("isolated"),
  source: Schema.Literals(["agent", "user"]),
  source_session_id: optionalOmitUndefined(Schema.NullOr(SessionID)),
  permission: optionalOmitUndefined(Schema.NullOr(Permission.Ruleset)),
  agent: optionalOmitUndefined(Schema.NullOr(Schema.String)),
  model: optionalOmitUndefined(Schema.NullOr(Model)),
  status: Schema.Literals(["enabled", "paused"]),
  next_run_at: Schema.Number,
  last_run_at: optionalOmitUndefined(Schema.NullOr(Schema.Number)),
  expires_at: optionalOmitUndefined(Schema.NullOr(Schema.Number)),
  timeout_ms: Schema.Number,
  time_created: Schema.Number,
  time_updated: Schema.Number,
})
  .annotate({ identifier: "ScheduleTask" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type Info = Types.DeepMutable<Schema.Schema.Type<typeof Info>>

export const CreateInput = Schema.Struct({
  name: Schema.optional(Schema.String),
  prompt: Schema.String,
  schedule_kind: Schema.Literals(["once", "interval", "cron"]),
  schedule: Schema.String,
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Model),
  timeout_ms: Schema.optional(Schema.Number),
  source: Schema.Literals(["agent", "user"]),
  source_session_id: Schema.optional(SessionID),
  permission: Schema.optional(Permission.Ruleset),
})
  .annotate({ identifier: "ScheduleCreate" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type CreateInput = Types.DeepMutable<Schema.Schema.Type<typeof CreateInput>>

const TaskEventSchema = Schema.Struct({
  taskID: ScheduleID,
  info: Info,
})

export const Event = {
  Created: SyncEvent.define({
    type: "schedule.created",
    version: 1,
    aggregate: "taskID",
    schema: TaskEventSchema,
  }),
  Deleted: SyncEvent.define({
    type: "schedule.deleted",
    version: 1,
    aggregate: "taskID",
    schema: TaskEventSchema,
  }),
  Paused: SyncEvent.define({
    type: "schedule.paused",
    version: 1,
    aggregate: "taskID",
    schema: Schema.Struct({
      taskID: ScheduleID,
      reason: Schema.Literals(["expired", "completed"]),
    }),
  }),
  RunStarted: BusEvent.define(
    "schedule.run.started",
    Schema.Struct({
      taskID: ScheduleID,
      runID: ScheduleRunID,
    }),
  ),
  RunFinished: BusEvent.define(
    "schedule.run.finished",
    Schema.Struct({
      taskID: ScheduleID,
      runID: ScheduleRunID,
      status: Schema.Literals(["success", "error", "skipped"]),
      error: Schema.optional(Schema.String),
    }),
  ),
}

export type TaskRow = typeof ScheduleTaskTable.$inferSelect

export function fromRow(row: TaskRow): Info {
  return {
    id: row.id,
    directory: row.directory,
    name: row.name ?? undefined,
    prompt: row.prompt,
    schedule_kind: row.schedule_kind,
    schedule: row.schedule,
    timezone: row.timezone ?? undefined,
    session_target: row.session_target,
    source: row.source,
    source_session_id: row.source_session_id ?? undefined,
    permission: row.permission ?? undefined,
    agent: row.agent ?? undefined,
    model: row.model ?? undefined,
    status: row.status,
    next_run_at: row.next_run_at,
    last_run_at: row.last_run_at ?? undefined,
    expires_at: row.expires_at ?? undefined,
    timeout_ms: row.timeout_ms,
    time_created: row.time_created,
    time_updated: row.time_updated,
  }
}

export function toRow(info: Info): TaskRow {
  return {
    id: info.id,
    directory: info.directory,
    name: info.name ?? null,
    prompt: info.prompt,
    schedule_kind: info.schedule_kind,
    schedule: info.schedule,
    timezone: info.timezone ?? null,
    session_target: info.session_target,
    source: info.source,
    source_session_id: info.source_session_id ?? null,
    permission: info.permission ?? null,
    agent: info.agent ?? null,
    model: info.model ?? null,
    status: info.status,
    next_run_at: info.next_run_at,
    last_run_at: info.last_run_at ?? null,
    expires_at: info.expires_at ?? null,
    timeout_ms: info.timeout_ms,
    time_created: info.time_created,
    time_updated: info.time_updated,
  }
}

/** Deny rules appended to every frozen snapshot: scheduled runs are headless,
 *  so interactive permissions (question / plan) must never be reachable, and
 *  denying the `schedule` permission stops scheduled runs from creating more
 *  scheduled tasks (anti self-perpetuation). evaluate() is findLast-based, so
 *  these must come *after* the inherited snapshot rules. */
export const HEADLESS_DENY: Permission.Ruleset = [
  { permission: "schedule", pattern: "*", action: "deny" },
  { permission: "question", pattern: "*", action: "deny" },
  { permission: "plan_enter", pattern: "*", action: "deny" },
  { permission: "plan_exit", pattern: "*", action: "deny" },
]

const EXPIRY_MS = 30 * 24 * 60 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 900_000

/** Next fire time for a task after `from`; undefined when the task is done
 *  (one-shot) or its cron can never match again. */
export function computeNextRun(row: TaskRow, from: number): number | undefined {
  if (row.schedule_kind === "once") return undefined
  return nextOccurrence(row.schedule_kind, row.schedule, from)
}

export interface Interface {
  readonly create: (input: CreateInput) => Effect.Effect<Info, InvalidError>
  readonly get: (taskID: ScheduleID) => Effect.Effect<Info, NotFound>
  readonly list: (input?: { directory?: string }) => Effect.Effect<Info[]>
  readonly remove: (taskID: ScheduleID) => Effect.Effect<void, NotFound>
  readonly pause: (input: { id: ScheduleID; reason: "expired" | "completed" }) => Effect.Effect<void, NotFound>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Schedule") {}

export const layer: Layer.Layer<Service, never, SyncEvent.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sync = yield* SyncEvent.Service

    const create = Effect.fn("Schedule.create")(function* (input: CreateInput) {
      const problem = validateSpec(input.schedule_kind, input.schedule)
      if (problem) return yield* new InvalidError({ message: problem })
      const directory = yield* InstanceState.directory
      const now = Date.now()
      const first = nextOccurrence(input.schedule_kind, input.schedule, now)
      if (first === undefined) return yield* new InvalidError({ message: `Schedule never fires: ${input.schedule}` })
      const info: Info = {
        id: ScheduleID.descending(),
        directory,
        name: input.name ?? input.prompt.slice(0, 60),
        prompt: input.prompt,
        schedule_kind: input.schedule_kind,
        schedule: input.schedule,
        session_target: "isolated",
        source: input.source,
        source_session_id: input.source_session_id,
        permission: input.permission ?? HEADLESS_DENY,
        agent: input.agent,
        model: input.model,
        status: "enabled",
        next_run_at: first,
        expires_at: input.schedule_kind === "once" ? undefined : now + EXPIRY_MS,
        timeout_ms: input.timeout_ms ?? DEFAULT_TIMEOUT_MS,
        time_created: now,
        time_updated: now,
      }
      yield* sync.run(Event.Created, { taskID: info.id, info })
      return info
    })

    const get = Effect.fn("Schedule.get")(function* (taskID: ScheduleID) {
      const row = Database.use((db) => db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, taskID)).get())
      if (!row) return yield* Effect.fail(new NotFoundError({ message: `Scheduled task not found: ${taskID}` }))
      return fromRow(row)
    })

    const list = Effect.fn("Schedule.list")(function* (input?: { directory?: string }) {
      const directory = input?.directory ?? (yield* InstanceState.directory)
      return Database.use((db) =>
        db
          .select()
          .from(ScheduleTaskTable)
          .where(eq(ScheduleTaskTable.directory, directory))
          .orderBy(desc(ScheduleTaskTable.id))
          .all(),
      ).map(fromRow)
    })

    const remove = Effect.fn("Schedule.remove")(function* (taskID: ScheduleID) {
      const row = Database.use((db) => db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, taskID)).get())
      if (!row) return yield* Effect.fail(new NotFoundError({ message: `Scheduled task not found: ${taskID}` }))
      yield* sync.run(Event.Deleted, { taskID, info: fromRow(row) })
    })

    const pause = Effect.fn("Schedule.pause")(function* (input: { id: ScheduleID; reason: "expired" | "completed" }) {
      const row = Database.use((db) =>
        db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, input.id)).get(),
      )
      if (!row) return yield* Effect.fail(new NotFoundError({ message: `Scheduled task not found: ${input.id}` }))
      yield* sync.run(Event.Paused, { taskID: input.id, reason: input.reason })
    })

    return Service.of({ create, get, list, remove, pause })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(SyncEvent.defaultLayer))

export * as Schedule from "./schedule"
