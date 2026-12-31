import { Hono } from "hono"
import { describeRoute, validator, resolver } from "hono-openapi"
import z from "zod"
import { Effect, Schema } from "effect"
import { HTTPException } from "hono/http-exception"
import { Schedule } from "@/schedule/schedule"
import { ScheduleID } from "@/schedule/schema"
import { NotFoundError } from "@/storage/storage"
import { lazy } from "@/util/lazy"
import { jsonRequest } from "./trace"
import { errors } from "../../error"

const ModelSchema = z.object({
  providerID: z.string(),
  modelID: z.string(),
  variant: z.string().optional(),
})

const ScheduleSpecSchema = z.union([
  z.object({ kind: z.literal("once"), run_at: z.number() }),
  z.object({ kind: z.literal("daily"), time: z.string() }),
  z.object({ kind: z.literal("weekly"), days: z.array(z.number()), time: z.string() }),
  z.object({ kind: z.literal("monthly"), day: z.number(), time: z.string() }),
  z.object({ kind: z.literal("interval"), seconds: z.number() }),
  z.object({ kind: z.literal("cron"), expr: z.string() }),
])

const TaskSchema = z.object({
  id: z.string(),
  directory: z.string(),
  name: z.string().nullable(),
  prompt: z.string(),
  schedule_kind: z.enum(["once", "daily", "weekly", "monthly", "interval", "cron"]),
  schedule: ScheduleSpecSchema,
  timezone: z.string().nullable(),
  session_target: z.literal("isolated"),
  source: z.enum(["agent", "user"]),
  source_session_id: z.string().nullable(),
  permission: z
    .array(z.object({ permission: z.string(), pattern: z.string(), action: z.enum(["allow", "deny", "ask"]) }))
    .nullable(),
  agent: z.string().nullable(),
  model: ModelSchema.nullable(),
  status: z.enum(["enabled", "paused"]),
  next_run_at: z.number(),
  last_run_at: z.number().nullable(),
  expires_at: z.number().nullable(),
  timeout_ms: z.number(),
  time_created: z.number(),
  time_updated: z.number(),
})

const CreatePayloadSchema = z.object({
  name: z.string().optional().meta({ description: "Display name; defaults to a slice of the prompt" }),
  prompt: z.string().meta({ description: "Self-contained prompt to execute at each scheduled run" }),
  schedule_kind: z.enum(["once", "daily", "weekly", "monthly", "interval", "cron"]).meta({
    description:
      "daily/weekly/monthly are recommended (require time, plus days for weekly / day for monthly); once (run_at), interval (seconds) and cron (expr) are free-form",
  }),
  time: z.string().optional().meta({ description: "HH:MM local timezone; required for daily/weekly/monthly" }),
  days: z.array(z.number()).optional().meta({ description: "1=Monday … 7=Sunday; required for weekly" }),
  day: z.number().optional().meta({ description: "1-31, months lacking the day are skipped; required for monthly" }),
  run_at: z.string().optional().meta({ description: "ISO 8601 datetime; required for once" }),
  seconds: z.number().optional().meta({ description: "Seconds between runs, minimum 60; required for interval" }),
  expr: z.string().optional().meta({ description: "5-field cron expression; required for cron" }),
  agent: z
    .string()
    .optional()
    .meta({ description: "Agent name for the run; decides which surface shows the run session" }),
  model: ModelSchema.optional().meta({ description: "Model override for the run" }),
  timeout_ms: z.number().optional().meta({ description: "Legacy field. Scheduled runs have no time limit." }),
})

const UpdatePayloadSchema = z.object({
  name: z.string().optional().meta({ description: "Display name; empty falls back to a slice of the prompt" }),
  prompt: z.string().optional().meta({ description: "Self-contained prompt to execute at each scheduled run" }),
  schedule_kind: z.enum(["once", "daily", "weekly", "monthly", "interval", "cron"]).optional().meta({
    description: "Repeating frequency; spec fields merge with the stored spec when omitted",
  }),
  time: z.string().optional().meta({ description: "HH:MM local timezone; required for daily/weekly/monthly" }),
  days: z.array(z.number()).optional().meta({ description: "1=Monday … 7=Sunday; required for weekly" }),
  day: z.number().optional().meta({ description: "1-31, months lacking the day are skipped; required for monthly" }),
  run_at: z.string().optional().meta({ description: "ISO 8601 datetime; required for once" }),
  seconds: z.number().optional().meta({ description: "Seconds between runs, minimum 60; required for interval" }),
  expr: z.string().optional().meta({ description: "5-field cron expression; required for cron" }),
  agent: z
    .string()
    .nullable()
    .optional()
    .meta({ description: "Agent name for the run; null clears the override, absent keeps it" }),
  model: ModelSchema.nullable().optional().meta({ description: "Model override for the run; null clears it" }),
  timeout_ms: z.number().optional().meta({ description: "Legacy field. Scheduled runs have no time limit." }),
})

export const ScheduleRoutes = lazy(() =>
  new Hono()
    .get(
      "/history",
      describeRoute({
        summary: "List scheduled task run history",
        description: "The 200 most recent runs and all active runs in the current directory, newest first.",
        operationId: "schedule.history",
        responses: {
          200: {
            description: "Run history",
            content: {
              "application/json": {
                schema: resolver(
                  z.array(
                    z.object({
                      id: z.string(),
                      task_id: z.string().meta({
                        description: "Owning task id; maps a run session back to its task (edit/view entry)",
                      }),
                      name: z.string().nullable(),
                      status: z.string(),
                      started_at: z.number(),
                      session_id: z.string().nullable(),
                      agent: z.string().nullable().meta({
                        description: "Task's agent; routes the run-session jump to its surface (octo_make → Design, octo_insight → Insight)",
                      }),
                    }),
                  ),
                ),
              },
            },
          },
        },
      }),
      (c) =>
        jsonRequest("ScheduleRoutes.history", c, function* () {
          return yield* Schedule.history()
        }),
    )
    .patch("/:id/status", validator("json", z.object({ enabled: z.boolean() })), (c) =>
      jsonRequest("ScheduleRoutes.setEnabled", c, function* () {
        return yield* Schedule.setEnabled(ScheduleID.descending(c.req.param("id")), c.req.valid("json").enabled).pipe(
          Effect.mapError((err) => new HTTPException(400, { message: err.message })),
        )
      }),
    )
    .post(
      "/:id/run",
      describeRoute({
        summary: "Run a scheduled task now",
        description:
          "Trigger an out-of-band run of an enabled task immediately. The next scheduled occurrence is unaffected.",
        operationId: "schedule.runNow",
        responses: {
          200: {
            description: "Run triggered",
            content: {
              "application/json": {
                schema: resolver(z.object({ ok: z.boolean() })),
              },
            },
          },
          ...errors(400),
        },
      }),
      (c) =>
        jsonRequest("ScheduleRoutes.runNow", c, function* () {
          if (!c.req.param("id").startsWith("sch_"))
            return yield* Effect.fail(new HTTPException(400, { message: `Scheduled task not found: ${c.req.param("id")}` }))
          return yield* Schedule.runNow(ScheduleID.descending(c.req.param("id"))).pipe(
            Effect.mapError((err) => new HTTPException(400, { message: err.message })),
          )
        }),
    )
    .patch("/:id/name", validator("json", z.object({ name: z.string() })), (c) =>
      jsonRequest("ScheduleRoutes.rename", c, function* () {
        if (!c.req.param("id").startsWith("sch_"))
          return yield* Effect.fail(new HTTPException(400, { message: `Scheduled task not found: ${c.req.param("id")}` }))
        return yield* Schedule.rename(ScheduleID.descending(c.req.param("id")), c.req.valid("json").name).pipe(
          Effect.mapError((err) => new HTTPException(400, { message: err.message })),
        )
      }),
    )
    .patch(
      "/:id",
      describeRoute({
        summary: "Update a scheduled task",
        description:
          "Partially update a scheduled task. Absent fields keep their stored values; spec fields merge with the stored spec. next_run_at is recomputed from the merged schedule (status untouched — use the status endpoint).",
        operationId: "schedule.update",
        responses: {
          200: {
            description: "Updated scheduled task",
            content: {
              "application/json": {
                schema: resolver(TaskSchema),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("json", UpdatePayloadSchema),
      (c) =>
        jsonRequest("ScheduleRoutes.update", c, function* () {
          if (!c.req.param("id").startsWith("sch_"))
            return yield* Effect.fail(new HTTPException(404, { message: `Scheduled task not found: ${c.req.param("id")}` }))
          const { model, ...rest } = c.req.valid("json")
          const svc = yield* Schedule.Service
          return yield* svc
            .update(ScheduleID.descending(c.req.param("id")), {
              ...rest,
              // `null` clears the override; `undefined` leaves it untouched
              // (ninth review P1-25, same as the Effect backend).
              ...(model === undefined
                ? {}
                : { model: model === null ? null : Schema.decodeUnknownSync(Schedule.Model)(model) }),
            })
            .pipe(
              Effect.mapError((err) =>
                err instanceof NotFoundError
                  ? new HTTPException(404, { message: err.message })
                  : new HTTPException(400, { message: err.message }),
              ),
            )
        }),
    )
    .get(
      "/",
      describeRoute({
        summary: "List scheduled tasks",
        description: "List all scheduled tasks for the current directory.",
        operationId: "schedule.list",
        responses: {
          200: {
            description: "Scheduled tasks",
            content: {
              "application/json": {
                schema: resolver(z.object({ tasks: z.array(TaskSchema) })),
              },
            },
          },
          ...errors(400),
        },
      }),
      async (c) =>
        jsonRequest("ScheduleRoutes.list", c, function* () {
          const svc = yield* Schedule.Service
          const tasks = yield* svc.list()
          return { tasks }
        }),
    )
    .post(
      "/",
      describeRoute({
        summary: "Create scheduled task",
        description:
          "Create a scheduled task that runs a prompt on a schedule. Each run executes in a fresh headless session.",
        operationId: "schedule.create",
        responses: {
          200: {
            description: "Created scheduled task",
            content: {
              "application/json": {
                schema: resolver(TaskSchema),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", CreatePayloadSchema),
      async (c) => {
        const body = c.req.valid("json")
        return jsonRequest("ScheduleRoutes.create", c, function* () {
          const svc = yield* Schedule.Service
          const { model, ...rest } = body
          return yield* svc
            .create({
              ...rest,
              ...(model ? { model: Schema.decodeUnknownSync(Schedule.Model)(model) } : {}),
              source: "user",
              permission: Schedule.HEADLESS_DENY,
            })
            .pipe(Effect.mapError((err) => new HTTPException(400, { message: err.message })))
        })
      },
    )
    .delete(
      "/:id",
      describeRoute({
        summary: "Delete scheduled task",
        description: "Delete a scheduled task by id.",
        operationId: "schedule.remove",
        responses: {
          200: {
            description: "Deleted",
            content: {
              "application/json": {
                schema: resolver(z.object({ ok: z.boolean() })),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ id: z.string() })),
      async (c) => {
        const params = c.req.valid("param")
        return jsonRequest("ScheduleRoutes.remove", c, function* () {
          if (!params.id.startsWith("sch_"))
            return yield* Effect.fail(new NotFoundError({ message: `Scheduled task not found: ${params.id}` }))
          const svc = yield* Schedule.Service
          yield* svc.remove(ScheduleID.descending(params.id))
          return { ok: true }
        })
      },
    ),
)
