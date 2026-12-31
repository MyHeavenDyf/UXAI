import { Effect } from "effect"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import * as Sse from "effect/unstable/encoding/Sse"
import { HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import * as InstanceState from "@/effect/instance-state"
import { TaskPlan, planIsManagedFrom, type PlanStatus } from "@/runtime/task-plan"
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
import { localOperatorIdentity } from "@/runtime/operator"
import { RuntimeSessionMap } from "@/runtime/session-map"
import { AgentTaskEvents, onTeamTaskEvents, type AgentTaskEvent } from "@/runtime/agent-task-events"
import { abortAndConfirmSession, submitRuntimePromptAsync } from "@/runtime/session-view"

const sseEvent = (event: string, data: unknown): Sse.Event => ({
  _tag: "Event",
  event,
  id: undefined,
  data: JSON.stringify(data),
})

const notFound = () => new HttpApiError.NotFound({})
const badRequest = () => new HttpApiError.BadRequest({})

const mappingFor = (sessionID: string | undefined) =>
  sessionID === undefined ? undefined : (RuntimeSessionMap.get(sessionID) ?? RuntimeSessionMap.byOctoSession(sessionID))

/** A plan is managed from the workspace that owns its session (M9-17). */
const ownedBy = (plan: PlanStatus, directory: string) => planIsManagedFrom(plan, directory)

const load = (planId: string, directory: string): Effect.Effect<PlanStatus, HttpApiError.NotFound> =>
  Effect.gen(function* () {
    const plan = yield* Effect.try({ try: () => TaskPlan.status(planId), catch: () => notFound() })
    if (!ownedBy(plan, directory)) yield* Effect.fail(notFound())
    return plan
  })

const loadMerged = (planId: string, directory: string): Effect.Effect<PlanStatus, HttpApiError.NotFound> =>
  Effect.gen(function* () {
    const plan = yield* load(planId, directory)
    if (!isBoardPlan(plan.planId)) return plan
    const merged = yield* Effect.tryPromise({ try: () => statusBoardPlan(plan.planId), catch: () => notFound() })
    if (!ownedBy(merged, directory)) return yield* Effect.fail(notFound())
    return merged
  })

const mutate = <A>(run: () => A): Effect.Effect<A, HttpApiError.BadRequest> =>
  Effect.try({ try: run, catch: () => badRequest() })

const mutatePromise = <A>(run: () => Promise<A>): Effect.Effect<A, HttpApiError.BadRequest> =>
  Effect.tryPromise({ try: run, catch: () => badRequest() })

export const agentTaskHandlers = HttpApiBuilder.group(InstanceHttpApi, "agent-tasks", (handlers) =>
  Effect.gen(function* () {

    return handlers
      .handle("list", (ctx) =>
        Effect.gen(function* () {
          const dir = (yield* InstanceState.context).directory
          const page = yield* mutate(() =>
            TaskPlan.list({
              sessionID: ctx.query.sessionID,
              ...(ctx.query.sessionIDs === undefined
                ? {}
                : {
                    sessionIDs: ctx.query.sessionIDs
                      .split(",")
                      .map((id) => id.trim())
                      .filter((id) => id.length > 0),
                  }),
              acceptance: ctx.query.acceptance,
              limit: ctx.query.limit,
              before: ctx.query.before,
              directory: dir,
            }),
          )
          const items = yield* Effect.promise(() =>
            Promise.all(page.items.map((item) => (item.source === "board" ? statusBoardPlan(item.planId) : Promise.resolve(item)))),
          )
          return { items: items as unknown as Array<Record<string, unknown>>, ...(page.cursor === undefined ? {} : { cursor: page.cursor }) }
        }),
      )
      .handle("detail", (ctx) =>
        Effect.gen(function* () {
          const plan = yield* loadMerged(ctx.params.planId, (yield* InstanceState.context).directory)
          return plan as unknown as Record<string, unknown>
        }),
      )
      .handle("continue", (ctx) =>
        Effect.gen(function* () {
          const plan = yield* load(ctx.params.planId, (yield* InstanceState.context).directory)
          const mapping = mappingFor(plan.sessionID)
          // M9-03: the route the session really ran on is the only one a continue
          // may use. A session whose route was never recorded is blocked instead
          // of being continued on a default model (D-M8-01).
          const route =
            mapping?.provider !== undefined && mapping?.model !== undefined
              ? { provider: mapping.provider, model: mapping.model }
              : undefined
          if (mapping && !route) {
            yield* mutate(() => TaskPlan.markBlocked(plan.planId, "route-unknown"))
            return { ok: false, reason: "route-unknown", plan: TaskPlan.status(plan.planId) as unknown as Record<string, unknown> }
          }
          // Stable for a retried request: computed from the pre-resume state
          // and independent of the running count, which `resume` changes
          // (ninth review P1-11).
          const key = ctx.payload.idempotencyKey ?? `agent-task-continue:${plan.planId}:${plan.counts.succeeded}:${plan.counts.failed}`
          // B02: a cancel request is an acknowledgement, not an exit. Only settle
          // the plan once the turn really stopped; otherwise keep the attempts
          // and report that the transition is still unconfirmed.
          const stopped = mapping
            ? yield* Effect.promise(() => abortAndConfirmSession(mapping.octoSessionID).catch(() => false))
            : true
          if (!stopped) {
            yield* mutate(() => TaskPlan.setPhase(plan.planId, "resuming"))
            return { ok: false, reason: "stop-unconfirmed", plan: TaskPlan.status(plan.planId) as unknown as Record<string, unknown> }
          }
          // The stop was confirmed above: only then may the attempts be requeued.
          if (isBoardPlan(plan.planId)) {
            yield* mutatePromise(() => resumeBoardPlan(plan.planId))
          } else {
            yield* mutate(() => TaskPlan.resume(plan.planId, { stopConfirmed: true }))
          }
          if (mapping) {
            const text =
              `检测到未完成的任务计划 ${plan.planId}（${plan.title ?? "未命名"}）。` +
              `请先用 octo_plan_status 查看状态，再用 octo_plan_claim 领取可执行步骤继续执行；` +
              `被中断的副作用步骤仍处于待确认状态：不要尝试领取或重放它，必须等待用户在产品界面确认后才会解除。`
            yield* Effect.promise(() =>
              submitRuntimePromptAsync(mapping.octoSessionID, [{ type: "text", text }], {
                idempotencyKey: key,
                ...(route === undefined ? {} : { route }),
              }),
            )
          }
          return { ok: true, plan: TaskPlan.status(plan.planId) as unknown as Record<string, unknown> }
        }),
      )
      .handle("pause", (ctx) =>
        Effect.gen(function* () {
          const plan = yield* load(ctx.params.planId, (yield* InstanceState.context).directory)
          yield* mutate(() => TaskPlan.pause(plan.planId))
          const mapping = mappingFor(plan.sessionID)
          // B02: settling on the cancel ACK alone requeues a step that may still
          // be running (and may already have had its side effects). Only settle
          // after the stop is confirmed; otherwise the plan stays `pausing`.
          const stopped = mapping
            ? yield* Effect.promise(() => abortAndConfirmSession(mapping.octoSessionID).catch(() => false))
            : true
          if (!stopped) {
            return { ok: false, reason: "stop-unconfirmed", plan: TaskPlan.status(plan.planId) as unknown as Record<string, unknown> }
          }
          // Settle the attempts the aborted turn left "running", so a paused
          // plan does not keep showing steps nobody executes.
          if (isBoardPlan(plan.planId)) {
            yield* mutatePromise(() => interruptBoardPlan(plan.planId))
          } else {
            yield* mutate(() => TaskPlan.interrupt(plan.planId))
          }
          return { ok: true, plan: TaskPlan.status(plan.planId) as unknown as Record<string, unknown> }
        }),
      )
      .handle("cancel", (ctx) =>
        Effect.gen(function* () {
          const plan = yield* load(ctx.params.planId, (yield* InstanceState.context).directory)
          // M8-04: a cancel is not final until the turn really stopped.
          yield* mutate(() => TaskPlan.beginCancel(plan.planId))
          const mapping = mappingFor(plan.sessionID)
          const stopped = mapping
            ? yield* Effect.promise(() => abortAndConfirmSession(mapping.octoSessionID).catch(() => false))
            : true
          if (!stopped) {
            return { ok: false, reason: "stop-unconfirmed", plan: TaskPlan.status(plan.planId) as unknown as Record<string, unknown> }
          }
          if (isBoardPlan(plan.planId)) {
            yield* mutatePromise(() => cancelBoardPlan(plan.planId))
          } else {
            yield* mutate(() => TaskPlan.cancel(plan.planId))
          }
          return { ok: true, plan: TaskPlan.status(plan.planId) as unknown as Record<string, unknown> }
        }),
      )
      .handle("dispose", (ctx) =>
        Effect.gen(function* () {
          const plan = yield* load(ctx.params.planId, (yield* InstanceState.context).directory)
          // M8-05: the operator decides; the approver is the host's local
          // identity, never a name the client typed.
          const input = {
            action: ctx.payload.action,
            approver: localOperatorIdentity(),
            ...(ctx.payload.detail === undefined ? {} : { detail: ctx.payload.detail }),
          }
          if (isBoardPlan(plan.planId)) {
            yield* mutatePromise(() => disposeBoardStep(plan.planId, ctx.params.stepId, input))
          } else {
            yield* mutate(() => TaskPlan.disposeStep(plan.planId, ctx.params.stepId, input))
          }
          return { ok: true, plan: TaskPlan.status(plan.planId) as unknown as Record<string, unknown> }
        }),
      )
      .handle("force", (ctx) =>
        Effect.gen(function* () {
          const plan = yield* load(ctx.params.planId, (yield* InstanceState.context).directory)
          if (isBoardPlan(plan.planId)) {
            yield* mutatePromise(() => forceBoardStep(ctx.params.planId, ctx.params.stepId))
          } else {
            yield* mutate(() => TaskPlan.forceStep(ctx.params.planId, ctx.params.stepId))
          }
          return { ok: true, plan: TaskPlan.status(ctx.params.planId) as unknown as Record<string, unknown> }
        }),
      )
      .handle("approve", (ctx) =>
        Effect.gen(function* () {
          const directory = (yield* InstanceState.context).directory
          const plan = yield* load(ctx.params.planId, directory)
          const step = plan.steps.find((candidate) => candidate.stepId === ctx.params.stepId)
          if (step === undefined) return yield* new HttpApiError.NotFound({})
          const expected = ApproveVersion.resultFilesOf(step.result)
          // M12.1-0-2/0-3: expected files and the attempt round come from the
          // step; the operator's version map is checked against the disk.
          const conflict = yield* Effect.promise(() =>
            ApproveVersion.approveConflict(directory, {
              expected,
              files: ctx.payload.files,
              passed: ctx.payload.passed,
              attempts: ctx.payload.attempts,
              currentAttempts: step.attempts,
            }),
          )
          if (conflict !== undefined) return yield* new HttpApiError.Conflict({})
          const files = ApproveVersion.acceptApproveFiles(expected, ctx.payload.files)
          const verification = {
            passed: ctx.payload.passed,
            ...(ctx.payload.kind === undefined ? {} : { kind: ctx.payload.kind }),
            ...(ctx.payload.command === undefined ? {} : { command: ctx.payload.command }),
            ...(ctx.payload.exitCode === undefined ? {} : { exitCode: ctx.payload.exitCode }),
            ...(ctx.payload.detail === undefined ? {} : { detail: ctx.payload.detail }),
            ...(ctx.payload.evidence === undefined ? {} : { evidence: ctx.payload.evidence }),
            ...(files === undefined ? {} : { files }),
          }
          // B15: the approver is the host's local operator, never a name the
          // client typed. `ctx.payload.approver` is accepted for wire
          // compatibility and deliberately ignored.
          yield* Effect.try({
            try: () =>
              TaskPlan.approveStep(ctx.params.planId, ctx.params.stepId, verification, localOperatorIdentity(), {
                attempts: ctx.payload.attempts,
              }),
            catch: (error) => (ApproveVersion.isApproveConflict(error) ? new HttpApiError.Conflict({}) : badRequest()),
          })
          return { ok: true, plan: TaskPlan.status(ctx.params.planId) as unknown as Record<string, unknown> }
        }),
      )
      .handleRaw(
        "events",
        Effect.fn("AgentTaskHttpApi.events")(function* (ctx: { params: { planId: string } }) {
          const directory = (yield* InstanceState.context).directory
          const plan = yield* load(ctx.params.planId, directory)
          let boardSignature: string | undefined
          if (isBoardPlan(plan.planId)) {
            const initial = yield* Effect.promise(() => statusBoardPlan(plan.planId).catch(() => undefined))
            if (initial !== undefined) boardSignature = boardPlanSignature(initial)
          }
          // 同 R2 修复(runtime.ts events):Effect v4 的 Stream.callback 晚 offer
          // 不投递 + 旧写法 setup 即退订。改为 handler Effect 内同步获取队列与
          // 订阅,经 scopeTransferToStream 存活到断开,fromQueue 即时送达。
          const eventQueue = yield* Queue.make<AgentTaskEvent>()
          const unsubscribeAgentTaskEvents = AgentTaskEvents.forPlan(plan.planId, (event) =>
            Queue.offerUnsafe(eventQueue, event),
          )
          yield* Effect.addFinalizer(() => Effect.sync(() => unsubscribeAgentTaskEvents()))
          const events = Stream.fromQueue(eventQueue)
          const boardSignalQueue = yield* Queue.make<undefined>()
          if (isBoardPlan(plan.planId)) {
            const stopBoardSignals = yield* Effect.promise(() =>
              onTeamTaskEvents(directory, () => Queue.offerUnsafe(boardSignalQueue, undefined)),
            )
            if (stopBoardSignals) yield* Effect.addFinalizer(() => Effect.sync(() => stopBoardSignals()))
          }
          const boardPoll = isBoardPlan(plan.planId)
            ? // M16-T3: native `team/task` journal events (surface ①) drive the
              // re-read; the slow tick is a missed-notification backstop only.
              Stream.merge(
                Stream.tick("15 seconds").pipe(Stream.drop(1), Stream.map((): undefined => undefined)),
                // 同上:team/task 事件桥的订阅在 handler Effect 内获取(async 订阅
                // 的 stop 以 finalizer 收尾,与原处置语义一致)。
                Stream.fromQueue(boardSignalQueue),
              ).pipe(
                Stream.mapEffect((): Effect.Effect<AgentTaskEvent | undefined> =>
                  Effect.promise(async (): Promise<AgentTaskEvent | undefined> => {
                    const merged = await statusBoardPlan(plan.planId).catch(() => undefined)
                    if (merged === undefined) return undefined
                    const next = boardPlanSignature(merged)
                    if (boardSignature === undefined) {
                      boardSignature = next
                      return undefined
                    }
                    if (next === boardSignature) return undefined
                    boardSignature = next
                    return {
                      planId: plan.planId,
                      type: "updated" as const,
                      at: Date.now(),
                      ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }),
                    }
                  }),
                ),
                Stream.filter((event): event is AgentTaskEvent => event !== undefined),
              )
            : Stream.empty
          const heartbeat = Stream.tick("15 seconds").pipe(
            Stream.drop(1),
            Stream.map(() => ({ planId: plan.planId, type: "ping" as const, at: Date.now() })),
          )
          return HttpServerResponse.stream(
            Stream.make({ planId: plan.planId, type: "agent-task.connected" as const, at: Date.now() }).pipe(
              Stream.concat(
                events.pipe(
                  Stream.merge(boardPoll, { haltStrategy: "left" }),
                  Stream.merge(heartbeat, { haltStrategy: "left" }),
                ),
              ),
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
