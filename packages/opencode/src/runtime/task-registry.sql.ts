import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core"

/**
 * Cross-process task registry for long-running work (phase 7).
 *
 * DSH's `jobs` are in-process and its `goal` lives inside one session, so
 * neither survives a runtime restart. This registry is the durable record:
 * a task is created before it starts, updated as it progresses, and can be
 * resumed or reported after any number of restarts.
 */
export const RuntimeTaskTable = sqliteTable(
  "runtime_task",
  {
    id: text().notNull().primaryKey(),
    session_id: text(),
    kind: text().notNull(),
    status: text().notNull(),
    title: text(),
    payload: text({ mode: "json" }).$type<Record<string, unknown>>(),
    result: text({ mode: "json" }).$type<Record<string, unknown>>(),
    error: text(),
    created_at: integer().notNull(),
    updated_at: integer().notNull(),
    started_at: integer(),
    finished_at: integer(),
  },
  (table) => [index("runtime_task_status_idx").on(table.status), index("runtime_task_session_idx").on(table.session_id)],
)
