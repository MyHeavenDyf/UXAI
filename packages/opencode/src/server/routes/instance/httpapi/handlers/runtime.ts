import { Effect } from "effect"
import * as Stream from "effect/Stream"
import * as Queue from "effect/Queue"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import * as InstanceState from "@/effect/instance-state"
import type { AgentRuntime } from "@/runtime/adapter"
import { buildMessageViews, readTokenUsage } from "@/runtime/read-model"
import {
  getRuntime,
  markRuntimeBusy,
  markRuntimeIdle,
  runtimeEnabled,
  runtimeForPrompt,
  runtimeForSession,
  runtimeStatus,
  warmRuntime,
} from "@/runtime/service"
import { RuntimeSessionMap } from "@/runtime/session-map"
import { fromSessionEvent } from "@/runtime/events"
import {
  exportRuntimeSessionLog,
  getRuntimeCapabilities,
  getRuntimeComposition,
  getRuntimeAgentInstances,
  getRuntimeGoal,
  getRuntimeJobs,
  getRuntimeQueuedRoute,
  getRuntimeSessionProjection,
  getRuntimeSessionTrace,
  getRuntimeSubagentTree,
  getRuntimeTeamTasks,
  listRuntimeGoals,
} from "@/runtime/session-view"
import { SUBMIT_STOPPING, SubmitGate } from "@/runtime/submit-gate"
import { InstanceHttpApi } from "../api"
import {
  RuntimeDisabledError,
  RuntimeNotMountedError,
  RuntimeSessionNotMappedError,
  RuntimeSubmitRefusedError,
} from "../groups/runtime"

const sseEvent = (event: string, data: unknown): Sse.Event => {
  const seq =
    typeof data === "object" && data !== null && "seq" in data
      ? (data as { seq?: unknown }).seq
      : undefined
  return {
    _tag: "Event",
    event,
    id: typeof seq === "number" ? String(seq) : undefined,
    data: typeof data === "string" ? data : JSON.stringify(data),
  }
}

/**
 * M10-0-4: the same guards as the legacy Hono routes, with the same envelopes.
 *
 * - the runtime switch off answers 503 `runtime/disabled`;
 * - an id this host does not map answers 404 `session/not-mapped`;
 * - a prompt enters the SubmitGate before a runtime is resolved, so a session
 *   whose stop is being confirmed cannot get a turn through this surface, and
 *   the prompt path records the route it really ran on, the busy marker that
 *   keeps the LRU from reclaiming a live runtime, and the idempotency key.
 */
const disabledPayload = () => ({
  error: {
    name: "RuntimeDisabled",
    code: "runtime/disabled",
    message: "the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)",
  },
})

const notMappedPayload = (sessionID: string) => ({
  error: {
    name: "SessionNotMapped",
    code: "session/not-mapped",
    message: `session ${sessionID} is not a DeepSeek Harness session this host maps`,
  },
})

const disabled = () => new RuntimeDisabledError({ error: disabledPayload().error })
const notMapped = (sessionID: string) => new RuntimeSessionNotMappedError({ error: notMappedPayload(sessionID).error })
const refused = (name: string, code: string, message?: string) =>
  new RuntimeSubmitRefusedError({ error: { name, code, ...(message === undefined ? {} : { message }) } })
const notMounted = (message: string) =>
  new RuntimeNotMountedError({ error: { name: "NotMounted", code: "runtime/not-mounted", message } })

/**
 * M10-C-4 S1: read one bridged payload. The control plane's `NOT_MOUNTED`
 * becomes this stack's 501 envelope; an id this host does not map is the same
 * 404 the legacy Hono routes answer.
 */
const bridged = <T>(read: () => Promise<T | undefined>) =>
  Effect.promise(() =>
    read().catch((error: { code?: string }) => {
      if (error.code === "NOT_MOUNTED") return "not-mounted" as const
      throw error
    }),
  )

export const runtimeHandlers = HttpApiBuilder.group(InstanceHttpApi, "runtime", (handlers) =>
  Effect.gen(function* () {
    // The runtime belongs to the routed workspace, not to the server's cwd
    // (ninth review P0-02).
    const runtimeFor = (route?: { provider: string; model: string }) =>
      Effect.flatMap(InstanceState.context, (context) => Effect.promise(() => getRuntime(context.directory, route)))
    return handlers
      .handle("status", () => Effect.succeed(runtimeStatus()))
      .handle("sessions", () =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return { items: [] }
          const runtime = yield* runtimeFor()
          const list = yield* Effect.promise(() => runtime.list())
          return { items: [...list.items] as Array<Record<string, unknown>> }
        }),
      )
      .handle("workspaces", () =>
        Effect.succeed({
          directories: [...new Set(RuntimeSessionMap.list().map((mapping) => mapping.directory))],
        }),
      )
      .handle("warm", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return { started: false }
          const directory = (yield* InstanceState.context).directory
          const route =
            ctx.payload?.provider && ctx.payload?.model
              ? { provider: ctx.payload.provider, model: ctx.payload.model }
              : undefined
          return yield* Effect.promise(() => warmRuntime(directory, route))
        }),
      )
      .handle("goals", () =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const payload = yield* bridged(() => listRuntimeGoals())
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no goal service"))
          return { items: payload as unknown as Array<Record<string, unknown>> }
        }),
      )
      .handle("messages", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const mapping = RuntimeSessionMap.get(sessionID)
          if (!mapping) return yield* Effect.fail(notMapped(sessionID))
          const runtime = yield* Effect.promise(() => runtimeForSession(sessionID, mapping.directory))
          const page = yield* Effect.promise(() => runtime.control.events(sessionID, 0, 1000))
          return { messages: [...buildMessageViews(page.events)] as unknown as Array<Record<string, unknown>> }
        }),
      )
      .handle("trace", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const fromSeq = Math.max(0, Number(ctx.query.fromSeq ?? 0) || 0)
          const limit = Math.min(5_000, Math.max(1, Number(ctx.query.limit ?? 500) || 500))
          const payload = yield* bridged(() => getRuntimeSessionTrace(ctx.params.sessionID, fromSeq, limit))
          if (payload === "not-mounted") {
            return yield* Effect.fail(notMounted("this composition mounts no session event log"))
          }
          if (!payload) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("usage", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const mapping = RuntimeSessionMap.get(sessionID)
          if (!mapping) return yield* Effect.fail(notMapped(sessionID))
          const runtime = yield* Effect.promise(() => runtimeForSession(sessionID, mapping.directory))
          const usage = yield* Effect.promise(() => readTokenUsage(runtime.control, sessionID))
          return { usage: usage ?? null }
        }),
      )
      .handle("projection", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const projection = yield* Effect.promise(() =>
            getRuntimeSessionProjection(ctx.params.sessionID, ctx.query.unit),
          )
          if (!projection) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return {
            live: projection.live,
            units: [...projection.units],
            values: projection.values,
            asOfSeq: projection.asOfSeq,
          }
        }),
      )
      .handle("logExport", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const format = ctx.query.format === "zip" ? "zip" : "markdown"
          const payload = yield* Effect.promise(() =>
            exportRuntimeSessionLog(ctx.params.sessionID, format).catch((error: { code?: string }) => {
              if (error.code === "NOT_MOUNTED") return "not-mounted" as const
              throw error
            }),
          )
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no session log export"))
          if (!payload) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return payload as Record<string, unknown>
        }),
      )
      .handle("composition", () =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const composition = yield* Effect.promise(() => getRuntimeComposition())
          return composition as unknown as Record<string, unknown>
        }),
      )
      .handle("capabilities", () =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const capabilities = yield* Effect.promise(() => getRuntimeCapabilities())
          return capabilities as unknown as Record<string, unknown>
        }),
      )
      .handle("queuedRoute", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const payload = getRuntimeQueuedRoute(ctx.params.sessionID)
          if (!payload) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("agentInstances", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const payload = yield* bridged(() => getRuntimeAgentInstances(ctx.params.sessionID))
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no agent registry"))
          if (!payload) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("teamTasks", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const payload = yield* bridged(() => getRuntimeTeamTasks(sessionID))
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no agent-team service"))
          if (!payload) return yield* Effect.fail(notMapped(sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("goal", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const payload = yield* bridged(() => getRuntimeGoal(sessionID))
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no goal service"))
          if (!payload) return yield* Effect.fail(notMapped(sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("jobs", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const payload = yield* bridged(() => getRuntimeJobs(sessionID))
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no job registry"))
          if (!payload) return yield* Effect.fail(notMapped(sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("subagentTree", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const payload = yield* bridged(() => getRuntimeSubagentTree(sessionID))
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no subagent runtime"))
          if (!payload) return yield* Effect.fail(notMapped(sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("prompt", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const mapping = RuntimeSessionMap.get(sessionID)
          if (!mapping) return yield* Effect.fail(notMapped(sessionID))
          // The ticket is taken before a runtime is resolved, so a stop that
          // lands while this route is still starting one either refuses the
          // submit or drains it — it can never abort a turn enqueued behind it.
          const ticket = SubmitGate.enter(sessionID)
          if (!ticket)
            return yield* Effect.fail(
              refused("SessionStopping", SUBMIT_STOPPING, "the session is being stopped; no prompt can be enqueued"),
            )
          const key = (yield* HttpServerRequest.HttpServerRequest).headers["x-opencode-idempotency-key"]?.trim()
          const outcome = yield* Effect.promise(async () => {
            let runtime: AgentRuntime | undefined
            try {
              // The prompt path records the route the turn really runs on, so a
              // later recovery rebuilds the same provider/model (M9-03).
              runtime = await runtimeForPrompt(sessionID, mapping.directory)
              markRuntimeBusy(runtime, sessionID)
              const receipt = await runtime
                .submit(sessionID, [...ctx.payload.parts], key === undefined || key.length === 0 ? undefined : key)
                .catch((error: { code?: string }) => {
                  if (error.code === "idempotency/conflict") return "conflict" as const
                  if (error.code === "idempotency/pending") return "pending" as const
                  throw error
                })
              if (receipt === "conflict" || receipt === "pending") {
                markRuntimeIdle(runtime, sessionID)
                return receipt
              }
              // The SDK materializes the session on the first accepted prompt:
              // from here on a missing log is data loss (B12).
              RuntimeSessionMap.markMaterialized(sessionID)
              // M9-10: a reused receipt belongs to a turn this call did not
              // enqueue, so no idle notice will release the busy marker.
              if (receipt.reused === true) markRuntimeIdle(runtime, sessionID)
              return receipt
            } catch (error) {
              if (runtime) markRuntimeIdle(runtime, sessionID)
              throw error
            } finally {
              // The gate covers the enqueue only: a stop that begins afterwards
              // must be able to abort the turn instead of waiting for it.
              SubmitGate.leave(ticket)
            }
          })
          if (outcome === "conflict")
            return yield* Effect.fail(refused("IdempotencyConflict", "idempotency/conflict"))
          if (outcome === "pending")
            return yield* Effect.fail(
              refused(
                "IdempotencyPending",
                "idempotency/pending",
                "the submission may already be queued; poll the session receipt before retrying",
              ),
            )
          return outcome
        }),
      )
      .handle("cancel", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const mapping = RuntimeSessionMap.get(sessionID)
          if (!mapping) return yield* Effect.fail(notMapped(sessionID))
          // A cancel is the stop side of the gate: it must reach the runtime
          // that really owns the session, never "any runtime of this process".
          const runtime = yield* Effect.promise(() => runtimeForSession(sessionID, mapping.directory))
          return yield* Effect.promise(() => runtime.cancel(sessionID))
        }),
      )
      .handleRaw(
        "events",
        Effect.fn("RuntimeHttpApi.events")(function* (ctx: { params: { sessionID: string } }) {
          const sessionID = ctx.params.sessionID
          if (!runtimeEnabled()) return HttpServerResponse.jsonUnsafe(disabledPayload(), { status: 503 })
          const mapping = RuntimeSessionMap.get(sessionID)
          if (!mapping) return HttpServerResponse.jsonUnsafe(notMappedPayload(sessionID), { status: 404 })
          const runtime = yield* Effect.promise(() => runtimeForSession(sessionID, mapping.directory))
          const request = yield* HttpServerRequest.HttpServerRequest
          const rawLastEventId = request.headers["last-event-id"]
          const parsedLastEventId = rawLastEventId === undefined ? Number.NaN : Number(rawLastEventId)
          const lastEventId =
            Number.isFinite(parsedLastEventId) && parsedLastEventId >= 0 ? parsedLastEventId : undefined
          const replay =
            lastEventId === undefined
              ? []
              : (yield* Effect.promise(() => runtime.control.events(sessionID, lastEventId + 1, 1000))).events.map(
                  (raw) => fromSessionEvent(sessionID, raw),
                )
          let lastSent = lastEventId ?? -1
          for (const event of replay) {
            if ("seq" in event && typeof event.seq === "number") lastSent = Math.max(lastSent, event.seq)
          }
          const events = Stream.callback<{ type: string }>((queue) => {
            const unsubscribe = runtime.subscribe(sessionID, (event) => {
              if ("seq" in event && typeof event.seq === "number") {
                if (event.seq <= lastSent) return
                lastSent = event.seq
              }
              Queue.offerUnsafe(queue, event)
            })
            return Effect.sync(() => unsubscribe())
          })
          const heartbeat = Stream.tick("15 seconds").pipe(
            Stream.drop(1),
            Stream.map(() => ({ type: "ping" })),
          )
          return HttpServerResponse.stream(
            Stream.make({ type: "runtime.connected" }).pipe(
              Stream.concat(Stream.fromIterable(replay)),
              Stream.concat(events.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }))),
              Stream.map((event) => sseEvent(event.type, event)),
              Stream.pipeThroughChannel(Sse.encode()),
              Stream.encodeText,
            ),
            {
              contentType: "text/event-stream",
              headers: {
                "Cache-Control": "no-cache, no-transform",
                "X-Accel-Buffering": "no",
                "X-Content-Type-Options": "nosniff",
              },
            },
          )
        }),
      )
  }),
)
