import { and, eq, inArray, isNull, lte, or } from "drizzle-orm"
import { Database } from "@/storage/db"
import { RuntimeDispatchTable } from "./dispatch.sql"

/**
 * Dispatch record states (M7-3).
 *
 * `submitted` used to mean two different things — "we wrote the row" and "DSH
 * accepted the turn" — and it was written *before* the submit. A crash in that
 * window left a record nothing could retry. The states are now separate:
 *
 * - `pending`: the decision to dispatch this generation is durable, nothing was
 *   attempted yet;
 * - `dispatching`: one attempt holds a lease and is submitting;
 * - `accepted`: DSH returned a verifiable enqueue receipt;
 * - `settled`: terminal, the action is done for this generation;
 * - `failed`: a definite failure, retried after `retryAt` while attempts remain
 *   (no `retryAt` means the attempts are used up: an operator has to look);
 * - `cancelled`: pause / cancel / delete;
 * - `unknown`: the submit may or may not have been queued. Only the idempotent
 *   submit path may resolve it — never a blind resend.
 */
export type DispatchStatus =
  | "pending"
  | "dispatching"
  | "accepted"
  | "settled"
  | "failed"
  | "cancelled"
  | "unknown"
  /** Written by the pre-M7-3 implementation before the submit; read as `unknown`. */
  | "submitted"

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
  /** Token of the attempt that currently holds the record (fencing). */
  owner?: string
  /** When the current attempt's lease runs out and a sweep may take over. */
  leaseExpiresAt?: number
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
  ...(row.owner === null ? {} : { owner: row.owner }),
  ...(row.lease_expires_at === null ? {} : { leaseExpiresAt: row.lease_expires_at }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

/** Backoff between retries of a failed dispatch: 30s, 1m, 2m, 4m … capped at 10m. */
export function dispatchBackoffMs(attempts: number) {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 600_000)
}

/** How long one attempt may hold a record before a sweep may take it over. */
export const DISPATCH_LEASE_MS = 60_000

/**
 * Attempts per action before it needs an operator (M7-7). Without a cap a
 * permanently failing submit retried every 10 minutes forever.
 */
export const DISPATCH_MAX_ATTEMPTS = 5

/** States a sweep may pick up; terminal ones never come back. */
const CLAIMABLE: DispatchStatus[] = ["pending", "dispatching", "failed", "unknown", "submitted"]

/**
 * Conditional write: only the expected status — and, when the caller holds the
 * record, its owner token — may move a record. A late receipt from a superseded
 * attempt therefore cannot overwrite a newer state (fencing).
 */
function transition(
  actionId: string,
  input: { from: readonly DispatchStatus[]; owner?: string; set: Partial<typeof RuntimeDispatchTable.$inferInsert> },
) {
  const updated = Database.use((db) =>
    db
      .update(RuntimeDispatchTable)
      .set({ ...input.set, updated_at: Date.now() })
      .where(
        and(
          eq(RuntimeDispatchTable.action_id, actionId),
          inArray(RuntimeDispatchTable.status, [...input.from]),
          input.owner === undefined
            ? undefined
            : or(isNull(RuntimeDispatchTable.owner), eq(RuntimeDispatchTable.owner, input.owner)),
        ),
      )
      .returning({ id: RuntimeDispatchTable.action_id })
      .all(),
  )
  return updated.length > 0
}

export const Dispatch = {
  /**
   * Claim the decision to dispatch one action for this generation: the record
   * becomes `pending` and is durable before anything is attempted, so a crash
   * between the decision and the submit cannot lose it.
   *
   * Returns the record and whether this caller owns the attempt: a second caller
   * in the same generation gets `false`, so concurrent sweeps submit once (M3).
   */
  begin(input: { planId: string; kind: string; recoveryEpoch: number }) {
    const actionId = `${input.kind}:${input.planId}:${input.recoveryEpoch}`
    return Database.transaction(
      () => {
        const now = Date.now()
        const existing = Dispatch.get(actionId)
        if (existing) {
          // Terminal for this generation: accepted means DSH already has the turn.
          if (existing.status === "settled" || existing.status === "cancelled" || existing.status === "accepted") {
            return { record: existing, claimed: false }
          }
          // An attempt in flight keeps the record until its lease runs out.
          if (existing.status === "dispatching" && (existing.leaseExpiresAt ?? 0) > now) {
            return { record: existing, claimed: false }
          }
          // A failed dispatch waits for its backoff; no retry time means the
          // attempts are used up.
          if (existing.status === "failed" && (existing.retryAt === undefined || existing.retryAt > now)) {
            return { record: existing, claimed: false }
          }
          if (existing.attempts >= DISPATCH_MAX_ATTEMPTS) return { record: existing, claimed: false }
          // `unknown` and an expired `dispatching` lease are re-entered here on
          // purpose: the submit below carries the same idempotency key, so the
          // runtime's own receipt reservation decides whether anything is sent
          // again. That is reconciliation, not a blind resend.
          const claimed = transition(actionId, {
            from: [existing.status],
            set: { status: "pending", attempts: existing.attempts + 1, error: null, retry_at: null, owner: null, lease_expires_at: null },
          })
          return { record: Dispatch.get(actionId)!, claimed }
        }
        // One row per action: a concurrent caller that wins the insert owns the
        // attempt, the loser must not submit a second time.
        const inserted = Database.use((db) =>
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
            .onConflictDoNothing()
            .returning({ id: RuntimeDispatchTable.action_id })
            .all(),
        )
        return { record: Dispatch.get(actionId)!, claimed: inserted.length > 0 }
      },
      { behavior: "immediate" },
    )
  },

  get(actionId: string) {
    const row = Database.use((db) =>
      db.select().from(RuntimeDispatchTable).where(eq(RuntimeDispatchTable.action_id, actionId)).get(),
    )
    return row ? toRecord(row) : undefined
  },

  /**
   * Mark the attempt as started and take the lease. Only the caller that owns
   * the `pending` record may do this; a crash after this point is recovered by
   * the lease running out, never by a permanent `submitted` row.
   */
  dispatching(actionId: string, owner: string, leaseMs = DISPATCH_LEASE_MS) {
    return transition(actionId, {
      from: ["pending"],
      set: { status: "dispatching", owner, lease_expires_at: Date.now() + leaseMs },
    })
  },

  /** DSH returned a verifiable enqueue receipt: the turn is accepted. */
  accepted(actionId: string, owner: string, receipt?: string) {
    return transition(actionId, {
      from: ["dispatching"],
      owner,
      set: { status: "accepted", lease_expires_at: null, ...(receipt === undefined ? {} : { receipt }) },
    })
  },

  /** Terminal success for this generation (also used when there was nothing to do). */
  settle(actionId: string, receipt?: string, owner?: string) {
    return transition(actionId, {
      from: ["pending", "dispatching", "accepted"],
      ...(owner === undefined ? {} : { owner }),
      set: {
        status: "settled",
        error: null,
        retry_at: null,
        owner: null,
        lease_expires_at: null,
        ...(receipt === undefined ? {} : { receipt }),
      },
    })
  },

  /** A definite failure: nothing was queued, so the action may be retried. */
  fail(actionId: string, error: string, owner?: string) {
    const current = Dispatch.get(actionId)
    if (!current) return false
    const exhausted = current.attempts >= DISPATCH_MAX_ATTEMPTS
    return transition(actionId, {
      from: ["pending", "dispatching", "accepted", "unknown", "submitted"],
      ...(owner === undefined ? {} : { owner }),
      set: {
        status: "failed",
        error,
        // No retry time once the attempts are used up: an operator has to look.
        retry_at: exhausted ? null : Date.now() + dispatchBackoffMs(current.attempts),
        owner: null,
        lease_expires_at: null,
      },
    })
  },

  /**
   * The submit may or may not have been queued. The record is never resent
   * blindly: only the idempotent submit path (same key) may resolve it.
   */
  unknown(actionId: string, reason: string, owner?: string) {
    return transition(actionId, {
      from: ["pending", "dispatching", "accepted"],
      ...(owner === undefined ? {} : { owner }),
      set: { status: "unknown", error: reason, retry_at: null, owner: null, lease_expires_at: null },
    })
  },

  /** Cancel everything that is not terminal for a plan (pause / cancel / delete). */
  cancelPlan(planId: string) {
    const updated = Database.use((db) =>
      db
        .update(RuntimeDispatchTable)
        .set({ status: "cancelled", owner: null, lease_expires_at: null, updated_at: Date.now() })
        .where(and(eq(RuntimeDispatchTable.plan_id, planId), inArray(RuntimeDispatchTable.status, CLAIMABLE)))
        .returning({ id: RuntimeDispatchTable.action_id })
        .all(),
    )
    return updated.length > 0
  },

  /**
   * Records a sweep may act on: never attempted, due after a failure, taken
   * over after a lease ran out, or waiting for reconciliation.
   */
  due(now = Date.now()) {
    return Database.use((db) =>
      db
        .select()
        .from(RuntimeDispatchTable)
        .where(
          or(
            eq(RuntimeDispatchTable.status, "pending"),
            eq(RuntimeDispatchTable.status, "unknown"),
            eq(RuntimeDispatchTable.status, "submitted"),
            and(eq(RuntimeDispatchTable.status, "failed"), lte(RuntimeDispatchTable.retry_at, now)),
            and(
              eq(RuntimeDispatchTable.status, "dispatching"),
              or(isNull(RuntimeDispatchTable.lease_expires_at), lte(RuntimeDispatchTable.lease_expires_at, now)),
            ),
          ),
        )
        .all(),
    )
      .map(toRecord)
      .filter((record) => record.attempts < DISPATCH_MAX_ATTEMPTS)
  },

  list(planId: string) {
    return Database.use((db) =>
      db.select().from(RuntimeDispatchTable).where(eq(RuntimeDispatchTable.plan_id, planId)).all(),
    ).map(toRecord)
  },
}

export * as RuntimeDispatch from "./dispatch"
