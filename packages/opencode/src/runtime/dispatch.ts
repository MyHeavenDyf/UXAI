import { and, eq, inArray, isNull, lte, or } from "drizzle-orm"
import { randomUUID } from "node:crypto"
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
 *   attempted yet, and one claimer holds it with a lease (M8-01);
 * - `dispatching`: one attempt holds a lease and is submitting;
 * - `accepted`: DSH returned a verifiable enqueue receipt;
 * - `settled`: terminal, the action is done for this generation;
 * - `failed`: a definite failure, retried after `retryAt` while attempts remain
 *   (no `retryAt` means the attempts are used up: an operator has to look);
 * - `cancelled`: pause / cancel / delete;
 * - `unknown`: the submit may or may not have been queued. Only the idempotent
 *   submit path may resolve it — never a blind resend.
 * - `needs-operator`: reconciliation gave up (M8-03). The record is neither
 *   settled nor retried: a human has to look at it.
 */
export type DispatchStatus =
  | "pending"
  | "dispatching"
  | "accepted"
  | "settled"
  | "failed"
  | "cancelled"
  | "unknown"
  | "needs-operator"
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
  /** Reconciliation passes spent on an unproven submission (M8-03). */
  reconciliations: number
  receipt?: string
  error?: string
  /** The DSH job that executes this attempt, when the mixed dispatch path runs. */
  jobId?: string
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
  reconciliations: row.reconciliations,
  ...(row.receipt === null ? {} : { receipt: row.receipt }),
  ...(row.error === null ? {} : { error: row.error }),
  ...(row.job_id === null ? {} : { jobId: row.job_id }),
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

/**
 * Reconciliation passes per action before it needs an operator (M8-03). A
 * reconciliation is not a submit: it only asks the idempotent path whether the
 * unproven turn was queued, so it must not be capped by the submit attempts.
 */
export const DISPATCH_MAX_RECONCILIATIONS = 12

/** States a sweep may pick up; terminal ones never come back. */
const CLAIMABLE: DispatchStatus[] = ["pending", "dispatching", "failed", "unknown", "submitted", "needs-operator"]

/**
 * Conditional write. `owner` is the token of the attempt that holds the
 * record: the row's owner must be exactly that token, so a late callback of a
 * superseded attempt can never move the record — not even while the new
 * attempt has not started submitting yet (M8-01). `expectOwner` is a
 * compare-and-set on the owner the caller read inside its own transaction
 * (`null` for a row nobody owns).
 */
function transition(
  actionId: string,
  input: {
    from: readonly DispatchStatus[]
    set: Partial<typeof RuntimeDispatchTable.$inferInsert>
    owner?: string
    expectOwner?: string | null
  },
) {
  const updated = Database.use((db) =>
    db
      .update(RuntimeDispatchTable)
      .set({ ...input.set, updated_at: Date.now() })
      .where(
        and(
          eq(RuntimeDispatchTable.action_id, actionId),
          inArray(RuntimeDispatchTable.status, [...input.from]),
          input.owner !== undefined
            ? eq(RuntimeDispatchTable.owner, input.owner)
            : input.expectOwner === undefined
              ? undefined
              : input.expectOwner === null
                ? isNull(RuntimeDispatchTable.owner)
                : eq(RuntimeDispatchTable.owner, input.expectOwner),
        ),
      )
      .returning({ id: RuntimeDispatchTable.action_id })
      .all(),
  )
  return updated.length > 0
}

/** Every transition of a held record needs the token of the attempt that holds it. */
function requireOwner(owner: string | undefined, what: string) {
  if (typeof owner !== "string" || owner.length === 0) {
    throw new Error(`${what} requires the owner token of the attempt that holds the record`)
  }
  return owner
}

export const Dispatch = {
  /**
   * Claim the decision to dispatch one action for this generation: the record
   * becomes `pending` and is durable before anything is attempted, so a crash
   * between the decision and the submit cannot lose it. The claim writes the
   * owner token and a lease in the same transaction (M8-01): there is no window
   * in which a second supervisor may claim it or a superseded attempt may
   * write it.
   *
   * Returns the record and whether this caller owns the attempt: a second caller
   * in the same generation gets `false`, so concurrent sweeps submit once (M3).
   * `owner` is the token to pass to every later transition, and only meaningful
   * when `claimed` is true. `escalated` says this call gave up on an unproven
   * submission and moved it to `needs-operator` (M8-03).
   * `reconciled` says this claim is a reconciliation pass over an unproven
   * submission (M9-06): it must reach the idempotent submit path and must not be
   * spent on a sweep that never got there.
   */
  begin(input: { planId: string; kind: string; recoveryEpoch: number }) {
    const actionId = `${input.kind}:${input.planId}:${input.recoveryEpoch}`
    const owner = randomUUID()
    return Database.transaction(
      () => {
        const now = Date.now()
        // M12.1-3-3: a newer recovery generation must not open while an older
        // accepted turn is still unproven — that would enqueue the same
        // "continue" twice. Hand the accepted record back so its owner
        // reconciles it against the session log first.
        const olderAccepted = Dispatch.list(input.planId)
          .filter((record) => record.status === "accepted" && record.recoveryEpoch < input.recoveryEpoch)
          .sort((left, right) => right.recoveryEpoch - left.recoveryEpoch)[0]
        if (olderAccepted !== undefined) {
          return { record: olderAccepted, claimed: false, owner, escalated: false, reconciled: false }
        }
        const existing = Dispatch.get(actionId)
        if (existing) {
          // Terminal for this generation: accepted means DSH already has the turn.
          if (
            existing.status === "settled" ||
            existing.status === "cancelled" ||
            existing.status === "accepted" ||
            existing.status === "needs-operator"
          ) {
            return { record: existing, claimed: false, owner, escalated: false, reconciled: false }
          }
          // A claim in flight — taken or already submitting — keeps the record
          // until its lease runs out.
          if ((existing.status === "dispatching" || existing.status === "pending") && (existing.leaseExpiresAt ?? 0) > now) {
            return { record: existing, claimed: false, owner, escalated: false, reconciled: false }
          }
          // A failed dispatch waits for its backoff; no retry time means the
          // attempts are used up.
          if (existing.status === "failed" && (existing.retryAt === undefined || existing.retryAt > now)) {
            return { record: existing, claimed: false, owner, escalated: false, reconciled: false }
          }
          // An unproven submission is reconciled, not resubmitted: the pass is
          // counted separately and never burns a submit attempt (M8-03). A
          // legacy `submitted` row is read as `unknown` (M9-06), and the
          // escalation counts reconciliation passes only — a record whose submit
          // attempts are used up may still be proven by one idempotent submit.
          if (existing.status === "unknown" || existing.status === "submitted") {
            if (existing.reconciliations >= DISPATCH_MAX_RECONCILIATIONS) {
              const escalated = transition(actionId, {
                from: [existing.status],
                expectOwner: existing.owner ?? null,
                set: {
                  status: "needs-operator",
                  error: `reconciliation gave up after ${existing.reconciliations} passes (${existing.attempts} submit attempts)`,
                  owner: null,
                  lease_expires_at: null,
                  retry_at: null,
                },
              })
              return { record: Dispatch.get(actionId)!, claimed: false, owner, escalated, reconciled: false }
            }
            const claimed = transition(actionId, {
              from: [existing.status],
              expectOwner: existing.owner ?? null,
              set: {
                status: "pending",
                reconciliations: existing.reconciliations + 1,
                error: null,
                retry_at: null,
                owner,
                lease_expires_at: now + DISPATCH_LEASE_MS,
              },
            })
            return { record: Dispatch.get(actionId)!, claimed, owner, escalated: false, reconciled: true }
          }
          if (existing.attempts >= DISPATCH_MAX_ATTEMPTS) {
            return { record: existing, claimed: false, owner, escalated: false, reconciled: false }
          }
          // `unknown` and an expired `dispatching` lease are re-entered here on
          // purpose: the submit below carries the same idempotency key, so the
          // runtime's own receipt reservation decides whether anything is sent
          // again. That is reconciliation, not a blind resend.
          const claimed = transition(actionId, {
            from: [existing.status],
            expectOwner: existing.owner ?? null,
            set: {
              status: "pending",
              attempts: existing.attempts + 1,
              error: null,
              retry_at: null,
              owner,
              lease_expires_at: now + DISPATCH_LEASE_MS,
            },
          })
          return { record: Dispatch.get(actionId)!, claimed, owner, escalated: false, reconciled: false }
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
              reconciliations: 0,
              owner,
              lease_expires_at: now + DISPATCH_LEASE_MS,
              created_at: now,
              updated_at: now,
            })
            .onConflictDoNothing()
            .returning({ id: RuntimeDispatchTable.action_id })
            .all(),
        )
        return { record: Dispatch.get(actionId)!, claimed: inserted.length > 0, owner, escalated: false, reconciled: false }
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
      owner: requireOwner(owner, "dispatching"),
      set: { status: "dispatching", owner, lease_expires_at: Date.now() + leaseMs },
    })
  },

  /**
   * Record the DSH job executing this attempt (M11-B-3 mixed dispatch path).
   * The owner token fences a late job start of a superseded attempt.
   */
  job(actionId: string, owner: string, jobId: string) {
    if (jobId.length === 0) return false
    return transition(actionId, {
      from: ["pending", "dispatching"],
      owner: requireOwner(owner, "job"),
      set: { job_id: jobId },
    })
  },

  /**
   * DSH returned a verifiable enqueue receipt: the turn is accepted. Without a
   * message id the receipt cannot be verified later, so the record does not
   * become `accepted` — the caller has to resolve it through the idempotent
   * path instead (M8-02).
   */
  accepted(actionId: string, owner: string, receipt?: string) {
    if (typeof receipt !== "string" || receipt.length === 0) return false
    return transition(actionId, {
      from: ["dispatching"],
      owner: requireOwner(owner, "accepted"),
      set: { status: "accepted", lease_expires_at: null, ...(receipt === undefined ? {} : { receipt }) },
    })
  },

  /** Terminal success for this generation (also used when there was nothing to do). */
  settle(actionId: string, receipt: string | undefined, owner: string) {
    return transition(actionId, {
      from: ["pending", "dispatching", "accepted"],
      owner: requireOwner(owner, "settle"),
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
  fail(actionId: string, error: string, owner: string) {
    const current = Dispatch.get(actionId)
    if (!current) return false
    const exhausted = current.attempts >= DISPATCH_MAX_ATTEMPTS
    return transition(actionId, {
      // Never from `accepted`: DSH has the turn, so a failure here would make a
      // queued turn look retryable (M8-02).
      from: ["pending", "dispatching", "unknown", "submitted"],
      owner: requireOwner(owner, "fail"),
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
  unknown(actionId: string, reason: string, owner: string) {
    return transition(actionId, {
      from: ["pending", "dispatching", "accepted"],
      owner: requireOwner(owner, "unknown"),
      set: { status: "unknown", error: reason, retry_at: null, owner: null, lease_expires_at: null },
    })
  },

  /**
   * Give back the reconciliation pass of an attempt that never reached the
   * idempotent submit (M9-06): a sweep that was refused before it could ask
   * whether the turn was queued must not spend one of the few passes.
   */
  refundReconciliation(actionId: string, owner: string) {
    const current = Dispatch.get(actionId)
    if (!current || (current.status !== "pending" && current.status !== "dispatching")) return false
    return transition(actionId, {
      from: ["pending", "dispatching"],
      owner: requireOwner(owner, "refundReconciliation"),
      set: {
        status: "unknown",
        reconciliations: Math.max(0, current.reconciliations - 1),
        owner: null,
        lease_expires_at: null,
      },
    })
  },

  /**
   * Settle an `accepted` record whose attempt died before it could (M9-05).
   *
   * DSH has the turn, so this never resubmits and needs no owner token: the
   * token died with the process that held it. The caller must have verified the
   * receipt against the session's event log first.
   */
  recoverAccepted(actionId: string, receipt?: string) {
    return transition(actionId, {
      from: ["accepted"],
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
            // A claimed record is held by its owner until the lease runs out.
            and(
              eq(RuntimeDispatchTable.status, "pending"),
              or(isNull(RuntimeDispatchTable.lease_expires_at), lte(RuntimeDispatchTable.lease_expires_at, now)),
            ),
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
      // An unproven submission stays reconcilable even when its submit attempts
      // are used up: `begin` then escalates it to an operator (M8-03).
      .filter(
        (record) =>
          record.status === "unknown" || record.status === "submitted" || record.attempts < DISPATCH_MAX_ATTEMPTS,
      )
  },

  list(planId: string) {
    return Database.use((db) =>
      db.select().from(RuntimeDispatchTable).where(eq(RuntimeDispatchTable.plan_id, planId)).all(),
    ).map(toRecord)
  },

  /** Drop every record of a plan whose session was deleted (M8 B-04). */
  removePlan(planId: string) {
    Database.use((db) => db.delete(RuntimeDispatchTable).where(eq(RuntimeDispatchTable.plan_id, planId)).run())
  },
}

export * as RuntimeDispatch from "./dispatch"
