import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core"

/**
 * Durable dispatch records for long-running task actions (M3).
 *
 * Every scheduling decision — asking a session to continue a recovered plan,
 * for instance — is written before it is attempted, so a crash between the
 * decision and the submit cannot lose it, a retry can be scheduled with a
 * backoff, and an operator can cancel what is still pending.
 *
 * One row per action: `auto-continue:<planId>:<recoveryEpoch>` is the identity,
 * so the same generation is never dispatched twice while a later generation
 * may dispatch again (B08).
 */
export const RuntimeDispatchTable = sqliteTable(
  "runtime_dispatch",
  {
    action_id: text().primaryKey(),
    plan_id: text().notNull(),
    kind: text().notNull(),
    recovery_epoch: integer().notNull(),
    idempotency_key: text().notNull(),
    /** pending | dispatching | accepted | settled | failed | cancelled | unknown (legacy rows: submitted) */
    status: text().notNull(),
    attempts: integer().notNull().default(0),
    receipt: text(),
    error: text(),
    /** DSH job executing this attempt (M11-B-3 mixed dispatch path). */
    job_id: text(),
    /** When a failed dispatch may be retried. */
    retry_at: integer(),
    /** Token of the attempt that currently holds the record (M7-3 fencing). */
    owner: text(),
    /** When the current attempt's lease runs out and a sweep may take over (M7-3). */
    lease_expires_at: integer(),
    /** Reconciliation passes spent on an unproven submission; never a submit attempt (M8-03). */
    reconciliations: integer().notNull().default(0),
    created_at: integer().notNull(),
    updated_at: integer().notNull(),
  },
  (table) => [index("runtime_dispatch_plan_idx").on(table.plan_id), index("runtime_dispatch_status_idx").on(table.status)],
)
