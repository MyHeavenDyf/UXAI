import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

/**
 * Durable idempotent-submit receipts (fifth review P1-07).
 *
 * The in-memory cache only survives one server process; a retry after a crash
 * would enqueue the turn again. The receipt and the payload hash are persisted
 * so the same key with the same payload reuses the receipt and a different
 * payload is rejected as a conflict.
 */
export const SubmitReceiptTable = sqliteTable(
  "submit_receipt",
  {
    session_id: text().notNull(),
    key: text().notNull(),
    payload_hash: text().notNull(),
    receipt: text().notNull(),
    created_at: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.session_id, table.key] })],
)
