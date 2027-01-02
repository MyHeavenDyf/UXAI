import { Effect } from "effect"
import * as Stream from "effect/Stream"
import * as Queue from "effect/Queue"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import * as InstanceState from "@/effect/instance-state"
import { Session } from "@/session/session"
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
import { engineForSession } from "@/runtime/engine"
import { RuntimeSessionMap } from "@/runtime/session-map"
import { fromSessionEvent } from "@/runtime/events"
import {
  abortAndConfirmSessionDetailed,
  createRuntimeTeamTask,
  exportRuntimeSessionLog,
  getRuntimeCapabilities,
  getRuntimeComposition,
  getRuntimeAgentInstances,
  getRuntimeGoal,
  getRuntimeJob,
  getRuntimeJobs,
  getRuntimeQueuedRoute,
  getRuntimeSessionEngine,
  getRuntimeSessionProjection,
  getRuntimeSessionCommands,
  getRuntimeSessionTools,
  getRuntimeSessionWorkspaceChanges,
  getRuntimeSessionMessageTurns,
  getRuntimeSessionFileOrigins,
  getRuntimeSessionTrace,
  getRuntimeWorkflowTrace,
  getRuntimeSubagentTree,
  getRuntimeTeamTasks,
  interruptRuntimeSubagent,
  killRuntimeJob,
  listRuntimeGoals,
  mappingFor,
  readRuntimeJob,
  runtimeGoalAction,
  runtimeSessionOwnedBy,
  setRuntimeTeamTasksEnabled,
  shareRuntimeDeliverables,
  updateRuntimeQueue,
  updateRuntimeTeamTask,
} from "@/runtime/session-view"
import { SUBMIT_STOPPING, SubmitGate } from "@/runtime/submit-gate"
import { InstanceHttpApi } from "../api"
import {
  RuntimeDisabledError,
  RuntimeNotMountedError,
  RuntimePluginError,
  RuntimeSessionNotMappedError,
  RuntimeSubmitRefusedError,
  RuntimeWriteTimeoutError,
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
const pluginFailure = (error: unknown) => {
  const value = error as { code?: string; message?: string }
  return new RuntimePluginError({
    error: {
      name: "RuntimePluginError",
      code: value.code ?? "plugin/error",
      message: value.message ?? String(error),
    },
  })
}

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

const bridgedWrite = <T>(write: () => Promise<T | undefined>) =>
  Effect.promise(() =>
    write().catch((error: { code?: string }) => {
      if (error.code === "NOT_MOUNTED") return "not-mounted" as const
      if (error.code === "SESSION_NOT_LIVE") return "not-live" as const
      if (error.code === "TEAM_TASK_STALE_REVISION") return "conflict" as const
      if (error.code === "GOAL_STALE_REVISION") return "goal-conflict" as const
      if (error.code === "ETIMEDOUT" || error.code === "TIMEOUT") return "timeout" as const
      if (error.code === "session/queue-item-not-found") return "queue-gone" as const
      if (error.code === "session/steer-unavailable") return "steer-unavailable" as const
      if (error.code === "INVALID_REQUEST") return "invalid" as const
      throw error
    }),
  )

const writeFailure = (outcome: unknown, sessionID: string, label: string) =>
  outcome === "not-mounted"
    ? notMounted(`this composition mounts no ${label}`)
    : outcome === "not-live"
      ? refused("SessionNotLive", "session/not-live", "the session holds no live Agent")
      : outcome === "conflict"
        ? refused("TeamTaskConflict", "team-task/stale-revision", "the task moved; refresh before retrying")
        : outcome === "goal-conflict"
          ? refused("GoalConflict", "goal/stale-revision", "the goal moved; refresh before retrying")
          : outcome === "timeout"
            ? new RuntimeWriteTimeoutError({
                error: {
                  name: "RuntimeWriteTimeout",
                  code: "ETIMEDOUT",
                  message: "the native write timed out; read the authoritative state before retrying",
                },
              })
          : outcome === "invalid"
          ? refused("InvalidRequest", "invalid-request", "the request is not valid")
          : outcome === undefined
            ? notMapped(sessionID)
            : undefined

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
          directories: [
            ...new Set([
              ...RuntimeSessionMap.list().map((mapping) => mapping.directory),
              ...Session.listDirectories(),
            ]),
          ],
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
          const mapping = mappingFor(sessionID)
          if (!mapping) return yield* Effect.fail(notMapped(sessionID))
          const runtime = yield* Effect.promise(() => runtimeForSession(mapping.dshSessionID, mapping.directory))
          const page = yield* Effect.promise(() => runtime.control.events(mapping.dshSessionID, 0, 1000))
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
      .handle("workflowTrace", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const limit = Math.min(5_000, Math.max(1, Number(ctx.query.limit ?? 5_000) || 5_000))
          const rawBeforeSeq = ctx.query.beforeSeq
          const parsedBeforeSeq = rawBeforeSeq === undefined ? undefined : Number(rawBeforeSeq)
          const beforeSeq =
            parsedBeforeSeq !== undefined && Number.isFinite(parsedBeforeSeq)
              ? Math.max(0, Math.floor(parsedBeforeSeq))
              : undefined
          const payload = yield* bridged(() => getRuntimeWorkflowTrace(ctx.params.sessionID, limit, beforeSeq))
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
          const mapping = mappingFor(sessionID)
          if (!mapping) return yield* Effect.fail(notMapped(sessionID))
          const runtime = yield* Effect.promise(() => runtimeForSession(mapping.dshSessionID, mapping.directory))
          const usage = yield* Effect.promise(() => readTokenUsage(runtime.control, mapping.dshSessionID))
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
      .handle("workspaceChanges", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const payload = yield* bridged(() => getRuntimeSessionWorkspaceChanges(ctx.params.sessionID))
          if (!payload) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("messageTurns", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const payload = yield* bridged(() => getRuntimeSessionMessageTurns(ctx.params.sessionID))
          if (!payload) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("fileOrigins", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const payload = yield* bridged(() => getRuntimeSessionFileOrigins(ctx.params.sessionID))
          if (!payload) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("sessionTools", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const payload = yield* bridged(() => getRuntimeSessionTools(ctx.params.sessionID))
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no session tool registry"))
          if (!payload) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("sessionCommands", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const payload = yield* bridged(() => getRuntimeSessionCommands(ctx.params.sessionID))
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no command registry"))
          if (!payload) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("teamTaskCreate", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const directory = (yield* InstanceState.context).directory
          // Parity with the Hono route: a legacy session is refused before the
          // ownership check, so both stacks answer the same status for it.
          if (engineForSession(sessionID) === "legacy") {
            return yield* Effect.fail(refused("EngineLocked", "engine/legacy", "legacy sessions keep their original TaskPlan write path"))
          }
          if (!runtimeSessionOwnedBy(sessionID, directory)) return yield* Effect.fail(notMapped(sessionID))
          const outcome = yield* bridgedWrite(() =>
            createRuntimeTeamTask(sessionID, {
              subject: ctx.payload.subject,
              description: ctx.payload.description,
              ...(ctx.payload.blockedBy === undefined ? {} : { blockedBy: [...ctx.payload.blockedBy] }),
              ...(ctx.payload.writeScopes === undefined ? {} : { writeScopes: [...ctx.payload.writeScopes] }),
            }, directory),
          )
          const failure = writeFailure(outcome, sessionID, "agent-team service")
          if (failure) return yield* Effect.fail(failure)
          return outcome as unknown as Record<string, unknown>
        }),
      )
      .handle("teamTaskUpdate", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const directory = (yield* InstanceState.context).directory
          // Parity with the Hono route: a legacy session is refused before the
          // ownership check, so both stacks answer the same status for it.
          if (engineForSession(sessionID) === "legacy") {
            return yield* Effect.fail(refused("EngineLocked", "engine/legacy", "legacy sessions keep their original TaskPlan write path"))
          }
          if (!runtimeSessionOwnedBy(sessionID, directory)) return yield* Effect.fail(notMapped(sessionID))
          const outcome = yield* bridgedWrite(() =>
            updateRuntimeTeamTask(sessionID, {
              taskId: ctx.payload.taskId,
              expectedRevision: ctx.payload.expectedRevision,
              action: ctx.payload.action,
              ...(ctx.payload.subject === undefined ? {} : { subject: ctx.payload.subject }),
              ...(ctx.payload.description === undefined ? {} : { description: ctx.payload.description }),
              ...(ctx.payload.blockedBy === undefined ? {} : { blockedBy: [...ctx.payload.blockedBy] }),
              ...(ctx.payload.writeScopes === undefined ? {} : { writeScopes: [...ctx.payload.writeScopes] }),
              ...(ctx.payload.owner === undefined ? {} : { owner: ctx.payload.owner }),
            }, directory),
          )
          const failure = writeFailure(outcome, sessionID, "agent-team service")
          if (failure) return yield* Effect.fail(failure)
          return outcome as unknown as Record<string, unknown>
        }),
      )
      .handle("teamTaskEnabled", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const directory = (yield* InstanceState.context).directory
          // Parity with the Hono route: a legacy session is refused before the
          // ownership check, so both stacks answer the same status for it.
          if (engineForSession(sessionID) === "legacy") {
            return yield* Effect.fail(refused("EngineLocked", "engine/legacy", "legacy sessions keep their original TaskPlan write path"))
          }
          if (!runtimeSessionOwnedBy(sessionID, directory)) return yield* Effect.fail(notMapped(sessionID))
          const outcome = yield* bridgedWrite(() => setRuntimeTeamTasksEnabled(sessionID, ctx.payload.enabled, directory))
          const failure = writeFailure(outcome, sessionID, "agent-team service")
          if (failure) return yield* Effect.fail(failure)
          return outcome as unknown as Record<string, unknown>
        }),
      )
      .handle("deliverableShare", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const directory = (yield* InstanceState.context).directory
          if (!runtimeSessionOwnedBy(sessionID, directory)) return yield* Effect.fail(notMapped(sessionID))
          const outcome = yield* bridgedWrite(() => shareRuntimeDeliverables(sessionID, ctx.payload, directory))
          const failure = writeFailure(outcome, sessionID, "deliverable share service")
          if (failure) return yield* Effect.fail(failure)
          return outcome as unknown as Record<string, unknown>
        }),
      )
      .handle("queueAction", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const text = ctx.payload.text ?? ""
          if (ctx.payload.action === "edit" && text.trim().length === 0) {
            return yield* Effect.fail(refused("InvalidRequest", "invalid-request", "text is required to edit a queued message"))
          }
          const action =
            ctx.payload.action === "edit"
              ? { kind: "edit" as const, text }
              : ctx.payload.action === "steer"
                ? { kind: "steer" as const }
                : { kind: "remove" as const }
          const outcome = yield* bridgedWrite(() => updateRuntimeQueue(sessionID, ctx.payload.itemId, action))
          if (outcome === "queue-gone") {
            return yield* Effect.fail(refused("QueueItemGone", "session/queue-item-not-found", "the queued item is no longer pending"))
          }
          if (outcome === "steer-unavailable") {
            return yield* Effect.fail(refused("SteerUnavailable", "session/steer-unavailable", "the current turn no longer accepts steering"))
          }
          const failure = writeFailure(outcome, sessionID, "session controller queue")
          if (failure) return yield* Effect.fail(failure)
          return outcome as unknown as Record<string, unknown>
        }),
      )
      .handle("goalAction", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const directory = (yield* InstanceState.context).directory
          // Parity with the Hono route: a legacy session is refused before the
          // ownership check, so both stacks answer the same status for it.
          if (engineForSession(sessionID) === "legacy") {
            return yield* Effect.fail(refused("EngineLocked", "engine/legacy", "legacy sessions keep their original TaskPlan write path"))
          }
          if (!runtimeSessionOwnedBy(sessionID, directory)) return yield* Effect.fail(notMapped(sessionID))
          const outcome = yield* bridgedWrite(() => runtimeGoalAction(sessionID, ctx.payload, directory))
          const failure = writeFailure(outcome, sessionID, "goal service")
          if (failure) return yield* Effect.fail(failure)
          return outcome as unknown as Record<string, unknown>
        }),
      )
      .handle("jobRead", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const from = ctx.query.from === undefined || ctx.query.from === "" ? 0 : Number(ctx.query.from)
          if (!Number.isInteger(from) || from < 0) return yield* Effect.fail(refused("InvalidRequest", "invalid-request", "from must be a non-negative integer"))
          const payload = yield* bridged(() => readRuntimeJob(sessionID, ctx.query.jobId, from))
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no job registry"))
          if (!payload) return yield* Effect.fail(notMapped(sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("jobGet", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const payload = yield* bridged(() => getRuntimeJob(sessionID, ctx.query.jobId))
          if (payload === "not-mounted") return yield* Effect.fail(notMounted("this composition mounts no job registry"))
          if (!payload) return yield* Effect.fail(notMapped(sessionID))
          return payload as unknown as Record<string, unknown>
        }),
      )
      .handle("jobKill", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const outcome = yield* bridgedWrite(() => killRuntimeJob(sessionID, ctx.payload.jobId))
          const failure = writeFailure(outcome, sessionID, "job registry")
          if (failure) return yield* Effect.fail(failure)
          return outcome as unknown as Record<string, unknown>
        }),
      )
      .handle("subagentInterrupt", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const outcome = yield* bridgedWrite(() =>
            interruptRuntimeSubagent(sessionID, ctx.payload.childSessionID),
          )
          const failure = writeFailure(outcome, sessionID, "subagent runtime")
          if (failure) return yield* Effect.fail(failure)
          return outcome as unknown as Record<string, unknown>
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
      .handle("engine", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const engine = getRuntimeSessionEngine(ctx.params.sessionID)
          if (!engine) return yield* Effect.fail(notMapped(ctx.params.sessionID))
          return { engine }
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
          const mapping = mappingFor(sessionID)
          if (!mapping) return yield* Effect.fail(notMapped(sessionID))
          const dshSessionID = mapping.dshSessionID
          // The ticket is taken before a runtime is resolved, so a stop that
          // lands while this route is still starting one either refuses the
          // submit or drains it — it can never abort a turn enqueued behind it.
          const ticket = SubmitGate.enter(dshSessionID)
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
              runtime = await runtimeForPrompt(dshSessionID, mapping.directory)
              markRuntimeBusy(runtime, dshSessionID)
              const receipt = await runtime
                .submit(dshSessionID, [...ctx.payload.parts], key === undefined || key.length === 0 ? undefined : key)
                .catch((error: { code?: string }) => {
                  if (error.code === "idempotency/conflict") return "conflict" as const
                  if (error.code === "idempotency/pending") return "pending" as const
                  throw error
                })
              if (receipt === "conflict" || receipt === "pending") {
                markRuntimeIdle(runtime, dshSessionID)
                return receipt
              }
              // The SDK materializes the session on the first accepted prompt:
              // from here on a missing log is data loss (B12).
              RuntimeSessionMap.markMaterialized(dshSessionID)
              // M9-10: a reused receipt belongs to a turn this call did not
              // enqueue, so no idle notice will release the busy marker.
              if (receipt.reused === true) markRuntimeIdle(runtime, dshSessionID)
              return receipt
            } catch (error) {
              if (runtime) markRuntimeIdle(runtime, dshSessionID)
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
          const mapping = mappingFor(sessionID)
          if (!mapping) return yield* Effect.fail(notMapped(sessionID))
          // A cancel is the stop side of the gate: it must reach the runtime
          // that really owns the session, never "any runtime of this process".
          const runtime = yield* Effect.promise(() => runtimeForSession(mapping.dshSessionID, mapping.directory))
          return yield* Effect.promise(() => runtime.cancel(mapping.dshSessionID))
        }),
      )
      .handle("stop", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const sessionID = ctx.params.sessionID
          const mapping = mappingFor(sessionID)
          if (!mapping) return yield* Effect.fail(notMapped(sessionID))
          // C05: `cancel` only acknowledges; a stop has to say whether the family
          // really went idle and no turn started after the request.
          const outcome = yield* Effect.promise(() => abortAndConfirmSessionDetailed(sessionID))
          return { outcome }
        }),
      )
      .handleRaw(
        "events",
        Effect.fn("RuntimeHttpApi.events")(function* (ctx: { params: { sessionID: string } }) {
          const sessionID = ctx.params.sessionID
          if (!runtimeEnabled()) return HttpServerResponse.jsonUnsafe(disabledPayload(), { status: 503 })
          const mapping = mappingFor(sessionID)
          if (!mapping) return HttpServerResponse.jsonUnsafe(notMappedPayload(sessionID), { status: 404 })
          const dshSessionID = mapping.dshSessionID
          const runtime = yield* Effect.promise(() => runtimeForSession(dshSessionID, mapping.directory))
          const request = yield* HttpServerRequest.HttpServerRequest
          const rawLastEventId = request.headers["last-event-id"]
          const parsedLastEventId = rawLastEventId === undefined ? Number.NaN : Number(rawLastEventId)
          const lastEventId =
            Number.isFinite(parsedLastEventId) && parsedLastEventId >= 0 ? parsedLastEventId : undefined
          const replay =
            lastEventId === undefined
              ? []
              : (yield* Effect.promise(() => runtime.control.events(dshSessionID, lastEventId + 1, 1000))).events.map(
                  (raw) => fromSessionEvent(dshSessionID, raw),
                )
          let lastSent = lastEventId ?? -1
          for (const event of replay) {
            if ("seq" in event && typeof event.seq === "number") lastSent = Math.max(lastSent, event.seq)
          }
          const events = Stream.callback<{ type: string }>((queue) => {
            const unsubscribe = runtime.subscribe(dshSessionID, (event) => {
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
      .handle("plugins", (ctx) =>
        Effect.gen(function* () {
          if (!runtimeEnabled()) return yield* Effect.fail(disabled())
          const runtime = yield* Effect.promise(() =>
            getRuntime(ctx.payload.directory).then(
              (value) => ({ ok: true as const, value }),
              (error) => ({ ok: false as const, error }),
            ),
          )
          if (!runtime.ok) return yield* Effect.fail(pluginFailure(runtime.error))
          const outcome = yield* Effect.promise(() =>
            runtime.value.control.plugin(ctx.payload.operation, ctx.payload.args ?? {}).then(
              (value) => ({ ok: true as const, value }),
              (error) => ({ ok: false as const, error }),
            ),
          )
          if (!outcome.ok) {
            const error = outcome.error as { code?: string }
            if (error.code === "NOT_MOUNTED") {
              return yield* Effect.fail(notMounted("this composition mounts no plugin manager or market"))
            }
            return yield* Effect.fail(pluginFailure(outcome.error))
          }
          return outcome.value as Record<string, unknown>
        }),
      )
      .handleRaw(
        "pluginEvents",
        Effect.fn("RuntimeHttpApi.pluginEvents")(function* (ctx: { query: { directory?: string } }) {
          if (!runtimeEnabled()) return HttpServerResponse.jsonUnsafe(disabledPayload(), { status: 503 })
          const runtime = yield* Effect.promise(() =>
            getRuntime(ctx.query.directory).then(
              (value) => ({ ok: true as const, value }),
              (error) => ({ ok: false as const, error }),
            ),
          )
          if (!runtime.ok) {
            const error = runtime.error as { message?: string }
            return HttpServerResponse.jsonUnsafe(
              {
                error: {
                  name: "RuntimePluginError",
                  code: "runtime/plugin-unavailable",
                  message: error?.message ?? String(runtime.error),
                },
              },
              { status: 503 },
            )
          }
          const controller = new AbortController()
          const source = (async function* () {
            try {
              for await (const frame of runtime.value.control.stream(controller.signal)) {
                if (frame.event.startsWith("plugin-manager/")) yield frame
              }
            } finally {
              controller.abort()
            }
          })()
          const frames = Stream.fromAsyncIterable(source, (error) =>
            error instanceof Error ? error : new Error(String(error)),
          )
          return HttpServerResponse.stream(
            Stream.make({ event: "plugin-manager/connected", data: {} }).pipe(
              Stream.concat(frames),
              Stream.map((frame) => sseEvent(frame.event, frame.data)),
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
