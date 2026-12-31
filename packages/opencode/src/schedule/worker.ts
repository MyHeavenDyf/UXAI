import path from "node:path"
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
import { and, eq, lte } from "drizzle-orm"
import { Cause, Effect, Exit, Schedule as ESchedule, Scope } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { ScheduleRunID } from "./schema"
import { ScheduleTaskTable, ScheduleRunTable } from "./schedule.sql"
import { runtimeEnabled } from "@/runtime/service"
import { runBackgroundEntry } from "@/runtime/entry"
import { getRuntimeSessionMessages } from "@/runtime/session-view"
import { computeNextRun, Event, type Schedule, type TaskRow } from "./schedule"
import { deliverInsightCards, deliverRuntimeInsightCards } from "./insight-delivery"
import { scheduledResources } from "./insight-resources"

const log = Log.create({ service: "schedule.worker" })

const TICK_INTERVAL_MS = 1000

// Only ESRCH confirms an exited owner. Legacy rows without a pid have unknown ownership.
function ownerIsGone(pid: number | null) {
  if (pid === null) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH"
  }
}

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

/** Finalize runs left by exited processes and return them for RunFinished broadcasts. */
export const reapStale = Effect.fn("ScheduleWorker.reapStale")(function* (directory: string, now: number) {
  return yield* Effect.sync(() =>
    Database.use((db) => {
      const running = db
        .select({
          id: ScheduleRunTable.id,
          owner_pid: ScheduleRunTable.owner_pid,
        })
        .from(ScheduleRunTable)
        .innerJoin(ScheduleTaskTable, eq(ScheduleRunTable.task_id, ScheduleTaskTable.id))
        .where(and(eq(ScheduleTaskTable.directory, directory), eq(ScheduleRunTable.status, "running")))
        .all()
      return running
        .filter((row) => ownerIsGone(row.owner_pid))
        .flatMap((row) =>
          db
            .update(ScheduleRunTable)
            .set({ status: "error", error: "run abandoned (owner process exited)", finished_at: now })
            .where(and(eq(ScheduleRunTable.id, row.id), eq(ScheduleRunTable.status, "running")))
            .returning({ id: ScheduleRunTable.id, task_id: ScheduleRunTable.task_id, error: ScheduleRunTable.error })
            .all(),
        )
    }),
  )
})

export const tick = Effect.fn("ScheduleWorker.tick")(function* (services: Services, state: WorkerState) {
  const now = Date.now()
  const { directory } = state

  const reaped = yield* reapStale(directory, now)
  // 收割必须广播:前端的「执行中」徽标与「立即运行」按钮靠 schedule.run.finished
  // 解锁;只写库不发事件的话 UI 会一直卡在"执行中",直到用户手动刷新页面。
  yield* Effect.forEach(
    reaped,
    (run) =>
      services.bus.publish(Event.RunFinished, {
        taskID: run.task_id,
        runID: run.id,
        status: "error",
        error: run.error ?? undefined,
      }),
    { discard: true },
  )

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
          owner_pid: process.pid,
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

/** Effect.onExit also finalizes runs interrupted by instance disposal or worker shutdown. */
const finishRun = Effect.fnUntraced(function* (
  services: Services,
  row: TaskRow,
  runID: ScheduleRunID,
  sessionID: () => SessionID | undefined,
  exit: Exit.Exit<void, unknown>,
) {
  const interrupted = Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)
  const failure = interrupted
    ? "run interrupted (instance disposed or process exiting)"
    : Exit.isFailure(exit)
      ? Cause.pretty(exit.cause).slice(0, 2000)
      : undefined
  const status = Exit.isSuccess(exit) ? ("success" as const) : ("error" as const)
  yield* Effect.gen(function* () {
    yield* Effect.sync(() =>
      Database.use((db) =>
        db
          .update(ScheduleRunTable)
          .set({ status, error: failure ?? null, session_id: sessionID() ?? null, finished_at: Date.now() })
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
  }).pipe(Effect.uninterruptible)
})

function insightRunSystem(directory: string, sessionID: SessionID) {
  return [
    "【Insight 定时任务执行】",
    "系统已调度本次运行。任务描述中的时间和频率是已有配置，请直接完成本次工作，无需询问触发方式或等待确认。",
    "不要再次调用 schedule_create，也不要因当前会话禁止创建任务而判断原任务失效或要求用户手动触发。",
    `本次会话的交付目录：${path.join(directory, ".octo", sessionID, "outputs")}`,
    "所有供用户查看、打开或下载的本次生成文件都必须在交付目录中保存完整可用的版本。即使另有归档位置，也要在此保留交付副本。",
    "历史知识库、索引、缓存和监控记录等跨周期数据可以在持久化目录中单独维护。",
    "交付前检查文件已在交付目录中生成且可用。最终回复中的本地交付文件链接必须指向该目录中的文件。",
  ].join("\n")
}

const runTask = Effect.fn("ScheduleWorker.runTask")(function* (
  services: Services,
  state: WorkerState,
  row: TaskRow,
  runID: ScheduleRunID,
) {
  yield* services.bus.publish(Event.RunStarted, { taskID: row.id, runID })

  let sessionID: SessionID | undefined
  const title = `Scheduled: ${row.name ?? row.prompt.slice(0, 50)}`
  /**
   * D-6: record the execution session as soon as it exists. The run row is
   * what the product's schedule index reads; waiting for RunFinished left a
   * running session unmapped and forced a title-prefix fallback in the UI.
   */
  const recordSession = (id: SessionID) =>
    Effect.gen(function* () {
      sessionID = id
      yield* Effect.sync(() =>
        Database.use((db) =>
          db.update(ScheduleRunTable).set({ session_id: id }).where(eq(ScheduleRunTable.id, runID)).run(),
        ),
      )
      yield* services.bus.publish(Event.RunSession, { taskID: row.id, runID, sessionID: id })
    })
  yield* Effect.gen(function* () {
    if (runtimeEnabled()) {
      // P0-08: scheduled runs use the same default runtime as every other
      // entry. The prompt template is still resolved by the product, so `@file`
      // mentions and command templates behave identically on both backends.
      const parts = yield* services.prompts.resolvePromptParts(row.prompt, { agent: row.agent })
      const resources = new Map<string, string>()
      let createdSession: Session.Info | undefined
      const outcome = yield* Effect.exit(
        Effect.promise(() =>
          runBackgroundEntry({
            directory: state.directory,
            title,
            parts,
            ...(row.agent ? { agent: row.agent } : {}),
            ...(row.permission ? { permission: row.permission } : {}),
            ...(row.model
              ? {
                  model: {
                    providerID: row.model.providerID,
                    modelID: row.model.modelID,
                    ...(row.model.variant === undefined ? {} : { variant: row.model.variant }),
                  },
                }
              : {}),
            timeoutMs: row.timeout_ms,
            onCreated: (session: Session.Info) => {
              createdSession = session
              if (row.agent !== "octo_insight") return
              scheduledResources.set(session.id, { files: resources, tasks: new Set() })
              return () => scheduledResources.delete(session.id)
            },
            ...(row.agent === "octo_insight"
              ? {
                  context: (sessionID: string) => insightRunSystem(state.directory, sessionID as SessionID),
                }
              : {}),
          }),
        ),
      )
      if (createdSession !== undefined) yield* recordSession(createdSession.id)
      if (createdSession !== undefined && row.agent === "octo_insight") {
        const session = createdSession
        const rows = (yield* Effect.promise(() => getRuntimeSessionMessages(session.id))) ?? []
        yield* deliverRuntimeInsightCards(session, rows, resources).pipe(
          Effect.catchDefect((error) => Effect.logWarning("Runtime Insight delivery failed", session.id, error)),
        )
      }
      if (Exit.isFailure(outcome)) return yield* Effect.failCause(outcome.cause)
      return
    }

    // 未配置模型的任务在创建会话前先解析一次默认模型:交互式发送总会显式带
    // model,只有这里走 provider.defaultModel() 兜底;而桌面打包环境没有
    // ~/.config/opencode(用户 config model)也没有 model.json(桌面端从不
    // 写入该文件),createUserMessage 里的同链路解析失败时会先抛错后落库,
    // 表现为"会话已建、消息为空"的空白会话。提前到 create 之前解析:失败时
    // run 直接报错(session_id 留空,历史不可跳转),不再留空会话。
    const model: { providerID: ProviderID; modelID: ModelID; variant?: string } =
      row.model ?? (yield* services.provider.defaultModel())
    const session = yield* services.sessions.create({
      title,
      agent: row.agent ?? undefined,
      model: { id: model.modelID, providerID: model.providerID, variant: model.variant },
      // Frozen snapshot: headless deny rules must survive as the tail so they
      // win evaluate()'s findLast.
      permission: row.permission ?? [],
    })
    yield* recordSession(session.id)
    const parts = yield* services.prompts.resolvePromptParts(row.prompt, { agent: row.agent })
    const execute = services.prompts.prompt({
      sessionID: session.id,
      parts,
      ...(row.agent === "octo_insight" ? { system: insightRunSystem(session.directory, session.id) } : {}),
      model: { providerID: model.providerID, modelID: model.modelID },
      ...(row.agent ? { agent: row.agent } : {}),
    })
    if (row.agent !== "octo_insight") {
      yield* execute
      return
    }
    // 限定在本次 prompt 生命周期内，后续手动追问不参与定时交付。
    const resources = new Map<string, string>()
    const result = yield* Effect.acquireUseRelease(
      Effect.sync(() => scheduledResources.set(session.id, { files: resources, tasks: new Set() })),
      () => Effect.exit(execute),
      () => Effect.sync(() => scheduledResources.delete(session.id)),
    )
    // 即使最后一步报错，之前已完成的文件卡仍可交付；保留原任务的终态。
    yield* deliverInsightCards(services.sessions, session, resources).pipe(
      Effect.catchDefect((error) => Effect.logWarning("Insight schedule delivery failed", session.id, error)),
    )
    if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause)
  }).pipe(Effect.onExit((exit) => finishRun(services, row, runID, () => sessionID, exit)))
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
