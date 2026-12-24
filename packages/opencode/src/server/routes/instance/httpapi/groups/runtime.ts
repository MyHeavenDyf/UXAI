import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { described } from "./metadata"

export const RuntimePaths = {
  status: "/experimental/runtime/status",
  sessions: "/experimental/runtime/sessions",
  workspaces: "/experimental/runtime/workspaces",
  warm: "/experimental/runtime/warm",
  goals: "/experimental/runtime/goals",
  messages: "/experimental/runtime/session/:sessionID/messages",
  usage: "/experimental/runtime/session/:sessionID/usage",
  prompt: "/experimental/runtime/session/:sessionID/prompt",
  cancel: "/experimental/runtime/session/:sessionID/cancel",
  events: "/experimental/runtime/session/:sessionID/events",
  trace: "/experimental/runtime/session/:sessionID/trace",
  projection: "/experimental/runtime/session/:sessionID/projection",
  logExport: "/experimental/runtime/session/:sessionID/log-export",
  teamTasks: "/experimental/runtime/session/:sessionID/team-tasks",
  goal: "/experimental/runtime/session/:sessionID/goal",
  jobs: "/experimental/runtime/session/:sessionID/jobs",
  subagentTree: "/experimental/runtime/session/:sessionID/subagent-tree",
  composition: "/experimental/runtime/composition",
  capabilities: "/experimental/runtime/capabilities",
  queuedRoute: "/experimental/runtime/session/:sessionID/queued-route",
  agentInstances: "/experimental/runtime/session/:sessionID/agent-instances",
} as const

const RuntimeStatus = Schema.Struct({
  enabled: Schema.Boolean,
  started: Schema.Boolean,
  pid: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  dshHome: Schema.optional(Schema.String),
}).annotate({ identifier: "RuntimeStatus" })

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

export const RuntimePromptPayload = Schema.Struct({
  parts: Schema.Array(UnknownRecord),
})

/**
 * M10-0-4: the experimental surface answers with the same envelope the legacy
 * Hono routes use (`{ error: { name, code, message? } }`), so a client cannot
 * tell the two backends apart. Three statuses, one class each:
 *
 * - 503 `runtime/disabled` — the runtime switch is off;
 * - 404 `session/not-mapped` — the id is not a session this host maps;
 * - 409 — a submit the gate refuses (`session/stopping`, `idempotency/conflict`,
 *   `idempotency/pending`); the code says which one.
 */
const RuntimeErrorPayload = {
  error: Schema.Struct({
    name: Schema.String,
    code: Schema.String,
    message: Schema.optional(Schema.String),
  }),
}

export class RuntimeDisabledError extends Schema.ErrorClass<RuntimeDisabledError>("RuntimeDisabledError")(
  RuntimeErrorPayload,
  { httpApiStatus: 503 },
) {}

export class RuntimeSessionNotMappedError extends Schema.ErrorClass<RuntimeSessionNotMappedError>(
  "RuntimeSessionNotMappedError",
)(RuntimeErrorPayload, { httpApiStatus: 404 }) {}

export class RuntimeSubmitRefusedError extends Schema.ErrorClass<RuntimeSubmitRefusedError>("RuntimeSubmitRefusedError")(
  RuntimeErrorPayload,
  { httpApiStatus: 409 },
) {}

/** M10-C-1: the capability's plugin is not mounted by this composition. */
export class RuntimeNotMountedError extends Schema.ErrorClass<RuntimeNotMountedError>("RuntimeNotMountedError")(
  RuntimeErrorPayload,
  { httpApiStatus: 501 },
) {}

export const RuntimeApi = HttpApi.make("runtime").add(
  HttpApiGroup.make("runtime")
    .add(
      HttpApiEndpoint.get("status", RuntimePaths.status, {
        success: described(RuntimeStatus, "Runtime switch status"),
      }),
      HttpApiEndpoint.get("sessions", RuntimePaths.sessions, {
        success: described(Schema.Struct({ items: Schema.Array(UnknownRecord) }), "DSH sessions"),
      }),
      HttpApiEndpoint.get("workspaces", RuntimePaths.workspaces, {
        success: described(
          Schema.Struct({ directories: Schema.Array(Schema.String) }),
          "Workspace directories that own mapped DSH sessions",
        ),
      }),
      HttpApiEndpoint.post("warm", RuntimePaths.warm, {
        payload: Schema.Struct({
          provider: Schema.optional(Schema.String),
          model: Schema.optional(Schema.String),
        }),
        success: described(
          Schema.Struct({
            started: Schema.Boolean,
            pid: Schema.optional(Schema.Number),
            reason: Schema.optional(Schema.String),
          }),
          "DSH runtime pre-start result",
        ),
      }),
      HttpApiEndpoint.get("goals", RuntimePaths.goals, {
        success: described(Schema.Struct({ items: Schema.Array(UnknownRecord) }), "DSH durable goals across mapped sessions"),
        error: [RuntimeDisabledError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.get("messages", RuntimePaths.messages, {
        params: { sessionID: Schema.String },
        success: described(Schema.Struct({ messages: Schema.Array(UnknownRecord) }), "Message views"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
      }),
      HttpApiEndpoint.get("trace", RuntimePaths.trace, {
        params: { sessionID: Schema.String },
        query: { fromSeq: Schema.optional(Schema.String), limit: Schema.optional(Schema.String) },
        success: described(UnknownRecord, "Cursor-paged DSH session event trace"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.get("usage", RuntimePaths.usage, {
        params: { sessionID: Schema.String },
        success: described(Schema.Struct({ usage: Schema.NullOr(UnknownRecord) }), "DSH token usage projection"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
      }),
      HttpApiEndpoint.post("prompt", RuntimePaths.prompt, {
        params: { sessionID: Schema.String },
        payload: RuntimePromptPayload,
        success: described(
          Schema.Struct({ messageId: Schema.String, reused: Schema.optional(Schema.Boolean) }),
          "Durable enqueue receipt",
        ),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeSubmitRefusedError],
      }),
      HttpApiEndpoint.post("cancel", RuntimePaths.cancel, {
        params: { sessionID: Schema.String },
        success: described(Schema.Struct({ accepted: Schema.Boolean }), "Cancellation acknowledgement"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
      }),
      HttpApiEndpoint.get("projection", RuntimePaths.projection, {
        params: { sessionID: Schema.String },
        query: { unit: Schema.optional(Schema.String) },
        success: described(Schema.Struct({ live: Schema.Boolean, units: Schema.Array(Schema.String), values: UnknownRecord, asOfSeq: Schema.Number }), "Session projection snapshot"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
      }),
      HttpApiEndpoint.get("logExport", RuntimePaths.logExport, {
        params: { sessionID: Schema.String },
        query: { format: Schema.optional(Schema.String) },
        success: described(UnknownRecord, "Session log export payload"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      // M10-C-4 S1: the read-only bridge to DSH's native multi-agent surfaces.
      // The payloads are DSH's own views (their fields differ between DSH
      // versions), so they stay `UnknownRecord` — the same choice the log
      // export and composition probes make — and the legacy Hono routes answer
      // byte-for-byte the same body.
      HttpApiEndpoint.get("teamTasks", RuntimePaths.teamTasks, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "DSH native task board (`live: false` for a cold session)"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.get("goal", RuntimePaths.goal, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "DSH native goal of one session (`live: false` for a cold session)"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.get("jobs", RuntimePaths.jobs, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "DSH background jobs of one session (`live: false` for a cold session)"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.get("subagentTree", RuntimePaths.subagentTree, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "DSH subagent tree root and capacity (`live: false` for a cold session)"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.get("composition", RuntimePaths.composition, {
        success: described(UnknownRecord, "Composition probe"),
        error: [RuntimeDisabledError],
      }),
      HttpApiEndpoint.get("capabilities", RuntimePaths.capabilities, {
        success: described(UnknownRecord, "Mounted capabilities and product-open dimension"),
        error: [RuntimeDisabledError],
      }),
      HttpApiEndpoint.get("queuedRoute", RuntimePaths.queuedRoute, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "Model switch queued for a busy session's next turn"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
      }),
      HttpApiEndpoint.get("agentInstances", RuntimePaths.agentInstances, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "Agent instances of one session family"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.get("events", RuntimePaths.events, {
        params: { sessionID: Schema.String },
        success: Schema.String.pipe(HttpApiSchema.asText({ contentType: "text/event-stream" })),
      }),
    )
    .middleware(InstanceContextMiddleware)
    .middleware(WorkspaceRoutingMiddleware)
    .middleware(Authorization)
    .annotateMerge(OpenApi.annotations({ title: "runtime", description: "DeepSeek Harness runtime switch surface." })),
)
