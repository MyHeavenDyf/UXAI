import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { described } from "./metadata"
import { Schedule } from "@/schedule/schedule"
import { ScheduleID } from "@/schedule/schema"

export const CreatePayload = Schema.Struct({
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
  model: Schema.optional(Schedule.Model),
  timeout_ms: Schema.optional(Schema.Number),
}).annotate({ identifier: "ScheduleCreatePayload" })

export const UpdatePayload = Schema.Struct({
  name: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  schedule_kind: Schema.optional(Schema.Literals(["once", "daily", "weekly", "monthly", "interval", "cron"])),
  time: Schema.optional(Schema.String),
  days: Schema.optional(Schema.mutable(Schema.Array(Schema.Number))),
  day: Schema.optional(Schema.Number),
  run_at: Schema.optional(Schema.String),
  seconds: Schema.optional(Schema.Number),
  expr: Schema.optional(Schema.String),
  // null clears the override; absent keeps the stored value.
  agent: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Schedule.Model)),
  timeout_ms: Schema.optional(Schema.Number),
}).annotate({ identifier: "ScheduleUpdatePayload" })

const SchedulePaths = {
  create: "/schedule",
  list: "/schedule",
  remove: "/schedule/:id",
} as const

export const ScheduleApi = HttpApi.make("schedule")
  .add(
    HttpApiGroup.make("schedule")
      .add(
        HttpApiEndpoint.get("history", "/schedule/history", {
          success: Schema.Array(
            Schema.Struct({
              id: Schema.String,
              task_id: Schema.String,
              name: Schema.NullOr(Schema.String),
              status: Schema.String,
              started_at: Schema.Number,
              session_id: Schema.NullOr(Schema.String),
              // Task's agent; routes the run-session jump to its surface
              // (octo_make → Design, octo_insight → Insight).
              agent: Schema.NullOr(Schema.String),
            }),
          ),
        }).annotateMerge(OpenApi.annotations({ identifier: "schedule.history" })),
      )
      .add(
        HttpApiEndpoint.post("runNow", "/schedule/:id/run", {
          params: Schema.Struct({ id: ScheduleID }),
          success: Schema.Struct({ ok: Schema.Boolean }),
          error: [Schedule.InvalidError.pipe(HttpApiSchema.status(400))],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "schedule.runNow",
            summary: "Run a scheduled task now",
            description:
              "Trigger an out-of-band run of an enabled task immediately. The next scheduled occurrence is unaffected.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.patch("rename", "/schedule/:id/name", {
          params: Schema.Struct({ id: ScheduleID }),
          payload: Schema.Struct({ name: Schema.String }),
          success: Schema.Struct({ ok: Schema.Boolean }),
          error: [Schedule.InvalidError.pipe(HttpApiSchema.status(400))],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "schedule.rename",
            summary: "Rename a scheduled task",
            description: "Update the display name of a scheduled task. The name must be a non-empty string.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.patch("setEnabled", "/schedule/:id/status", {
          params: Schema.Struct({ id: ScheduleID }),
          payload: Schema.Struct({ enabled: Schema.Boolean }),
          success: Schema.Struct({ ok: Schema.Boolean }),
          error: [Schedule.InvalidError.pipe(HttpApiSchema.status(400))],
        }).annotateMerge(OpenApi.annotations({ identifier: "schedule.setEnabled" })),
      )
      .add(
        HttpApiEndpoint.get("list", SchedulePaths.list, {
          success: described(Schema.Struct({ tasks: Schema.Array(Schedule.Info) }), "Scheduled tasks"),
          error: [HttpApiError.BadRequest],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "schedule.list",
            summary: "List scheduled tasks",
            description: "List all scheduled tasks for the current directory.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.post("create", SchedulePaths.create, {
          payload: CreatePayload,
          success: described(Schedule.Info, "Created scheduled task"),
          error: [HttpApiError.BadRequest, Schedule.InvalidError.pipe(HttpApiSchema.status(400))],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "schedule.create",
            summary: "Create scheduled task",
            description:
              "Create a scheduled task that runs a prompt on a schedule. Recommended kinds: daily / weekly / monthly (explicit time of day, plus days for weekly or day for monthly); once (run_at), interval (seconds) and cron (expr) are free-form. Each run executes in a fresh headless session.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.patch("update", "/schedule/:id", {
          params: Schema.Struct({ id: ScheduleID }),
          payload: UpdatePayload,
          success: described(Schedule.Info, "Updated scheduled task"),
          error: [
            HttpApiError.BadRequest,
            HttpApiError.NotFound,
            Schedule.InvalidError.pipe(HttpApiSchema.status(400)),
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "schedule.update",
            summary: "Update a scheduled task",
            description:
              "Partially update a scheduled task. Absent fields keep their stored values; spec fields merge with the stored spec. next_run_at is recomputed from the merged schedule (status untouched — use the status endpoint).",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.delete("remove", SchedulePaths.remove, {
          params: Schema.Struct({ id: ScheduleID }),
          success: described(Schema.Struct({ ok: Schema.Boolean }), "Deleted"),
          error: [HttpApiError.BadRequest, HttpApiError.NotFound],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "schedule.remove",
            summary: "Delete scheduled task",
            description: "Delete a scheduled task by id.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "schedule",
          description: "Scheduled task routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "opencode schedule HttpApi",
      version: "0.0.1",
      description: "HttpApi surface for scheduled tasks.",
    }),
  )
