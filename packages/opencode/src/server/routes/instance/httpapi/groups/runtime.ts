import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { described } from "./metadata"

export const RuntimePaths = {
  status: "/experimental/runtime/status",
  sessions: "/experimental/runtime/sessions",
  messages: "/experimental/runtime/session/:sessionID/messages",
  usage: "/experimental/runtime/session/:sessionID/usage",
  prompt: "/experimental/runtime/session/:sessionID/prompt",
  cancel: "/experimental/runtime/session/:sessionID/cancel",
  events: "/experimental/runtime/session/:sessionID/events",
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

export const RuntimeApi = HttpApi.make("runtime").add(
  HttpApiGroup.make("runtime")
    .add(
      HttpApiEndpoint.get("status", RuntimePaths.status, {
        success: described(RuntimeStatus, "Runtime switch status"),
      }),
      HttpApiEndpoint.get("sessions", RuntimePaths.sessions, {
        success: described(Schema.Struct({ items: Schema.Array(UnknownRecord) }), "DSH sessions"),
      }),
      HttpApiEndpoint.get("messages", RuntimePaths.messages, {
        params: { sessionID: Schema.String },
        success: described(Schema.Struct({ messages: Schema.Array(UnknownRecord) }), "Message views"),
        error: [RuntimeDisabledError, RuntimeSessionNotMappedError],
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
