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
  schedule_kind: Schema.Literals(["once", "interval", "cron"]),
  schedule: Schema.String,
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Schedule.Model),
  timeout_ms: Schema.optional(Schema.Number),
}).annotate({ identifier: "ScheduleCreatePayload" })

const SchedulePaths = {
  create: "/schedule",
  list: "/schedule",
  remove: "/schedule/:id",
} as const

export const ScheduleApi = HttpApi.make("schedule")
  .add(
    HttpApiGroup.make("schedule")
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
              "Create a scheduled task that runs a prompt on a schedule. Each run executes in a fresh headless session.",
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
