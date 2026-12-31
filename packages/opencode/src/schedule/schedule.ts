import { BusEvent } from "@/bus/bus-event"
import { InstanceState } from "@/effect/instance-state"
import { NotFoundError } from "@/storage/storage"
import { Database } from "@/storage/db"
import { Permission } from "@/permission"
import { ModelID, ProviderID } from "@/provider/schema"
import { SessionID } from "@/session/schema"
import { SyncEvent } from "@/sync"
import { Effect, Layer, Context, Schema, Types } from "effect"
import { and, desc, eq, inArray, or } from "drizzle-orm"
import { zod } from "@/util/effect-zod"
import { optionalOmitUndefined, withStatics } from "@/util/schema"
import { type ScheduleSpec, buildSpec, describe, expiryFor, nextRun, validateSpec } from "./cron"
import { ScheduleID, ScheduleRunID } from "./schema"
import { ScheduleRunTable, ScheduleTaskTable, type ScheduleSource, type ScheduleStatus } from "./schedule.sql"
import type { ScheduleKind } from "./schedule.sql"

export class InvalidError extends Schema.TaggedErrorClass<InvalidError>()("ScheduleInvalidError", {
  message: Schema.String,
}) {}

export type NotFound = InstanceType<typeof NotFoundError>

export const Model = Schema.Struct({
  providerID: ProviderID,
  modelID: ModelID,
  variant: Schema.optional(Schema.String),
}).annotate({ identifier: "ScheduleModel" })

export const ScheduleSpecSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("once"), run_at: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("daily"), time: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("weekly"), days: Schema.Array(Schema.Number), time: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("monthly"), day: Schema.Number, time: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("interval"), seconds: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("cron"), expr: Schema.String }),
]).annotate({ identifier: "ScheduleSpec" })

export const Info = Schema.Struct({
  id: ScheduleID,
  directory: Schema.String,
  name: optionalOmitUndefined(Schema.NullOr(Schema.String)),
  prompt: Schema.String,
  schedule_kind: Schema.Literals(["once", "daily", "weekly", "monthly", "interval", "cron"]),
  schedule: ScheduleSpecSchema,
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

// Explicit schedule fields: which ones are required depends on schedule_kind —
// validateSpec enforces per-kind (time for daily/weekly/monthly, days for
// weekly, day for monthly, run_at for once, seconds for interval, expr for
// cron). Both the agent tool and the HTTP API surface these fields directly so
// users must state them explicitly.
export const CreateInput = Schema.Struct({
  name: Schema.optional(Schema.String),
  prompt: Schema.String,
  schedule_kind: Schema.Literals(["once", "daily", "weekly", "monthly", "interval", "cron"]),
  time: Schema.optional(Schema.String),
  days: Schema.optional(Schema.mutable(Schema.Array(Schema.Number))),
  day: Schema.optional(Schema.Number),
  run_at: Schema.optional(Schema.String),
  seconds: Schema.optional(Schema.Number),
  expr: Schema.optional(Schema.String),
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

// Partial update: absent fields keep their stored values. A null model/agent
// explicitly clears the override (the edit dialog's "默认模型" option), which
// plain absence cannot express. Spec fields merge with the stored spec so
// "change the time" does not require resending days/day/expr.
export const UpdateInput = Schema.Struct({
  name: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  schedule_kind: Schema.optional(Schema.Literals(["once", "daily", "weekly", "monthly", "interval", "cron"])),
  time: Schema.optional(Schema.String),
  days: Schema.optional(Schema.mutable(Schema.Array(Schema.Number))),
  day: Schema.optional(Schema.Number),
  run_at: Schema.optional(Schema.String),
  seconds: Schema.optional(Schema.Number),
  expr: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Model)),
  timeout_ms: Schema.optional(Schema.Number),
})
  .annotate({ identifier: "ScheduleUpdate" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type UpdateInput = Types.DeepMutable<Schema.Schema.Type<typeof UpdateInput>>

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
  Updated: SyncEvent.define({
    type: "schedule.updated",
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
  // 执行会话创建成功即回填 run.session_id 并广播:前端(会话头闹钟入口、侧栏
  // 定时任务分区)从执行一开始就能建立 session ↔ task 映射,不必等 run 结束;
  // run 被中断(进程退出/实例销毁)时归属也已落库。
  RunSession: BusEvent.define(
    "schedule.run.session",
    Schema.Struct({
      taskID: ScheduleID,
      runID: ScheduleRunID,
      sessionID: SessionID,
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

/** Whether two schedule specs describe the same cadence (used to detect no-op edits). */
function sameSpec(a: ScheduleSpec, b: ScheduleSpec): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === "once" && b.kind === "once") return a.run_at === b.run_at
  if (a.kind === "interval" && b.kind === "interval") return a.seconds === b.seconds
  if (a.kind === "cron" && b.kind === "cron") return a.expr === b.expr
  if (a.kind === "daily" && b.kind === "daily") return a.time === b.time
  if (a.kind === "weekly" && b.kind === "weekly") {
    return a.time === b.time && a.days.length === b.days.length && a.days.every((day, index) => day === b.days[index])
  }
  if (a.kind === "monthly" && b.kind === "monthly") return a.time === b.time && a.day === b.day
  return false
}

/** Next fire time for a task after `from`; undefined when the task is done
 *  (one-shot) or its schedule can never match again. */
export function computeNextRun(row: TaskRow, from: number): number | undefined {
  return nextRun(row.schedule, from)
}

/** Plain-language summary of a stored task's schedule. */
export function describeTask(row: Pick<TaskRow, "schedule">): string {
  return describe(row.schedule)
}

export const history = Effect.fn("Schedule.history")(function* () {
  const directory = yield* InstanceState.directory
  return Database.use((db) => {
    // A long-running task must stay visible even after 200 newer runs.
    const recent = db
      .select({ id: ScheduleRunTable.id })
      .from(ScheduleRunTable)
      .innerJoin(ScheduleTaskTable, eq(ScheduleRunTable.task_id, ScheduleTaskTable.id))
      .where(eq(ScheduleTaskTable.directory, directory))
      .orderBy(desc(ScheduleRunTable.started_at))
      .limit(200)
    return db
      .select({
        id: ScheduleRunTable.id,
        task_id: ScheduleTaskTable.id,
        name: ScheduleTaskTable.name,
        status: ScheduleRunTable.status,
        started_at: ScheduleRunTable.started_at,
        // Null when the run's session was deleted: run rows stay as the audit
        // trail, so the UI must not assume a navigable target exists.
        session_id: ScheduleRunTable.session_id,
        // Task's agent decides the run session's surface (octo_make → Design,
        // octo_insight → Insight); the UI uses it to route the history jump.
        agent: ScheduleTaskTable.agent,
      })
      .from(ScheduleRunTable)
      .innerJoin(ScheduleTaskTable, eq(ScheduleRunTable.task_id, ScheduleTaskTable.id))
      .where(
        and(
          eq(ScheduleTaskTable.directory, directory),
          or(eq(ScheduleRunTable.status, "running"), inArray(ScheduleRunTable.id, recent)),
        ),
      )
      .orderBy(desc(ScheduleRunTable.started_at))
      .all()
  })
})

export const setEnabled = Effect.fn("Schedule.setEnabled")(function* (id: ScheduleID, enabled: boolean) {
  const directory = yield* InstanceState.directory
  const row = Database.use((db) => db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, id)).get())
  if (!row || row.directory !== directory) return yield* new InvalidError({ message: "任务不存在" })
  const now = Date.now()
  const next = enabled ? computeNextRun(row, now) : row.next_run_at
  if (next === undefined || (enabled && row.expires_at && row.expires_at <= now))
    return yield* new InvalidError({ message: "计划时间已过，请重新创建任务" })
  Database.use((db) =>
    db
      .update(ScheduleTaskTable)
      .set({ status: enabled ? "enabled" : "paused", next_run_at: next, time_updated: now })
      .where(eq(ScheduleTaskTable.id, id))
      .run(),
  )
  return { ok: true }
})

/** Trigger an out-of-band run of an enabled task: the due time is brought
 *  forward to now so the worker's next tick (≤1s) claims it through the exact
 *  same transactional path as a scheduled fire. claim() recomputes next_run_at
 *  strictly after now, so the manual run never shadows the upcoming scheduled
 *  occurrence — it fires in addition to it. */
export const runNow = Effect.fn("Schedule.runNow")(function* (id: ScheduleID) {
  const directory = yield* InstanceState.directory
  const row = Database.use((db) => db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, id)).get())
  if (!row || row.directory !== directory) return yield* new InvalidError({ message: "任务不存在" })
  if (row.status !== "enabled") return yield* new InvalidError({ message: "任务已暂停，请先启用" })
  const now = Date.now()
  if (row.expires_at && row.expires_at <= now) return yield* new InvalidError({ message: "计划时间已过，请重新创建任务" })
  const running = Database.use((db) =>
    db
      .select({ id: ScheduleRunTable.id })
      .from(ScheduleRunTable)
      .where(and(eq(ScheduleRunTable.task_id, id), eq(ScheduleRunTable.status, "running")))
      .get(),
  )
  if (running) return yield* new InvalidError({ message: "任务正在执行中" })
  Database.use((db) =>
    db.update(ScheduleTaskTable).set({ next_run_at: now, time_updated: now }).where(eq(ScheduleTaskTable.id, id)).run(),
  )
  return { ok: true }
})

export const rename = Effect.fn("Schedule.rename")(function* (id: ScheduleID, name: string) {
  const directory = yield* InstanceState.directory
  const row = Database.use((db) => db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, id)).get())
  if (!row || row.directory !== directory) return yield* new InvalidError({ message: "任务不存在" })
  const trimmed = name.trim()
  if (!trimmed) return yield* new InvalidError({ message: "任务名称不能为空" })
  Database.use((db) =>
    db
      .update(ScheduleTaskTable)
      .set({ name: trimmed, time_updated: Date.now() })
      .where(eq(ScheduleTaskTable.id, id))
      .run(),
  )
  return { ok: true }
})

export interface Interface {
  readonly create: (input: CreateInput) => Effect.Effect<Info, InvalidError>
  readonly get: (taskID: ScheduleID) => Effect.Effect<Info, NotFound>
  readonly list: (input?: { directory?: string }) => Effect.Effect<Info[]>
  readonly update: (taskID: ScheduleID, input: UpdateInput) => Effect.Effect<Info, InvalidError | NotFound>
  readonly remove: (taskID: ScheduleID) => Effect.Effect<void, NotFound>
  readonly pause: (input: { id: ScheduleID; reason: "expired" | "completed" }) => Effect.Effect<void, NotFound>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Schedule") {}

export const layer: Layer.Layer<Service, never, SyncEvent.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sync = yield* SyncEvent.Service

    const create = Effect.fn("Schedule.create")(function* (input: CreateInput) {
      const problem = validateSpec(input.schedule_kind, input)
      if (problem) return yield* new InvalidError({ message: problem })
      const directory = yield* InstanceState.directory
      const now = Date.now()
      const spec = buildSpec(input.schedule_kind, input)
      const first = nextRun(spec, now)
      if (first === undefined) return yield* new InvalidError({ message: "Schedule never fires" })
      const info: Info = {
        id: ScheduleID.descending(),
        directory,
        name: input.name ?? input.prompt.slice(0, 60),
        prompt: input.prompt,
        schedule_kind: input.schedule_kind,
        schedule: spec,
        session_target: "isolated",
        source: input.source,
        source_session_id: input.source_session_id,
        permission: input.permission ?? HEADLESS_DENY,
        agent: input.agent,
        model: input.model,
        status: "enabled",
        next_run_at: first,
        expires_at: expiryFor(input.schedule_kind) === undefined ? undefined : now + expiryFor(input.schedule_kind)!,
        // Retain the numeric field for older clients. Runs have no time limit.
        timeout_ms: input.timeout_ms ?? 0,
        time_created: now,
        time_updated: now,
      }
      yield* sync.run(Event.Created, { taskID: info.id, info })
      return info
    })

    const get = Effect.fn("Schedule.get")(function* (taskID: ScheduleID) {
      const row = Database.use((db) =>
        db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, taskID)).get(),
      )
      if (!row) return yield* Effect.fail(new NotFoundError({ message: `Scheduled task not found: ${taskID}` }))
      return fromRow(row)
    })

    // Partial update of a task. Absent fields keep their stored values; spec
    // fields merge with the stored spec (change the time without resending
    // days). Schedule revalidation only runs when a schedule field was sent —
    // name/prompt-only edits must keep working on a fired once task whose
    // stored run_at is already in the past. next_run_at is recomputed from the
    // merged spec so the worker picks up the new timing; status is untouched
    // (use setEnabled). Emits schedule.updated so clients refresh.
    const update = Effect.fn("Schedule.update")(function* (taskID: ScheduleID, input: UpdateInput) {
      const directory = yield* InstanceState.directory
      const row = Database.use((db) => db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, taskID)).get())
      if (!row) return yield* Effect.fail(new NotFoundError({ message: `Scheduled task not found: ${taskID}` }))
      if (row.directory !== directory) return yield* new InvalidError({ message: "任务不存在" })
      const now = Date.now()

      const prompt = input.prompt === undefined ? row.prompt : input.prompt.trim()
      if (input.prompt !== undefined && !prompt) return yield* new InvalidError({ message: "任务内容不能为空" })
      const name = input.name === undefined ? row.name : (input.name.trim() || undefined)

      const scheduleFieldsSent =
        input.schedule_kind !== undefined ||
        input.time !== undefined ||
        input.days !== undefined ||
        input.day !== undefined ||
        input.run_at !== undefined ||
        input.seconds !== undefined ||
        input.expr !== undefined
      const kind = (input.schedule_kind ?? row.schedule_kind) as ScheduleKind
      // Merge spec fields: take the input's, else carry the stored one forward
      // (only the fields meaningful for the effective kind).
      const fields = {
        time: input.time ??
          (row.schedule.kind === "daily" || row.schedule.kind === "weekly" || row.schedule.kind === "monthly"
            ? row.schedule.time
            : undefined),
        days: input.days ?? (row.schedule.kind === "weekly" ? [...row.schedule.days] : undefined),
        day: input.day ?? (row.schedule.kind === "monthly" ? row.schedule.day : undefined),
        run_at: input.run_at ?? (row.schedule.kind === "once" ? new Date(row.schedule.run_at).toISOString() : undefined),
        seconds: input.seconds ?? (row.schedule.kind === "interval" ? row.schedule.seconds : undefined),
        expr: input.expr ?? (row.schedule.kind === "cron" ? row.schedule.expr : undefined),
      }
      // A client that resends the unchanged spec (the edit dialog sends every
      // field) must not revalidate a fired `once` task or move its next run
      // (ninth review P1-39).
      const candidate = (() => {
        try {
          return buildSpec(kind, fields)
        } catch {
          return undefined
        }
      })()
      const scheduleTouched = scheduleFieldsSent && (candidate === undefined || !sameSpec(candidate, row.schedule))
      if (scheduleTouched) {
        const problem = validateSpec(kind, fields)
        if (problem) return yield* new InvalidError({ message: problem })
        if (nextRun(buildSpec(kind, fields), now) === undefined)
          return yield* new InvalidError({ message: "Schedule never fires" })
      }
      const spec = scheduleTouched ? buildSpec(kind, fields) : row.schedule

      const info: Info = {
        id: row.id,
        directory: row.directory,
        name: name ?? prompt.slice(0, 60),
        prompt,
        schedule_kind: kind,
        schedule: spec,
        timezone: row.timezone ?? undefined,
        session_target: row.session_target,
        source: row.source,
        source_session_id: row.source_session_id ?? undefined,
        permission: row.permission ?? undefined,
        // null clears the override; absent keeps the stored one.
        agent: input.agent === undefined ? (row.agent ?? undefined) : (input.agent ?? undefined),
        model: input.model === undefined ? (row.model ?? undefined) : (input.model ?? undefined),
        status: row.status,
        next_run_at: scheduleTouched ? nextRun(spec, now)! : row.next_run_at,
        last_run_at: row.last_run_at ?? undefined,
        // Kind change restarts the expiry window (same formula as create);
        // same-kind edits keep the original expiry.
        expires_at:
          scheduleTouched && kind !== row.schedule_kind
            ? expiryFor(kind) === undefined
              ? undefined
              : now + expiryFor(kind)!
            : (row.expires_at ?? undefined),
        timeout_ms: input.timeout_ms ?? row.timeout_ms,
        time_created: row.time_created,
        time_updated: now,
      }
      yield* sync.run(Event.Updated, { taskID: row.id, info })
      return info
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
      const row = Database.use((db) =>
        db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, taskID)).get(),
      )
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

    return Service.of({ create, get, list, update, remove, pause })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(SyncEvent.defaultLayer))

export * as Schedule from "./schedule"
