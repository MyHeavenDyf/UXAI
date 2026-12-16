import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core"

/**
 * Derived read model for DSH-backed sessions (phase 4).
 *
 * The DSH event log stays the source of truth; this projection exists so the
 * product layer (session list, search, previews) can read cheap rows without
 * walking the event log on every request. It is refreshed from the control
 * plane and is safe to rebuild at any time.
 */
export const RuntimeSessionProjectionTable = sqliteTable(
  "runtime_session_projection",
  {
    dsh_session_id: text().notNull().primaryKey(),
    octo_session_id: text().notNull(),
    directory: text().notNull(),
    title: text(),
    /** True once the product renamed the session: later DSH auto-titles are ignored. */
    title_locked: integer({ mode: "boolean" }).notNull().default(false),
    agent: text(),
    created_at: integer().notNull(),
    updated_at: integer().notNull(),
    /** Highest durable event seq observed. */
    last_seq: integer().notNull().default(0),
    /** Committed user + assistant messages. */
    message_count: integer().notNull().default(0),
    /** Tool calls observed in the log. */
    tool_call_count: integer().notNull().default(0),
    running: integer({ mode: "boolean" }).notNull().default(false),
    migrated: integer({ mode: "boolean" }).notNull().default(false),
    refreshed_at: integer().notNull(),
  },
  (table) => [
    index("runtime_session_projection_updated_idx").on(table.updated_at),
    index("runtime_session_projection_octo_idx").on(table.octo_session_id),
  ],
)
