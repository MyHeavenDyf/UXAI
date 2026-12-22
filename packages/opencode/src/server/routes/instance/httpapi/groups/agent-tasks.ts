import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { described } from "./metadata"

export const AgentTaskPaths = {
  list: "/agent-tasks",
  detail: "/agent-tasks/:planId",
  events: "/agent-tasks/:planId/events",
  continue: "/agent-tasks/:planId/continue",
  pause: "/agent-tasks/:planId/pause",
  cancel: "/agent-tasks/:planId/cancel",
  force: "/agent-tasks/:planId/steps/:stepId/force",
  approve: "/agent-tasks/:planId/steps/:stepId/approve",
  dispose: "/agent-tasks/:planId/steps/:stepId/dispose",
} as const

const Plan = Schema.Record(Schema.String, Schema.Unknown)
const PlanList = Schema.Struct({
  items: Schema.Array(Plan),
  cursor: Schema.optional(Schema.Number),
})
// `reason` says why an operation is not final (`stop-unconfirmed`): without it
// the client cannot tell a settled transition from an unconfirmed one (M8-04).
const PlanStatusResponse = Schema.Struct({ ok: Schema.Boolean, reason: Schema.optional(Schema.String), plan: Plan })
const OkResponse = Schema.Struct({ ok: Schema.Boolean })

const Acceptance = Schema.Literals(["pending", "accepted", "rejected", "partial", "cancelled"])

export const AgentTaskContinuePayload = Schema.Struct({
  /** Optional dedupe key; defaults to the plan's current success/failure counts. */
  idempotencyKey: Schema.optional(Schema.String),
})

export const AgentTaskApprovePayload = Schema.Struct({
  passed: Schema.Boolean,
  kind: Schema.optional(Schema.Literals(["command", "test", "manual", "external"])),
  command: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Number),
  detail: Schema.optional(Schema.String),
  evidence: Schema.optional(Schema.String),
  /** Content versions of the step's result files at sign-off time. */
  files: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** Attempt round the operator previewed (M12.1-0-3). */
  attempts: Schema.optional(Schema.Number),
  /** Product user id signing off the verdict (required for manual). */
  approver: Schema.String,
})

export const AgentTaskDisposePayload = Schema.Struct({
  /** What the operator decided about the unknown external effect (M8-05). */
  action: Schema.Literals(["completed", "terminated", "retry"]),
  detail: Schema.optional(Schema.String),
})

export const AgentTasksApi = HttpApi.make("agent-tasks").add(
  HttpApiGroup.make("agent-tasks")
    .add(
      HttpApiEndpoint.get("list", AgentTaskPaths.list, {
        query: Schema.Struct({
          sessionID: Schema.optional(Schema.String),
          /** Session family (the session plus delegated children), comma separated (M5 / B11). */
          sessionIDs: Schema.optional(Schema.String),
          acceptance: Schema.optional(Acceptance),
          limit: Schema.optional(Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(200))),
          before: Schema.optional(Schema.NumberFromString),
        }),
        success: described(PlanList, "Task plans of this workspace, newest first"),
        error: [HttpApiError.BadRequest],
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "agent-task.list",
          summary: "List long-running task plans",
          description: "Filter by session and acceptance; `cursor` is passed back as `before` for the next page.",
        }),
      ),
      HttpApiEndpoint.get("detail", AgentTaskPaths.detail, {
        params: { planId: Schema.String },
        success: described(Plan, "Plan, steps, checkpoints, milestones and acceptance"),
        error: [HttpApiError.NotFound],
      }).annotateMerge(OpenApi.annotations({ identifier: "agent-task.detail" })),
      HttpApiEndpoint.post("continue", AgentTaskPaths.continue, {
        params: { planId: Schema.String },
        payload: AgentTaskContinuePayload,
        success: described(PlanStatusResponse, "Plan after requeueing and asking the session to continue"),
        error: [HttpApiError.NotFound, HttpApiError.BadRequest],
      }).annotateMerge(OpenApi.annotations({ identifier: "agent-task.continue" })),
      HttpApiEndpoint.post("pause", AgentTaskPaths.pause, {
        params: { planId: Schema.String },
        success: described(PlanStatusResponse, "Plan paused; the in-flight DSH turn is aborted"),
        error: [HttpApiError.NotFound, HttpApiError.BadRequest],
      }).annotateMerge(OpenApi.annotations({ identifier: "agent-task.pause" })),
      HttpApiEndpoint.post("cancel", AgentTaskPaths.cancel, {
        params: { planId: Schema.String },
        success: described(PlanStatusResponse, "Plan after cancelling; the owning DSH turn is aborted"),
        error: [HttpApiError.NotFound, HttpApiError.BadRequest],
      }).annotateMerge(OpenApi.annotations({ identifier: "agent-task.cancel" })),
      HttpApiEndpoint.post("force", AgentTaskPaths.force, {
        params: { planId: Schema.String, stepId: Schema.String },
        payload: Schema.Struct({}),
        success: described(PlanStatusResponse, "Plan after confirming an interrupted side-effect step"),
        error: [HttpApiError.NotFound, HttpApiError.BadRequest],
      }).annotateMerge(OpenApi.annotations({ identifier: "agent-task.force" })),
      HttpApiEndpoint.post("approve", AgentTaskPaths.approve, {
        params: { planId: Schema.String, stepId: Schema.String },
        payload: AgentTaskApprovePayload,
        success: described(PlanStatusResponse, "Plan after a manual verification sign-off"),
        error: [HttpApiError.NotFound, HttpApiError.BadRequest, HttpApiError.Conflict],
      }).annotateMerge(OpenApi.annotations({ identifier: "agent-task.approve" })),
      HttpApiEndpoint.post("dispose", AgentTaskPaths.dispose, {
        params: { planId: Schema.String, stepId: Schema.String },
        payload: AgentTaskDisposePayload,
        success: described(PlanStatusResponse, "Plan after the operator's disposition of an unknown external effect"),
        error: [HttpApiError.NotFound, HttpApiError.BadRequest],
      }).annotateMerge(OpenApi.annotations({ identifier: "agent-task.dispose" })),
      HttpApiEndpoint.get("events", AgentTaskPaths.events, {
        params: { planId: Schema.String },
        success: Schema.String.pipe(HttpApiSchema.asText({ contentType: "text/event-stream" })),
        error: [HttpApiError.NotFound],
      }).annotateMerge(OpenApi.annotations({ identifier: "agent-task.events" })),
    )
    .middleware(InstanceContextMiddleware)
    .middleware(WorkspaceRoutingMiddleware)
    .middleware(Authorization)
    .annotateMerge(
      OpenApi.annotations({
        title: "agent-tasks",
        description: "Product surface for long-running task plans (view, continue, cancel, confirm side effects, sign off).",
      }),
    ),
)

export type AgentTaskOk = typeof OkResponse.Type
