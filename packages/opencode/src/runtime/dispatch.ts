import { and, eq, lte, or } from "drizzle-orm"
import { Database } from "@/storage/db"
import { RuntimeDispatchTable } from "./dispatch.sql"

export type DispatchStatus = "pending" | "submitted" | "settled" | "failed" | "cancelled"

export type DispatchRecord = {
  actionId: string
  planId: string
  kind: string
  recoveryEpoch: number
  idempotencyKey: string
  status: DispatchStatus
  attempts: number
  receipt?: string
  error?: string
  retryAt?: number
  createdAt: number
  updatedAt: number
}

const toRecord = (row: typeof RuntimeDispatchTable.$inferSelect): DispatchRecord => ({
  actionId: row.action_id,
  planId: row.plan_id,
  kind: row.kind,
  recoveryEpoch: row.recovery_epoch,
  idempotencyKey: row.idempotency_key,
  status: row.status as DispatchStatus,
  attempts: row.attempts,
  ...(row.receipt === null ? {} : { receipt: row.receipt }),
  ...(row.error === null ? {} : { error: row.error }),
  ...(row.retry_at === null ? {} : { retryAt: row.retry_at }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

/** Backoff between retries of a failed dispatch: 30s, 1m, 2m, 4m … capped at 10m. */
export function dispatchBackoffMs(attempts: number) {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 600_000)
}

export const Dispatch = {
  /**
   * Claim the dispatch of one action for this generation. Returns the record
   * and whether this caller owns the attempt: a second caller in the same
   * generation gets `false`, so concurrent sweeps submit once (M3).
   */
  begin(input: { planId: string; kind: string; recoveryEpoch: number }) {
    const actionId = `${input.kind}:${input.planId}:${input.recoveryEpoch}`
    const now = Date.now()
    const existing = Dispatch.get(actionId)
    if (existing) {
      if (existing.status === "settled" || existing.status === "submitted" || existing.status === "cancelled") {
        return { record: existing, claimed: false }
      }
      if (existing.status === "failed" && existing.retryAt !== undefined && existing.retryAt > now) {
        return { record: existing, claimed: false }
      }
      Database.use((db) =>
        db
          .update(RuntimeDispatchTable)
          .set({ status: "pending", attempts: existing.attempts + 1, updated_at: now })
          .where(eq(RuntimeDispatchTable.action_id, actionId))
          .run(),
      )
      return { record: Dispatch.get(actionId)!, claimed: true }
    }
    Database.use((db) =>
      db
        .insert(RuntimeDispatchTable)
        .values({
          action_id: actionId,
          plan_id: input.planId,
          kind: input.kind,
          recovery_epoch: input.recoveryEpoch,
          idempotency_key: actionId,
          status: "pending",
          attempts: 1,
          created_at: now,
          updated_at: now,
        })
        .run(),
    )
    return { record: Dispatch.get(actionId)!, claimed: true }
  },

  get(actionId: string) {
    const row = Database.use((db) =>
      db.select().from(RuntimeDispatchTable).where(eq(RuntimeDispatchTable.action_id, actionId)).get(),
    )
    return row ? toRecord(row) : undefined
  },

  submitted(actionId: string) {
    Database.use((db) =>
      db
        .update(RuntimeDispatchTable)
        .set({ status: "submitted", updated_at: Date.now() })
        .where(eq(RuntimeDispatchTable.action_id, actionId))
        .run(),
    )
  },

  settle(actionId: string, receipt?: string) {
    Database.use((db) =>
      db
        .update(RuntimeDispatchTable)
        .set({ status: "settled", ...(receipt === undefined ? {} : { receipt }), error: null, retry_at: null, updated_at: Date.now() })
        .where(eq(RuntimeDispatchTable.action_id, actionId))
        .run(),
    )
  },

  fail(actionId: string, error: string) {
    const current = Dispatch.get(actionId)
    const attempts = current?.attempts ?? 1
    Database.use((db) =>
      db
        .update(RuntimeDispatchTable)
        .set({
          status: "failed",
          error,
          retry_at: Date.now() + dispatchBackoffMs(attempts),
          updated_at: Date.now(),
        })
        .where(eq(RuntimeDispatchTable.action_id, actionId))
        .run(),
    )
  },

  /** Cancel everything still pending for a plan (pause / cancel / delete). */
  cancelPlan(planId: string) {
    Database.use((db) =>
      db
        .update(RuntimeDispatchTable)
        .set({ status: "cancelled", updated_at: Date.now() })
        .where(
          and(
            eq(RuntimeDispatchTable.plan_id, planId),
            or(eq(RuntimeDispatchTable.status, "pending"), eq(RuntimeDispatchTable.status, "failed")),
          ),
        )
        .run(),
    )
  },

  /** Failed dispatches whose backoff has run out. */
  due(now = Date.now()) {
    return Database.use((db) =>
      db
        .select()
        .from(RuntimeDispatchTable)
        .where(and(eq(RuntimeDispatchTable.status, "failed"), lte(RuntimeDispatchTable.retry_at, now)))
        .all(),
    ).map(toRecord)
  },

  list(planId: string) {
    return Database.use((db) =>
      db.select().from(RuntimeDispatchTable).where(eq(RuntimeDispatchTable.plan_id, planId)).all(),
    ).map(toRecord)
  },
}

export * as RuntimeDispatch from "./dispatch"
