import { Hono } from "hono"
import { streamSSE } from "hono/streaming"
import z from "zod"
import { describeRoute, resolver, validator } from "hono-openapi"
import { SessionID } from "@/session/schema"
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
  exportRuntimeSessionLog,
  getRuntimeAgentInstances,
  getRuntimeCapabilities,
  getRuntimeComposition,
  getRuntimeGoal,
  getRuntimeJobs,
  getRuntimeQueuedRoute,
  getRuntimeSessionProjection,
  getRuntimeSessionTrace,
  getRuntimeSubagentTree,
  getRuntimeTeamTasks,
  listRuntimeGoals,
} from "@/runtime/session-view"
import { RuntimeSessionMap } from "@/runtime/session-map"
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
        summary: "Workspace directories that own mapped DSH sessions",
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
          directories: [...new Set(RuntimeSessionMap.list().map((mapping) => mapping.directory))],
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
        const mapping = RuntimeSessionMap.get(sessionID)
        if (!mapping) return c.json(notMapped(sessionID), 404)
        const runtime = await runtimeForSession(sessionID, mapping.directory)
        const page = await runtime.control.events(sessionID, Number(c.req.query("fromSeq") ?? "0"), 1000)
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
        const mapping = RuntimeSessionMap.get(sessionID)
        if (!mapping) return c.json(notMapped(sessionID), 404)
        const runtime = await runtimeForSession(sessionID, mapping.directory)
        return c.json({ usage: (await readTokenUsage(runtime.control, sessionID)) ?? null })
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
        const mapping = RuntimeSessionMap.get(sessionID)
        if (!mapping) return c.json(notMapped(sessionID), 404)
        // M10-0-4: the ticket is taken before a runtime is resolved, so a stop
        // that lands while this route is still starting one either refuses the
        // submit or drains it — it can never abort a turn enqueued behind it.
        const ticket = SubmitGate.enter(sessionID)
        if (!ticket) return c.json(stopping(), 409)
        let runtime: AgentRuntime | undefined
        try {
          // The prompt path records the route the turn really runs on, so a
          // later recovery rebuilds the same provider/model (M9-03).
          runtime = await runtimeForPrompt(sessionID, mapping.directory)
          markRuntimeBusy(runtime, sessionID)
          const key = c.req.header("x-opencode-idempotency-key")?.trim()
          const receipt = await runtime
            .submit(sessionID, body.parts, key === undefined || key.length === 0 ? undefined : key)
            .catch((error: { code?: string }) => {
              if (error.code === "idempotency/conflict") return "conflict" as const
              if (error.code === "idempotency/pending") return "pending" as const
              throw error
            })
          if (receipt === "conflict") {
            markRuntimeIdle(runtime, sessionID)
            return c.json(idempotency("IdempotencyConflict", "idempotency/conflict"), 409)
          }
          if (receipt === "pending") {
            markRuntimeIdle(runtime, sessionID)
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
          RuntimeSessionMap.markMaterialized(sessionID)
          // M9-10: a reused receipt belongs to a turn this call did not enqueue,
          // so no idle notice will ever release the busy marker it just added.
          if (receipt.reused === true) markRuntimeIdle(runtime, sessionID)
          return c.json(receipt)
        } catch (error) {
          if (runtime) markRuntimeIdle(runtime, sessionID)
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
        const mapping = RuntimeSessionMap.get(sessionID)
        if (!mapping) return c.json(notMapped(sessionID), 404)
        // A cancel is the stop side of the gate: it must reach the runtime that
        // really owns the session, never "any runtime of this process".
        const runtime = await runtimeForSession(sessionID, mapping.directory)
        return c.json(await runtime.cancel(sessionID))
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
      const mapping = RuntimeSessionMap.get(sessionID)
      if (!mapping) return c.json(notMapped(sessionID), 404)
      const runtime = await runtimeForSession(sessionID, mapping.directory)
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
        const unsubscribe = runtime.subscribe(sessionID, (event) => {
          if (replaying) {
            pending.push(event)
            return
          }
          void write(event)
        })
        if (lastEventId !== undefined) {
          const page = await runtime.control.events(sessionID, lastEventId + 1, 1000)
          for (const raw of page.events) await write(fromSessionEvent(sessionID, raw))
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
