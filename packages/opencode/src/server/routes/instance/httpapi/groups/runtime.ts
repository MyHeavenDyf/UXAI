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
      }),
      HttpApiEndpoint.get("usage", RuntimePaths.usage, {
        params: { sessionID: Schema.String },
        success: described(Schema.Struct({ usage: Schema.NullOr(UnknownRecord) }), "DSH token usage projection"),
      }),
      HttpApiEndpoint.post("prompt", RuntimePaths.prompt, {
        params: { sessionID: Schema.String },
        payload: RuntimePromptPayload,
        success: described(Schema.Struct({ messageId: Schema.String }), "Durable enqueue receipt"),
      }),
      HttpApiEndpoint.post("cancel", RuntimePaths.cancel, {
        params: { sessionID: Schema.String },
        success: described(Schema.Struct({ accepted: Schema.Boolean }), "Cancellation acknowledgement"),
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
