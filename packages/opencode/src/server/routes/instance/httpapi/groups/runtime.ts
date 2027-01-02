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
  stop: "/experimental/runtime/session/:sessionID/stop",
  events: "/experimental/runtime/session/:sessionID/events",
  trace: "/experimental/runtime/session/:sessionID/trace",
  workflowTrace: "/experimental/runtime/session/:sessionID/workflow-trace",
  projection: "/experimental/runtime/session/:sessionID/projection",
  logExport: "/experimental/runtime/session/:sessionID/log-export",
  teamTasks: "/experimental/runtime/session/:sessionID/team-tasks",
  engine: "/experimental/runtime/session/:sessionID/engine",
  goal: "/experimental/runtime/session/:sessionID/goal",
  goalAction: "/experimental/runtime/session/:sessionID/goal",
  queueAction: "/experimental/runtime/session/:sessionID/queue",
  jobs: "/experimental/runtime/session/:sessionID/jobs",
  jobRead: "/experimental/runtime/session/:sessionID/jobs/read",
  jobGet: "/experimental/runtime/session/:sessionID/jobs/get",
  jobKill: "/experimental/runtime/session/:sessionID/jobs/kill",
  teamTaskCreate: "/experimental/runtime/session/:sessionID/team-tasks",
  teamTaskUpdate: "/experimental/runtime/session/:sessionID/team-tasks/update",
  teamTaskEnabled: "/experimental/runtime/session/:sessionID/team-tasks/enabled",
  deliverableShare: "/experimental/runtime/session/:sessionID/deliverables/share",
  subagentTree: "/experimental/runtime/session/:sessionID/subagent-tree",
  subagentInterrupt: "/experimental/runtime/session/:sessionID/subagent/interrupt",
  composition: "/experimental/runtime/composition",
  capabilities: "/experimental/runtime/capabilities",
  plugins: "/experimental/runtime/plugins",
  pluginEvents: "/experimental/runtime/plugins/events",
  queuedRoute: "/experimental/runtime/session/:sessionID/queued-route",
  agentInstances: "/experimental/runtime/session/:sessionID/agent-instances",
  sessionTools: "/experimental/runtime/session/:sessionID/tools",
  workspaceChanges: "/experimental/runtime/session/:sessionID/workspace-changes",
  messageTurns: "/experimental/runtime/session/:sessionID/message-turns",
  fileOrigins: "/experimental/runtime/session/:sessionID/file-origins",
  sessionCommands: "/experimental/runtime/session/:sessionID/commands",
} as const

const RuntimeStatus = Schema.Struct({
  enabled: Schema.Boolean,
  started: Schema.Boolean,
  pid: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  dshHome: Schema.optional(Schema.String),
  /** C22: the DSH version the last started runtime launched. */
  dshVersion: Schema.optional(Schema.String),
}).annotate({ identifier: "RuntimeStatus" })

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

export const RuntimePromptPayload = Schema.Struct({
  parts: Schema.Array(UnknownRecord),
})

/** M13 native Goal/Team/Jobs writes; DSH owns the authoritative fields. */
const RuntimeGoalRef = Schema.Struct({ id: Schema.String, revision: Schema.Number })
const RuntimeGoalActionPayload = Schema.Struct({
  action: Schema.Literals(["create", "edit", "pause", "resume", "complete", "block", "clear"]),
  ref: Schema.optional(RuntimeGoalRef),
  objective: Schema.optional(Schema.String),
  maxGoalRounds: Schema.optional(Schema.Number),
  reason: Schema.optional(Schema.Struct({ code: Schema.String, message: Schema.String })),
})
const RuntimeTeamTaskCreatePayload = Schema.Struct({
  subject: Schema.String,
  description: Schema.String,
  blockedBy: Schema.optional(Schema.Array(Schema.String)),
  writeScopes: Schema.optional(Schema.Array(Schema.String)),
})
const RuntimeTeamTaskUpdatePayload = Schema.Struct({
  taskId: Schema.String,
  expectedRevision: Schema.Number,
  action: Schema.Literals(["claim", "release", "edit", "set_dependencies", "complete", "reopen", "reassign", "delete"]),
  subject: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  blockedBy: Schema.optional(Schema.Array(Schema.String)),
  writeScopes: Schema.optional(Schema.Array(Schema.String)),
  owner: Schema.optional(Schema.String),
})
const RuntimeTeamEnabledPayload = Schema.Struct({ enabled: Schema.Boolean })
const RuntimeDeliverableSharePayload = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      sessionID: Schema.optional(Schema.String),
      path: Schema.String,
    }),
  ),
})
const RuntimeQueueActionPayload = Schema.Struct({
  itemId: Schema.String,
  action: Schema.Literals(["remove", "steer", "edit"]),
  text: Schema.optional(Schema.String),
})
const RuntimeJobKillPayload = Schema.Struct({ jobId: Schema.String })
const RuntimeSubagentInterruptPayload = Schema.Struct({ childSessionID: Schema.String })
const RuntimePluginOperation = Schema.Literals([
  "list-bundles",
  "list-plugins",
  "inspect",
  "list-versions",
  "install",
  "cancel-install",
  "wait-install",
  "set-plugin-enabled",
  "set-bundle-enabled",
  "update",
  "remove",
  "market-list-indexes",
  "market-set-indexes",
  "market-search",
  "market-detail",
  "config-forms",
  "config-form-update",
  "config-raw",
  "config-raw-update",
  "registries",
  "registries-probe",
])
const RuntimePluginPayload = Schema.Struct({
  operation: RuntimePluginOperation,
  args: Schema.optional(UnknownRecord),
  directory: Schema.optional(Schema.String),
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

/** A11: a native write timed out after it may already have taken effect. */
export class RuntimeWriteTimeoutError extends Schema.ErrorClass<RuntimeWriteTimeoutError>("RuntimeWriteTimeoutError")(
  RuntimeErrorPayload,
  { httpApiStatus: 504 },
) {}

/** M10-C-1: the capability's plugin is not mounted by this composition. */
export class RuntimeNotMountedError extends Schema.ErrorClass<RuntimeNotMountedError>("RuntimeNotMountedError")(
  RuntimeErrorPayload,
  { httpApiStatus: 501 },
) {}

/** A DSH plugin manager or market operation was refused or failed. */
export class RuntimePluginError extends Schema.ErrorClass<RuntimePluginError>("RuntimePluginError")(
  RuntimeErrorPayload,
  { httpApiStatus: 400 },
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
          "Workspace directories that own mapped DSH sessions or product sessions",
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
      HttpApiEndpoint.get("workflowTrace", RuntimePaths.workflowTrace, {
        params: { sessionID: Schema.String },
        query: { limit: Schema.optional(Schema.String), beforeSeq: Schema.optional(Schema.String) },
        success: described(UnknownRecord, "Tail-window DSH workflow trace"),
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
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeSubmitRefusedError, RuntimeWriteTimeoutError],
      }),
      HttpApiEndpoint.post("cancel", RuntimePaths.cancel, {
        params: { sessionID: Schema.String },
        success: described(Schema.Struct({ accepted: Schema.Boolean }), "Cancellation acknowledgement"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
      }),
      // C05: `cancel` only acknowledges. A stop confirms whether the family
      // really went idle and no turn started after the request, so the UI can
      // tell a finished stop from one that may still be running.
      HttpApiEndpoint.post("stop", RuntimePaths.stop, {
        params: { sessionID: Schema.String },
        success: described(
          Schema.Struct({ outcome: Schema.Literals(["stopped", "unconfirmed", "no-runtime", "unavailable"]) }),
          "Confirmed stop outcome",
        ),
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
      HttpApiEndpoint.get("engine", RuntimePaths.engine, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "Execution engine bound to one session"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
      }),
      HttpApiEndpoint.get("goal", RuntimePaths.goal, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "DSH native goal of one session (`live: false` for a cold session)"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.post("goalAction", RuntimePaths.goalAction, {
        params: { sessionID: Schema.String },
        payload: RuntimeGoalActionPayload,
        success: described(UnknownRecord, "DSH native goal mutation"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError, RuntimeSubmitRefusedError, RuntimeWriteTimeoutError],
      }),
      HttpApiEndpoint.post("teamTaskCreate", RuntimePaths.teamTaskCreate, {
        params: { sessionID: Schema.String },
        payload: RuntimeTeamTaskCreatePayload,
        success: described(UnknownRecord, "DSH native task board creation"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError, RuntimeSubmitRefusedError, RuntimeWriteTimeoutError],
      }),
      HttpApiEndpoint.post("teamTaskUpdate", RuntimePaths.teamTaskUpdate, {
        params: { sessionID: Schema.String },
        payload: RuntimeTeamTaskUpdatePayload,
        success: described(UnknownRecord, "DSH native task board CAS mutation"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError, RuntimeSubmitRefusedError, RuntimeWriteTimeoutError],
      }),
      HttpApiEndpoint.post("teamTaskEnabled", RuntimePaths.teamTaskEnabled, {
        params: { sessionID: Schema.String },
        payload: RuntimeTeamEnabledPayload,
        success: described(UnknownRecord, "DSH native Team mode selection"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError, RuntimeSubmitRefusedError, RuntimeWriteTimeoutError],
      }),
      HttpApiEndpoint.post("deliverableShare", RuntimePaths.deliverableShare, {
        params: { sessionID: Schema.String },
        payload: RuntimeDeliverableSharePayload,
        success: described(UnknownRecord, "Simulated deliverable share receipt"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeSubmitRefusedError],
      }),
      HttpApiEndpoint.get("jobRead", RuntimePaths.jobRead, {
        params: { sessionID: Schema.String },
        query: { jobId: Schema.String, from: Schema.optional(Schema.String) },
        success: described(UnknownRecord, "Retained output of one DSH background job"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError, RuntimeSubmitRefusedError, RuntimeWriteTimeoutError],
      }),
      HttpApiEndpoint.get("jobGet", RuntimePaths.jobGet, {
        params: { sessionID: Schema.String },
        query: { jobId: Schema.String },
        success: described(UnknownRecord, "One DSH background job"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.post("jobKill", RuntimePaths.jobKill, {
        params: { sessionID: Schema.String },
        payload: RuntimeJobKillPayload,
        success: described(UnknownRecord, "DSH background job stop outcome"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError, RuntimeSubmitRefusedError, RuntimeWriteTimeoutError],
      }),
      HttpApiEndpoint.get("jobs", RuntimePaths.jobs, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "DSH background jobs of one session (`live: false` for a cold session)"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.post("subagentInterrupt", RuntimePaths.subagentInterrupt, {
        params: { sessionID: Schema.String },
        payload: RuntimeSubagentInterruptPayload,
        success: described(UnknownRecord, "DSH subagent interrupt receipt"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError, RuntimeSubmitRefusedError, RuntimeWriteTimeoutError],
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
      HttpApiEndpoint.post("queueAction", RuntimePaths.queueAction, {
        params: { sessionID: Schema.String },
        payload: RuntimeQueueActionPayload,
        success: described(UnknownRecord, "Pending queue item mutation"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError, RuntimeSubmitRefusedError, RuntimeWriteTimeoutError],
      }),
      HttpApiEndpoint.get("agentInstances", RuntimePaths.agentInstances, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "Agent instances of one session family"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.get("sessionTools", RuntimePaths.sessionTools, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "Tools one live session can see after its engine mask"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.get("workspaceChanges", RuntimePaths.workspaceChanges, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "Per-turn workspace change summaries of one session"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
      }),
      HttpApiEndpoint.get("messageTurns", RuntimePaths.messageTurns, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "The DSH turn each message of one session belongs to"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
      }),
      HttpApiEndpoint.get("fileOrigins", RuntimePaths.fileOrigins, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "Modification time of each changed file of one session"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
      }),
      HttpApiEndpoint.get("sessionCommands", RuntimePaths.sessionCommands, {
        params: { sessionID: Schema.String },
        success: described(UnknownRecord, "Slash commands one live session can invoke"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError, RuntimeNotMountedError],
      }),
      HttpApiEndpoint.get("events", RuntimePaths.events, {
        params: { sessionID: Schema.String },
        success: Schema.String.pipe(HttpApiSchema.asText({ contentType: "text/event-stream" })),
      }),
      HttpApiEndpoint.post("plugins", RuntimePaths.plugins, {
        payload: RuntimePluginPayload,
        success: described(UnknownRecord, "DSH plugin manager or market operation"),
        error: [RuntimeDisabledError, RuntimeNotMountedError, RuntimePluginError],
      }),
      HttpApiEndpoint.get("pluginEvents", RuntimePaths.pluginEvents, {
        query: { directory: Schema.optional(Schema.String) },
        success: Schema.String.pipe(HttpApiSchema.asText({ contentType: "text/event-stream" })),
      }),
    )
    .middleware(InstanceContextMiddleware)
    .middleware(WorkspaceRoutingMiddleware)
    .middleware(Authorization)
    .annotateMerge(OpenApi.annotations({ title: "runtime", description: "DeepSeek Harness runtime switch surface." })),
)
