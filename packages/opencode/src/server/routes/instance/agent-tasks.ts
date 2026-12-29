import { Hono } from "hono"
import { describeRoute, resolver, validator } from "hono-openapi"
import z from "zod"
import { HTTPException } from "hono/http-exception"
import { streamSSE } from "hono/streaming"
import { Instance } from "@/project/instance"
import { localOperatorIdentity } from "@/runtime/operator"
import { TaskPlan, planIsManagedFrom } from "@/runtime/task-plan"
import { ApproveVersion } from "@/runtime/approve-version"
import {
  boardPlanSignature,
  cancelBoardPlan,
  forceBoardStep,
  disposeBoardStep,
  interruptBoardPlan,
  isBoardPlan,
  resumeBoardPlan,
  statusBoardPlan,
} from "@/runtime/plan-board"
import { RuntimeSessionMap } from "@/runtime/session-map"
import { AgentTaskEvents, onTeamTaskEvents } from "@/runtime/agent-task-events"
import { abortAndConfirmSession, submitRuntimePromptAsync } from "@/runtime/session-view"
import { errors } from "../../error"

/**
 * Legacy Hono implementation of the agent-task surface, kept behaviorally
 * aligned with `httpapi/handlers/agent-tasks.ts`. Without it the desktop Agent
 * Task Center 404s on the stable backend (ninth review P1-22).
 */

const PlanSchema = z.record(z.string(), z.unknown())
const PlanListSchema = z.object({ items: z.array(PlanSchema), cursor: z.number().optional() })
const PlanStatusResponseSchema = z.object({ ok: z.boolean(), reason: z.string().optional(), plan: PlanSchema })
const AcceptanceSchema = z.enum(["pending", "accepted", "rejected", "partial", "cancelled"])

const ContinuePayloadSchema = z.object({ idempotencyKey: z.string().optional() })
const ForcePayloadSchema = z.object({})
const DisposePayloadSchema = z.object({
  action: z.enum(["completed", "terminated", "retry"]),
  detail: z.string().optional(),
})
const ApprovePayloadSchema = z.object({
  passed: z.boolean(),
  kind: z.enum(["command", "test", "manual", "external"]).optional(),
  command: z.string().optional(),
  exitCode: z.number().optional(),
  detail: z.string().optional(),
  evidence: z.string().optional(),
  files: z.record(z.string(), z.string()).optional(),
  attempts: z.number().optional(),
  approver: z.string(),
})

const mappingFor = (sessionID: string | undefined) =>
  sessionID === undefined ? undefined : (RuntimeSessionMap.get(sessionID) ?? RuntimeSessionMap.byOctoSession(sessionID))

/** A plan is managed from the workspace that owns its session (M9-17). */
const ownedBy = (plan: ReturnType<typeof TaskPlan.status>, directory: string) => planIsManagedFrom(plan, directory)

function load(planId: string, directory: string) {
  let plan: ReturnType<typeof TaskPlan.status>
  try {
    plan = TaskPlan.status(planId)
  } catch {
    throw new HTTPException(404, { message: "Task plan not found" })
  }
  if (!ownedBy(plan, directory)) throw new HTTPException(404, { message: "Task plan not found" })
  return plan
}

async function loadMerged(planId: string, directory: string) {
  const plan = load(planId, directory)
  if (!isBoardPlan(plan.planId)) return plan
  const merged = await statusBoardPlan(plan.planId)
  if (!ownedBy(merged, directory)) throw new HTTPException(404, { message: "Task plan not found" })
  return merged
}

function mutate<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    throw new HTTPException(400, { message: error instanceof Error ? error.message : String(error) })
  }
}

async function mutateAsync<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw new HTTPException(400, { message: error instanceof Error ? error.message : String(error) })
  }
}

export const AgentTaskRoutes = () => {
  const app = new Hono()

  return app
    .get(
      "/",
      describeRoute({
        summary: "List long-running task plans",
        description: "Filter by session and acceptance; `cursor` is passed back as `before` for the next page.",
        operationId: "agent-task.list",
        responses: {
          200: {
            description: "Task plans of this workspace, newest first",
            content: { "application/json": { schema: resolver(PlanListSchema) } },
          },
          ...errors(400),
        },
      }),
      validator(
        "query",
        z.object({
          sessionID: z.string().optional(),
          // Session family (the session plus its delegated children), comma
          // separated: the client asks for exactly these owners instead of
          // scanning the newest plans of the workspace (M5 / B11).
          sessionIDs: z.string().optional(),
          acceptance: AcceptanceSchema.optional(),
          // Shapes mirror the Effect contract (`limit`: number, `before`: string)
          // so both OpenAPI specs stay identical.
          limit: z.coerce.number().optional(),
          before: z.string().optional(),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const before = query.before === undefined ? undefined : Number(query.before)
        if (before !== undefined && Number.isNaN(before)) throw new HTTPException(400, { message: "invalid before cursor" })
        const sessionIDs = query.sessionIDs
          ?.split(",")
          .map((id) => id.trim())
          .filter((id) => id.length > 0)
        const page = mutate(() =>
          TaskPlan.list({
            ...query,
            sessionIDs: undefined,
            before,
            ...(sessionIDs === undefined ? {} : { sessionIDs }),
            directory: Instance.directory,
          }),
        )
        const items = await Promise.all(
          page.items.map((item) => (item.source === "board" ? statusBoardPlan(item.planId) : item)),
        )
        return c.json({ ...page, items })
      },
    )
    .get(
      "/:planId",
      describeRoute({
        summary: "Task plan detail",
        operationId: "agent-task.detail",
        responses: {
          200: { description: "Plan detail", content: { "application/json": { schema: resolver(PlanSchema) } } },
          ...errors(404),
        },
      }),
      async (c) => c.json(await loadMerged(c.req.param("planId"), Instance.directory)),
    )
    .get(
      "/:planId/events",
      describeRoute({
        summary: "Task plan event stream",
        operationId: "agent-task.events",
        responses: { 200: { description: "SSE", content: { "text/event-stream": { schema: resolver(z.string()) } } } },
      }),
      async (c) => {
        const plan = load(c.req.param("planId"), Instance.directory)
        return streamSSE(c, async (stream) => {
          let done!: () => void
          const ended = new Promise<void>((resolve) => (done = resolve))
          const unsubscribe = AgentTaskEvents.forPlan(plan.planId, (event) => {
            void stream.writeSSE({ event: event.type, data: JSON.stringify(event) })
          })
          let boardPoll: ReturnType<typeof setInterval> | undefined
          let boardEvents: (() => void) | undefined
          let boardEventsAborted = false
          if (isBoardPlan(plan.planId)) {
            let lastSignature: string | undefined
            const pollBoard = async () => {
              try {
                const merged = await statusBoardPlan(plan.planId)
                const next = boardPlanSignature(merged)
                if (lastSignature === undefined) {
                  lastSignature = next
                  return
                }
                if (next === lastSignature) return
                lastSignature = next
                // Native team_task_* writes do not pass through TaskPlan's event
                // publisher. A board-aware read change is surfaced on the same
                // SSE channel so the client refetches the merged snapshot.
                AgentTaskEvents.publish({
                  planId: plan.planId,
                  type: "updated",
                  ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }),
                })
              } catch {
                // The snapshot carries boardRead/boardReadFailure; a failed poll
                // must not tear down the event stream.
              }
            }
            void pollBoard()
            // M16-T3: native `team/task` journal events (surface ①) drive the
            // re-read; the interval is a missed-notification backstop only.
            boardPoll = setInterval(() => void pollBoard(), 15_000)
            // The subscription can resolve after the stream aborted (a cold
            // getRuntime takes seconds): a late unsubscribe must not leak a
            // listener that keeps polling a dead stream (the httpapi twin has
            // the same guard).
            void onTeamTaskEvents(Instance.directory, () => void pollBoard()).then((unsubscribe) => {
              if (boardEventsAborted) unsubscribe?.()
              else boardEvents = unsubscribe
            })
          }
          const heartbeat = setInterval(() => {
            void stream.writeSSE({
              event: "ping",
              data: JSON.stringify({ planId: plan.planId, type: "ping", at: Date.now() }),
            })
          }, 15_000)
          stream.onAbort(() => {
            clearInterval(heartbeat)
            if (boardPoll !== undefined) clearInterval(boardPoll)
            boardEventsAborted = true
            boardEvents?.()
            unsubscribe()
            done()
          })
          await stream.writeSSE({
            event: "agent-task.connected",
            data: JSON.stringify({ planId: plan.planId, type: "agent-task.connected", at: Date.now() }),
          })
          // Hold the SSE response open until the client disconnects.
          await ended
        })
      },
    )
    .post(
      "/:planId/continue",
      describeRoute({
        summary: "Requeue a plan and ask its session to continue",
        operationId: "agent-task.continue",
        responses: {
          200: { description: "Plan after continue", content: { "application/json": { schema: resolver(PlanStatusResponseSchema) } } },
          ...errors(400, 404),
        },
      }),
      validator("json", ContinuePayloadSchema),
      async (c) => {
        const plan = load(c.req.param("planId"), Instance.directory)
        const mapping = mappingFor(plan.sessionID)
        const payload = c.req.valid("json")
        // M9-03: the route the session really ran on is the only one a continue
        // may use. A session whose route was never recorded is blocked instead
        // of being continued on a default model (D-M8-01).
        const route =
          mapping?.provider !== undefined && mapping?.model !== undefined
            ? { provider: mapping.provider, model: mapping.model }
            : undefined
        if (mapping && !route) {
          mutate(() => TaskPlan.markBlocked(plan.planId, "route-unknown"))
          return c.json({ ok: false, reason: "route-unknown", plan: TaskPlan.status(plan.planId) })
        }
        // Stable for a retried request and independent of the running count,
        // which `resume` changes (ninth review P1-11).
        const key = payload.idempotencyKey ?? `agent-task-continue:${plan.planId}:${plan.counts.succeeded}:${plan.counts.failed}`
        // B02: a cancel request is an acknowledgement, not an exit. Only settle
        // the plan once the turn really stopped; otherwise keep the attempts as
        // they are and report that the transition is still unconfirmed.
        const stopped = mapping ? await abortAndConfirmSession(mapping.octoSessionID).catch(() => false) : true
        if (!stopped) {
          mutate(() => TaskPlan.setPhase(plan.planId, "resuming"))
          return c.json({ ok: false, reason: "stop-unconfirmed", plan: TaskPlan.status(plan.planId) })
        }
        // The stop was confirmed above: only then may the attempts be requeued.
        if (isBoardPlan(plan.planId)) {
          await mutateAsync(() => resumeBoardPlan(plan.planId))
        } else {
          mutate(() => TaskPlan.resume(plan.planId, { stopConfirmed: true }))
        }
        if (mapping) {
          const text =
            `检测到未完成的任务计划 ${plan.planId}（${plan.title ?? "未命名"}）。` +
            `请先用 octo_plan_status 查看状态，再用 octo_plan_claim 领取可执行步骤继续执行；` +
            `被中断的副作用步骤仍处于待确认状态：不要尝试领取或重放它，必须等待用户在产品界面确认后才会解除。`
          await submitRuntimePromptAsync(mapping.octoSessionID, [{ type: "text", text }], {
            idempotencyKey: key,
            ...(route === undefined ? {} : { route }),
          })
        }
        return c.json({ ok: true, plan: TaskPlan.status(plan.planId) })
      },
    )
    .post(
      "/:planId/pause",
      describeRoute({
        summary: "Pause a plan and abort its turn",
        operationId: "agent-task.pause",
        responses: {
          200: { description: "Paused plan", content: { "application/json": { schema: resolver(PlanStatusResponseSchema) } } },
          ...errors(400, 404),
        },
      }),
      async (c) => {
        const plan = load(c.req.param("planId"), Instance.directory)
        mutate(() => TaskPlan.pause(plan.planId))
        const mapping = mappingFor(plan.sessionID)
        // B02: settling on the cancel ACK alone requeues a step that may still
        // be running (and may already have had its side effects). Only settle
        // after the stop is confirmed; otherwise the plan stays `pausing`.
        const stopped = mapping ? await abortAndConfirmSession(mapping.octoSessionID).catch(() => false) : true
        if (!stopped) {
          return c.json({ ok: false, reason: "stop-unconfirmed", plan: TaskPlan.status(plan.planId) })
        }
        // The aborted turn leaves its steps "running" in the store: settle them
        // so a paused plan does not keep showing attempts nobody executes.
        if (isBoardPlan(plan.planId)) {
          await mutateAsync(() => interruptBoardPlan(plan.planId))
        } else {
          mutate(() => TaskPlan.interrupt(plan.planId))
        }
        return c.json({ ok: true, plan: TaskPlan.status(plan.planId) })
      },
    )
    .post(
      "/:planId/cancel",
      describeRoute({
        summary: "Cancel a plan and abort its turn",
        operationId: "agent-task.cancel",
        responses: {
          200: { description: "Cancelled plan", content: { "application/json": { schema: resolver(PlanStatusResponseSchema) } } },
          ...errors(400, 404),
        },
      }),
      async (c) => {
        const plan = load(c.req.param("planId"), Instance.directory)
        // M8-04: a cancel is not final until the turn really stopped. The plan
        // stops dispatching and refuses new claims, but its attempts stay as
        // they are while the stop is unconfirmed.
        mutate(() => TaskPlan.beginCancel(plan.planId))
        const mapping = mappingFor(plan.sessionID)
        const stopped = mapping ? await abortAndConfirmSession(mapping.octoSessionID).catch(() => false) : true
        if (!stopped) {
          return c.json({ ok: false, reason: "stop-unconfirmed", plan: TaskPlan.status(plan.planId) })
        }
        if (isBoardPlan(plan.planId)) {
          await mutateAsync(() => cancelBoardPlan(plan.planId))
        } else {
          mutate(() => TaskPlan.cancel(plan.planId))
        }
        return c.json({ ok: true, plan: TaskPlan.status(plan.planId) })
      },
    )
    .post(
      "/:planId/steps/:stepId/dispose",
      describeRoute({
        summary: "Decide what happens to a side-effect step that failed with an unknown effect",
        operationId: "agent-task.dispose",
        responses: {
          200: { description: "Plan after the disposition", content: { "application/json": { schema: resolver(PlanStatusResponseSchema) } } },
          ...errors(400, 404),
        },
      }),
      validator("json", DisposePayloadSchema),
      async (c) => {
        const plan = load(c.req.param("planId"), Instance.directory)
        const payload = c.req.valid("json")
        // M8-05: the operator decides; the approver is the host's local
        // identity, never a name the client typed.
        const input = {
          action: payload.action,
          approver: localOperatorIdentity(),
          ...(payload.detail === undefined ? {} : { detail: payload.detail }),
        }
        if (isBoardPlan(plan.planId)) {
          await mutateAsync(() => disposeBoardStep(plan.planId, c.req.param("stepId"), input))
        } else {
          mutate(() => TaskPlan.disposeStep(plan.planId, c.req.param("stepId"), input))
        }
        return c.json({ ok: true, plan: TaskPlan.status(plan.planId) })
      },
    )
    .post(
      "/:planId/steps/:stepId/force",
      describeRoute({
        summary: "Confirm an interrupted side-effect step",
        operationId: "agent-task.force",
        responses: {
          200: { description: "Plan after confirming", content: { "application/json": { schema: resolver(PlanStatusResponseSchema) } } },
          ...errors(400, 404),
        },
      }),
      validator("json", ForcePayloadSchema),
      async (c) => {
        load(c.req.param("planId"), Instance.directory)
        if (isBoardPlan(c.req.param("planId"))) {
          await mutateAsync(() => forceBoardStep(c.req.param("planId"), c.req.param("stepId")))
        } else {
          mutate(() => TaskPlan.forceStep(c.req.param("planId"), c.req.param("stepId")))
        }
        return c.json({ ok: true, plan: TaskPlan.status(c.req.param("planId")) })
      },
    )
    .post(
      "/:planId/steps/:stepId/approve",
      describeRoute({
        summary: "Record a manual verification verdict",
        operationId: "agent-task.approve",
        responses: {
          200: { description: "Plan after sign-off", content: { "application/json": { schema: resolver(PlanStatusResponseSchema) } } },
          ...errors(400, 404),
        },
      }),
      validator("json", ApprovePayloadSchema),
      async (c) => {
        const plan = load(c.req.param("planId"), Instance.directory)
        const payload = c.req.valid("json")
        const step = plan.steps.find((candidate) => candidate.stepId === c.req.param("stepId"))
        if (step === undefined) throw new HTTPException(404, { message: "Task step not found" })
        // M12.1-0-2/0-3: expected files and the attempt round come from the
        // step, and the client's version map is checked against the disk.
        const expected = ApproveVersion.resultFilesOf(step.result)
        const conflict = await ApproveVersion.approveConflict(Instance.directory, {
          expected,
          files: payload.files,
          passed: payload.passed,
          attempts: payload.attempts,
          currentAttempts: step.attempts,
        })
        if (conflict !== undefined) return c.json({ error: { message: conflict.message } }, 409)
        const files = ApproveVersion.acceptApproveFiles(expected, payload.files)
        const verification = {
          passed: payload.passed,
          ...(payload.kind === undefined ? {} : { kind: payload.kind }),
          ...(payload.command === undefined ? {} : { command: payload.command }),
          ...(payload.exitCode === undefined ? {} : { exitCode: payload.exitCode }),
          ...(payload.detail === undefined ? {} : { detail: payload.detail }),
          ...(payload.evidence === undefined ? {} : { evidence: payload.evidence }),
          ...(files === undefined ? {} : { files }),
        }
        // B15: the approver is the host's local operator, never a name the
        // client typed. `payload.approver` is accepted for wire compatibility
        // and deliberately ignored.
        try {
          TaskPlan.approveStep(
            c.req.param("planId"),
            c.req.param("stepId"),
            verification,
            localOperatorIdentity(),
            { attempts: payload.attempts },
          )
        } catch (error) {
          if (ApproveVersion.isApproveConflict(error)) {
            return c.json({ error: { message: error.message } }, 409)
          }
          throw new HTTPException(400, { message: error instanceof Error ? error.message : String(error) })
        }
        return c.json({ ok: true, plan: TaskPlan.status(c.req.param("planId")) })
      },
    )
}
