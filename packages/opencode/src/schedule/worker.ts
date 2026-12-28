import { Bus } from "@/bus"
import type { Bus as BusType } from "@/bus"
import { InstanceRef, WorkspaceRef } from "@/effect/instance-ref"
import { registerDisposer } from "@/effect/instance-registry"
import { InstanceState } from "@/effect/instance-state"
import type { InstanceContext } from "@/project/instance"
import type { SessionID } from "@/session/schema"
import type { Session } from "@/session/session"
import type { SessionPrompt } from "@/session/prompt"
import type { Provider } from "@/provider/provider"
import type { ProviderID, ModelID } from "@/provider/schema"
import { Database } from "@/storage/db"
import { and, eq, inArray, lte, sql } from "drizzle-orm"
import { Cause, Effect, Exit, Schedule as ESchedule, Scope } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { ScheduleRunID } from "./schema"
import { ScheduleTaskTable, ScheduleRunTable } from "./schedule.sql"
import { computeNextRun, Event, type Schedule, type TaskRow } from "./schedule"

const log = Log.create({ service: "schedule.worker" })

const TICK_INTERVAL_MS = 1000

// Grace on top of each task's timeout_ms before an abandoned "running" row is
// reaped. Effect.timeout already guarantees a live run finishes (with a final
// row update) within timeout_ms, so a row still "running" past
// timeout_ms + grace can only belong to a dead owner (process crash, or an
// instance disposed mid-run before its finalizer ran). Reaping at this
// threshold can never overlap a live run.
const REAP_GRACE_MS = 60 * 1000

export type Services = {
  bus: BusType.Interface
  schedule: Schedule.Interface
  sessions: Session.Interface
  prompts: SessionPrompt.Interface
  provider: Provider.Interface
}

export type WorkerState = {
  directory: string
  active: Set<string>
  workerScope: Scope.Scope
}

/** Mark run rows left "running" by a dead owner as errored. The threshold is
 *  per-task timeout_ms + grace: a fresh row may belong to a live worker
 *  (including a duplicate in-process instance of the same directory), and a
 *  live run can never outlive its own timeout. */
export const reapStale = Effect.fn("ScheduleWorker.reapStale")(function* (directory: string, now: number) {
  yield* Effect.sync(() =>
    Database.use((db) => {
      const stale = db
        .select({ id: ScheduleRunTable.id })
        .from(ScheduleRunTable)
        .innerJoin(ScheduleTaskTable, eq(ScheduleRunTable.task_id, ScheduleTaskTable.id))
        .where(
          and(
            eq(ScheduleTaskTable.directory, directory),
            eq(ScheduleRunTable.status, "running"),
            lte(ScheduleRunTable.started_at, sql`${now} - ${ScheduleTaskTable.timeout_ms} - ${REAP_GRACE_MS}`),
          ),
        )
        .all()
      if (stale.length === 0) return
      db.update(ScheduleRunTable)
        .set({ status: "error", error: "run abandoned (owner did not finish)", finished_at: now })
        .where(inArray(ScheduleRunTable.id, stale.map((row) => row.id)))
        .run()
    }),
  )
})

export const tick = Effect.fn("ScheduleWorker.tick")(function* (services: Services, state: WorkerState) {
  const now = Date.now()
  const { directory } = state

  yield* reapStale(directory, now)

  const expired = Database.use((db) =>
    db
      .select()
      .from(ScheduleTaskTable)
      .where(
        and(
          eq(ScheduleTaskTable.directory, directory),
          eq(ScheduleTaskTable.status, "enabled"),
          lte(ScheduleTaskTable.expires_at, now),
        ),
      )
      .all(),
  )
  yield* Effect.forEach(
    expired,
    (row) =>
      services.schedule.pause({ id: row.id, reason: "expired" }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("schedule pause failed", { taskID: row.id, cause })),
      ),
    { discard: true },
  )

  const due = Database.use((db) =>
    db
      .select()
      .from(ScheduleTaskTable)
      .where(
        and(
          eq(ScheduleTaskTable.directory, directory),
          eq(ScheduleTaskTable.status, "enabled"),
          lte(ScheduleTaskTable.next_run_at, now),
        ),
      )
      .all(),
  )
  yield* Effect.forEach(due, (row) => claim(services, state, row, now), { discard: true })
})

/** Atomically claim a due task: insert the run row and advance scheduling in
 *  one IMMEDIATE transaction, so two processes sharing the database can never
 *  double-fire. Returns whether this caller owns the run. */
const claim = Effect.fn("ScheduleWorker.claim")(function* (
  services: Services,
  state: WorkerState,
  row: TaskRow,
  now: number,
) {
  if (state.active.has(row.id)) return
  const runID = ScheduleRunID.ascending()
  const next = computeNextRun(row, now)
  const claimed = Database.transaction(
    (tx) => {
      const fresh = tx.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, row.id)).get()
      if (!fresh || fresh.status !== "enabled") return false
      const running = tx
        .select({ id: ScheduleRunTable.id })
        .from(ScheduleRunTable)
        .where(and(eq(ScheduleRunTable.task_id, row.id), eq(ScheduleRunTable.status, "running")))
        .get()
      tx.insert(ScheduleRunTable)
        .values({
          id: runID,
          task_id: row.id,
          status: running ? "skipped" : "running",
          started_at: now,
        })
        .run()
      if (row.schedule_kind === "once") {
        // One-shot: fire exactly once, then stop scheduling immediately.
        tx.update(ScheduleTaskTable)
          .set({ last_run_at: now, status: "paused" })
          .where(eq(ScheduleTaskTable.id, row.id))
          .run()
        return !running
      }
      tx.update(ScheduleTaskTable)
        .set({ last_run_at: now, next_run_at: next ?? fresh.next_run_at })
        .where(eq(ScheduleTaskTable.id, row.id))
        .run()
      return !running
    },
    { behavior: "immediate" },
  )
  if (!claimed) return

  state.active.add(row.id)
  yield* runTask(services, state, row, runID).pipe(
    Effect.ensuring(Effect.sync(() => state.active.delete(row.id))),
    Effect.forkIn(state.workerScope),
  )
})

const runTask = Effect.fn("ScheduleWorker.runTask")(function* (
  services: Services,
  state: WorkerState,
  row: TaskRow,
  runID: ScheduleRunID,
) {
  yield* services.bus.publish(Event.RunStarted, { taskID: row.id, runID })

  let sessionID: SessionID | undefined
  const exit = yield* Effect.exit(
    Effect.gen(function* () {
      // 未配置模型的任务在创建会话前先解析一次默认模型:交互式发送总会显式带
      // model,只有这里走 provider.defaultModel() 兜底;而桌面打包环境没有
      // ~/.config/opencode(用户 config model)也没有 model.json(桌面端从不
      // 写入该文件),createUserMessage 里的同链路解析失败时会先抛错后落库,
      // 表现为"会话已建、消息为空"的空白会话。提前到 create 之前解析:失败时
      // run 直接报错(session_id 留空,历史不可跳转),不再留空会话。
      const model: { providerID: ProviderID; modelID: ModelID; variant?: string } =
        row.model ?? (yield* services.provider.defaultModel())
      const session = yield* services.sessions.create({
        title: `Scheduled: ${row.name ?? row.prompt.slice(0, 50)}`,
        agent: row.agent ?? undefined,
        model: { id: model.modelID, providerID: model.providerID, variant: model.variant },
        // Frozen snapshot: headless deny rules must survive as the tail so they
        // win evaluate()'s findLast.
        permission: row.permission ?? [],
      })
      sessionID = session.id
      // 会话创建即回填并广播:闹钟入口/侧栏分区立刻拿到 session ↔ task 映射
      // (立即执行后盯着会话看时按钮就在),执行中断也保得住归属。
      yield* Effect.sync(() =>
        Database.use((db) =>
          db.update(ScheduleRunTable).set({ session_id: session.id }).where(eq(ScheduleRunTable.id, runID)).run(),
        ),
      )
      yield* services.bus.publish(Event.RunSession, { taskID: row.id, runID, sessionID: session.id })
      const parts = yield* services.prompts.resolvePromptParts(row.prompt, { agent: row.agent })
      yield* services.prompts
        .prompt({
          sessionID: session.id,
          parts,
          model: { providerID: model.providerID, modelID: model.modelID },
          ...(row.agent ? { agent: row.agent } : {}),
        })
        .pipe(Effect.timeout(row.timeout_ms))
    }),
  )

  const failure = Exit.isFailure(exit) ? Cause.pretty(exit.cause).slice(0, 2000) : undefined
  const status = Exit.isSuccess(exit) ? ("success" as const) : ("error" as const)
  yield* Effect.sync(() =>
    Database.use((db) =>
      db
        .update(ScheduleRunTable)
        .set({ status, error: failure ?? null, session_id: sessionID ?? null, finished_at: Date.now() })
        .where(eq(ScheduleRunTable.id, runID))
        .run(),
    ),
  )
  yield* services.bus.publish(Event.RunFinished, {
    taskID: row.id,
    runID,
    status,
    ...(failure ? { error: failure } : {}),
  })
  if (row.schedule_kind === "once") {
    yield* services.schedule.pause({ id: row.id, reason: "completed" }).pipe(Effect.ignore)
  }
})

export function start(services: Services): Effect.Effect<void, never, Scope.Scope> {
  return Effect.gen(function* () {
    log.info("schedule worker starting")
    const directory = yield* InstanceState.directory
    const instance: InstanceContext = yield* InstanceState.context
    const workspace = yield* InstanceState.workspaceID

    const state: WorkerState = {
      directory,
      active: new Set<string>(),
      workerScope: yield* Scope.make(),
    }

    // Shared teardown: instance disposal (registerDisposer) and caller scope
    // close (finalizer) both run the same idempotent path — closing the worker
    // scope interrupts the tick loop and any in-flight run.
    let off: () => void = () => {}
    const teardown = () => {
      off()
      return Effect.runPromise(Scope.close(state.workerScope, Exit.void)).catch(() => undefined)
    }
    off = registerDisposer((dir) => (dir !== directory ? Promise.resolve() : teardown()))
    yield* Effect.addFinalizer(() => Effect.promise(teardown))

    yield* tick(services, state).pipe(
      Effect.catchCause((cause) => Effect.logWarning("schedule worker tick failed", { cause })),
      Effect.repeat(ESchedule.spaced(TICK_INTERVAL_MS)),
      Effect.provideService(InstanceRef, instance),
      Effect.provideService(WorkspaceRef, workspace),
      Effect.forkIn(state.workerScope),
    )
  })
}

export * as ScheduleWorker from "./worker"
