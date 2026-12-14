import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

/**
 * Product-side metadata for DSH sessions (sixth review P1-06).
 *
 * DSH's event log has no archive/pin/sort fields, so these are stored next to
 * the session mapping and applied by the read model (list filters/sort).
 */
export const RuntimeSessionMetaTable = sqliteTable("runtime_session_meta", {
  dsh_session_id: text().primaryKey(),
  pinned: integer().notNull().default(0),
  archived_at: integer(),
  sort_order: integer().notNull().default(0),
  updated_at: integer().notNull(),
})
