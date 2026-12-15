import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core"

/**
 * Trusted execution evidence (D-099).
 *
 * The host records one row when a tool actually runs inside a claimed plan
 * step. The model never writes this table; `octo_plan_complete` only references
 * an id (or the host binds the latest row for the step/fence), and the server
 * validates that the recorded command/exit code matches the verdict. This makes
 * "high-risk step succeeded" claims impossible without a real execution.
 */
export const RuntimeEvidenceTable = sqliteTable(
  "runtime_evidence",
  {
    evidence_id: text().notNull().primaryKey(),
    plan_id: text().notNull(),
    step_id: text().notNull(),
    session_id: text(),
    fence: integer().notNull(),
    tool: text().notNull(),
    command: text(),
    exit_code: integer(),
    output_hash: text(),
    output_summary: text(),
    created_at: integer().notNull(),
  },
  (table) => [
    index("runtime_evidence_step_idx").on(table.plan_id, table.step_id),
    index("runtime_evidence_session_idx").on(table.session_id),
  ],
)
