import path from "path"
import { fileURLToPath } from "url"
import { Bus } from "@/bus"
import type { Bus as BusType } from "@/bus"
import { InstanceRef, WorkspaceRef } from "@/effect/instance-ref"
import { registerDisposer } from "@/effect/instance-registry"
import { InstanceState } from "@/effect/instance-state"
import type { InstanceContext } from "@/project/instance"
import type { SessionID } from "@/session/schema"
import type { Session } from "@/session/session"
import type { SessionPrompt } from "@/session/prompt"
import { Database } from "@/storage/db"
import { and, eq, inArray, lte, sql } from "drizzle-orm"
import { Cause, Effect, Exit, Schedule as ESchedule, Scope } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { ScheduleRunID } from "./schema"
import { ScheduleTaskTable, ScheduleRunTable } from "./schedule.sql"
import { computeNextRun, Event, type Schedule, type TaskRow } from "./schedule"

// 附件行 @"绝对路径"(schedule-create-dialog 提交时拼进 prompt 末尾,编辑时按同一形状回填)。
// 形状与 dialog 的 ATTACHMENT_LINE 同源;放宽首尾空白,剥离更稳。
const ATTACHMENT_LINE = /^\s*@("(?:[^"\\]|\\["\\bfnrt/]|\\u[\da-fA-F]{4})*")\s*$/

/**
 * 定时任务执行会话的附件 parts 与普通会话统一(SPEC-INS-015)。
 *
 * 创建端把附件序列化成 @"路径" 行拼进 prompt;resolvePromptParts 原样保留文本并展开
 * FilePart,执行会话里表现为:气泡正文显示裸 @"路径" 行、非图片附件没有文件卡片、
 * pdf/office 整份 base64 进模型上下文 —— 均与普通发送(insight assembleInsightParts:
 * 干净正文 → [附件] synthetic 清单 → txt/md 内联 FilePart → 图片 FilePart)不一致。
 *
 * 这里把 parts 复刻成普通发送的结构:
 *   · 正文剥离附件行
 *   · 非图片附件聚合为 [附件] synthetic 清单 —— UI(InsightTurn)渲染文件卡片、
 *     octo-upload-inject 认作 MCP 上传白名单、octo-insight-dispatch 做体量判定、
 *     模型按路径用 extract_document 读。行格式 `- 文件名: 绝对路径` 与 app 端
 *     formatUploadsForPrompt 同一契约,改格式需两处同步。执行时文件已不存在的行
 *     也进清单(卡片照常显示,模型/工具读不到会如实报错,而非静默丢失)
 *   · 图片与 text/plain FilePart 保留(resolvePart 转 data: 缩略图 / Read 内联,
 *     与普通发送同链路);pdf/office 等 FilePart 移除,只走清单;目录保留现有
 *     Read 展开行为
 */
export const scheduleAttachmentParts = (parts: SessionPrompt.PromptInput["parts"]) => {
  const images = new Set(
    parts.flatMap((part): string[] => (part.type === "file" && part.mime.startsWith("image/") ? [part.filename ?? ""] : [])),
  )
  const resolved = new Map(
    parts.flatMap((part): [string, string][] =>
      part.type === "file" && part.filename ? [[part.filename, fileURLToPath(part.url)]] : [],
    ),
  )
  const manifest: string[] = []
  const stripped = parts.flatMap((part) => {
    // 非图片、非内联文本的 FilePart(pdf/office 等)移除,只走清单;图片/文本/目录保留
    if (part.type === "file" && !part.mime.startsWith("image/") && part.mime !== "text/plain" && part.mime !== "application/x-directory") return []
    if (part.type !== "text" || typeof part.text !== "string") return [part]
    const text = part.text
      .split("\n")
      .flatMap((line) => {
        const match = ATTACHMENT_LINE.exec(line.trim())
        const name = match?.[1] ? (JSON.parse(match[1]) as string) : undefined
        if (!name) return [line]
        if (!images.has(name)) {
          const filepath = resolved.get(name) ?? name
          manifest.push(`- ${path.basename(filepath)}: ${filepath}`)
        }
        return []
      })
      .join("\n")
      .trimEnd()
    return [{ ...part, text }]
  })
  if (manifest.length === 0) return stripped
  const uploadBlock = { type: "text" as const, text: `[附件]\n${manifest.join("\n")}`, synthetic: true }
  // 清单紧随正文,与普通发送的 parts 顺序一致(正文 → [附件] → 内联/图片 FilePart)
  const textIndex = stripped.findIndex((part) => part.type === "text")
  return textIndex < 0 ? [uploadBlock, ...stripped] : [...stripped.slice(0, textIndex + 1), uploadBlock, ...stripped.slice(textIndex + 1)]
}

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
      const session = yield* services.sessions.create({
        title: `Scheduled: ${row.name ?? row.prompt.slice(0, 50)}`,
        agent: row.agent ?? undefined,
        model: row.model
          ? { id: row.model.modelID, providerID: row.model.providerID, variant: row.model.variant }
          : undefined,
        // Frozen snapshot: headless deny rules must survive as the tail so they
        // win evaluate()'s findLast.
        permission: row.permission ?? [],
      })
      sessionID = session.id
      // prompt 里的 @"附件行" 变换成普通发送的 parts 结构(见 scheduleAttachmentParts 注释),
      // 执行会话的气泡/文件卡片/缩略图与模型上下文均与普通会话一致
      const parts = scheduleAttachmentParts(yield* services.prompts.resolvePromptParts(row.prompt))
      yield* services.prompts
        .prompt({
          sessionID: session.id,
          parts,
          ...(row.model ? { model: { providerID: row.model.providerID, modelID: row.model.modelID } } : {}),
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
