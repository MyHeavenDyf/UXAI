import { Hono } from "hono"
import { streamSSE } from "hono/streaming"
import z from "zod"
import { describeRoute, resolver, validator } from "hono-openapi"
import { SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import type { AgentRuntime } from "@/runtime/adapter"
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
import { Instance } from "@/project/instance"
import { buildMessageViews, readTokenUsage } from "@/runtime/read-model"
import {
  abortAndConfirmSessionDetailed,
  createRuntimeTeamTask,
  exportRuntimeSessionLog,
  getRuntimeAgentInstances,
  getRuntimeCapabilities,
  getRuntimeComposition,
  getRuntimeGoal,
  getRuntimeJob,
  getRuntimeJobs,
  getRuntimeQueuedRoute,
  getRuntimeSessionEngine,
  getRuntimeSessionProjection,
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
import { RuntimeSessionMap } from "@/runtime/session-map"
import { engineForSession } from "@/runtime/engine"
import { fromSessionEvent, type RuntimeEvent } from "@/runtime/events"
import { SUBMIT_STOPPING, SubmitGate } from "@/runtime/submit-gate"

/**
 * Experimental product-layer surface for the DeepSeek Harness runtime (phase 8).
 *
 * These routes are additive: the existing session/message contract is
 * untouched, so enabling `OPENCODE_RUNTIME=dsh` cannot regress the in-tree
 * runtime. They expose the Runtime Adapter through HTTP + SSE so the product
 * can drive DSH sessions while the switch is experimental.
 *
 * M10-0-4: the surface used to call `runtime.submit` / `cancel` / `subscribe`
 * on "any runtime of this process", so it bypassed everything the product
 * relies on: the session mapping, the SubmitGate, the busy marker that keeps
 * the LRU from reclaiming a live runtime, the recorded route and the
 * idempotency key. A session whose stop was being confirmed could still get a
 * turn enqueued through it. Every session-scoped route therefore
 *
 * - refuses with 503 when the runtime switch is off (`runtimeEnabled()`),
 * - refuses with 404 when the id is not a session the product mapped,
 * - resolves the runtime of that session (`runtimeForSession` for reads and
 *   control, `runtimeForPrompt` for the prompt so the route it really runs on
 *   is recorded), and
 * - the prompt enters the SubmitGate before anything is started, so a stop
 *   either refuses it or waits for it instead of aborting a turn that was
 *   enqueued behind its back.
 */
const disabled = () => ({
  error: {
    name: "RuntimeDisabled",
    code: "runtime/disabled",
    message: "the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)",
  },
})

const notMapped = (sessionID: string) => ({
  error: {
    name: "SessionNotMapped",
    code: "session/not-mapped",
    message: `session ${sessionID} is not a DeepSeek Harness session this host maps`,
  },
})

const stopping = () => ({
  error: {
    name: "SessionStopping",
    code: SUBMIT_STOPPING,
    message: "the session is being stopped; no prompt can be enqueued",
  },
})

const idempotency = (name: "IdempotencyConflict" | "IdempotencyPending", code: string, message?: string) => ({
  error: { name, code, ...(message === undefined ? {} : { message }) },
})

const notMounted = (message: string) => ({
  error: { name: "NotMounted", code: "runtime/not-mounted", message },
})

/**
 * Read one payload through the control plane; a composition that mounts no
 * such service answers 501 instead of a failed request (M10-C-4 S1).
 */
async function bridged<T>(read: () => Promise<T | undefined>) {
  return read().catch((error: { code?: string }) => {
    if (error.code === "NOT_MOUNTED") return "not-mounted" as const
    throw error
  })
}

/** M13: one native write; composition gaps and CAS/state errors stay distinct. */
async function bridgedWrite<T>(write: () => Promise<T | undefined>) {
  return write().catch((error: { code?: string }) => {
    if (error.code === "NOT_MOUNTED") return "not-mounted" as const
    if (error.code === "SESSION_NOT_LIVE") return "not-live" as const
    if (error.code === "TEAM_TASK_STALE_REVISION") return "conflict" as const
    if (error.code === "GOAL_STALE_REVISION") return "goal-conflict" as const
    // A11: the native write may have landed, but the response was lost. Kept
    // distinct from an infrastructure fault so clients read before retrying.
    if (error.code === "ETIMEDOUT" || error.code === "TIMEOUT") return "timeout" as const
    if (error.code === "session/queue-item-not-found") return "queue-gone" as const
    if (error.code === "session/steer-unavailable") return "steer-unavailable" as const
    if (error.code === "INVALID_REQUEST") return "invalid" as const
    throw error
  })
}

function legacyWriteRefused(c: { json: (body: unknown, status?: number) => Response }, sessionID: string) {
  if (engineForSession(sessionID) !== "legacy") return undefined
  return c.json(
    {
      error: {
        name: "EngineLocked",
        code: "engine/legacy",
        message: "legacy sessions keep their original TaskPlan write path; native writes are refused",
      },
    },
    409,
  )
}

function writeOutcome(c: { json: (body: unknown, status?: number) => Response }, outcome: unknown, label: string) {
  if (outcome === "not-mounted") return c.json(notMounted(`this composition mounts no ${label}`), 501)
  if (outcome === "not-live") {
    return c.json({ error: { name: "SessionNotLive", code: "session/not-live", message: "the session holds no live Agent" } }, 409)
  }
  if (outcome === "conflict") {
    return c.json({ error: { name: "TeamTaskConflict", code: "team-task/stale-revision", message: "the task moved; refresh before retrying" } }, 409)
  }
  if (outcome === "goal-conflict") {
    return c.json({ error: { name: "GoalConflict", code: "goal/stale-revision", message: "the goal moved; refresh before retrying" } }, 409)
  }
  if (outcome === "timeout") {
    return c.json({ error: { name: "RuntimeWriteTimeout", code: "ETIMEDOUT", message: "the native write timed out; read the authoritative state before retrying" } }, 504)
  }
  if (outcome === "invalid") {
    return c.json({ error: { name: "InvalidRequest", code: "invalid-request", message: "the request is not valid" } }, 400)
  }
  return undefined
}

export const RuntimeRoutes = () =>
  new Hono()
    .get(
      "/status",
      describeRoute({
        summary: "Runtime switch status",
        operationId: "runtime.status",
        responses: { 200: { description: "Runtime status", content: { "application/json": { schema: resolver(z.object({ enabled: z.boolean(), started: z.boolean() }).passthrough()) } } } },
      }),
      (c) => c.json(runtimeStatus()),
    )
    .get(
      "/sessions",
      describeRoute({
        summary: "DSH sessions",
        operationId: "runtime.sessions",
        responses: { 200: { description: "Sessions", content: { "application/json": { schema: resolver(z.object({ items: z.array(z.record(z.string(), z.unknown())) })) } } } },
      }),
      async (c) => {
      if (!runtimeEnabled()) return c.json({ items: [] })
      const runtime = await getRuntime()
      const list = await runtime.list()
      return c.json(list)
    },
    )
    .get(
      "/workspaces",
      describeRoute({
        summary: "Workspace directories that own mapped DSH sessions or product sessions",
        operationId: "runtime.workspaces",
        responses: {
          200: {
            description: "Workspace directories",
            content: {
              "application/json": {
                schema: resolver(z.object({ directories: z.array(z.string()) })),
              },
            },
          },
        },
      }),
      (c) =>
        c.json({
          directories: [
            ...new Set([
              ...RuntimeSessionMap.list().map((mapping) => mapping.directory),
              ...Session.listDirectories(),
            ]),
          ],
        }),
    )
    .post(
      "/warm",
      describeRoute({
        summary: "Pre-start the DSH runtime for a workspace",
        operationId: "runtime.warm",
        responses: {
          200: {
            description: "Warm-up result",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    started: z.boolean(),
                    pid: z.number().optional(),
                    reason: z.string().optional(),
                  }),
                ),
              },
            },
          },
        },
      }),
      validator(
        "json",
        z.object({
          provider: z.string().optional(),
          model: z.string().optional(),
        }),
      ),
      async (c) => {
        if (!runtimeEnabled()) return c.json({ started: false })
        const body = c.req.valid("json")
        const route = body.provider && body.model ? { provider: body.provider, model: body.model } : undefined
        return c.json(await warmRuntime(Instance.directory, route))
      },
    )
    .get(
      "/goals",
      describeRoute({
        summary: "DSH durable goals across mapped sessions",
        operationId: "runtime.goals",
        responses: { 200: { description: "Goals", content: { "application/json": { schema: resolver(z.object({ items: z.array(z.record(z.string(), z.unknown())) })) } } } },
      }),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const payload = await bridged(() => listRuntimeGoals())
        if (payload === "not-mounted") return c.json(notMounted("this composition mounts no goal service"), 501)
        return c.json({ items: payload })
      },
    )
    .get(
      "/session/:sessionID/messages",
      describeRoute({
        summary: "DSH message views",
        operationId: "runtime.messages",
        responses: { 200: { description: "Messages", content: { "application/json": { schema: resolver(z.object({ messages: z.array(z.record(z.string(), z.unknown())) })) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const mapping = mappingFor(sessionID)
        if (!mapping) return c.json(notMapped(sessionID), 404)
        const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
        const page = await runtime.control.events(mapping.dshSessionID, Number(c.req.query("fromSeq") ?? "0"), 1000)
        return c.json({ messages: buildMessageViews(page.events) })
      },
    )
    .get(
      "/session/:sessionID/usage",
      describeRoute({
        summary: "DSH token usage projection",
        operationId: "runtime.usage",
        responses: { 200: { description: "Token usage", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const mapping = mappingFor(sessionID)
        if (!mapping) return c.json(notMapped(sessionID), 404)
        const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
        return c.json({ usage: (await readTokenUsage(runtime.control, mapping.dshSessionID)) ?? null })
      },
    )
    .get(
      "/session/:sessionID/projection",
      describeRoute({
        summary: "DSH session projection units",
        operationId: "runtime.projection",
        responses: { 200: { description: "Projection snapshot", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("query", z.object({ unit: z.string().optional() })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const unit = c.req.query("unit")
        const projection = await getRuntimeSessionProjection(sessionID, unit === undefined || unit.length === 0 ? undefined : unit)
        if (!projection) return c.json(notMapped(sessionID), 404)
        return c.json(projection)
      },
    )
    .get(
      "/session/:sessionID/log-export",
      describeRoute({
        summary: "DSH session log export",
        operationId: "runtime.logExport",
        responses: { 200: { description: "Export payload", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("query", z.object({ format: z.string().optional() })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const format = c.req.query("format") === "zip" ? "zip" : "markdown"
        const payload = await exportRuntimeSessionLog(sessionID, format).catch((error: { code?: string; message?: string }) => {
          if (error.code === "NOT_MOUNTED") return "not-mounted" as const
          throw error
        })
        if (payload === "not-mounted") {
          return c.json({ error: { name: "NotMounted", code: "runtime/not-mounted", message: "this composition mounts no session log export" } }, 501)
        }
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
    // M10-C-4 S1: the read-only bridge to DSH's native multi-agent surfaces.
    // The path parameter uses `SessionID.zod` like the rest of this surface, so
    // the generated OpenAPI matches the Effect HttpApi group (`public.ts`
    // documents every `sessionID` path parameter with the same pattern).
    .get(
      "/session/:sessionID/team-tasks",
      describeRoute({
        summary: "DSH native task board",
        operationId: "runtime.teamTasks",
        responses: { 200: { description: "Task board", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const payload = await bridged(() => getRuntimeTeamTasks(sessionID))
        if (payload === "not-mounted") return c.json(notMounted("this composition mounts no agent-team service"), 501)
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
    .post(
      "/session/:sessionID/team-tasks",
      describeRoute({
        summary: "Create one native task",
        operationId: "runtime.teamTaskCreate",
        responses: { 200: { description: "Created task", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator(
        "json",
        z.object({
          subject: z.string(),
          description: z.string(),
          blockedBy: z.array(z.string()).optional(),
          writeScopes: z.array(z.string()).optional(),
        }),
      ),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const refused = legacyWriteRefused(c, sessionID)
        if (refused) return refused
        if (!runtimeSessionOwnedBy(sessionID, Instance.directory)) return c.json(notMapped(sessionID), 404)
        const outcome = await bridgedWrite(() => createRuntimeTeamTask(sessionID, c.req.valid("json"), Instance.directory))
        const mapped = writeOutcome(c, outcome, "agent-team service")
        if (mapped) return mapped
        if (!outcome) return c.json(notMapped(sessionID), 404)
        return c.json(outcome)
      },
    )
    .post(
      "/session/:sessionID/team-tasks/update",
      describeRoute({
        summary: "CAS-mutate one native task",
        operationId: "runtime.teamTaskUpdate",
        responses: { 200: { description: "Updated task", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator(
        "json",
        z.object({
          taskId: z.string(),
          expectedRevision: z.number().int().nonnegative(),
          action: z.enum(["claim", "release", "edit", "set_dependencies", "complete", "reopen", "reassign", "delete"]),
          subject: z.string().optional(),
          description: z.string().optional(),
          blockedBy: z.array(z.string()).optional(),
          writeScopes: z.array(z.string()).optional(),
          owner: z.string().optional(),
        }),
      ),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const refused = legacyWriteRefused(c, sessionID)
        if (refused) return refused
        if (!runtimeSessionOwnedBy(sessionID, Instance.directory)) return c.json(notMapped(sessionID), 404)
        const outcome = await bridgedWrite(() => updateRuntimeTeamTask(sessionID, c.req.valid("json"), Instance.directory))
        const mapped = writeOutcome(c, outcome, "agent-team service")
        if (mapped) return mapped
        if (!outcome) return c.json(notMapped(sessionID), 404)
        return c.json(outcome)
      },
    )
    .post(
      "/session/:sessionID/team-tasks/enabled",
      describeRoute({
        summary: "Enable or disable Agent Teams for the root session",
        operationId: "runtime.teamTasksEnabled",
        responses: { 200: { description: "Team mode", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("json", z.object({ enabled: z.boolean() })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const refused = legacyWriteRefused(c, sessionID)
        if (refused) return refused
        if (!runtimeSessionOwnedBy(sessionID, Instance.directory)) return c.json(notMapped(sessionID), 404)
        const outcome = await bridgedWrite(() =>
          setRuntimeTeamTasksEnabled(sessionID, c.req.valid("json").enabled, Instance.directory),
        )
        const mapped = writeOutcome(c, outcome, "agent-team service")
        if (mapped) return mapped
        if (!outcome) return c.json(notMapped(sessionID), 404)
        return c.json(outcome)
      },
    )
    .post(
      "/session/:sessionID/deliverables/share",
      describeRoute({
        summary: "Share selected deliverables with the simulated receiver",
        operationId: "runtime.deliverablesShare",
        responses: { 200: { description: "Simulated share receipt", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator(
        "json",
        z.object({
          files: z.array(z.object({ sessionID: z.string().optional(), path: z.string() })),
        }),
      ),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        if (!runtimeSessionOwnedBy(sessionID, Instance.directory)) return c.json(notMapped(sessionID), 404)
        const outcome = await bridgedWrite(() =>
          shareRuntimeDeliverables(sessionID, c.req.valid("json"), Instance.directory),
        )
        const mapped = writeOutcome(c, outcome, "deliverable share service")
        if (mapped) return mapped
        if (!outcome) return c.json(notMapped(sessionID), 404)
        return c.json(outcome)
      },
    )
    .get(
      "/session/:sessionID/engine",
      describeRoute({
        summary: "Execution engine bound to one session",
        operationId: "runtime.sessionEngine",
        responses: { 200: { description: "Engine", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const engine = getRuntimeSessionEngine(sessionID)
        if (!engine) return c.json(notMapped(sessionID), 404)
        return c.json({ engine })
      },
    )
    .get(
      "/session/:sessionID/goal",
      describeRoute({
        summary: "DSH native goal of one session",
        operationId: "runtime.goal",
        responses: { 200: { description: "Goal", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const payload = await bridged(() => getRuntimeGoal(sessionID))
        if (payload === "not-mounted") return c.json(notMounted("this composition mounts no goal service"), 501)
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
    .post(
      "/session/:sessionID/goal",
      describeRoute({
        summary: "Create, edit, pause, resume, complete, block or clear the native goal",
        operationId: "runtime.goalAction",
        responses: { 200: { description: "Goal mutation result", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator(
        "json",
        z.object({
          action: z.enum(["create", "edit", "pause", "resume", "complete", "block", "clear"]),
          ref: z.object({ id: z.string(), revision: z.number().int().positive() }).optional(),
          objective: z.string().optional(),
          maxGoalRounds: z.number().int().positive().optional(),
          reason: z.object({ code: z.string(), message: z.string() }).optional(),
        }),
      ),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const refused = legacyWriteRefused(c, sessionID)
        if (refused) return refused
        if (!runtimeSessionOwnedBy(sessionID, Instance.directory)) return c.json(notMapped(sessionID), 404)
        const outcome = await bridgedWrite(() => runtimeGoalAction(sessionID, c.req.valid("json"), Instance.directory))
        const mapped = writeOutcome(c, outcome, "goal service")
        if (mapped) return mapped
        if (!outcome) return c.json(notMapped(sessionID), 404)
        return c.json(outcome)
      },
    )
    .get(
      "/session/:sessionID/jobs",
      describeRoute({
        summary: "DSH background jobs of one session",
        operationId: "runtime.jobs",
        responses: { 200: { description: "Jobs", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const payload = await bridged(() => getRuntimeJobs(sessionID))
        if (payload === "not-mounted") return c.json(notMounted("this composition mounts no job registry"), 501)
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
    .get(
      "/session/:sessionID/jobs/read",
      describeRoute({
        summary: "Read retained output of one background job",
        operationId: "runtime.jobRead",
        responses: { 200: { description: "Job output", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("query", z.object({ jobId: z.string(), from: z.string().optional() })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const query = c.req.valid("query")
        const from = query.from === undefined || query.from === "" ? 0 : Number(query.from)
        if (!Number.isInteger(from) || from < 0) return c.json({ error: { name: "InvalidRequest", code: "invalid-request", message: "from must be a non-negative integer" } }, 400)
        const payload = await bridged(() => readRuntimeJob(sessionID, query.jobId, from))
        if (payload === "not-mounted") return c.json(notMounted("this composition mounts no job registry"), 501)
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
    .get(
      "/session/:sessionID/jobs/get",
      describeRoute({
        summary: "Read one background job projection",
        operationId: "runtime.jobGet",
        responses: { 200: { description: "Job", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("query", z.object({ jobId: z.string() })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const payload = await bridged(() => getRuntimeJob(sessionID, c.req.valid("query").jobId))
        if (payload === "not-mounted") return c.json(notMounted("this composition mounts no job registry"), 501)
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
    .post(
      "/session/:sessionID/jobs/kill",
      describeRoute({
        summary: "Stop one background job owned by the session",
        operationId: "runtime.jobKill",
        responses: { 200: { description: "Kill outcome", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("json", z.object({ jobId: z.string() })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const outcome = await bridgedWrite(() => killRuntimeJob(sessionID, c.req.valid("json").jobId))
        const mapped = writeOutcome(c, outcome, "job registry")
        if (mapped) return mapped
        if (!outcome) return c.json(notMapped(sessionID), 404)
        return c.json(outcome)
      },
    )
    .post(
      "/session/:sessionID/subagent/interrupt",
      describeRoute({
        summary: "Interrupt one descendant's current turn",
        operationId: "runtime.subagentInterrupt",
        responses: { 200: { description: "Interrupt receipt", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("json", z.object({ childSessionID: z.string() })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const outcome = await bridgedWrite(() =>
          interruptRuntimeSubagent(sessionID, c.req.valid("json").childSessionID),
        )
        const mapped = writeOutcome(c, outcome, "subagent runtime")
        if (mapped) return mapped
        if (!outcome) return c.json(notMapped(sessionID), 404)
        return c.json(outcome)
      },
    )
    .get(
      "/session/:sessionID/subagent-tree",
      describeRoute({
        summary: "DSH subagent tree root and capacity of one session",
        operationId: "runtime.subagentTree",
        responses: { 200: { description: "Subagent tree", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const payload = await bridged(() => getRuntimeSubagentTree(sessionID))
        if (payload === "not-mounted") return c.json(notMounted("this composition mounts no subagent runtime"), 501)
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
    .get(
      "/composition",
      describeRoute({
        summary: "Which composition-gap plugins the runtime activated",
        operationId: "runtime.composition",
        responses: { 200: { description: "Composition probe", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        return c.json(await getRuntimeComposition())
      },
    )
    .get(
      "/capabilities",
      describeRoute({
        summary: "Mounted capabilities and the product-open dimension",
        operationId: "runtime.capabilities",
        responses: { 200: { description: "Capabilities", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        return c.json(await getRuntimeCapabilities())
      },
    )
    .get(
      "/session/:sessionID/queued-route",
      describeRoute({
        summary: "Model switch queued for a busy session's next turn",
        operationId: "runtime.queuedRoute",
        responses: { 200: { description: "Queued route", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const payload = getRuntimeQueuedRoute(sessionID)
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
    .post(
      "/session/:sessionID/queue",
      describeRoute({
        summary: "Edit, remove, or steer one pending DSH queue item",
        operationId: "runtime.queueAction",
        responses: { 200: { description: "Queue mutation receipt", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator(
        "json",
        z.object({
          itemId: z.string().min(1),
          action: z.enum(["remove", "steer", "edit"]),
          text: z.string().optional(),
        }),
      ),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const payload = c.req.valid("json")
        if (payload.action === "edit" && (payload.text ?? "").trim().length === 0) {
          return c.json(
            { error: { name: "InvalidRequest", code: "invalid-request", message: "text is required to edit a queued message" } },
            400,
          )
        }
        const action =
          payload.action === "edit"
            ? { kind: "edit" as const, text: payload.text ?? "" }
            : payload.action === "steer"
              ? { kind: "steer" as const }
              : { kind: "remove" as const }
        const outcome = await bridgedWrite(() => updateRuntimeQueue(sessionID, payload.itemId, action))
        if (outcome === "queue-gone") {
          return c.json(
            { error: { name: "QueueItemGone", code: "session/queue-item-not-found", message: "the queued item is no longer pending" } },
            404,
          )
        }
        if (outcome === "steer-unavailable") {
          return c.json(
            { error: { name: "SteerUnavailable", code: "session/steer-unavailable", message: "the current turn no longer accepts steering" } },
            409,
          )
        }
        const mapped = writeOutcome(c, outcome, "session controller queue")
        if (mapped) return mapped
        if (!outcome) return c.json(notMapped(sessionID), 404)
        return c.json(outcome)
      },
    )
    .get(
      "/session/:sessionID/agent-instances",
      describeRoute({
        summary: "Agent instances of one session family",
        operationId: "runtime.agentInstances",
        responses: { 200: { description: "Agent instances", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const payload = await bridged(() => getRuntimeAgentInstances(sessionID))
        if (payload === "not-mounted") return c.json(notMounted("this composition mounts no agent registry"), 501)
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
    .post(
      "/session/:sessionID/prompt",
      describeRoute({
        summary: "Submit a DSH prompt",
        operationId: "runtime.prompt",
        responses: { 200: { description: "Receipt", content: { "application/json": { schema: resolver(z.object({ messageId: z.string() })) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("json", z.object({ parts: z.array(z.record(z.string(), z.unknown())).default([]) })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const body = c.req.valid("json")
        const mapping = mappingFor(sessionID)
        if (!mapping) return c.json(notMapped(sessionID), 404)
        const dshSessionID = mapping.dshSessionID
        // M10-0-4: the ticket is taken before a runtime is resolved, so a stop
        // that lands while this route is still starting one either refuses the
        // submit or drains it — it can never abort a turn enqueued behind it.
        const ticket = SubmitGate.enter(dshSessionID)
        if (!ticket) return c.json(stopping(), 409)
        let runtime: AgentRuntime | undefined
        try {
          // The prompt path records the route the turn really runs on, so a
          // later recovery rebuilds the same provider/model (M9-03).
          runtime = await runtimeForPrompt(dshSessionID, mapping.directory)
          markRuntimeBusy(runtime, dshSessionID)
          const key = c.req.header("x-opencode-idempotency-key")?.trim()
          const receipt = await runtime
            .submit(dshSessionID, body.parts, key === undefined || key.length === 0 ? undefined : key)
            .catch((error: { code?: string }) => {
              if (error.code === "idempotency/conflict") return "conflict" as const
              if (error.code === "idempotency/pending") return "pending" as const
              throw error
            })
          if (receipt === "conflict") {
            markRuntimeIdle(runtime, dshSessionID)
            return c.json(idempotency("IdempotencyConflict", "idempotency/conflict"), 409)
          }
          if (receipt === "pending") {
            markRuntimeIdle(runtime, dshSessionID)
            return c.json(
              idempotency(
                "IdempotencyPending",
                "idempotency/pending",
                "the submission may already be queued; poll the session receipt before retrying",
              ),
              409,
            )
          }
          // The SDK materializes the session on the first accepted prompt: from
          // here on a missing log is data loss, not an empty conversation (B12).
          RuntimeSessionMap.markMaterialized(dshSessionID)
          // M9-10: a reused receipt belongs to a turn this call did not enqueue,
          // so no idle notice will ever release the busy marker it just added.
          if (receipt.reused === true) markRuntimeIdle(runtime, dshSessionID)
          return c.json(receipt)
        } catch (error) {
          if (runtime) markRuntimeIdle(runtime, dshSessionID)
          throw error
        } finally {
          // The gate covers the enqueue only: a stop that begins afterwards must
          // be able to abort the turn instead of waiting for it to finish.
          SubmitGate.leave(ticket)
        }
      },
    )
    .post(
      "/session/:sessionID/cancel",
      describeRoute({
        summary: "Cancel a DSH session turn",
        operationId: "runtime.cancel",
        responses: { 200: { description: "Acknowledgement", content: { "application/json": { schema: resolver(z.object({ accepted: z.boolean() })) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const mapping = mappingFor(sessionID)
        if (!mapping) return c.json(notMapped(sessionID), 404)
        // A cancel is the stop side of the gate: it must reach the runtime that
        // really owns the session, never "any runtime of this process".
        const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
        return c.json(await runtime.cancel(mapping.dshSessionID))
      },
    )
    .post(
      "/session/:sessionID/stop",
      describeRoute({
        summary: "Stop a DSH session family and confirm the outcome",
        description:
          "Drains admitted submits, aborts the session family, clears its queue and reports whether the stop was confirmed. `unconfirmed` and `unavailable` mean a turn may still run, so the caller must not report a stop as finished for them.",
        operationId: "runtime.stop",
        responses: {
          200: {
            description: "Confirmed stop outcome",
            content: {
              "application/json": {
                schema: resolver(z.object({ outcome: z.enum(["stopped", "unconfirmed", "no-runtime", "unavailable"]) })),
              },
            },
          },
        },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const mapping = mappingFor(sessionID)
        if (!mapping) return c.json(notMapped(sessionID), 404)
        // C05: `cancel` only acknowledges; a stop has to say whether the family
        // really went idle and no turn started after the request.
        return c.json({ outcome: await abortAndConfirmSessionDetailed(sessionID) })
      },
    )
    .get(
      "/session/:sessionID/events",
      describeRoute({
        summary: "DSH runtime event stream",
        operationId: "runtime.events",
        responses: { 200: { description: "SSE", content: { "text/event-stream": { schema: resolver(z.string()) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      async (c) => {
      if (!runtimeEnabled()) return c.json(disabled(), 503)
      const { sessionID } = c.req.valid("param")
      const mapping = mappingFor(sessionID)
      if (!mapping) return c.json(notMapped(sessionID), 404)
      const dshSessionID = mapping.dshSessionID
      const runtime = await runtimeForSession(dshSessionID, mapping.directory)
      const rawLastEventId = c.req.header("last-event-id") ?? c.req.query("lastEventId")
      const parsedLastEventId = rawLastEventId === undefined ? Number.NaN : Number(rawLastEventId)
      const lastEventId = Number.isFinite(parsedLastEventId) && parsedLastEventId >= 0 ? parsedLastEventId : undefined
      return streamSSE(c, async (stream) => {
        const pending: RuntimeEvent[] = []
        let replaying = lastEventId !== undefined
        let lastSent = lastEventId ?? -1
        const write = async (event: RuntimeEvent) => {
          const seq = "seq" in event && typeof event.seq === "number" ? event.seq : undefined
          if (seq !== undefined) {
            if (seq <= lastSent) return
            lastSent = seq
          }
          await stream.writeSSE({
            ...(seq === undefined ? {} : { id: String(seq) }),
            data: JSON.stringify(event),
            event: event.type,
          })
        }
        const unsubscribe = runtime.subscribe(dshSessionID, (event) => {
          if (replaying) {
            pending.push(event)
            return
          }
          void write(event)
        })
        if (lastEventId !== undefined) {
          const page = await runtime.control.events(dshSessionID, lastEventId + 1, 1000)
          for (const raw of page.events) await write(fromSessionEvent(dshSessionID, raw))
        }
        replaying = false
        for (const event of pending) await write(event)
        const heartbeat = setInterval(() => {
          void stream.writeSSE({ data: "", event: "ping" })
        }, 15_000)
        try {
          await stream.sleep(Number.MAX_SAFE_INTEGER)
        } finally {
          clearInterval(heartbeat)
          unsubscribe()
        }
      })
    },
    )
    .get(
      "/session/:sessionID/trace",
      describeRoute({
        summary: "Cursor-paged DSH session event trace",
        operationId: "runtime.trace",
        responses: { 200: { description: "Trace page", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("query", z.object({ fromSeq: z.string().optional(), limit: z.coerce.number().optional() })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const fromSeq = Math.max(0, Number(c.req.query("fromSeq") ?? 0) || 0)
        const limit = Math.min(5_000, Math.max(1, Number(c.req.query("limit") ?? 500) || 500))
        const payload = await bridged(() => getRuntimeSessionTrace(sessionID, fromSeq, limit))
        if (payload === "not-mounted") return c.json(notMounted("this composition mounts no session event log"), 501)
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
    .get(
      "/session/:sessionID/workflow-trace",
      describeRoute({
        summary: "Tail-window DSH workflow trace",
        operationId: "runtime.workflowTrace",
        responses: { 200: { description: "Workflow trace", content: { "application/json": { schema: resolver(z.record(z.string(), z.unknown())) } } } },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("query", z.object({ limit: z.coerce.number().optional(), beforeSeq: z.coerce.number().optional() })),
      async (c) => {
        if (!runtimeEnabled()) return c.json(disabled(), 503)
        const { sessionID } = c.req.valid("param")
        const limit = Math.min(5_000, Math.max(1, Number(c.req.query("limit") ?? 5_000) || 5_000))
        const rawBeforeSeq = c.req.query("beforeSeq")
        const parsedBeforeSeq = rawBeforeSeq === undefined ? undefined : Number(rawBeforeSeq)
        const beforeSeq =
          parsedBeforeSeq !== undefined && Number.isFinite(parsedBeforeSeq)
            ? Math.max(0, Math.floor(parsedBeforeSeq))
            : undefined
        const payload = await bridged(() => getRuntimeWorkflowTrace(sessionID, limit, beforeSeq))
        if (payload === "not-mounted") return c.json(notMounted("this composition mounts no session event log"), 501)
        if (!payload) return c.json(notMapped(sessionID), 404)
        return c.json(payload)
      },
    )
