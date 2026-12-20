import { randomUUID } from "node:crypto"
import { and, desc, eq, sql } from "drizzle-orm"
import { Database } from "@/storage/db"
import { RuntimeTaskTable } from "./task-registry.sql"
import { isBoardWriteActive } from "./task-board-write"

/** Newest creation time handed out by this process; keeps `created_at` strictly increasing. */
let lastCreatedAt = 0
/**
 * Newest update stamp handed out by this process. `TaskPlan.status` derives the
 * client-facing `revision` from `updated_at`; two writes in the same millisecond
 * used to produce the same revision, so a client could not tell an older
 * snapshot from a newer one (M5 / B11).
 */
let lastUpdatedAt = 0

export type TaskStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled"

export type RuntimeTask = {
  id: string
  sessionID?: string
  kind: string
  status: TaskStatus
  title?: string
  payload?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: string
  createdAt: number
  updatedAt: number
  startedAt?: number
  finishedAt?: number
}

const toTask = (row: typeof RuntimeTaskTable.$inferSelect): RuntimeTask => ({
  id: row.id,
  ...(row.session_id === null ? {} : { sessionID: row.session_id }),
  kind: row.kind,
  status: row.status as TaskStatus,
  ...(row.title === null ? {} : { title: row.title }),
  ...(row.payload === null ? {} : { payload: row.payload }),
  ...(row.result === null ? {} : { result: row.result }),
  ...(row.error === null ? {} : { error: row.error }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  ...(row.started_at === null ? {} : { startedAt: row.started_at }),
  ...(row.finished_at === null ? {} : { finishedAt: row.finished_at }),
})

function isBoardBackedTask(task: RuntimeTask) {
  if (task.kind === "plan") return task.payload?.source === "board"
  const planId = task.payload?.planId
  if (typeof planId !== "string") return false
  const plan = TaskRegistry.get(planId)
  return plan?.kind === "plan" && plan.payload?.source === "board"
}

/**
 * Durable task registry (phase 7). Every state change is written before the
 * side effect it describes, so a restart can tell "queued", "running" and
 * "finished" apart and never re-runs a completed task by accident.
 */
export const TaskRegistry = {
  create(input: { id?: string; kind: string; sessionID?: string; title?: string; payload?: Record<string, unknown> }): RuntimeTask {
    // Strictly increasing within this process: listings and cursors order by
    // creation time, and two rows created in the same millisecond would
    // otherwise swap places arbitrarily (ninth review, `TaskPlan.list`).
    const now = Math.max(Date.now(), lastCreatedAt + 1)
    lastCreatedAt = now
    const id = input.id ?? `task_${now.toString(36)}_${randomUUID().slice(0, 8)}`
    Database.use((db) =>
      db
        .insert(RuntimeTaskTable)
        .values({
          id,
          session_id: input.sessionID ?? null,
          kind: input.kind,
          status: "queued",
          title: input.title ?? null,
          payload: input.payload ?? null,
          result: null,
          error: null,
          created_at: now,
          updated_at: now,
          started_at: null,
          finished_at: null,
        })
        .run(),
    )
    return TaskRegistry.get(id)!
  },

  update(
    id: string,
    patch: {
      status?: TaskStatus
      result?: Record<string, unknown>
      /** `null` clears the stored error; omitting it keeps the current one. */
      error?: string | null
      title?: string
      payload?: Record<string, unknown>
    },
  ) {
    // Strictly increasing within this process, so a plan's revision never ties.
    const now = Math.max(Date.now(), lastUpdatedAt + 1)
    lastUpdatedAt = now
    const current = TaskRegistry.get(id)
    if (!current) return undefined
    if (patch.status !== undefined && !isBoardWriteActive() && isBoardBackedTask(current)) {
      throw new Error(`task "${id}" belongs to a board-backed plan; write through the DSH task board adapter`)
    }
    const terminal = patch.status === "succeeded" || patch.status === "failed" || patch.status === "cancelled"
    Database.use((db) =>
      db
        .update(RuntimeTaskTable)
        .set({
          ...(patch.status === undefined ? {} : { status: patch.status }),
          ...(patch.result === undefined ? {} : { result: patch.result }),
          ...(patch.error === undefined ? {} : { error: patch.error }),
          ...(patch.title === undefined ? {} : { title: patch.title }),
          ...(patch.payload === undefined ? {} : { payload: patch.payload }),
          updated_at: now,
          ...(patch.status === "running" ? { started_at: current.startedAt ?? now } : {}),
          ...(terminal ? { finished_at: now } : {}),
          // A requeued task is no longer finished.
          ...(patch.status === "queued" ? { finished_at: null } : {}),
        })
        .where(eq(RuntimeTaskTable.id, id))
        .run(),
    )
    return TaskRegistry.get(id)
  },

  /**
   * Atomic compare-and-set on the status column. Exactly one caller can move a
   * task from `from` to `to`, which is what keeps a delegated step from being
   * executed twice (phase 7).
   */
  claim(id: string, from: TaskStatus, to: TaskStatus) {
    const now = Date.now()
    const updated = Database.use((db) =>
      db
        .update(RuntimeTaskTable)
        .set({ status: to, updated_at: now, ...(to === "running" ? { started_at: now } : {}) })
        .where(and(eq(RuntimeTaskTable.id, id), eq(RuntimeTaskTable.status, from)))
        .returning({ id: RuntimeTaskTable.id })
        .all(),
    )
    return updated.length > 0
  },

  get(id: string) {
    const row = Database.use((db) => db.select().from(RuntimeTaskTable).where(eq(RuntimeTaskTable.id, id)).get())
    return row ? toTask(row) : undefined
  },

  list(status?: TaskStatus) {
    // Newest first; insertion order breaks ties between equal creation times.
    const newestFirst = [desc(RuntimeTaskTable.created_at), desc(sql`rowid`)]
    return Database.use((db) =>
      status === undefined
        ? db.select().from(RuntimeTaskTable).orderBy(...newestFirst).all()
        : db.select().from(RuntimeTaskTable).where(eq(RuntimeTaskTable.status, status)).orderBy(...newestFirst).all(),
    ).map(toTask)
  },

  /** Tasks that were running when the process died; the caller decides how to resume them. */
  interrupted() {
    return TaskRegistry.list("running")
  },
}

export * as RuntimeTaskRegistry from "./task-registry"
