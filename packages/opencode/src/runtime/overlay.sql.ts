import { integer, sqliteTable, text, primaryKey, index } from "drizzle-orm/sqlite-core"

/**
 * Display-only overlay for DSH sessions (P0-03).
 *
 * DSH's event log is append-only, so product-side edits, deletions and reverts
 * cannot rewrite it. These rows change what the product **reads and exports**;
 * the model's own context is untouched (documented in the decision record).
 */
export const RuntimeMessageOverlayTable = sqliteTable(
  "runtime_message_overlay",
  {
    session_id: text().notNull(),
    message_id: text().notNull(),
    /** Empty string = message-level row; otherwise the affected part. */
    part_id: text().notNull().default(""),
    hidden: integer().notNull().default(0),
    text: text(),
    /** "delete" | "edit" | "revert" */
    reason: text().notNull(),
    updated_at: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.session_id, table.message_id, table.part_id] }),
    index("runtime_message_overlay_session_idx").on(table.session_id),
  ],
)
